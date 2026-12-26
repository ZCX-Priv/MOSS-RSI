// UI/TUI/src/ink/terminal.ts
import { appendFileSync } from 'node:fs';
import type { Writable } from 'node:stream';

import coerce from 'semver/functions/coerce.js';

import { env } from '../lib/env';
import { isEnvTruthy } from '../lib/env-utils';
import { gte } from '../lib/semver';
import type { Diff } from './frame';
import {
  CURSOR_HOME,
  cursorMove,
  cursorTo,
  ERASE_SCREEN,
  eraseLines,
  SGR_RESET,
} from './termio/csi';
import { BSU, ESU, HIDE_CURSOR, SHOW_CURSOR } from './termio/dec';
import { link } from './termio/osc';

/**
 * OSC 9;4 的进度报告状态：状态加可选百分比。
 */
export type Progress = {
  state: 'running' | 'completed' | 'error' | 'indeterminate';
  percentage?: number;
};

/**
 * 检查终端是否支持 OSC 9;4 进度报告。
 * 支持的终端：
 * - ConEmu (Windows) - 所有版本
 * - Ghostty 1.2.0+
 * - iTerm2 3.6.6+
 *
 * 注意：Windows Terminal 将 OSC 9;4 解释为通知，而非进度。
 * @returns 终端支持 OSC 9;4 进度报告时为 true。
 */
export function isProgressReportingAvailable(): boolean {
  // 仅当有 TTY（非管道）时可用
  if (!process.stdout.isTTY) {
    return false;
  }

  // 显式排除 Windows Terminal，它会将 OSC 9;4 解释为
  // 通知而非进度指示器
  if (process.env.WT_SESSION) {
    return false;
  }

  // ConEmu 支持 OSC 9;4 进度（所有版本）
  if (process.env.ConEmuANSI || process.env.ConEmuPID || process.env.ConEmuTask) {
    return true;
  }

  const version = coerce(process.env.TERM_PROGRAM_VERSION);
  if (!version) {
    return false;
  }

  // Ghostty 1.2.0+ 支持 OSC 9;4 进度
  // https://ghostty.org/docs/install/release-notes/1-2-0
  if (process.env.TERM_PROGRAM === 'ghostty') {
    return gte(version.version, '1.2.0');
  }

  // iTerm2 3.6.6+ 支持 OSC 9;4 进度
  // https://iterm2.com/downloads.html
  if (process.env.TERM_PROGRAM === 'iTerm.app') {
    return gte(version.version, '3.6.6');
  }

  return false;
}

/**
 * 当运行在 JetBrains IDE 终端（JediTerm）内时为 true。该 IDE
 * 会在其本地终端会话的 pty 环境中注入 `TERMINAL_EMULATOR=JetBrains-JediTerm`
 * 且不设置 TERM_PROGRAM，因此这是唯一可靠的本地 JediTerm 标记；
 * 它默认也不会通过 SSH 转发（sshd 只发送 TERM），
 * 这与其所控制行为的本地终端范围相符。
 *
 * JediTerm 的模拟与 xterm.js 的差异恰好落在渲染器关心的
 * 地方（DEC 2026 支持、DECSTBM 语义），因此要显式检测它，
 * 而不是依赖 TERM/TERM_PROGRAM 回退。
 * @returns 当进程运行在 JetBrains IDE 终端内时为 true。
 */
export function isJetBrainsIdeTerminal(): boolean {
  return process.env.TERMINAL_EMULATOR === 'JetBrains-JediTerm';
}

/**
 * 检测 zellij，它复用外部终端而不是模拟
 * 它。因此能力探测描述的是*外部*终端——zellij 甚至
 * 将 KITTY_WINDOW_ID 转发到窗格中，所以 kitty 检测会匹配——而
 * zellij 自身的网格决定控制序列实际如何应用。
 * @returns 当进程运行在 zellij 窗格内时为 true。
 */
function isZellij(): boolean {
  return !!process.env.ZELLIJ;
}

