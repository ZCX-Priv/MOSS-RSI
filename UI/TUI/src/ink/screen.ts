// UI/TUI/src/ink/screen.ts
import { type AnsiCode, ansiCodesToString, diffAnsiCodes } from '@alcalzone/ansi-tokenize';

import { sanitizeHyperlinkUrl } from '../terminal-utils/hyperlink-url';
import { type Rectangle, type Size, unionRect } from './layout/geometry';
import { BEL, ESC, SEP } from './termio/ansi';
import * as warn from './warn';

// --- 共享池（驻留以提高内存效率） ---

/**
 * 所有屏幕共享的字符串池。
 * 使用共享池后，驻留的字符 ID 在所有屏幕间有效，因此 blitRegion 可以
 * 直接复制 ID（无需重新驻留），diffEach 可以将 ID 作为整数比较
 * （无需字符串查找）。
 */
export class CharPool {
  private strings: string[] = [' ', '']; // 索引 0 = 空格，1 = 空（占位符）
  private stringMap = new Map<string, number>([
    [' ', 0],
    ['', 1],
  ]);
  private ascii: Int32Array = initCharAscii(); // charCode → 索引，-1 = 未驻留

  /**
   * 驻留一个字符串并返回其稳定的池索引。
   * @param char - 要驻留的字符串。
   * @returns 该字符串的池索引。
   */
  intern(char: string): number {
    // ASCII 快速路径：直接数组查找而非 Map.get
    if (char.length === 1) {
      const code = char.charCodeAt(0);
      if (code < 128) {
        const cached = this.ascii[code]!;
        if (cached !== -1) return cached;
        const index = this.strings.length;
        this.strings.push(char);
        this.ascii[code] = index;
        return index;
      }
    }
    const existing = this.stringMap.get(char);
    if (existing !== undefined) return existing;
    const index = this.strings.length;
    this.strings.push(char);
    this.stringMap.set(char, index);
    return index;
  }

  /**
   * 返回池索引对应的字符串，索引越界时
   * 返回空格。
   * @param index - 要查找的池索引。
   * @returns 驻留的字符串。
   */
  get(index: number): string {
    return this.strings[index] ?? ' ';
  }
}

/**
 * 所有屏幕共享的超链接字符串池。
 * 索引 0 表示“无超链接”。
 */
export class HyperlinkPool {
  private strings: string[] = ['']; // 索引 0 = 无超链接
  private stringMap = new Map<string, number>();

  /**
   * 驻留超链接字符串并返回其稳定的池索引。
   * @param hyperlink - 要驻留的超链接；undefined 或空映射为 0。
   * @returns 该超链接的池索引。
   */
  intern(hyperlink: string | undefined): number {
    if (!hyperlink) return 0;
    let id = this.stringMap.get(hyperlink);
    if (id === undefined) {
      id = this.strings.length;
      this.strings.push(hyperlink);
      this.stringMap.set(hyperlink, id);
    }
    return id;
  }

  /**
   * 返回池索引对应的超链接字符串。
   * @param id - 要查找的池索引。
   * @returns 驻留的超链接，索引 0 时为 undefined。
   */
  get(id: number): string | undefined {
    return id === 0 ? undefined : this.strings[id];
  }
}

// 作为 AnsiCode 的 SGR 7（反显）。endCode '\x1b[27m' 标记 VISIBLE_ON_SPACE
// 因此结果 styleId 的第 0 位被设置 → 渲染器不会跳过反转
// 空格视为不可见。
const INVERSE_CODE: AnsiCode = {
  type: 'ansi',
  code: '\x1b[7m',
  endCode: '\x1b[27m',
};
// 粗体（SGR 1）——干净叠加，等宽字体中无重排。endCode 22
// 也会取消 dim（SGR 2）；transitionAnsiCodes 会重新应用相应的
// 目标样式保留的强度。
const BOLD_CODE: AnsiCode = {
  type: 'ansi',
  code: '\x1b[1m',
  endCode: '\x1b[22m',
};
// Faint（SGR 2）：模态层之后的背景阴影。终端原生的
// （每个主流模拟器都通过将前景色向
// 自身的背景），因此它不需要了解终端调色板。
const DIM_CODE: AnsiCode = {
  type: 'ansi',
  code: '\x1b[2m',
  endCode: '\x1b[22m',
};
const INTENSITY_END = '\x1b[22m';

/** sRGB 三元组，每通道 0–255。 */
type Rgb = { readonly r: number; readonly g: number; readonly b: number };

/** 着色后的显式颜色向阴影目标移动的距离。 */
const SHADE_BLEND = 0.5;

/** xterm 256 色调色板项 `n` 的 RGB 值（16–231 立方体，232–255
 *  灰度，0–15 为常规默认值）。 */
function ansi256ToRgb(n: number): Rgb {
  if (n >= 232) {
    const v = 8 + (n - 232) * 10;
    return { r: v, g: v, b: v };
  }
  if (n >= 16) {
    const i = n - 16;
    const levels = [0, 95, 135, 175, 215, 255] as const;
    return {
      r: levels[Math.floor(i / 36) % 6]!,
      g: levels[Math.floor(i / 6) % 6]!,
      b: levels[i % 6]!,
    };
  }
  const basic: readonly Rgb[] = [
    { r: 0, g: 0, b: 0 },
    { r: 205, g: 0, b: 0 },
    { r: 0, g: 205, b: 0 },
    { r: 205, g: 205, b: 0 },
    { r: 0, g: 0, b: 238 },
    { r: 205, g: 0, b: 205 },
    { r: 0, g: 205, b: 205 },
    { r: 229, g: 229, b: 229 },
    { r: 127, g: 127, b: 127 },
    { r: 255, g: 0, b: 0 },
    { r: 0, g: 255, b: 0 },
    { r: 255, g: 255, b: 0 },
    { r: 92, g: 92, b: 255 },
    { r: 255, g: 0, b: 255 },
    { r: 0, g: 255, b: 255 },
    { r: 255, g: 255, b: 255 },
  ];
  return basic[Math.max(0, Math.min(15, n))]!;
}

/** 真彩色（`38;2` / `48;2`）或 256 色（`38;5` / `48;5`）SGR，
 *  表示为平面 + RGB；其他情况返回 null（包括基础 ANSI 颜色——
 *  终端对这些颜色的调色板未知，因此走暗淡路径）。 */
