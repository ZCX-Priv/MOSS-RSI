// UI/TUI/src/ink/output.ts
import {
  type AnsiCode,
  ansiCodesToString,
  type StyledChar,
  styledCharsFromTokens,
  tokenize,
} from '@alcalzone/ansi-tokenize';

import { logForDebugging } from '../lib/debug';
import { getGraphemeSegmenter } from '../lib/intl';
import { sliceAnsi } from '../lib/slice-ansi';
import { reorderBidi } from './bidi';
import type { DOMElement } from './dom';
import { type Rectangle, unionRect } from './layout/geometry';
import {
  allocateCopyRegionId,
  blitRegion,
  type CellRun,
  cellRunSpan,
  CellWidth,
  clearCopyRegionSpan,
  createCellRun,
  extractHyperlinkFromStyles,
  filterOutHyperlinkStyles,
  markCopyRegion,
  markNoSelectRegion,
  OSC8_PREFIX,
  pruneCopyTexts,
  recordCellRunEntry,
  recordSpacerRunEntry,
  replayCellRun,
  resetScreen,
  type Screen,
  setCellAt,
  shadeRegion,
  shiftRows,
  type StylePool,
} from './screen';
import { graphemeGridWidth, stringWidth } from './string-width';
import { expandTabs } from './tabstops';
import {
  TERMINAL_IMAGE_MAX_CELLS,
  TERMINAL_IMAGE_MAX_FRAME_BYTES,
  TERMINAL_IMAGE_MAX_PLACEMENTS,
  type TerminalImagePlacement,
  type TerminalImageSource,
} from './terminal-image';
import { widestLine } from './widest-line';

/**
 * 带预计算终端宽度、styleId 和超链接的字素簇。
 * 每个唯一行构建一次（通过 charCache 缓存），因此逐字符热循环只是
 * 属性读取 + setCellAt——每帧无 stringWidth、无样式驻留、无超链接提取。
 *
 * styleId 可以安全缓存：StylePool 是会话级生命周期（从不重置）。
 * hyperlink 存储为字符串（而非驻留 ID），因为 hyperlinkPool 每 5 分钟重置；
 * setCellAt 每帧驻留它（廉价的 Map.get）。
 */
type ClusteredChar = {
  value: string;
  width: number;
  styleId: number;
  hyperlink: string | undefined;
};

/**
 * charCache 的边界。仅靠条目数上限并不够：流式行每帧都会产生一个*新*缓存键，
 * 且每个条目的成本与行长成正比（每个字符一个对象，再加上键字符串本身）。
 * 16384 个 80KB 行条目的缓存就是几十 GB——进程在达到条目数上限前早就 OOM 了。
 * 两个额外守卫：
 *
 * 1. 超过 MAX_CACHEABLE_LINE 的行从不缓存。流式期间不断增长的末行每帧都会
 *    变化，因此缓存条目只会被使用一帧——纯成本，零命中。
 *    长行在稳定对话记录中也很少见（压缩代码、base64、URL），
 *    因此跳过它们几乎不影响命中率。
 * 2. 字节预算（缓存键的总字符数）无论条目大小分布如何，都限制保留的内存。
 *
 * 键在缓存前与父字符串分离：从大流式缓冲区切出的行是 V8 SlicedString，
 * 会钉住整个父字符串，使一个 200 字符的条目变成 100KB 的保留。
 */
const MAX_CACHEABLE_LINE = 500;
const CHAR_CACHE_MAX_ENTRIES = 16384;
const CHAR_CACHE_MAX_CHARS = 100_000;

/** 打包运行段的行数上限：运行段每格是三个整数（不像 charCache 条目那样
 *  每字符一个对象），因此长 ANSI 艺术行（开屏大标题，约 700 字符）值得缓存——
 *  否则它们每一帧都要重新分词和重新聚类。 */
const PACKED_MAX_LINE = 4000;

/** 将字符串复制到一个无父引用的全新扁平字符串中。 */
function detachString(s: string): string {
  // Buffer 往返保证新分配的扁平字符串；比……更便宜
  // 技巧 (' '+s).slice(1) 会被 V8 优化回 SlicedStrings。
  return Buffer.from(s, 'utf8').toString('utf8');
}

/**
 * 行 → 聚类字符的有界缓存。在插入时执行全部三个守卫
 * （行长阈值、条目数、字节预算），因此
 * 没有调用方能让它意外无限增长。
 */
class CharCache {
  /**
   * line → clustered characters 的 LRU。溢出时全量清空
   * （原有行为）会在长会话流式传输时反复抖动：仅挂载窗口的
   * 静态行就接近字符预算，因此流式行每帧产生的新键
   * 每隔一两帧就会把它顶爆，摧毁缓存并迫使每帧约 1800 次
   * 行重新分词（在 175 行的会话中实测约 100ms/帧）。
   * 最旧优先淘汰可让热点挂载行保持驻留，而流式 churn
   * 从尾部排出。命中时刷新新近度（删除 + 重新插入），
   * 因此每帧都读取的行绝不会被一次性 churn 淘汰。
   */
  private map = new Map<string, ClusteredChar[]>();
  private chars = 0;

  /**
   * 返回某行缓存的聚类字符（若存在），并
   * 刷新该条目的最近使用时间。
   * @param line - 要查找的行。
   * @returns 缓存的字符；未命中时为 undefined。
   */
  get(line: string): ClusteredChar[] | undefined {
    const hit = this.map.get(line);
    if (hit !== undefined) {
      this.map.delete(line);
      this.map.set(line, hit);
    }
    return hit;
  }

  /**
   * 缓存一行的聚类字符，通过淘汰最近最少使用的条目来执行缓存上限
   * （绝不整体清空）。
   * @param line - 行键。
   * @param characters - 要缓存的聚类字符。
   */
  set(line: string, characters: ClusteredChar[]): void {
    if (line.length > MAX_CACHEABLE_LINE) return;
    if (this.map.has(line)) {
      this.map.delete(line);
      this.chars -= line.length;
    }
    // 淘汰最旧条目直到新条目能容纳。单行若长于
    // 超出整个预算，连空内容都放不下 — 跳过缓存。
    if (line.length > CHAR_CACHE_MAX_CHARS) return;
    while (
      this.map.size >= CHAR_CACHE_MAX_ENTRIES ||
      this.chars + line.length > CHAR_CACHE_MAX_CHARS
    ) {
      const oldest = this.map.keys().next();
      if (oldest.done === true) break;
      const oldestKey = oldest.value;
      this.chars -= oldestKey.length;
      this.map.delete(oldestKey);
    }
    this.map.set(detachString(line), characters);
    this.chars += line.length;
  }

  /** 保留键字符总数，用于诊断/测试。 */
  get retainedChars(): number {
    return this.chars;
  }

  /** 缓存的行条目数量。 */
  get size(): number {
    return this.map.size;
  }
}

/**
 * 从渲染树收集 write/blit/clear/clip 操作，然后在 get() 中
 * 将它们应用到 Screen 缓冲区。该 Screen 会与上一帧进行
 * diff 以产生终端更新。
 */
type Options = {
  width: number;
  height: number;
  stylePool: StylePool;
  /**
   * 要渲染到的屏幕。使用前会被重置。
   * 双缓冲时传入可复用的屏幕，否则新建一个。
   */
  screen: Screen;
  /** 将图像回退绘制为空白底层单元格并收集 placement。 */
  terminalImages?: boolean;
  imageReady?: (placement: TerminalImagePlacement) => boolean;
  /** 协议特定的解码栅格尺寸，在分配前测量。 */
  imageRasterBytes?: (placement: TerminalImagePlacement) => number;
  /**
   * 当活动协议将栅格绘制在单元格网格之上（Sixel）
   * 而非之后（Kitty）时为 true。此时图像拥有的单元格必须携带
   * 表面背景色：栅格反正会覆盖它们，而终端默认
   * 空白会在栅格未能覆盖单元格处显示为黑洞
   * （宽高比取整、被抑制/遮挡的放置）。
   */
  opaqueImageBacking?: boolean;
  /** 来自 diff 基线的图片请求，供干净子树 blit 复用。 */
  previousImages?: readonly TerminalImagePlacement[];
};

/** 一个排队的绘制操作：write、clip、unclip、blit、clear、shade、noSelect 或 shift。 */
type Operation =
  | WriteOperation
  | ClipOperation
  | UnclipOperation
  | BlitOperation
  | ClearOperation
  | ShadeOperation
  | NoSelectOperation
  | CopyRegionOperation
  | SoftWrapRowOperation
  | { type: 'selectionPane'; region: Rectangle; id: string; viewport: boolean }
  | {
      type: 'selectionOcclusion';
      region: Rectangle;
      keep: ReadonlySet<string>;
      source?: Screen;
      below?: Set<string>;
    }
  | ShiftOperation;

/**
 * 在绘制顺序的当前位置重新设置区域内已有单元格的样式：模态层的背景遮罩。
 * 像写入一样按顺序应用，因此之前绘制的所有内容（下方的 transcript）会被
 * 着色，之后绘制的所有内容（上方的卡片）不会。
 */