/**
 * DECSCUSR 0 是否能恢复已配置的形状与闪烁。XTerm 和较旧的 xterm.js 会
 * 改为选择闪烁块状光标，因此保留它们的样式不动。多路复用器自行解释该序列；
 * 仅凭外层终端身份不足以让它们纳入此处理。
 */
export function supportsCursorStyleReset(): boolean {
  if (process.env.TMUX || isZellij()) return false;
  const program = process.env.TERM_PROGRAM;
  const term = process.env.TERM;
  if (program === 'WezTerm' || program === 'ghostty') return true;
  if (term === 'xterm-kitty' || term === 'xterm-ghostty' || process.env.KITTY_WINDOW_ID)
    return true;
  // 某些嵌入式宿主将 xterm.js 引擎版本报告为 vscode 的
  // 版本。原生 VS Code 的 1.x 版本无法识别引擎。
  const version = coerce(process.env.TERM_PROGRAM_VERSION);
  return program === 'vscode' && version !== null && version.major >= 6;
}

/**
 * 检查终端是否支持 DEC 模式 2026（同步输出）。
 * 支持时，BSU/ESU 序列可防止重绘期间出现可见闪烁。
 * @returns 终端支持 DEC 2026 时为 true。
 */
function isSynchronizedOutputSupported(): boolean {
  // tmux 会解析并代理每个字节，但未实现 DEC 2026。
  // BSU/ESU 透传到外部终端，但 tmux 已经
  // 通过分块破坏了原子性。跳过可节省 16 字节/帧及解析器开销。
  if (process.env.TMUX) return false;

  const termProgram = process.env.TERM_PROGRAM;
  const term = process.env.TERM;

  // 已知支持 DEC 2026 的现代终端
  if (
    termProgram === 'iTerm.app' ||
    termProgram === 'WezTerm' ||
    termProgram === 'WarpTerminal' ||
    termProgram === 'ghostty' ||
    termProgram === 'contour' ||
    termProgram === 'vscode' ||
    termProgram === 'alacritty'
  ) {
    return true;
  }

  // JetBrains IDE 终端（JediTerm）实现了 DEC 2026 同步
  // 输出；那里未设置 TERM_PROGRAM（只有 TERMINAL_EMULATOR），因此
  // 上方环境列表永不匹配。以 BSU/ESU 包裹的帧会原子地落
  // 在 JediTerm 重构的块渲染器中——与 VS Code 获得的相同保证
  // 通过 TERM_PROGRAM=vscode——它保持其部分更新重排，避免
  // 扰乱持续更新的屏幕。
  if (isJetBrainsIdeTerminal()) return true;

  // kitty 设置 TERM=xterm-kitty 或 KITTY_WINDOW_ID
  if (term?.includes('kitty') || process.env.KITTY_WINDOW_ID) return true;

  // Ghostty 可能设置 TERM=xterm-ghostty 而不设置 TERM_PROGRAM
  if (term === 'xterm-ghostty') return true;

  // foot 设置 TERM=foot 或 TERM=foot-extra
  if (term?.startsWith('foot')) return true;

  // Alacritty 可能设置包含 'alacritty' 的 TERM
  if (term?.includes('alacritty')) return true;

  // Zed 使用 alacritty_terminal crate，它支持 DEC 2026
  if (process.env.ZED_TERM) return true;

  // Windows Terminal
  if (process.env.WT_SESSION) return true;

  // 基于 VTE 的终端（GNOME Terminal、Tilix 等），因为 VTE 0.68
  const vteVersion = process.env.VTE_VERSION;
  if (vteVersion) {
    const version = parseInt(vteVersion, 10);
    if (version >= 6800) return true;
  }

  return false;
}

