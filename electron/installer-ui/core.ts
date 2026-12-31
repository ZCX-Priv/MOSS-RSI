// electron/installer-ui/core.ts
// 安装/卸载界面的纯逻辑（不依赖 electron，便于单元测试）：
// - 命令行参数解析（NSIS 以 --moss-xxx=value 传入，允许值含空格/中文/等号）；
// - 安装/数据目录规范化与校验；
// - 进度文件（percent|stage）解析；
// - worker 启动参数构造。

import path from 'node:path';

export type SetupMode = 'install' | 'uninstall';

export interface ParsedSetupArgs {
  mode: SetupMode;
  /** 仅记录 --moss-* 参数（去掉前缀），值统一为字符串；无值参数记为 "1"。 */
  params: Record<string, string>;
}

export interface ShortcutOptions {
  desktop: boolean;
  startMenu: boolean;
  taskbar: boolean;
}

export interface InstallOptionsInput {
  installDir: string;
  dataDir: string;
  desktop: boolean;
  startMenu: boolean;
  taskbar: boolean;
}

export interface InstallValidationContext {
  /** 默认取 process.env.SystemRoot。 */
  systemRoot?: string;
  /** 默认取 process.env.ProgramFiles。 */
  programFiles?: string;
  /** 默认取 process.env['ProgramFiles(x86)']。 */
  programFilesX86?: string;
  /** 升级安装或已存在 MOSS_DATA_DIR 时锁定数据目录。 */
  dataLocked?: boolean;
  /** 锁定状态下强制使用的数据目录。 */
  lockedDataDir?: string;
}

export type InstallValidationResult =
  | { ok: true; installDir: string; dataDir: string }
  | { ok: false; field: 'installDir' | 'dataDir'; message: string };

export interface ProgressState {
  percent: number;
  stage: string;
  /** 存在时为错误终态（stage 即错误码）。 */
  error?: string;
}

export interface InstallWorkerArgsInput {
  workDir: string;
  installDir: string;
  dataDir: string;
  shortcuts: ShortcutOptions;
  progressFile: string;
  uiPid: number;
  uiDir: string;
  /** 由 prefetch 预先释放到 workDir 的应用主体归档路径（可选）。 */
  payloadPath?: string;
}

export interface CleanupArgsInput {
  workDir: string;
  installDir: string;
  /** 本次安装是否已开始修改安装目录（target-touched.flag 存在）。 */
  touched: boolean;
}

export interface UninstallWorkerArgsInput {
  progressFile: string;
  uiPid: number;
  uiDir: string;
  deleteData: boolean;
  /** 卸载 worker 写入自身 PID 的文件，供取消时精准结束自我复制后的实际进程。 */
  pidFile: string;
}

const MSG_PREFIX = '--moss-';

/** 已知错误码（用于丢弃追加写入时产生的半截 error 行）。 */
const KNOWN_ERROR_CODES = new Set([
  'close-app',
  'remove-old',
  'files',
  'uninstaller',
  'registry',
  'shortcuts',
  'spawn',
  'start',
  'timeout',
  'data',
  'unknown',
]);

function stripWrappingQuotes(value: string): string {
  if (value.length >= 2) {
    const first = value[0];
    const last = value[value.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      return value.slice(1, -1);
    }
  }
  return value;
}

/**
 * 解析 --moss-* 参数：
 * - `--moss-key=value`（value 可含 `=`、空格、中文）；
 * - `--moss-key value`（下一 token 不以 `--` 开头时视为值）；
 * - `--moss-flag`（无值，记为 "1"）。
 */