type ShadeOperation = {
  type: 'shade';
  region: Rectangle;
};

export type SoftWrapFlag = boolean | 'gap';

type WriteOperation = {
  type: 'write';
  x: number;
  y: number;
  text: string;
  /** 准备好的物理行，供未变化的 Text 节点在滚动间复用。 */
  lines?: readonly string[];
  /**
   * 逐行的软换行标志，与 text.split('\n') 平行。softWrap[i]=true
   * 表示第 i 行是第 i-1 行的延续（其前面的 `\n` 是
   * 自动换行插入的，而非源码中已有）。索引 0 恒为 false。
   * Undefined 表示生产者未跟踪换行（例如 fills、
   * raw-ansi）：它绘制的行被标记为“非延续”，因为它
   * 替换了原有内容——见 `get()` 中的写入分支。
   * 'gap' 标记一种延续：其分隔空格因第 i-1 行恰好填满
   * 宽度而被省略；复制时会重新插入该空格。
   */
  softWrap?: SoftWrapFlag[];
};

type ClipOperation = {
  type: 'clip';
  clip: Clip;
};

/** 矩形裁剪区域；某个轴为 undefined 表示无界。 */
type Clip = {
  x1: number | undefined;
  x2: number | undefined;
  y1: number | undefined;
  y2: number | undefined;
};

/**
 * 求两个裁剪区域的交集。某轴上的 `undefined` 表示无界；此时取另一个
 * 裁剪的边界。若两者都有界，取更紧的约束（下限取最大、上限取最小）。
 * 若结果区域为空（x1 >= x2 或 y1 >= y2），被其裁剪的写入将被丢弃。
 */
function intersectClip(parent: Clip | undefined, child: Clip): Clip {
  if (!parent) return child;
  return {
    x1: maxDefined(parent.x1, child.x1),
    x2: minDefined(parent.x2, child.x2),
    y1: maxDefined(parent.y1, child.y1),
    y2: minDefined(parent.y2, child.y2),
  };
}

function maxDefined(a: number | undefined, b: number | undefined): number | undefined {
  if (a === undefined) return b;
  if (b === undefined) return a;
  return Math.max(a, b);
}

function minDefined(a: number | undefined, b: number | undefined): number | undefined {
  if (a === undefined) return b;
  if (b === undefined) return a;
  return Math.min(a, b);
}

function isNodeInSubtree(node: DOMElement, root: DOMElement): boolean {
  let current: DOMElement | undefined = node;
  while (current !== undefined) {
    if (current === root) return true;
    current = current.parentNode;
  }
  return false;
}

type UnclipOperation = {
  type: 'unclip';
};

type BlitOperation = {
  type: 'blit';
  src: Screen;
  x: number;
  y: number;
  width: number;
  height: number;
};

type ShiftOperation = {
  type: 'shift';
  top: number;
  bottom: number;
  n: number;
  /**
   * 可选的列范围：设置后，模型侧平移只影响每行的
   * 此切片。终端侧的 DECSTBM 滚动仍移动整
   * 行（ANSI 没有列范围硬件滚动）——log-update 在上一帧上全宽模拟
   * 该操作，帧差异修复切片之外的
   * 列。未定义 = 传统全宽平移。
   */
  columnX?: number;
  columnWidth?: number;
};

type ClearOperation = {
  type: 'clear';
  region: Rectangle;
  /**
   * 当清除的是绝对定位节点的旧边界时设置。
   * 绝对节点覆盖正常流兄弟节点，因此它们的陈旧绘制
   * 正是较早兄弟节点的干净子树位块传输错误地从
   * prevScreen 恢复的内容。正常流兄弟节点的清除没有这个问题——
   * 它们的旧位置不可能绘制在兄弟节点之上。
   */
  fromAbsolute?: boolean;
};

type NoSelectOperation = {
  type: 'noSelect';
  region: Rectangle;
};

/** 行 `y` 延续上一行；负的 contentEnd 恢复分隔符。 */
type SoftWrapRowOperation = {
  type: 'softWrapRow';
  x: number;
  y: number;
  contentEnd: number;
};

/** 以 `text` 复制的区域（见 Screen.copyRegion）；不绘制任何内容。 */
type CopyRegionOperation = {
  type: 'copyRegion';
  region: Rectangle;
  text: string;
  id: number;
};

/**
 * 每个图像节点在其生命周期内使用一个复制区域 id，使拖拽滚动期间
 * 捕获的行与仍在屏幕上的行指称同一公式。
 */
const copyRegionIds = new WeakMap<DOMElement, number>();

/**
 * 复制文本到达剪贴板时并不经过单元格，因此从未
 * 经过渲染路径的控制字符规则。丢弃 C0/C1（换行除外：
 * 块级公式的源码是多行的）以及
 * 行间注释码点 —— 复制管道将它们保留给
 * 自身的行元数据。
 */
const COPY_TEXT_STRIP = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\uFFF9-\uFFFB]/g;

function cleanCopyText(value: string): string {
  return value.replace(COPY_TEXT_STRIP, '');
}

/**
 * 单槽缓存，用于流式传输期间每帧都在增长的唯一超长行（当前流尾部）。
 * CharCache 排除此类行（MAX_CACHEABLE_LINE），因为缓存条目恰好只用于一帧——
 * 因此没有此槽时，即使只追加了几个字符，每帧也会对整行重新运行分词 + 字素聚类 + bidi。
 * 该槽使严格扩展上一帧行的帧可以复用前缀聚类，只处理追加的后缀。
 */
type StreamingLineSlot = {
  line: string;
  clustered: ClusteredChar[];
  /** 行尾的 SGR 状态（最后一个带样式字符的样式）- 在后缀之前
   *  重放，使追加的字符继承正确的样式。 */
  trailingStyles: AnsiCode[];
};

type EscapeTailState = 'none' | 'complete' | 'dangling' | 'bare';

/**
 * 槽位复用上限：聚簇数组是该行在内存中的第二份完整映像，
 * 而病态的单行输出（base64 大块、压缩代码）
 * 会在字符串本身之上跨帧钉住它。超过此
 * 长度时每帧都走完整路径 —— 瞬态、可被 GC。
 */
const STREAMING_SLOT_MAX_LINE = 65_536;

/**
 * 相对于最后一个 ESC 字符对行尾进行分类。
 * - 'none'：完全没有 ESC
 * - 'dangling'：最后一个 ESC 开启的转义序列在
 *   行尾被截断——下一帧的续接会补全它，因此前缀
 *   聚类不能复用（该不完整序列已被当作文本聚类）
 * - 'bare'：最后一个 ESC 的序列完整但恰好结束于
 *   行尾——其后的 SGR 状态从未作用于任何字符，因此
 *   trailingStyles（由最后一个字符推导）在下一帧会过时
 * - 'complete'：最后一个序列终止后还有普通文本
 */
function escapeTailState(line: string): EscapeTailState {
  const i = line.lastIndexOf('\x1b');
  if (i === -1) return 'none';
  const rest = line.slice(i);
  const c1 = rest[1];
  if (c1 === undefined) return 'dangling';
  if (c1 === '[') {
    for (let k = 2; k < rest.length; k++) {
      const ch = rest.charCodeAt(k);
      if (ch >= 0x40 && ch <= 0x7e) return k === rest.length - 1 ? 'bare' : 'complete';
      if (ch < 0x20 || ch > 0x3f) return 'complete';
    }
    return 'dangling';
  }
  if (c1 === ']' || c1 === 'P' || c1 === '_' || c1 === '^' || c1 === 'X') {
    for (let k = 2; k < rest.length; k++) {
      if (rest[k] === '\x07') return k === rest.length - 1 ? 'bare' : 'complete';
      if (rest[k] === '\x1b' && rest[k + 1] === '\\') {
        return k + 1 === rest.length - 1 ? 'bare' : 'complete';
      }
    }
    return 'dangling';
  }
  // 双字符序列 ESC <0x30-0x7E>：rest.length >= 2 表示完整。
  return rest.length === 2 ? 'bare' : 'complete';
}

/** 当该行的最后一个码点可能延续为多码点字素（ZWJ、变体选择符、组合标记、肤色、
 *  区域指示符）时为 true——向其追加内容会改变最后一个字素的聚类。 */
function endsWithOpenGrapheme(line: string): boolean {
  const last = line.length - 1;
  if (last < 0) return false;
  const cu = line.charCodeAt(last);
  // 对于增补码点（肤色、区域指示符、emoji），最后一个
  // 码元是低位代理：codePointAt(last) 会返回裸的
  // 代理项并错过每个辅助平面续接分支。
  let cp: number = cu;
  if (cu >= 0xdc00 && cu <= 0xdfff && last > 0) {
    const prev = line.charCodeAt(last - 1);
    if (prev >= 0xd800 && prev <= 0xdbff) {
      cp = ((prev - 0xd800) << 10) + (cu - 0xdc00) + 0x10000;
    }
  }
  return (
    cp === 0x200d ||
    cp === 0xfe0f ||
    cp === 0xfe0e ||
    (cp >= 0x0300 && cp <= 0x036f) ||
    (cp >= 0x1f3fb && cp <= 0x1f3ff) ||
    (cp >= 0x1f1e6 && cp <= 0x1f1ff)
  );
}