// -- XTVERSION 检测到的终端名称（启动时异步填充） --
//
// TERM_PROGRAM 默认不会通过 SSH 转发，因此基于环境的检测
// 当 MOSS 在 VS Code 集成终端内远程运行时失败。
// XTVERSION（CSI > 0 q → DCS > | name ST）会经由 pty——该查询
// 到达 *客户端* 终端，回复则通过 stdin 返回。
// App.tsx 在启用 raw 模式时发出查询；setXtversionName() 会在
// 来自响应处理器。读取方应将 undefined 视为“尚未知晓”
// 并回退到环境变量检测。

let xtversionName: string | undefined;

/**
 * 记录 XTVERSION 响应。当回复到达 stdin 时由 App.tsx
 * 调用一次。已设置时为空操作（防止重复探测）。
 * @param name - XTVERSION 回复报告的终端名称。
 */
export function setXtversionName(name: string): void {
  if (xtversionName === undefined) xtversionName = name;
}

/** 通知协议，使用现有的支持 SSH 的终端探测。 */
export function getNotificationProtocol(): 'osc777' | 'osc99' | 'osc9' | 'bel' {
  const program = process.env.TERM_PROGRAM?.toLowerCase();
  const term = process.env.TERM;
  const probed = xtversionName ?? '';
  if (
    program === 'ghostty' ||
    program === 'wezterm' ||
    term === 'xterm-ghostty' ||
    /^(ghostty|wezterm)\b/i.test(probed)
  )
    return 'osc777';
  if (program === 'kitty' || term === 'xterm-kitty' || /^kitty\b/i.test(probed)) return 'osc99';
  if (
    program === 'iterm.app' ||
    program === 'warpterminal' ||
    /^(iterm2?|warp(?:terminal)?)\b/i.test(probed)
  )
    return 'osc9';
  return 'bel';
}

/**
 * 如果运行在基于 xterm.js 的终端（VS Code、Cursor、Windsurf
 * 集成终端）中则为 true。结合 TERM_PROGRAM 环境检查（快速、同步，但
 * 不会通过 SSH 转发）与 XTVERSION 探测结果（异步，可穿透
 * SSH——查询/回复通过 pty 传输）。早期调用可能收不到探测
 * 回复——如果 SSH 检测很重要，请延迟调用（例如在事件处理器中）。
 * @returns 当终端基于 xterm.js 时返回 true。
 */
export function isXtermJs(): boolean {
  if (process.env.TERM_PROGRAM === 'vscode') return true;
  return xtversionName?.startsWith('xterm.js') ?? false;
}

/**
 * 当可以安全地用 DECRQM（`CSI ? <mode> $ p`）探测终端时为 true。
 *
 * DECRQM 在最终字节 `p` 前带有一个 `$` 中间字节。符合规范的解析器会消费
 * 整个序列，并以 DECRPM 应答或保持沉默，因此调用方历来把未应答的探测视为
 * “不支持”并无条件发送。macOS Terminal.app 打破了这个假设：它不实现 DECRQM，
 * *并且*其 CSI 解析器在 `$` 处放弃，把末尾的 `p` 作为字面文本打印到屏幕。
 * 因此每次探测都会在光标处泄漏一个可见的 `p`。
 *
 * Terminal.app 报告 `TERM=xterm-256color`，所以 TERM 嗅探无法将其与真正的
 * xterm 区分——`TERM_PROGRAM=Apple_Terminal` 是唯一标记。它不会通过 SSH
 * 转发，这与该 bug 的范围相符：泄漏只在序列到达 Terminal.app 自身解析器时
 * 发生，而远程会话由实际连接的终端解析。
 *
 * 采用排除项而非白名单，使未知终端保留（正确的、符合规范的）探测，
 * 仅已知有问题的终端退出。与下方 extended-keys 白名单相同的失败模式：
 * 假设终端会静默忽略未知 CSI 在实践中并不安全。
 * @returns 当发送 DECRQM 探测安全时返回 true。
 */
export function supportsDecrqmProbe(): boolean {
  return process.env.TERM_PROGRAM !== 'Apple_Terminal';
}

