// src/cli/cli-registration.ts
// 公开命令行入口注册：单一分发器 bin/moss.js + 平台 shell 入口。
// - Windows：moss.cmd、PowerShell profile 标记块（function moss），并清理旧冒号别名；
// - POSIX：moss 可执行 shim（moss tui / moss gui / moss webui 由参数分发），并清理旧冒号 shim。
// 所有外部副作用（PATH/AutoRun 读写/通知）均可注入，供单测在临时目录运行。

import { spawnSync } from 'node:child_process';
import {
  accessSync,
  chmodSync,
  constants,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export interface WindowsRegistryOps {
  readUserPath: () => string | null;
  writeUserPath: (value: string) => boolean;
  notifyEnvironment: () => void;
}

export interface WindowsAutoRunOps {
  read: () => { value: string; type: 'REG_SZ' | 'REG_EXPAND_SZ' } | null;
  write: (value: string, type: 'REG_SZ' | 'REG_EXPAND_SZ') => boolean;
}

interface ShellRegistrationOptions {
  platform?: NodeJS.Platform;
  homeDir?: string;
  env?: NodeJS.ProcessEnv;
  /** 后端包根下的 bin/moss.js 绝对路径 */
  mossJsPath: string;
  /** 可执行 bun 绝对路径 */
  bunPath: string;
  /** Electron 可执行文件（打包态必填） */
  electronExe?: string;
  /** 后端/应用包根 */
  appRoot: string;
  /** 开发态 Electron 入口（electron-dist/main.cjs） */
  appMain?: string;
  /** 打包态 Linux .desktop 图标 */
  iconPath?: string;
  isPackaged?: boolean;
  /** 测试隔离用：覆盖 LOCALAPPDATA / shim 目录 / 注册表与 AutoRun 操作 */
  localAppDataDir?: string;
  documentsDir?: string;
  shimDir?: string;
  registry?: WindowsRegistryOps;
  autoRun?: WindowsAutoRunOps;
}

export interface ShellRegistrationResult {
  ok: boolean;
  shimPath: string | null;
  pathUpdated: boolean;
  message: string;
}

const POWER_SHELL_BEGIN = '# >>> MOSS CLI aliases >>>';
const POWER_SHELL_END = '# <<< MOSS CLI aliases <<<';

function quoteCmd(value: string): string {
  return `"${value.replace(/"/g, '""')}"`;
}

function quoteSh(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function quotePowerShellSingle(value: string): string {
  return value.replace(/'/g, "''");
}

function encodePowerShell(script: string): string {
  return Buffer.from(script, 'utf16le').toString('base64');
}

function runPowerShell(
  script: string,
  timeoutMs = 12000,
): { status: number | null; stdout: string } {
  const result = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-EncodedCommand', encodePowerShell(script)],
    {
      windowsHide: true,
      encoding: 'utf8',
      timeout: timeoutMs,
    },
  );
  return { status: result.status, stdout: typeof result.stdout === 'string' ? result.stdout : '' };
}

/** 解码 PowerShell 输出的 UTF-8 Base64 文本（规避中文 Windows 控制台代码页乱码）。 */
function decodeBase64Utf8(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const decoded = Buffer.from(trimmed, 'base64').toString('utf8');
    return decoded.includes('\uFFFD') ? null : decoded;
  } catch {
    return null;
  }
}

// ============================================================================
// Windows 默认实现（真实注册表 / PowerShell）
// ============================================================================

function defaultReadUserPath(): string | null {
  const script = [
    "$ErrorActionPreference = 'SilentlyContinue'",
    "$value = [Environment]::GetEnvironmentVariable('Path', 'User')",
    'if ($null -eq $value) { exit 0 }',
    '[Console]::Out.Write([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($value)))',
  ].join('\n');
  const result = runPowerShell(script, 5000);
  if (result.status !== 0) return null;
  return decodeBase64Utf8(result.stdout);
}

function defaultWriteUserPath(value: string): boolean {
  const encoded = Buffer.from(value, 'utf8').toString('base64');
  const script = [
    "$ErrorActionPreference = 'Stop'",
    `$value = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encoded}'))`,
    "[Environment]::SetEnvironmentVariable('Path', $value, 'User')",
  ].join('\n');
  return runPowerShell(script).status === 0;
}

function defaultNotifyEnvironment(): void {
  const script = [
    "$ErrorActionPreference = 'Stop'",
    'Add-Type -Namespace MossGui -Name Native -MemberDefinition \'[DllImport("user32.dll", SetLastError=true, CharSet=CharSet.Auto)] public static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint Msg, UIntPtr wParam, string lParam, uint fuFlags, uint uTimeout, out UIntPtr lpdwResult);\'',
    '$result = [UIntPtr]::Zero',
    "[void][MossGui.Native]::SendMessageTimeout([IntPtr]0xffff, 0x1A, [UIntPtr]::Zero, 'Environment', 2, 5000, [ref]$result)",
  ].join('\n');
  runPowerShell(script, 8000);
}

function defaultReadAutoRun(): { value: string; type: 'REG_SZ' | 'REG_EXPAND_SZ' } | null {
  const script = [
    "$ErrorActionPreference = 'SilentlyContinue'",
    "$key = Get-Item 'HKCU:\\Software\\Microsoft\\Command Processor'",
    'if ($null -eq $key) { exit 0 }',
    '$names = @($key.GetValueNames())',
    "if ($names -notcontains 'AutoRun') { exit 0 }",
    "$kind = [string]$key.GetValueKind('AutoRun')",
    "$value = [string]$key.GetValue('AutoRun', $null, 'DoNotExpandEnvironmentNames')",
    '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
    "[PSCustomObject]@{ value = $value; type = if ($kind -eq 'ExpandString') { 'REG_EXPAND_SZ' } else { 'REG_SZ' } } | ConvertTo-Json -Compress",
  ].join('\n');
  const result = runPowerShell(script);
  if (result.status !== 0) return null;
  const line = result.stdout.trim();
  if (!line) return null;
  try {
    const parsed: unknown = JSON.parse(line);
    if (typeof parsed !== 'object' || parsed === null) return null;
    const record = parsed as { value?: unknown; type?: unknown };
    const value = typeof record.value === 'string' ? record.value : '';
    const type = record.type === 'REG_EXPAND_SZ' ? 'REG_EXPAND_SZ' : 'REG_SZ';
    return { value, type };
  } catch {
    return null;
  }
}

function defaultWriteAutoRun(value: string, type: 'REG_SZ' | 'REG_EXPAND_SZ'): boolean {
  const encoded = Buffer.from(value, 'utf8').toString('base64');
  const propertyType = type === 'REG_EXPAND_SZ' ? 'ExpandString' : 'String';
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "$path = 'HKCU:\\Software\\Microsoft\\Command Processor'",
    'if (-not (Test-Path $path)) { New-Item -Path $path -Force | Out-Null }',
    `$value = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encoded}'))`,
    `New-ItemProperty -Path $path -Name AutoRun -PropertyType ${propertyType} -Value $value -Force | Out-Null`,
  ].join('\n');
  return runPowerShell(script).status === 0;
}

