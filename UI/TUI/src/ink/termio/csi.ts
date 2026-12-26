// UI/TUI/src/ink/termio/csi.ts
/**
 * CSI（控制序列引导符）类型
 *
 * CSI 命令参数的枚举和类型。
 */

import { ESC, ESC_TYPE, SEP } from './ansi';

/** CSI 引导前缀：ESC 后跟 `[`。 */
const CSI_PREFIX = ESC + String.fromCharCode(ESC_TYPE.CSI);

/**
 * CSI 参数字节范围
 */
const CSI_RANGE = {
  PARAM_START: 0x30,
  PARAM_END: 0x3f,
  INTERMEDIATE_START: 0x20,
  INTERMEDIATE_END: 0x2f,
  FINAL_START: 0x40,
  FINAL_END: 0x7e,
} as const;

/**
 * 检查字节是否为 CSI 参数字节。
 * @param byte - 要检查的字节值。
 * @returns 字节位于参数范围（0x30-0x3F）时为 true。
 */
export function isCSIParam(byte: number): boolean {
  return byte >= CSI_RANGE.PARAM_START && byte <= CSI_RANGE.PARAM_END;
}

/**
 * 检查字节是否为 CSI 中间字节。
 * @param byte - 要检查的字节值。
 * @returns 字节位于中间范围（0x20-0x2F）时为 true。
 */
export function isCSIIntermediate(byte: number): boolean {
  return byte >= CSI_RANGE.INTERMEDIATE_START && byte <= CSI_RANGE.INTERMEDIATE_END;
}

/**
 * 检查字节是否为 CSI 终止字节（@ 到 ~）。
 * @param byte - 要检查的字节值。
 * @returns 字节位于终止范围（0x40-0x7E）时为 true。
 */
export function isCSIFinal(byte: number): boolean {
  return byte >= CSI_RANGE.FINAL_START && byte <= CSI_RANGE.FINAL_END;
}

/**
 * 生成 CSI 序列：ESC [ p1;p2;...;pN final。
 * 只有一个参数时，它被视为原始主体；有多个
 * 参数时，最后一个是终止字节，其余是用分号连接的
 * 参数。
 * @param args - 序列各部分。
 * @returns 完整的 CSI 序列字符串。
 */
export function csi(...args: (string | number)[]): string {
  if (args.length === 0) return CSI_PREFIX;
  if (args.length === 1) return `${CSI_PREFIX}${args[0]}`;
  const params = args.slice(0, -1);
  const final = args[args.length - 1];
  return `${CSI_PREFIX}${params.join(SEP)}${final}`;
}

/**
 * CSI 终止字节 —— 命令标识符
 */
export const CSI = {
  // 光标移动
  CUU: 0x41, // A —— 光标上移
  CUD: 0x42, // B —— 光标下移
  CUF: 0x43, // C —— 光标前移
  CUB: 0x44, // D —— 光标后退
  CNL: 0x45, // E —— 光标下一行
  CPL: 0x46, // F —— 光标上一行
  CHA: 0x47, // G —— 光标水平绝对定位
  CUP: 0x48, // H —— 光标位置
  CHT: 0x49, // I —— 光标水平制表
  VPA: 0x64, // d —— 垂直位置绝对定位
  HVP: 0x66, // f —— 水平垂直位置

  // 擦除
  ED: 0x4a, // J —— 屏幕擦除
  EL: 0x4b, // K —— 行内擦除
  ECH: 0x58, // X —— 擦除字符

  // 插入/删除
  IL: 0x4c, // L —— 插入行
  DL: 0x4d, // M —— 删除行
  ICH: 0x40, // @ —— 插入字符
  DCH: 0x50, // P —— 删除字符

  // 滚动
  SU: 0x53, // S —— 向上滚动
  SD: 0x54, // T —— 向下滚动

  // 模式
  SM: 0x68, // h —— 设置模式
  RM: 0x6c, // l —— 重置模式

  // SGR
  SGR: 0x6d, // m —— Select Graphic Rendition

  // 其他
  DSR: 0x6e, // n —— 设备状态报告
  DECSCUSR: 0x71, // q - 设置光标样式（带空格中间字节）
  DECSTBM: 0x72, // r —— 设置上下边距
  SCOSC: 0x73, // s —— 保存光标位置
  SCORC: 0x75, // u —— 恢复光标位置
  CBT: 0x5a, // Z - Cursor Backward Tabulation
} as const;