// 已知正确实现 Kitty 键盘协议的终端
// (CSI >1u) 和/或 xterm modifyOtherKeys (CSI >4;2m) 以支持 ctrl+shift+<letter>
// 消歧。我们之前无条件启用（#23350），假设
// 终端会静默忽略未知 CSI——但某些终端会执行启用
// 并发出我们的输入解析器不处理的码点（特别是在 SSH 上以及
// 在 VS Code 等基于 xterm.js 的终端中）。tmux 被列入白名单，因为它
// 接受 modifyOtherKeys，且不会将 kitty 序列转发给外层
// 终端。
// env.terminal 会被转为小写（utils/env.ts），并在……时回退到 TERM
// TERM_PROGRAM 未设置——kitty 不设置 TERM_PROGRAM，因此其 TERM
// (xterm-kitty) 也列出。Warp 设置 TERM_PROGRAM=WarpTerminal 并
// 实现了 kitty 键盘协议（问题 #110）。Rio 也实现了它，
// 且 0.5.x 无需额外配置就遵循该 push；较旧的 rio 如果
// 关闭了 `use-kitty-keyboard-protocol` 时保持惰性，而
// 未实现该序列，无论如何都会忽略它（issue #1820）。
// Orca 的窗格是启用了 kitty 键盘扩展的 xterm.js，但没有
// modifyOtherKeys；专门匹配 TERM_PROGRAM=Orca——其 XTVERSION 是
// `xterm.js(...)`，与其他嵌入相同。已知稳定的 VS Code 具有
// 下方的版本门控；未识别/较旧的嵌入环境保持关闭（问题 #1522）。
const EXTENDED_KEYS_TERMINALS = [
  'iterm.app',
  'kitty',
  'xterm-kitty',
  'wezterm',
  'ghostty',
  // Herdr 0.9.3 在其面板状态中跟踪 Kitty 推送和 modifyOtherKeys：
  // herdrdev/herdr@7b116c0, src/pane/kitty_keyboard.rs (issue #1867).
  'herdr',
  'rio',
  'orca',
  'tmux',
  'warpterminal',
  'windows-terminal',
];

/**
 * 当该终端正确处理扩展按键报告（Kitty keyboard protocol + xterm modifyOtherKeys）
 * 时为 true。
 * WT_SESSION 可识别 Windows Terminal，而不依赖 TERM_PROGRAM（WT 不设置它，
 * SSH 也不转发它）——其 modifyOtherKeys 实现覆盖导航键。它不覆盖 Enter
 * （microsoft/terminal#530）；原生 Windows 上的 Shift+Enter 需要改用
 * win32-input-mode——见 supportsWin32InputMode（issue #147）。
 *
 * 两个环境变量入口使白名单不成为硬上限，因为对此没有可靠的运行时探测：
 * 实现了该协议但不在列表中的终端可通过 `MOSS_TUI_FORCE_EXTENDED_KEYS=1`
 * 选择启用；白名单中的终端若经由会改写输入的层（SSH、嵌套 xterm.js 宿主）
 * 到达，可通过 `MOSS_TUI_DISABLE_EXTENDED_KEYS=1` 选择退出。两者都设置时
 * 退出优先：编码损坏比缺少修饰键更糟。两者都经过 `isEnvTruthy`，因此
 * `true`/`yes`/`on` 与其他 MOSS_TUI 开关一样生效。
 * @param terminal - 小写的终端标识，默认为 `env.terminal`。
 * @param environment - 可选的能力环境，默认为当前进程。
 * @returns 当终端应接收扩展按键推送时返回 true。
 */