export function parseSetupArgs(argv: readonly string[]): ParsedSetupArgs {
  const params: Record<string, string> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (typeof token !== 'string' || !token.startsWith(MSG_PREFIX)) continue;
    const body = token.slice(MSG_PREFIX.length);
    const eq = body.indexOf('=');
    if (eq >= 0) {
      const key = body.slice(0, eq);
      if (!key) continue;
      params[key] = stripWrappingQuotes(body.slice(eq + 1));
      continue;
    }
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith('--')) {
      params[body] = stripWrappingQuotes(next);
      i += 1;
      continue;
    }
    params[body] = '1';
  }
  const mode: SetupMode = params['uninstaller-ui'] !== undefined ? 'uninstall' : 'install';
  return { mode, params };
}

/** 从原始 argv 中判断是否请求了卸载界面（入口分发器与主进程共用语义）。 */
export function detectSetupMode(argv: readonly string[]): SetupMode | null {
  for (const arg of argv) {
    if (typeof arg !== 'string') continue;
    if (arg === '--moss-uninstaller-ui' || arg.startsWith('--moss-uninstaller-ui=')) {
      return 'uninstall';
    }
    if (arg === '--moss-installer-ui' || arg.startsWith('--moss-installer-ui=')) {
      return 'install';
    }
  }
  return null;
}