function ensureWindowsUserPath(shimDir: string, ops: WindowsRegistryOps): boolean {
  const current = ops.readUserPath();
  const parts = (current ?? '')
    .split(';')
    .map((part) => part.trim())
    .filter(Boolean);
  const normalized = shimDir.replace(/[\\/]+$/, '');
  const present = parts.some(
    (part) => part.replace(/[\\/]+$/, '').toLowerCase() === normalized.toLowerCase(),
  );
  if (present) return false;
  const next = [...parts, shimDir].join(';');
  const ok = ops.writeUserPath(next);
  if (ok) ops.notifyEnvironment();
  return ok;
}

// ============================================================================
// Windows 注册
// ============================================================================

function buildPowerShellBlock(shimPath: string): string {
  const quoted = quotePowerShellSingle(shimPath);
  return [POWER_SHELL_BEGIN, `function moss { & '${quoted}' @args }`, POWER_SHELL_END].join('\r\n');
}

function updatePowerShellProfile(profilePath: string, block: string): void {
  mkdirSync(dirname(profilePath), { recursive: true });
  let existing = '';
  try {
    existing = existsSync(profilePath) ? readFileSync(profilePath, 'utf8') : '';
  } catch {
    existing = '';
  }
  const hadBom = existing.charCodeAt(0) === 0xfeff;
  const body = hadBom ? existing.slice(1) : existing;
  const pattern = new RegExp(
    `${POWER_SHELL_BEGIN.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[\\s\\S]*?${POWER_SHELL_END.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`,
  );
  const next = pattern.test(body)
    ? body.replace(pattern, () => block)
    : `${body}${body.trim() ? '\r\n\r\n' : ''}${block}`;
  // Windows PowerShell 5.1 默认按 ANSI 读取无 BOM 文件；含中文路径时必须写 UTF-8 BOM。
  writeFileSync(profilePath, `\uFEFF${next}`, 'utf8');
}