export function supportsExtendedKeys(
  terminal: string = env.terminal,
  environment: NodeJS.ProcessEnv = process.env,
): boolean {
  if (isEnvTruthy(environment.MOSS_TUI_DISABLE_EXTENDED_KEYS)) return false;
  if (isEnvTruthy(environment.MOSS_TUI_FORCE_EXTENDED_KEYS)) return true;
  if (environment.WT_SESSION) return true;
  if (terminal === 'vscode') {
    if (environment.NVIM || environment.VIM_TERMINAL) return false;
    const version = environment.TERM_PROGRAM_VERSION;
    // VS Code 从 1.110 起默认启用 Kitty（#294651），但早期的
    // 实现在 1.112 中修复了 Ctrl+C 回归（xterm.js#5737）。
    // 只接纳稳定的 1.x 版本；xterm.js 引擎版本（例如 6.0.0）
    // 不是 VS Code 应用版本，未知/Insiders 保持需显式选择加入。
    return typeof version === 'string' && /^1\.\d+\.\d+$/u.test(version) && gte(version, '1.112.0');
  }
  return EXTENDED_KEYS_TERMINALS.includes(terminal);
}

/**
 * 当 win32-input-mode（DECSET 9001，`CSI ? 9001 h`）应驱动键盘输入时为 true。
 * 这是 ConPTY 特性——应用发出该序列时，Windows Terminal 和经典 conhost
 * 都会切换到该模式。在此模式下，每个按键都作为完整 INPUT_RECORD
 * （`CSI Vk;Sc;Uc;Kd;Cs;Rc _`）到达，这是 Windows 上唯一能保留 Enter 的
 * Shift/Ctrl 位的编码（issue #147）。它取代 kitty/modifyOtherKeys 推送——
 * 调用方必须将它们视为互斥。非 ConPTY 的 Windows 终端（通过 winpty 的
 * mintty）会忽略未知私有模式，并原样回退到经典 VT 输入。
 *
 * 内嵌 xterm.js 宿主可能标识为 `TERM_PROGRAM=vscode`，同时将 xterm.js
 * 引擎版本用作 TERM_PROGRAM_VERSION（Termy 1.4.1 报告 6.0.0）。它们不提供
 * 原生 ConPTY 的输入模式契约：启用 9001 可能把方向键/鼠标序列缩减为末尾的
 * A-D/M 字节，并干扰 IME 提交（issue #215）。原生 VS Code 报告自己的
 * 1.x 应用版本，并保留 win32-input-mode 支持。
 * NVIM/VIM_TERMINAL 标识嵌套 VT 宿主；当未识别的嵌入环境拒绝模式 9001 时，
 * 专门的退出选项也会保留经典输入。
 * @param environment - 可选的能力环境，默认为当前进程。
 * @returns 在受支持的原生 Windows 宿主上返回 true（在 WSL 中永不返回 true）。
 */
export function supportsWin32InputMode(
  platform: NodeJS.Platform = process.platform,
  termProgram: string | undefined = process.env.TERM_PROGRAM,
  termProgramVersion: string | undefined = process.env.TERM_PROGRAM_VERSION,
  environment: NodeJS.ProcessEnv = process.env,
): boolean {
  if (platform !== 'win32') return false;
  // 嵌套 VT 宿主不会暴露外层 ConPTY 的输入记录约定。
  // 请核: Windows Neovim/Vim child environments and post-resume arrow/F-key input.
  if (
    environment.NVIM ||
    environment.VIM_TERMINAL ||
    environment.MOSS_TUI_DISABLE_WIN32_INPUT_MODE === '1'
  )
    return false;

  const version = coerce(termProgramVersion);
  const isEmbeddedXtermJs = termProgram === 'vscode' && version !== null && version.major >= 5;
  return !isEmbeddedXtermJs;
}

/**
 * 同步输出（DEC 2026）是否可用，在模块加载时计算一次——
 * 终端能力不会在会话中途改变。导出以便
 * 调用方传递限定于特定模式的跳过同步提示。
 */
export const SYNC_OUTPUT_SUPPORTED = isSynchronizedOutputSupported();