/**
 * 显示区域擦除（ED 命令参数）
 */
export const ERASE_DISPLAY = ['toEnd', 'toStart', 'all', 'scrollback'] as const;

/**
 * 行内擦除区域（EL 命令参数）
 */
export const ERASE_LINE_REGION = ['toEnd', 'toStart', 'all'] as const;

/**
 * 光标样式（DECSCUSR）
 */
type CursorStyle = 'block' | 'underline' | 'bar';

/**
 * DECSCUSR 参数 0-6 的光标样式查找表，将每种光标
 * 形状与其闪烁标志配对。
 */
export const CURSOR_STYLES: Array<{ style: CursorStyle; blinking: boolean }> = [
  { style: 'block', blinking: true }, // 0 —— 默认
  { style: 'block', blinking: true }, // 1
  { style: 'block', blinking: false }, // 2
  { style: 'underline', blinking: true }, // 3
  { style: 'underline', blinking: false }, // 4
  { style: 'bar', blinking: true }, // 5
  { style: 'bar', blinking: false }, // 6
];

// 光标移动生成器

/**
 * 设置光标样式（DECSCUSR，`CSI Ps SP q`）。
 *
 * Ps 将形状与闪烁耦合：0 = XTerm 中的闪烁方块（部分终端
 * 改为恢复用户设置），1/3/5 = 闪烁的
 * 方块/下划线/竖条，2/4/6 = 相同形状的稳定态（见 `CURSOR_STYLES`）。
 *
 * @param ps - DECSCUSR 参数。
 * @returns 该 CSI 序列。
 */
export function cursorStyle(ps: number): string {
  return `${CSI_PREFIX}${ps} q`;
}

/**
 * 光标上移 n 行（CSI n A）。
 * @param n - 移动的行数；默认为 1。
 * @returns 该 CSI 序列，n 为 0 时返回空字符串。
 */
export function cursorUp(n = 1): string {
  return n === 0 ? '' : csi(n, 'A');
}

/**
 * 光标下移 n 行（CSI n B）。
 * @param n - 移动的行数；默认为 1。
 * @returns 该 CSI 序列，n 为 0 时返回空字符串。
 */
export function cursorDown(n = 1): string {
  return n === 0 ? '' : csi(n, 'B');
}

/**
 * 光标前移 n 列（CSI n C）。
 * @param n - 移动的列数；默认为 1。
 * @returns 该 CSI 序列，n 为 0 时返回空字符串。
 */
function cursorForward(n = 1): string {
  return n === 0 ? '' : csi(n, 'C');
}

/**
 * 光标后移 n 列（CSI n D）。
 * @param n - 移动的列数；默认为 1。
 * @returns 该 CSI 序列，n 为 0 时返回空字符串。
 */
function cursorBack(n = 1): string {
  return n === 0 ? '' : csi(n, 'D');
}

/**
 * 将光标移动到列 n（从 1 开始计数）（CSI n G）。
 * @param col - 从 1 开始计数的目标列。
 * @returns 该 CSI 序列。
 */
export function cursorTo(col: number): string {
  return csi(col, 'G');
}

/** 将光标移至第 1 列（CSI G） */
const CURSOR_LEFT = csi('G');

/**
 * 将光标移动到 row, col（1 起始）（CSI row ; col H）。
 * @param row - 1 起始的目标行。
 * @param col - 1 起始的目标列。
 * @returns 该 CSI 序列。
 */
export function cursorPosition(row: number, col: number): string {
  return csi(row, col, 'H');
}