/** 希伯来语 / 阿拉伯语 / 叙利亚语及相关 RTL 区块——双向重排
 *  是行级的，因此前缀复用（仅重排后缀）对这些
 *  并不安全；走完整路径。 */
function hasRtlChars(text: string): boolean {
  return /[\u0590-\u05FF\u0600-\u06FF\u0700-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/.test(text);
}

/** 在完整路径构建 `line` 之后更新（或清除）流式槽位。
 *  仅当该行在下一帧可安全扩展时才保留该槽位。 */
function updateStreamingSlot(
  slot: { current: StreamingLineSlot | null },
  line: string,
  clustered: ClusteredChar[],
  chars: StyledChar[],
): void {
  if (
    line.length <= MAX_CACHEABLE_LINE ||
    line.length > STREAMING_SLOT_MAX_LINE ||
    endsWithOpenGrapheme(line) ||
    hasRtlChars(line)
  ) {
    // 短行由 CharCache 提供；复杂尾部总是走
    // 完整路径。流稳定时丢弃陈旧槽位。
    if (slot.current) slot.current = null;
    return;
  }
  const tail = escapeTailState(line);
  if (tail === 'dangling' || tail === 'bare') {
    if (slot.current) slot.current = null;
    return;
  }
  slot.current = {
    line: detachString(line),
    clustered,
    trailingStyles: chars.length > 0 ? chars[chars.length - 1]!.styles : [],
  };
}

/**
 * 为一行构建聚类字符，在可能时走流式前缀
 * 快速路径。`slot` 是实例级流式槽位；
 * `prevChars`/`fullChars` 的接线由 updateStreamingSlot 处理。
 */
function buildClusteredChars(
  line: string,
  stylePool: StylePool,
  slot: { current: StreamingLineSlot | null },
): ClusteredChar[] {
  const prev = slot.current;
  if (
    prev &&
    line.length > MAX_CACHEABLE_LINE &&
    line.length > prev.line.length &&
    line.startsWith(prev.line) &&
    !endsWithOpenGrapheme(prev.line) &&
    !hasRtlChars(line.slice(prev.line.length))
  ) {
    // 原样复用前缀聚类；仅对追加的
    // 后缀，重放行尾 SGR 状态，使新字符继承
    // 正确的样式。BiDi 仅在后缀上运行（已校验该行不含 RTL）。
    const suffix = line.slice(prev.line.length);
    const replay = styledCharsFromTokens(tokenize(ansiCodesToString(prev.trailingStyles) + suffix));
    const clustered = styledCharsWithGraphemeClustering(replay, stylePool);
    const result = prev.clustered.concat(reorderBidi(clustered));
    updateStreamingSlot(slot, line, result, replay);
    return result;
  }
  const chars = styledCharsFromTokens(tokenize(line));
  const clustered = reorderBidi(styledCharsWithGraphemeClustering(chars, stylePool));
  updateStreamingSlot(slot, line, clustered, chars);
  return clustered;
}

/**
 * 绘制操作覆盖的屏幕矩形（当它能遮挡同一帧中更早
 * 绘制的光栅时）。`clip`/`unclip`/`noSelect` 不绘制任何内容。
 */
function imageOcclusionRect(op: Operation, width: number): Rectangle | undefined {
  if (op.type === 'write') {
    return {
      x: op.x,
      y: op.y,
      width: widestLine(op.text),
      height: op.lines?.length ?? op.text.split('\n').length,
    };
  }
  if (op.type === 'blit') return op;
  if (op.type === 'clear' || op.type === 'shade') return op.region;
  if (op.type === 'shift') return { x: 0, y: op.top, width, height: op.bottom - op.top + 1 };
  return undefined;
}

/**
 * 两个矩形的并集，但仅当该并集不覆盖这对矩形彼此之间
 * 尚未覆盖的任何单元格时成立。两个矩形满足条件的情形是：一个包含
 * 另一个，或二者是共享完整边跨度的条带（x 跨度相同且
 * 行相邻/重叠，或转置情形）——恰好是并集
 * 本身为矩形的那几对。L 形的一对不满足：其两臂的包围盒
 * 会覆盖两臂都未覆盖的单元格，调用方将擦除
 * 仍然可见的像素。
 * @param a - 第一个矩形。
 * @param b - 第二个矩形。
 * @returns 二者的并集；合并会新增单元格时返回 undefined。
 */
function exactUnion(a: Rectangle, b: Rectangle): Rectangle | undefined {
  const contains = (outer: Rectangle, inner: Rectangle): boolean =>
    outer.x <= inner.x &&
    outer.y <= inner.y &&
    outer.x + outer.width >= inner.x + inner.width &&
    outer.y + outer.height >= inner.y + inner.height;
  if (contains(a, b)) return a;
  if (contains(b, a)) return b;
  const sameColumns =
    a.x === b.x && a.width === b.width && a.y <= b.y + b.height && b.y <= a.y + a.height;
  const sameRows =
    a.y === b.y && a.height === b.height && a.x <= b.x + b.width && b.x <= a.x + a.width;
  return sameColumns || sameRows ? unionRect(a, b) : undefined;
}

/**
 * 折叠遮挡矩形——只在不覆盖任何新单元格时折叠，这样必须
 * 擦除它们的图像协议（Sixel）不会重复擦除相同的单元格。
 * 一个浮层通常会为同一区域贡献多个矩形（内部
 * 填充、边框行、文本行），而覆盖多个放置的浮层
 * 否则会按每个放置各擦除一次共享单元格。
 *
 * 折叠有意止步于精确并集。擦除必须与浮层
 * 真正覆盖的单元格一致：把任意两个相交矩形合并进它们的
 * 包围盒会连带擦掉 L 形遮挡旁边的像素，而那些像素
 * 仍在屏幕上。
 */
function mergeOcclusionRects(rects: readonly Rectangle[]): Rectangle[] {
  const merged: Rectangle[] = [];
  for (const rect of rects) {
    let current = rect;
    let joined = true;
    while (joined) {
      joined = false;
      for (let index = merged.length - 1; index >= 0; index--) {
        const other = merged[index]!;
        const union = exactUnion(current, other);
        if (union === undefined) continue;
        current = union;
        merged.splice(index, 1);
        joined = true;
      }
    }
    merged.push(current);
  }
  return merged;
}

/**
 * 从渲染树收集 write/blit/clear/clip 操作，然后在 get() 中
 * 将它们应用到 Screen 缓冲区。该 Screen 会与上一帧进行
 * diff 以产生终端更新。
 */
/** 将渲染尺寸强制为非负整数（NaN/负数 → 0）。 */
function normalizeDimension(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.floor(value));
}

export class Output {
  /** 以列计的屏幕宽度。 */
  width: number;
  /** 以行计的屏幕高度。 */
  height: number;
  private readonly stylePool: StylePool;
  private screen: Screen;
  terminalImagesEnabled: boolean;
  opaqueImageBacking: boolean;
  private imageReady: ((placement: TerminalImagePlacement) => boolean) | undefined;
  private imageRasterBytes: ((placement: TerminalImagePlacement) => number) | undefined;

  private readonly operations: Operation[] = [];
  private readonly imagePlacements: TerminalImagePlacement[] = [];
  private readonly imageNodes = new Set<DOMElement>();
  private readonly imageBackingEnds = new Map<DOMElement, number>();
  private readonly imageClips: Clip[] = [];
  private imageDecodedBytes = 0;
  private previousImages: readonly TerminalImagePlacement[];

  private charCache = new CharCache();

  /**
   * 行 → 记录的打包单元格运行的 LRU，镜像 charCache 的界限。
   * 主屏幕架构每帧重绘每个已结算行；
   * 记录的运行以原始双字存储重放（无驻留、无
   * 打包、无守卫分支）——这是长会话流式修复。运行会
   * 针对其驻留时的屏幕进行验证，并随该屏幕消亡。
   */
  private packedLines = new Map<string, CellRun>();
  private packedChars = 0;

  /** 传给 writeLineToScreen 的稳定所有者句柄（无逐调用闭包）。 */
  private readonly packedOwner = {
    lines: this.packedLines,
    commit: (line: string, run: CellRun): void => {
      this.setPackedLine(line, run);
    },
  };

  /** 插入 packed-lines LRU，超出预算时淘汰最旧条目。 */
  private setPackedLine(line: string, run: CellRun): void {
    if (line.length > PACKED_MAX_LINE) return;
    if (this.packedLines.has(line)) {
      this.packedLines.delete(line);
      this.packedChars -= line.length;
    }
    while (
      this.packedLines.size >= CHAR_CACHE_MAX_ENTRIES ||
      this.packedChars + line.length > CHAR_CACHE_MAX_CHARS
    ) {
      const oldest = this.packedLines.keys().next();
      if (oldest.done === true) break;
      this.packedChars -= oldest.value.length;
      this.packedLines.delete(oldest.value);
    }
    this.packedLines.set(detachString(line), run);
    this.packedChars += line.length;
  }

