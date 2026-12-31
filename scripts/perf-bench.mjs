// scripts/perf-bench.mjs
// 本地性能基准：隔离数据目录启动后端，测量 spawn→health、模块启动耗时、轻量 API 延迟与内存。
// 仅使用 Node 内置能力（不新增依赖）；不触碰真实 ~/.moss 数据。
// 用法：
//   node scripts/perf-bench.mjs [--runs 3] [--port 7799] [--json]
// 输出：控制台摘要 + .cache/perf/<timestamp>.json（供前后对比/验收）。

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const args = process.argv.slice(2);
const argValue = (name, fallback) => {
  const idx = args.indexOf(name);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback;
};
const RUNS = Math.max(1, Number(argValue('--runs', '3')) || 3);
const BASE_PORT = Number(argValue('--port', '7799')) || 7799;
const PRINT_JSON = args.includes('--json');

function resolveBun() {
  const exe = process.platform === 'win32' ? 'bun.exe' : 'bun';
  const candidates = [];
  if (process.env.BUN_INSTALL) candidates.push(join(process.env.BUN_INSTALL, 'bin', exe));
  candidates.push(join(os.homedir(), '.bun', 'bin', exe));
  if (process.platform === 'win32' && process.env.APPDATA) {
    candidates.push(join(process.env.APPDATA, 'npm', 'node_modules', 'bun', 'bin', exe));
  }
  for (const dir of (process.env.PATH ?? '').split(process.platform === 'win32' ? ';' : ':')) {
    if (!dir) continue;
    candidates.push(join(dir, exe));
    candidates.push(join(dir, 'node_modules', 'bun', 'bin', exe));
  }
  for (const c of candidates) if (existsSync(c)) return c;
  return null;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitHealth(port, timeoutMs) {
  const started = performance.now();
  while (performance.now() - started < timeoutMs) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/health`, {
        signal: AbortSignal.timeout(1000),
      });
      if (res.ok) return performance.now() - started;
    } catch {
      // not ready yet
    }
    await sleep(25);
  }
  return null;
}

/** 用 keep-alive 连接测真实服务端延迟（Node fetch/undici 在 Windows 每次约 +13ms 连接开销） */
function measureLatency(port, path, count = 30) {
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  const samples = [];
  let status = 0;
  let lastBytes = 0;
  return new Promise((resolvePromise) => {
    let i = 0;
    const next = () => {
      if (i >= count) {
        agent.destroy();
        samples.sort((a, b) => a - b);
        const pct = (p) =>
          samples[Math.min(samples.length - 1, Math.floor(samples.length * p))] ?? 0;
        const round = (n) => Math.round(n * 10) / 10;
        resolvePromise({
          status,
          p50: round(pct(0.5)),
          p95: round(pct(0.95)),
          p99: round(pct(0.99)),
          bytes: lastBytes,
        });
        return;
      }
      i += 1;
      const t0 = performance.now();
      let bytes = 0;
      const req = http.get({ host: '127.0.0.1', port, path, agent, timeout: 5000 }, (res) => {
        status = res.statusCode ?? 0;
        res.on('data', (chunk) => {
          bytes += chunk.length;
        });
        res.on('end', () => {
          lastBytes = bytes;
          samples.push(performance.now() - t0);
          next();
        });
      });
      req.on('timeout', () => req.destroy());
      req.on('error', () => {
        status = -1;
        samples.push(performance.now() - t0);
        next();
      });
    };
    next();
  });
}

function killTree(child) {
  if (!child || child.exitCode !== null) return;
  try {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
    } else {
      child.kill('SIGKILL');
    }
  } catch {
    // ignore
  }
}

async function runOnce(runIndex, bunPath) {
  const port = BASE_PORT + runIndex;
  const dataDir = mkdtempSync(join(os.tmpdir(), 'moss-perf-'));
  mkdirSync(join(dataDir, 'config'), { recursive: true });
  writeFileSync(
    join(dataDir, 'config', 'config.json'),
    JSON.stringify({
      version: 1,
      server: { host: '127.0.0.1', port, autoPort: false, locale: 'zh' },
      security: { authToken: '', bindLocalhostOnly: true },
      remote: { enabled: false },
      daemon: { enabled: true, logLevel: 'info' },
      update: { autoCheck: false, channel: 'stable', checkIntervalHours: 24 },
      agent: { defaultModel: '', maxTokens: 8192, maxTurns: 0, workingDirectory: '' },
      tools: {},
      mcpServers: {},
    }),
    'utf8',
  );
  const bootAt = Date.now();
  const child = spawn(bunPath, ['src/main.ts', 'start', '--foreground', '--log-level', 'info'], {
    cwd: ROOT,
    env: { ...process.env, MOSS_DATA_DIR: dataDir, MOSS_BOOT_AT: String(bootAt) },
    stdio: ['ignore', 'ignore', 'pipe'],
    windowsHide: true,
  });
  let stderrTail = '';
  child.stderr?.on('data', (chunk) => {
    stderrTail = (stderrTail + String(chunk)).slice(-4000);
  });
  try {
    const healthMs = await waitHealth(port, 15000);
    if (healthMs === null) {
      throw new Error(`backend not ready in 15s; stderr=${stderrTail}`);
    }
    const healthRes = await fetch(`http://127.0.0.1:${port}/api/health`);
    const health = await healthRes.json();
    const endpoints = [
      '/api/health',
      '/api/version',
      '/api/config',
      '/api/bootstrap',
      '/api/tools',
      '/api/skills',
      '/api/workspaces',
      '/api/logs?limit=200',
      '/api/tasks',
      '/api/usage/overview?range=7d',
    ];
    const latencies = {};
    for (const path of endpoints) {
      latencies[path] = await measureLatency(port, path);
    }
    const elapsedMs = Date.now() - bootAt;
    return {
      run: runIndex,
      spawnToHealthMs: Math.round(healthMs * 10) / 10,
      spawnToReadyMs: elapsedMs,
      health: {
        modules: health.modules,
        moduleStates: health.moduleStates,
        startup: health.startup,
      },
      latencies,
      rssMb: Math.round((process.memoryUsage().rss / 1024 / 1024) * 10) / 10,
    };
  } finally {
    killTree(child);
    await sleep(150);
    try {
      rmSync(dataDir, { recursive: true, force: true });
    } catch {
      // Windows 偶发句柄延迟
    }
  }
}