/**
 * DECSTBM 硬件滚动优化是否可用于绘制 ScrollBox 滚动。每帧调用一次——与
 * SYNC_OUTPUT_SUPPORTED 门控读取相同的环境变量，因此额外成本仅一次比较。
 *
 * 尽管 JediTerm 实现了 DEC 2026，仍被明确排除：其滚动区域（DECSTBM）+
 * CSI S/T 处理偏离 xterm，并且在被差异渲染器逐帧驱动时，会随着内容滚动
 * 逐步损坏屏幕（“JetBrains 终端逐渐乱码”这一类 bug）。差异引擎回退为
 * 逐单元格重绘被移位的行，所有终端对此渲染一致。在 JetBrains 终端上禁用 DECSTBM。
 *
 * zellij 出于同类原因被排除。其 `CSI T`（grid.rs rotate_scroll_region_up）
 * 仅在光标位于滚动区域内时移动行，而其 `CSI r` 在 origin mode 外不会将光标
 * 归位——但渲染器将光标停在屏幕最后一行，位于所有 ScrollBox 之下。移位被
 * 静默丢弃，而差异引擎却假定它已发生，因此每个向上滚动帧都会残留旧行
 * （撕裂、遗留的对话行）。仅撤销 DECSTBM：zellij 确实实现了 DEC 2026，
 * 因此 BSU/ESU 保持开启，帧保持原子性。
 * @returns 当 DECSTBM 滚动优化在该终端上安全时返回 true。
 */
export function isDecstbmSafe(): boolean {
  return SYNC_OUTPUT_SUPPORTED && !isJetBrainsIdeTerminal() && !isZellij();
}

/**
 * 渲染取证：当 MOSS_TUI_RENDER_LOG 指定文件路径时，每个已绘制帧的原始 ANSI 字节
 * 都会追加到该文件（每帧一行 JSON 转义，带时间戳头前缀）。真实终端渲染损坏
 * （缺失行、陈旧属性）无法在无头 xterm 测试装置中复现——这捕获终端收到的确切字节流，
 * 以便将损坏帧与预期屏幕做 diff。需显式启用，未设置时零成本：
 * 环境变量只在模块加载时读取一次。
 */
const RENDER_LOG_PATH = process.env.MOSS_TUI_RENDER_LOG ?? '';

function dumpFrame(buffer: string): void {
  if (RENDER_LOG_PATH === '') return;
  try {
    appendFileSync(
      RENDER_LOG_PATH,
      `\n===== frame ${new Date().toISOString()} (${buffer.length} bytes) =====\n${JSON.stringify(buffer)}\n`,
    );
  } catch {
    // Forensics must never break rendering: an unwritable log path (bad
    // directory, permissions) drops the dump, not the frame.
  }
}

/**
 * 终端渲染到的输出流。
 */
export type Terminal = {
  stdout: Writable;
  stderr: Writable;
};

/**
 * 将帧差异作为单次缓冲写入写到终端。除非设置了
 * skipSyncMarkers，否则用 BSU/ESU 同步更新标记包裹
 * 输出。差异不包含任何补丁时为无操作。
 * @param terminal - 要写入的终端。
 * @param diff - 要渲染的帧差异补丁。
 * @param skipSyncMarkers - 为 true 时省略 BSU/ESU 包裹。
 */

/**
 * 将帧 diff 作为单次缓冲写入写到终端。除非设置 skipSyncMarkers，
 * 否则用 BSU/ESU 同步更新标记包裹输出。当 diff 不含补丁时为无操作。
 * @param terminal - 要写入的终端。
 * @param diff - 要渲染的帧 diff 补丁。
 * @param skipSyncMarkers - 为 true 时省略 BSU/ESU 包裹。
 * @param onWritten - 此帧的可选完成回执，包括先前排队输出。
 */
export function writeDiffToTerminal(
  terminal: Terminal,
  diff: Diff,
  skipSyncMarkers = false,
  onWritten?: (error?: Error | null) => void,
): void {
  const buffer = serializeDiff(terminal, diff, skipSyncMarkers);
  if (buffer === '' && onWritten === undefined) return;
  // 呈现等待者需要流的完成，而不仅是入队。
  // 空 diff 使用空写入作为先前排队字节的屏障。
  if (onWritten === undefined) terminal.stdout.write(buffer);
  else terminal.stdout.write(buffer, onWritten);
}