  /**
   * 流式尾部槽位，由此 Output 的每次 writeLineToScreen 调用共享
   * （流式传输期间每帧只有一行增长）。与 charCache 一样能经受 reset()——
   * 它按严格的行扩展来键控，因此陈旧条目绝不会产生错误命中。
   */
  private streamingSlot: { current: StreamingLineSlot | null } = { current: null };

  constructor(options: Options) {
    const { stylePool, screen } = options;
    const width = normalizeDimension(options.width);
    const height = normalizeDimension(options.height);

    this.width = width;
    this.height = height;
    this.stylePool = stylePool;
    this.screen = screen;
    this.terminalImagesEnabled = options.terminalImages ?? false;
    this.opaqueImageBacking = options.opaqueImageBacking ?? false;
    this.imageReady = options.imageReady;
    this.imageRasterBytes = options.imageRasterBytes;
    this.previousImages = options.previousImages ?? [];

    resetScreen(screen, width, height);
  }

  /**
   * 为新帧复用此 Output。将屏幕缓冲区清零，清空操作列表（保留后备存储），
   * 并限制 charCache 增长。跨帧保留 charCache 是主要收益——大多数行在渲染之间
   * 不变，因此分词 + 字素聚类变为缓存命中。
   * @param width - 新屏幕宽度（列）。
   * @param height - 新屏幕高度（行）。
   * @param screen - 要渲染到的屏幕缓冲区。
   */
  reset(
    inputWidth: number,
    inputHeight: number,
    screen: Screen,
    terminalImages = false,
    previousImages: readonly TerminalImagePlacement[] = [],
    imageReady?: (placement: TerminalImagePlacement) => boolean,
    opaqueImageBacking = false,
    imageRasterBytes?: (placement: TerminalImagePlacement) => number,
  ): void {
    const width = normalizeDimension(inputWidth);
    const height = normalizeDimension(inputHeight);
    this.width = width;
    this.height = height;
    this.screen = screen;
    this.terminalImagesEnabled = terminalImages;
    this.opaqueImageBacking = opaqueImageBacking;
    this.imageReady = imageReady;
    this.imageRasterBytes = imageRasterBytes;
    this.previousImages = previousImages;
    this.operations.length = 0;
    this.imagePlacements.length = 0;
    this.imageNodes.clear();
    this.imageBackingEnds.clear();
    this.imageClips.length = 0;
    this.imageDecodedBytes = 0;
    resetScreen(screen, width, height);
    // 边界在插入时强制执行（CharCache.set）；无需
    // 在这里做。缓存有意跨帧保留——大多数行不会
    // 在渲染之间变化，因此 tokenize + clustering 会命中。
  }

  /**
   * 从源屏幕区域复制单元格（blit = 块图像传输）。
   * @param src - 源屏幕。
   * @param x - 目标左列。
   * @param y - 目标顶行。
   * @param width - 区域宽度（以列计）。
   * @param height - 区域高度（以行计）。
   */
  blit(src: Screen, x: number, y: number, width: number, height: number): void {
    this.operations.push({ type: 'blit', src, x, y, width, height });
  }

  /**
   * 将 [top, bottom] 内的整宽行平移 n。n > 0 = 向上。镜像
   * DECSTBM + SU/SD 对终端所做的操作。与 blit() 配合，在纯滚动期间复用
   * prevScreen 内容，避免完整重渲染子节点。
   * @param top - 平移区域的第一行。
   * @param bottom - 平移区域的最后一行。
   * @param n - 平移量；正数向上移动内容。
   */
  shift(top: number, bottom: number, n: number, columnX?: number, columnWidth?: number): void {
    this.operations.push({ type: 'shift', top, bottom, n, columnX, columnWidth });
  }

  /**
   * 通过写入空单元格清除区域。在节点缩小时使用，以确保上一帧的陈旧内容
   * 被移除。
   * @param region - 要清除的区域。
   * @param fromAbsolute - 该清除是否针对绝对定位节点的旧边界。
   */
  clear(region: Rectangle, fromAbsolute?: boolean): void {
    this.operations.push({ type: 'clear', region, fromAbsolute });
  }

  /**
   * 对 `region` 内目前已绘制的单元格着色（见 ShadeOperation）。
   * 对每个单元格幂等，因此从 prevScreen 带着上一帧着色 blit 回来的干净
   * 子树不会被着色两次。
   * @param region - 背景节点的矩形。
   */
  shade(region: Rectangle): void {
    this.operations.push({ type: 'shade', region });
  }

  /**
   * 将区域标记为不可选中（排除在全屏文本
   * 选区复制与高亮之外）。由 <NoSelect> 用于隔离
   * 边栏（行号、diff 标记）。在 blit/write 之后应用，使
   * 该标记无论区域中被 blit 了什么都能生效。
   * @param region - 要标记的区域。
   */
  /** 将行 `y` 标记为换行延续（见 Styles.softWrapContinuation）。 */
  softWrapRow(y: number, contentEnd: number, x = 0): void {
    this.operations.push({ type: 'softWrapRow', x, y, contentEnd });
  }

  selectionPane(region: Rectangle, id: string, viewport = false): void {
    const clip = this.imageClips.at(-1);
    const x = Math.ceil(Math.max(0, region.x, clip?.x1 ?? 0));
    const y = Math.ceil(Math.max(0, region.y, clip?.y1 ?? 0));
    const right = Math.floor(Math.min(this.width, region.x + region.width, clip?.x2 ?? this.width));
    const bottom = Math.floor(
      Math.min(this.height, region.y + region.height, clip?.y2 ?? this.height),
    );
    if (right > x && bottom > y)
      this.operations.push({
        type: 'selectionPane',
        id,
        viewport,
        region: { x, y, width: right - x, height: bottom - y },
      });
  }

  /** 后续不透明表面会同时隐藏窗格归属和更早的边栏。 */
  selectionOcclusion(region: Rectangle, keep: ReadonlySet<string>, source?: Screen): void {
    const clip = this.imageClips.at(-1);
    const x = Math.ceil(Math.max(0, region.x, clip?.x1 ?? 0));
    const y = Math.ceil(Math.max(0, region.y, clip?.y1 ?? 0));
    const right = Math.floor(Math.min(this.width, region.x + region.width, clip?.x2 ?? this.width));
    const bottom = Math.floor(
      Math.min(this.height, region.y + region.height, clip?.y2 ?? this.height),
    );
    if (right > x && bottom > y)
      this.operations.push({
        type: 'selectionOcclusion',
        keep,
        source,
        region: { x, y, width: right - x, height: bottom - y },
      });
  }

  noSelect(region: Rectangle): void {
    // 掩码在所有绘制操作之后应用，此时裁剪栈
    // 已回退。现在捕获可见部分，以便长的装饰运行
    // 无法排除相邻表面上的可选单元格。
    const clip = this.imageClips.at(-1);
    if (clip !== undefined) {
      const x = Math.ceil(Math.max(0, region.x, clip.x1 ?? 0));
      const y = Math.ceil(Math.max(0, region.y, clip.y1 ?? 0));
      const right = Math.floor(
        Math.min(this.width, region.x + region.width, clip.x2 ?? this.width),
      );
      const bottom = Math.floor(
        Math.min(this.height, region.y + region.height, clip.y2 ?? this.height),
      );
      if (right <= x || bottom <= y) return;
      region = { x, y, width: right - x, height: bottom - y };
    }
    this.operations.push({ type: 'noSelect', region });
  }

