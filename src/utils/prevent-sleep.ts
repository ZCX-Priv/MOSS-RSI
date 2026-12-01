// src/utils/prevent-sleep.ts
// 系统级防休眠：让 MOSS 后端持有「阻止系统进入睡眠」的常驻状态/子进程。
//
// 各平台实现：
//   - Windows：bun:ffi 调 kernel32!SetThreadExecutionState（不启动 PowerShell）
//   - macOS：caffeinate -i -w <moss pid>
//   - Linux：systemd-inhibit --what=sleep:idle ...（用 kill -0 轮询父进程，父进程退出即释放）
//
// 只阻止「系统睡眠」，不阻止关屏（不含 ES_DISPLAY_REQUIRED / caffeinate -d）。
// macOS/Linux 子进程都监视 MOSS 的 pid：即使 MOSS 被强杀，防休眠也会随之解除。

import type { Logger } from '../core/types';

interface KeepAwakeChild {
  kill(signal?: number | NodeJS.Signals): void;
  pid?: number;
}

let child: KeepAwakeChild | null = null;
let activePlatform: string | null = null;
let lastWarned = false;
let windowsRequested = false;
let windowsApi: ((flags: number) => number) | null = null;

/** Windows：懒加载 kernel32!SetThreadExecutionState（避免 PowerShell 被杀软关注） */
async function ensureWindowsApi(): Promise<((flags: number) => number) | null> {
  if (windowsApi) return windowsApi;
  try {
    const { dlopen, FFIType } = await import('bun:ffi');
    const k32 = dlopen('kernel32.dll', {
      SetThreadExecutionState: { args: [FFIType.u32], returns: FFIType.u32 },
    });
    windowsApi = (flags: number): number =>
      Number(k32.symbols.SetThreadExecutionState(flags));
    return windowsApi;
  } catch {
    return null;
  }
}

/** 构造 macOS/Linux 的常驻命令；Windows 由原生 API 处理 */
function buildCommand(): { cmd: string[]; label: string } | null {
  const pid = process.pid;
  if (process.platform === 'darwin') {
    return { cmd: ['caffeinate', '-i', '-w', String(pid)], label: 'caffeinate' };
  }
  if (process.platform === 'linux') {
    return {
      cmd: [
        'systemd-inhibit',
        '--what=sleep:idle',
        '--who=MOSS',
        '--why=MOSS keep awake',
        'sh',
        '-c',
        `while kill -0 ${pid} 2>/dev/null; do sleep 5; done`,
      ],
      label: 'systemd-inhibit',
    };
  }
  return null;
}

/**
 * 应用/解除防休眠（幂等）。
 * 失败不抛错：只记录一次 warn，功能降级为「不阻止休眠」，不影响后端主流程。
 */
export function applyPreventSleep(enabled: boolean, logger?: Logger): void {
  if (!enabled) {
    disposePreventSleep(logger);
    return;
  }
  if (process.platform === 'win32') {
    if (windowsRequested) return;
    windowsRequested = true;
    void ensureWindowsApi().then((api) => {
      if (!windowsRequested) return;
      if (!api) {
        if (!lastWarned) {
          lastWarned = true;
          logger?.warn('prevent-sleep: failed to load SetThreadExecutionState');
        }
        return;
      }
      // ES_CONTINUOUS | ES_SYSTEM_REQUIRED
      api(0x80000001);
      activePlatform = 'SetThreadExecutionState';
      logger?.info('prevent-sleep: enabled', {
        platform: process.platform,
        helper: activePlatform,
      });
    });
    return;
  }
  if (child) return;
  const command = buildCommand();
  if (!command) {
    if (!lastWarned) {
      lastWarned = true;
      logger?.warn('prevent-sleep: unsupported platform', { platform: process.platform });
    }
    return;
  }
  try {
    const proc = Bun.spawn(command.cmd, {
      stdin: 'ignore',
      stdout: 'ignore',
      stderr: 'ignore',
      windowsHide: true,
    });
    child = proc as unknown as KeepAwakeChild;
    activePlatform = command.label;
    logger?.info('prevent-sleep: enabled', {
      platform: process.platform,
      helper: command.label,
      pid: child.pid,
    });
  } catch (err) {
    if (!lastWarned) {
      lastWarned = true;
      logger?.warn('prevent-sleep: failed to start helper', {
        platform: process.platform,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
}

/** 释放防休眠句柄（进程退出/配置关闭时调用） */
export function disposePreventSleep(logger?: Logger): void {
  if (process.platform === 'win32') {
    windowsRequested = false;
    if (windowsApi) windowsApi(0x80000000); // ES_CONTINUOUS：清除防休眠标志
    if (activePlatform) {
      logger?.info('prevent-sleep: disabled', { helper: activePlatform });
      activePlatform = null;
    }
    return;
  }
  if (!child) return;
  const proc = child;
  child = null;
  try {
    proc.kill();
  } catch {
    // 已退出
  }
  if (activePlatform) {
    logger?.info('prevent-sleep: disabled', { helper: activePlatform });
    activePlatform = null;
  }
}
