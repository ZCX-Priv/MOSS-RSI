// UI/TUI/scripts/backend.mjs
// MOSS 后端生命周期助手（供 dev:tui / 在线验证脚本复用）。
//
// 设计要点：
// 1. 复用优先：已有健康后端时绝不重复启动（MOSS 是单实例）。
// 2. 不污染终端：拉起的后端 stdout/stderr 写入 UI/TUI/.cache/backend.log，
//    绝不继承到 TUI 的 alt-screen。
// 3. 端口以 ~/.moss/moss.pid 为准（配置端口可能因占用漂移）。
import { spawn, spawnSync } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
/** 仓库根目录（UI/TUI/scripts → 上三级）。 */
export const REPO_ROOT = resolve(HERE, '..', '..', '..');
/** 后端日志（不进入 TUI 终端）。 */
export const BACKEND_LOG = resolve(HERE, '..', '.cache', 'backend.log');

const IS_WIN = process.platform === 'win32';

/** MOSS 数据目录（MOSS_DATA_DIR 覆盖，默认 ~/.moss）。 */
export function mossDataDir() {
  const override = process.env.MOSS_DATA_DIR?.trim();
  return override ? override : resolve(homedir(), '.moss');
}

/** 读取 PID 文件快照：{ pid, port } | null。 */
export function readPidSnapshot() {
  try {
    const info = JSON.parse(readFileSync(resolve(mossDataDir(), 'moss.pid'), 'utf8'));
    const pid = Number(info?.pid);
    const port = Number(info?.port);
    if (!Number.isInteger(pid) || pid <= 0) return null;
    return { pid, port: Number.isInteger(port) && port > 0 && port <= 65535 ? port : null };
  } catch {
    return null;
  }
}

/** 读取配置端口（~/.moss 优先，回退项目 config）。 */
export function configuredPort() {
  const candidates = [
    resolve(mossDataDir(), 'config', 'config.json'),
    resolve(REPO_ROOT, 'config', 'config.json'),
  ];
  for (const path of candidates) {
    try {
      const parsed = JSON.parse(readFileSync(path, 'utf8'));
      const port = parsed?.server?.port;
      if (Number.isInteger(port) && port > 0 && port <= 65535) return port;
    } catch {
      // 下一个候选
    }
  }
  return 7766;
}

/** 探测端口是否是就绪的 MOSS（/api/health 200）。 */
export async function isBackendReady(port, timeoutMs = 1500) {
  if (!Number.isInteger(port) || port <= 0) return false;
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/health`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    return response.ok;
  } catch {
    return false;
  }
}

/** 查找已在运行且健康的后端：{ pid, port } | null。 */
export async function findLiveBackend() {
  const snapshot = readPidSnapshot();
  if (snapshot?.port && (await isBackendReady(snapshot.port)))
    return { pid: snapshot.pid, port: snapshot.port };
  const fallback = configuredPort();
  if (await isBackendReady(fallback)) return { pid: snapshot?.pid ?? 0, port: fallback };
  return null;
}

/**
 * 解析 bun 启动命令。
 *
 * 不能依赖 `where bun` 的输出来拼路径：Windows 中文用户名下 where 返回的是
 * 系统代码页（GBK），Node 按 UTF-8 解码会得到乱码路径。这里优先探测已知安装
 * 位置，最后才回落到 PATH 解析（需要 shell）。
 * @returns {{ command: string, shell: boolean }}
 */
export function resolveBunCommand() {
  const explicit = process.env.BUN_PATH?.trim();
  if (explicit) return { command: explicit, shell: /\.(cmd|bat)$/i.test(explicit) };

  const candidates = [
    resolve(homedir(), '.bun', 'bin', IS_WIN ? 'bun.exe' : 'bun'),
    resolve(
      process.env.APPDATA ?? '',
      'npm',
      'node_modules',
      'bun',
      'bin',
      IS_WIN ? 'bun.exe' : 'bun',
    ),
    '/usr/local/bin/bun',
    '/opt/homebrew/bin/bun',
  ];
  for (const candidate of candidates) {
    if (candidate !== '' && existsSync(candidate)) return { command: candidate, shell: false };
  }

  // 最后回落：交给 shell 解析 PATH（npm 安装的 bun 通常是 .cmd 垫片）。
  const probe = spawnSync('bun --version', { encoding: 'utf8', shell: true, windowsHide: true });
  if (probe.status === 0) return { command: 'bun', shell: true };

  throw new Error('找不到 Bun。请安装 Bun >= 1.1.0，或用 BUN_PATH 指定 bun 可执行文件。');
}

/** 确认 bun 可用，返回启动方式。 */
export function requireBun() {
  return resolveBunCommand();
}

/** Windows shell 命令行参数转义。 */
function quoteArg(value) {
  return /[\s"]/.test(value) ? `"${value.replace(/"/g, '\\"')}"` : value;
}

