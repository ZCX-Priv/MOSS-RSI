// UI/TUI/scripts/dev.mjs
// TUI 开发模式：构建 → 确保后端可用 → 启动终端界面。
//
// 用法：
//   npm run dev:tui                     # 一次构建 + 启动（后端没有则自动拉起）
//   npm run dev:tui -- --cwd D:\proj    # 透传参数给 TUI
//   npm run dev:tui -- --watch          # 监听 src 变化，重建后自动重启 TUI
//
// 约定：
// - 已有健康后端时复用，退出时不会关闭别人的后端；
// - 由本脚本拉起的后端日志写入 UI/TUI/.cache/backend.log，不污染 alt-screen；
// - 必须在真实 TTY 中运行（管道/重定向会直接退出）。
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';

import { context } from 'esbuild';

import {
  BACKEND_LOG,
  findLiveBackend,
  killTree,
  REPO_ROOT,
  startBackend,
  stopBackend,
  tuiEntryPath,
  waitForBackend,
} from './backend.mjs';
import { buildTui, createBuildOptions } from './build.mjs';

const rawArgs = process.argv.slice(2);
const watch = rawArgs.includes('--watch');
const passArgs = rawArgs.filter((arg) => arg !== '--watch');

/** 从透传参数中取 `--api`（存在时不再自动注入）。 */
function apiArgOf(args) {
  const index = args.indexOf('--api');
  return index >= 0 ? args[index + 1] : undefined;
}

/** TUI 子进程与后端所有权。 */
let tuiChild;
let ownedBackend;
let stopping = false;
let restarting = false;
let builtOnce = false;

function log(message) {
  console.log(`[tui-dev] ${message}`);
}

/** 打印后端日志尾部：启动超时/失败时直接看到根因，不用去翻文件。 */
function printBackendLogTail(lines = 20) {
  try {
    const tail = readFileSync(BACKEND_LOG, 'utf8').trimEnd().split(/\r?\n/).slice(-lines);
    console.error(`[tui-dev] 后端日志尾部（${BACKEND_LOG}）：`);
    for (const line of tail) console.error(`  ${line}`);
  } catch {
    console.error(`[tui-dev] 后端日志不可读：${BACKEND_LOG}`);
  }
}

/** 清理并退出。 */
function cleanup(code = 0) {
  if (stopping) return;
  stopping = true;
  killTree(tuiChild);
  tuiChild = undefined;
  stopBackend(ownedBackend);
  process.exit(code);
}

process.on('SIGINT', () => cleanup(0));
process.on('SIGTERM', () => cleanup(0));

/** 后端进程是否已退出（正常退出码或信号终止）。 */
function backendExited(child) {
  return (
    child !== undefined && child !== null && (child.exitCode !== null || child.signalCode !== null)
  );
}

/** TUI 非 0 退出时：若后端此刻不可达，打印后端日志尾部方便定位根因。 */
async function reportBackendUnreachable() {
  const live = await findLiveBackend();
  if (live !== null) return;
  console.error('[tui-dev] TUI 退出时后端不可达，后端日志尾部：');
  printBackendLogTail();
}

/** 启动 TUI 进程。 */
function startTui(apiBase, apiProvided) {
  if (!existsSync(tuiEntryPath())) {
    console.error(`[tui-dev] 构建产物不存在：${tuiEntryPath()}，请先 npm run build`);
    cleanup(1);
    return;
  }
  const args = [
    tuiEntryPath(),
    ...(apiProvided || apiBase === undefined ? [] : ['--api', apiBase]),
    ...passArgs,
  ];
  log(`starting TUI (${process.execPath})${apiBase === undefined ? '' : ` → ${apiBase}`}`);
  const child = spawn(process.execPath, args, {
    stdio: 'inherit',
    cwd: REPO_ROOT,
    env: process.env,
  });
  tuiChild = child;
  child.on('exit', (code) => {
    tuiChild = undefined;
    if (restarting || stopping) return;
    const exitCode = code ?? 0;
    log(`TUI exited (code=${exitCode})`);
    if (exitCode === 0) {
      cleanup(0);
      return;
    }
    void reportBackendUnreachable().finally(() => cleanup(exitCode));
  });
}

/** 准备后端，返回 apiBase（可能为 undefined = 由 TUI 自行发现）。 */
async function ensureBackend(apiProvided) {
  if (apiProvided) {
    log(`using provided api: ${apiArgOf(passArgs)}`);
    return apiArgOf(passArgs);
  }
  const live = await findLiveBackend();
  if (live !== null) {
    log(`reusing running backend on :${live.port} (PID ${live.pid})`);
    return `http://127.0.0.1:${live.port}`;
  }
  log('starting backend (bun --watch src/main.ts, logs → UI/TUI/.cache/backend.log)');
  ownedBackend = startBackend();
  ownedBackend.once('exit', (code) => {
    if (stopping) return;
    log(`backend exited (code=${code ?? 0})，日志：${BACKEND_LOG}`);
  });
  const port = await waitForBackend({ timeoutMs: 45_000, child: ownedBackend });
  if (port === null) {
    if (backendExited(ownedBackend)) {
      const code = ownedBackend.exitCode ?? ownedBackend.signalCode;
      console.error(`[tui-dev] 后端进程提前退出（code=${code}），可能是单实例冲突或启动失败。`);
    } else {
      console.error('[tui-dev] 后端启动超时。请查看 UI/TUI/.cache/backend.log 或 ~/.moss/logs。');
    }
    printBackendLogTail();
    cleanup(1);
    return undefined;
  }
  log(`backend ready on :${port}`);
  return `http://127.0.0.1:${port}`;
}

/** watch 模式：重建成功后重启 TUI（保留后端）。 */
function restartTui(apiBase, apiProvided) {
  if (restarting) return;
  restarting = true;
  log('change detected, restarting TUI...');
  const previous = tuiChild;
  tuiChild = undefined;
  killTree(previous);
  setTimeout(() => {
    restarting = false;
    startTui(apiBase, apiProvided);
  }, 200);
}

async function main() {
  if (!process.stdin.isTTY) {
    console.error('[tui-dev] 需要交互式终端（TTY）。请在 Windows Terminal / PowerShell 窗口运行。');
    process.exit(1);
  }

  const apiProvided = apiArgOf(passArgs) !== undefined;

  if (!watch) {
    // 构建前置：编译错误立即暴露，且不在「后端就绪」与「TUI 探测」之间插入构建空窗
    await buildTui();
    const apiBase = await ensureBackend(apiProvided);
    startTui(apiBase, apiProvided);
    return;
  }

  const apiBase = await ensureBackend(apiProvided);
  log('watch mode: 监听 UI/TUI/src（重建后自动重启 TUI）');
  const ctx = await context({
    ...createBuildOptions(),
    logLevel: 'warning',
    plugins: [
      {
        name: 'tui-watch-restart',
        setup(buildApi) {
          buildApi.onEnd((result) => {
            if (result.errors.length > 0) return;
            if (!builtOnce) {
              builtOnce = true;
              log('initial build done.');
              startTui(apiBase, apiProvided);
              return;
            }
            restartTui(apiBase, apiProvided);
          });
        },
      },
    ],
  });
  await ctx.watch();
}

main().catch((error) => {
  console.error(
    `[tui-dev] ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`,
  );
  cleanup(1);
});
