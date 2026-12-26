// UI/TUI/src/channel/sanitize.ts
/**
 * 插件提供文本的渲染路径清洗契约——所有受管 UI 接缝
 * （对话框、状态行、条目渲染器、rewind 模式、决策通知）背后的
 * 唯一实现。TUI-PROP-009 Track A 使这些规则成为规范，
 * 因此它们只存在于一处：
 *
 * - C0/C1 控制字符被剥离（替换为空格）——插件文本
 *   绝不能把转义序列偷运到屏幕上；
 * - 空白折叠为单个空格（渲染路径是单行的）；
 * - 宽度以终端单元格（绝非 string.length）为上限并
 *   加省略号。
 *
 * 非标量输入会被丢弃，绝不用 `String()` 强制转换——`String({})`
 * 会把 "[object Object]" 放到渲染路径上。标量
 * （string/number/boolean）先通过 String() 转换。
 */

import { stringWidth } from '../ink/string-width';
import { getGraphemeSegmenter } from '../lib/intl';

/** 为渲染路径净化已是字符串的值。 */
export function cleanRenderText(value: string, maxCells: number): string {
  // 在剥离控制字节之前移除完整的 ANSI 控制序列。
  // 否则像 ESC[31m 这样的 SGR 会变成可见的垃圾字符 "[31m"。
  const withoutAnsi = value
    .replace(/\u001B\][^\u0007]*(?:\u0007|\u001B\\)/gu, '')
    .replace(/\u001B\[[0-?]*[ -/]*[@-~]/gu, '');
  // 有意为之：净化不可信的渲染路径文本
  const flat = withoutAnsi
    .replace(/[\x00-\x1f\x7f-\x9f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (stringWidth(flat) <= maxCells) return flat;
  let out = '';
  for (const ch of flat) {
    if (stringWidth(out + ch) > maxCells - 1) break;
    out += ch;
  }
  return `${out}...`;
}

/**
 * 清理将要进入多行块的不可信插件文本（`pushLocal` 报告）：逐行剥离方式
 * 与 {@link cleanRenderText} 相同，但这里的换行是结构，而非可折叠的空白。
 * 空白行会被丢弃，使报告中的每一行对应 transcript 中的一行。
 */
export function cleanBlockLines(value: string, maxCells: number): string[] {
  return value
    .split(/\r?\n/u)
    .map((line) => cleanRenderText(line, maxCells))
    .filter((line) => line !== '');
}

/** 有界的仅本地注册表输出。显式命令块保持
   *  现有的 cleanBlockLines 约定；报告保留缩进和空行。 */
export function cleanCommandReport(value: string): { lines: string[]; truncated: boolean } {
  const maxCodeUnits = 65_536;
  const maxLines = 200;
  const maxCells = 4000;
  // 末尾行终止符（`\n`、`\r\n` 或单独的 `\r`）不是空的
  // 报告行；留下 `\r` 会向最后的
  // 行（裁剪 4000 单元格的行或伪造 64K 截断）。
  const raw = value.replace(/\r\n$|[\r\n]$/u, '');
  let bounded = raw.slice(0, maxCodeUnits);
  // 不要在分配边界处拆分 Unicode 标量。
  if (bounded.length < raw.length && /[\uD800-\uDBFF]$/u.test(bounded))
    bounded = bounded.slice(0, -1);
  let truncated = bounded.length < raw.length;
  const rows = bounded.split(/\r?\n/u);
  if (rows.length > maxLines) truncated = true;
  const lines = rows.slice(0, maxLines).map((row) => {
    const plain = flattenPasteInline(row);
    if (stringWidth(plain) <= maxCells) return plain;
    truncated = true;
    let clipped = '';
    let cells = 0;
    for (const { segment } of getGraphemeSegmenter().segment(plain)) {
      const width = stringWidth(segment);
      if (cells + width > maxCells - 1) break;
      clipped += segment;
      cells += width;
    }
    return `${clipped}...`;
  });
  return { lines: raw === '' ? [] : lines, truncated };
}

/**
 * 清洗不可信（可能非字符串）的值。非标量——对象、
 * 数组、函数、symbol、null/undefined——产生 ''，使调用方走
 * 丢弃/拒绝路径；标量先强制转换再清洗。
 */
export function cleanScalarText(value: unknown, maxCells: number): string {
  if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean')
    return '';
  return cleanRenderText(String(value), maxCells);
}

/**
 * 截断到单元格预算，不加省略号、不折叠空白、也不做任何
 * 其他改动 —— 这是编辑路径上 {@link cleanRenderText} 的对应物。
 * 输入面板限制用户键入/粘贴的内容；插入 '…' 或
 * 折叠空格会破坏用户仍可编辑的文本。
 */
export function capCells(value: string, maxCells: number): string {
  if (stringWidth(value) <= maxCells) return value;
  let out = '';
  for (const ch of value) {
    if (stringWidth(out + ch) > maxCells) break;
    out += ch;
  }
  return out;
}

/** C0/C1 控制字符 → 空格，其他一概不动。单行
 *  输入面板用它展平粘贴内容（换行变为空格——
 *  面板没有供它们显示的第二行）。 */
export function flattenInline(value: string): string {
  // 有意为之：净化不可信的渲染路径文本
  return value.replace(/[\x00-\x1f\x7f-\x9f]/g, ' ');
}

/**
 * 用于终端/剪贴板粘贴的单行字段入口：先剥离完整的
 * ANSI/OSC 序列（粘贴内容属于用户可控字节——否则夹带的
 * ESC[… 会突破渲染路径），然后将
 * 所有剩余的 C0/C1 控制字符压平为空格。与 {@link flattenInline} 不同，
 * 此函数绝不会留下 `[31m` 之类的残留；这两个正则与
 * {@link cleanRenderText} 的剥离逻辑一致，最后一轮则处理其余字符。
 */
export function flattenPasteInline(value: string): string {
  const withoutAnsi = value
    .replace(/\u001B\][^\u0007]*(?:\u0007|\u001B\\)/gu, '')
    .replace(/\u001B\[[0-?]*[ -/]*[@-~]/gu, '');
  return flattenInline(withoutAnsi);
}

/** 双向覆盖/隔离符和不可见分隔符：不可见，而单个
 *  紧邻宿主字段（`#sessionId`、cwd）的 U+202E 可能翻转其后
 *  文本的显示方向。页脚字段紧挨着那些来源标签，
 *  因此它们会优先剥离这一类字符。
 *
 *  连接符 U+200C（ZWNJ）和 U+200D（ZWJ）有意不包含在内：
 *  它们是正字法所需的（波斯语、印度语系）并用于组合 emoji 序列，
 *  剥离它们会改写插件的文本并夸大其单元格
 *  宽度（一个 ZWJ 家族 emoji 测量为 2 格，去掉连接符则为 6 格）。 */
const BIDI_AND_INVISIBLE_MARKS =
  /[\u200B\u200E\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/gu;

/**
 * 页脚字段入口：通用渲染清理，外加双向控制符和
 * 不可见分隔符。与 {@link cleanRenderText} 分开，使
 * 现有的托管 UI 调用方保持其精确行为。非标量产出
 * ''（调用方在拒绝与清除之间决定）；标量先强制转换再
 * 清理。
 */
export function cleanStatusFieldText(value: unknown, maxCells: number): string {
  if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean')
    return '';
  return cleanRenderText(String(value).replace(BIDI_AND_INVISIBLE_MARKS, ''), maxCells);
}

/** 发往 Toast 的插件文本（否决原因、已处理通知、回退摘要）
 *  和单行转录通知同样是渲染路径数据：同样的
 *  清洗，以及 toast 宽度上限。 */
export const NOTICE_CELLS = 200;

// ── 工具 / 审批文本净化 ──────────────────────────────────────
// 进程输出（PowerShell stderr、CLI 转储……）与工具参数是不可信的
// 字节。Windows ConPTY 将一行的每个码点都计为一个列步进
// 而单元格网格将零宽标记折叠进前一个单元格：一行
// 包含组合标记的行会失去相应数量的可写单元格，写入其
// 最后一列会换行到下一行，永久使 diff 引擎失步。
// 像“U+FFFD + U+05B7”这样的乱码恰好落入该类，因此渲染路径的
// 工具卡片 / 审批详情的文本在布局前被规范化。

/** 完整的 ANSI/OSC/DCS/PM/APC 转义序列（带未终止回退）。 */
const ESCAPE_SEQUENCE_RE =
  // 有意为之：渲染路径上的不可信工具输出
  /\u001B(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001B]*(?:\u0007|\u001B\\)?|[PX^_][^\u001B]*(?:\u001B\\)?|[@-Z\\-_])/gu;

/** 从不携带文本的控制字符（换行由调用方处理）。 */
// 有意为之：渲染路径上的不可信工具输出
const CONTROL_CHARS_RE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/gu;

/** 因乱码解码而粘在 U+FFFD 上的组合/格式标记。 */
const REPLACEMENT_MARK_TAIL_RE = /\uFFFD[\p{Mn}\p{Me}\p{Cf}\u200D\uFE0E\uFE0F]*/gu;

/** 将孤立 UTF-16 代理项替换为 U+FFFD，保持有效代理对不变。 */
function replaceLoneSurrogates(value: string): string {
  return value.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]|[\uD800-\uDFFF]/g, (m) =>
    m.length === 2 ? m : '\uFFFD',
  );
}