/** 规范化目录：去首尾空白与包裹引号、统一反斜杠、去掉结尾多余反斜杠（保留 `X:\`）。 */
export function normalizeDir(input: string): string {
  let value = stripWrappingQuotes(input.trim()).replace(/\//g, '\\');
  value = value.replace(/\\{2,}/g, '\\');
  if (!/^[A-Za-z]:\\/.test(value)) return value;
  const driveRoot = value.slice(0, 3); // e.g. C:\
  let rest = value.slice(3);
  while (rest.endsWith('\\')) rest = rest.slice(0, -1);
  if (!rest) return driveRoot;
  const normalized = path.win32.normalize(rest);
  if (normalized === '.' || normalized === '') return driveRoot;
  return `${driveRoot}${normalized}`;
}

/** 展示用目录：非根目录统一补结尾反斜杠（与参考截图一致）。 */
export function displayDir(input: string): string {
  const normalized = normalizeDir(input);
  if (!/^[A-Za-z]:\\/.test(normalized)) return normalized;
  if (normalized === `${normalized.slice(0, 2)}\\`) return normalized;
  return `${normalized}\\`;
}

function isDriveRoot(normalized: string): boolean {
  return /^[A-Za-z]:\\?$/.test(normalized);
}

function isSameOrInside(child: string, parent: string): boolean {
  const c = child.toLowerCase().replace(/\\+$/, '');
  const p = parent.toLowerCase().replace(/\\+$/, '');
  if (!p) return false;
  return c === p || c.startsWith(`${p}\\`);
}

function hasInvalidChars(value: string): boolean {
  // Windows 路径非法字符 + 控制字符
  return /[<>|?*"\u0000-\u001f]/.test(value);
}

function checkAbsoluteDir(
  value: string,
  label: string,
): { ok: true; normalized: string } | { ok: false; message: string } {
  const normalized = normalizeDir(value);
  if (!normalized) {
    return { ok: false, message: `请填写${label}` };
  }
  if (!/^[A-Za-z]:\\/.test(normalized)) {
    return { ok: false, message: `${label}必须是带盘符的绝对路径，例如 D:\\Program Files\\MOSS` };
  }
  if (hasInvalidChars(normalized)) {
    return { ok: false, message: `${label}包含非法字符` };
  }
  if (isDriveRoot(normalized)) {
    return { ok: false, message: `${label}不能直接使用磁盘根目录，请选择子目录` };
  }
  return { ok: true, normalized };
}

function checkForbiddenSystemDir(
  normalized: string,
  label: string,
  ctx: Required<Pick<InstallValidationContext, 'systemRoot' | 'programFiles' | 'programFilesX86'>>,
): string | null {
  const sysRoot = normalizeDir(ctx.systemRoot);
  const pf = normalizeDir(ctx.programFiles);
  const pf86 = normalizeDir(ctx.programFilesX86);
  if (isSameOrInside(normalized, sysRoot)) {
    return `${label}不能位于系统目录（${sysRoot}）内`;
  }
  if (
    normalized.toLowerCase() === pf.toLowerCase() ||
    normalized.toLowerCase() === pf86.toLowerCase() ||
    normalized.toLowerCase() === 'c:\\program files' ||
    normalized.toLowerCase() === 'c:\\program files (x86)'
  ) {
    return `${label}不能直接使用 Program Files 根目录，请选择其下的子目录`;
  }
  return null;
}

/** 校验安装选项：目录合法性、系统目录保护、安装/数据目录不得互相包含、数据目录锁定规则。 */
export function validateInstallOptions(
  input: InstallOptionsInput,
  ctx: InstallValidationContext = {},
): InstallValidationResult {
  const systemRoot = ctx.systemRoot ?? process.env.SystemRoot ?? 'C:\\Windows';
  const programFiles = ctx.programFiles ?? process.env.ProgramFiles ?? 'C:\\Program Files';
  const programFilesX86 =
    ctx.programFilesX86 ?? process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)';
  const envCtx = { systemRoot, programFiles, programFilesX86 };

  const installCheck = checkAbsoluteDir(input.installDir, '安装位置');
  if (!installCheck.ok) {
    return { ok: false, field: 'installDir', message: installCheck.message };
  }
  const installDir = installCheck.normalized;
  const installForbidden = checkForbiddenSystemDir(installDir, '安装位置', envCtx);
  if (installForbidden) {
    return { ok: false, field: 'installDir', message: installForbidden };
  }

  const rawDataDir = ctx.dataLocked && ctx.lockedDataDir ? ctx.lockedDataDir : input.dataDir;
  const dataCheck = checkAbsoluteDir(rawDataDir, '数据存储位置');
  if (!dataCheck.ok) {
    return { ok: false, field: 'dataDir', message: dataCheck.message };
  }
  const dataDir = dataCheck.normalized;
  const dataForbidden = checkForbiddenSystemDir(dataDir, '数据存储位置', envCtx);
  if (dataForbidden) {
    return { ok: false, field: 'dataDir', message: dataForbidden };
  }

  if (isSameOrInside(dataDir, installDir)) {
    return {
      ok: false,
      field: 'dataDir',
      message: '数据存储位置不能位于安装位置内部（升级/卸载时会删除安装目录）',
    };
  }
  if (isSameOrInside(installDir, dataDir)) {
    return {
      ok: false,
      field: 'installDir',
      message: '安装位置不能位于数据存储位置内部，请调整两者路径',
    };
  }
  return { ok: true, installDir, dataDir };
}

/**
 * 解析进度文件内容（格式 `percent|stage` 或 `-1|error:key`）。
 * 写入方覆盖写单行最新状态（仍兼容历史追加写入），从后往前查找最后一个合法行，容忍半截行/空行。
 */
export function parseProgress(text: string): ProgressState | null {
  if (typeof text !== 'string') return null;
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i];
    const sep = line.indexOf('|');
    if (sep <= 0) continue;
    const percentRaw = line.slice(0, sep).trim();
    const rest = line.slice(sep + 1).trim();
    if (!/^-?\d+$/.test(percentRaw)) continue;
    const percent = Number.parseInt(percentRaw, 10);
    if (rest.startsWith('error:')) {
      const code = rest.slice('error:'.length).trim();
      if (!KNOWN_ERROR_CODES.has(code)) continue;
      return { percent: -1, stage: code, error: code };
    }
    if (!/^[a-z][a-z0-9-]*$/i.test(rest)) continue;
    if (percent < 0 || percent > 100) continue;
    return { percent, stage: rest };
  }
  return null;
}

/** 是否终态：done（100%）或错误。 */
export function isTerminalProgress(state: ProgressState | null): boolean {
  if (!state) return false;
  if (state.error) return true;
  return state.percent >= 100 && state.stage === 'done';
}