function resolveDocumentsDir(home: string, options: ShellRegistrationOptions): string {
  if (options.documentsDir?.trim()) return options.documentsDir.trim();
  // 测试注入路径/操作时直接使用 home/Documents，避免触碰真实系统。
  if (options.localAppDataDir || options.registry || options.autoRun) {
    return join(home, 'Documents');
  }
  try {
    const script = [
      "$ErrorActionPreference = 'SilentlyContinue'",
      "$path = [Environment]::GetFolderPath('MyDocuments')",
      'if ($path) { [Console]::Out.Write([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($path))) }',
    ].join('\n');
    const result = runPowerShell(script, 5000);
    const resolved = result.status === 0 ? decodeBase64Utf8(result.stdout) : null;
    if (resolved) return resolved;
  } catch {
    // 回退默认路径
  }
  return join(home, 'Documents');
}

/** 覆盖旧版 cmd 别名文件（清除遗留的 doskey 冒号宏）；空格子命令无需额外宏。 */
function buildWindowsAliasesCmd(): string {
  return [
    '@echo off',
    'rem MOSS CLI: use "moss tui", "moss gui", "moss webui" (space subcommands).',
    '',
  ].join('\r\n');
}

/** 从 cmd AutoRun 中精确移除旧版本写入的 MOSS 别名调用片段。 */
function stripAutoRunInvoke(value: string, invoke: string): string {
  if (value === invoke) return '';
  const suffix = ` & ${invoke}`;
  if (value.endsWith(suffix)) return value.slice(0, -suffix.length);
  const prefix = `${invoke} & `;
  if (value.startsWith(prefix)) return value.slice(prefix.length);
  return value;
}

function registerWindows(options: ShellRegistrationOptions): ShellRegistrationResult {
  const env = options.env ?? process.env;
  const home = options.homeDir ?? homedir();
  const localAppData =
    options.localAppDataDir?.trim() || env.LOCALAPPDATA?.trim() || join(home, 'AppData', 'Local');
  const shimDir = join(localAppData, 'MOSS', 'bin');
  mkdirSync(shimDir, { recursive: true });
  const shimPath = join(shimDir, 'moss.cmd');
  const aliasPath = join(shimDir, 'moss-aliases.cmd');

  const lines = [
    '@echo off',
    'setlocal',
    `set "MOSS_GUI_EXE=${options.electronExe ?? ''}"`,
    `set "MOSS_GUI_APP=${options.appRoot}"`,
    ...(options.appMain ? [`set "MOSS_GUI_MAIN=${options.appMain}"`] : []),
    `${quoteCmd(options.bunPath)} ${quoteCmd(options.mossJsPath)} %*`,
  ];
  writeFileSync(shimPath, `${lines.join('\r\n')}\r\n`, 'utf8');

  writeFileSync(aliasPath, buildWindowsAliasesCmd(), 'ascii');

  const block = buildPowerShellBlock(shimPath);
  const documentsDir = resolveDocumentsDir(home, options);
  updatePowerShellProfile(join(documentsDir, 'WindowsPowerShell', 'profile.ps1'), block);
  updatePowerShellProfile(join(documentsDir, 'PowerShell', 'profile.ps1'), block);

  const autoRunOps: WindowsAutoRunOps = options.autoRun ?? {
    read: defaultReadAutoRun,
    write: defaultWriteAutoRun,
  };
  const currentAutoRun = autoRunOps.read();
  if (currentAutoRun && currentAutoRun.value.includes(aliasPath)) {
    const invoke = `if exist "${aliasPath}" call "${aliasPath}"`;
    const nextValue = stripAutoRunInvoke(currentAutoRun.value, invoke);
    if (nextValue !== currentAutoRun.value) {
      // 清理旧版 cmd 冒号别名调用：失败不阻断命令注册。
      autoRunOps.write(nextValue, currentAutoRun.type);
    }
  }

  const registryOps: WindowsRegistryOps = options.registry ?? {
    readUserPath: defaultReadUserPath,
    writeUserPath: defaultWriteUserPath,
    notifyEnvironment: defaultNotifyEnvironment,
  };
  const pathUpdated = ensureWindowsUserPath(shimDir, registryOps);

  return {
    ok: true,
    shimPath,
    pathUpdated,
    message: pathUpdated
      ? `已安装 moss 命令：${shimPath}（已加入用户 PATH，新终端生效）`
      : `已安装 moss 命令：${shimPath}（PATH 已存在，无需修改）`,
  };
}

