// UI/TUI/src/terminal-utils/figures.ts
/**
 * Small, shared glyphs used by the terminal UI. Keep this module limited to
 * symbols with active consumers so each visual mark has one clear meaning.
 *
 * **单一字符集（2026-12）：不再分富字形/ASCII 双档。**
 *
 * 起因：旧实现按平台分两档，但两档里都混着 East-Asian-Ambiguous 字符
 * （`· • … ↑ ↓ ← → ● ✓ ⚠ ❯` 等）。Unicode 推荐这类字符按 1 格算，本项目的
 * `stringWidth` 也按 1 格算（`ambiguousAsWide: false`），但 CJK 终端字体在中文
 * locale 下会把它们画成 2 格宽的字身——模型以为是 1 格、屏幕画成 2 格，于是
 * 后一个字被盖住（真机：`MOSS` 显示成 `OSS-OS`），定宽列还会互相穿插。
 *
 * 现在的口径：**界面里除汉字、全角标点、边框（`─ │ ╭ ╮ ╰ ╯` 等）与像素画
 * （`█ ▀ ▄ ▏ ▎`）之外，一律 ASCII**。汉字的东亚宽度是 Wide（=2，三端一致），
 * 边框与像素画字体覆盖率 100% 且实测三端都是 1 格，均无歧义。这样 Windows /
 * macOS / Linux 看到的是同一份宽度模型，不需要任何平台分支。
 *
 * 新增符号时：只允许 ASCII（U+0020–U+007E），或上面白名单里的三类。
 * @module moss-tui/terminal-utils/figures
 */

/**
 * 兼容用的档位常量：字符集已统一，恒为 `false`。
 * 保留导出是为了不改各个消费方的 import（`MOSS_TUI_GLYPHS=rich|ascii` 仍可
 * 设置，但已不影响输出）。
 */
export const RICH_GLYPHS = false;

/** 活动圆点（`*`）。 */
export const BLACK_CIRCLE = '*';

/** 提示符指针，一个粗体右尖括号（`>`）。 */
export const POINTER = '>';
/** 成功对勾（`+`）。 */
export const TICK = '+';
/** 已落定的工具状态点（`.`）。 */
export const BULLET = '.';
/** 失败的工具状态（`x`）。 */
export const MULTIPLICATION_X = 'x';

/** token 计数器与导航控件使用的方向标记。 */
export const UP_ARROW = '^';
export const DOWN_ARROW = 'v';

/**
 * 字段分隔符（状态栏、工具卡等信息行的 `a | b`）。
 * 竖线是纯 ASCII，宽度在三个平台上都确定是 1 格。
 */
export const FIELD_SEPARATOR = ' | ';

/**
 * 思考帧与落定后的锚点共享两列占位。前导空格
 * 防止流落定时标签发生偏移。
 */
export const THINKING_SPINNER_FRAMES = [' -', ' \\', ' |', ' /'];
export const THINKING_SPINNER_INTERVAL_MS = 80;
/** 推理块停止流式输出后显示的定型标记（`*`）。 */
export const THINKING_SETTLED_MARKER = '*';

/** 输入行头部的会话入口控件（`~ `）。 */
export const HOME_MARK = '~ ';
/** 输入行末端的全屏草稿编辑器控件（`^`）。 */
export const EXPAND_MARK = '^';
/** 子代理会话行上的分支标记（`~`）。 */
export const BRANCH_MARK = '~';
/** 分叉会话行上的分叉标记（`>`）。 */
export const FORK_MARK = '>';

/** Dock 行前缀：立即引导、排队后续、暂留 dock、后续行。 */
export const JOB_STEER_MARK = '!';
export const JOB_QUEUE_MARK = '...';
export const JOB_DOCK_MARK = '||';
export const JOB_FOLLOW_MARK = '>';
/** 按钮标题使用的 Enter 键标签（`Enter`）。 */
export const NEWLINE_MARK = 'Enter';