/** 将光标移至起始位置（CSI H） */
export const CURSOR_HOME = csi('H');

/**
 * 相对当前位置移动光标。
 * x 为正 = 向右，x 为负 = 向左。
 * y 为正 = 向下，y 为负 = 向上。
 * @param x - 水平增量（以列计）。
 * @param y - 垂直增量（以行计）。
 * @returns 拼接后的 CSI 序列；两个增量都为 0 时为空字符串。
 */
export function cursorMove(x: number, y: number): string {
  let result = '';
  // 先水平（与 ansi-escapes 行为一致）
  if (x < 0) {
    result += cursorBack(-x);
  } else if (x > 0) {
    result += cursorForward(x);
  }
  // 然后垂直
  if (y < 0) {
    result += cursorUp(-y);
  } else if (y > 0) {
    result += cursorDown(y);
  }
  return result;
}

// 保存/恢复光标位置

// 擦除生成器

/** 擦除整行 —— 常量形式 */
const ERASE_LINE = csi(2, 'K');

/**
 * 从光标擦除到屏幕末尾（CSI J）。
 * @returns 该 CSI 序列。
 */
export function eraseToEndOfScreen(): string {
  return csi('J');
}

/** 擦除整个屏幕 —— 常量形式 */
export const ERASE_SCREEN = csi(2, 'J');

/**
 * 显式整屏空格清屏：逐行定位并写入空格，最后回到左上角。
 *
 * 为什么不能只靠 ERASE_SCREEN（2J）：部分终端 / ConPTY 的备用缓冲不会因 2J
 * 真正清空（或保留了上一个界面 / 主屏复制来的内容），而渲染器全帧重绘会跳过
 * 无样式空格（visibleCellAtIndex），这些旧字符就会从透明格子里透出来。
 * 写入真实空格字符是任何终端都必须落格的操作，可保证屏幕初始干净。
 * @param cols - 终端列数（至少 1）。
 * @param rows - 终端行数（至少 1）。
 * @returns 清屏 + 回左上角的控制序列。
 */
export function blankScreenSequence(cols: number, rows: number): string {
  const width = Math.max(1, Math.floor(cols));
  const height = Math.max(1, Math.floor(rows));
  const line = ' '.repeat(width);
  let out = '';
  for (let row = 1; row <= height; row++) {
    out += cursorPosition(row, 1) + line;
  }
  return out + CURSOR_HOME;
}

/** 擦除回滚缓冲区（CSI 3 J） */
export const ERASE_SCROLLBACK = csi(3, 'J');

/**
 * 从光标所在行开始擦除 n 行，同时向上移动光标。
 * 逐行擦除并上移，最终停在列 1。
 * @param n - 要擦除的行数。
 * @returns 擦除与光标序列的组合；n 为 0 或负数时返回空字符串。
 */
export function eraseLines(n: number): string {
  if (n <= 0) return '';
  let result = '';
  for (let i = 0; i < n; i++) {
    result += ERASE_LINE;
    if (i < n - 1) {
      result += cursorUp(1);
    }
  }
  result += CURSOR_LEFT;
  return result;
}

/** 重置所有 SGR 属性（CSI 0 m）。擦除/滚动序列会用当前背景色填充空白
 *  单元格（BCE）——在任何不得继承可能残留背景色的此类序列之前加上它
 *  （例如被截断的帧留下了激活的彩色 SGR 之后）。 */
export const SGR_RESET = csi(0, 'm');

// 滚动

/**
 * 向上滚动 n 行（CSI n S）。
 * @param n - 滚动的行数；默认为 1。
 * @returns 该 CSI 序列，n 为 0 时返回空字符串。
 */
export function scrollUp(n = 1): string {
  return n === 0 ? '' : csi(n, 'S');
}

/**
 * 向下滚动 n 行（CSI n T）。
 * @param n - 滚动的行数；默认为 1。
 * @returns 该 CSI 序列，n 为 0 时返回空字符串。
 */
