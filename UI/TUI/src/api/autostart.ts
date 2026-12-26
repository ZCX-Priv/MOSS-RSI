// UI/TUI/src/api/autostart.ts
// 后端自举：TUI 在拿不到健康后端时直接拉起后端入口（不依赖公开 CLI 子命令）。
//
// 解析顺序：
//   1) `--api` 显式地址（等待预算内轮询到健康即用）；
//   2) `~/.moss/moss.pid` 记录的端口（健康即用）——修复后端 `--watch` 重启 / 端口漂移后旧 `--api` 失效；
//   3) 未给 `--api` 且以上都不可用 → 以官方 CLI 的 `start`（daemon）自举，轮询 PID 文件 + `/api/health`。
//
// 约束：
// - 显式 `--api` 不可达时**不**另起后端：显式地址意味着调用方（dev 脚本 / CI）拥有后端所有权，
//   自举会与其 `bun --watch` 争单实例锁。
// - 健康判定不是单次探针：内核在端口监听后仍会跑 deferred 模块 / warmup / MCP 连接，
//   事件循环可能短暂繁忙（/api/health 超过单次超时），故在截止时间内轮询重试。
// - 自举只执行 `bun <entry> start`，不新增服务端逻辑，TUI 仍是纯协议客户端。
// - 诊断信息只写 stderr，不污染 `--probe` 的 stdout JSON。
import { type ChildProcess, spawn } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { mossDataDir } from '../store/prefs';
import { type MossBackendTarget, MossHttpClient, resolveBackendTarget } from './http';

/** 自举等待上限：后端冷启动 + 首次配置播种远低于该值。 */
const AUTOSTART_TIMEOUT_MS = 30_000;
/** PID / health 轮询间隔。 */
const POLL_INTERVAL_MS = 250;
/**
 * 显式 `--api` 的可及性等待预算（对齐 WebUI dev 的 30s 等待窗口）：
 * 调用方刚报就绪，但后端仍可能在做启动后收尾（deferred 模块 / warmup / MCP 连接）。
 */
const EXPLICIT_WAIT_MS = 30_000;
/** 未显式指定时，给 PID 文件内既有实例（`--watch` 重启 / 端口漂移）的短暂重试窗口。 */
const DISCOVER_GRACE_MS = 3_000;

const IS_WIN = process.platform === 'win32';

/** 后端解析结果：成功给 target，失败给可直接展示的中文原因。 */
interface BackendResolution {
  readonly target?: MossBackendTarget;
  readonly error?: string;
}

/** 后端解析阶段提示（交互模式交给启动画面展示，非交互模式写 stderr）。 */
export interface BackendNotice {
  readonly kind: 'waiting' | 'fallback-port' | 'autostart';
  readonly text: string;
}

/** 后端解析选项。 */
interface EnsureBackendOptions {
  readonly onNotice?: (notice: BackendNotice) => void;
}

/** 轮询命中的后端：地址 + 是否经由 PID 文件发现。 */
interface ReachableBackend {
  readonly target: MossBackendTarget;
  readonly viaPid: boolean;
}

/** 健康探测（构造轻量客户端，不持有连接）。 */
async function isHealthy(target: MossBackendTarget): Promise<boolean> {
  return new MossHttpClient(target).healthy();
}

/** 包根：产物 dist/tui/index.mjs 上两级（dev 仓库与 npm 安装布局一致）。 */
function packageRoot(): string {
  return resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
}

/** 后端入口：dev 优先源码（避免挂到过期构建产物），打包态回退 dist/main.js。 */
function backendEntry(root: string): string | undefined {
  const source = join(root, 'src', 'main.ts');
  if (existsSync(source)) return source;
  const built = join(root, 'dist', 'main.js');
  if (existsSync(built)) return built;
  return undefined;
}

/** bun 可执行文件（候选顺序与 bin/moss.js 的 resolveBunExecutable 保持一致）。 */
function resolveBunBinary(): string | undefined {
  const exe = IS_WIN ? 'bun.exe' : 'bun';
  const candidates: string[] = [];
  const explicit = process.env.MOSS_BUN_BINARY?.trim() || process.env.BUN_PATH?.trim();
  if (explicit !== undefined && explicit !== '') candidates.push(resolve(explicit));
  const install = process.env.BUN_INSTALL?.trim();
  if (install !== undefined && install !== '') candidates.push(join(install, 'bin', exe));
  candidates.push(join(homedir(), '.bun', 'bin', exe));
  if (IS_WIN && process.env.APPDATA !== undefined) {
    candidates.push(join(process.env.APPDATA, 'npm', 'node_modules', 'bun', 'bin', exe));
    candidates.push(join(process.env.APPDATA, 'npm', 'node_modules', '@oven', 'bun', 'bin', exe));
  }
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (dir === '') continue;
    candidates.push(join(dir, exe));
    candidates.push(join(dir, 'node_modules', 'bun', 'bin', exe));
  }
  return candidates.find((candidate) => existsSync(candidate));
}

/**
 * 以官方 CLI 的 daemon 模式拉起后端并等待健康。
 *
 * `bun <entry> start` 会 fork 出脱离终端的守护进程、写 `moss.pid` 后退出；
 * 因此这里以「PID 文件 + /api/health」为准轮询，而不是等子进程活着。
 * @returns 健康后端；失败返回可直接展示的原因。
 */
