// UI/TUI/src/ink/termio/dec.ts
/**
 * DEC（Digital Equipment Corporation）私有模式序列
 *
 * DEC 私有模式使用 CSI ? N h（设置）和 CSI ? N l（重置）格式。
 * 这些是 ANSI 标准的终端特定扩展。
 */

import { csi } from './csi';

/**
 * DEC 私有模式编号
 */
export const DEC = {
  CURSOR_VISIBLE: 25,
  ALT_SCREEN: 47,
  ALT_SCREEN_CLEAR: 1049,
  MOUSE_NORMAL: 1000,
  MOUSE_BUTTON: 1002,
  MOUSE_ANY: 1003,
  MOUSE_SGR: 1006,
  FOCUS_EVENTS: 1004,
  BRACKETED_PASTE: 2004,
  SYNCHRONIZED_UPDATE: 2026,
} as const;

/**
 * 生成用于设置 DEC 私有模式的 CSI ? N h 序列。
 * @param mode - DEC 私有模式编号。
 * @returns 该 CSI 序列。
 */
function decset(mode: number): string {
  return csi(`?${mode}h`);
}

/**
 * 生成 CSI ? N l 序列以重置 DEC 私有模式。
 * @param mode - DEC 私有模式编号。
 * @returns 该 CSI 序列。
 */
function decreset(mode: number): string {
  return csi(`?${mode}l`);
}

// 预生成的常用模式序列

/** 启用同步输出更新（DECSET 2026）。 */
export const BSU = decset(DEC.SYNCHRONIZED_UPDATE);

/** 禁用同步输出更新（DECRESET 2026）。 */
export const ESU = decreset(DEC.SYNCHRONIZED_UPDATE);

/** 启用括号粘贴模式（DECSET 2004）。 */
export const EBP = decset(DEC.BRACKETED_PASTE);

/** 禁用括号粘贴模式（DECRESET 2004）。 */
export const DBP = decreset(DEC.BRACKETED_PASTE);

/** 启用焦点事件报告（DECSET 1004）。 */
export const EFE = decset(DEC.FOCUS_EVENTS);

/** 禁用焦点事件报告（DECRESET 1004）。 */
export const DFE = decreset(DEC.FOCUS_EVENTS);

/** 显示光标（DECSET 25）。 */
export const SHOW_CURSOR = decset(DEC.CURSOR_VISIBLE);

/** 隐藏光标（DECRESET 25）。 */
export const HIDE_CURSOR = decreset(DEC.CURSOR_VISIBLE);

/** 进入备用屏幕并清空它（DECSET 1049）。 */
export const ENTER_ALT_SCREEN = decset(DEC.ALT_SCREEN_CLEAR);

/** 退出备用屏幕（DECRESET 1049）。 */
export const EXIT_ALT_SCREEN = decreset(DEC.ALT_SCREEN_CLEAR);
// 鼠标跟踪：1000 报告按钮按下/释放/滚轮，1002 增加拖动
// 事件（按钮移动），1003 增加全移动（未按住按钮——用于
// hover），1006 使用 SGR 格式（CSI < btn;col;row M/m）而不是旧式
// X10 字节。组合起来：滚轮 + 用于选择的点击/拖动 + 悬停。
/**
 * 启用完整鼠标跟踪：模式 1000（点击/释放/滚轮）、1002（拖拽）、
 * 1003（悬停）和 1006（SGR 格式）。
 */
export const ENABLE_MOUSE_TRACKING =
  decset(DEC.MOUSE_NORMAL) +
  decset(DEC.MOUSE_BUTTON) +
  decset(DEC.MOUSE_ANY) +
  decset(DEC.MOUSE_SGR);

/** 禁用 ENABLE_MOUSE_TRACKING 启用的所有鼠标跟踪模式。 */
export const DISABLE_MOUSE_TRACKING =
  decreset(DEC.MOUSE_SGR) +
  decreset(DEC.MOUSE_ANY) +
  decreset(DEC.MOUSE_BUTTON) +
  decreset(DEC.MOUSE_NORMAL);