export function scrollDown(n = 1): string {
  return n === 0 ? '' : csi(n, 'T');
}

/**
 * 设置滚动区域（DECSTBM，CSI top;bottom r）。从 1 开始索引，含两端。
 * @param top - 区域首行的 1 起始索引。
 * @param bottom - 区域末行的 1 起始索引。
 * @returns CSI 序列。
 */
export function setScrollRegion(top: number, bottom: number): string {
  return csi(top, bottom, 'r');
}

/** 将滚动区域重置为全屏（DECSTBM，CSI r）。光标归位。 */
export const RESET_SCROLL_REGION = csi('r');

// 括号粘贴标记（来自终端的输入，而非输出）
// 这些由终端发送，用于在……时界定粘贴的内容
// 括号粘贴模式已启用（通过 DEC 模式 2004）

/** 终端在粘贴内容之前发送（CSI 200 ~） */
export const PASTE_START = csi('200~');

/** 终端在粘贴内容之后发送（CSI 201 ~） */
export const PASTE_END = csi('201~');

// 焦点事件标记（来自终端的输入，而非输出）
// 这些由终端在焦点变化时发送，当
// 焦点事件模式已启用（通过 DEC 模式 1004）

/** 终端获得焦点时发送（CSI I） */
export const FOCUS_IN = csi('I');

/** 终端失去焦点时发送（CSI O） */
export const FOCUS_OUT = csi('O');

// Kitty 键盘协议（CSI u）
// 启用带修饰键信息的增强按键报告
// See: https://sw.kovidgoyal.net/kitty/keyboard-protocol/

/**
 * 启用 Kitty 键盘协议并开启基础修饰键报告
 * CSI > 1 u - 以 flags=1 压入模式（消除转义码歧义）
 * 这使 Shift+Enter 发送 CSI 13;2 u 而不是仅发送 CR
 */
export const ENABLE_KITTY_KEYBOARD = csi('>1u');

/**
 * 禁用 Kitty 键盘协议
 * CSI < u - 弹出键盘模式栈
 */
export const DISABLE_KITTY_KEYBOARD = csi('<u');

/**
 * 启用 xterm modifyOtherKeys 级别 2。
 * tmux 接受此方式（而非 kitty 栈）来启用扩展键——当
 * extended-keys-format 为 csi-u 时，tmux 会以 kitty 格式发出按键。
 */
export const ENABLE_MODIFY_OTHER_KEYS = csi('>4;2m');

/**
 * 禁用 xterm modifyOtherKeys（重置为默认值）。
 */
export const DISABLE_MODIFY_OTHER_KEYS = csi('>4m');

// win32-input-mode（ConPTY，DECSET 9001）
// 仅限 Windows 的键盘协议：终端将每个键报告为完整的
// INPUT_RECORD (CSI Vk;Sc;Uc;Kd;Cs;Rc _)，这是 Enter 的……的唯一方式
// 修饰位在 Windows 上得以保留——Windows Terminal/conhost 实现了
// kitty/modifyOtherKeys，但绝不给 Enter 附加修饰键
// （microsoft/terminal#530），因此 Shift+Enter 与 Enter 无法区分
// 而非经典 VT 序列。Windows Terminal 和经典
// conhost（任何以 ConPTY 为前端的程序）都支持；不认识该私有
// 模式（mintty/winpty）忽略它。
// 参见：doc/specs/#4999 - Conpty 中改进的键盘处理（microsoft/terminal）

/**
 * 启用 win32-input-mode。
 * CSI ? 9001 h——每个按键以 CSI Vk;Sc;Uc;Kd;Cs;Rc _ 形式到达
 */
export const ENABLE_WIN32_INPUT_MODE = csi('?9001h');

/**
 * 禁用 win32-input-mode（恢复经典 VT 输入）。
 * CSI ? 9001 l
 */
export const DISABLE_WIN32_INPUT_MODE = csi('?9001l');