async function startManagedBackend(): Promise<BackendResolution> {
  const root = packageRoot();
  const entry = backendEntry(root);
  if (entry === undefined) {
    return {
      error: `未找到后端入口（${join(root, 'src', 'main.ts')} 或 ${join(root, 'dist', 'main.js')}），请先运行 npm run build。`,
    };
  }
  const bun = resolveBunBinary();
  if (bun === undefined) {
    return {
      error: '找不到 Bun 可执行文件，无法自动启动后端。请安装 Bun >= 1.1.0（或用 BUN_PATH 指定）。',
    };
  }

  const logDir = join(mossDataDir(), 'logs');
  mkdirSync(logDir, { recursive: true });
  const logPath = join(logDir, 'tui-autostart.log');

  // 日志落到数据目录，绝不继承终端（否则会破坏 alt-screen）；
  // 子进程持有独立 fd 副本，父进程 spawn 后即可关闭。
  const fd = openSync(logPath, 'a');
  let child: ChildProcess;
  try {
    child = spawn(bun, [entry, 'start'], {
      cwd: root,
      detached: true,
      windowsHide: true,
      stdio: ['ignore', fd, fd],
      env: { ...process.env },
    });
  } catch (error) {
    closeSync(fd);
    return { error: `启动后端失败：${error instanceof Error ? error.message : String(error)}` };
  }
  closeSync(fd);
  child.unref();

  // 用对象承载退出码：回调赋值不会被 TS 的控制流收窄误判。
  const state: { exitCode: number | null } = { exitCode: null };
  child.once('exit', (code) => {
    state.exitCode = code ?? 0;
  });

  const deadline = Date.now() + AUTOSTART_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const target = resolveBackendTarget();
    if (target !== undefined && (await isHealthy(target))) return { target };
    if (state.exitCode !== null && state.exitCode !== 0) break;
    await new Promise((resolvePromise) => setTimeout(resolvePromise, POLL_INTERVAL_MS));
  }

  const reason = state.exitCode === null ? '等待超时' : `启动进程退出码 ${state.exitCode}`;
  return {
    error: `自动启动后端失败（${reason}）。自举日志：${logPath}；后端日志目录：${logDir}。`,
  };
}

/**
 * 截止时间内轮询后端可及性：先探显式地址（若有），再重读 PID 文件探测
 * （后端可能因 `--watch` 重启 / 端口漂移换了端口）。任一健康即返回。
 * @returns 命中的后端；截止仍不可达返回 undefined。
 */
async function waitForReachable(
  explicitTarget: MossBackendTarget | undefined,
  timeoutMs: number,
  onWait?: () => void,
): Promise<ReachableBackend | undefined> {
  const deadline = Date.now() + timeoutMs;
  let announced = false;
  for (;;) {
    if (explicitTarget !== undefined && (await isHealthy(explicitTarget))) {
      return { target: explicitTarget, viaPid: false };
    }
    const discovered = resolveBackendTarget();
    // 与显式地址相同则不重复探测（同一端口再探一次只会白白翻倍等待）
    if (
      discovered !== undefined &&
      discovered.baseUrl !== explicitTarget?.baseUrl &&
      (await isHealthy(discovered))
    ) {
      return { target: discovered, viaPid: true };
    }
    if (Date.now() >= deadline) return undefined;
    if (!announced) {
      announced = true;
      onWait?.();
    }
    await new Promise((resolvePromise) => setTimeout(resolvePromise, POLL_INTERVAL_MS));
  }
}

/**
 * 解析可用后端：显式 `--api`（等待预算内轮询）→ PID 文件 → （仅未显式指定时）自举。
 * @param apiArg - `--api` 参数值（可选）。
 * @param options - 可选的阶段提示回调（启动画面使用；未传时写 stderr）。
 */
export async function ensureBackendTarget(
  apiArg?: string,
  options: EnsureBackendOptions = {},
): Promise<BackendResolution> {
  const notify = (notice: BackendNotice): void => {
    if (options.onNotice) options.onNotice(notice);
    else process.stderr.write(notice.text);
  };
  const explicit = apiArg?.trim();
  const hasExplicit = explicit !== undefined && explicit !== '';
  const explicitTarget = hasExplicit ? resolveBackendTarget(explicit) : undefined;

  if (hasExplicit) {
    if (explicitTarget !== undefined) {
      const found = await waitForReachable(explicitTarget, EXPLICIT_WAIT_MS, () => {
        notify({
          kind: 'waiting',
          text: `[moss-tui] 等待后端就绪：${explicitTarget.baseUrl}\n`,
        });
      });
      if (found !== undefined) {
        if (found.viaPid && found.target.baseUrl !== explicitTarget.baseUrl) {
          notify({
            kind: 'fallback-port',
            text: `[moss-tui] --api ${explicitTarget.baseUrl} 不可达，改用 PID 文件中的 :${found.target.port}\n`,
          });
        }
        return { target: found.target };
      }
    } else {
      // 非法 --api 地址：仍尝试 PID 文件发现一次；失败直接报错，不自动拉起后端
      const discovered = resolveBackendTarget();
      if (discovered !== undefined && (await isHealthy(discovered))) {
        return { target: discovered };
      }
    }
    return { error: `后端不可达：${explicit}（PID 文件中的端口也不可达）。` };
  }

  // 未显式指定：先给 PID 文件里的既有实例一个重启/漂移窗口，避免误判后自举撞单实例锁
  const found = await waitForReachable(undefined, DISCOVER_GRACE_MS);
  if (found !== undefined) return { target: found.target };

  notify({
    kind: 'autostart',
    text: '[moss-tui] 未发现运行中的 MOSS 后端，正在自动启动...\n',
  });
  return startManagedBackend();
}
