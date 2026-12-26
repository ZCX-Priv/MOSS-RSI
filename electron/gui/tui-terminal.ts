// electron/gui/tui-terminal.ts
// 进入 TUI 模式时，拉起可见终端运行 `moss tui`。
// 命令构造为纯函数，spawn 独立封装，便于单测。

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { delimiter, join } from 'node:path';

interface TuiTerminalOptions {
  bunPath: string | null;
  mossJsPath: string;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
}

interface TuiTerminalPlan {
  cmd: string;
  args: string[];
  detached: boolean;
  windowsHide: boolean;
}

interface TuiTerminalResult {
  ok: boolean;
  error?: string;
}

function quoteSh(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function quotePowerShellSingle(value: string): string {
  return value.replace(/'/g, "''");
}

function resolveExecutable(name: string, env: NodeJS.ProcessEnv): string | null {
  const pathValue = env.PATH ?? env.Path ?? '';
  for (const dir of pathValue.split(delimiter)) {
    if (!dir) continue;
    const candidate = join(dir, name);
    try {
      if (existsSync(candidate)) return candidate;
    } catch {
      // 继续探测
    }
  }
  return null;
}

export function buildTuiTerminalPlan(options: TuiTerminalOptions): TuiTerminalPlan | null {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const bunPath = options.bunPath;
  if (!bunPath) return null;

  if (platform === 'win32') {
    // 正常退出（0）时 PowerShell 结束 → 终端标签自动关闭；非 0 错误暂停保留窗口便于查看。
    const script = [
      `& '${quotePowerShellSingle(bunPath)}' '${quotePowerShellSingle(options.mossJsPath)}' 'tui'`,
      'if ($LASTEXITCODE -ne 0) {',
      "  Write-Host ''",
      "  Read-Host 'MOSS TUI 启动失败，按回车键关闭窗口'",
      '}',
    ].join('\n');
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    const wt = resolveExecutable('wt.exe', env);
    if (wt) {
      return {
        cmd: wt,
        args: [
          'new-tab',
          '--title',
          'MOSS',
          '--',
          'powershell.exe',
          '-NoProfile',
          '-EncodedCommand',
          encoded,
        ],
        detached: true,
        windowsHide: false,
      };
    }
    return {
      cmd: 'cmd.exe',
      args: ['/c', 'start', '', 'powershell.exe', '-NoProfile', '-EncodedCommand', encoded],
      detached: true,
      windowsHide: true,
    };
  }

  const command = `${quoteSh(bunPath)} ${quoteSh(options.mossJsPath)} 'tui'`;

  if (platform === 'darwin') {
    const appleCommand = command.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    const script = [
      'tell application "Terminal"',
      '  activate',
      `  do script "${appleCommand}"`,
      'end tell',
    ].join('\n');
    return { cmd: 'osascript', args: ['-e', script], detached: true, windowsHide: false };
  }

  const candidates: Array<{ name: string; build: (exe: string) => string[] }> = [
    {
      name: 'x-terminal-emulator',
      build: (exe) => ['-e', exe, options.mossJsPath, 'tui'],
    },
    {
      name: 'gnome-terminal',
      build: (exe) => ['--title=MOSS', '--', exe, options.mossJsPath, 'tui'],
    },
    {
      name: 'konsole',
      build: (exe) => ['-e', exe, options.mossJsPath, 'tui'],
    },
    {
      name: 'xterm',
      build: (exe) => ['-T', 'MOSS', '-e', exe, options.mossJsPath, 'tui'],
    },
  ];
  for (const candidate of candidates) {
    const exe = resolveExecutable(candidate.name, env);
    if (!exe) continue;
    return {
      cmd: exe,
      args: candidate.build(bunPath),
      detached: true,
      windowsHide: false,
    };
  }
  return null;
}

export function spawnTuiTerminal(
  options: TuiTerminalOptions,
  extraEnv: NodeJS.ProcessEnv = {},
): Promise<TuiTerminalResult> {
  const plan = buildTuiTerminalPlan(options);
  if (!plan) {
    return Promise.resolve({ ok: false, error: '未找到可用的终端程序或 Bun 运行时' });
  }
  return new Promise((resolve) => {
    let settled = false;
    const child = spawn(plan.cmd, plan.args, {
      detached: plan.detached,
      stdio: 'ignore',
      windowsHide: plan.windowsHide,
      env: { ...process.env, ...options.env, ...extraEnv },
    });
    child.once('error', (err) => {
      if (settled) return;
      settled = true;
      resolve({ ok: false, error: err.message });
    });
    child.once('spawn', () => {
      if (settled) return;
      settled = true;
      try {
        child.unref();
      } catch {
        // 忽略
      }
      resolve({ ok: true });
    });
  });
}