export function serializeDiff(terminal: Terminal, diff: Diff, skipSyncMarkers = false): string {
  // 如果没有补丁则无输出
  if (diff.length === 0) {
    return '';
  }

  // BSU/ESU 包装是可选退出的，以保持主屏幕行为不变。
  // 当终端不支持时，调用方传入 skipSyncMarkers=true
  // DEC 2026（例如 tmux）且开销敏感（高频备用屏）。
  const useSync = !skipSyncMarkers;

  // 将所有写入缓冲到单个字符串中，以避免多次 write 调用。
  // 每帧开头都是 SGR_RESET + link('')：diff 引擎计算样式
  // 以及从帧起始的无基线开始超链接切换——通常
  // 由上一帧尾部的重置保证，但被截断的帧
  // （写入中断、PTY 字节丢失）会让终端卡在
  // 带颜色的 SGR / 未闭合的超链接。每次擦除、硬件滚动和 LF
  // 滚动会用 CURRENT 背景填充空白单元格（BCE），因此一个卡住的
  // 红色背景会淹没整个区域（issue #10）。每帧约 12 字节
  // 将基线假设变为每帧保证；在健康的
  // 帧中，这两个序列都是幂等的空操作。
  let buffer = (useSync ? BSU : '') + SGR_RESET + link('');

  for (const patch of diff) {
    switch (patch.type) {
      case 'stdout':
        buffer += patch.content;
        break;
      case 'clear':
        if (patch.count > 0) {
          buffer += eraseLines(patch.count);
        }
        break;
      case 'clearTerminal':
        // 屏幕 + 回滚区的硬清除。必须在 BSU/ESU 之外运行
        // 同步块：Windows Terminal 会将视口弹回顶部
        // 当 2J/3J 在同步更新块内执行时
        // —— 这就是基于 scrollUp 的“软”清除的原因
        // 曾经存在过。关闭块、清除、重新打开。一切都保持
        // 在同一次写入中，因此终端处理时没有
        // 中间绘制。硬清除实际会移除 UI 的
        // 回滚区快照（重复开屏大标题 那类 bug）；
        // 旧的软清除（CSI n S）会将活动视口推入
        // 回滚区，反而每次重置都留下一份全新的完整 UI 副本。
        // 仅屏幕的硬清除：2J + home，不用 3J。擦除回滚区
        // 会在这里每次稳定时摧毁用户全部可见历史
        // 收缩（“上下文丢失 / 无法滚动”的报告）——内联
        // transcript 就是回滚缓冲区；擦除它以避免重复
        // 快照绝不是可接受的取舍。2J 清除屏幕以
        // 重绘，而视口上方的所有内容保留。
        // 在 DEC 2026 同步块之外执行（拆分 begin/end）：WT
        // 在同步……内运行 2J 时会把视口拽到顶部
        // 更新。
        buffer +=
          (useSync ? ESU : '') + SGR_RESET + ERASE_SCREEN + CURSOR_HOME + (useSync ? BSU : '');
        break;
      case 'cursorHide':
        buffer += HIDE_CURSOR;
        break;
      case 'cursorShow':
        buffer += SHOW_CURSOR;
        break;
      case 'cursorMove':
        buffer += cursorMove(patch.x, patch.y);
        break;
      case 'cursorTo':
        buffer += cursorTo(patch.col);
        break;
      case 'carriageReturn':
        buffer += '\r';
        break;
      case 'hyperlink':
        buffer += link(patch.uri);
        break;
      case 'styleStr':
        buffer += patch.str;
        break;
    }
  }

  // 添加同步更新结束并刷新缓冲区
  if (useSync) buffer += ESU;
  dumpFrame(buffer);
  return buffer;
}
