// src/cli/cli-registration.ts
// 公开命令行入口注册：单一分发器 bin/moss.js + 平台 shell 别名。
// - Windows：moss.cmd、PowerShell profile 标记块、cmd AutoRun DOSKEY 宏；
// - POSIX：moss 与 moss:tui / moss:gui / moss:webui 可执行 shim。
// 所有外部副作用（PATH/AutoRun 读写/通知）均可注入，供单测在临时目录运行。

import { spawnSync } from 'node:child_process';
import {
  accessSync,
  chmodSync,
  constants,
  existsSync,
  mkdirSync,
  readFileSync,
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

// ============================================================================
// Windows 默认实现（真实注册表 / PowerShell）
// ============================================================================

function defaultReadUserPath(): string | null {
  const result = spawnSync('reg', ['query', 'HKCU\\Environment', '/v', 'Path'], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 5000,
  });
  if (result.status !== 0 || !result.stdout) return null;
  const lines = result.stdout.split(/\r?\n/);
  for (const line of lines) {
    const match = /^\s*Path\s+REG_\w+\s+(.*)$/i.exec(line);
    if (match) return match[1]?.trim() ?? '';
  }
  return null;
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
  return [
    POWER_SHELL_BEGIN,
    `function moss:tui { & '${quoted}' 'moss:tui' @args }`,
    `function moss:gui { & '${quoted}' 'moss:gui' @args }`,
    `function moss:webui { & '${quoted}' 'moss:webui' @args }`,
    POWER_SHELL_END,
  ].join('\r\n');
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
    const result = spawnSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', '[Environment]::GetFolderPath("MyDocuments")'],
      { encoding: 'utf8', windowsHide: true, timeout: 5000 },
    );
    const resolved = typeof result.stdout === 'string' ? result.stdout.trim() : '';
    if (result.status === 0 && resolved) return resolved;
  } catch {
    // 回退默认路径
  }
  return join(home, 'Documents');
}

function buildWindowsAliasesCmd(): string {
  return [
    '@echo off',
    'doskey moss:tui="%~dp0moss.cmd" moss:tui $*',
    'doskey moss:gui="%~dp0moss.cmd" moss:gui $*',
    'doskey moss:webui="%~dp0moss.cmd" moss:webui $*',
    '',
  ].join('\r\n');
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
  let autoRunError = false;
  if (!currentAutoRun || !currentAutoRun.value.includes(aliasPath)) {
    const invoke = `if exist "${aliasPath}" call "${aliasPath}"`;
    const existing = currentAutoRun?.value.trim() ?? '';
    const nextValue = existing ? `${existing} & ${invoke}` : invoke;
    const ok = autoRunOps.write(nextValue, currentAutoRun?.type ?? 'REG_SZ');
    if (!ok) autoRunError = true;
  }

  const registryOps: WindowsRegistryOps = options.registry ?? {
    readUserPath: defaultReadUserPath,
    writeUserPath: defaultWriteUserPath,
    notifyEnvironment: defaultNotifyEnvironment,
  };
  const pathUpdated = ensureWindowsUserPath(shimDir, registryOps);

  if (autoRunError) {
    return {
      ok: false,
      shimPath,
      pathUpdated,
      message: `已安装 moss 命令：${shimPath}，但 cmd AutoRun 别名注册失败`,
    };
  }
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

  for (const token of ['moss:tui', 'moss:gui', 'moss:webui']) {
    writeExecutable(
      join(shimDir, token),
      `#!/bin/sh\nexec ${quoteSh(shimPath)} ${quoteSh(token)} "$@"\n`,
    );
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
