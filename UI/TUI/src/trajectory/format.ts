// UI/TUI/src/trajectory/format.ts
/**
 * 轨迹格式化——时长、时钟、徽标与热度。
 *
 * 仅用于展示，且有意放在 UI 层而非投影旁边：这些决策关乎终端宽度和
 * 调色板，而非会话日志的含义。
 */

import { stringWidth } from '../ink/string-width';
import type { Theme } from '../theme';
import type { TrajKind } from '../view/types';

/**
 * 截断到终端显示宽度，感知 CJK（宽字符占两列）。用于调用方必须精确控制切割的场合：
 * Ink 自带的 `wrap="truncate"` 在内容与盒子等宽时（而非更宽时）就会追加省略号，
 * 这会静默吃掉按自然宽度精确布局的右对齐组的最后一个字符。
 *
 * @param text - 纯文本（无 ANSI）。
 * @param maxWidth - 列预算，包含省略号。
 * @returns 放得下时原样返回 `text`，否则返回以 `…` 结尾的截断结果。
 */
export function truncateWidth(text: string, maxWidth: number): string {
  if (maxWidth <= 0) return '';
  if (stringWidth(text) <= maxWidth) return text;
  let width = 0;
  let out = '';
  for (const char of text) {
    const charWidth = stringWidth(char);
    if (width + charWidth > maxWidth - 1) break;
    width += charWidth;
    out += char;
  }
  return `${out}…`;
}

/** 纪元毫秒时间戳对应的 `HH:MM:SS` 本地挂钟时间。 */
export function formatClock(time: number): string {
  const date = new Date(time);
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/**
 * 紧凑时长：`82ms` / `1.4s` / `2m05s` / `1h04m`。
 *
 * 每种形式最多六列宽，因此账本的时长列
 * 在快速调用后跟慢速调用时绝不会重新排版。
 */
export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '—';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  if (ms < 3_600_000) {
    const minutes = Math.floor(ms / 60_000);
    return `${minutes}m${String(Math.round((ms % 60_000) / 1000)).padStart(2, '0')}s`;
  }
  const hours = Math.floor(ms / 3_600_000);
  return `${hours}h${String(Math.floor((ms % 3_600_000) / 60_000)).padStart(2, '0')}m`;
}

/** 紧凑 token 计数：`840` / `12.4k` / `1.1M`。 */
export function formatTokens(count: number): string {
  if (count < 1000) return String(Math.round(count));
  if (count < 1_000_000) return `${(count / 1000).toFixed(1)}k`;
  return `${(count / 1_000_000).toFixed(1)}M`;
}

/**
 * 时长单元格的热度颜色。
 *
 * 账本的目的通常是找出慢的那一项，因此时长
 * 列用颜色编码量级：不到一秒的隐退，数十秒
 * 警告，分钟级则大声疾呼。读一列数字是负担；看到
 * 一个红色单元格则不是。
 */
export function heatColor(ms: number | undefined): keyof Theme {
  if (ms === undefined) return 'subtle';
  if (ms >= 60_000) return 'error';
  if (ms >= 10_000) return 'warning';
  if (ms >= 1000) return 'inactiveShimmer';
  return 'subtle';
}

/**
 * 表示行自身耗时的成本字形——绝对且可学习的刻度。
 *
 * 相对刻度（视野中最高的行 = 完整方块）会在每次滚动时
 * 重新学习；固定阈值意味着 `█` 始终表示“超过一分钟”，`▁`
 * 始终表示“瞬间”，因此经过一次会话后，无需看旁边的数字就能读懂这一列。
 * 每个档位大致相差半个数量级，
 * 这是人类实际会据此行动的分辨率。
 */
export function costGlyph(ms: number | undefined): string {
  if (ms === undefined) return ' ';
  if (ms >= 60_000) return '█';
  if (ms >= 30_000) return '▇';
  if (ms >= 10_000) return '▆';
  if (ms >= 3_000) return '▅';
  if (ms >= 1_000) return '▄';
  if (ms >= 300) return '▃';
  if (ms >= 100) return '▂';
  return '▁';
}