function parseSgrColor(code: string): { plane: 'fg' | 'bg'; rgb: Rgb } | null {
  const match = /^\x1b\[(38|48);(2|5);(\d+)(?:;(\d+);(\d+))?m$/u.exec(code);
  if (match === null) return null;
  const plane = match[1] === '38' ? 'fg' : 'bg';
  if (match[2] === '5') return { plane, rgb: ansi256ToRgb(Number(match[3])) };
  if (match[4] === undefined || match[5] === undefined) return null;
  return { plane, rgb: { r: Number(match[3]), g: Number(match[4]), b: Number(match[5]) } };
}

function sgrColor(plane: 'fg' | 'bg', rgb: Rgb): AnsiCode {
  const clamp = (value: number): number =>
    Number.isFinite(value) ? Math.max(0, Math.min(255, Math.round(value))) : 0;
  return {
    type: 'ansi',
    code: `\x1b[${plane === 'fg' ? 38 : 48};2;${clamp(rgb.r)};${clamp(rgb.g)};${clamp(rgb.b)}m`,
    endCode: plane === 'fg' ? '\x1b[39m' : '\x1b[49m',
  };
}

function mixRgb(from: Rgb, to: Rgb, amount: number): Rgb {
  const channel = (a: number, b: number): number => Math.round(a + (b - a) * amount);
  return { r: channel(from.r, to.r), g: channel(from.g, to.g), b: channel(from.b, to.b) };
}

/**
 * 将单元从样式 `from` 移动到样式 `to` 的 SGR 码。
 * `diffAnsiCodes` 用 SGR 22 撤销被丢弃的强度码，而 SGR 22 会同时取消粗体和暗淡，
 * 且不会重新应用 `to` 保留的强度（粗体+暗淡 → 粗体丢失了粗体）。
 * 每个发射器都经过此包装器，使带阴影的粗体词在阴影解除时恢复为普通粗体。
 * @param from - 当前样式栈。
 * @param to - 目标样式栈。
 * @returns 要发出的码，撤销码在前。
 */
export function transitionAnsiCodes(from: AnsiCode[], to: AnsiCode[]): AnsiCode[] {
  const diff = diffAnsiCodes(from, to);
  if (!diff.some((code) => code.code === INTENSITY_END)) return diff;
  const emitted = new Set(diff.map((code) => code.code));
  for (const code of to) {
    if (code.endCode === INTENSITY_END && !emitted.has(code.code)) diff.push(code);
  }
  return diff;
}
// 下划线（SGR 4）。与黄色+粗体并存——下划线是
// 在任意主题下都可见的明确标记。通过反显的黄底可以
// 与现有 bg 颜色冲突（用户提示样式、工具 chrome、语法
// bg）。如果你看到下划线但没有黄色，说明黄色正在……中丢失
// 现有的单元格样式 — 覆盖层确实找到了匹配。
const UNDERLINE_CODE: AnsiCode = {
  type: 'ansi',
  code: '\x1b[4m',
  endCode: '\x1b[24m',
};
// fg→yellow（SGR 33）。当 inverse 已在栈中时，终端
// 在渲染时交换 fg↔bg——因此 yellow-fg 变成 yellow-BG。原始 bg
// 变成 fg（在大多数主题上可读：深色 bg → 黄底深色文字）。
// endCode 39 是 'default fg'——干净地取消之前的任何 fg 颜色。
const YELLOW_FG_CODE: AnsiCode = {
  type: 'ansi',
  code: '\x1b[33m',
  endCode: '\x1b[39m',
};

/**
 * 驻留 ANSI 样式栈池。每个样式映射到一个 ID，其第 0 位
 * 编码该样式在空格字符上是否可见；这些 ID 在共享此池的
 * 所有屏幕间均有效。
 */
export class StylePool {
  private ids = new Map<string, number>();
  private styles: AnsiCode[][] = [];
  private transitionCache = new Map<number, string>();
  /** 空样式栈的样式 ID，用作空单元格样式。 */
  readonly none: number;

  constructor() {
    this.none = this.intern([]);
  }

  /**
   * 驻留一个样式并返回其 ID。ID 的第 0 位编码该样式
   * 是否对空格字符有可见效果（背景、反显、
   * 下划线等）。仅前景样式获得偶数 ID；
   * 在空格上可见的样式获得奇数 ID。这让渲染器只需一次
   * 位掩码检查打包字，就能跳过不可见空格。
   * @param styles - 要驻留的 ANSI 代码栈。
   * @returns 驻留后的样式 ID。
   */
  intern(styles: AnsiCode[]): number {
    const key = styles.length === 0 ? '' : styles.map((s) => s.code).join('\0');
    return this.internWithKey(styles, key);
  }

  private internWithKey(styles: AnsiCode[], key: string): number {
    let id = this.ids.get(key);
    if (id === undefined) {
      const rawId = this.styles.length;
      this.styles.push(styles.length === 0 ? [] : styles);
      id = (rawId << 1) | (styles.length > 0 && hasVisibleSpaceEffect(styles) ? 1 : 0);
      this.ids.set(key, id);
    }
    return id;
  }

  /**
   * 从编码 ID 恢复样式栈。通过 `>>> 1`
   * 剥离第 0 位标志。
   * @param id - 编码后的样式 ID。
   * @returns 驻留的 ANSI 代码栈；未知 ID 返回空数组。
   */
  get(id: number): AnsiCode[] {
    return this.styles[id >>> 1] ?? [];
  }

  /**
   * 返回从一种样式转换到另一种样式的预序列化 ANSI 字符串。
   * 按 (fromId, toId) 缓存——对于给定组合，首次调用之后
   * 零分配。
   * @param fromId - 转换前的样式 ID。
   * @param toId - 转换后的样式 ID。
   * @returns 应用差异的 ANSI 转义序列；两种样式相同时
   *   返回空字符串。
   */
  transition(fromId: number, toId: number): string {
    if (fromId === toId) return '';
    const key = fromId * 0x100000 + toId;
    let str = this.transitionCache.get(key);
    if (str === undefined) {
      str = ansiCodesToString(transitionAnsiCodes(this.get(fromId), this.get(toId)));
      this.transitionCache.set(key, str);
    }
    return str;
  }

  /**
   * 驻留一个 `base + inverse` 的样式。按 base ID 缓存，使
   * 对同一底层样式的重复调用无需重新扫描
   * AnsiCode[] 数组。供选择叠加层使用。
   */
  private inverseCache = new Map<number, number>();
  /**
   * 驻留一个 `base + inverse` 的样式；当基础样式已反显时复用它，
   * 以避免叠加 SGR 7。
   * @param baseId - 要叠加反显的样式 ID。
   * @returns 反显后样式的 ID。
   */
  withInverse(baseId: number): number {
    let id = this.inverseCache.get(baseId);
    if (id === undefined) {
      const baseCodes = this.get(baseId);
      // 若已反色，则按原样使用（避免 SGR 7 叠加）
      const hasInverse = baseCodes.some((c) => c.endCode === '\x1b[27m');
      id = hasInverse ? baseId : this.intern([...baseCodes, INVERSE_CODE]);
      this.inverseCache.set(baseId, id);
    }
    return id;
  }

  /** 当前搜索匹配的反色 + 粗体 + 通过前景交换实现的黄色背景。
   *  其他匹配是普通反色——背景继承自主题。当前匹配获得独特的黄色背景
   *  （先设前景再反色交换）加粗体，使其在一堆反色中脱颖而出。
   *  下划线太不明显。零重排风险：全部是纯 SGR 叠加，逐单元，布局后应用。
   *  黄色覆盖这些单元上任何现有前景（语法高亮）——没关系，
   *  “你在这里”信号才是重点，语法颜色可以让步。 */
  private currentMatchCache = new Map<number, number>();
  /**
   * 驻留一个标记当前搜索匹配的样式：反色加粗以及
   * 黄色背景（通过先设前景再反色交换），区别于其他匹配所用的
   * 普通反色。
   * @param baseId - 要叠加匹配标记的样式 ID。
   * @returns 匹配样式的 ID。
   */
  withCurrentMatch(baseId: number): number {
    let id = this.currentMatchCache.get(baseId);
    if (id === undefined) {
      const baseCodes = this.get(baseId);
      // 同时过滤 fg + bg，使反色黄色无歧义。
      // 用户提示单元格有显式背景（灰色框）；在该背景
      // 仍然设置时，inverse 会交换 yellow-fg↔grey-bg → 在……上变成灰底黄字
      // 某些终端，其他终端上是灰底黄字（反显语义各不相同
      // 当两种颜色都显式时）。同时过滤两者可得到干净的
      // 到处都是 yellow-bg + terminal-default-fg。粗体/暗淡/斜体
      // 共存 —— 保留它们。
      const codes = baseCodes.filter((c) => c.endCode !== '\x1b[39m' && c.endCode !== '\x1b[49m');
      // 先设置 fg-yellow，以便反显将其交换为 bg。反显后加粗是
      // 没问题 — SGR 1 仅前景属性，与 7 顺序无关。
      codes.push(YELLOW_FG_CODE);
      if (!baseCodes.some((c) => c.endCode === '\x1b[27m')) codes.push(INVERSE_CODE);
      if (!baseCodes.some((c) => c.endCode === '\x1b[22m')) codes.push(BOLD_CODE);
      // 用下划线作为明确的标记 — 黄色背景可能与
      // 现有背景样式（用户提示背景、语法背景）。如果你看到
      // 下划线但没有黄色，则覆盖层确实找到了匹配；
      // 黄色只是在样式竞争中落败。
      if (!baseCodes.some((c) => c.endCode === '\x1b[24m')) codes.push(UNDERLINE_CODE);
      id = this.intern(codes);
      this.currentMatchCache.set(baseId, id);
    }
    return id;
  }

  /**
   * 背景阴影将显式颜色淡化的目标颜色：终端背景色
   * （OSC 11），未知时则按当前主题的明暗取黑/白。
   * Null 保留所有颜色，仅以 faint 做阴影。
   * 更改它会丢弃阴影缓存。
   * @param rgb - 阴影目标颜色，或 null。
   */
  private shadeTarget: Rgb | null = null;
  setShadeTarget(rgb: Rgb | null): void {
    const current = this.shadeTarget;
    if (
      current === rgb ||
      (current !== null &&
        rgb !== null &&
        current.r === rgb.r &&
        current.g === rgb.g &&
        current.b === rgb.b)
    )
      return;
    this.shadeTarget = rgb;
    this.dimCache.clear();
  }

  /**
   * 背景遮罩。显式的 truecolor / 256 色前景和
   * 背景都向遮罩目标移动一半，因此半块
   * 像素（`▀`，上半像素在前景、下半在背景）
   * 作为一个像素对一起淡出，而不是只失去上半部分；没有此类
   * 前景的单元格会变暗（SGR 2），使终端将其
   * 默认文本颜色向自身背景混合。派生 ID 保留其
   * 源样式，因此从 prevScreen blit 的单元格只会被遮罩一次，
   * 即使目标改变之后也是如此。分别绘制的相同 ANSI 颜色
   * 不得共享该来源关系。
   * @param baseId - 单元格当前的样式 ID。
   * @returns 遮罩后的样式 ID，同一来源与遮罩会复用。
   */
  private dimCache = new Map<number, number>();
  private shadedBaseIds = new Map<number, number>();
  withDim(baseId: number): number {
    baseId = this.shadedBaseIds.get(baseId) ?? baseId;
    let id = this.dimCache.get(baseId);
    if (id === undefined) {
      const baseCodes = this.get(baseId);
      const target = this.shadeTarget;
      const codes: AnsiCode[] = [];
      let fgBlended = false;
      for (const code of baseCodes) {
        const parsed = target === null ? null : parseSgrColor(code.code);
        if (parsed === null || target === null) {
          codes.push(code);
          continue;
        }
        codes.push(sgrColor(parsed.plane, mixRgb(parsed.rgb, target, SHADE_BLEND)));
        if (parsed.plane === 'fg') fgBlended = true;
      }
      if (!fgBlended && !baseCodes.some((c) => c.code === DIM_CODE.code)) codes.push(DIM_CODE);
      // 将阴影色与普通 ANSI 驻留分开：例如带阴影的
      // rgb(200,200,200) 并单独绘制了 rgb(100,100,100)。
      // 包含源还会在两个阴影重合时保留它。
      id = this.internWithKey(codes, `shade:${baseId}:${codes.map((c) => c.code).join('\0')}`);
      this.shadedBaseIds.set(id, baseId);
      this.dimCache.set(baseId, id);
    }
    return id;
  }

  /**
   * 选区叠加层：用纯色替换单元格背景，同时保留其前景
   * （颜色、粗体、斜体、变暗、下划线）。
   * 与原生终端选区一致——使用专用的背景色，而非 SGR-7
   * 反显。反显会逐单元格交换 fg/bg，在语法高亮文本上
   * 视觉上会碎裂（每种前景色都变成不同的背景条纹）。
   *
   * 剥离已有的背景（endCode 49m——是替换，因此 diff 新增的绿色
   * 等不会透出来）以及已有的反显（endCode 27m——
   * 在纯色背景上叠加反显会再次交换并显得不对）。
   *
   * bg 通过 setSelectionBg() 设置；null → 回退到 withInverse()，
   * 使叠加层在主题接线设置颜色之前（测试、第一帧）仍可用。
   * 缓存仅以 baseId 为键——setSelectionBg() 在变更时清空它。
   */
  private selectionBgCode: AnsiCode | null = null;
  private selectionBgCache = new Map<number, number>();
  /**
   * 设置选区覆盖层使用的背景色，并清除覆盖层
   * 缓存以使新颜色生效。
   * @param bg - 背景 ANSI 代码，或 null 回退为反显。
   */
  setSelectionBg(bg: AnsiCode | null): void {
    if (this.selectionBgCode?.code === bg?.code) return;
    this.selectionBgCode = bg;
    this.selectionBgCache.clear();
  }
  /**
   * 驻留一个样式：用选区背景替换单元格自身的
   * 背景与反色，同时保留前景属性。未设置选区背景时
   * 回退到 withInverse()。
   * @param baseId - 要叠加选区背景的样式 ID。
   * @returns 选区样式的 ID。
   */
  withSelectionBg(baseId: number): number {
    const bg = this.selectionBgCode;
    if (bg === null) return this.withInverse(baseId);
    let id = this.selectionBgCache.get(baseId);
    if (id === undefined) {
      // 保留除 bg（49m）和 inverse（27m）之外的一切。Fg、粗体、dim、
      // 斜体、下划线、删除线均保留。
      const kept = this.get(baseId).filter(
        (c) => c.endCode !== '\x1b[49m' && c.endCode !== '\x1b[27m',
      );
      kept.push(bg);
      id = this.intern(kept);
      this.selectionBgCache.set(baseId, id);
    }
    return id;
  }
}

// 对空格字符产生可见效果的 endCodes
const VISIBLE_ON_SPACE = new Set([
  '\x1b[49m', // 背景色
  '\x1b[27m', // 反显
  '\x1b[24m', // 下划线
  '\x1b[29m', // 删除线
  '\x1b[55m', // overline
]);

function hasVisibleSpaceEffect(styles: AnsiCode[]): boolean {
  for (const style of styles) {
    if (VISIBLE_ON_SPACE.has(style.endCode)) return true;
  }
  return false;
}

/**
 * 用于处理双宽字符（CJK、emoji
 * 等）的单元格宽度分类
 *
 * 我们使用显式占位单元格，而不是在渲染时推断宽度。这
 * 使数据结构自描述，并简化光标定位
 * 逻辑。
 *
 * @see https://mitchellh.com/writing/grapheme-clusters-in-terminals
 */
// const enum 在编译期内联——无运行时对象，无属性访问
export const enum CellWidth {
  // 不是宽字符，单元格宽度为 1
  Narrow = 0,
  // 宽字符，单元格宽度 2。此单元格包含实际字符。
  Wide = 1,
  // 占据宽字符第二个可视列的占位单元。不要渲染。
  SpacerTail = 2,
  // 软换行行尾的占位器，表示一个宽字符
  // 在下一行继续。用于保留宽字符语义
  // 软换行期间跨换行符。
  SpacerHead = 3,
}

/**
 * 单元格携带的超链接 URI，单元格没有时为 undefined。
 */
export type Hyperlink = string | undefined;

/**
 * Cell 是 cellAt() 返回的视图类型。单元格在内部以打包的类型化
 * 数组存储，以避免为每个单元格分配对象带来的 GC 压力。
 */
export type Cell = {
  char: string;
  styleId: number;
  width: CellWidth;
  hyperlink: Hyperlink;
};

// 空/间隔单元格的常量，用于启用快速比较
// 这些是 charStrings 表中的索引，而不是码点
const EMPTY_CHAR_INDEX = 0; // ' '（空格）
const SPACER_CHAR_INDEX = 1; // ''（占位符单元格的空字符串）
// 未写入的单元格为 [EMPTY_CHAR_INDEX=0, packWord1(emptyStyleId=0,0,0)=0]。
// 由于 StylePool.none 始终为 0（首次驻留），未写入的单元格
// 在打包数组中与显式清除的单元格无法区分。
// 这是有意为之：diffEach 可零规范化地比较原始整数。
// isEmptyCellByIndex 检查两个 word 是否都为 0，以识别“从未视觉写入”的单元格。

function initCharAscii(): Int32Array {
  const table = new Int32Array(128);
  table.fill(-1);
  table[32] = EMPTY_CHAR_INDEX; // ' '（空格）
  return table;
}

// --- 打包单元格布局 ---
// 每个单元格是 cells 数组中 2 个连续的 Int32 元素：
//   word0 (cells[ci])：     charId（完整 32 位）
//   word1 (cells[ci + 1]): styleId[31:17] | hyperlinkId[16:2] | width[1:0]
const STYLE_SHIFT = 17;
const HYPERLINK_SHIFT = 2;
const HYPERLINK_MASK = 0x7fff; // 15 位
const WIDTH_MASK = 3; // 2 位

// 将 styleId、hyperlinkId 和 width 打包进单个 Int32
function packWord1(styleId: number, hyperlinkId: number, width: number): number {
  return (styleId << STYLE_SHIFT) | (hyperlinkId << HYPERLINK_SHIFT) | width;
}

// 未写入单元格的 BigInt64——两个 word 都是 0，因此 64 位值为 0n。
// 供 BigInt64Array.fill() 用于批量清除（resetScreen、clearRegion）。
// 不用于比较——读取 BigInt 元素会导致堆分配。
const EMPTY_CELL_VALUE = 0n;

/**
 * Screen 使用打包的 Int32Array 而非 Cell 对象以消除 GC 压力。
 * 对于 200x120 屏幕，这避免分配 24,000 个对象。
 *
 * 单元数据以每单元 2 个 Int32 存储在单个连续数组中：
 *   word0: charId（完整 32 位——CharPool 的索引）
 *   word1: styleId[31:17] | hyperlinkId[16:2] | width[1:0]
 *
 * 此布局将 diffEach 中的内存访问减半（2 次 int 加载 vs 4 次），
 * 并为将来通过向量化比较实现 SIMD 比较铺路。
 */
export type Screen = Size & {
  // 打包的单元格数据——每个单元格 2 个 Int32：[charId, packed(styleId|hyperlinkId|width)]
  // cells 和 cells64 是同一 ArrayBuffer 上的视图。
  cells: Int32Array;
  cells64: BigInt64Array; // 每个单元格 1 个 BigInt64——用于 resetScreen/clearRegion 中的批量填充

  // 共享池——ID 在所有使用相同池的屏幕间有效
  charPool: CharPool;
  hyperlinkPool: HyperlinkPool;

  // 用于比较的空样式 ID
  emptyStyleId: number;

  /**
   * 渲染期间被写入（而非 blit）的单元格的包围盒。
   * 供 diff() 将迭代限制在可能发生变化的区域。
   */
  damage: Rectangle | undefined;

  /**
   * 每单元格 noSelect 位图——每单元格 1 字节，1 = 从文本
   * 选择中排除（复制 + 高亮）。由 <NoSelect> 用于标记槽
   * （行号、差异符号），使在差异上点击拖拽得到干净的
   * 可复制代码。每帧在 resetScreen 中完全重置；blitRegion
   * 将其与单元格一起复制，因此位块传输优化保留标记。
   */
  noSelect: Uint8Array;

  /**
   * 每单元格复制区域 id（0 = 无）以及每个 id 复制成的文本。
   * 区域代表其单元格中不是文本的内容——例如绘制为
   * 终端图像的公式——因此触及它的选区会复制一次
   * 区域文本，而不是其（空白）单元格。重置、位块传输和
   * 平移方式与 noSelect 完全相同。可选：手工构建的测试屏幕
   * 会省略它。
   */
  copyRegion?: Int32Array;
  copyTexts?: Map<number, string>;

  /**
   * 按行（Per-ROW）的软换行续行标记。softWrap[r]=N>0 表示第 r 行
   * 是第 r-1 行的自动换行续行（其前的 `\n` 由 wrapAnsi 插入，并非源码中
   * 原有），并且第 r-1 行已写入内容结束于绝对列 N（不含——单元格
   * [0..N) 为片段，N 之后为未写入的填充）。0 表示第 r 行不是续行
   * （硬换行或首行）。N<0 含义相同，但内容结束于 -N，且换行点处省略了
   * 一个分隔空格（第 r-1 行恰好填满宽度）；复制时会重新插入它。选择复制
   * 会检查 softWrap[r]!==0，以将第 r 行无换行地拼接到第 r-1 行，并
   * 读取 softWrap[r+1] 以在第 r+1 行延续自第 r 行时获知第 r 行的内容结束
   * 位置。需要内容结束列，是因为未写入单元格和已写入但无样式的空格在
   * 打包类型数组中无法区分（均为全零）——没有它，我们要么会丢掉
   * 词分隔空格（裁剪），要么会包含尾部填充（不裁剪）。选择这种编码
   * （续行标记在自身、前一行的内容结束位置在此）是为了让 shiftRows
   * 保持“是否续行”语义：当第 r 行滚出顶部且第 r+1 行移到第 r 行时，
   * sw[r] 获得旧的 sw[r+1]——这正确表明新的第 r 行是当前位于
   * scrolledOffAbove 中内容的续行。每帧重置；由 blitRegion/shiftRows 复制。
   */
  softWrap: Int32Array;
  /** 有界的面板行跨度共享现有的单元格/复制区域平面。 */
  selectionPanes?: Map<
    string,
    Map<
      number,
      {
        start: number;
        end: number;
        wrap: number;
        viewport?: boolean;
        excluded?: readonly { start: number; end: number }[];
      }
    >
  >;
};

function isEmptyCellByIndex(screen: Screen, index: number): boolean {
  // 空/未写入单元格的两个 word 均 === 0：
  // word0 = EMPTY_CHAR_INDEX (0)，word1 = packWord1(emptyStyleId=0, 0, 0) = 0。
  const ci = index << 1;
  return screen.cells[ci] === 0 && screen.cells[ci | 1] === 0;
}

/**
 * 返回某个位置的单元格是否为空或未写入，越界位置视为空。
 * @param screen - 要读取的屏幕。
 * @param x - 单元格列。
 * @param y - 单元格行。
 * @returns 单元格为空或越界时返回 true。
 */
export function isEmptyCellAt(screen: Screen, x: number, y: number): boolean {
  if (x < 0 || y < 0 || x >= screen.width || y >= screen.height) return true;
  return isEmptyCellByIndex(screen, y * screen.width + x);
}

// 驻留超链接字符串并返回其 ID（0 = 无超链接）
function internHyperlink(screen: Screen, hyperlink: Hyperlink): number {
  return screen.hyperlinkPool.intern(hyperlink);
}

// ---

/**
 * 创建一个采用紧凑单元存储的新屏幕，由给定的共享池提供支持。
 * 非整数或负数的尺寸会被钳制为有效整数。
 * @param width - 屏幕宽度（以单元为单位）。
 * @param height - 屏幕高度（以行为单位）。
 * @param styles - 共享样式池；其 `none` ID 会成为空样式。
 * @param charPool - 共享字符池。
 * @param hyperlinkPool - 共享超链接池。
 * @returns 新的空屏幕。
 */
export function createScreen(
  width: number,
  height: number,
  styles: StylePool,
  charPool: CharPool,
  hyperlinkPool: HyperlinkPool,
): Screen {
  // 若尺寸不是有效整数则发出警告（可能是错误的 yoga 布局输出）
  warn.ifNotInteger(width, 'createScreen width');
  warn.ifNotInteger(height, 'createScreen height');

  // 确保宽度和高度是有效整数，以防止崩溃
  if (!Number.isInteger(width) || width < 0) {
    width = Math.max(0, Math.floor(width) || 0);
  }
  if (!Number.isInteger(height) || height < 0) {
    height = Math.max(0, Math.floor(height) || 0);
  }

  const size = width * height;

  // 分配一个缓冲区、两个视图：Int32Array 用于逐字访问，
  // 用于 resetScreen/clearRegion 批量填充的 BigInt64Array。
  // ArrayBuffer 是零填充的，这正是空单元格的值：
  // [EMPTY_CHAR_INDEX=0, packWord1(emptyStyleId=0,0,0)=0].
  const buf = new ArrayBuffer(size << 3); // 每个单元格 8 字节
  const cells = new Int32Array(buf);
  const cells64 = new BigInt64Array(buf);

  return {
    width,
    height,
    cells,
    cells64,
    charPool,
    hyperlinkPool,
    emptyStyleId: styles.none,
    damage: undefined,
    noSelect: new Uint8Array(size),
    copyRegion: new Int32Array(size),
    copyTexts: new Map(),
    softWrap: new Int32Array(height),
  };
}

/**
 * 重置现有屏幕以便复用，避免分配新的类型化数组。
 * 如有需要会调整大小，并将所有单元清空为未写入状态。
 *
 * 对于双缓冲，这允许在前缓冲区和后缓冲区之间交换，
 * 而无需每帧分配新的 Screen 对象。
 * @param screen - 要重置并调整大小的屏幕。
 * @param width - 新宽度（以单元为单位）。
 * @param height - 新高度（以行为单位）。
 */
export function resetScreen(screen: Screen, width: number, height: number): void {
  // 若尺寸不是有效整数则发出警告
  warn.ifNotInteger(width, 'resetScreen width');
  warn.ifNotInteger(height, 'resetScreen height');

  // 确保宽度和高度是有效整数，以防止崩溃
  if (!Number.isInteger(width) || width < 0) {
    width = Math.max(0, Math.floor(width) || 0);
  }
  if (!Number.isInteger(height) || height < 0) {
    height = Math.max(0, Math.floor(height) || 0);
  }

  const size = width * height;

  // 如有需要则调整大小（仅增长，以避免重新分配）
  if (screen.cells64.length < size) {
    const buf = new ArrayBuffer(size << 3);
    screen.cells = new Int32Array(buf);
    screen.cells64 = new BigInt64Array(buf);
    screen.noSelect = new Uint8Array(size);
    screen.copyRegion = new Int32Array(size);
  }
  if (screen.softWrap.length < height) {
    screen.softWrap = new Int32Array(height);
  }

  // 重置所有单元格 —— 单次 fill 调用，无循环
  screen.cells64.fill(EMPTY_CELL_VALUE, 0, size);
  screen.noSelect.fill(0, 0, size);
  if (screen.copyRegion === undefined || screen.copyRegion.length < size)
    screen.copyRegion = new Int32Array(size);
  else screen.copyRegion.fill(0, 0, size);
  screen.copyTexts ??= new Map();
  screen.copyTexts.clear();
  screen.softWrap.fill(0, 0, height);
  screen.selectionPanes?.clear();

  // 更新尺寸
  screen.width = width;
  screen.height = height;

  // 共享池只累积——无需清理。唯一的字符/超链接集合是有界的。

  // 清除损坏跟踪
  screen.damage = undefined;
}

/**
 * 将屏幕的字符和超链接 ID 重新驻留到新池中。
 * 用于分代池重置——迁移后，屏幕的类型化数组包含新池的有效 ID，旧池可被 GC。
 *
 * O(width * height)，但只偶尔调用（例如对话轮次之间）。
 * @param screen - 要迁移其字符和超链接 ID 的屏幕。
 * @param charPool - 新的字符池。
 * @param hyperlinkPool - 新的超链接池。
 */
export function migrateScreenPools(
  screen: Screen,
  charPool: CharPool,
  hyperlinkPool: HyperlinkPool,
): void {
  const oldCharPool = screen.charPool;
  const oldHyperlinkPool = screen.hyperlinkPool;
  if (oldCharPool === charPool && oldHyperlinkPool === hyperlinkPool) return;

  const size = screen.width * screen.height;
  const cells = screen.cells;

  // 在一次遍历中重新驻留字符和超链接，步长为 2
  for (let ci = 0; ci < size << 1; ci += 2) {
    // 重新驻留 charId（word0）
    const oldCharId = cells[ci]!;
    cells[ci] = charPool.intern(oldCharPool.get(oldCharId));

    // 重新驻留 hyperlinkId（打包在 word1 中）
    const word1 = cells[ci + 1]!;
    const oldHyperlinkId = (word1 >>> HYPERLINK_SHIFT) & HYPERLINK_MASK;
    if (oldHyperlinkId !== 0) {
      const oldStr = oldHyperlinkPool.get(oldHyperlinkId);
      const newHyperlinkId = hyperlinkPool.intern(oldStr);
      // 用新的 hyperlinkId 重新打包 word1，保留 styleId 和 width
      const styleId = word1 >>> STYLE_SHIFT;
      const width = word1 & WIDTH_MASK;
      cells[ci + 1] = packWord1(styleId, newHyperlinkId, width);
    }
  }

  screen.charPool = charPool;
  screen.hyperlinkPool = hyperlinkPool;
}

/**
 * 获取给定位置的 Cell 视图。每次调用返回一个新对象 ——
 * 这是有意为之，因为单元格以紧凑形式存储，而非对象。
 * @param screen - 要读取的屏幕。
 * @param x - 单元格列。
 * @param y - 单元格行。
 * @returns 单元格视图；位置越界时为 undefined。
 */
export function cellAt(screen: Screen, x: number, y: number): Cell | undefined {
  if (x < 0 || y < 0 || x >= screen.width || y >= screen.height) return undefined;
  return cellAtIndex(screen, y * screen.width + x);
}
/**
 * 通过预先计算的数组索引获取 Cell 视图。跳过边界检查与索引计算——
 * 调用方必须确保索引有效。
 * @param screen - 要读取的屏幕。
 * @param index - 线性单元格索引（row * width + column）。
 * @returns 单元格视图。
 */
export function cellAtIndex(screen: Screen, index: number): Cell {
  const ci = index << 1;
  const word1 = screen.cells[ci + 1]!;
  const hid = (word1 >>> HYPERLINK_SHIFT) & HYPERLINK_MASK;
  return {
    // 未写入的单元格 charIndex=0（EMPTY_CHAR_INDEX）；charPool.get(0) 返回 ' '
    char: screen.charPool.get(screen.cells[ci]!),
    styleId: word1 >>> STYLE_SHIFT,
    width: word1 & WIDTH_MASK,
    hyperlink: hid === 0 ? undefined : screen.hyperlinkPool.get(hid),
  };
}

/**
 * 获取给定索引处的 Cell，若其没有可见内容则返回 undefined。
 * 占位格（charId 1）、空的未设样式空格，以及与
 * lastRenderedStyleId 匹配的仅 fg 样式空格会返回 undefined（cursor-forward
 * 产生完全相同的视觉结果，避免 Cell 分配）。
 *
 * @param cells - 要读取的打包单元格字（每个单元格 2 个 Int32）。
 * @param charPool - 用于解析字符 ID 的字符池。
 * @param hyperlinkPool - 用于解析超链接 ID 的超链接池。
 * @param index - 线性单元格索引（row * width + column）。
 * @param lastRenderedStyleId - 本行最后一个已渲染单元格的 styleId，
 *   若尚无则为 -1。
 * @returns 单元格视图，单元格无可见内容时为 undefined。
 */
export function visibleCellAtIndex(
  cells: Int32Array,
  charPool: CharPool,
  hyperlinkPool: HyperlinkPool,
  index: number,
  lastRenderedStyleId: number,
): Cell | undefined {
  const ci = index << 1;
  const charId = cells[ci]!;
  if (charId === 1) return undefined; // 占位符
  const word1 = cells[ci + 1]!;
  // 对于空格：0x3fffc 掩码第 2-17 位（hyperlinkId + styleId 可见性
  // 位）。若为零，该空格没有超链接，最多只有仅前景色样式。
  // 那么 word1 >>> STYLE_SHIFT 是前景样式——若为零则跳过
  // （真正不可见）或与此行上次渲染的样式匹配。
  if (charId === 0 && (word1 & 0x3fffc) === 0) {
    const fgStyle = word1 >>> STYLE_SHIFT;
    if (fgStyle === 0 || fgStyle === lastRenderedStyleId) return undefined;
  }
  const hid = (word1 >>> HYPERLINK_SHIFT) & HYPERLINK_MASK;
  return {
    char: charPool.get(charId),
    styleId: word1 >>> STYLE_SHIFT,
    width: word1 & WIDTH_MASK,
    hyperlink: hid === 0 ? undefined : hyperlinkPool.get(hid),
  };
}

/**
 * 将单元格数据写入现有 Cell 对象以避免分配。
 * 调用方必须确保索引有效。
 */
function cellAtCI(screen: Screen, ci: number, out: Cell): void {
  const w1 = ci | 1;
  const word1 = screen.cells[w1]!;
  out.char = screen.charPool.get(screen.cells[ci]!);
  out.styleId = word1 >>> STYLE_SHIFT;
  out.width = word1 & WIDTH_MASK;
  const hid = (word1 >>> HYPERLINK_SHIFT) & HYPERLINK_MASK;
  out.hyperlink = hid === 0 ? undefined : screen.hyperlinkPool.get(hid);
}

/**
 * 返回某位置的字符，而不构建 Cell 视图。
 * @param screen - 要读取的屏幕。
 * @param x - 单元格列。
 * @param y - 单元格行。
 * @returns 字符串字符；越界时返回 undefined。
 */
export function charInCellAt(screen: Screen, x: number, y: number): string | undefined {
  if (x < 0 || y < 0 || x >= screen.width || y >= screen.height) return undefined;
  const ci = (y * screen.width + x) << 1;
  return screen.charPool.get(screen.cells[ci]!);
}
/**
 * 将一个单元格清除回空编码（空格、无样式、窄）。
 * 用于零宽行裁剪，使行不可写入的右侧带与终端
 * 保持一致（见 stringWidth.ts 中的 zeroWidthSteps）。
 * @param screen - 要变更的屏幕。
 * @param x - 单元格列。
 * @param y - 单元格行。
 */
export function clearCellAt(screen: Screen, x: number, y: number): void {
  if (x < 0 || y < 0 || x >= screen.width || y >= screen.height) return;
  const ci = (y * screen.width + x) << 1;
  screen.cells[ci] = EMPTY_CHAR_INDEX;
  screen.cells[ci + 1] = packWord1(screen.emptyStyleId, 0, CellWidth.Narrow);
}

/**
 * 设置一个单元格，可选地为宽字符创建占位格。
 *
 * 宽字符（CJK、emoji）在缓冲区中占 2 个单元格：
 * 1. 第一个单元格：包含实际字符，width = Wide
 * 2. 第二个单元格：width = SpacerTail 的占位格（空，不渲染）
 *
 * 若单元格的 width = Wide，当下一列在边界内时，此函数会自动创建
 * 对应的 SpacerTail。这种双单元格
 * 模型让缓冲区按视觉列对齐，以便定位光标。
 *
 * 此函数不跨行折行。当宽字符在右边缘放不下时，
 * output.ts 会显式写入 SpacerHead。
 * @param screen - 要写入的屏幕。
 * @param x - 单元格列。
 * @param y - 单元格行。
 * @param cell - 要写入的单元格数据。
 */
export function setCellAt(screen: Screen, x: number, y: number, cell: Cell): void {
  if (x < 0 || y < 0 || x >= screen.width || y >= screen.height) return;
  const ci = (y * screen.width + x) << 1;
  const cells = screen.cells;

  // 当宽字符被窄字符覆盖时，其 SpacerTail 仍保留
  // 作为 diff/渲染管线跳过的幽灵单元格，导致旧内容
  // 从先前帧泄漏出来。
  const prevWidth = cells[ci + 1]! & WIDTH_MASK;
  if (prevWidth === CellWidth.Wide && cell.width !== CellWidth.Wide) {
    const spacerX = x + 1;
    if (spacerX < screen.width) {
      const spacerCI = ci + 2;
      if ((cells[spacerCI + 1]! & WIDTH_MASK) === CellWidth.SpacerTail) {
        cells[spacerCI] = EMPTY_CHAR_INDEX;
        cells[spacerCI + 1] = packWord1(screen.emptyStyleId, 0, CellWidth.Narrow);
      }
    }
  }
  // 跟踪已清除的 Wide 位置，用于下方的损坏扩展
  let clearedWideX = -1;
  if (prevWidth === CellWidth.SpacerTail && cell.width !== CellWidth.SpacerTail) {
    // 覆盖 SpacerTail：清除 (x-1) 处孤立的 Wide 字符。
    // 保留宽字符却使用 Narrow 宽度会导致终端
    // 仍将其按宽度 2 渲染，导致光标模型失同步。
    if (x > 0) {
      const wideCI = ci - 2;
      if ((cells[wideCI + 1]! & WIDTH_MASK) === CellWidth.Wide) {
        cells[wideCI] = EMPTY_CHAR_INDEX;
        cells[wideCI + 1] = packWord1(screen.emptyStyleId, 0, CellWidth.Narrow);
        clearedWideX = x - 1;
      }
    }
  }

  // 将单元格数据打包进 cells 数组
  cells[ci] = internCharString(screen, cell.char);
  cells[ci + 1] = packWord1(cell.styleId, internHyperlink(screen, cell.hyperlink), cell.width);

  // 跟踪损坏区域——就地扩展边界，而不是分配新对象
  // 包含主单元格位置和任何被清除的孤儿单元格
  const minX = clearedWideX >= 0 ? Math.min(x, clearedWideX) : x;
  const damage = screen.damage;
  if (damage) {
    const right = damage.x + damage.width;
    const bottom = damage.y + damage.height;
    if (minX < damage.x) {
      damage.width += damage.x - minX;
      damage.x = minX;
    } else if (x >= right) {
      damage.width = x - damage.x + 1;
    }
    if (y < damage.y) {
      damage.height += damage.y - y;
      damage.y = y;
    } else if (y >= bottom) {
      damage.height = y - damage.y + 1;
    }
  } else {
    screen.damage = { x: minX, y, width: x - minX + 1, height: 1 };
  }

  // 如果这是宽字符，在下一列创建 spacer
  if (cell.width === CellWidth.Wide) {
    const spacerX = x + 1;
    if (spacerX < screen.width) {
      const spacerCI = ci + 2;
      // 如果我们用 SpacerTail 覆盖的单元格本身是 Wide，
      // 还要清除它在 x+2 处的 SpacerTail。否则孤立的 SpacerTail
      // 会让 diffEach 将其报告为 `added`，而 log-update 的 skip-spacer
      // 规则会阻止清除该列上原来的内容。
      // Scenario: [a, 💻, spacer] → [本, spacer, ORPHAN spacer] when
      // yoga squishes a💻 to height 0 and 本 renders at the same y.
      if ((cells[spacerCI + 1]! & WIDTH_MASK) === CellWidth.Wide) {
        const orphanCI = spacerCI + 2;
        if (
          spacerX + 1 < screen.width &&
          (cells[orphanCI + 1]! & WIDTH_MASK) === CellWidth.SpacerTail
        ) {
          cells[orphanCI] = EMPTY_CHAR_INDEX;
          cells[orphanCI + 1] = packWord1(screen.emptyStyleId, 0, CellWidth.Narrow);
        }
      }
      cells[spacerCI] = SPACER_CHAR_INDEX;
      cells[spacerCI + 1] = packWord1(screen.emptyStyleId, 0, CellWidth.SpacerTail);

      // 扩展损坏范围以包含 SpacerTail，使 diff() 扫描它
      const d = screen.damage;
      if (d && spacerX >= d.x + d.width) {
        d.width = spacerX - d.x + 1;
      }
    }
  }
}

// --- 打包单元格段（快速行重绘） ---------------------------------
//
// 已定型的 transcript 行每帧都写入屏幕缓冲区
// 未变化（主屏架构每次都会重绘全部内容
// 帧）。重跑逐单元格管线——intern 字符、intern 超链接、
// 打包字、宽字符防护检查、损伤更新——对每个……的每个单元格
// 稳定行在长会话中每帧耗时约 100ms（实测；该
// “长对话变卡”报告）。CellRun 记录该行打包后的单元格
// 单词一次（针对一个屏幕的池），并将其作为原始……重放
// 类型化数组写入。每当有……，重放就退回调用方的慢路径
// 宽度转换需要 setCellAt 依赖状态的防护修正——
// 等宽覆盖始终是简单的双字存储。

/** 为一行屏幕记录的打包单元格写入序列。 */
export interface CellRun {
  /** 这些词所驻留的字符池。屏幕会来回切换
   *  （前/后双缓冲），但在整个会话期间共享其池，
   *  因此校验令牌是池身份 —— 而不是屏幕身份；
   *  run 在屏幕交换后仍存活，只随池一同消亡
   *  （渲染器重建/调整尺寸）。 */
  charPool: CharPool;
  /** 共享的 stylePool.none — 间隔单元格的样式字。 */
  emptyStyleId: number;
  /** 与上一个已写入单元格的列间距；第一项的间距为
   *  0（其绝对列即该 run 的基准）。 */
  gaps: number[];
  charIdxs: number[];
  word1s: number[];
  /** 第一个写入单元格的绝对列（记录时）。 */
  baseX: number;
  /** 最后一个写入单元格的绝对列（记录时）。 */
  lastX: number;
}

/** 开始为给定屏幕记录一次运行。 */
export function createCellRun(screen: Screen): CellRun {
  return {
    charPool: screen.charPool,
    emptyStyleId: screen.emptyStyleId,
    gaps: [],
    charIdxs: [],
    word1s: [],
    baseX: -1,
    lastX: -1,
  };
}

/** 记录慢路径即将写入列 x 的单元格。 */
export function recordCellRunEntry(run: CellRun, screen: Screen, x: number, cell: Cell): void {
  if (run.baseX < 0) run.baseX = x;
  run.gaps.push(run.lastX < 0 ? 0 : x - run.lastX);
  run.charIdxs.push(internCharString(screen, cell.char));
  run.word1s.push(packWord1(cell.styleId, internHyperlink(screen, cell.hyperlink), cell.width));
  run.lastX = x;
}

/** 记录 setCellAt 在列 x 的宽字符之后写入的确定性
 *  SpacerTail（仅当 x < screen.width - 1）。 */
export function recordSpacerRunEntry(run: CellRun, x: number): void {
  run.gaps.push(x - run.lastX);
  run.charIdxs.push(SPACER_CHAR_INDEX);
  run.word1s.push(packWord1(run.emptyStyleId, 0, CellWidth.SpacerTail));
  run.lastX = x;
}

/**
 * 在 (x, y) 重放一个已记录的运行：普通的两字存储，并将损坏矩形扩展到写入范围。
 * 精确镜像 setCellAt 的守卫触发条件——仅当三个状态相关修正
 * （宽字符覆盖的间隔清理、间隔尾部的孤立清理、宽字符下一单元的孤立清理）
 * 都不会触发时重放才有效；其他任何宽度转换都是普通覆盖。
 * 返回 false，以便在守卫会触发时调用方回退到慢路径。
 */
export function replayCellRun(screen: Screen, x: number, y: number, run: CellRun): boolean {
  if (x < 0 || y < 0 || y >= screen.height || x >= screen.width) return false;
  // 防御性：空运行没有单元格也没有跨度——其 damage 计算
  // 会是 NaN。调用方从不缓存空连续段，但未来的调用方可能会。
  if (run.gaps.length === 0) return false;
  const cells = screen.cells;
  const width = screen.width;
  let ox = x;
  const gaps = run.gaps;
  for (let i = 0; i < gaps.length; i++) {
    ox += gaps[i]!;
    if (ox >= width) return false;
    const ci = (y * width + ox) << 1;
    const w1 = run.word1s[i]!;
    const newW = w1 & WIDTH_MASK;
    const prevW = cells[ci + 1]! & WIDTH_MASK;
    if (newW === CellWidth.Narrow) {
      // G1（先前为宽字符 → 窄字符覆盖会清理 x+1 处的间隔符）以及
      // G2（prev SpacerTail → 清除 x-1 处孤立宽字符）会触发。
      if (prevW !== CellWidth.Narrow) return false;
    } else if (newW === CellWidth.Wide) {
      // G2：在 Wide 写入下的 SpacerTail 会清除 x-1 处的孤儿。
      if (prevW === CellWidth.SpacerTail) return false;
      // G3：此写入放在 x+1 的间隔符会踩踏 Wide 单元格
      // 且需要其孤立项清理。
      if (ox + 1 < width && (cells[ci + 3]! & WIDTH_MASK) === CellWidth.Wide) {
        return false;
      }
    } else {
      // SpacerTail：G1 在覆盖 Wide 单元格时触发；G2 的
      // SpacerHead 变体（非 SpacerTail 写入下的 prev SpacerTail）
      // 不会出现在已记录的运行中——SpacerHead 从不被记录——但
      // 让该保护在软换行开始记录它的那天保持诚实。
      if (
        prevW === CellWidth.Wide ||
        (newW !== CellWidth.SpacerTail && prevW === CellWidth.SpacerTail)
      ) {
        return false;
      }
    }
    cells[ci] = run.charIdxs[i]!;
    cells[ci + 1] = w1;
  }
  // 损坏：完整写入范围，与 G2 中逐单元格更新将触发的范围一致
  // setCellAt 本会累积的。
  const firstX = x + gaps[0]!;
  const endX = ox + 1;
  const damage = screen.damage;
  if (damage !== undefined) {
    const right = damage.x + damage.width;
    if (firstX < damage.x) {
      damage.width += damage.x - firstX;
      damage.x = firstX;
    } else if (endX > right) {
      damage.width += endX - right;
    }
    if (y < damage.y) {
      damage.height += damage.y - y;
      damage.y = y;
    } else if (y >= damage.y + damage.height) {
      damage.height = y - damage.y + 1;
    }
  } else {
    screen.damage = { x: firstX, y, width: endX - firstX, height: 1 };
  }
  return true;
}

/** 刚好越过最后一个已写入单元格的列——该运行的内容末尾。 */
export function cellRunSpan(run: CellRun): number {
  return run.lastX - run.baseX + 1;
}

/**
 * 原地替换单元格的 styleId，不干扰 char、width
 * 或超链接。空单元格保持原样（char 保持 ' '）。跟踪该单元格的
 * 损伤，使 diffEach 拾取变化。
 * @param screen - 要更新的屏幕。
 * @param x - 单元格列。
 * @param y - 单元格行。
 * @param styleId - 新的样式 ID。
 */
export function setCellStyleId(screen: Screen, x: number, y: number, styleId: number): void {
  if (x < 0 || y < 0 || x >= screen.width || y >= screen.height) return;
  const ci = (y * screen.width + x) << 1;
  const cells = screen.cells;
  const word1 = cells[ci + 1]!;
  const width = word1 & WIDTH_MASK;
  // 跳过占位单元格——头单元格上的反显在视觉上覆盖两列
  if (width === CellWidth.SpacerTail || width === CellWidth.SpacerHead) return;
  const hid = (word1 >>> HYPERLINK_SHIFT) & HYPERLINK_MASK;
  cells[ci + 1] = packWord1(styleId, hid, width);
  // 扩大损坏区域，使 diffEach 扫描此单元格
  const d = screen.damage;
  if (d) {
    screen.damage = unionRect(d, { x, y, width: 1, height: 1 });
  } else {
    screen.damage = { x, y, width: 1, height: 1 };
  }
}

/**
 * 通过屏幕共享的 CharPool 驻留字符串。
 * 支持家庭 emoji 之类的字素簇。
 */
function internCharString(screen: Screen, char: string): number {
  return screen.charPool.intern(char);
}

/**
 * 使用 TypedArray.set() 将矩形区域从 src 批量复制到 dst。
 * 每行一次 cells.set() 调用（连续块则为一次调用）。
 * 整个区域的 damage 只计算一次。
 *
 * 将负的 regionX/regionY 钳制为 0（与 clearRegion 一致）——在极小终端中
 * 绝对定位的浮层可能算出负的屏幕坐标。
 * maxX/maxY 应已由调用方钳制到屏幕边界之内。
 * @param dst - 目标屏幕。
 * @param src - 源屏幕。
 * @param regionX - 源区域的左列。
 * @param regionY - 源区域的顶行。
 * @param maxX - 区域右边缘（不含）。
 * @param maxY - 区域下边缘（不含）。
 */
export function blitRegion(
  dst: Screen,
  src: Screen,
  regionX: number,
  regionY: number,
  maxX: number,
  maxY: number,
): void {
  regionX = Math.max(0, regionX);
  regionY = Math.max(0, regionY);
  if (regionX >= maxX || regionY >= maxY) return;

  const rowLen = maxX - regionX;
  const srcStride = src.width << 1;
  const dstStride = dst.width << 1;
  const rowBytes = rowLen << 1; // 每个单元格 2 个 Int32
  const srcCells = src.cells;
  const dstCells = dst.cells;
  const srcNoSel = src.noSelect;
  const dstNoSel = dst.noSelect;
  // 复制区域随其单元格一起移动——包含零，因此被 blit 的
  // 覆盖层会清除早先在其下方绘制的公式区域，在
  // 此帧 —— 其文本也随之而来。
  const copyRegions =
    dst.copyRegion === undefined ? undefined : { src: src.copyRegion, dst: dst.copyRegion };
  if (src.copyTexts !== undefined && src.copyTexts.size > 0) {
    dst.copyTexts ??= new Map();
    for (const [id, text] of src.copyTexts) dst.copyTexts.set(id, text);
  }

  if (src.selectionPanes) {
    dst.selectionPanes ??= new Map();
    for (const [id, rows] of src.selectionPanes) {
      for (const [row, span] of rows) {
        if (row < regionY || row >= maxY || span.end <= regionX || span.start >= maxX) continue;
        let target = dst.selectionPanes.get(id);
        if (!target) dst.selectionPanes.set(id, (target = new Map()));
        const existing = target.get(row);
        target.set(row, {
          start: Math.min(existing?.start ?? Infinity, Math.max(regionX, span.start)),
          end: Math.max(existing?.end ?? 0, Math.min(maxX, span.end)),
          wrap: span.wrap,
          viewport: span.viewport,
          excluded: [
            ...(existing?.excluded ?? []).flatMap((range) => [
              { start: range.start, end: Math.min(range.end, regionX) },
              { start: Math.max(range.start, maxX), end: range.end },
            ]),
            ...(span.excluded ?? []).map((range) => ({
              start: Math.max(regionX, range.start),
              end: Math.min(maxX, range.end),
            })),
          ].filter((range) => range.end > range.start),
        });
      }
    }
  }

  // softWrap 按行——复制行范围，无论 stride/宽度如何。
  // 部分宽度的 blit 仍携带该行的换行来源，因为
  // blit 的内容（缓存的 ink-text 节点）才是设置该位的东西。
  dst.softWrap.set(src.softWrap.subarray(regionY, maxY), regionY);

  // 快速路径：以相同步长复制整宽行时的连续内存
  if (regionX === 0 && maxX === src.width && src.width === dst.width) {
    const srcStart = regionY * srcStride;
    const totalBytes = (maxY - regionY) * srcStride;
    dstCells.set(
      srcCells.subarray(srcStart, srcStart + totalBytes),
      srcStart, // srcStart === dstStart when strides match and regionX === 0
    );
    // noSelect 是每单元格 1 字节，而 cells 是 8——同一区域，不同尺度
    const nsStart = regionY * src.width;
    const nsLen = (maxY - regionY) * src.width;
    dstNoSel.set(srcNoSel.subarray(nsStart, nsStart + nsLen), nsStart);
    if (copyRegions) {
      if (copyRegions.src)
        copyRegions.dst.set(copyRegions.src.subarray(nsStart, nsStart + nsLen), nsStart);
      else copyRegions.dst.fill(0, nsStart, nsStart + nsLen);
    }
  } else {
    // 用于部分宽度或步长不匹配区域的逐行复制
    let srcRowCI = regionY * srcStride + (regionX << 1);
    let dstRowCI = regionY * dstStride + (regionX << 1);
    let srcRowNS = regionY * src.width + regionX;
    let dstRowNS = regionY * dst.width + regionX;
    for (let y = regionY; y < maxY; y++) {
      dstCells.set(srcCells.subarray(srcRowCI, srcRowCI + rowBytes), dstRowCI);
      dstNoSel.set(srcNoSel.subarray(srcRowNS, srcRowNS + rowLen), dstRowNS);
      if (copyRegions) {
        if (copyRegions.src)
          copyRegions.dst.set(copyRegions.src.subarray(srcRowNS, srcRowNS + rowLen), dstRowNS);
        else copyRegions.dst.fill(0, dstRowNS, dstRowNS + rowLen);
      }
      srcRowCI += srcStride;
      dstRowCI += dstStride;
      srcRowNS += src.width;
      dstRowNS += dst.width;
    }
  }

  // 处理左边缘的宽字符：将 SpacerTail/SpacerHead 作为
  // 区域的首个单元格在 blit 内没有可见头部，且 diff 跳过
  // 占位器——把 dst 之前的内容留在屏幕上。将其规范化为空白。
  if (regionX > 0) {
    let srcFirstCI = (regionY * src.width + regionX) << 1;
    let dstFirstCI = (regionY * dst.width + regionX) << 1;
    for (let y = regionY; y < maxY; y++) {
      const srcWidth = srcCells[srcFirstCI + 1]! & WIDTH_MASK;
      if (srcWidth === CellWidth.SpacerTail || srcWidth === CellWidth.SpacerHead) {
        dstCells[dstFirstCI] = 0;
        dstCells[dstFirstCI + 1] = packWord1(dst.emptyStyleId, 0, CellWidth.Narrow);
      }
      srcFirstCI += srcStride;
      dstFirstCI += dstStride;
    }
  }

  // 为整个区域一次性计算损坏
  const regionRect = {
    x: regionX,
    y: regionY,
    width: rowLen,
    height: maxY - regionY,
  };
  if (dst.damage) {
    dst.damage = unionRect(dst.damage, regionRect);
  } else {
    dst.damage = regionRect;
  }

  // 处理右边缘的宽字符：间隔符可能位于 blit 区域之外
  // 但仍在 dst 边界内。仅在边界列做逐行检查。
  if (maxX < dst.width) {
    let srcLastCI = (regionY * src.width + (maxX - 1)) << 1;
    let dstSpacerCI = (regionY * dst.width + maxX) << 1;
    let wroteSpacerOutsideRegion = false;
    for (let y = regionY; y < maxY; y++) {
      if ((srcCells[srcLastCI + 1]! & WIDTH_MASK) === CellWidth.Wide) {
        dstCells[dstSpacerCI] = SPACER_CHAR_INDEX;
        dstCells[dstSpacerCI + 1] = packWord1(dst.emptyStyleId, 0, CellWidth.SpacerTail);
        wroteSpacerOutsideRegion = true;
      }
      srcLastCI += srcStride;
      dstSpacerCI += dstStride;
    }
    // 扩展损坏范围以包含 SpacerTail 列（如果我们写了任何
    if (wroteSpacerOutsideRegion && dst.damage) {
      const rightEdge = dst.damage.x + dst.damage.width;
      if (rightEdge === maxX) {
        dst.damage = { ...dst.damage, width: dst.damage.width + 1 };
      }
    }
  }
}

/**
 * 批量清除屏幕上的一个矩形区域。
 * 使用 BigInt64Array.fill() 进行快速行清除。
 * 处理区域边缘的宽字符边界清理。
 * @param screen - 要清除的屏幕。
 * @param regionX - 区域的最左列。
 * @param regionY - 区域的最顶行。
 * @param regionWidth - 区域宽度（以单元为单位）。
 * @param regionHeight - 区域高度（以行为单位）。
 */
export function clearRegion(
  screen: Screen,
  regionX: number,
  regionY: number,
  regionWidth: number,
  regionHeight: number,
): void {
  const startX = Math.max(0, regionX);
  const startY = Math.max(0, regionY);
  const maxX = Math.min(regionX + regionWidth, screen.width);
  const maxY = Math.min(regionY + regionHeight, screen.height);
  if (startX >= maxX || startY >= maxY) return;

  const cells = screen.cells;
  const cells64 = screen.cells64;
  const screenWidth = screen.width;
  const rowBase = startY * screenWidth;
  let damageMinX = startX;
  let damageMaxX = maxX;

  // EMPTY_CELL_VALUE (0n) 与零初始化状态匹配：
  // word0=EMPTY_CHAR_INDEX(0), word1=packWord1(0,0,0)=0
  if (startX === 0 && maxX === screenWidth) {
    // 全宽：单次填充，无需边界检查
    cells64.fill(EMPTY_CELL_VALUE, rowBase, rowBase + (maxY - startY) * screenWidth);
  } else {
    // 部分宽度：单个循环按行处理边界清理和填充。
    const stride = screenWidth << 1; // 每个单元格 2 个 Int32
    const rowLen = maxX - startX;
    const checkLeft = startX > 0;
    const checkRight = maxX < screenWidth;
    let leftEdge = (rowBase + startX) << 1;
    let rightEdge = (rowBase + maxX - 1) << 1;
    let fillStart = rowBase + startX;

    for (let y = startY; y < maxY; y++) {
      // 左边界：如果 startX 处的单元格是 SpacerTail，则该 Wide 字符
      // 位于 startX-1（区域外）的会成为孤儿。清除它。
      if (checkLeft) {
        // leftEdge 指向 startX 处单元格的 word0；+1 是其 word1
        if ((cells[leftEdge + 1]! & WIDTH_MASK) === CellWidth.SpacerTail) {
          // startX-1 处单元格的 word1 是 leftEdge-1；word0 是 leftEdge-2
          const prevW1 = leftEdge - 1;
          if ((cells[prevW1]! & WIDTH_MASK) === CellWidth.Wide) {
            cells[prevW1 - 1] = EMPTY_CHAR_INDEX;
            cells[prevW1] = packWord1(screen.emptyStyleId, 0, CellWidth.Narrow);
            damageMinX = startX - 1;
          }
        }
      }

      // 右边界：如果 maxX-1 处的单元格是 Wide，其在 maxX 处的 SpacerTail
      // （区域外）会成为孤儿。清除它。
      if (checkRight) {
        // rightEdge 指向 maxX-1 处单元格的 word0；+1 是其 word1
        if ((cells[rightEdge + 1]! & WIDTH_MASK) === CellWidth.Wide) {
          // maxX 处单元格的 word1 是 rightEdge+3（到下一个 word0 +2，到 word1 +1）
          const nextW1 = rightEdge + 3;
          if ((cells[nextW1]! & WIDTH_MASK) === CellWidth.SpacerTail) {
            cells[nextW1 - 1] = EMPTY_CHAR_INDEX;
            cells[nextW1] = packWord1(screen.emptyStyleId, 0, CellWidth.Narrow);
            damageMaxX = maxX + 1;
          }
        }
      }

      cells64.fill(EMPTY_CELL_VALUE, fillStart, fillStart + rowLen);
      leftEdge += stride;
      rightEdge += stride;
      fillStart += screenWidth;
    }
  }

  // 为整个区域一次性更新损坏
  const regionRect = {
    x: damageMinX,
    y: startY,
    width: damageMaxX - damageMinX,
    height: maxY - startY,
  };
  if (screen.damage) {
    screen.damage = unionRect(screen.damage, regionRect);
  } else {
    screen.damage = regionRect;
  }
}

/**
 * 统计 [x1, x2) 之外、在 [top, bottom] 行中含有任意非空单元格的
 * 不同列数——即整行平移会挤动的“侧翼”。
 * DECSTBM 滚动快速路径用它来判断硬件滚动是否值得
 * 对上述列进行必要的差异修复（空白页边距和 1-2 列的
 * gutter 轨道代价低；整列相邻兄弟则不然）。按列在第一个
 * 已绘制单元格处短路。
 * @param screen - 要检查的屏幕。
 * @param top - 起始行（含）。
 * @param bottom - 结束行（含）。
 * @param x1 - 被排除列范围的起点（含）。
 * @param x2 - 被排除列范围的终点（不含）。
 */
export function countPaintedFlankColumns(
  screen: Screen,
  top: number,
  bottom: number,
  x1: number,
  x2: number,
): number {
  const y1 = Math.max(0, top);
  const y2 = Math.min(screen.height - 1, bottom);
  if (y2 < y1) return 0;
  const left = Math.max(0, x1);
  const right = Math.min(screen.width, x2);
  let count = 0;
  for (let x = 0; x < left; x += 1) {
    for (let y = y1; y <= y2; y += 1) {
      if (!isEmptyCellAt(screen, x, y)) {
        count += 1;
        break;
      }
    }
  }
  for (let x = right; x < screen.width; x += 1) {
    for (let y = y1; y <= y2; y += 1) {
      if (!isEmptyCellAt(screen, x, y)) {
        count += 1;
        break;
      }
    }
  }
  return count;
}

/**
 * 将 [top, bottom]（含端点，0 起始索引）内的全宽行平移 n 行。
 * n > 0 向上移（模拟 CSI n S）；n < 0 向下移（CSI n T）。
 * 腾出的行被清空。不更新 damage。单元格和 noSelect 位图都会平移，
 * 因此在滚动快速路径中应用于 next.screen 时，文本选择标记保持对齐。
 *
 * 指定 columnX/columnWidth 时，平移仅应用于每行的该列切片（用于比屏幕窄的
 * 滚动容器的 DECSTBM 快速路径：终端的硬件滚动移动整行，因此调用方按全宽
 * 模拟上一帧，而此模型侧平移把框外的列保留在正确位置——帧差异随后在终端上
 * 修复它们）。按列范围的平移不改变逐行 softWrap 标志：它们描述整行，
 * 两侧的换行状态仍然有效。
 * @param screen - 要平移的屏幕。
 * @param top - 平移范围的第一行（含）。
 * @param bottom - 平移范围的最后一行（含）。
 * @param n - 以行为单位的平移量；正数向上，负数向下。
 * @param columnX - 可选的按列平移起始列（含）。
 * @param columnWidth - 可选的列切片宽度。
 */
export function shiftRows(
  screen: Screen,
  top: number,
  bottom: number,
  n: number,
  columnX?: number,
  columnWidth?: number,
): void {
  if (n === 0 || top < 0 || bottom >= screen.height || top > bottom) return;
  const w = screen.width;
  for (const rows of screen.selectionPanes?.values() ?? []) {
    const previous = new Map(rows);
    const inside = (span: { start: number; end: number }): boolean =>
      span.end > (columnX ?? 0) && span.start < (columnX ?? 0) + (columnWidth ?? w);
    for (let row = top; row <= bottom; row++) {
      const span = previous.get(row);
      if (span && inside(span) && !span.viewport) rows.delete(row);
    }
    for (const [row, span] of previous) {
      if (row < top || row > bottom || !inside(span)) continue;
      if (span.viewport) {
        const source = row + n >= top && row + n <= bottom ? previous.get(row + n) : undefined;
        rows.set(row, { ...span, wrap: source?.wrap ?? 0 });
      } else if (row - n >= top && row - n <= bottom) {
        rows.set(row - n, { ...span });
      }
    }
  }
  if (columnX !== undefined || columnWidth !== undefined) {
    const x1 = Math.max(0, Math.floor(columnX ?? 0));
    const x2 = Math.min(w, x1 + Math.floor(columnWidth ?? w));
    if (x2 <= x1) return;
    const cells64 = screen.cells64;
    const noSel = screen.noSelect;
    const copy = screen.copyRegion;
    const span = x2 - x1;
    const absN = Math.abs(n);
    const clearSlice = (r: number): void => {
      const base = r * w + x1;
      cells64.fill(EMPTY_CELL_VALUE, base, base + span);
      noSel.fill(0, base, base + span);
      copy?.fill(0, base, base + span);
    };
    if (absN > bottom - top) {
      for (let r = top; r <= bottom; r += 1) clearSlice(r);
      return;
    }
    if (n > 0) {
      for (let r = top; r <= bottom - n; r += 1) {
        const dst = r * w + x1;
        const src = (r + n) * w + x1;
        cells64.copyWithin(dst, src, src + span);
        noSel.copyWithin(dst, src, src + span);
        copy?.copyWithin(dst, src, src + span);
      }
      for (let r = bottom - n + 1; r <= bottom; r += 1) clearSlice(r);
    } else {
      for (let r = bottom; r >= top - n; r -= 1) {
        const dst = r * w + x1;
        const src = (r + n) * w + x1;
        cells64.copyWithin(dst, src, src + span);
        noSel.copyWithin(dst, src, src + span);
        copy?.copyWithin(dst, src, src + span);
      }
      for (let r = top; r < top - n; r += 1) clearSlice(r);
    }
    return;
  }
  const cells64 = screen.cells64;
  const noSel = screen.noSelect;
  const copy = screen.copyRegion;
  const sw = screen.softWrap;
  const absN = Math.abs(n);
  if (absN > bottom - top) {
    cells64.fill(EMPTY_CELL_VALUE, top * w, (bottom + 1) * w);
    noSel.fill(0, top * w, (bottom + 1) * w);
    copy?.fill(0, top * w, (bottom + 1) * w);
    sw.fill(0, top, bottom + 1);
    return;
  }
  if (n > 0) {
    // SU：行 top+n..bottom → top..bottom-n；清除 bottom-n+1..bottom
    cells64.copyWithin(top * w, (top + n) * w, (bottom + 1) * w);
    noSel.copyWithin(top * w, (top + n) * w, (bottom + 1) * w);
    copy?.copyWithin(top * w, (top + n) * w, (bottom + 1) * w);
    sw.copyWithin(top, top + n, bottom + 1);
    cells64.fill(EMPTY_CELL_VALUE, (bottom - n + 1) * w, (bottom + 1) * w);
    noSel.fill(0, (bottom - n + 1) * w, (bottom + 1) * w);
    copy?.fill(0, (bottom - n + 1) * w, (bottom + 1) * w);
    sw.fill(0, bottom - n + 1, bottom + 1);
  } else {
    // SD：行 top..bottom+n → top-n..bottom；清除 top..top-n-1
    cells64.copyWithin((top - n) * w, top * w, (bottom + n + 1) * w);
    noSel.copyWithin((top - n) * w, top * w, (bottom + n + 1) * w);
    copy?.copyWithin((top - n) * w, top * w, (bottom + n + 1) * w);
    sw.copyWithin(top - n, top, bottom + n + 1);
    cells64.fill(EMPTY_CELL_VALUE, top * w, (top - n) * w);
    noSel.fill(0, top * w, (top - n) * w);
    copy?.fill(0, top * w, (top - n) * w);
    sw.fill(0, top, top - n);
  }
}

// 匹配 OSC 8 ; ; URI BEL
const OSC8_REGEX = new RegExp(`^${ESC}\\]8${SEP}${SEP}([^${BEL}]*)${BEL}$`);
/**
 * 用于在运行完整 OSC 8 正则之前做廉价预检的
 * OSC 8 超链接转义前缀（`ESC ] 8 ;`）。
 */
export const OSC8_PREFIX = `${ESC}]8${SEP}`;

/**
 * 从样式栈中的第一个 OSC 8 样式提取超链接 URI。
 * @param styles - 要扫描的 ANSI 代码栈。
 * @returns 归一化后的允许 URI；链接缺失或被拒绝时为 null。
 */
export function extractHyperlinkFromStyles(styles: AnsiCode[]): Hyperlink | null {
  for (const style of styles) {
    const code = style.code;
    if (code.length < 5 || !code.startsWith(OSC8_PREFIX)) continue;
    const match = code.match(OSC8_REGEX);
    if (match) {
      // 原始模型/工具文本未经 createHyperlink() 就到达此路径。
      // 每个样式运行检查一次，在目标进入已绘制单元格之前。
      return sanitizeHyperlinkUrl(match[1]);
    }
  }
  return null;
}

/**
 * 返回移除所有 OSC 8 超链接样式后的样式栈。
 *
 * 任何带 OSC 8 前缀的代码都会被丢弃，包括
 * OSC8_REGEX 无法识别的变体（`id=` 参数字段，或 kitty/WezTerm/iTerm2
 * 接受的 ST `\e\\` 终止符）：将这些保留在样式池中
 * 会在序列化时原样重放（log-update 的
 * ansiCodesToString），把任意 scheme 的链接——以及隐藏在原始
 * 序列中的任何其他东西——偷渡过已消毒的 link() 重建通道。
 * @param styles - 要过滤的 ANSI 代码栈。
 * @returns 不含超链接样式的新栈。
 */
export function filterOutHyperlinkStyles(styles: AnsiCode[]): AnsiCode[] {
  return styles.filter((style) => !style.code.startsWith(OSC8_PREFIX));
}

// ---

type DiffCallback = (
  x: number,
  y: number,
  removed: Cell | undefined,
  added: Cell | undefined,
) => boolean | void;

/**
 * 类似 diff()，但对每次变更调用回调而不是构建数组。
 * 复用两个 Cell 对象以避免每次变更的分配。回调不得保留对 Cell 对象的引用——
 * 它们的内容在每次调用时都会被覆盖。
 *
 * 如果回调曾返回 true 则返回 true（提前退出信号）。
 * @param prev - 上一个屏幕状态。
 * @param next - 下一个屏幕状态。
 * @param cb - 每次变更的回调；返回 true 停止迭代。
 * @returns 回调请求提前退出时为 true。
 */
export function diffEach(prev: Screen, next: Screen, cb: DiffCallback): boolean {
  const prevWidth = prev.width;
  const nextWidth = next.width;
  const prevHeight = prev.height;
  const nextHeight = next.height;

  let region: Rectangle;
  if (prevWidth === 0 && prevHeight === 0) {
    region = { x: 0, y: 0, width: nextWidth, height: nextHeight };
  } else if (next.damage) {
    region = next.damage;
    if (prev.damage) {
      region = unionRect(region, prev.damage);
    }
  } else if (prev.damage) {
    region = prev.damage;
  } else {
    region = { x: 0, y: 0, width: 0, height: 0 };
  }

  if (prevHeight > nextHeight) {
    region = unionRect(region, {
      x: 0,
      y: nextHeight,
      width: prevWidth,
      height: prevHeight - nextHeight,
    });
  }
  if (prevWidth > nextWidth) {
    region = unionRect(region, {
      x: nextWidth,
      y: 0,
      width: prevWidth - nextWidth,
      height: prevHeight,
    });
  }

  const maxHeight = Math.max(prevHeight, nextHeight);
  const maxWidth = Math.max(prevWidth, nextWidth);
  const endY = Math.min(region.y + region.height, maxHeight);
  const endX = Math.min(region.x + region.width, maxWidth);

  if (prevWidth === nextWidth) {
    return diffSameWidth(prev, next, region.x, endX, region.y, endY, cb);
  }
  return diffDifferentWidth(prev, next, region.x, endX, region.y, endY, cb);
}

/**
 * 扫描两个 Int32Array 之间下一个不同的单元格。
 * 返回第一个差异之前匹配的单元格数量，
 * 若所有单元格都匹配则返回 `count`。小巧且纯，便于 JIT 内联。
 */
function findNextDiff(a: Int32Array, b: Int32Array, w0: number, count: number): number {
  for (let i = 0; i < count; i++, w0 += 2) {
    const w1 = w0 | 1;
    if (a[w0] !== b[w0] || a[w1] !== b[w1]) return i;
  }
  return count;
}

/**
 * 对两个屏幕都在界内的一行做 diff。
 * 用 findNextDiff 扫描差异，逐项解包并调用 cb。
 */
function diffRowBoth(
  prevCells: Int32Array,
  nextCells: Int32Array,
  prev: Screen,
  next: Screen,
  ci: number,
  y: number,
  startX: number,
  endX: number,
  prevCell: Cell,
  nextCell: Cell,
  cb: DiffCallback,
): boolean {
  let x = startX;
  while (x < endX) {
    const skip = findNextDiff(prevCells, nextCells, ci, endX - x);
    x += skip;
    ci += skip << 1;
    if (x >= endX) break;
    cellAtCI(prev, ci, prevCell);
    cellAtCI(next, ci, nextCell);
    if (cb(x, y, prevCell, nextCell)) return true;
    x++;
    ci += 2;
  }
  return false;
}

/**
 * 为仅存在于 prev 中的行（高度收缩）发出移除操作。
 * 不能跳过空单元格——终端中仍有上一帧的内容
 * 需要清除。
 */
function diffRowRemoved(
  prev: Screen,
  ci: number,
  y: number,
  startX: number,
  endX: number,
  prevCell: Cell,
  cb: DiffCallback,
): boolean {
  for (let x = startX; x < endX; x++, ci += 2) {
    cellAtCI(prev, ci, prevCell);
    if (cb(x, y, prevCell, undefined)) return true;
  }
  return false;
}

/**
 * 为仅存在于 next 中的行（高度增长）发出新增项。
 * 跳过空/未写入的单元格。
 */
function diffRowAdded(
  nextCells: Int32Array,
  next: Screen,
  ci: number,
  y: number,
  startX: number,
  endX: number,
  nextCell: Cell,
  cb: DiffCallback,
): boolean {
  for (let x = startX; x < endX; x++, ci += 2) {
    if (nextCells[ci] === 0 && nextCells[ci | 1] === 0) continue;
    cellAtCI(next, ci, nextCell);
    if (cb(x, y, undefined, nextCell)) return true;
  }
  return false;
}

/**
 * 对宽度相同的两个屏幕做 diff。
 * 将每一行分派到一个小型、JIT 友好的函数。
 */
function diffSameWidth(
  prev: Screen,
  next: Screen,
  startX: number,
  endX: number,
  startY: number,
  endY: number,
  cb: DiffCallback,
): boolean {
  const prevCells = prev.cells;
  const nextCells = next.cells;
  const width = prev.width;
  const prevHeight = prev.height;
  const nextHeight = next.height;
  const stride = width << 1;

  const prevCell: Cell = {
    char: ' ',
    styleId: 0,
    width: CellWidth.Narrow,
    hyperlink: undefined,
  };
  const nextCell: Cell = {
    char: ' ',
    styleId: 0,
    width: CellWidth.Narrow,
    hyperlink: undefined,
  };

  const rowEndX = Math.min(endX, width);
  let rowCI = (startY * width + startX) << 1;

  for (let y = startY; y < endY; y++) {
    const prevIn = y < prevHeight;
    const nextIn = y < nextHeight;

    if (prevIn && nextIn) {
      if (
        diffRowBoth(
          prevCells,
          nextCells,
          prev,
          next,
          rowCI,
          y,
          startX,
          rowEndX,
          prevCell,
          nextCell,
          cb,
        )
      )
        return true;
    } else if (prevIn) {
      if (diffRowRemoved(prev, rowCI, y, startX, rowEndX, prevCell, cb)) return true;
    } else if (nextIn) {
      if (diffRowAdded(nextCells, next, rowCI, y, startX, rowEndX, nextCell, cb)) return true;
    }

    rowCI += stride;
  }

  return false;
}

/**
 * 回退：对宽度不同的两个屏幕做 diff（调整大小）。
 * prev 和 next 单元格数组使用各自的索引。
 */
function diffDifferentWidth(
  prev: Screen,
  next: Screen,
  startX: number,
  endX: number,
  startY: number,
  endY: number,
  cb: DiffCallback,
): boolean {
  const prevWidth = prev.width;
  const nextWidth = next.width;
  const prevCells = prev.cells;
  const nextCells = next.cells;

  const prevCell: Cell = {
    char: ' ',
    styleId: 0,
    width: CellWidth.Narrow,
    hyperlink: undefined,
  };
  const nextCell: Cell = {
    char: ' ',
    styleId: 0,
    width: CellWidth.Narrow,
    hyperlink: undefined,
  };

  const prevStride = prevWidth << 1;
  const nextStride = nextWidth << 1;
  let prevRowCI = (startY * prevWidth + startX) << 1;
  let nextRowCI = (startY * nextWidth + startX) << 1;

  for (let y = startY; y < endY; y++) {
    const prevIn = y < prev.height;
    const nextIn = y < next.height;
    const prevEndX = prevIn ? Math.min(endX, prevWidth) : startX;
    const nextEndX = nextIn ? Math.min(endX, nextWidth) : startX;
    const bothEndX = Math.min(prevEndX, nextEndX);

    let prevCI = prevRowCI;
    let nextCI = nextRowCI;

    for (let x = startX; x < bothEndX; x++) {
      if (
        prevCells[prevCI] === nextCells[nextCI] &&
        prevCells[prevCI + 1] === nextCells[nextCI + 1]
      ) {
        prevCI += 2;
        nextCI += 2;
        continue;
      }
      cellAtCI(prev, prevCI, prevCell);
      cellAtCI(next, nextCI, nextCell);
      prevCI += 2;
      nextCI += 2;
      if (cb(x, y, prevCell, nextCell)) return true;
    }

    if (prevEndX > bothEndX) {
      prevCI = prevRowCI + ((bothEndX - startX) << 1);
      for (let x = bothEndX; x < prevEndX; x++) {
        cellAtCI(prev, prevCI, prevCell);
        prevCI += 2;
        if (cb(x, y, prevCell, undefined)) return true;
      }
    }

    if (nextEndX > bothEndX) {
      nextCI = nextRowCI + ((bothEndX - startX) << 1);
      for (let x = bothEndX; x < nextEndX; x++) {
        if (nextCells[nextCI] === 0 && nextCells[nextCI | 1] === 0) {
          nextCI += 2;
          continue;
        }
        cellAtCI(next, nextCI, nextCell);
        nextCI += 2;
        if (cb(x, y, undefined, nextCell)) return true;
      }
    }

    prevRowCI += prevStride;
    nextRowCI += nextStride;
  }

  return false;
}

let nextCopyRegionId = 1;

/**
 * 新的复制区域 id。id 在进程内唯一，因此从更早帧 blit 的
 * 区域永远不会与新区域冲突。
 */
export function allocateCopyRegionId(): number {
  const id = nextCopyRegionId;
  nextCopyRegionId = nextCopyRegionId >= 0x7fffffff ? 1 : nextCopyRegionId + 1;
  return id;
}

/**
 * 标记一个复制为 `text` 的矩形区域（见 Screen.copyRegion）。
 * 钳制到屏幕边界；与 noSelect 一样仅影响选择。
 */
export function markCopyRegion(
  screen: Screen,
  x: number,
  y: number,
  width: number,
  height: number,
  text: string,
  id: number,
): void {
  if (screen.copyRegion === undefined) return;
  const maxX = Math.min(x + width, screen.width);
  const maxY = Math.min(y + height, screen.height);
  const stride = screen.width;
  for (let row = Math.max(0, y); row < maxY; row++) {
    const rowStart = row * stride;
    screen.copyRegion.fill(id, rowStart + Math.max(0, x), rowStart + maxX);
  }
  (screen.copyTexts ??= new Map()).set(id, text);
}

/** `row` 的单元格 [from, to) 不再属于任何复制区域。 */
export function clearCopyRegionSpan(screen: Screen, row: number, from: number, to: number): void {
  if (screen.copyRegion === undefined || row < 0 || row >= screen.height) return;
  const rowStart = row * screen.width;
  screen.copyRegion.fill(0, rowStart + Math.max(0, from), rowStart + Math.min(to, screen.width));
}

/** 丢弃不再被任何单元格引用的区域文本。 */
export function pruneCopyTexts(screen: Screen): void {
  const texts = screen.copyTexts;
  if (texts === undefined || texts.size === 0 || screen.copyRegion === undefined) return;
  const live = new Set<number>();
  const cells = screen.copyRegion;
  const size = screen.width * screen.height;
  for (let index = 0; index < size; index++) {
    const id = cells[index]!;
    if (id !== 0) live.add(id);
  }
  for (const id of texts.keys()) if (!live.has(id)) texts.delete(id);
}

/**
 * 将矩形区域标记为 noSelect（从文本选择中排除）。
 * 钳制到屏幕边界。当 <NoSelect> 盒子渲染时从 output.ts 调用。
 * 无损坏跟踪——noSelect 不影响终端输出，只影响直接读取它的
 * getSelectedText/applySelectionOverlay。
 * @param screen - 要更新的屏幕。
 * @param x - 区域的左列。
 * @param y - 区域的顶行。
 * @param width - 区域的单元宽度。
 * @param height - 区域的行高度。
 */
export function markNoSelectRegion(
  screen: Screen,
  x: number,
  y: number,
  width: number,
  height: number,
): void {
  const maxX = Math.min(x + width, screen.width);
  const maxY = Math.min(y + height, screen.height);
  const noSel = screen.noSelect;
  const stride = screen.width;
  for (let row = Math.max(0, y); row < maxY; row++) {
    const rowStart = row * stride;
    noSel.fill(1, rowStart + Math.max(0, x), rowStart + maxX);
  }
}

/**
 * 给区域加阴影：其中每个已绘制的单元格获得其阴影样式
 * （StylePool.withDim）。没有可见样式的空格会被跳过——没有
 * 可淡化的东西，且重新设置样式只会让 diff 重写空白段——
 * 但带背景的空格（纯色像素、卡片填充）会像字形一样
 * 被加阴影；占位尾格没有自己的样式。映射
 * 派生自每个样式的原始来源，因此 blit 的单元格绝不会叠加
 * 阴影。损伤覆盖该区域，以便 diff 扫描它。
 * @param screen - 正在合成的屏幕。
 * @param styles - 屏幕样式 ID 所属的样式池。
 * @param x - 区域的左列。
 * @param y - 区域的顶行。
 * @param width - 区域宽度（单元格）。
 * @param height - 区域高度（行）。
 */
export function shadeRegion(
  screen: Screen,
  styles: StylePool,
  x: number,
  y: number,
  width: number,
  height: number,
): void {
  const startX = Math.max(0, x);
  const startY = Math.max(0, y);
  const maxX = Math.min(x + width, screen.width);
  const maxY = Math.min(y + height, screen.height);
  if (startX >= maxX || startY >= maxY) return;
  const cells = screen.cells;
  const stride = screen.width;
  for (let row = startY; row < maxY; row++) {
    for (let col = startX; col < maxX; col++) {
      const ci = (row * stride + col) << 1;
      const word1 = cells[ci + 1]!;
      const styleId = word1 >>> STYLE_SHIFT;
      // 样式 ID 的第 0 位：在空格上可见（背景、反显等）。
      if (cells[ci] === EMPTY_CHAR_INDEX && (styleId & 1) === 0) continue;
      const cellWidth = word1 & WIDTH_MASK;
      if (cellWidth === CellWidth.SpacerTail) continue;
      const shaded = styles.withDim(styleId);
      if (shaded === styleId) continue;
      const hid = (word1 >>> HYPERLINK_SHIFT) & HYPERLINK_MASK;
      cells[ci + 1] = packWord1(shaded, hid, cellWidth);
    }
  }
  const rect = { x: startX, y: startY, width: maxX - startX, height: maxY - startY };
  screen.damage = screen.damage ? unionRect(screen.damage, rect) : rect;
}