  /**
   * 记录一个完全可见、受帧预算约束的图片请求。被拒绝的
   * 放置保留其单元格回退，因此终端图形绝不会逃出裁剪区或
   * 产生无界的解码数据上传突发。
   */
  image(
    node: DOMElement,
    x: number,
    y: number,
    columns: number,
    rows: number,
    source: TerminalImageSource,
    background?: string,
  ): boolean {
    if (this.imageNodes.has(node))
      return this.imagePlacements.find((p) => p.node === node)?.graphicsReady !== false;
    if (this.imagePlacements.length >= TERMINAL_IMAGE_MAX_PLACEMENTS) return false;
    const left = Math.floor(x);
    const top = Math.floor(y);
    const width = Math.floor(columns);
    const height = Math.floor(rows);
    if (width <= 0 || height <= 0 || width * height > TERMINAL_IMAGE_MAX_CELLS) {
      return false;
    }
    const presentation = node.attributes.imagePresentation;
    const transparent = node.attributes.imageTransparent === 'transparent';
    const lineArt = node.attributes.imageLineArt === 'lineArt';
    // 两种协议都会将部分可见的内容图像裁剪到其可见
    // 单元格（Sixel 重新编码该切片，Kitty 放置源矩形），因此
    // 滚过视口边缘永远不会将其切换为文本回退。
    const canCrop =
      this.terminalImagesEnabled && (presentation === 'preview' || presentation === 'transcript');
    if (
      !canCrop &&
      (left < 0 || top < 0 || left + width > this.width || top + height > this.height)
    ) {
      return false;
    }
    const clip = this.imageClips.at(-1);
    if (
      !canCrop &&
      clip !== undefined &&
      ((clip.x1 !== undefined && left < clip.x1) ||
        (clip.x2 !== undefined && left + width > clip.x2) ||
        (clip.y1 !== undefined && top < clip.y1) ||
        (clip.y2 !== undefined && top + height > clip.y2))
    ) {
      return false;
    }
    const visibleLeft = Math.max(0, left, Math.ceil(clip?.x1 ?? 0));
    const visibleTop = Math.max(0, top, Math.ceil(clip?.y1 ?? 0));
    const visibleRight = Math.min(this.width, left + width, Math.floor(clip?.x2 ?? this.width));
    const visibleBottom = Math.min(this.height, top + height, Math.floor(clip?.y2 ?? this.height));
    if (visibleRight <= visibleLeft || visibleBottom <= visibleTop) return false;
    const placement: TerminalImagePlacement = {
      node,
      x: left,
      y: top,
      columns: width,
      rows: height,
      source,
      ...(presentation === 'preview' || presentation === 'transcript' ? { presentation } : {}),
      ...(transparent ? { transparent: true } : {}),
      ...(lineArt ? { lineArt: true } : {}),
      ...(canCrop
        ? {
            clip: {
              x: visibleLeft,
              y: visibleTop,
              columns: visibleRight - visibleLeft,
              rows: visibleBottom - visibleTop,
            },
          }
        : {}),
      ...(background !== undefined ? { background } : {}),
    };
    // 同时约束解码源和适配后的上传：下采样
    // 不得接纳更多源数据，放大也不得规避该上限。
    const decodedBytes = Math.max(source.data.byteLength, this.imageRasterBytes?.(placement) ?? 0);
    if (this.imageDecodedBytes + decodedBytes > TERMINAL_IMAGE_MAX_FRAME_BYTES) return false;
    const graphicsReady = this.imageReady?.(placement);
    this.imagePlacements.push(
      graphicsReady === undefined ? placement : { ...placement, graphicsReady },
    );
    this.imageNodes.add(node);
    this.imageDecodedBytes += decodedBytes;
    return graphicsReady !== false;
  }

  /**
   * 复用干净子树内单元格来自 prevScreen 的图像。当任何先前放置的位置在本帧
   * 不再适配时返回 false，使绘制器可以下探并恢复该图像的文本回退内容，
   * 而不是 blit 其旧的空白底衬单元格。
   */
  reuseImages(node: DOMElement): boolean {
    // 可滚动图片的当前裁剪区域只有在其 ScrollBox 内部才能得知。
    // 先向下遍历，而不是接纳来自祖先的过期放置
    // blit：未应用该裁剪计算出的裁剪区域会溢出视口。
    if (
      this.terminalImagesEnabled &&
      this.previousImages.some((p) => isNodeInSubtree(p.node, node))
    )
      return false;
    let reusedAll = true;
    for (const placement of this.previousImages) {
      if (!isNodeInSubtree(placement.node, node)) continue;
      const ready = this.image(
        placement.node,
        placement.x,
        placement.y,
        placement.columns,
        placement.rows,
        placement.source,
        placement.background,
      );
      if (!ready || ready !== (placement.graphicsReady !== false)) {
        reusedAll = false;
      }
    }
    return reusedAll;
  }

  /** 此节点在上一帧是否拥有终端 placement。 */
  hadPreviousImage(node: DOMElement): boolean {
    return this.previousImages.some(
      (placement) => placement.node === node && placement.graphicsReady !== false,
    );
  }

  /** 基线放置是否与屏幕区域重叠。 */
  hasPreviousImageInRegion(x: number, y: number, width: number, height: number): boolean {
    if (!this.terminalImagesEnabled) return false;
    const right = x + width;
    const bottom = y + height;
    return this.previousImages.some(
      (placement) =>
        placement.graphicsReady !== false &&
        placement.x < right &&
        placement.x + placement.columns > x &&
        placement.y < bottom &&
        placement.y + placement.rows > y,
    );
  }

  /** 当前帧按约定不可变的终端图像请求。 */
  getImages(): readonly TerminalImagePlacement[] {
    return this.imagePlacements.map((placement) => {
      const end = this.imageBackingEnds.get(placement.node);
      if (end === undefined) return placement;
      const visible = placement.clip ?? placement;
      const right = visible.x + visible.columns;
      const bottom = visible.y + visible.rows;
      const overlaps = (rect: Rectangle): boolean =>
        rect.x < right &&
        rect.x + rect.width > visible.x &&
        rect.y < bottom &&
        rect.y + rect.height > visible.y;
      // 覆盖整个可见矩形的后续绘制会使光栅
      // 不可达，擦除是唯一正确的结果（一个空白的 `opaque`
      // 覆盖层否则会被其下方的像素穿透）。一次绘制
      // 只覆盖其中一部分时，绝不能把光栅的其余部分一并拖垮
      // 与之 — SixelGraphicsManager 反而保留那些像素。
      const covers = (rect: Rectangle): boolean =>
        rect.x <= visible.x &&
        rect.y <= visible.y &&
        rect.x + rect.width >= right &&
        rect.y + rect.height >= bottom;
      let occluded = false;
      let covered = false;
      const occluders: Rectangle[] = [];
      for (const op of this.operations.slice(end)) {
        const rect = imageOcclusionRect(op, this.width);
        if (rect === undefined || !overlaps(rect)) continue;
        occluded = true;
        if (covers(rect)) {
          covered = true;
          break;
        }
        occluders.push(rect);
      }
      if (!occluded) return placement;
      if (covered) return { ...placement, occluded, occludedFully: true };
      return { ...placement, occluded, coveredRects: mergeOcclusionRects(occluders) };
    });
  }

  /** 像素归属由绘制顺序决定，而不仅是最终文本值。 */
  imageBacking(node: DOMElement): void {
    const placement = this.imagePlacements.find((image) => image.node === node);
    if (placement) {
      const visible = placement.clip ?? placement;
      const region = { x: visible.x, y: visible.y, width: visible.columns, height: visible.rows };
      // 图像的后备单元格为空；带复制文本的图像（公式的
      // 源码）会复制为该文本，其他图像则不参与复制。
      const copyText = node.attributes['imageCopyText'];
      const copied = typeof copyText === 'string' ? cleanCopyText(copyText) : '';
      if (copied !== '') {
        let id = copyRegionIds.get(node);
        if (id === undefined) copyRegionIds.set(node, (id = allocateCopyRegionId()));
        this.operations.push({ type: 'copyRegion', region, text: copied, id });
      } else this.noSelect(region);
    }
    if (this.imageReady) this.imageBackingEnds.set(node, this.operations.length);
  }

  /**
   * 已准入放置的底色，当光栅透明合成时为 undefined：
   * 此时其单元格是空白的，而非绘制表面，
   * 因此终端在 UI 后方显示的内容保持可见。
   */
  imagePlacementBackground(node: DOMElement): string | undefined {
    return this.imagePlacements.find((image) => image.node === node)?.background;
  }

  /**
   * 在指定位置排队一次文本写入，并按换行符分行。
   * @param x - 左列。
   * @param y - 顶行。
   * @param text - 要写入的文本。
   * @param softWrap - 与 text.split('\n') 平行的逐行软换行标志。
   * @param lines - 可选的预拆分物理行，与 text.split('\n') 完全一致。
   */
  write(
    x: number,
    y: number,
    text: string,
    softWrap?: SoftWrapFlag[],
    lines?: readonly string[],
  ): void {
    if (!text) {
      return;
    }

    this.operations.push({
      type: 'write',
      x,
      y,
      text,
      softWrap,
      lines,
    });
  }

  /** 矩形在当前绘制裁剪下是否能贡献单元格。 */
  isRectVisible(x: number, y: number, width: number, height: number): boolean {
    const clip = this.imageClips.at(-1);
    return (
      x < Math.min(this.width, clip?.x2 ?? this.width) &&
      x + width > Math.max(0, clip?.x1 ?? 0) &&
      y < Math.min(this.height, clip?.y2 ?? this.height) &&
      y + height > Math.max(0, clip?.y1 ?? 0)
    );
  }

  /**
   * 压入裁剪区域；后续写入被限制在其中。
   * @param clip - 要应用的裁剪区域。
   */
  clip(clip: Clip): void {
    this.imageClips.push(intersectClip(this.imageClips.at(-1), clip));
    this.operations.push({
      type: 'clip',
      clip,
    });
  }

  /** 弹出最近的裁剪区域。 */
  unclip(): void {
    this.imageClips.pop();
    this.operations.push({
      type: 'unclip',
    });
  }