/** 规范化一个物理行（无换行）：移除控制字符/ANSI/零宽字符。 */
function sanitizeToolLineCore(line: string): string {
  let text = line
    .replace(ESCAPE_SEQUENCE_RE, '')
    .replace(/\t/gu, '    ')
    .replace(CONTROL_CHARS_RE, '')
    .replace(BIDI_AND_INVISIBLE_MARKS, '');
  text = text.normalize('NFC');
  text = replaceLoneSurrogates(text);
  // 丢弃附加在替换字符上的组合标记，然后折叠连续的
  // 替换字符（一个乱码字节序列仍可读为 "�"）。
  text = text.replace(REPLACEMENT_MARK_TAIL_RE, '\uFFFD').replace(/\uFFFD{2,}/gu, '\uFFFD');
  return text;
}

/**
 * 为渲染路径清理不可信的多行工具/审批文本：
 * 剥离 ANSI/OSC 转义、控制字符和不可见格式字符，
 * 将 `\r` 进度重写折叠到其最终状态（与实时
 * 输出相同规则）、NFC 规范化、替换孤立代理项，并丢弃紧贴
 * U+FFFD（乱码）的组合标记。换行作为结构保留。
 */
export function sanitizeToolText(value: string): string {
  if (value === '') return value;
  const normalized = value.replace(/\r\n/gu, '\n');
  return normalized
    .split('\n')
    .map((line) => {
      const carriage = line.lastIndexOf('\r');
      return sanitizeToolLineCore(carriage === -1 ? line : line.slice(carriage + 1));
    })
    .join('\n');
}

/**
 * {@link sanitizeToolText} 的单行变体：换行折叠为空格。
 * 用于左对齐字段，如审批标题、原因、选项标签。
 */
export function sanitizeToolLine(value: string): string {
  return sanitizeToolText(value).replace(/\n+/gu, ' ').trim();
}