/**
 * 启动后端（源码 watch 模式，与 scripts/dev.mjs 一致）。
 * 日志写入 UI/TUI/.cache/backend.log，stdio 不继承终端。
 * @returns {import('node:child_process').ChildProcess}
 */
export function startBackend() {
  const bun = requireBun();
  mkdirSync(dirname(BACKEND_LOG), { recursive: true });
  const fd = openSync(BACKEND_LOG, 'a');
  const args = [
    'run',
    '--watch',
    resolve(REPO_ROOT, 'src', 'main.ts'),
    'start',
    '--foreground',
    '--log-level',
    'debug',
  ];
  const options = {
    cwd: REPO_ROOT,
    env: { ...process.env, MOSS_DEV: '1' },
    stdio: ['ignore', fd, fd],
    windowsHide: true,
  };
  // shell 模式走命令行字符串（对 .cmd 垫片有效）；否则直接 spawn 真实可执行文件。
  const child = bun.shell
    ? spawn([bun.command, ...args].map(quoteArg).join(' '), { ...options, shell: true })
    : spawn(bun.command, args, options);
  child.on('exit', () => {
    try {
      closeSync(fd);
    } catch {
      // 已关闭
    }
  });
  return child;
}

/** 轮询等待既有健康后端（后端子进程提前退出时用于复用兜底）：{ pid, port } | null。 */
async function waitForLiveBackend(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const live = await findLiveBackend();
    if (live !== null) return live;
    if (Date.now() >= deadline) return null;
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 250));
  }
}

/**
 * 等待后端就绪，返回实际端口（失败返回 null）。
 *
 * 传入 `child`（本次拉起的后端子进程）时感知其提前退出：单实例冲突 / 入口报错等场景
 * 立即结束等待而不是空转满超时；退出前再给既有实例一个短恢复窗口（健康则直接复用），
 * 避免「既有后端短暂繁忙 → findLiveBackend 漏判 → 第二个后端被锁挡掉」被误报成失败。
 * @param {{ timeoutMs?: number, child?: import('node:child_process').ChildProcess | null }} options
 */
export async function waitForBackend({ timeoutMs = 45_000, child = null } = {}) {
  const fallback = configuredPort();
  const deadline = Date.now() + timeoutMs;
  let exited = false;
  const onExit = () => {
    exited = true;
  };
  if (child !== null) {
    if (child.exitCode !== null || child.signalCode !== null) exited = true;
    else child.once('exit', onExit);
  }
  try {
    while (Date.now() < deadline) {
      if (exited) {
        const live = await waitForLiveBackend(5_000);
        return live !== null ? live.port : null;
      }
      const snapshot = readPidSnapshot();
      if (snapshot?.port && (await isBackendReady(snapshot.port))) return snapshot.port;
      if (await isBackendReady(fallback)) return fallback;
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 250));
    }
    return null;
  } finally {
    child?.off('exit', onExit);
  }
}

/** 停止由本进程启动的后端（不会误杀外部后端）。 */
export function stopBackend(child) {
  if (child === undefined || child === null || child.exitCode !== null) return;
  try {
    if (IS_WIN) {
      spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
      });
    } else {
      child.kill('SIGTERM');
    }
  } catch {
    // 已退出
  }
}

/** 以 taskkill 杀进程树（TUI watch 重启用）。 */
export function killTree(child) {
  if (child === undefined || child === null || child.exitCode !== null) return;
  try {
    if (IS_WIN) {
      spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
      });
    } else {
      child.kill('SIGTERM');
    }
  } catch {
    // 已退出
  }
}

/** 是否存在 TUI 构建产物。 */
export function tuiEntryPath() {
  return resolve(REPO_ROOT, 'dist', 'tui', 'index.mjs');
}

/** 构建产物是否存在。 */
export function hasTuiBuild() {
  return existsSync(tuiEntryPath());
}