  /**
   * 将所有排队的操作应用到屏幕缓冲区并返回它。
   * @returns 渲染后的屏幕，可与上一帧做差异比较。
   */
  get(): Screen {
    const screen = this.screen;
    const paneWrap = (row: number, x: number, end: number, wrap: number): void => {
      for (const rows of screen.selectionPanes?.values() ?? []) {
        const span = rows.get(row);
        if (span && x < span.end && end > span.start) span.wrap = wrap;
      }
    };
    const screenWidth = this.width;
    const screenHeight = this.height;

    // 跟踪 blit 与 write 的单元格计数以便调试
    let blitCells = 0;
    let writeCells = 0;

    // 第 1 遍：扩展损坏区域以覆盖清空区域。缓冲区刚
    // 由 resetScreen 清零，因此此过程只标记损坏，以便 diff()
    // 将这些区域与上一帧进行核对。
    //
    // 也收集绝对定位节点的清除。一个绝对
    // 节点覆盖正常流兄弟节点；当它收缩时，其清除
    // 被推入那些兄弟节点的干净子树 blit 之后（DOM 顺序）。
    // blit 会从 prevScreen 复制绝对节点自身的陈旧绘制，
    // 而由于 clear 只处理损坏区域，幽灵会残留在 diff 中。普通
    // 正常流清除不需要这样——正常流节点的旧位置
    // 不可能被绘制在兄弟节点当前位置之上。
    const absoluteClears: Rectangle[] = [];
    for (const operation of this.operations) {
      if (operation.type !== 'clear') continue;
      const { x, y, width, height } = operation.region;
      const startX = Math.max(0, x);
      const startY = Math.max(0, y);
      const maxX = Math.min(x + width, screenWidth);
      const maxY = Math.min(y + height, screenHeight);
      if (startX >= maxX || startY >= maxY) continue;
      const rect = {
        x: startX,
        y: startY,
        width: maxX - startX,
        height: maxY - startY,
      };
      screen.damage = screen.damage ? unionRect(screen.damage, rect) : rect;
      if (operation.fromAbsolute) absoluteClears.push(rect);
    }

    const clips: Clip[] = [];

    for (const operation of this.operations) {
      switch (operation.type) {
        case 'clear':
          // 在第 1 遍处理
          continue;

        case 'clip':
          // 与父裁剪（若有）求交，使嵌套
          // overflow:hidden 的盒子无法写到其祖先的……之外
          // 裁剪区域。没有它，位于……的 overflow:hidden 消息
          // scrollbox 底部会推入它自己的裁剪（基于其
          // 布局边界，已按 -scrollTop 平移）它可以
          // 延伸到滚动框视口下方 —— 将转义写入
          // 同级底部区域的行。
          clips.push(intersectClip(clips.at(-1), operation.clip));
          continue;

        case 'unclip':
          clips.pop();
          continue;

        case 'blit': {
          // 使用 TypedArray.set() 从源屏幕区域批量复制单元格。
          // 跟踪损坏区域可确保 diff() 检查已拷贝的单元格是否存在过期内容
          // 当父级拷贝一个之前包含子内容的区域时。
          const {
            src,
            x: regionX,
            y: regionY,
            width: regionWidth,
            height: regionHeight,
          } = operation;
          // 与活动裁剪求交——子节点的干净 blit 传入其完整
          // 缓存的 rect，但父级 ScrollBox 可能已收缩（pill 挂载）。
          // 没有这个，blit 会写到 ScrollBox 新底边之外
          // 进入药丸所在行。
          const clip = clips.at(-1);
          const startX = Math.max(regionX, clip?.x1 ?? 0);
          const startY = Math.max(regionY, clip?.y1 ?? 0);
          const maxY = Math.min(
            regionY + regionHeight,
            screenHeight,
            src.height,
            clip?.y2 ?? Infinity,
          );
          const maxX = Math.min(
            regionX + regionWidth,
            screenWidth,
            src.width,
            clip?.x2 ?? Infinity,
          );
          if (startX >= maxX || startY >= maxY) continue;
          // 跳过被绝对定位节点的清除所覆盖的行。
          // 绝对定位节点覆盖正常流的兄弟节点，因此……中的 prevScreen
          // 该区域保存绝对定位节点的过期绘制 — blit
          // 恢复它会留下残影。参见上方的 absoluteClears 集合。
          if (absoluteClears.length === 0) {
            blitRegion(screen, src, startX, startY, maxX, maxY);
            blitCells += (maxY - startY) * (maxX - startX);
            continue;
          }
          let rowStart = startY;
          for (let row = startY; row <= maxY; row++) {
            const excluded =
              row < maxY &&
              absoluteClears.some(
                (r) => row >= r.y && row < r.y + r.height && startX >= r.x && maxX <= r.x + r.width,
              );
            if (excluded || row === maxY) {
              if (row > rowStart) {
                blitRegion(screen, src, startX, rowStart, maxX, row);
                blitCells += (row - rowStart) * (maxX - startX);
              }
              rowStart = row + 1;
            }
          }
          continue;
        }

        case 'shift': {
          shiftRows(
            screen,
            operation.top,
            operation.bottom,
            operation.n,
            operation.columnX,
            operation.columnWidth,
          );
          continue;
        }

        case 'selectionOcclusion':
          operation.below = new Set(screen.selectionPanes?.keys());
          continue;

        case 'selectionPane': {
          // 归属遵循绘制顺序，就像 noSelect/copyRegion 一样。
          // 缓存子节点通过自身的 blit 贡献其 span。
          screen.selectionPanes ??= new Map();
          let rows = screen.selectionPanes.get(operation.id);
          if (!rows) screen.selectionPanes.set(operation.id, (rows = new Map()));
          for (
            let row = operation.region.y;
            row < operation.region.y + operation.region.height;
            row++
          ) {
            rows.set(row, {
              start: operation.region.x,
              end: operation.region.x + operation.region.width,
              wrap: 0,
              viewport: operation.viewport,
            });
          }
          continue;
        }

        case 'softWrapRow': {
          // 绘制顺序：标记落在生产者要求的位置，并且
          // 上述写入情况会在后续操作重绘该……时重置它
          // 行。（这过去会在每次写入后的一趟中运行，使一个
          // 标记比覆盖该行的覆盖层活得更久。）
          if (operation.y > 0 && operation.y < screen.height) {
            const contentEnd = Math.max(1, Math.abs(operation.contentEnd));
            screen.softWrap[operation.y] = operation.contentEnd < 0 ? -contentEnd : contentEnd;
            paneWrap(operation.y, operation.x, contentEnd, screen.softWrap[operation.y]!);
          }
          continue;
        }

        case 'copyRegion': {
          // 按绘制顺序：之后覆盖在图像上的任何内容（菜单、
          // 一个 overlay）会清除它覆盖的单元格，因此复制会读到
          // 那里可见，而不是下方的公式。
          const { x, y, width, height } = operation.region;
          markCopyRegion(screen, x, y, width, height, operation.text, operation.id);
          continue;
        }

        case 'shade': {
          // 像写入一样遵守活动裁剪：位于
          // overflow-hidden 祖先内的背景不得影响其外的单元格。
          const { x, y, width, height } = operation.region;
          const clip = clips.at(-1);
          const startX = Math.max(x, clip?.x1 ?? 0);
          const startY = Math.max(y, clip?.y1 ?? 0);
          const maxX = Math.min(x + width, clip?.x2 ?? Infinity);
          const maxY = Math.min(y + height, clip?.y2 ?? Infinity);
          if (startX >= maxX || startY >= maxY) continue;
          shadeRegion(screen, this.stylePool, startX, startY, maxX - startX, maxY - startY);
          continue;
        }

        case 'write': {
          const { text, softWrap } = operation;
          let { x, y } = operation;
          let lines = operation.lines ?? text.split('\n');
          let prevContentEnd = 0;

          const clip = clips.at(-1);
          // 在测量或切片 ANSI 行之前先做垂直裁剪。一个长的
          // 工具结果/代码块可能与视口相交一行；
          // 整个历史中的水平工作量仍然是 O(transcript)。
          // 即使没有显式溢出裁剪，屏幕边界也适用。
          const from = Math.max(0, Math.max(0, clip?.y1 ?? 0) - y);
          const to = Math.min(lines.length, Math.min(screenHeight, clip?.y2 ?? screenHeight) - y);
          if (from >= to) continue;
          const swFrom = from;
          const clipHorizontally = typeof clip?.x1 === 'number' && typeof clip?.x2 === 'number';
          if (clipHorizontally && x >= clip.x2!) continue;
          const clipLine = (line: string): string => {
            // 宽度/切片将原始制表符视为零宽单元格。在
            // 裁剪前的原始 x，软换行前驱也一样。
            line = expandTabs(line, undefined, x);
            if (!clipHorizontally) return line;
            const start = Math.max(0, clip.x1! - x);
            const width = stringWidth(line);
            const end = Math.min(width, clip.x2! - x);
            if (start >= end) return '';
            if (start === 0 && end === width) return line;
            // 字素感知裁剪：跨越左侧的宽簇
            // 边界将其在范围内的那一半保留为空白单元格（以便后续
            // 单元格保持对齐），而跨越右边界的那个是
            // 其范围内单元格被替换为空白，而不是被
            // 切成半个字形或偏移该行。
            let result = '';
            let cursorStart = start;
            const prefixWidth = stringWidth(sliceAnsi(line, 0, start));
            if (prefixWidth > start) {
              result += ' ';
              cursorStart = prefixWidth;
            }
            let body = sliceAnsi(line, cursorStart, end);
            const allowed = end - cursorStart;
            if (allowed <= 0) return result;
            const bodyWidth = stringWidth(body);
            if (bodyWidth > allowed) {
              // 最后一个簇超出 `end`：丢弃它并填充其
              // 用空白填充范围内的单元格。
              const lastStart = bodyWidth - 2;
              const inRangeCells = Math.max(0, allowed - Math.max(0, lastStart));
              body = sliceAnsi(line, cursorStart, cursorStart + Math.max(0, lastStart));
              result += body + ' '.repeat(inRangeCells);
            } else {
              result += body;
            }
            return result;
          };
          const writeX = clipHorizontally ? Math.max(x, clip.x1!) : x;
          // 复制连接只需要前一行（水平裁剪后的），
          // 而不是每个被丢弃的行。保留其内容结束坐标。
          if (softWrap && from > 0 && softWrap[from]) {
            prevContentEnd = writeX + stringWidth(clipLine(lines[from - 1]!));
          }
          lines = lines.slice(from, to);
          if (clipHorizontally) lines = lines.map(clipLine);
          x = writeX;
          y += from;

          const swBits = screen.softWrap;
          let offsetY = 0;

          for (const line of lines) {
            const lineY = y + offsetY;
            // 如果 `text` 高于屏幕高度，行可能在屏幕之外
            if (lineY >= screenHeight) {
              break;
            }
            const contentEnd = writeLineToScreen(
              screen,
              line,
              x,
              lineY,
              screenWidth,
              this.stylePool,
              this.charCache,
              this.streamingSlot,
              this.packedOwner,
            );
            writeCells += contentEnd - x;
            if (screen.copyTexts !== undefined && screen.copyTexts.size > 0) {
              clearCopyRegionSpan(screen, lineY, x, contentEnd);
            }
            // 编码见 Screen.softWrap 文档字符串。contentEnd
            // 来自 writeLineToScreen 的路径支持制表符展开，不像
            // x+stringWidth(line)，它将制表符视为宽度 0。
            if (softWrap) {
              const flag = softWrap[swFrom + offsetY];
              swBits[lineY] = flag === 'gap' ? -prevContentEnd : flag ? prevContentEnd : 0;
              prevContentEnd = contentEnd;
            } else {
              // 绘制顺序：不跟踪换行的生产者（填充、
              // raw-ansi、覆盖层）仍会替换它所绘制的行，因此一个
              // 较早的 softWrapRow 为此行设置的延续标记
              // 已过期 — 保留它，复制会把覆盖层的文本粘到
              // 到上一行。
              swBits[lineY] = 0;
            }
            paneWrap(lineY, x, contentEnd, swBits[lineY]!);
            offsetY++;
          }
          continue;
        }
      }
    }

    // noSelect 操作放在最后，以便覆盖 blit（blit 会复制 noSelect
    // 来自 prevScreen）和写入（不触及 noSelect）。这样
    // <NoSelect> 盒即使父节点……也能正确围住其区域
    // blit，并且帧间移动 <NoSelect> 能正确清除
    // 旧区域（resetScreen 已将位图清零）。
    for (const operation of this.operations) {
      if (operation.type === 'noSelect') {
        const { x, y, width, height } = operation.region;
        markNoSelectRegion(screen, x, y, width, height);
      } else if (operation.type === 'selectionOcclusion') {
        const { x, y, width, height } = operation.region;
        for (let row = y; row < y + height; row++) {
          const offset = row * screen.width + x;
          screen.noSelect.fill(0, offset, offset + width);
          if (operation.source)
            screen.noSelect.set(operation.source.noSelect.subarray(offset, offset + width), offset);
          for (const id of operation.below ?? []) {
            if (operation.keep.has(id)) continue;
            const rows = screen.selectionPanes?.get(id);
            const span = rows?.get(row);
            if (span && x < span.end && x + width > span.start) {
              const excluded = [
                ...(span.excluded ?? []),
                { start: Math.max(x, span.start), end: Math.min(x + width, span.end) },
              ].sort((a, b) => a.start - b.start);
              const merged: { start: number; end: number }[] = [];
              for (const range of excluded) {
                const last = merged.at(-1);
                if (last && last.end >= range.start) last.end = Math.max(last.end, range.end);
                else merged.push({ ...range });
              }
              rows!.set(row, { ...span, excluded: merged });
            }
          }
        }
      }
    }

    // Blit 携带上一帧的区域文本；仅保留……
    // 单元格仍引用，或映射会随每个重绘公式增长。
    pruneCopyTexts(screen);

    // 记录 blit/write 比率用于调试——写入次数高表明 blit 未生效
    const totalCells = blitCells + writeCells;
    if (totalCells > 1000 && writeCells > blitCells) {
      logForDebugging(
        `High write ratio: blit=${blitCells}, write=${writeCells} (${((writeCells / totalCells) * 100).toFixed(1)}% writes), screen=${screenHeight}x${screenWidth}`,
      );
    }

    return screen;
  }
}