async function main() {
  const bunPath = resolveBun();
  if (!bunPath) {
    console.error('bun executable not found');
    process.exit(1);
  }
  const results = [];
  for (let i = 0; i < RUNS; i++) {
    const result = await runOnce(i, bunPath);
    results.push(result);
    if (!PRINT_JSON) {
      const startup = result.health.startup;
      console.log(
        `[perf #${i + 1}] spawn→health=${result.spawnToHealthMs}ms ready=${result.spawnToReadyMs}ms ` +
          `critical=${Math.round(startup?.marks?.['critical.ready'] ?? 0)}ms ` +
          `modules=${result.health.modules} lag=${startup?.maxEventLoopLagMs ?? '?'}ms`,
      );
      for (const [path, stat] of Object.entries(result.latencies)) {
        console.log(
          `  ${path} [${stat.status}] p50=${stat.p50}ms p95=${stat.p95}ms p99=${stat.p99}ms bytes=${stat.bytes ?? 0}`,
        );
      }
    }
  }
  const summary = {
    at: new Date().toISOString(),
    platform: process.platform,
    arch: process.arch,
    cpus: os.cpus().length,
    totalMemMb: Math.round(os.totalmem() / 1024 / 1024),
    runs: results,
  };
  const outDir = join(ROOT, '.cache', 'perf');
  mkdirSync(outDir, { recursive: true });
  const outFile = join(outDir, `${Date.now()}.json`);
  writeFileSync(outFile, JSON.stringify(summary, null, 2), 'utf8');
  if (PRINT_JSON) console.log(JSON.stringify(summary, null, 2));
  else console.log(`\nSaved: ${outFile}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