/** 错误是否可安全重试（安装失败时已自动清理半成品，所有已知错误都可重试）。 */
export function isRetryableError(code: string | undefined): boolean {
  return typeof code === 'string' && KNOWN_ERROR_CODES.has(code);
}

/** 构造安装 worker（setup.exe /S --moss-worker ...）参数数组。 */
export function buildInstallWorkerArgs(input: InstallWorkerArgsInput): string[] {
  const bit = (value: boolean): string => (value ? '1' : '0');
  const args = [
    '/S',
    '--moss-worker',
    `--moss-work-dir=${input.workDir}`,
    `--moss-dir=${input.installDir}`,
    `--moss-data-dir=${input.dataDir}`,
    `--moss-desktop=${bit(input.shortcuts.desktop)}`,
    `--moss-startmenu=${bit(input.shortcuts.startMenu)}`,
    `--moss-taskbar=${bit(input.shortcuts.taskbar)}`,
    `--moss-progress=${input.progressFile}`,
    `--moss-ui-pid=${input.uiPid}`,
    `--moss-ui-dir=${input.uiDir}`,
  ];
  if (input.payloadPath) args.push(`--moss-payload=${input.payloadPath}`);
  return args;
}

/** 构造取消安装后的清理命令（setup.exe /S --moss-cleanup ...）参数数组。 */
export function buildCleanupArgs(input: CleanupArgsInput): string[] {
  return [
    '/S',
    '--moss-cleanup',
    `--moss-work-dir=${input.workDir}`,
    `--moss-dir=${input.installDir}`,
    `--moss-touched=${input.touched ? '1' : '0'}`,
  ];
}

/** 运行阶段：用于窗口关闭/托盘/取消判定。 */
export type SetupRunPhase = 'idle' | 'running' | 'canceling' | 'done' | 'error';

/** 运行中（含正在取消）时禁止窗口真正关闭。 */
export function isRunningPhase(phase: SetupRunPhase): boolean {
  return phase === 'running' || phase === 'canceling';
}

/** 运行中点击关闭/窗口 X 时隐藏到托盘（正在取消时不再显示托盘）。 */
export function shouldHideToTray(phase: SetupRunPhase): boolean {
  return phase === 'running';
}

/** 仅在安装器尚未开始安装（idle）时关闭窗口需要二次确认。 */
export function shouldConfirmBeforeClose(mode: SetupMode, phase: SetupRunPhase): boolean {
  return mode === 'install' && phase === 'idle';
}

/** 安装阶段进度区间（与 NSIS worker/进度脚本约定一致）。 */
export const INSTALL_PROGRESS_RANGES = {
  prepare: 2,
  closeApp: 5,
  removeOld: 8,
  extract: [10, 84],
  copyUi: [84, 92],
  uninstaller: 93,
  registry: 94,
  shortcuts: [95, 96],
  dataDir: 99,
  done: 100,
} as const;

/** 安装阶段文案（与渲染器保持一致）。 */
export const INSTALL_STAGE_TEXT: Record<string, string> = {
  prepare: '正在准备安装…',
  'close-app': '正在关闭正在运行的 MOSS…',
  'remove-old': '正在移除旧版本…',
  extract: '正在解压缩…',
  files: '正在安装应用文件…',
  uninstaller: '正在写入卸载程序…',
  registry: '正在写入安装信息…',
  shortcuts: '正在创建快捷方式…',
  taskbar: '正在固定到任务栏…',
  'data-dir': '正在配置数据目录…',
  done: '安装完成',
};

/** 卸载阶段文案（与渲染器保持一致）。 */
export const UNINSTALL_STAGE_TEXT: Record<string, string> = {
  prepare: '正在准备卸载…',
  'close-app': '正在关闭正在运行的 MOSS…',
  files: '正在移除程序文件…',
  shortcuts: '正在移除快捷方式…',
  registry: '正在清理注册表与环境变量…',
  data: '正在删除用户数据…',
  done: '卸载完成',
};