function stylesEqual(a: AnsiCode[], b: AnsiCode[]): boolean {
  if (a === b) return true; // 引用相等快速路径
  const len = a.length;
  if (len !== b.length) return false;
  if (len === 0) return true; // 两者皆空
  for (let i = 0; i < len; i++) {
    if (a[i]!.code !== b[i]!.code) return false;
  }
  return true;
}

/**
 * 将带 ANSI 码的字符串转换为具有正确字素簇的
 * 带样式字符。修复 ansi-tokenize 将字素簇（如家庭
 * emoji）拆分为单个码点的问题。
 *
 * 还按样式运行（而非按字符）预计算 styleId + 超链接——
 * 一条有 3 个样式运行的 80 字符行只需 3 次驻留调用而非 80 次。
 */
function styledCharsWithGraphemeClustering(
  chars: StyledChar[],
  stylePool: StylePool,
): ClusteredChar[] {
  const charCount = chars.length;
  if (charCount === 0) return [];

  const result: ClusteredChar[] = [];
  const bufferChars: string[] = [];
  let bufferStyles: AnsiCode[] = chars[0]!.styles;

  for (let i = 0; i < charCount; i++) {
    const char = chars[i]!;
    const styles = char.styles;

    // 不同样式意味着我们需要刷新并开始新缓冲区
    if (bufferChars.length > 0 && !stylesEqual(styles, bufferStyles)) {
      flushBuffer(bufferChars.join(''), bufferStyles, stylePool, result);
      bufferChars.length = 0;
    }

    bufferChars.push(char.value);
    bufferStyles = styles;
  }

  // 最终刷新
  if (bufferChars.length > 0) {
    flushBuffer(bufferChars.join(''), bufferStyles, stylePool, result);
  }

  return result;
}

function flushBuffer(
  buffer: string,
  styles: AnsiCode[],
  stylePool: StylePool,
  out: ClusteredChar[],
): void {
  // 为整个样式段只计算一次 styleId + hyperlink。
  // 此缓冲区中的每个字素共享相同的样式。
  //
  // 单独提取并跟踪超链接，从样式中过滤。
  // 始终检查要过滤的 OSC 8 码，而不仅仅是在 URL 处于
  // 提取。分词器将 OSC 8 关闭码（空 URL）视为
  // 活动样式，所以即使没有超链接也必须过滤它们
  // URL 存在。
  const hyperlink = extractHyperlinkFromStyles(styles) ?? undefined;
  const hasOsc8Styles =
    hyperlink !== undefined ||
    styles.some((s) => s.code.length >= OSC8_PREFIX.length && s.code.startsWith(OSC8_PREFIX));
  const filteredStyles = hasOsc8Styles ? filterOutHyperlinkStyles(styles) : styles;
  const styleId = stylePool.intern(filteredStyles);

  for (const { segment: grapheme } of getGraphemeSegmenter().segment(buffer)) {
    const width = graphemeGridWidth(grapheme);
    // 存储每个被占用的单元格，以便后续稀疏更新能清除其旧值。
    if (width > 2) {
      let cell: ClusteredChar | undefined;
      for (const point of grapheme) {
        const pointWidth = stringWidth(point);
        if (pointWidth === 0 && cell !== undefined) cell.value += point;
        else {
          cell = { value: point, width: pointWidth, styleId, hyperlink };
          out.push(cell);
        }
      }
      continue;
    }
    out.push({
      value: grapheme,
      width,
      styleId,
      hyperlink,
    });
  }
}

/**
 * 将单行的字符写入屏幕缓冲区。
 * 从 Output.get() 中提取，使 JSC 能独立优化此紧凑的单态循环——相比埋在
 * 300 行分发函数中，获得更好的寄存器分配、setCellAt 内联和类型反馈。
 *
 * 返回结束列（x + 视觉宽度，含制表符展开），使调用方能将其记录到 screen.softWrap
 * 而无需再次通过 stringWidth() 遍历该行。调用方以 end-x 计算调试单元数。
 */