/**
 * 每种行类型的固定宽度徽章文本——六列，包括两侧各一个
 * 单元格的内边距。
 *
 * 内边距将彩色词变成药丸形。背景色紧贴字形
 * 看起来像荧光笔涂抹；两侧各留一个单元格底色
 * 看起来像芯片，而芯片让眼睛能够按类型对四十行
 * 分组，而无需阅读任何一行。
 */
export const KIND_BADGE: Record<TrajKind, string> = {
  turn: ' TURN ',
  step: ' STEP ',
  user: ' USR  ',
  assistant: ' AST  ',
  thinking: ' THK  ',
  tool: ' TOOL ',
  subtool: ' SUB  ',
  retry: ' RTY  ',
  approval: ' APR  ',
  compaction: ' CMP  ',
  system: ' SYS  ',
  context: ' CTX  ',
  todo: ' TODO ',
};

/** 最窄布局层级使用的单字符徽标。 */
export const KIND_GLYPH: Record<TrajKind, string> = {
  turn: '>',
  step: '.',
  user: '>',
  assistant: '*',
  thinking: '*',
  tool: '@',
  subtool: ':',
  retry: 'r',
  approval: '!',
  compaction: '=',
  system: '#',
  context: '+',
  todo: '+',
};

/**
 * 各类型的徽章前景色。背景色来自 {@link KIND_BADGE_BG}——
 * 二者组合起来像一个药丸标签，在密集账本中比
 * 仅用彩色文本清晰得多。
 */
export const KIND_FG: Record<TrajKind, keyof Theme> = {
  turn: 'text',
  step: 'subtle',
  user: 'suggestion',
  assistant: 'accent',
  // 推理是环境性的：它是数量最多的行类型，也是最不
  // 常常是你前来寻找的东西，所以它退居其次，而不是争夺
  // 带有供眼睛识别的工具名。
  thinking: 'inactive',
  tool: 'chromeYellow',
  subtool: 'autoAccept',
  retry: 'error',
  approval: 'warning',
  compaction: 'planMode',
  system: 'planMode',
  context: 'success',
  todo: 'planMode',
};

/**
 * 各类型的徽章背景，或对不填充更易读的类型返回 `undefined`
 * （结构行，应隐退在工作行之后）。
 */
export const KIND_BADGE_BG: Partial<Record<TrajKind, keyof Theme>> = {
  user: 'userMessageBackground',
  assistant: 'userMessageBackground',
  tool: 'bashMessageBackgroundColor',
  subtool: 'bashMessageBackgroundColor',
  retry: 'diffRemoved',
  approval: 'diffRemovedDimmed',
  compaction: 'diffAddedDimmed',
  system: 'diffAddedDimmed',
  context: 'diffAdded',
  todo: 'diffAdded',
};

/**
 * 给定终端宽度下的账本列预算。
 *
 * 整列丢弃而不是让行换行：账本行一旦换行就会破坏使整个视图易于扫读的
 * 对齐，因此在每个档位行仍然恰好是一行。
 */
interface LedgerLayout {
  /** 徽章列的宽度：6（带内边距的胶囊），1（裸字形）。 */
  readonly badge: 6 | 1;
  /** 显示 `#N` 索引列。 */
  readonly index: boolean;
  /** 显示 `→ result` 预览。 */
  readonly outcome: boolean;
  /** 标签 + 详情预览可用的字符数。 */
  readonly detail: number;
}

/**
 * 解析某个终端宽度下的列预算。
 *
 * @param columns - 以单元格为单位的终端宽度。
 * @returns 该档位的预算；`detail` 绝不低于 12，即使终端异常窄，
 *   标签本身也能保留。
 */
export function ledgerLayout(columns: number): LedgerLayout {
  // 固定开销：spine (2) + clock (8) + pill (6) + cost (1) + duration (7)，
  // 每个之间再加一格间隙。
  if (columns >= 110)
    return { badge: 6, index: true, outcome: true, detail: Math.max(12, columns - 72) };
  if (columns >= 90)
    return { badge: 6, index: true, outcome: true, detail: Math.max(12, columns - 64) };
  if (columns >= 70)
    return { badge: 6, index: false, outcome: false, detail: Math.max(12, columns - 26) };
  return { badge: 1, index: false, outcome: false, detail: Math.max(12, columns - 16) };
}