/** 构造卸载 worker（Uninstall MOSS.exe /S --moss-uninstall-worker ...）参数数组。 */
export function buildUninstallWorkerArgs(input: UninstallWorkerArgsInput): string[] {
  const args = [
    '/S',
    '--moss-uninstall-worker',
    `--moss-progress=${input.progressFile}`,
    `--moss-ui-pid=${input.uiPid}`,
    `--moss-ui-dir=${input.uiDir}`,
    `--moss-pid-file=${input.pidFile}`,
  ];
  if (input.deleteData) args.push('--moss-delete-data');
  return args;
}

/** 计算目标盘剩余可用字节数；无法获取时返回 null。 */
export function getFreeBytesForDir(
  dir: string,
  statfs: (path: string) => { bsize: number | bigint; bavail: number | bigint },
): number | null {
  const normalized = normalizeDir(dir);
  const drive = /^([A-Za-z]:\\?)/.exec(normalized)?.[1];
  if (!drive) return null;
  try {
    const info = statfs(drive.endsWith('\\') ? drive : `${drive}\\`);
    const bsize = Number(info.bsize);
    const bavail = Number(info.bavail);
    if (!Number.isFinite(bsize) || !Number.isFinite(bavail)) return null;
    return bsize * bavail;
  } catch {
    return null;
  }
}

/** 安装后体积（约 772MiB）与额外余量：目标盘至少需要 900MB。 */
export const REQUIRED_INSTALL_BYTES = 900 * 1024 * 1024;

/** 系统临时目录所需空间（payload.7z 约 99MB + 界面运行时解压约 296MB + 余量）：约 500MB。 */
export const TEMP_REQUIRED_BYTES = 500 * 1024 * 1024;

function getDriveKey(dir: string): string | null {
  const normalized = normalizeDir(dir);
  const drive = /^([A-Za-z]:)\\/.exec(normalized)?.[1];
  return drive ? drive.toLowerCase() : null;
}

export type DiskSpaceResult = { ok: true } | { ok: false; message: string };

/**
 * 检查目标盘与系统临时目录所在盘的可用空间。
 * 同盘时合并计算（安装后体积 + 临时文件峰值）；statfs 异常时跳过对应检查。
 */
export function checkDiskSpace(
  installDir: string,
  tempDir: string,
  statfs: (path: string) => { bsize: number | bigint; bavail: number | bigint },
): DiskSpaceResult {
  const installDrive = getDriveKey(installDir);
  const tempDrive = getDriveKey(tempDir);
  if (!installDrive) return { ok: true };
  const sameDrive = tempDrive !== null && installDrive === tempDrive;
  const installFree = getFreeBytesForDir(installDir, statfs);
  if (installFree !== null) {
    const need = sameDrive ? REQUIRED_INSTALL_BYTES + TEMP_REQUIRED_BYTES : REQUIRED_INSTALL_BYTES;
    if (installFree < need) {
      const needMb = Math.ceil(need / 1024 / 1024);
      return { ok: false, message: `目标磁盘可用空间不足（至少需要约 ${needMb} MB）` };
    }
  }
  if (!sameDrive && tempDrive) {
    const tempFree = getFreeBytesForDir(tempDir, statfs);
    if (tempFree !== null && tempFree < TEMP_REQUIRED_BYTES) {
      const needMb = Math.ceil(TEMP_REQUIRED_BYTES / 1024 / 1024);
      return { ok: false, message: `系统临时目录所在磁盘可用空间不足（至少需要约 ${needMb} MB）` };
    }
  }
  return { ok: true };
}

/** 解析 prefetch 写出的 payload.ready（文件字节数）；非法返回 null。 */
export function parsePayloadReady(text: string): number | null {
  if (typeof text !== 'string') return null;
  const trimmed = text.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const value = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(value) || value <= 0) return null;
  return value;
}