function writeLineToScreen(
  screen: Screen,
  line: string,
  x: number,
  y: number,
  screenWidth: number,
  stylePool: StylePool,
  charCache: CharCache,
  streamingSlot: { current: StreamingLineSlot | null },
  packed?: {
    lines: Map<string, CellRun>;
    commit: (line: string, run: CellRun) => void;
  },
): number {
  // 快速路径：回放此精确行记录的打包运行——两个
  // 每单元格类型化数组存储，无需驻留/打包/校验工作。该连续段
  // 随其屏幕一同消亡；宽度切换需要慢路径的校验
  // 且 replayCellRun 会报告这一点。
  if (packed !== undefined) {
    const run = packed.lines.get(line);
    if (
      run !== undefined &&
      run.charPool === screen.charPool &&
      x >= 0 &&
      x + cellRunSpan(run) <= screenWidth
    ) {
      if (replayCellRun(screen, x, y, run)) {
        // LRU 刷新（字符预算不变：相同键长度）。
        packed.lines.delete(line);
        packed.lines.set(line, run);
        return x + cellRunSpan(run);
      }
      // 本帧对此行回退到慢路径
    }
  }

  let characters = charCache.get(line);
  if (!characters) {
    characters = buildClusteredChars(line, stylePool, streamingSlot);
    charCache.set(line, characters);
  }

  // 为打包快速路径记录：仅普通单宽/宽字符单元格
  // 是可记录的——控制字符（制表符展开是相对 x 的）、边缘
  // SpacerHead 替换，且 y/x 离屏会中止它。打包连续段
  // 限制远高于 charCache 的 MAX_CACHEABLE_LINE：一次运行耗费
  // 每个单元格三个小整数（没有逐字符对象），因此即使
  // ~700 字符的 ANSI 艺术开屏标题行属于此处 —— 没有这个它们
  // 每一帧都重新分词并重新聚簇。
  const recordable =
    packed !== undefined && line.length <= PACKED_MAX_LINE && x >= 0 && y >= 0 && y < screen.height;
  let run = recordable ? createCellRun(screen) : undefined;
  let runAlive = run !== undefined;

  let offsetX = x;

  for (let charIdx = 0; charIdx < characters.length; charIdx++) {
    const character = characters[charIdx]!;
    const codePoint = character.value.codePointAt(0);

    // 处理导致光标移动的 C0 控制字符（0x00-0x1F）
    // 不匹配。stringWidth 将这些视为宽度 0，但终端可能
    // 以不同方式移动光标。
    if (codePoint !== undefined && codePoint <= 0x1f) {
      // 不可记录：制表符展开是相对 x 的，ESC 处理各异。
      runAlive = false;
      // Tab（0x09）：按 tab 自身的样式而非 stylePool.none 展开为空格。
      // 无样式空格会丢弃背景，并被 diff 的……跳过
      // 空单元格优化，因此背景区域（代码块）内的 tab 会显示
      // 终端默认背景 — issue #606 中的黑色缩进。
      if (codePoint === 0x09) {
        const tabWidth = 8;
        const spacesToNextStop = tabWidth - (offsetX % tabWidth);
        for (let i = 0; i < spacesToNextStop && offsetX < screenWidth; i++) {
          setCellAt(screen, offsetX, y, {
            char: ' ',
            styleId: character.styleId,
            width: CellWidth.Narrow,
            hyperlink: undefined,
          });
          offsetX++;
        }
      }
      // ESC (0x1B)：跳过 ansi-tokenize 处理的不完整转义序列
      // 没有识别。ansi-tokenize 只解析 SGR 序列 (ESC[...m)
      // 以及 OSC 8 超链接（ESC]8;;url BEL）。其他序列如光标
      // 移动、清屏或终端标题会变成单独的 char
      // 我们需要在此跳过的 token。
      else if (codePoint === 0x1b) {
        const nextChar = characters[charIdx + 1]?.value;
        const nextCode = nextChar?.codePointAt(0);
        if (nextChar === '(' || nextChar === ')' || nextChar === '*' || nextChar === '+') {
          // 字符集选择：ESC ( X、ESC ) X 等。
          // 跳过中间字符和字符集指示符
          charIdx += 2;
        } else if (nextChar === '[') {
          // CSI 序列：ESC [ ... 终止字节
          // 最终字节在 0x40-0x7E 范围内（@、A-Z、[\]^_`、a-z、{|}~）
          // 示例：ESC[2J（清屏）、ESC[?25l（隐藏光标）、ESC[H（回到原点）
          charIdx++; // 跳过 [
          while (charIdx < characters.length - 1) {
            charIdx++;
            const c = characters[charIdx]?.value.codePointAt(0);
            // 终止字节结束该序列
            if (c !== undefined && c >= 0x40 && c <= 0x7e) {
              break;
            }
          }
        } else if (
          nextChar === ']' ||
          nextChar === 'P' ||
          nextChar === '_' ||
          nextChar === '^' ||
          nextChar === 'X'
        ) {
          // 以 BEL (0x07) 或 ST (ESC \) 结尾的字符串序列：
          // - OSC：ESC ] ...（操作系统命令）
          // - DCS：ESC P ...（设备控制字符串）
          // - APC：ESC _ ...（应用程序命令）
          // - PM：  ESC ^ ...（隐私消息）
          // - SOS：ESC X ...（字符串开始）
          charIdx++; // 跳过引导字符
          while (charIdx < characters.length - 1) {
            charIdx++;
            const c = characters[charIdx]?.value;
            // BEL (0x07) 终止该序列
            if (c === '\x07') {
              break;
            }
            // ST（字符串终止符）是 ESC \
            // 看到 ESC 时，检查下一个字符是否为反斜杠
            if (c === '\x1b') {
              const nextC = characters[charIdx + 1]?.value;
              if (nextC === '\\') {
                charIdx++; // 同时跳过反斜杠
                break;
              }
            }
          }
        } else if (nextCode !== undefined && nextCode >= 0x30 && nextCode <= 0x7e) {
          // 单字符转义序列：ESC 后跟 0x30-0x7E
          // （排除上面已处理的多字符引导符）
          // - Fp 范围（0x30-0x3F）：ESC 7（保存光标）、ESC 8（恢复）
          // - Fe 范围（0x40-0x5F）：ESC D（索引）、ESC M（反向索引）
          // - Fs 范围（0x60-0x7E）：ESC c（重置）
          charIdx++; // 跳过命令字符
        }
      }
      // 回车（0x0D）：会将光标移到第 0 列，跳过它
      // 退格 (0x08)：会左移光标，跳过它
      // 响铃 (0x07)、垂直制表符 (0x0B)、换页符 (0x0C)：跳过
      // 所有其他控制字符 (0x00-0x06, 0x0E-0x1F)：跳过
      // 注意：换行符 (0x0A) 已由行拆分处理
      continue;
    }

    // 零宽字符（组合标记、ZWNJ、ZWS 等）
    // 不占据终端单元格 — 将它们存储为 Narrow 单元格
    // 会使虚拟光标与真实终端光标失步。
    // 宽度在聚簇期间计算一次（通过 charCache 缓存）。
    const charWidth = character.width;
    if (charWidth === 0) {
      continue;
    }

    const isWideCharacter = charWidth >= 2;

    // 宽字符位于最后一列时放不下 — 终端会将其换行到
    // 下一行，使我们的光标模型失步。放置 SpacerHead 来
    // 标记空白列，匹配终端行为。
    if (isWideCharacter && offsetX + 2 > screenWidth) {
      runAlive = false;
      setCellAt(screen, offsetX, y, {
        char: ' ',
        styleId: stylePool.none,
        width: CellWidth.SpacerHead,
        hyperlink: undefined,
      });
      offsetX++;
      continue;
    }

    // styleId + hyperlink 在聚类期间已预计算（每个……一次
    // 样式运行，通过 charCache 缓存）。热循环现在只是属性
    // 读取 —— 每帧无驻留、无提取、无过滤。
    const cellWidth = isWideCharacter ? CellWidth.Wide : CellWidth.Narrow;
    setCellAt(screen, offsetX, y, {
      char: character.value,
      styleId: character.styleId,
      width: cellWidth,
      hyperlink: character.hyperlink,
    });
    if (runAlive && run !== undefined) {
      recordCellRunEntry(run, screen, offsetX, {
        char: character.value,
        styleId: character.styleId,
        width: cellWidth,
        hyperlink: character.hyperlink,
      });
      // setCellAt 在宽字符之后还会写入一个 SpacerTail（当它
      // 适合）；也记录该确定性写入，或在边缘中止。
      if (isWideCharacter) {
        if (offsetX + 1 < screenWidth) {
          recordSpacerRunEntry(run, offsetX + 1);
        } else {
          runAlive = false;
        }
      }
    }
    offsetX += isWideCharacter ? 2 : 1;
  }

  // 为打包快速路径提交记录。完整非空
  // 仅连续段：空行（split('\n') 产生的 ''）、仅零宽字符的行
  // 记录零条目，并会提交一个退化的运行，其回放
  // 会写入 NaN 损坏（gaps[0] 为 undefined）并毒化整帧 diff。
  if (runAlive && run !== undefined && packed !== undefined && run.gaps.length > 0) {
    packed.commit(line, run);
  }

  return offsetX;
}
