// scripts/lib/build-progress.mjs
// 构建进度条：按阶段权重汇总总进度；TTY 单行刷新，非 TTY / CI 逐行输出。
// 零第三方依赖；所有输出走异步流，不阻塞构建子进程。

function now() {
  return Date.now();
}

function formatSeconds(ms) {
  return `${(ms / 1000).toFixed(1)}s`;
}

export class BuildProgress {
  constructor(stages) {
    this.stages = stages;
    this.totalWeight = stages.reduce((sum, s) => sum + s.weight, 0);
    this.completedWeight = 0;
    this.completedCount = 0;
    this.completedStages = new Set();
    this.active = new Map();
    this.startedAt = now();
    this.plain =
      process.env.MOSS_BUILD_PLAIN === '1' ||
      process.env.CI === '1' ||
      process.stdout.isTTY !== true;
    this.timer = null;
    this.lastRenderAt = 0;
    this.started = false;
  }

  /** 启动定时刷新（TTY 下每 200ms 刷新一次时间与插值进度） */
  start() {
    if (this.started) return;
    this.started = true;
    if (!this.plain) {
      this.timer = setInterval(() => this.render(), 200);
      if (typeof this.timer.unref === 'function') this.timer.unref();
    }
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (!this.plain && process.stdout.isTTY) {
      process.stdout.write('\r\x1b[2K');
    }
  }

  begin(id, label) {
    const stage = this.stages.find((s) => s.id === id);
    const text = label ?? stage?.label ?? id;
    this.active.set(id, { label: text, fraction: 0.06, startedAt: now() });
    if (this.plain) {
      process.stdout.write(`[build] ▶ ${text}\n`);
    } else {
      this.render();
    }
  }

  /** 设置某阶段内部进度（0..1），用于 GUI 组装 / 打包等细粒度子步骤 */
  setFraction(id, fraction) {
    const entry = this.active.get(id);
    if (!entry) return;
    const clamped = Math.max(0, Math.min(0.98, Number.isFinite(fraction) ? fraction : 0));
    entry.fraction = Math.max(entry.fraction, clamped);
    if (!this.plain) this.render();
  }

  /** 阶段完成：累加权重并输出摘要行 */
  finish(id, costMs) {
    const stage = this.stages.find((s) => s.id === id);
    if (!stage || this.completedStages.has(id)) return;
    const entry = this.active.get(id);
    this.active.delete(id);
    this.completedStages.add(id);
    this.completedWeight += stage.weight;
    this.completedCount += 1;
    const label = entry?.label ?? stage.label;
    const elapsed = costMs ?? (entry ? now() - entry.startedAt : 0);
    if (this.plain) {
      process.stdout.write(
        `[build] ✓ ${label} (${formatSeconds(elapsed)}) [${this.percent()}%]\n`,
      );
    } else {
      process.stdout.write('\r\x1b[2K');
      process.stdout.write(`✓ ${label} (${formatSeconds(elapsed)})\n`);
      this.render();
    }
  }

  /** 打印一行普通日志（TTY 下先清掉进度行，再重绘） */
  log(line) {
    if (this.plain) {
      process.stdout.write(`${line}\n`);
      return;
    }
    process.stdout.write('\r\x1b[2K');
    process.stdout.write(`${line}\n`);
    this.render();
  }

  percent() {
    let activeWeight = 0;
    for (const [id, entry] of this.active) {
      const stage = this.stages.find((s) => s.id === id);
      if (stage) activeWeight += stage.weight * entry.fraction;
    }
    const value = ((this.completedWeight + activeWeight) / this.totalWeight) * 100;
    return Math.round(Math.max(0, Math.min(100, value)));
  }

  render() {
    if (this.plain || !process.stdout.isTTY) return;
    const pct = this.percent();
    const width = Math.max(12, Math.min(24, (process.stdout.columns ?? 80) - 66));
    const filled = Math.round((pct / 100) * width);
    const bar = `${'█'.repeat(filled)}${'░'.repeat(Math.max(0, width - filled))}`;
    const activeLabels = [...this.active.values()].map((e) => e.label);
    const current = activeLabels.length > 0 ? activeLabels.join(' + ') : '收尾';
    const elapsed = formatSeconds(now() - this.startedAt);
    const line = `[${bar}] ${String(pct).padStart(3)}% (${this.completedCount}/${this.stages.length}) ${elapsed} | 当前：${current}`;
    const clipped = line.length > 200 ? `${line.slice(0, 199)}…` : line;
    process.stdout.write(`\r\x1b[2K${clipped}`);
    this.lastRenderAt = now();
  }

  /** 失败时清理进度行并返回总耗时文本 */
  fail() {
    this.stop();
    return formatSeconds(now() - this.startedAt);
  }
}
