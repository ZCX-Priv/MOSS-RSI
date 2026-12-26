// UI/TUI/src/lib/terminal-launch.ts
/**
 * 为 Linux 的 `Terminal=true` 打开路径挑选终端模拟器，并构建
 * spawn 描述符。TUI 自身拥有一个 tty，但交给子进程的是
 * `stdio: 'ignore'`，因此终端应用必须拥有自己的窗口；这正是
 * 通用 `xdg-open` 路径所缺少的部分（它直接执行 `Exec=`）。
 *
 * 选择顺序：`$TERMINAL`（可带参数，如 `kitty -1`）→ KDE 的
 * `kdeglobals` `[General] TerminalApplication` → `xdg-terminal-exec` →
 * PATH 上第一个已知终端。每种终端都有自己的命令分隔符
 * （`kitty`/`foot` 直接接收程序，`konsole`/`xterm` 使用 `-e`，
 * GNOME Terminal 使用 `--`，wezterm 使用 `start --`，XFCE/MATE/Terminator 使用 `-x`）。
 */
import { readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, delimiter, join } from 'node:path';

import { splitCommandLine } from './command-line';

/** 拆分为模拟器参数和程序分隔符的终端命令。 */
interface TerminalSpec {
  readonly file: string;
  readonly args: readonly string[];
  readonly separator: readonly string[];
}

function isExecutableFile(path: string): boolean {
  try {
    const stat = statSync(path);
    return stat.isFile() && (stat.mode & 0o111) !== 0;
  } catch {
    return false;
  }
}

/** `command` 是否解析为 PATH 上的可执行文件（或本身是可执行文件路径）。 */
export function isExecutableOnPath(command: string, env: NodeJS.ProcessEnv = process.env): boolean {
  if (command === '') return false;
  if (command.includes('/')) return isExecutableFile(command);
  for (const dir of (env.PATH ?? '').split(delimiter)) {
    if (dir === '') continue;
    if (isExecutableFile(join(dir, command))) return true;
  }
  return false;
}

/** 终端接收要运行程序的方式。 */
function separatorFor(file: string): readonly string[] {
  switch (basename(file).replace(/\.exe$/i, '')) {
    case 'kitty':
    case 'foot':
    case 'xdg-terminal-exec':
      return [];
    case 'wezterm':
      return ['start', '--'];
    case 'gnome-terminal':
      return ['--'];
    case 'xfce4-terminal':
    case 'mate-terminal':
    case 'terminator':
      return ['-x'];
    default:
      return ['-e'];
  }
}

function specFor(commandLine: string): TerminalSpec | undefined {
  const argv = splitCommandLine(commandLine);
  const file = argv[0];
  if (file === undefined || file === '') return undefined;
  return { file, args: argv.slice(1), separator: separatorFor(file) };
}

/** KDE 将其终端选择存于 `~/.config/kdeglobals`（`[General]`）。 */
function readKdeTerminal(env: NodeJS.ProcessEnv): TerminalSpec | undefined {
  const configHome = env.XDG_CONFIG_HOME?.trim() || join(env.HOME?.trim() || homedir(), '.config');
  let text: string;
  try {
    text = readFileSync(join(configHome, 'kdeglobals'), 'utf8');
  } catch {
    return undefined;
  }
  let inGeneral = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('[') && line.endsWith(']')) {
      inGeneral = line === '[General]';
      continue;
    }
    if (!inGeneral) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    if (line.slice(0, eq).trim() !== 'TerminalApplication') continue;
    const value = line.slice(eq + 1).trim();
    return value === '' ? undefined : specFor(value);
  }
  return undefined;
}

const FALLBACK_TERMINALS = [
  'kitty',
  'ghostty',
  'konsole',
  'alacritty',
  'wezterm',
  'foot',
  'rio',
  'gnome-terminal',
  'xterm',
];

/** 解析终端命令，不可用时为 undefined。 */
export function resolveTerminal(env: NodeJS.ProcessEnv = process.env): TerminalSpec | undefined {
  const explicit = env.TERMINAL?.trim() ?? '';
  if (explicit !== '') {
    const spec = specFor(explicit);
    if (spec !== undefined && isExecutableOnPath(spec.file, env)) return spec;
  }
  // 过期的 kdeglobals 值不得遮蔽可用的 xdg-terminal-exec 或
  // 下方的已知终端回退方案。
  const kde = readKdeTerminal(env);
  if (kde !== undefined && isExecutableOnPath(kde.file, env)) return kde;
  if (isExecutableOnPath('xdg-terminal-exec', env)) {
    return { file: 'xdg-terminal-exec', args: [], separator: [] };
  }
  for (const file of FALLBACK_TERMINALS) {
    if (isExecutableOnPath(file, env)) return { file, args: [], separator: separatorFor(file) };
  }
  return undefined;
}

/** 组装最终 argv：终端参数、分隔符，然后是处理器 argv。 */
export function buildTerminalSpawn(
  terminal: TerminalSpec,
  argv: readonly string[],
): { file: string; args: string[] } {
  return { file: terminal.file, args: [...terminal.args, ...terminal.separator, ...argv] };
}
