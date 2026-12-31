// scripts/lib/build-progress.mjs
// 构建进度条：以 0.1% 为单位的阶段权重汇总总进度；TTY 单行刷新，非 TTY / CI 逐行输出。
// 所有进度均由真实事件（文件计数、7za 百分比、electron-builder 钩子里程碑、阶段完成）驱动，
// 不使用指数衰减的假进度。零第三方依赖；所有输出走异步流，不阻塞构建子进程。

function now() {
  return Date.now();
}

function formatSeconds(ms) {
  return `${(ms / 1000).toFixed(1)}s`;
}

function clampTenths(value) {
  return Math.max(0, Math.min(1000, Math.round(Number.isFinite(value) ? value : 0)));
}

/** 将 0..1000 的 0.1% 单位整数格式化为一位小数百分比文本。 */
export function formatPercent(tenths) {
  return `${(clampTenths(tenths) / 10).toFixed(1)}%`;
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
    this.lastPercentTenths = 0;
  }

  /** 启动定时刷新（TTY 下每 100ms 刷新一次耗时与当前行） */
  start() {
    if (this.started) return;
    this.started = true;
    if (!this.plain) {
      this.timer = setInterval(() => this.render(), 100);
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
    this.active.set(id, {
      label: text,
      fractionTenths: 0,
      startedAt: now(),
    });
    if (this.plain) {
      process.stdout.write(`[build] ▶ ${text}\n`);
    } else {
      this.render();
    }
  }

  /** 设置某阶段内部进度（0..1），量化为 0.1% 并保持单调不减 */
  setFraction(id, fraction) {
    this.setTenths(id, (Number.isFinite(fraction) ? fraction : 0) * 1000);
  }

  /** 设置某阶段内部进度（0.1% 单位整数，0..1000） */
  setTenths(id, tenths) {
    const entry = this.active.get(id);
    if (!entry) return;
    const value = clampTenths(tenths);
    if (value > entry.fractionTenths) {
      entry.fractionTenths = value;
      if (!this.plain) this.renderThrottled();
    }
  }

  /** 更新某阶段显示名（不改变进度） */
  setLabel(id, label) {
    const entry = this.active.get(id);
    if (!entry || !label || entry.label === label) return;
    entry.label = label;
    if (!this.plain) this.renderThrottled();
  }

  /** 阶段完成：累加权重并输出摘要行（百分比为 0.1% 精度） */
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
    const pct = formatPercent(this.percentTenths());
    if (this.plain) {
      process.stdout.write(`[build] ✓ ${label} (${formatSeconds(elapsed)}) [${pct}]\n`);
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

  /** 当前总进度（0.1% 单位整数 0..1000，全局单调不倒退） */
  percentTenths() {
    let activeWeight = 0;
    for (const [id, entry] of this.active) {
      const stage = this.stages.find((s) => s.id === id);
      if (stage) activeWeight += stage.weight * entry.fractionTenths;
    }
    const raw = Math.round((this.completedWeight * 1000 + activeWeight) / this.totalWeight);
    const value = clampTenths(raw);
    if (value > this.lastPercentTenths) {
      this.lastPercentTenths = value;
    }
    return this.lastPercentTenths;
  }

  /** 当前总进度（0.1 位小数的 number，如 49.3） */
  percent() {
    return this.percentTenths() / 10;
  }

  /** 高频进度事件节流重绘（40ms），避免刷屏同时保持迅速反馈 */
  renderThrottled() {
    if (now() - this.lastRenderAt < 40) return;
    this.render();
  }

  render() {
    if (this.plain || !process.stdout.isTTY) return;
    const tenths = this.percentTenths();
    const pctStr = formatPercent(tenths);
    const width = Math.max(12, Math.min(20, (process.stdout.columns ?? 80) - 100));
    const filled = Math.round((tenths / 1000) * width);
    const bar = `${'█'.repeat(filled)}${'░'.repeat(Math.max(0, width - filled))}`;
    const activeItems = [...this.active.values()].map(
      (e) => `${e.label}（本步 ${formatPercent(e.fractionTenths)}）`,
    );
    const current = activeItems.length > 0 ? activeItems.join(' + ') : '收尾';
    const elapsed = formatSeconds(now() - this.startedAt);
    const line = `[${bar}] ${pctStr.padStart(6)} (${this.completedCount}/${this.stages.length}) ${elapsed} | 当前：${current}`;
    const clipped = line.length > 240 ? `${line.slice(0, 239)}…` : line;
    process.stdout.write(`\r\x1b[2K${clipped}`);
    this.lastRenderAt = now();
  }

  /** 失败时清理进度行并返回总耗时文本 */
  fail() {
    this.stop();
    return formatSeconds(now() - this.startedAt);
  }
}