/** worker 退出后无终态时的兜底校验：安装目录关键文件是否齐全。 */
export function verifyInstallDirFiles(
  installDir: string,
  exists: (target: string) => boolean,
): boolean {
  const dir = normalizeDir(installDir);
  if (!dir) return false;
  const required = [
    path.win32.join(dir, 'MOSS.exe'),
    path.win32.join(dir, 'resources', 'app.asar'),
    path.win32.join(dir, 'resources', 'moss', 'dist', 'main.js'),
    path.win32.join(dir, 'Uninstall MOSS.exe'),
  ];
  return required.every((item) => exists(item));
}

// ---------------------------------------------------------------------------
// 窗口自适应尺寸（参考图：1920×1080 下窗口主体 686×497，屏宽 35.7%、工作区高 47.8%）
// ---------------------------------------------------------------------------

export const UI_BASE = { cardWidth: 686, cardHeight: 497, margin: 20 } as const;
export const UI_RATIOS = { width: 0.357, height: 0.478 } as const;
export const UI_SCALE_MIN = 0.72;
export const UI_SCALE_MAX = 2;
export const UI_ZOOM_MIN = 0.86;

export interface UiMetrics {
  width: number;
  height: number;
  zoom: number;
  scale: number;
}

/** 按屏幕工作区（DIP）计算无边框安装窗口的逻辑尺寸与页面缩放比例。 */
export function computeUiMetrics(workAreaWidth: number, workAreaHeight: number): UiMetrics {
  const baseW = UI_BASE.cardWidth + UI_BASE.margin * 2;
  const baseH = UI_BASE.cardHeight + UI_BASE.margin * 2;
  const widthOk = Number.isFinite(workAreaWidth) && workAreaWidth > 0;
  const heightOk = Number.isFinite(workAreaHeight) && workAreaHeight > 0;
  const w = widthOk ? workAreaWidth : 1920;
  const h = heightOk ? workAreaHeight : 1040;
  const raw = Math.min(
    (w * UI_RATIOS.width) / UI_BASE.cardWidth,
    (h * UI_RATIOS.height) / UI_BASE.cardHeight,
  );
  const scale = Math.min(UI_SCALE_MAX, Math.max(UI_SCALE_MIN, raw));
  const zoom = Math.min(UI_SCALE_MAX, Math.max(UI_ZOOM_MIN, raw));
  return {
    scale,
    zoom,
    width: Math.round(baseW * scale),
    height: Math.round(baseH * scale),
  };
}

// ---------------------------------------------------------------------------
// 主进程 ↔ 渲染进程 IPC 数据结构
// ---------------------------------------------------------------------------

export interface BootstrapInstallInfo {
  installDir: string;
  dataDir: string;
  defaultDataDir: string;
  existing: boolean;
  dataLocked: boolean;
  shortcuts: ShortcutOptions;
}

export interface BootstrapUninstallInfo {
  installDir: string;
  dataDir: string;
  dataEnv: boolean;
}

export interface BootstrapInfo {
  mode: SetupMode;
  version: string;
  archLabel: string;
  licenseText: string;
  install: BootstrapInstallInfo;
  uninstall: BootstrapUninstallInfo;
}

export interface StartInstallRequest {
  installDir: string;
  dataDir: string;
  desktop: boolean;
  startMenu: boolean;
  taskbar: boolean;
}

export type StartInstallResponse =
  { ok: true } | { ok: false; field?: 'installDir' | 'dataDir'; message: string };

export interface StartUninstallRequest {
  deleteData: boolean;
}

export type StartUninstallResponse = { ok: true } | { ok: false; message: string };

export interface ProgressPayload {
  percent: number;
  stage: string;
  error?: string;
}

export interface FinishedPayload {
  ok: boolean;
  error?: string;
  retryable?: boolean;
  installDir?: string;
}