// ============================================================================
// POSIX 注册
// ============================================================================

function resolvePosixShimDir(home: string): string {
  try {
    accessSync('/usr/local/bin', constants.W_OK);
    return '/usr/local/bin';
  } catch {
    return join(home, '.local', 'bin');
  }
}

function writeExecutable(filePath: string, content: string): void {
  writeFileSync(filePath, content, 'utf8');
  chmodSync(filePath, 0o755);
}

function registerPosix(options: ShellRegistrationOptions): ShellRegistrationResult {
  const home = options.homeDir ?? homedir();
  const shimDir = options.shimDir ?? resolvePosixShimDir(home);
  mkdirSync(shimDir, { recursive: true });
  const shimPath = join(shimDir, 'moss');

  const envLines = [
    `MOSS_GUI_EXE=${quoteSh(options.electronExe ?? '')}`,
    `MOSS_GUI_APP=${quoteSh(options.appRoot)}`,
    ...(options.appMain ? [`MOSS_GUI_MAIN=${quoteSh(options.appMain)}`] : []),
  ];
  writeExecutable(
    shimPath,
    `#!/bin/sh\n${envLines.join(' ')} exec ${quoteSh(options.bunPath)} ${quoteSh(options.mossJsPath)} "$@"\n`,
  );

  // 清理旧版本遗留的冒号命令 shim（现统一为 `moss tui` 等空格子命令）。
  for (const token of ['moss:tui', 'moss:gui', 'moss:webui']) {
    try {
      rmSync(join(shimDir, token), { force: true });
    } catch {
      // 清理失败不影响 CLI 注册
    }
  }

  if (
    (options.platform ?? process.platform) === 'linux' &&
    options.isPackaged &&
    options.electronExe
  ) {
    try {
      const applicationsDir = join(home, '.local', 'share', 'applications');
      mkdirSync(applicationsDir, { recursive: true });
      const iconLine = options.iconPath ? `Icon=${options.iconPath}\n` : '';
      const desktop = [
        '[Desktop Entry]',
        'Type=Application',
        'Name=MOSS',
        'Comment=MOSS',
        `Exec="${options.electronExe}" --open`,
        iconLine.trim(),
        'Terminal=false',
        'Categories=Utility;',
      ]
        .filter(Boolean)
        .join('\n');
      writeFileSync(join(applicationsDir, 'moss.desktop'), `${desktop}\n`, 'utf8');
    } catch {
      // .desktop 生成失败不影响 CLI 注册
    }
  }

  const onPath = (options.env ?? process.env).PATH?.split(':').some((entry) => entry === shimDir);
  return {
    ok: true,
    shimPath,
    pathUpdated: false,
    message: onPath
      ? `已安装 moss 命令：${shimPath}`
      : `已安装 moss 命令：${shimPath}（请确认 ${dirname(shimPath)} 在 PATH 中）`,
  };
}

export function registerShellCommands(options: ShellRegistrationOptions): ShellRegistrationResult {
  const platform = options.platform ?? process.platform;
  try {
    if (!existsSync(options.mossJsPath)) {
      return {
        ok: false,
        shimPath: null,
        pathUpdated: false,
        message: `moss.js 不存在：${options.mossJsPath}`,
      };
    }
    if (platform === 'win32') return registerWindows(options);
    return registerPosix(options);
  } catch (err) {
    return {
      ok: false,
      shimPath: null,
      pathUpdated: false,
      message: err instanceof Error ? err.message : String(err),
    };
  }
}
