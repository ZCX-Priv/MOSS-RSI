// UI/TUI/src/components/PromptInput.tsx
import { unlink } from 'node:fs/promises';
import { basename, resolve } from 'node:path';

import React from 'react';

import type { TuiRuntime as Channel } from '../view/contracts/ui-policy';
import type { CommandCompletion } from '../view/contracts/channel-catalog';
import type { AttachedContext } from '../view/contracts/channel-view';
import {
  isBootSafeCommand,
  isHiddenCommandName,
  isLocalCommandName,
  isUnavailableLocalCommand,
  parseCommandName,
  workingHoldOf,
} from '../commands';
import {
  appendHistory,
  HISTORY_LIMIT,
  historyProjectKey,
  loadHistoryOldestFirst,
} from '../history';
import { t } from '../i18n';
import type { ClickEvent } from '../ink/events/click-event';
import type { DragEvent } from '../ink/events/drag-event';
import { noteAuxNumber } from '../ink/geometry-trace';
import { useDeclaredCursor, useNativeCursor } from '../ink/hooks/useDeclaredCursor';
import { instances } from '../ink/instances';
import { stringWidth } from '../ink/string-width';
import type { Color } from '../ink/styles';
import { setClipboard } from '../ink/termio/osc';
import { truncateToWidth } from '../ink/truncate-to-width';
import { TerminalWriteContext } from '../ink/useTerminalNotification';
import { formatClipboardInsert, readClipboard } from '../lib/clipboard';
import { draftWordRangeAt, isDraftWordBoundary } from '../lib/draft-word-boundary';
import { editInExternalEditor } from '../lib/external-editor';
import {
  type FileCandidate,
  type MentionCandidate,
  mergeMentionCandidates,
  preserveSelection,
  type ProvidedMentionCandidate,
} from '../lib/file-suggestions';
// 粘贴/清洗语义已抽到 utils/inputPaste.ts（行为逐字节不变，只是搬了家）。
import { sanitizeEditableText, sanitizePastedText } from '../lib/input-paste';
import { wordBoundaryLeft, wordBoundaryRight } from '../lib/input-word-boundary';
import { getGraphemeSegmenter } from '../lib/intl';
import { actionMatches } from '../lib/keymap';
import { detectMentionTrigger } from '../lib/mentions';
import { isMod } from '../lib/modifiers';
import {
  imagePathMediaType,
  parsePastedImagePath,
  readBoundedRegularFile,
  stageClipboardFilePaths,
} from '../lib/pasted-image-path';
import type {
  ComposerImageRef,
  ComposerSubmission,
  StagedImageHandle,
} from '../view/runtime';
import type { TuiMentionHost } from '../view/mention-providers';
import type { TranscriptImage } from '../view/transcript-images';
import {
  EXPAND_MARK,
  HOME_MARK,
  JOB_DOCK_MARK,
  JOB_FOLLOW_MARK,
  JOB_QUEUE_MARK,
  JOB_STEER_MARK,
  NEWLINE_MARK,
  POINTER,
} from '../terminal-utils/figures';
import { sessionColorHex } from '../terminal-utils/session-colors';
import { cursorGlyphColor, getTheme } from '../theme';
import { Box, type ScrollBoxHandle, Text, useInput, useTerminalSize, useTheme } from '../ui';
import { CommandSuggestions } from './CommandSuggestions';
import {
  COMPOSER_IMAGE_TOKEN,
  expandImageTokenRange,
  imageTokenAround,
  type ImageTokenSpan,
  imageTokenSpans,
  snapOffImageToken,
} from './composer-image-tokens';
import { EffortChargeGlyph } from './EffortChargeGlyph';
import { EffortInputBorder, type InputBorderLabel } from './EffortInputBorder';
import { EffortTierBadge } from './EffortTierBadge';
import { FileSuggestions } from './FileSuggestions';
import { HelpMenu } from './HelpMenu';
import { listWindow } from './list-window';
import { OverlayAbove, useOverlayListRows } from './OverlayAbove';
import {
  filterLiveImageBindings,
  isUsableDraftSnapshot,
  type PromptDraftCache,
  type PromptDraftImage,
  resolveBindingGeneration,
} from './prompt-draft-cache';
import { EditorButton, setPromptEditorNode } from './PromptEditor';
import { cardContentWidth, SuggestionCard } from './SuggestionCard';
export { sanitizeEditableText, sanitizePastedText } from '../lib/input-paste';

/**
 * 输入行头部会话入口控件的可见文本
 * （丰富层级为 `⌸ `，ASCII 层级为 `~ `——见 figures.ts）。
 *
 * 选择该字形首要考虑的是唯一一个属性：
 * 布局模型与终端单元格表必须对其占用的列数达成一致。两个
 * 层级都是普通的单单元格符号，没有 emoji 呈现，因此
 * `stringWidth` 与终端都认为 1 + 1 = 2，
 * {@link HOME_BUTTON_COLS} 可据此推导而非猜测。
 *
 * emoji 房子（`U+1F3E0`）曾被尝试并因同样的原因被否决：它
 * 在终端只占一个单元格，而 `stringWidth` 却为该行计两个，且
 * 追加 VARIATION SELECTOR-15（文本呈现）不会改变这两个数字中的任何一个。
 * 这种长期存在的一列分歧会让编辑器里每个相对光标的列都错位一列，
 * 因此没有任何偏移补偿能让它正常工作。
 */
const HOME_BUTTON_TEXT = HOME_MARK;

const HOME_BUTTON_COLS = stringWidth(HOME_BUTTON_TEXT);

interface PromptHistoryEntry {
  readonly text: string;
  readonly images: readonly ComposerImageRef[];
}

/**
 * 一个提示草稿撤销步骤：一次离散编辑（或编辑序列）之前的状态，
 * 加上分组规则所需的跟踪信息。`Ctrl+Z` 会将其弹出恢复，
 * 它也是编辑之间持有暂存图像能力的位置之一，因此
 * 必须保留在 {@link PromptInput} 的 `stageIdIsRetained` 扫描中。
 */
interface DraftUndoEntry extends PromptHistoryEntry {
  readonly cursor: number;
  /** 该步骤之前的折叠块；随步骤一起恢复（或清除）。 */
  readonly block: { readonly start: number; readonly end: number } | null;
  /** 该运行最后一次编辑的时间戳（第 3 层空闲合并）。 */
  atMs: number;
  /** 该次编辑序列最后一次编辑结束时的光标；`null` 封闭该步骤（离散）。 */
  caretAfter: number | null;
  /**
   * 编辑方向，使删除操作段绝不会折叠进插入操作段，且两个
   * 删除方向（锚点不同）绝不会合并。`clear` 标记
   * Esc/清除所取的封闭快照，它从不分组。
   */
  kind: 'insert' | 'deleteBackward' | 'deleteForward' | 'clear';
  /** 仅删除运行：参见 {@link DraftDeleteRun}。 */
  deleteRun: DraftDeleteRun | null;
}

/**
 * 删除连续操作可以继续吞并的词：包含其移除的首个字符的
 * 区间，加上该操作目前已经吞并的范围。两者都在
 * 该步骤自身的 `text` 坐标中，因此收缩中的草稿永远不会
 * 被重新分词（截断的副本可能以不同方式切分重复汉字串）。
 */
interface DraftDeleteRun {
  readonly wordStart: number;
  readonly wordEnd: number;
  /** 已消费范围 `[lo, hi)`。 */
  lo: number;
  hi: number;
}

/**
 * 一步 vim NORMAL 模式撤销：vim 命令之前的状态。与草稿栈
 * 分开保存，使 `u` 和 `Ctrl+Z` 绝不会撤销彼此的编辑。
 */
interface VimUndoEntry extends PromptHistoryEntry {
  readonly cursor: number;
}

/** 两个栈的撤销深度（草稿 `Ctrl+Z` 和 vim `u`）。 */
const UNDO_LIMIT = 100;
/** 所有快照保留的总字符数；最早的最先丢弃。 */
const UNDO_MAX_CHARS = 1_000_000;
/** 第 3 层空闲窗口：长于此的停顿会开启一个新步骤。 */
const UNDO_IDLE_MS = 700;

/** `setInput` 调用如何关联到草稿撤销栈。 */
type UndoMode =
  /** 当词/空闲规则允许时折叠进当前步骤（输入时）。 */
  | 'group'
  /** 单次离散编辑：独立步骤，封闭以防延续（粘贴）。 */
  | 'step'
  /** 草稿生命周期的结束：清空栈，然后应用文本。 */
  | 'reset'
  /** 应用文本但不触碰栈（撤销本身、召回）。 */
  | 'silent';

/**
 * `prev` 与 `next` 的公共前缀/后缀——即单个编辑区间。撤销
 * 分组基于此区间而非 stdin 块：一个块可能
 * 携带多个字符（或多个按键），因此无论以何种方式到达，单位都是一次真实的文本
 * 变更。公共前缀不得越过任一端的光标：
 * 否则重复字符会让头部编辑看起来像尾部编辑。
 */
function diffSpan(
  prev: string,
  next: string,
  cursorBefore: number,
  cursorAfter: number,
): { start: number; inserted: string } {
  let start = 0;
  const common = Math.min(prev.length, next.length, cursorBefore, cursorAfter);
  while (start < common && prev.charCodeAt(start) === next.charCodeAt(start)) start++;
  let prevEnd = prev.length;
  let nextEnd = next.length;
  while (
    prevEnd > start &&
    nextEnd > start &&
    prev.charCodeAt(prevEnd - 1) === next.charCodeAt(nextEnd - 1)
  ) {
    prevEnd--;
    nextEnd--;
  }
  return { start, inserted: next.slice(start, nextEnd) };
}

/**
 * 在删除连续段移除的第一个字符处开启一次删除记录：记住该字符
 * 所属的单词，以及到目前为止已消耗的长度。
 */
function startDeleteRun(text: string, start: number, removed: number): DraftDeleteRun {
  const word = draftWordRangeAt(text, start);
  return { wordStart: word.start, wordEnd: word.end, lo: start, hi: start + removed };
}

/**
 * 同方向删除是否扩展记录在 `last` 上的连续操作。
 * 该连续操作的单词区间和已消耗范围使用 `last.text` 坐标，因此
 * 即使草稿在其下方收缩，比较仍然成立；扩展超过该单词
 * （或超出文本）会开始新步骤。仅在方向、插入符
 * 连续性和空闲窗口都已匹配后才调用，因此新文本始终
 * 与已消耗范围相邻。
 */
function extendDeleteRun(last: DraftUndoEntry, backward: boolean, removed: number): boolean {
  const run = last.deleteRun;
  if (run === null || removed <= 0) return false;
  if (backward) {
    const lo = run.lo - removed;
    if (lo < 0 || lo < run.wordStart) return false;
    run.lo = lo;
    return true;
  }
  const hi = run.hi + removed;
  if (hi > last.text.length || hi > run.wordEnd) return false;
  run.hi = hi;
  return true;
}

interface DraftImageLease {
  readonly generation: number;
  readonly revision: number;
}

/**
 * 带可见预览且没有黑盒的粘贴折叠：
 * 使输入达到此规模的粘贴内容会折叠为单行标签，
 * 显示行数/字符数以及首行内容。悬停可窥视
 * 完整文本（窗口固定在开头）；点击标签——或
 * 展开时点击首行的 `▾` 前缀——可切换折叠；Esc
 * 或任意编辑键会先展开。Enter 仍会提交完整文本：
 * 折叠绝不会丢弃数据。
 */
const FOLD_MIN_LINES = 6;
const FOLD_MIN_CHARS = 600;
const isBigInput = (text: string): boolean =>
  text.split('\n').length >= FOLD_MIN_LINES || text.length >= FOLD_MIN_CHARS;

/** 一种图像媒体类型的格式标签，与图像预览卡片的
 *  标题匹配（`JPEG`、`PNG`、`WEBP`、`GIF`）。 */
const mediaTypeLabel = (mediaType: string): string =>
  mediaType
    .replace(/^image\//u, '')
    .replace(/\+xml$/u, '')
    .toUpperCase();

/** `text` 引用的能力，按首次出现顺序排列。从磁盘/历史恢复的原始
 *  token 没有附属条目，因此保持惰性。 */
export function composerImageRefsForText(
  text: string,
  stagedByToken: ReadonlyMap<string, string>,
): ComposerImageRef[] {
  const refs: ComposerImageRef[] = [];
  const seen = new Set<string>();
  for (const match of text.matchAll(COMPOSER_IMAGE_TOKEN)) {
    const token = match[0];
    if (seen.has(token)) continue;
    seen.add(token);
    const stageId = stagedByToken.get(token);
    if (stageId !== undefined) refs.push({ token, stageId });
  }
  return refs;
}

// --- vim 普通模式辅助函数 -----------------------------------------------
// `/vim` 编辑模式的 normal 键位几何：行/词移动与删除目标。空白分词
// （不区分 vim 的 word/WORD），对输入框场景足够且行为直观。

/** 当前行首字符的偏移量。 */
function vimLineStart(text: string, cursor: number): number {
  return text.lastIndexOf('\n', cursor - 1) + 1;
}

/** 当前行最后一个字符的偏移（不含该字符，不含 '\n'）。 */
function vimLineEnd(text: string, cursor: number): number {
  const next = text.indexOf('\n', cursor);
  return next === -1 ? text.length : next;
}

/** 该行第一个非空白字符的偏移（`^`）。 */
function vimLineFirstNonBlank(text: string, cursor: number): number {
  const start = vimLineStart(text, cursor);
  const end = vimLineEnd(text, cursor);
  let i = start;
  while (i < end && /\s/.test(text[i]!)) i++;
  return i;
}

/** 下一个单词开头（`w`）：跳过当前单词剩余部分，再跳过
 *  前导空白。以空白分隔，vim 风格。 */
function vimWordForward(text: string, cursor: number): number {
  const len = text.length;
  let i = cursor;
  if (i < len && !/\s/.test(text[i]!)) {
    while (i < len && !/\s/.test(text[i]!)) i++;
  }
  while (i < len && /\s/.test(text[i]!)) i++;
  return i;
}

/** 上一个单词开头（`b`）：在单词内部时为其自身开头；在
 *  空白处时为前一个单词的开头。 */
function vimWordBackward(text: string, cursor: number): number {
  let i = cursor;
  while (i > 0 && /\s/.test(text[i - 1]!)) i--;
  while (i > 0 && !/\s/.test(text[i - 1]!)) i--;
  return i;
}

/** 当前单词末尾（`dw`）：`cursor` 之后的空白边界。 */
function vimWordEnd(text: string, cursor: number): number {
  const len = text.length;
  let i = cursor;
  while (i < len && !/\s/.test(text[i]!)) i++;
  return i;
}

// --- 字素簇几何 ---------------------------------------------
// 光标、编辑键和换行必须统一于同一种文本单元。混用
// UTF-16 码元（方向键/退格）、码点（换行）、以及显示
// cells（stringWidth）会让光标落在代理对或 ZWJ 内部
// emoji——反色光标就会显示半个字形，Backspace 删除
// 半个字符，而 `line.slice()` 会拆分簇。下方所有偏移
// 是通过共享……吸附到字素边界的 UTF-16 索引
// Intl.Segmenter（utils/intl.ts）。

/** `text` 的升序字素边界偏移（从 0 开始，到
 *  `text.length` 结束）。空文本返回 `[0]`。 */
function graphemeBoundaries(text: string): number[] {
  const bounds = [0];
  for (const { index, segment } of getGraphemeSegmenter().segment(text)) {
    const end = index + segment.length;
    if (end > bounds[bounds.length - 1]!) bounds.push(end);
  }
  return bounds;
}

/** `<= offset` 的最大字素边界（钳制到文本内）。将落在
 *  簇中间的游标吸附回边界。 */
function boundaryAtOrBefore(bounds: number[], offset: number): number {
  let lo = 0;
  let hi = bounds.length - 1;
  let ans = bounds[0]!;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (bounds[mid]! <= offset) {
      ans = bounds[mid]!;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

/** 严格位于 `offset` 之前的最大字素边界（没有则为 0）。 */
function previousGraphemeBoundary(bounds: number[], offset: number): number {
  let lo = 0;
  let hi = bounds.length - 1;
  let ans = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (bounds[mid]! < offset) {
      ans = bounds[mid]!;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

/** 严格位于 `offset` 之后的最小字素边界（没有时为
 *  text.length）。当 `offset` 已是最后一个边界时原样返回 `offset`。 */
function nextGraphemeBoundary(bounds: number[], offset: number): number {
  let lo = 0;
  let hi = bounds.length - 1;
  let ans = bounds[hi] ?? 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (bounds[mid]! > offset) {
      ans = bounds[mid]!;
      hi = mid - 1;
    } else {
      lo = mid + 1;
    }
  }
  return ans;
}

/** 将任意 UTF-16 偏移对齐到 `text` 的字素边界，
 *  并钳制到有效范围。每次光标写入的兜底。 */
function normalizeCursorOffset(text: string, offset: number): number {
  const clamped = Math.max(0, Math.min(offset, text.length));
  return boundaryAtOrBefore(graphemeBoundaries(text), clamped);
}

/**
 * 空输入时有意不显示任何占位文本：终端模拟器
 * 会在物理光标处绘制 IME 预编辑内容（拼音），而应用会将物理光标停在
 * 插入符所在单元格；在输入法组合期间应用收不到
 * 输入事件（Windows Terminal 在 TSF 组合期间
 * 会抑制按键事件）——因此它永远无法及时隐藏占位文本。空输入时保持该行
 * 为空白，才能保证预编辑内容没有可覆盖的对象。
 */

/** 可见视口开始滚动前的最大输入行数；输入框保持
 *  稳定高度。 */
const MAX_VISIBLE_LINES = 5;

/**
 * 展开编辑器文本区周围的固定外框行：圆角边框
 * （上+下）、标题行、状态行和按钮行。
 * 编辑器视口获得 `terminalRows - this` 行。
 */
const EDITOR_CHROME_ROWS = 5;

/**
 * 双击自检测窗口：两次点击间隔在此毫秒数内且
 * 彼此相差不超过一个单元格（任一轴）即视为双击，
 * 并选择指针下的词。拖拽协议会在拖拽目标内的每次按压时
 * 重置 ink 的多击链（值框携带 onDragStart），
 * 因此提示输入框自行检测双击。
 */
const DOUBLE_CLICK_MS = 500;

/**
 * 供 Chat 全局按键规则和外部草稿操作使用的实时编辑器句柄。
 * Chat 先监听，因此委托的编辑操作仍归其状态所有者处理。
 * 每次提交后填充；未挂载或挂起时为 null。
 */
export interface PromptController {
  hasText(): boolean;
  /** 草稿文本，供不得丢失它的调用方使用（见 {@link PromptDraftCache}）。 */
  text(): string;
  /** 当前由能力支持的草稿图片，按 token 顺序，不做读取。 */
  previewImages?(): readonly { image: TranscriptImage; title: string }[];
  clear(): void;
  /**
   * 在输入末尾追加 `text`（外部注入通道；见
   * view/inject-channel.ts）。与 `fillText` 替换整个值不同，
   * 这里是累积，使重复的编辑器发送构建成一条提示。返回结果值。
   */
  append(text: string): string;
  /**
   * 将活动鼠标选区复制到系统剪贴板（OSC 52 +
   * 原生回退）并保留选区以便继续编辑。当存在选区并消费了
   * 该按键时返回 true；Chat 的 Ctrl+C
   * 分支会先调用它，再执行清除/退出语义。
   */
  consumeSelectionCopy(): boolean;
  /** 在 Chat 的回合中断之前，先消费本地遮罩层/编辑器的 Esc。 */
  consumeEscape(): boolean;
  /** 切换 vim 编辑模式（`/vim`）；返回新状态（true = 开启）。 */
  toggleVim(): boolean;
  /** vim 模式开启（任一子模式）时为 true。此时 Esc 归 vim 所有——
   *  Chat 工作 turn 的 Esc 中断在两个子模式中都必须让位。 */
  vimActive(): boolean;
}

/** 提供商行以及它们所回答的 `@` 查询（tuiMentions）。 */
interface ProvidedMatches {
  readonly query: string;
  readonly items: readonly ProvidedMentionCandidate[];
}

const NO_PROVIDED_MATCHES: ProvidedMatches = Object.freeze({ query: '', items: [] });

/**
 * 由所有者持有的输入框草稿槽位，使卸载提示框的屏幕
 * （Chat 中每个提前返回）不会丢弃用户已输入的内容。
 *
 * 输入框在卸载时写入一份完整快照，并在返回时消费它；
 * 其形态与理由位于 `promptDraftCache.ts`。
 */
interface PromptInputProps {
  channel: Channel;
  /**
   * 插件的 `@` 补全提供者（tuiMentions 宿主外观）。缺失或
   * 为空时，`@` 弹窗逐字节就是工作区文件列表。
   */
  mentionProviders?: Pick<TuiMentionHost, 'size' | 'complete'>;
  /** 当另一个 prompt-slot 面板拥有 UI 时，保持草稿挂载。 */
  suspended?: boolean;
  /**
   * 原生终端光标（IME 预编辑/读屏锚点）的让位：侧栏持有键盘焦点时传
   * false——主输入框停驻硬件光标会让输入法的临时拼音浮在主聊天框，即使
   * 按键已经路由进面板。聚焦的面板自己的输入组件（如 btw 的 composer）
   * 会接管声明。默认 true（无侧栏/焦点在聊天时行为不变）。
   */
  cursorParking?: boolean;
  /**
   * 由所有者持有的未发送草稿槽位。
   *
   * 提示输入框在本地状态中持有文本，而有多个屏幕会替换
   * 对话（会话屏幕、会话树、设置、任务和
   * 子 agent 面板、轨迹场景）——这些提前返回会卸载
   * 本组件，并会把写到一半的提示词一起带走。Chat 持有该
   * 槽位，因此文本、光标及其图片绑定都能熬过那次卸载，
   * 并在编辑器回来时一并恢复。所有者还会在会话
   * 变更时丢弃它，因此草稿绝不会泄漏到其他对话中。
   *
   * 渲染时不写入任何内容：提交时赋值会在
   * 恢复 effect 读取槽位之前运行，并用
   * 空的首值覆盖草稿。
   */
  draftCache?: PromptDraftCache;
  /**
   * 输入可以接收按键：草稿接管已运行且上方监听器已
   * 生效。在挂载时若已处于未挂起状态则触发，并在
   * `suspended` 解除时再次触发——重放屏幕切换期间捕获的按键的调用方
   * 必须在此之前保持队列，因为在挂起状态下发出的重放
   * 会被 `isActive: !suspended` 丢弃，且没有剩余机制重试。
   */
  onInputReady?: () => void;
  /** `?` 帮助菜单是否打开（状态位于 Chat 屏幕中）。 */
  helpOpen: boolean;
  onToggleHelp(): void;
  /**
   * 以原始参数文本执行斜杠命令（内置或插件注册的）；
   * 当输入应发送给模型时返回 false。
   */
  onRunCommand(
    name: string,
    rawInput: string,
    images: readonly ComposerImageRef[],
  ): boolean | Promise<boolean>;
  /** 消息选择模式（Shift+↑）：激活时输入忽略按键。 */
  selectionActive: boolean;
  /**
   * 来自 ctrl+r 历史对话框的外部填充：当此 prop 变为
   * 非 null 字符串时，输入框替换其值并将光标移到
   * 末尾。消费后调用方通过 onFillConsumed 清除它。
   */
  fillText?: string | null;
  onFillConsumed?(): void;
  /** 输入为空时双击 Esc：打开回退选择器。 */
  onRewindRequest?(): void;
  /**
   * 在空提示上按 ← 打开会话管理器。MOSS 会先将
   * 会话转入后台；其他后端保持其挂载。有文本时，← 移动光标。
   */
  onBackgroundRequest?(): void;
  /**
   * 从输入行开头的 `⌂` 入口打开会话屏幕（`/resume`、
   * `/agentview` 和 `/home` 共享的屏幕）。
   *
   * 有意设为可选：仅当提供此函数时才渲染该入口，因此
   * 未挂载会话屏幕的宿主——以及固定此行列预算的布局
   * 回归测试——会保持与之前完全相同的
   * 行。
   */
  onOpenSessions?(): void;
  /**
   * 当前后端的**短品牌名**：只用在「这条命令当前后端不支持」的提示里。
   *
   * 不复用 `channel.backendCapabilities.backendLabel` 时由 Chat 透传；缺席 =
   * 退回原样 backendId（不猜品牌名）。
   */
  backendLabel?: string;
  /**
   * 等待用户的后台会话（代理视图中的“需要输入”行，
   * 不含本会话）；提供时提示页脚显示
   * “← N agents”提示（undefined 时隐藏）。
   */
  backgroundAgentsNeedingInput?: number;
  /** 每次渲染都填充实时控制器（见 PromptController）。 */
  controllerRef?: React.RefObject<PromptController | null>;
  /**
   * 插入符所在的暂存图像——位于 token 开头、整个
   * token 反显的位置——离开后为 undefined；每当其变化时上报（`'caret'`），
   * 并且每次点击 token 时再次上报（`'click'`，即使未变化），
   * 以便调用方重新显示用户关闭的预览。`title` 是
   * 不带方括号的 token（`Image #2`）。在
   * 提示词被挂起期间以及卸载时上报为 undefined。
   */
  onCaretImage?(
    image: TranscriptImage | undefined,
    title: string | undefined,
    reason: 'caret' | 'click',
  ): void;
  /**
   * 当调用方显示光标驱动的预览时为 true。此时 Esc 在帮助之后、
   * 普通编辑之前交给 `onDismissCaretPreview`（即
   * “关闭图像预览”这一级）。Chat 可通过提示
   * 控制器委托；在光标预览下提示仍保持激活。
   */
  caretPreviewOpen?: boolean;
  onDismissCaretPreview?(): void;
  /**
   * 草稿撤销 700ms 空闲合并的时钟接缝。默认为
   * `Date.now`；回归测试夹具传入手动推进的时钟，以便在不实际等待
   * （可能不稳定）的情况下验证空闲规则。
   */
  now?: () => number;
}

/**
 * 单个逻辑行的字素换行：行溢出时在最后一个空格处
 * 断行；放不下的单词强制换行；绝不拆分裂簇
 * （ZWJ emoji、组合序列、CJK 宽单元格保持完整）。
 */
function wrapLineRows(line: string, width: number): Array<{ start: number; end: number }> {
  if (line === '') return [{ start: 0, end: 0 }];
  const rows: Array<{ start: number; end: number }> = [];
  const segmenter = getGraphemeSegmenter();
  // `[Image #N]` 内部的空格不是换行机会：该 token 是
  // 屏幕上的一个整体（其光标簇和 chip 样式都跨越它），因此它
  // 整体换行，像一个词。
  const unbreakable = imageTokenSpans(line);
  let rowStart = 0;
  let currentWidth = 0;
  let offset = 0;
  let lastBreak = -1;
  for (const { segment } of segmenter.segment(line)) {
    const w = stringWidth(segment);
    while (currentWidth + w > width && offset > rowStart) {
      if (lastBreak > rowStart) {
        rows.push({ start: rowStart, end: lastBreak });
        rowStart = lastBreak;
        currentWidth = stringWidth(line.slice(rowStart, offset));
        lastBreak = -1;
      } else {
        rows.push({ start: rowStart, end: offset });
        rowStart = offset;
        currentWidth = 0;
        lastBreak = -1;
      }
    }
    currentWidth += w;
    offset += segment.length;
    if (segment === ' ' && imageTokenAround(unbreakable, offset) === undefined) lastBreak = offset;
  }
  rows.push({ start: rowStart, end: offset });
  return rows;
}

/** 通过 {@link wrapLineRows} 将文本换行到 `width` 列（遵循换行符）。 */
function wrapToWidth(text: string, width: number): string[] {
  return text
    .split('\n')
    .flatMap((line) => wrapLineRows(line, width).map((r) => line.slice(r.start, r.end)));
}

/**
 * 在 `text` 的换行布局中定位 `offset`。使用完整换行——
 * 而非前缀——因此被携带单词内的光标能映射到显示的
 * 行。在换行连接处，光标停留在前一行（空格之后）。
 */
function caretInText(
  text: string,
  width: number,
  offset: number,
): { line: number; charCol: number; visualCol: number } {
  let line = 0;
  let lineBase = 0;
  let last = { line: 0, charCol: 0, visualCol: 0 };
  for (const logical of text.split('\n')) {
    for (const r of wrapLineRows(logical, width)) {
      const start = lineBase + r.start;
      const charCol = Math.max(0, offset - start);
      last = {
        line,
        charCol,
        visualCol: stringWidth(logical.slice(r.start, r.start + charCol)),
      };
      if (offset <= lineBase + r.end) return last;
      line++;
    }
    lineBase += logical.length + 1;
  }
  return last;
}

/**
 * {@link wrapToWidth} 的逆操作：将点击位置（视觉行索引 +
 * 视觉列）映射回原始文本中的 UTF-16 偏移。使用
 * 相同的 {@link wrapLineRows} 行边界，因此每个视觉行的起始
 * 偏移都精确已知。在点击的行内，插入符会吸附到
 * 最接近点击位置的边界：如果字素的中点位于点击列
 * 之后，插入符放在它之前，否则放在它之后。
 */
function clickToCursorOffset(
  text: string,
  width: number,
  visualLine: number,
  visualCol: number,
  snapWithin: 'nearest' | 'grapheme-start' = 'nearest',
): number {
  const segmenter = getGraphemeSegmenter();
  let row = 0;
  let lineBase = 0;
  for (const line of text.split('\n')) {
    for (const r of wrapLineRows(line, width)) {
      if (row === visualLine) {
        let currentWidth = 0;
        let local = 0;
        for (const { segment } of segmenter.segment(line.slice(r.start, r.end))) {
          const w = stringWidth(segment);
          // 光标定位使用最近的边缘。双击选择
          // 而需要单元格下的字素：在……的第二个单元格上
          // CJK/emoji 字形，最近边缘会指向字形之后（且
          // 最终字形将什么都选不中）。
          if (snapWithin === 'grapheme-start' && currentWidth + w > visualCol) {
            return lineBase + r.start + local;
          }
          if (currentWidth + w / 2 > visualCol) return lineBase + r.start + local;
          if (currentWidth + w > visualCol) return lineBase + r.start + local + segment.length;
          currentWidth += w;
          local += segment.length;
        }
        return lineBase + r.end;
      }
      row++;
    }
    lineBase += line.length + 1;
  }
  return lineBase;
}

/**
 * 每个视觉行的偏移区间 [start, end)，使用与 `wrapToWidth` 相同的
 * {@link wrapLineRows} 边界。选区高亮将每一行与这些区间求交，
 * 使偏移与渲染行字符串一一对应。
 */
function visualLineRanges(text: string, width: number): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  let lineBase = 0;
  for (const line of text.split('\n')) {
    for (const r of wrapLineRows(line, width)) ranges.push([lineBase + r.start, lineBase + r.end]);
    lineBase += line.length + 1;
  }
  return ranges;
}

/** 双击选择所用的单词字符：字母（任意文字系统）、
 *  数字，以及终端模拟器默认视为单词组成部分的标点集合
 *  （`/usr/bin/bash` 会整体选中——iTerm2 默认行为）。 */
const WORD_CHAR = /[\p{L}\p{N}_/.\-+~\\]/u;

/** 双击词语扩展的字符类别：空白、单词字符、
 *  其他一切（标点/符号）。同类字素
 *  连续段即一个词。 */
function selectionCharClass(c: string): 0 | 1 | 2 {
  if (c === '' || /\s/.test(c)) return 0;
  if (WORD_CHAR.test(c)) return 1;
  return 2;
}

/**
 * 在 [lo, hi) 内围绕 `offset` 做单词选择：在与被点击字符同类的字素簇
 * 上向左右扩展（终端双击语义——连续的标点作为一个整体选中）。
 * 当 offset 位于范围末尾（无可选内容）时返回 null。
 */
function wordSelectionAt(
  text: string,
  offset: number,
  lo: number,
  hi: number,
): { start: number; end: number } | null {
  if (offset < lo || offset >= hi) return null;
  const bounds = graphemeBoundaries(text.slice(lo, hi)).map((b) => b + lo);
  let i = 0;
  while (i < bounds.length - 1 && bounds[i + 1]! <= offset) i++;
  const clusterAt = (index: number): string => text.slice(bounds[index]!, bounds[index + 1]!);
  const cls = selectionCharClass(clusterAt(i));
  let a = i;
  while (a > 0 && selectionCharClass(clusterAt(a - 1)) === cls) a--;
  let b = i;
  while (b < bounds.length - 2 && selectionCharClass(clusterAt(b + 1)) === cls) b++;
  return { start: bounds[a]!, end: bounds[b + 1]! };
}

export function PromptInput({
  channel,
  mentionProviders,
  suspended = false,
  cursorParking = true,
  draftCache,
  onInputReady,
  helpOpen,
  onToggleHelp,
  onRunCommand,
  selectionActive,
  fillText,
  onFillConsumed,
  onRewindRequest,
  onBackgroundRequest,
  onOpenSessions,
  backendLabel,
  backgroundAgentsNeedingInput,
  controllerRef,
  onCaretImage,
  caretPreviewOpen = false,
  onDismissCaretPreview,
  now = Date.now,
}: PromptInputProps) {
  const [themeName] = useTheme();
  const nativeCursor = useNativeCursor();
  /**
   * 用于静态快照和原子图片 token 焦点的绘制光标填充。
   * 普通 TTY 编辑使用终端自身的光标。旧版调色板
   * 可能省略 `cursor`；将该情况归一化为反显回退。
   */
  const cursorTheme = getTheme(themeName);
  const cursorColor = cursorTheme.cursor ?? '';
  const cursorGlyph = cursorGlyphColor(cursorTheme);
  // 用于 OSC 52 剪贴板写入（选区复制）的原始 stdout 写入器——必须
  // 绕过帧管线；在未挂载 Ink App 之外为 null。
  const writeRaw = React.useContext(TerminalWriteContext);
  // 输入组件在本地状态中持有文本，因此它初始为空，并采用
  // 所有者在下方的挂载期副作用中存储的任何草稿。读取
  // 在此初始化器中存储看似等价，实则不然：非空的
  // 首帧会使 `repro-resume-position` 变红——恢复会话会停在
  // transcript 位于历史中间，而不是将其固定到最新消息。
  // 挂载后再采用可让首帧与全新的输入组件保持一致
  // 同时仍交回草稿。
  const [value, setValue] = React.useState('');
  const [cursor, setCursor] = React.useState(0);
  /**
   * 挂载后一次性接管所有者的草稿。
   *
   * 这里正是屏幕切换归还草稿的地方：该槽位的生命周期长于本
   * 组件，因此重新挂载会拾起用户已写的内容——文本、光标、
   * 可见 `[Image #N]` token 背后的图片绑定，以及围绕它们的编辑
   * 状态（折叠芯片、全屏编辑器、vim 模式）。
   *
   * 它刻意作为 effect 运行，而非作为 `useState` 初始值。
   * 若编辑器的第一帧就非空，会移动转录恢复后的滚动位置
   * （`repro-resume-position`）；在首次提交后再接管
   * 能使该帧与全新编辑器完全一致。该槽位
   * 在此被消费，且编辑器挂载期间从不写入它，
   * 因此空的首值不会在读取草稿前将其覆盖。
   */
  const adoptDraft = React.useRef(true);
  React.useEffect(() => {
    if (draftCache === undefined || !adoptDraft.current) return;
    adoptDraft.current = false;
    const snapshot = draftCache.current;
    draftCache.current = null;
    if (
      !isUsableDraftSnapshot(snapshot, String(channel.agentId), resolveBindingGeneration(channel))
    )
      return;
    const text = snapshot.value;
    // 携带的编辑状态，在文本之前恢复：胶囊、
    // 全屏编辑器和 vim 模式/子模式随草稿一起恢复——
    // 即使没有文本它们也会回来，因为它们是模式而非
    // 内容。折叠范围靠 CAPTURE 不变量保证安全，而非靠
    // 恢复顺序：快照的块一旦设置，始终位于
    // 快照自身的文本内（setInput 原子地保留或丢弃它），并且在
    // 挂载时 caret 为 0，因此 updateFoldBlock 的光标拖拽钳制不会触发
    // 于此。它们周围的瞬态状态——编辑器滚动、vim 撤销栈、
    // 选择 —— 不会回来。
    updateFoldBlock(snapshot.foldBlock);
    expandedRef.current = snapshot.expanded;
    setExpanded(snapshot.expanded);
    vimEnabledRef.current = snapshot.vimEnabled;
    setVimEnabled(snapshot.vimEnabled);
    vimInsertRef.current = snapshot.vimInsert;
    setVimInsert(snapshot.vimInsert);
    if (text === '') return;
    const restoredCursor = normalizeCursorOffset(text, snapshot.cursor);
    replaceDraftImages(
      filterLiveImageBindings(
        snapshot.images,
        (stageId) => channel.hasStagedImage?.(stageId) === true,
      ).map(([token, stageId]) => ({ token, stageId })),
    );
    valueRef.current = text;
    cursorRef.current = restoredCursor;
    setValue(text);
    setCursor(restoredCursor);
  }, [draftCache]);
  /**
   * 鼠标文本选区：`value` 中的 UTF-16 偏移 [start, end)，对齐到
   * 字素边界，start ≤ end。null = 无选区。由
   * 拖拽、Shift+点击扩展和双击选词创建；由
   * Backspace/Delete/输入消耗；Esc 清除选区而不改动文本。
   * 存在折叠块时，范围始终位于头部或尾部之内
   * （绝不会跨越标签行——每次写入时都会钳制）。
   */
  const [selection, setSelection] = React.useState<{ start: number; end: number } | null>(null);
  const selectionRef = React.useRef<{ start: number; end: number } | null>(null);
  /** 进行中的拖拽手势的锚点偏移（由 dragstart 设置）。 */
  const dragAnchorRef = React.useRef<number | null>(null);
  /** 双击自检测：上次点击的时间戳/屏幕单元格。 */
  const lastClickAtRef = React.useRef(0);
  const lastClickColRef = React.useRef(-1);
  const lastClickRowRef = React.useRef(-1);
  /**
   * vim 编辑模式（`/vim` 切换）：开启时，Esc 会将提示切换到
   * 其 NORMAL 子模式，其中裸键是 vim 键而非文本，
   * i/a/o（……）返回 INSERT。在插入模式下启用，使切换
   * 无缝；该模式是会话作用域的（不持久化）。
   */
  const [vimEnabled, setVimEnabled] = React.useState(false);
  /** 插入子模式（false = vim NORMAL）。 */
  const [vimInsert, setVimInsert] = React.useState(true);
  const vimEnabledRef = React.useRef(false);
  const vimInsertRef = React.useRef(true);
  vimEnabledRef.current = vimEnabled;
  vimInsertRef.current = vimInsert;
  /**
   * 草稿作用域的撤销栈（词级 `Ctrl+Z`）。这是草稿自身的历史：
   * 提交、召回或切换会话都会结束它。条目与草稿一样持有图像绑定，
   * 因此丢弃条目时必须释放仅由它维持的能力。
   */
  const draftUndoRef = React.useRef<DraftUndoEntry[]>([]);
  /**
   * Vim NORMAL 模式的撤销栈（vim 的 `u`），特意与
   * `draftUndoRef` 分开：统一两种事务模型是用户可见的 vim
   * 行为变更，不在本次改动范围内。切换 `/vim` 会清空
   * 此栈 —— 之后重新启用时，绝不能 `u` 回到 vim 关闭期间
   * 所做编辑之前。
   */
  const vimUndoRef = React.useRef<VimUndoEntry[]>([]);
  /** 待处理的 vim 操作符：已按下 `d`，等待第二个键。 */
  const vimPendingRef = React.useRef<'' | 'd'>('');
  /**
   * 折叠块：`value` 中渲染为单行胶囊的 [start, end) 区间，其周围的文本
   * 仍完全可编辑。由大段粘贴创建；只有显式展开（点击胶囊/卡片、按 Esc）
   * 或删除才会移除它——输入绝不会展开该块。
   */
  const [foldBlock, setFoldBlock] = React.useState<{ start: number; end: number } | null>(null);
  /** 批量按键、控制器清除和鼠标拖拽使用的同步镜像。 */
  const foldBlockRef = React.useRef<{ start: number; end: number } | null>(null);
  /**
   * 全屏草稿编辑器（`expandEditor`，默认 Ctrl+Shift+E，或
   * 输入行末尾的 ✎ 提示）。展开时，相同的
   * 编辑状态渲染到 PromptEditorLayer 覆盖层（每次渲染通过
   * setPromptEditorNode 发布）：Enter 插入换行，Ctrl+Enter
   * 提交，Esc 收起。绕过折叠芯片（显示完整文本）。
   */
  const [expanded, setExpanded] = React.useState(false);
  const expandedRef = React.useRef(false);
  /** 展开视口的第一可见行（渲染期间与光标跟随
   *  合并；滚轮事件推进它并触发重渲染）。 */
  const expandedScrollRef = React.useRef(0);
  /**
   * 自由滚动锁存：滚轮浏览可将视口停在任意位置；
   * 锁存置位期间跳过光标跟随合并，下一次真正的光标移动
   * （输入、方向键、点击）会重新启用跟随（GUI 编辑器语义）。
   */
  const editorFreeScrollRef = React.useRef(false);
  const prevCaretLineRef = React.useRef(-1);
  const [, setExpandedTick] = React.useState(0);
  const prevExpandedRef = React.useRef(false);
  /**
   * 功能开关（设置项 `moss-tui.expandEditor`，默认开启；没有该字段的
   * 模拟通道也视为开启）。关闭时隐藏 ✎
   * 交互提示并拒绝快捷键——编辑器无法打开。
   */
  const expandEnabled = channel.expandEditor !== false;
  /** useInput 滚轮分支的最新展开视口指标。 */
  const editorViewportRef = React.useRef<{ maxRows: number; total: number } | null>(null);
  /** 输入行中 ⤢/✎ 展开提示的悬停状态。 */
  const [expandHovered, setExpandHovered] = React.useState(false);
  /** 行首 ⌂ 会话列表入口的悬停状态。 */
  const [homeHovered, setHomeHovered] = React.useState(false);
  /** 指针位于输入框上（驱动悬停窥视卡片）。 */
  const [hovered, setHovered] = React.useState(false);
  /** 停靠队列选择器的高亮行（null = 未激活；
   *  索引遍历 `channel.pending` 的停靠子集，最旧在前）。
   *  ref 为其镜像，供延迟的 consumeEscape 控制器闭包使用。 */
  const [dockSelected, setDockSelectedState] = React.useState<number | null>(null);
  const dockSelectedRef = React.useRef<number | null>(null);
  const setDockSelected = (index: number | null): void => {
    dockSelectedRef.current = index;
    setDockSelectedState(index);
  };
  /** 120ms 宽限，使指针从芯片跨过输入边框行
   *  移到预览卡片上时卡片永不闪烁。 */
  const hoverLeaveTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const hoverEnter = React.useCallback(() => {
    if (hoverLeaveTimerRef.current) {
      clearTimeout(hoverLeaveTimerRef.current);
      hoverLeaveTimerRef.current = null;
    }
    setHovered(true);
  }, []);
  const hoverLeave = React.useCallback(() => {
    if (hoverLeaveTimerRef.current) clearTimeout(hoverLeaveTimerRef.current);
    hoverLeaveTimerRef.current = setTimeout(() => setHovered(false), 120);
  }, []);
  const valueRef = React.useRef(value);
  const cursorRef = React.useRef(cursor);
  const history = React.useRef<PromptHistoryEntry[]>([]);
  const historyIndex = React.useRef(-1);
  const historyDraft = React.useRef<PromptHistoryEntry>({ text: '', images: [] });
  /** 持久化历史按需读取，每次挂载与每个项目只读一次：
   * 记录它为其播种的规范化项目键，使切换工作区会重新播种
   * （见 seedHistory），而指向同一目录的不同拼写路径不会。
   * `null` = 从未播种；`''` = 在没有工作区的情况下播种。 */
  const historySeededProject = React.useRef<string | null>(null);
  /** 可见的 `[Image #N]` 标签仅用于展示；此附属数据携带
   * 当前草稿的不可复用能力。在没有此映射的情况下恢复的历史/回退文本
   * 绝不会意外绑定到之后的图片。 */
  const draftImagesRef = React.useRef(new Map<string, string>());
  const draftImagesGenerationRef = React.useRef(channel.stagedImageGeneration?.() ?? 0);
  /** 会话代际（generation）界定一份代理 transcript；修订号（revision）界定
   * 该会话内的一份逻辑 composer 草稿。普通输入有意保持修订号不变，
   * 以便异步粘贴落在当前光标处；而任何整份草稿替换都会使旧的续接失效。 */
  const draftRevisionRef = React.useRef(0);
  /** 与 draftRevision（仅整份草稿替换时递增）不同，它在
   * 每次文本变更时递增，使异步命令绝不会清除一个已被
   * 改掉后又改回相同字节的草稿。 */
  const inputEditSequenceRef = React.useRef(0);
  /** 同一时间一个注册表命令只能拥有一个草稿。在准入期间保持
   * 草稿可见不得导致第二次 Enter 将其分发两次。 */
  const pendingCommandRef = React.useRef<{
    readonly token: symbol;
    readonly generation: number;
    readonly revision: number;
    readonly editSequence: number;
  } | null>(null);
  const nextImageNumberRef = React.useRef(1);
  /** 串行化同一草稿中开始的图片暂存，使连续的终端
   * 拖放保持输入顺序，即使存储乱序完成。新的
   * 逻辑草稿获得全新链条，绝不等待旧会话的 I/O。 */
  const imageStageChainRef = React.useRef<Promise<void>>(Promise.resolve());
  const advanceDraftRevision = (): void => {
    draftRevisionRef.current += 1;
    imageStageChainRef.current = Promise.resolve();
  };
  const detachDraftImages = (): void => {
    advanceDraftRevision();
    draftImagesRef.current.clear();
    clearDraftUndo();
    clearVimUndo();
  };
  const stageIdIsRetained = (stageId: string): boolean => {
    for (const current of draftImagesRef.current.values()) {
      if (current === stageId) return true;
    }
    return (
      draftUndoRef.current.some((entry) =>
        entry.images.some((image) => image.stageId === stageId),
      ) ||
      vimUndoRef.current.some((entry) => entry.images.some((image) => image.stageId === stageId)) ||
      history.current.some((entry) => entry.images.some((image) => image.stageId === stageId)) ||
      historyDraft.current.images.some((image) => image.stageId === stageId) ||
      channel.pending.some(
        (item) => item.images?.some((image) => image.stageId === stageId) === true,
      )
    );
  };
  const discardUnretainedImages = (stageIds: Iterable<string>): void => {
    for (const stageId of new Set(stageIds)) {
      if (!stageIdIsRetained(stageId)) channel.discardStagedImage(stageId);
    }
  };
  const clearDraftUndo = (): void => {
    const previous = draftUndoRef.current;
    draftUndoRef.current = [];
    discardUnretainedImages(
      previous.flatMap((entry) => entry.images.map((image) => image.stageId)),
    );
  };
  const clearVimUndo = (): void => {
    const previous = vimUndoRef.current;
    vimUndoRef.current = [];
    discardUnretainedImages(
      previous.flatMap((entry) => entry.images.map((image) => image.stageId)),
    );
  };
  /** 推进一步并执行深度/字符数防护。 */
  const pushDraftUndo = (
    snapshot: Omit<DraftUndoEntry, 'atMs' | 'caretAfter' | 'kind' | 'deleteRun'>,
    kind: DraftUndoEntry['kind'],
    caretAfter: number | null,
    deleteRun: DraftUndoEntry['deleteRun'] = null,
  ): void => {
    draftUndoRef.current.push({ ...snapshot, atMs: now(), caretAfter, kind, deleteRun });
    const dropped: DraftUndoEntry[] = [];
    while (draftUndoRef.current.length > UNDO_LIMIT) dropped.push(draftUndoRef.current.shift()!);
    let chars = draftUndoRef.current.reduce((total, entry) => total + entry.text.length, 0);
    while (chars > UNDO_MAX_CHARS && draftUndoRef.current.length > 1) {
      const oldest = draftUndoRef.current.shift()!;
      chars -= oldest.text.length;
      dropped.push(oldest);
    }
    if (dropped.length > 0) {
      discardUnretainedImages(
        dropped.flatMap((entry) => entry.images.map((image) => image.stageId)),
      );
    }
  };
  /**
   * 记录一次真实的文本变更。当方向、光标连续性、空闲窗口
   * 和词规则都一致时，`group` 将其并入当前步骤；
   * `step` 总是开启一个封闭步骤。携带多个字符的块按
   * 变更逐个判定，绝不按每次 stdin 读取判定。
   */
  const recordDraftEdit = (
    prev: string,
    prevCursor: number,
    block: DraftUndoEntry['block'],
    next: string,
    nextCursor: number,
    mode: 'group' | 'step',
  ): void => {
    const span = diffSpan(prev, next, prevCursor, nextCursor);
    // Backspace 删除光标之前的字符；Delete 删除
    // 一个就在其上。两个方向锚定方式不同，因此它们的连续段必须
    // 绝不彼此折叠。
    const backward = span.start < prevCursor;
    const kind: DraftUndoEntry['kind'] =
      span.inserted.length > 0 ? 'insert' : backward ? 'deleteBackward' : 'deleteForward';
    const removed = prev.length - next.length;
    const caretAfter = nextCursor;
    if (mode === 'group') {
      const last = draftUndoRef.current[draftUndoRef.current.length - 1];
      // 连续性：此编辑必须从上一次编辑结束处开始。一次插入
      // 从光标处开始；Backspace 消耗其之前的字符，因此
      // 编辑前光标是它的起点——在那里比较 `span.start` 会
      // 使每次重复退格各自成为一步。
      const editStart = kind === 'insert' ? span.start : prevCursor;
      if (
        last !== undefined &&
        last.caretAfter !== null &&
        last.kind === kind &&
        last.caretAfter === editStart &&
        now() - last.atMs <= UNDO_IDLE_MS &&
        // 插入在接缝不是边界时会扩展单词；一个
        // 只要删除仍停留在其起始所在的单词内，就会继续。
        // 删除时故意不询问边界问题：在
        // 接缝，`isDraftWordBoundary(prev, span.start)` 读取被移除的
        // 字符的左侧邻居，这会提前一次按键停止该连续删除
        // 在单词左边缘和文本头部（并且会错误拆分
        // 重新分段的 CJK 后缀）。
        (kind === 'insert'
          ? !isDraftWordBoundary(next, span.start)
          : extendDeleteRun(last, backward, removed))
      ) {
        last.atMs = now();
        last.caretAfter = caretAfter;
        return;
      }
    }
    pushDraftUndo(
      { text: prev, cursor: prevCursor, images: imageRefsFor(prev), block },
      kind,
      mode === 'group' ? caretAfter : null,
      // 封存的步骤从不分组，因此只有可分组删除需要（且
      // 付出代价的）词间隔。
      mode === 'group' && kind !== 'insert' ? startDeleteRun(prev, span.start, removed) : null,
    );
  };
  /**
   * 清空草稿同时保留一个撤销步骤，使 `Ctrl+Z` 能带回
   * 整份草稿（文本、光标、图像和折叠块）。快照在
   * 图像被释放之前拍摄：之后能力就已消失，
   * 恢复的 `[Image #N]` token 将失效。
   */
  const clearDraftUndoably = (): void => {
    syncImageGeneration();
    // 已经为空的草稿没有可恢复的内容：压入快照
    // 在那里会浪费下一次 Ctrl+Z（并隐藏更早的真实步骤）。
    if (valueRef.current !== '') {
      pushDraftUndo(
        {
          text: valueRef.current,
          cursor: cursorRef.current,
          images: imageRefsFor(valueRef.current),
          block: foldBlockRef.current,
        },
        'clear',
        null,
      );
    }
    discardDraftImages({ keepUndo: true });
    setInput('', 0, 'silent');
    setSelectedCommand(0);
    setFileSelected(0);
  };
  const discardDraftImages = (options?: { keepUndo?: boolean }): void => {
    advanceDraftRevision();
    const stageIds = [...draftImagesRef.current.values()];
    // 草稿栈可能被保留，以便 Ctrl+Z 可以撤销清除；vim 栈
    // 在整个草稿替换中绝不会被 `u` 恢复。
    if (options?.keepUndo !== true) clearDraftUndo();
    clearVimUndo();
    draftImagesRef.current.clear();
    discardUnretainedImages(stageIds);
  };
  const replaceDraftImages = (images: readonly ComposerImageRef[]): void => {
    const previous = [...draftImagesRef.current.values()];
    draftImagesRef.current.clear();
    for (const ref of images) {
      if (channel.hasStagedImage?.(ref.stageId) === true) {
        draftImagesRef.current.set(ref.token, ref.stageId);
      }
    }
    discardUnretainedImages(previous);
  };
  const syncImageGeneration = (): number => {
    const generation = channel.stagedImageGeneration?.() ?? 0;
    if (draftImagesGenerationRef.current !== generation) {
      // 通道已清除每个旧代能力。
      // 只分离 UI sidecar；调用 discard 会多余。
      draftUndoRef.current = [];
      vimUndoRef.current = [];
      detachDraftImages();
      draftImagesGenerationRef.current = generation;
      // 展示编号是会话局部的，就像旧的通道自有
      // 序列。保留草稿中仍可见的任何过期 token 都
      // 被 bindStagedImage 跳过，因此重置无法重新创建别名。
      nextImageNumberRef.current = 1;
    }
    return generation;
  };
  const captureDraftImageLease = (): DraftImageLease => ({
    generation: syncImageGeneration(),
    revision: draftRevisionRef.current,
  });
  const draftImageLeaseIsCurrent = (lease: DraftImageLease): boolean =>
    syncImageGeneration() === lease.generation && draftRevisionRef.current === lease.revision;
  // 通道在每次会话替换时发出。在……期间清除边车
  // 该次渲染，同时保持用户可见草稿不变；任何原始
  // token 变为显式的过期占位符，而不是别名。
  syncImageGeneration();
  valueRef.current = value;
  cursorRef.current = cursor;
  // 此处不会写入所有者的草稿槽——参见卸载
  // 下方的交接。提交时写入会在恢复 effect 之前运行
  // 已占用该槽位，因此输入区自身的初始（空）值会
  // 擦除它刚刚为此取回的草稿。
  // 发布实时控制器。`hasText()` 读取 ref，而不是渲染期的
  // 闭包：在被动 effect 中恢复的草稿（启动台交接
  // 从那里重放其按键）已位于 `valueRef` 中，而此门面
  // 仍携带空的第一个值。
  // 提示槽位面板会在同一 commit 撤回句柄：外部
  // 注入在等待时不得追加/提交隐藏的命令草稿
  // 等待决定。clear() 与双击 Esc 清除一致。
  React.useLayoutEffect(() => {
    if (!controllerRef) return;
    if (suspended) {
      controllerRef.current = null;
      return;
    }
    controllerRef.current = {
      hasText: () => valueRef.current.length > 0,
      text: () => valueRef.current,
      previewImages: () =>
        composerImageRefsForText(valueRef.current, draftImagesRef.current).flatMap((ref) => {
          const image = channel.stagedImage(ref.stageId);
          return image === undefined ? [] : [{ image, title: ref.token.slice(1, -1) }];
        }),
      clear: () => {
        if (valueRef.current !== '') inputEditSequenceRef.current += 1;
        valueRef.current = '';
        cursorRef.current = 0;
        selectionRef.current = null;
        discardDraftImages();
        foldBlockRef.current = null;
        dragAnchorRef.current = null;
        lastClickAtRef.current = 0;
        lastClickColRef.current = -1;
        lastClickRowRef.current = -1;
        // Chat 的空闲 Ctrl+C 清除也会撤回全屏编辑器——
        // 它正在编辑的草稿已不存在，遮罩不得滞留。
        expandedRef.current = false;
        setSelection(null);
        setFoldBlock(null);
        setExpanded(false);
        setValue('');
        setCursor(0);
      },
      append: (text: string) => {
        const previous = valueRef.current;
        const next = sanitizeEditableText(previous + text);
        if (next !== previous) inputEditSequenceRef.current += 1;
        // 外部注入是新的草稿基线。它绕过 setInput，
        // 因此栈仍会描述注入前的文本：一次 Ctrl+Z
        // 随后会连同……的输入一起擦除注入的文本
        // 拼接（注入不是对用户所写草稿的编辑）。
        if (next !== previous) clearDraftUndo();
        valueRef.current = next;
        cursorRef.current = next.length;
        setValue(next);
        setCursor(next.length);
        return next;
      },
      consumeSelectionCopy: () => {
        const sel = selectionRef.current;
        if (!sel) return false;
        const text = valueRef.current.slice(sel.start, sel.end);
        void setClipboard(text).then((raw) => {
          if (raw) writeRaw?.(raw);
        });
        // 选区保留：复制绝不清除它（Esc/输入/删除会）。
        return true;
      },
      consumeEscape: consumeLocalEscape,
      toggleVim: () => {
        const next = !vimEnabledRef.current;
        vimEnabledRef.current = next;
        setVimEnabled(next);
        // 每次切换都落到 INSERT：新 vim 用户继续输入
        // 正常行为，直到他们第一次按 Esc。打开
        // 关闭模式也清除 VIM 撤销栈——之后的重新启用必须
        // 永远不会通过 `u` 撤销回 vim 关闭期间所做的编辑。
        // 草稿栈（Ctrl+Z）是不同的历史，保持不动。
        vimInsertRef.current = true;
        setVimInsert(true);
        vimPendingRef.current = '';
        clearVimUndo();
        return next;
      },
      vimActive: () => vimEnabledRef.current,
    };
    return () => {
      controllerRef.current = null;
    };
  });
  const [selectedCommand, setSelectedCommand] = React.useState(0);
  // ctrl+r 历史填充：当新的填充到达时替换输入，然后
  // 告知调用方清除它。
  const lastFill = React.useRef<string | null>(null);
  React.useLayoutEffect(() => {
    // 调用方在填充落地后清除它（`fillText` 回到 null）。
    // 随之丢弃去重键：在清除后仍保留该键会让
    // 下次召回相同文本看起来像重复重新渲染，并
    // 静默吞掉了它（#1665）。
    if (!fillText) {
      lastFill.current = null;
      return;
    }
    if (fillText !== lastFill.current) {
      lastFill.current = fillText;
      syncImageGeneration();
      discardDraftImages();
      updateFoldBlock(null);
      // 召回不可撤销（D4）：上方刚清空了栈，因此
      // 填充不得推入它所替换草稿的快照。
      setInput(fillText, fillText.length, 'silent');
      onFillConsumed?.();
    }
  }, [fillText, onFillConsumed]);
  // 双击 Esc 清除。
  const escPendingRef = React.useRef(false);
  const escTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  /** 当剪贴板粘贴读取正在进行时为 true（忽略重复按键）。 */
  const clipboardBusyRef = React.useRef(false);
  /** 外部编辑器拥有终端期间为 true（editor-key 往返）。 */
  const editorBusyRef = React.useRef(false);
  /** Enter 去重窗口：cmd 管道可能将一个 Enter 交付为 `\r`+`\n`。 */
  const lastEnterAtRef = React.useRef(0);
  /**
   * Ctrl+Enter 已将非停靠队列经过其中断并
   * 重新入队：这些预览现在是停放的副本，因此在同一
   * 收敛期间第二次按 Ctrl+Enter 不得再次列出它们。
   */
  const interruptRequeuedRef = React.useRef(false);
  React.useEffect(() => {
    if (!channel.cancelPending) interruptRequeuedRef.current = false;
  }, [channel.cancelPending]);
  // 在父级布局副作用可能替换绑定之前完成交接。
  // 否则被动清理可能会用新代际标记旧文本。
  React.useLayoutEffect(() => {
    return () => {
      if (escTimerRef.current) clearTimeout(escTimerRef.current);
      if (hoverLeaveTimerRef.current) clearTimeout(hoverLeaveTimerRef.current);
      /**
       * 在此组件离开时，将草稿交给所有者的槽位。
       *
       * 这是对该槽位的唯一写入，且应放在这里：它发生在屏幕替换 composer 的
       * 瞬间，因此既不会与恢复 effect 竞争，也不会改变对话记录的首帧。
       *
       * `advanceDraftRevision` 使任何仍在途的图像读取/暂存失效，
       * 因此迟到的续体无法把能力绑定到已不存在的 composer。
       * `clearDraftUndo`/`clearVimUndo` 释放仅由撤销栈持有的
       * 能力：它们不属于草稿，一旦此 composer 消失，就没有任何东西会恢复它们。
       *
       * 草稿持有的 stageIds 刻意*不*撤销——它们是槽位现在保留的快照的一部分，
       * 恢复时会过滤掉 channel 在此期间撤销的任何内容。此前正是在这里撤销它们，
       * 导致图像草稿回来时变成惰性文本。
       */
      advanceDraftRevision();
      clearDraftUndo();
      clearVimUndo();
      const images: PromptDraftImage[] = [...draftImagesRef.current.entries()].map(
        ([token, stageId]) => [token, stageId] as const,
      );
      draftImagesRef.current.clear();
      if (draftCache === undefined) {
        discardUnretainedImages(images.map((image) => image[1]));
        return;
      }
      const text = valueRef.current;
      // 即使什么都没输入，编辑状态也会随行：vim 模式和
      // 全屏编辑器是用户开启的模式，而非内容，而一个
      // 空编辑器绝不能丢弃它们（仅 `text === ''` 过去会跳过
      // 整个快照，导致在往返中丢失 vim 徽标，伴随一个
      // 空输入区）。
      const editState =
        foldBlockRef.current !== null || expandedRef.current || vimEnabledRef.current;
      if (text === '' && images.length === 0 && !editState) {
        draftCache.current = null;
        return;
      }
      draftCache.current = {
        ownerAgentId: String(channel.agentId),
        bindingGeneration: resolveBindingGeneration(channel),
        value: text,
        cursor: cursorRef.current,
        foldBlock: foldBlockRef.current,
        expanded: expandedRef.current,
        vimEnabled: vimEnabledRef.current,
        vimInsert: vimInsertRef.current,
        images,
      };
    };
  }, []);
  const { columns, rows: terminalRows } = useTerminalSize();
  React.useEffect(() => {
    // PromptInput 自行检测双击，因为其拖拽目标会重置
    // App 的全局处理链。尺寸调整后几何发生变化，因此相同的屏幕
    // 单元格不再标识同一个字素簇。
    lastClickAtRef.current = 0;
    lastClickColRef.current = -1;
    lastClickRowRef.current = -1;
  }, [columns, terminalRows]);
  const helpScrollRef = React.useRef<ScrollBoxHandle | null>(null);
  // 帮助视口预算：覆盖层锚定在输入编辑器的顶边
  // （OverlayAbove bottom:'100%'）并向上增长，因此其预算就是
  // 在该锚点之上——空会话时最小，此时开屏标题
  // 启动画面（约 15 行）位于屏幕顶部和 composer 之间
  // （terminalRows 减去装饰只会在会话记录填满
  // 视口）。取保守的交集：视口 15 行（16
  // 加上提示 + 边距）能容纳空会话锚点在默认
  // 在任意终端尺寸下布局，而渲染器的底部锚定
  // 绝对定位覆盖层的裁剪（无负 y 钳制）则永远不会
  // 吃掉覆盖层的第一批行——快捷方式列标题。该
  // 命令注册表在视口内滚动，因此更高的终端
  // 不损失任何功能。（PR #446；在选择器……之后恢复
  // 快照的 cherry-pick 复活了旧公式。）
  const helpViewportHeight = Math.max(3, Math.min(terminalRows - 7, 15));

  // Issue #1072：当轮次运行时，覆盖层将……的命令分组
  // 影响正在进行的对话（受门控 / 作用于对话 / 引导）
  // 在不匹配者之下。该分区是稳定重排，并保持单一
  // 索引空间：`suggestions` 仍是唯一的列表选择，Enter 派发与
  // 点击读取，默认选择仍是第一个常规区域行。
  // 该区域仅用颜色标记——不占用显示行。
  const completionInput = value;
  // 对齐 WebUI：`/`、`、`、`／` 在行首或空白后都触发命令/技能菜单；
  // `#` 触发文件引用；`@` 触发工作台切换。
  const trigger = detectMentionTrigger(value, cursor);
  const commandTrigger = trigger?.kind === 'command' ? trigger : undefined;
  const mentionTrigger = trigger !== undefined && trigger.kind !== 'command' ? trigger : undefined;
  const localCompletions =
    commandTrigger === undefined ? [] : channel.commandCompletions('/' + commandTrigger.query);
  const remoteCompletions: CommandCompletion[] =
    commandTrigger === undefined
      ? []
      : (channel.panelData?.mentionCommands ?? [])
          .filter((item) => {
            const query = commandTrigger.query.toLowerCase();
            return (
              query === '' ||
              item.name.toLowerCase().includes(query) ||
              item.description.toLowerCase().includes(query)
            );
          })
          .filter((item) => !localCompletions.some((local) => local.name === item.name))
          .map((item) => ({
            name: item.name,
            description: item.description,
            ...(item.source === 'skill' ? { tag: 'skill', skill: true } : {}),
            replacement: `/${item.name} `,
            commandLine: `/${item.name}`,
          }));
  const completions = [...localCompletions, ...remoteCompletions];
  const holdOf = (commandLine: string): boolean =>
    workingHoldOf(
      commandLine,
      completions.find((completion) => completion.commandLine === commandLine)?.skill === true,
    ) !== undefined;
  const normalCompletions = channel.working
    ? completions.filter((completion) => !holdOf(completion.commandLine))
    : completions;
  /** 灰区起始索引；灰区为空时不分区。 */
  const suggestionsHoldFrom =
    channel.working && normalCompletions.length < completions.length
      ? normalCompletions.length
      : undefined;
  const suggestions =
    suggestionsHoldFrom === undefined
      ? completions
      : [
          ...normalCompletions,
          ...completions.filter((completion) => holdOf(completion.commandLine)),
        ];

  // `#` 文件 / `@` 工作区补全：触发点是位于……的 token
  // CARET，因此它在消息中间也有效，而不只限于首字符。
  const [fileMatches, setFileMatches] = React.useState<readonly FileCandidate[]>([]);
  const [fileSelected, setFileSelected] = React.useState(0);
  // 插件提供者行（tuiMentions）搭载在 `#` 弹窗中；它们所
  // 已应答保留在它们旁边，以便排序永远不会混淆两次按键。
  const [providedMatches, setProvidedMatches] =
    React.useState<ProvidedMatches>(NO_PROVIDED_MATCHES);
  // 两个列表最新的 SET 值，用于下方的异步合并。
  const fileMatchesRef = React.useRef(fileMatches);
  const providedMatchesRef = React.useRef(providedMatches);
  const fileRequestId = React.useRef(0);
  const providedRequestId = React.useRef(0);
  const workspaceMatches: readonly MentionCandidate[] = React.useMemo(() => {
    if (mentionTrigger?.kind !== 'workspace') return [];
    const data = channel.panelData;
    if (data === undefined) return [];
    const query = mentionTrigger.query.toLowerCase();
    return data.workspaces
      .filter((item) => item.installed && item.id !== data.currentWorkspaceId)
      .filter(
        (item) =>
          query === '' ||
          item.name.toLowerCase().includes(query) ||
          item.id.toLowerCase().includes(query),
      )
      .map((item) => ({
        id: `workspace:${item.id}`,
        kind: 'workspace' as const,
        workspaceId: item.id,
        name: item.name,
        ...(item.description === undefined || item.description === ''
          ? {}
          : { description: item.description }),
      }));
  }, [mentionTrigger?.kind, mentionTrigger?.query, channel.panelData, channel.version]);
  /** 弹窗行：`@` 的工作区，`#` 的文件+提供商。 */
  const mentionMatches: readonly MentionCandidate[] = React.useMemo(() => {
    if (mentionTrigger?.kind === 'workspace') return workspaceMatches;
    if (mentionTrigger?.kind !== 'file') return [];
    return mergeMentionCandidates(
      fileMatches,
      providedMatches.query === mentionTrigger.query ? providedMatches.items : [],
      mentionTrigger.query,
    );
  }, [mentionTrigger?.kind, mentionTrigger?.query, workspaceMatches, fileMatches, providedMatches]);
  // 提供方行可能在渲染期间消失，在两个请求任一落定之前。
  // 立即同步弹出层的高亮以及两条键盘接受路径。
  const mentionSelected = Math.max(0, Math.min(fileSelected, mentionMatches.length - 1));
  const fileTriggerActive = mentionTrigger?.kind === 'file';
  React.useEffect(() => {
    const requestId = ++fileRequestId.current;
    if (!fileTriggerActive || mentionTrigger === undefined) {
      fileMatchesRef.current = [];
      setFileMatches([]);
      setFileSelected(0);
      return;
    }
    const query = mentionTrigger.query;
    // 在同一 token 内移动光标不会重新获取。保留
    // 定型时的选区，包括文件待定期间的导航。
    void channel.listFileCandidates(query, { topK: 50 }).then((next) => {
      if (requestId !== fileRequestId.current) return;
      const provided = providedMatchesRef.current;
      const items = provided.query === query ? provided.items : [];
      const shown = mergeMentionCandidates(fileMatchesRef.current, items, query);
      const after = mergeMentionCandidates(next, items, query);
      fileMatchesRef.current = next;
      setFileMatches(next);
      setFileSelected((index) => preserveSelection(shown[index], after, index));
    });
    // 只在 token 位置/查询变化时取候选
  }, [channel, mentionTrigger?.query, mentionTrigger?.start, fileTriggerActive]);
  // Provider 行：每个查询一次按变化中止的调用。没有提供者
  // 注册时，此 effect 从不触碰状态，因此没有插件的宿主
  // 仅渲染纯文件弹窗。
  React.useEffect(() => {
    const requestId = ++providedRequestId.current;
    if (
      !fileTriggerActive ||
      mentionTrigger === undefined ||
      mentionProviders === undefined ||
      mentionProviders.size() === 0
    ) {
      if (providedMatchesRef.current.items.length > 0) {
        providedMatchesRef.current = NO_PROVIDED_MATCHES;
        setProvidedMatches(NO_PROVIDED_MATCHES);
      }
      return;
    }
    const query = mentionTrigger.query;
    const controller = new AbortController();
    void mentionProviders.complete(query, controller.signal).then(
      (items) => {
        if (requestId !== providedRequestId.current || controller.signal.aborted) return;
        const before = providedMatchesRef.current;
        const next: ProvidedMatches = { query, items };
        providedMatchesRef.current = next;
        setProvidedMatches(next);
        // 保持用户所在的行，无论合并将其移到哪里。
        const files = fileMatchesRef.current;
        const shown = mergeMentionCandidates(
          files,
          before.query === query ? before.items : [],
          query,
        );
        const after = mergeMentionCandidates(files, items, query);
        setFileSelected((index) => preserveSelection(shown[index], after, index));
      },
      () => undefined,
    );
    return () => controller.abort();
  }, [mentionProviders, mentionTrigger?.query, mentionTrigger?.start, fileTriggerActive]);
  // Esc 关闭正在编辑的 token 的遮罩层（一旦
  // 文本变更）；它绝不得清除消息中途的输入。
  const fileEscRef = React.useRef<{ edit: number; start: number } | null>(null);
  const [, refreshFileMenu] = React.useState(0);
  const fileMenuDismissed = (start: number): boolean =>
    fileEscRef.current?.edit === inputEditSequenceRef.current && fileEscRef.current.start === start;
  const overlayOpen =
    suggestions.length > 0 &&
    commandTrigger !== undefined &&
    !expanded &&
    !helpOpen &&
    !selectionActive &&
    !value.includes('\n') &&
    !fileMenuDismissed(commandTrigger.start);
  const fileOverlayOpen =
    mentionTrigger !== undefined &&
    mentionMatches.length > 0 &&
    !expanded &&
    !helpOpen &&
    !selectionActive &&
    !fileMenuDismissed(mentionTrigger.start);

  /**
   * `text` 中携带实时草稿能力的 `[Image #N]` token。
   * 它们是原子的：插入符绝不会停在其中，←/→ 会跨过整个
   * token，在其末尾按 Backspace / 在其开头按 Delete 会整体删除，
   * 选区绝不会将其切开，并且它渲染为标签（当插入符位于其开头时，
   * 整个 token 就是插入符簇）。在没有能力的情况下键入
   * 或恢复的原始 token 是普通文本。
   */
  const boundImageSpans = (text: string): ImageTokenSpan[] =>
    imageTokenSpans(text).filter((span) => draftImagesRef.current.has(span.token));

  /** 将光标移到 `offset`，并吸附到任何 token 内部之外。 */
  const placeCaret = (offset: number, prefer: 'start' | 'end' | 'nearest'): void => {
    const snapped = snapOffImageToken(boundImageSpans(valueRef.current), offset, prefer);
    cursorRef.current = snapped;
    setCursor(snapped);
  };

  /**
   * 光标所在的暂存图像：其起点即光标的 token ——
   * 恰好当整个 token 是光标簇并反色时。光标
   * 位于 token 之后并不算“在”其上（此时 token 是普通
   * 状态），因此不显示预览。对于原始或过期 token 为 Undefined。
   */
  const caretImageAt = (
    text: string,
    offset: number,
  ): { image: TranscriptImage; title: string } | undefined => {
    const span = boundImageSpans(text).find((s) => s.start === offset);
    if (span === undefined) return undefined;
    const stageId = draftImagesRef.current.get(span.token);
    const image = stageId === undefined ? undefined : channel.stagedImage(stageId);
    return image === undefined ? undefined : { image, title: span.token.slice(1, -1) };
  };
  const onCaretImageRef = React.useRef(onCaretImage);
  onCaretImageRef.current = onCaretImage;
  const lastCaretImageRef = React.useRef<{
    image: TranscriptImage | undefined;
    title: string | undefined;
  }>({ image: undefined, title: undefined });
  /** 告知调用方光标位于哪个暂存图像上。`'caret'` 仅报告
   *  变化；`'click'` 总是报告（参见 onCaretImage）。"Same image"
   *  指附件 id 加 token，而非 facade 身份：这在每次提交后
   *  运行，调用方存储其报告的内容，因此仅身份
   *  差异会导致调用方永远重新渲染（#885）。 */
  const reportCaretImage = (reason: 'caret' | 'click'): void => {
    const report = onCaretImageRef.current;
    if (report === undefined) return;
    const found = suspended ? undefined : caretImageAt(valueRef.current, cursorRef.current);
    const last = lastCaretImageRef.current;
    if (reason === 'caret' && last.image?.id === found?.image.id && last.title === found?.title)
      return;
    lastCaretImageRef.current = { image: found?.image, title: found?.title };
    report(found?.image, found?.title, reason);
  };
  // 每次提交后：光标、文本和暂存映射都已
  // 到那时已结算，且无变更报告会被跳过。
  React.useEffect(() => {
    reportCaretImage('caret');
  });
  React.useEffect(
    () => () => {
      if (lastCaretImageRef.current.image !== undefined) {
        onCaretImageRef.current?.(undefined, undefined, 'caret');
      }
    },
    [],
  );

  /** 折叠块状态 + 同步镜像（setInput 读取 ref）。
   *  创建块还会将位于其内部的光标拖到
   *  块的末尾（块是原子的；输入在其后继续）。 */
  const updateFoldBlock = (block: { start: number; end: number } | null) => {
    foldBlockRef.current = block;
    setFoldBlock(block);
    if (block) {
      const c = cursorRef.current;
      if (c > block.start && c < block.end) {
        cursorRef.current = block.end;
        setCursor(block.end);
      }
    }
  };

  /**
   * 在 `cursorOffset` 处应用 `next`，并把该编辑记录到撤销栈。
   * `snapshotBlock` 可覆盖该步骤做快照的块：必须在写入之前清除折叠块的
   * 调用方（外部编辑器回填）仍需要编辑时生效的那个块。
   */
  const setInput = (
    next: string,
    cursorOffset = next.length,
    undo: UndoMode = 'group',
    snapshotBlock?: DraftUndoEntry['block'],
  ) => {
    // 对填充/历史/编辑器结果应用相同的入口规范化，如同
    // 粘贴。将请求的光标通过已清理的前缀映射，以便
    // 在此之前移除 ANSI 序列，使光标不会停在文本之后。
    const sanitizedCursor = sanitizeEditableText(next.slice(0, cursorOffset)).length;
    next = sanitizeEditableText(next);
    cursorOffset = sanitizedCursor;
    const prev = valueRef.current;
    const prevCursor = cursorRef.current;
    const block = foldBlockRef.current;
    // 规范化到字素边界（同时钳制到范围内）：每个
    // 调用方传入一个它认为位于字符边界的插入符——粘贴
    // 合并、历史填充和 IME 组合仍可能返回一个
    // 位于代理对或组合簇内部的偏移。
    let offset = normalizeCursorOffset(next, cursorOffset);
    if (block) {
      // 折叠块是原子的：插入符绝不会落在 [start, end) 内部。
      if (offset > block.start && offset < block.end) {
        offset = offset - block.start < block.end - offset ? block.start : block.end;
      }
      // 每次真实编辑都发生在光标处，因此起始于或
      // 在光标随值增量移动之后；一个完全越过
      // 光标不受影响。整值替换（fill/history/editor）
      // 在其调用点显式清除块。
      const delta = next.length - prev.length;
      let start = block.start;
      let end = block.end;
      if (prevCursor <= block.start) {
        start += delta;
        end += delta;
      }
      start = Math.max(0, Math.min(start, next.length));
      end = Math.max(start, Math.min(end, next.length));
      if (start >= end) updateFoldBlock(null);
      else if (start !== block.start || end !== block.end) updateFoldBlock({ start, end });
    }
    // 暂存的 `[Image #N]` token 是原子的：若光标要落在
    // 其内部，则沿行进方向继续（←/word-left/↑ → 该 token 的
    // 起始，→/word-right/↓ → 其末尾）；没有移动时，取较近的边缘。
    offset = snapOffImageToken(
      boundImageSpans(next),
      offset,
      offset < prevCursor ? 'start' : offset > prevCursor ? 'end' : 'nearest',
    );
    // 撤销记录在镜像移动之前运行：它快照
    // 本次编辑替换的状态，而 `diffSpan` 需要两份文本。`reset` 结束
    // 草稿的历史，`silent`（撤销本身、召回）则保持不变。
    if (next !== prev) {
      // 每次真实文本变化（输入、粘贴、历史、外部编辑器、
      // 撤销）将箭头交还给草稿：持有队列选区
      // 不得在草稿被编辑后继续存在，并会引导文本上的 ↑/↓。
      // 仅移动光标的操作（next === prev）绝不会落到此处。
      if (dockSelectedRef.current !== null) setDockSelected(null);
      if (undo === 'reset') clearDraftUndo();
      else if (undo !== 'silent') {
        recordDraftEdit(
          prev,
          prevCursor,
          snapshotBlock === undefined ? block : snapshotBlock,
          next,
          offset,
          undo,
        );
      }
    }
    // 同步镜像正是批量派发事件（一次 stdin
    // 读取 → 多个按键，中间无渲染）在下一轮所读取的内容。
    if (next !== prev) inputEditSequenceRef.current += 1;
    valueRef.current = next;
    cursorRef.current = offset;
    // 删除可见 token 会撤销其能力。重新输入相同的
    // 之后的标签必须保持惰性；只有新的粘贴才能铸造新绑定。
    for (const [token, stageId] of draftImagesRef.current) {
      if (next.includes(token)) continue;
      draftImagesRef.current.delete(token);
      if (!stageIdIsRetained(stageId)) channel.discardStagedImage(stageId);
    }
    // 每次真实编辑都会丢弃选区：其偏移描述的是旧
    // 文本。消费选区的调用方（删除/替换）会先读取它。
    selectionRef.current = null;
    setSelection(null);
    setValue(next);
    setCursor(offset);
  };

  const deleteInputRange = (start: number, end: number, undo: UndoMode = 'group'): void => {
    if (start >= end) return;
    const text = valueRef.current;
    const range = expandImageTokenRange(boundImageSpans(text), start, end);
    setInput(text.slice(0, range.start) + text.slice(range.end), range.start, undo);
  };

  /**
   * 写入选区 [start, end)（对齐到字素边界，start ≤ end）；退化区间表示
   * 清除选区。存在折叠块时，区间会被钳制到 `start` 所在的一侧——
   * 该块是原子的，选区绝不能跨越胶囊行。
   */
  const updateSelection = (start: number, end: number) => {
    const text = valueRef.current;
    const anchor = normalizeCursorOffset(text, start);
    let lo = normalizeCursorOffset(text, Math.min(start, end));
    let hi = normalizeCursorOffset(text, Math.max(start, end));
    const block = foldBlockRef.current;
    if (block) {
      // 按原始锚点侧钳制，而不是排序后的 `lo`：对于反向
      // 尾→头拖拽，`lo` 位于头部，尽管该手势属于
      // 尾部。选区和光标都必须停留在锚点一侧。
      if (anchor <= block.start) {
        hi = Math.min(hi, block.start);
      } else {
        lo = Math.max(lo, block.end);
        hi = Math.max(hi, block.end);
      }
    }
    // 选择绝不切开暂存 token：位于其中的边缘会扩展
    // 向外以覆盖整个 token。
    const range = expandImageTokenRange(boundImageSpans(text), lo, hi);
    lo = range.start;
    hi = range.end;
    if (lo >= hi) {
      selectionRef.current = null;
      setSelection(null);
    } else {
      selectionRef.current = { start: lo, end: hi };
      setSelection({ start: lo, end: hi });
    }
  };

  /** 放弃选择而不触碰文本或光标。 */
  const clearSelection = () => {
    selectionRef.current = null;
    setSelection(null);
  };

  /**
   * Accept the selected suggestion: replace ONLY the trigger token at the
   * caret (prefix/suffix text survives).
   * - `#` file → `#<绝对路径>`（WebUI 同款线格式，尖括号天然界定空格路径）；
   * - `@` workspace → `@名称` 并切换当前工作台；
   * - provider row → its plain insertText.
   */
  const acceptMention = (candidate: MentionCandidate): boolean => {
    const text = valueRef.current;
    const live = detectMentionTrigger(text, cursorRef.current);
    if (live === undefined || live.kind === 'command') return false;
    if (candidate.kind === 'provided') {
      if (live.kind !== 'file') return false;
      const insert = `${candidate.insertText} `;
      const next = text.slice(0, live.start) + insert + text.slice(live.end);
      setInput(next, live.start + insert.length, 'step');
      setFileSelected(0);
      return true;
    }
    if (candidate.kind === 'workspace') {
      if (live.kind !== 'workspace') return false;
      const insert = `@${candidate.name} `;
      const next = text.slice(0, live.start) + insert + text.slice(live.end);
      setInput(next, live.start + insert.length, 'step');
      channel.panelData?.setCurrentWorkspace(candidate.workspaceId);
      channel.notify(t('mentions-workspace-switched', { name: candidate.name }), {
        timeoutMs: 3000,
      });
      setFileSelected(0);
      return true;
    }
    if (live.kind !== 'file') return false;
    const insert = `#<${candidate.path}> `;
    const next = text.slice(0, live.start) + insert + text.slice(live.end);
    setInput(next, live.start + insert.length, 'step');
    setFileSelected(0);
    return true;
  };

  const imageRefsFor = (text: string): ComposerImageRef[] => {
    syncImageGeneration();
    return composerImageRefsForText(text, draftImagesRef.current);
  };

  /**
   * 当文本携带一个不会附加图像的 `[Image #N]` 占位符时
   * 警告一次：在此草稿中未绑定（历史、回溯、键入）或
   * 绑定到通道此后已丢弃的暂存项。通道路由
   * （submit、steer、registry commands）会自行警告；这覆盖
   * 屏幕在本地消费的那些行，否则这些文本会被静默
   * 丢弃，不发出任何提示。
   */
  const warnStaleImageTokens = (text: string, images: readonly ComposerImageRef[]): void => {
    const live = new Set(
      images
        .filter((image) => channel.stagedImage(image.stageId) !== undefined)
        .map((image) => image.token),
    );
    for (const match of text.matchAll(COMPOSER_IMAGE_TOKEN)) {
      if (live.has(match[0])) continue;
      channel.notify(t('input-image-token-stale', { token: match[0] }), {
        color: 'warning',
        timeoutMs: 5000,
      });
      return;
    }
  };

  /**
   * 用持久化历史播种遍历（issue #986）。`↑`/`↓` 过去只能看到本进程
   * 提交的内容，因此重启会丢失所有更早的条目。在首次压入前播种可保持
   * *一个*按时间排序的列表——持久化条目在前，本次运行的提交在后——
   * 而不是在回忆时合并两个列表。恢复的文本不携带图像能力
   * （文件只存储文本），这也防止回忆起的条目意外绑定到后来暂存的图像。
   * 遍历限定于 channel 的工作区，使用与 store 相同的键
   * （historyProjectKey），因此切换工作区会用该项目的
   * 历史重新播种，而不是沿用前一个——并且指向同一目录的
   * 拼写不同路径不算切换。
   * @returns 重新播种是否中断了进行中的遍历：此时 composer
   * 显示上一项目回忆起的条目，而该遍历起始的草稿仍保存在 `historyDraft` 中。
   */
  const seedHistory = (): boolean => {
    // 存储自身的键，而非原始 cwd：`/repo` 和 `/repo/` 是同一个
    // 项目，因此重新拼写路径不应看起来像切换工作区。
    const project = historyProjectKey(channel.cwd) ?? '';
    if (historySeededProject.current === project) return false;
    const interrupted = historyIndex.current >= 0;
    historySeededProject.current = project;
    history.current = loadHistoryOldestFirst(channel.cwd).map((entry) => ({
      text: entry.text,
      images: [],
    }));
    historyIndex.current = -1;
    return interrupted;
  };

  /** 结束遍历并恢复其起始草稿。 */
  const restoreHistoryDraft = (): void => {
    historyIndex.current = -1;
    updateFoldBlock(null);
    restoreDraftImages(historyDraft.current);
    // 召回不可撤销（D4）：`restoreDraftImages` 刚刚结束了
    // 历史，因此恢复不得自行压入一步。
    setInput(historyDraft.current.text, historyDraft.current.text.length, 'silent');
  };

  const rememberHistory = (text: string, images: readonly ComposerImageRef[]): void => {
    // 进入遍历的两个入口（提交和 ↑）都必须看到持久化的
    // 前缀，因此在此处初始化，而不是稍后合并两个列表。
    seedHistory();
    history.current.push({
      text,
      images: images.map((image) => ({ ...image })),
    });
    if (history.current.length > HISTORY_LIMIT) history.current.shift();
    historyIndex.current = -1;
    void appendHistory(text, channel.cwd);
  };

  const clearDeliveredDraft = (): void => {
    syncImageGeneration();
    // 投递捕获了不透明引用，历史也保留它们；只有
    // 可编辑草稿绑定在此结束。`reset` 结束草稿的撤销
    // 历史：已提交的消息不得通过 Ctrl+Z 恢复。
    detachDraftImages();
    setInput('', 0, 'reset');
    setSelectedCommand(0);
    setFileSelected(0);
  };

  const sameImageRefs = (
    left: readonly ComposerImageRef[],
    right: readonly ComposerImageRef[],
  ): boolean =>
    left.length === right.length &&
    left.every(
      (image, index) =>
        image.token === right[index]?.token && image.stageId === right[index]?.stageId,
    );

  /** `!`/`!!` 是宿主 shell 路由，而非模型消息。它们没有图片
   *  语法，因此像非图片命令一样在历史/清空之前拒绝。 */
  const shellImagesUnsupported = (text: string, images: readonly ComposerImageRef[]): boolean => {
    if (images.length === 0 || !text.startsWith('!')) return false;
    channel.notify(t('shell-images-unsupported'), { color: 'warning', timeoutMs: 4000 });
    return true;
  };

  const restoreDraftImages = (entry: PromptHistoryEntry): void => {
    syncImageGeneration();
    advanceDraftRevision();
    replaceDraftImages(entry.images);
    // 召回不可撤销（D4）：两个栈都以它替换的草稿结尾。
    clearDraftUndo();
    clearVimUndo();
  };

  /**
   * `Ctrl+Z`：弹回到当前撤销步骤之前的状态——文本、
   * 光标、图像和折叠块一起。空栈是无操作（绝不
   * 是回退选择器，绝不执行清除）。恢复是 `silent` 的，因此重复
   * Ctrl+Z 会继续向后走，而不是把刚离开的状态压栈。Vim `u`
   * 使用自己的栈（参见 {@link vimUndoRef}）。
   */
  const undoDraft = (): void => {
    // 会话替换会使整个栈失效。在此之前检查
    // 弹出：先恢复后丢弃会把旧
    // 会话的文本（及其图像 token）放回新编辑器。
    syncImageGeneration();
    const entry = draftUndoRef.current.pop();
    if (entry === undefined) return;
    advanceDraftRevision();
    replaceDraftImages(entry.images);
    // 先丢弃实时块：setInput 的原子性规则描述了该块
    // 编辑时生效的那份，在此重新平移它会破坏
    // 快照的。随后会恢复快照自身的块，且仅当
    // 其范围仍适配捕获它的文本。
    updateFoldBlock(null);
    setInput(entry.text, entry.cursor, 'silent');
    const block =
      entry.block !== null &&
      entry.block.start < entry.block.end &&
      entry.block.end <= entry.text.length
        ? entry.block
        : null;
    updateFoldBlock(block);
    setSelectedCommand(0);
    setFileSelected(0);
  };

  /**
   * 同步抛出异常的通道操作（进程拆除或注册变更时的
   * 所有者/生命周期竞态）会被 Ink 的 stdin 泵吞掉——
   * 只写入 stderr，无 UI 提示。在此处报告它，是区分
   * "the send failed" 与 "my text vanished" 的关键。调用成功前绝不会
   * 清除草稿，因此无论哪种情况文本都保持可编辑。
   */
  const reportSendFailure = (error: unknown): void => {
    const message = error instanceof Error ? error.message : String(error);
    try {
      channel.notify(t('send-failed', { err: message }), { color: 'error' });
    } catch {
      // A channel whose owner is already gone cannot show a toast either.
      // The draft surviving is the important half; the renderer's stdin
      // catch only writes the throw to stderr.
    }
  };

  const submitText = (text: string, notice?: string) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    const images = imageRefsFor(trimmed);
    if (shellImagesUnsupported(trimmed, images)) return;
    rememberHistory(trimmed, images);
    try {
      channel.submit(trimmed, images);
    } catch (error) {
      reportSendFailure(error);
      return;
    }
    clearDeliveredDraft();
    if (notice) {
      channel.notify(notice, { timeoutMs: 2500 });
    } else if (channel.working) {
      // 当模型正在流式输出时，消息加入 MOSS 收件箱并
      // 在当前轮次之后处理——要说明，否则它看起来像“丢失”。
      channel.notify(t('input-sent-after-turn'), { timeoutMs: 2500 });
    }
  };

  /**
   * 模型工作时按 Enter = STEER：
   * 消息在运行中回合的下一个步骤边界注入，
   * 代理继续执行而不中止——“立即”发送。
   */
  const steerSend = (text: string) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    const images = imageRefsFor(trimmed);
    rememberHistory(trimmed, images);
    try {
      channel.steer(trimmed, images);
    } catch (error) {
      reportSendFailure(error);
      return;
    }
    clearDeliveredDraft();
    // 当 abort 仍在收敛时，该 steer 等待的步边界
    // 所等待的也许正是卡住的回合永远到达不了的：不要承诺
    // 紧接着的下一步。
    if (channel.cancelPending) {
      channel.notify(t('input-steer-pending'), { color: 'warning', timeoutMs: 4000 });
      return;
    }
    channel.notify(t('input-interrupted-next'), { timeoutMs: 2500 });
  };

  /**
   * 模型工作期间按 Tab = 普通排队（followup）：消息
   * 等待正在运行的 turn 结束，然后按顺序处理。
   */
  const queueSend = (text: string) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    const images = imageRefsFor(trimmed);
    if (shellImagesUnsupported(trimmed, images)) return;
    rememberHistory(trimmed, images);
    try {
      channel.submit(trimmed, images);
    } catch (error) {
      reportSendFailure(error);
      return;
    }
    clearDeliveredDraft();
    channel.notify(t('input-queued-after-turn'), { timeoutMs: 2500 });
  };

  /**
   * 将撤回行的暂存上下文取回输入区。提交操作已消耗它们的
   * 标签（`consumeAttachedContexts()`），因此只有
   * 该行的快照仍保有它们：若不这样做，为编辑而撤回的行再次发送时
   * 就会缺少面板正文。`truncated` 会一并带回——
   * 快照正文已被截断，若重新从正文推导该标志，
   * 会给模型一个没有 `[… truncated]` 标记的截断正文。
   */
  const restageContexts = (contexts: readonly AttachedContext[] | undefined): void => {
    for (const context of contexts ?? []) {
      channel.attachContext({
        source: context.source,
        sourceId: context.sourceId,
        title: context.title,
        content: context.content,
        truncated: context.truncated,
      });
    }
  };

  /**
   * Alt+Up：将最后一条待处理消息拉回输入框以供编辑（绝不中断正在运行的
   * 轮次）。当运行中的 MOSS 无法撤回 inbox 消息时拒绝
   * （已发布的包不含 inbox API）。
   */
  const pullBackLast = () => {
    // Alt+↑ 即使在 dock 选择器
    // 打开时也保持直接选中最后一项的含义——按一次，收起一行（选择器随之关闭）。
    setDockSelected(null);
    const item = channel.pending[channel.pending.length - 1];
    if (!item) return;
    if (!channel.removePending(item.id)) {
      channel.notify(t('input-cannot-retract'), { color: 'warning', timeoutMs: 2500 });
      return;
    }
    restageContexts(item.contexts);
    restoreDraftImages({
      text: item.text,
      images: item.images ?? [],
    });
    setInput(item.text, item.text.length, 'silent');
    updateFoldBlock(null);
    setSelectedCommand(0);
    setFileSelected(0);
    channel.notify(t('input-retracted'), { timeoutMs: 2000 });
  };

  /**
   * 撤回 `↑` 刚回忆起的文本的排队副本（issue #986）：该消息仍停放在收件箱中，
   * 因此编辑后再次发送会运行相同文本两次。Alt+Up 显式撤回；
   * 走到相同文本的历史位置必须落到同一处。最新匹配胜出——`↑` 最新优先，
   * 而队列是 FIFO。运行中的轮次已认领的消息无法撤回，如实说明胜过假装已撤回。
   */
  const retractRecalledCopy = (text: string): void => {
    let target: (typeof channel.pending)[number] | undefined;
    for (const item of channel.pending) {
      if (item.text === text) target = item;
    }
    if (target === undefined) return;
    if (channel.removePending(target.id)) {
      // 文本回到输入编辑器；其"发送到 Chat"上下文属于
      // 那里也一样，否则编辑并重发会丢弃面板正文。
      restageContexts(target.contexts);
      channel.notify(t('input-retracted'), { timeoutMs: 2000 });
    } else {
      channel.notify(t('input-cannot-retract'), { color: 'warning', timeoutMs: 2500 });
    }
  };

  /**
   * 停靠队列（中断时按 Esc 将其停放，与 MOSS 行为一致）：
   * composer 保留的预览，直到用户全部发送（空草稿时按 ⏎ / 点击提示）
   * 或撤回条目（↑ 选择器 / Alt+↑）。
   */
  const dockedPending = channel.pending.filter((item) => item.docked === true);
  const dockCount = dockedPending.length;

  /** 立即发送整个队列（空草稿上按 ⏎，或点击提示行）：
   *  FIFO、恰好一次，经由通道自身的投递链。 */
  const sendDocked = (): void => {
    let sent: number;
    try {
      sent = channel.deliverDocked();
    } catch (error) {
      // 停靠行仍处于停放状态：此处不得声称 "已发送"。
      reportSendFailure(error);
      return;
    }
    if (sent > 0) channel.notify(t('input-dock-sent', { n: sent }), { timeoutMs: 2500 });
    setDockSelected(null);
  };

  /** 将一个停靠行收回草稿中以供编辑（选择器 ⏎、点击
   *  行、在最后一行按 Alt+↑）：纯本地操作——后端已随中止的回合
   *  丢弃了它的副本，因此每个后端都能执行。
   *
   *  有实际内容的草稿绝不会被收回操作销毁：而是交换——
   *  整个草稿（文本 + 暂存图片）停放在停靠栏尾部，
   *  被点击的行进入输入框。不会发送任何内容；交换是
   *  一步撤销，因此 Ctrl+Z 可恢复停放的草稿（文本、光标、
   *  图片和折叠块；停放的行保留图片能力，
   *  见 stageIdIsRetained）。只有空草稿（或仅空白）
   *  才走普通收回路径。 */
  const editDocked = (index: number): void => {
    const item = dockedPending[index];
    setDockSelected(null);
    if (item === undefined) return;
    if (valueRef.current.trim() !== '') {
      // 首先停驻草稿：其能力必须已被……保留
      // 当 setInput 的撤销记账和边车修剪时的待处理行
      // 下方运行，否则稍后换回会发现它们已被丢弃。
      const swapped = channel.swapDockedForDraft(item.id, {
        text: valueRef.current,
        images: imageRefsFor(valueRef.current),
      });
      if (!swapped) {
        channel.notify(t('input-cannot-retract'), { color: 'warning', timeoutMs: 2500 });
        return;
      }
      // 一个封存的撤销步骤捕获被交换替换的草稿（相同的
      // 与外部编辑器回填相同的形状）：快照折叠块
      // 在清除它之前，以便 Ctrl+Z 也恢复 chip。setInput 运行
      // 而 sidecar 仍映射停放的草稿 token——撤销
      // 快照随后携带它们，且其修剪看到待处理行
      // 已保留每项能力（不丢弃任何内容）。
      const beforeBlock = foldBlockRef.current;
      updateFoldBlock(null);
      restageContexts(item.contexts);
      setInput(item.text, item.text.length, 'step', beforeBlock);
      replaceDraftImages(item.images ?? []);
      setSelectedCommand(0);
      setFileSelected(0);
      channel.notify(t('input-dock-swapped'), { timeoutMs: 2000 });
      return;
    }
    if (!channel.removePending(item.id)) {
      channel.notify(t('input-cannot-retract'), { color: 'warning', timeoutMs: 2500 });
      return;
    }
    restageContexts(item.contexts);
    restoreDraftImages({
      text: item.text,
      images: item.images ?? [],
    });
    setInput(item.text, item.text.length, 'silent');
    updateFoldBlock(null);
    setSelectedCommand(0);
    setFileSelected(0);
    channel.notify(t('input-retracted'), { timeoutMs: 2000 });
  };

  // 在打开的选择器下变空或缩小的停靠区（行被认领，
  // 回执取消停靠它们、会话重置）会让高亮
  // 指向列表之外——折叠它，而不是将箭头指向
  // 不可见的行。
  React.useEffect(() => {
    if (dockSelected !== null && (dockSelected >= dockCount || dockCount === 0)) {
      setDockSelected(null);
    }
  }, [dockSelected, dockCount]);

  /**
   * Ctrl+Enter：中止正在运行的 turn 并立即发送输入——
   * 模型停止当前工作，马上开始处理这条消息。
   */
  const interruptSend = () => {
    const trimmed = value.trim();
    if (!trimmed) {
      channel.notify(t('input-empty'), { color: 'warning' });
      return;
    }
    // 中止正在运行的轮次并投递：先前排队的待处理
    // 消息优先（FIFO），然后是当前输入 — 全部处理
    // 中止稳定后立即。停靠行不在此列出：
    // 通道的 interruptAndDeliver 会先处理停靠区本身（相同的
    // FIFO 顺序），因此包含它们会将每个停靠文本发送两次。
    const interruptWasPending = channel.cancelPending;
    const images = imageRefsFor(trimmed);
    // 已在进行中的取消并未携带队列：要么它只是一个普通
    // Esc/Ctrl+C 取消（后端保留了这些行，而下面的中断
    // 丢弃它们，因此在此重新列出它们就是重新投递它们）或一个
    // 之前的 Ctrl+Enter 已经重新入队（再次列出会造成重复
    // 每一个）。`interruptRequeuedRef` 在……之间区分两者
    // 收敛窗口。
    const includePending = !interruptWasPending || !interruptRequeuedRef.current;
    const queued: ComposerSubmission[] = [
      ...(includePending
        ? channel.pending
            .filter((item) => item.docked !== true)
            .map((item) => ({
              pendingId: item.id,
              text: item.text,
              images: item.images ?? [],
              contexts: item.contexts,
            }))
        : []),
      { text: value, images },
    ];
    const count = (() => {
      try {
        return channel.interruptAndDeliver(queued);
      } catch (error) {
        reportSendFailure(error);
        return 0;
      }
    })();
    if (count === 0) return;
    // 从此由该请求负责队列的重新投递——包括
    // 全新草稿，其预览作为 followup 进入 `pending`。稍后
    // 在同一次收敛期间的 Ctrl+Enter 不得再次列出该预览
    // （重复中断不会丢弃较早的副本）。
    if (includePending) interruptRequeuedRef.current = true;
    rememberHistory(trimmed, images);
    clearDeliveredDraft();
    // 已在进行中的取消意味着文本被重新排入中止之后
    // 尚未收敛；在它……之前，“立即”的说法是不成立的
    // 会这样做（卡住的轮次情况）。通道会将这些消息保持在队列中。
    if (interruptWasPending) {
      channel.notify(t('input-interrupt-deferred'), { color: 'warning', timeoutMs: 4000 });
      return;
    }
    channel.notify(t('input-interrupt-immediate'), { timeoutMs: 2500 });
  };

  /** 启动阶段的拒绝（参见 `TuiRuntime.ready`）。 */
  const notifyNotReady = (): void => {
    channel.notify(
      t('startup-not-ready', { backend: backendLabel ?? channel.backendCapabilities.backendId }),
      { color: 'warning', timeoutMs: 2500 },
    );
  };

  /**
   * 当输入解析为斜杠命令（内置、插件注册或隐藏）时，
   * 执行它：名称解析为第一个 token，因此
   * `/plan off` 会分派 `plan` 及其参数文本，而合并后的
   * 命令列表（本地 + 注册表）决定该行是否算作命令。
   * 隐藏命令也会被识别，即使它们有意
   * 不出现在建议/帮助目录中。
   */
  const tryRunCommand = (text: string): boolean => {
    if (!/^[\/、／]/u.test(text)) return false;
    const parsed = parseCommandName(text);
    if (parsed === undefined) return false;
    // 未就绪（`TuiRuntime.ready`）：只运行启动安全的命令；其余
    // 在派发前被拒绝，以便草稿保留。唯一的瓶颈点。
    if (channel.ready === false && !isBootSafeCommand(parsed.name)) {
      notifyNotReady();
      return true;
    }
    const command = channel.commandList.find((entry) => entry.name === parsed.name);
    // 绑定的后端不提供的内建项会从菜单中隐藏，并且
    // Tab，而键入的命令既不能运行，也不能作为文本到达模型。一个
    // 部分嵌入器通道不携带快照：所有内容都直接提供。
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- 部分 embedder channel 会省略快照
    const capabilities = channel.backendCapabilities as Channel['backendCapabilities'] | undefined;
    if (command === undefined && isUnavailableLocalCommand(parsed.name, capabilities)) {
      channel.notify(
        t('cmd-unavailable-backend', {
          cmd: parsed.name,
          backend: capabilities === undefined ? '' : (backendLabel ?? capabilities.backendId),
        }),
        {
          color: 'warning',
          timeoutMs: 4000,
        },
      );
      return true;
    }
    // 本地命令可能有意不出现在发布的目录中
    // （受服务门控的 `/team`）：输入的名称仍然是本应用的命令，
    // 永远不会成为发给模型的文本。后端不可用的本地项已在上方被拒绝。
    const known =
      command !== undefined || isHiddenCommandName(parsed.name) || isLocalCommandName(parsed.name);
    if (!known) return false;
    const generation = syncImageGeneration();
    const revision = draftRevisionRef.current;
    const editSequence = inputEditSequenceRef.current;
    if (
      pendingCommandRef.current?.generation === generation &&
      pendingCommandRef.current.revision === revision &&
      pendingCommandRef.current.editSequence === editSequence
    ) {
      channel.notify(t('command-running'), { color: 'warning', timeoutMs: 2500 });
      return true;
    }
    if (pendingCommandRef.current !== null) pendingCommandRef.current = null;
    const images = imageRefsFor(text);
    // 命令是明确的非模型路由。除非它们的注册表
    // 描述符选择启用输入区图片时，在分发前拒绝并保持
    // 确切的 draft/capabilities，以便用户正常编辑或发送它们。
    // 仅补全的文件系统技能仍会穿透到模型。
    const modelRoutedSkill = command?.skill === true && command.external !== true;
    if (images.length > 0 && !modelRoutedSkill && command?.acceptsImages !== true) {
      channel.notify(t('command-images-unsupported', { name: parsed.name }), {
        color: 'warning',
        timeoutMs: 4000,
      });
      return true;
    }
    const lease = captureDraftImageLease();
    const draftText = valueRef.current;
    const draftImages = imageRefsFor(draftText);
    const handled = onRunCommand(parsed.name, parsed.rawInput, images);
    if (handled === true) {
      // 本地命令在屏幕内消费了该行。
      warnStaleImageTokens(text, images);
      rememberHistory(text.trim(), images);
      clearDeliveredDraft();
    } else if (handled !== false) {
      // 注册表命令异步结算。保留确切的草稿并
      // 能力保留到位直到准入成功；处理函数/准入
      // 错误故意让它们保持可编辑。迟到的成功可能清除
      // 仅它实际提交的快照，绝不包含键入的文本/图像
      // 命令运行期间或替换会话的草稿。
      const attempt = { token: Symbol('command-attempt'), generation, revision, editSequence };
      pendingCommandRef.current = attempt;
      void handled
        .then((consume) => {
          if (
            !consume ||
            !draftImageLeaseIsCurrent(lease) ||
            inputEditSequenceRef.current !== editSequence
          )
            return;
          rememberHistory(text.trim(), images);
          const currentText = valueRef.current;
          const currentImages = imageRefsFor(currentText);
          if (currentText === draftText && sameImageRefs(currentImages, draftImages)) {
            clearDeliveredDraft();
          }
        })
        .catch((error: unknown) => {
          if (!draftImageLeaseIsCurrent(lease)) return;
          channel.notify(error instanceof Error ? error.message : String(error), {
            color: 'error',
            timeoutMs: 5000,
          });
        })
        .finally(() => {
          if (pendingCommandRef.current?.token === attempt.token) pendingCommandRef.current = null;
        });
    }
    return handled !== false;
  };

  /**
   * 运行一个补全行。屏幕自身的（以及注册表的）命令会消费
   * 它；后端命令（`/usage`、`/diff`）或后端技能通过
   * 会话应答，因此其行会走普通提交路径。
   * 回车、鼠标选择和批量 stdin 行都共享此逻辑：
   * 在 `tryRunCommand` 返回 false 时返回，正是过去让它们失效的原因。
   */
  const dispatchCompletion = (line: string, placement: 'steer' | 'submit' = 'steer'): void => {
    if (tryRunCommand(line)) return;
    // 后端命令（MOSS 的 `/usage`、`/diff`、后端技能）会应答
    // 贯穿整个会话。交互式入口采用键入的放置方式
    // 在轮次运行时；带管道的整行保留旧式的直接提交
    // （那里没人会看引导通知）。
    if (placement === 'steer' && channel.working) {
      // 与键入的行位置相同；保留通知是因为 UI
      // 在此无法区分自应答命令与真正的 skill。
      steerSend(line);
      return;
    }
    submitText(line);
  };

  /** 本地 TUI 命令（`/model` 等）走直接执行；自定义命令/技能走注入块随消息发送。 */
  const isLocalCompletion = (command: CommandCompletion): boolean =>
    channel.commandList.some((item) => item.name === command.name);

  /** 把 `/名称 ` 插入到触发 token 位置（对齐 WebUI：选中只是写入输入框）。 */
  const acceptCommandCompletion = (command: CommandCompletion): boolean => {
    const text = valueRef.current;
    const live = detectMentionTrigger(text, cursorRef.current);
    if (live === undefined || live.kind !== 'command') return false;
    const insert = `/${command.name} `;
    const next = text.slice(0, live.start) + insert + text.slice(live.end);
    setInput(next, live.start + insert.length, 'step');
    setSelectedCommand(0);
    return true;
  };

  /**
   * Enter 主路径，由内联输入框、展开编辑器的 Ctrl+Enter
   * 及其发送按钮共用：
   * - 命令菜单打开 → 运行选中的命令（绝不发送 `/mo`）；
   * - 模型工作中 → 已知命令仍是命令；其他任何内容
   *   会 STEER 进入运行中的回合（下一步边界处 agent 继续——
   *   即“立即”发送）；
   * - 否则 → 直接提交（或运行唯一命令）。
   * 读取 valueRef，使一批按键（一次 stdin 读取中的输入 + Enter）
   * 作用于前面按键产生的文本。
   */
  const handleEnter = () => {
    // 在 cmd 管道中，单个 Enter 可能作为两个事件到达（`\r`
    // 解析为 return + 原始 `\n` 行）：折叠它们，以便一次按键
    // 绝不发送消息两次。
    const now = Date.now();
    if (now - lastEnterAtRef.current < 80) return;
    lastEnterAtRef.current = now;
    const value = valueRef.current;
    // 停靠队列选择器在行高亮期间拥有 Enter，并且
    // 草稿未受影响：把那一行收回输入框以便编辑。
    if (dockSelectedRef.current !== null && value.trim() === '' && dockCount > 0) {
      editDocked(dockSelectedRef.current);
      return;
    }
    // 此 stdin 批次中之前的编辑已经更新了 valueRef，但
    // 补全行仍属于上一次渲染。提交当前
    // 通过普通路径处理草稿，而不是接受过期行。
    if (overlayOpen && value === completionInput) {
      const command = suggestions[selectedCommand];
      if (command !== undefined) {
        const live = detectMentionTrigger(value, cursor);
        // 行首本地命令保持原有语义（Enter 直接执行）；行内 `/` 或自定义命令/技能
        // 对齐 WebUI：Enter 只是把 `/名称 ` 选进输入框，发送时才注入模板。
        if (live?.kind === 'command' && live.start === 0 && isLocalCompletion(command)) {
          dispatchCompletion(command.commandLine);
        } else {
          acceptCommandCompletion(command);
        }
        return;
      }
    }
    // 文件/工作区补全覆盖层打开 → Enter 接受选择
    // （与命令菜单相同的契约：打开时覆盖层拥有 Enter）。
    if (fileOverlayOpen) {
      const file = mentionMatches[mentionSelected];
      if (file && acceptMention(file)) return;
    }
    // 未就绪：在任何清除草稿的路径之前拒绝。
    if (channel.ready === false && value.trim() !== '') {
      if (tryRunCommand(value)) return;
      notifyNotReady();
      return;
    }
    // 停靠队列（Esc 停驻了它）在空草稿上拥有裸 Enter
    // （MOSS 对齐：“…或按 Enter 立即发送”）。位于……的草稿
    // progress 保持普通提交路径，停靠区保持停驻——
    // 在下一次键入提交时静默附带发送停放的消息是
    // 正是 dock 旨在防止的意外。
    if (value.trim() === '' && !channel.working && dockCount > 0) {
      sendDocked();
      return;
    }
    if (channel.working && value.trim() !== '') {
      // 当轮次运行时，已知命令会作为命令派发：
      // 无论有无参数，无论补全浮层是打开还是关闭，
      // 来自内联提示或全屏编辑器（issue #1072）。每个
      // 命令自身的门控决定它能否在轮次中途运行并说明原因；
      // steering 保留给非命令的输入。
      if (tryRunCommand(value)) return;
      steerSend(value);
      return;
    }
    if (!tryRunCommand(value)) submitText(value);
  };

  /** 展开/收起全屏编辑器（快捷键 + ✎ 提示）。
   *  展开还会丢弃任何折叠块：全屏视图显示并
   *  编辑完整文本，而块的原子钳制语义（光标
   *  被推到边缘、选区钳制到一侧）会与之矛盾
   *  ——芯片自身的点击展开已意味着 "unfold"。 */
  const toggleExpand = () => {
    const next = !expandedRef.current;
    expandedRef.current = next;
    setExpanded(next);
    if (next) {
      expandedScrollRef.current = 0;
      if (foldBlockRef.current) updateFoldBlock(null);
    }
    // 几何整体变化（全屏遮盖）：双击
    // 自检测的屏幕单元格记忆作废，与 resize 时相同。
    lastClickAtRef.current = 0;
    lastClickColRef.current = -1;
    lastClickRowRef.current = -1;
  };

  /** 收起全屏编辑器，保持文本/光标/选区不变。 */
  const collapseEditor = () => {
    expandedRef.current = false;
    setExpanded(false);
    lastClickAtRef.current = 0;
    lastClickColRef.current = -1;
    lastClickRowRef.current = -1;
  };

  /** 本地 Esc 层级，由提示监听器和 Chat 的委托共享。
   * 即使展开与 Esc 共享同一 stdin 批次，ref 也会保持此顺序。 */
  const consumeLocalEscape = (): boolean => {
    if (helpOpen) {
      onToggleHelp();
      return true;
    }
    if (caretPreviewOpen) {
      onDismissCaretPreview?.();
      return true;
    }
    // 读取实时草稿：键入 `/`、Esc 和更多文本可能到达在
    // 同一个 stdin 批次中，早于 React 渲染命令菜单（#1310）。
    const current = valueRef.current;
    if (!expandedRef.current && !selectionActive) {
      const liveTrigger = detectMentionTrigger(current, cursorRef.current);
      if (liveTrigger?.kind === 'command') {
        const liveLocal = channel.commandCompletions('/' + liveTrigger.query);
        if (liveTrigger.start === 0 && !current.includes('\n') && liveLocal.length > 0) {
          clearDraftUndoably();
          return true;
        }
        const query = liveTrigger.query.toLowerCase();
        const hasRemote = (channel.panelData?.mentionCommands ?? []).some(
          (item) =>
            query === '' ||
            item.name.toLowerCase().includes(query) ||
            item.description.toLowerCase().includes(query),
        );
        if ((liveLocal.length > 0 || hasRemote) && !fileMenuDismissed(liveTrigger.start)) {
          fileEscRef.current = { edit: inputEditSequenceRef.current, start: liveTrigger.start };
          refreshFileMenu((tick) => tick + 1);
          return true;
        }
      } else if (liveTrigger !== undefined) {
        const liveMatches = liveTrigger.kind === 'workspace' ? workspaceMatches : mentionMatches;
        if (liveMatches.length > 0 && !fileMenuDismissed(liveTrigger.start)) {
          // 编辑序列使关闭变为 token 局部并重置它
          // 在下一次文本编辑时，包括同一 stdin 批次中的编辑。
          fileEscRef.current = { edit: inputEditSequenceRef.current, start: liveTrigger.start };
          refreshFileMenu((tick) => tick + 1);
          return true;
        }
      }
    }
    // Esc 离开停靠队列选择器；停靠区本身保持不动
    // （⏎/↑ 之后继续有效）。
    if (dockSelectedRef.current !== null) {
      setDockSelected(null);
      return true;
    }
    if (selectionRef.current) {
      clearSelection();
      return true;
    }
    if (expandedRef.current) {
      collapseEditor();
      return true;
    }
    if (foldBlockRef.current !== null) {
      updateFoldBlock(null);
      return true;
    }
    // 发送到 Chat 的芯片先于草稿剥离；同一次 Esc 不得
    // 中断运行中的轮次。Vim 保留其现有的模式键归属。
    const stagedContexts = channel.attachedContexts ?? [];
    if (!vimEnabledRef.current && stagedContexts.length > 0) {
      for (const staged of [...stagedContexts]) channel.detachContext(staged.id);
      return true;
    }
    return false;
  };

  /** 编辑器的显式发送（Ctrl+Enter / Send 按钮）：走 Enter 主
   *  路径，然后折叠——空草稿仅折叠。 */
  const submitFromEditor = () => {
    handleEnter();
    collapseEditor();
  };

  /** 剪贴板读取是异步的；基于最新渲染结果插入，
   * 使 PowerShell 占用剪贴板期间的键入永远不会被覆盖。
   * 活动选区会被插入内容替换。返回结果值
   * 与插入偏移，供调用方应用粘贴折叠。 */
  const insertClipboardAtCaret = (text: string): { next: string; at: number } => {
    text = sanitizeEditableText(text);
    const current = valueRef.current;
    const sel = selectionRef.current;
    const position = sel ? sel.start : cursorRef.current;
    const next = sel
      ? current.slice(0, sel.start) + text + current.slice(sel.end)
      : current.slice(0, position) + text + current.slice(position);
    // 一次粘贴无论携带多少字符都是一个撤销步骤。
    setInput(next, position + text.length, 'step');
    setSelectedCommand(0);
    setFileSelected(0);
    return { next, at: position };
  };

  /** 读取一个本地图像文件并通过通道暂存它，返回
   *  不透明能力。所有图像粘贴路径共享：
   *  剪贴板位图导出、Finder 复制的文件和粘贴的拖放路径。
   *  Finder/拖放路径是不可信输入：一次有界描述符读取
   *  在字节进入输入框之前应用配置限制。 */
  const stageImagePath = async (
    path: string,
    lease: DraftImageLease,
  ): Promise<StagedImageHandle> => {
    if (!draftImageLeaseIsCurrent(lease)) {
      throw new Error('the draft changed while the image was being staged');
    }
    const limits = channel.stagedImageLimits?.();
    if (limits === undefined) throw new Error('image attachments are unavailable in this profile');
    // 单图粘贴操作是串行的，因此这是累计的
    // 草稿计数（不仅仅是当前 Finder 批次）。在……之前拒绝
    // 描述符的读取/保存，绝不让通道的 128 能力缓存
    // 意外成为每条命令的批大小。
    if (draftImagesRef.current.size >= limits.maxImagesPerMessage) {
      throw new Error("image count exceeds this profile's per-message limit");
    }
    const data = await readBoundedRegularFile(path, limits.maxImageBytes);
    if (!draftImageLeaseIsCurrent(lease)) {
      throw new Error('the draft changed while the image was being staged');
    }
    return channel.stageComposerImage(
      {
        data,
        // 调用方以 imagePathMediaType 为门控；该断言不可达。
        mediaType: imagePathMediaType(path) ?? 'image/png',
        name: basename(path),
        // 预览卡片的路径行：被读取的文件，作为
        // 绝对路径（剪贴板位图显示其临时导出文件）。
        path: resolve(path),
      },
      lease.generation,
    );
  };

  /** 将一个完整的图像操作入队（保存加同步绑定/插入）。把可见变更保留在链内，
   * 使终端拖放顺序不受附件存储延迟影响。拒绝会结算该链，避免一个坏文件
   * 卡住后续拖放。 */
  const enqueueImageWork = <T,>(work: () => Promise<T>): Promise<T> => {
    const queued = imageStageChainRef.current.then(work, work);
    imageStageChainRef.current = queued.then(
      () => undefined,
      () => undefined,
    );
    return queued;
  };

  /** 单个已暂存图像的成功提示。经过适配的粘贴会说明用户实际得到的内容
   *  （存储的尺寸、存储的格式、填充的 alpha）——写明它，是“已报告适配”
   *  与“被静默改写图像”之间的区别。 */
  const stagedImageNotice = (token: string, handle: StagedImageHandle): string => {
    const adjustment = handle.adjustment;
    if (adjustment === undefined) return t('input-image-pasted', { token });
    const details: string[] = [];
    if (adjustment.resized) {
      details.push(
        t('input-image-detail-resized', {
          width: adjustment.width,
          height: adjustment.height,
        }),
      );
    }
    if (adjustment.mediaType !== adjustment.sourceMediaType) {
      const from = mediaTypeLabel(adjustment.sourceMediaType);
      const to = mediaTypeLabel(adjustment.mediaType);
      details.push(
        adjustment.flattened
          ? t('input-image-detail-converted-flattened', { from, to })
          : t('input-image-detail-converted', { from, to }),
      );
    }
    // 调整总是描述尺寸变化或转换；其他任何情况
    // 保留普通通知，而不是空括号。' · ' 连接
    // 两种发布语言中的子句。
    if (details.length === 0) return t('input-image-pasted', { token });
    return t('input-image-pasted-adjusted', { token, detail: details.join(' · ') });
  };

  const discardStagedHandles = (handles: readonly StagedImageHandle[]): void => {
    for (const stageId of new Set(handles.map((handle) => handle.stageId))) {
      channel.discardStagedImage(stageId);
    }
  };

  /** 仅在暂存成功后才分配展示编号。现有原始
   * token（包括过期历史）会预留其编号，因此新图像
   * 绝不会在视觉上与其重号。计数器在同一
   * 会话世代内绝不倒退，这也保证了删除/撤销的安全。 */
  const bindStagedImage = (handle: StagedImageHandle, lease: DraftImageLease): string => {
    if (!draftImageLeaseIsCurrent(lease)) {
      // 保存已完成，但发起它的草稿已被提交，
      // 被替换或卸载。回收这个原本不可达的通道
      // 能力，而不是等待会话 FIFO 将其逐出。
      channel.discardStagedImage(handle.stageId);
      throw new Error('the draft changed while the image was being staged');
    }
    if (channel.hasStagedImage?.(handle.stageId) !== true) {
      throw new Error('the draft changed while the image was being staged');
    }
    let token = `[Image #${nextImageNumberRef.current}]`;
    while (valueRef.current.includes(token) || draftImagesRef.current.has(token)) {
      nextImageNumberRef.current += 1;
      token = `[Image #${nextImageNumberRef.current}]`;
    }
    nextImageNumberRef.current += 1;
    draftImagesRef.current.set(token, handle.stageId);
    return token;
  };

  /** 光标所在行索引；光标在最末尾时为 -1。 */
  const cursorLine = (text: string, cursorOffset: number) => {
    const before = text.slice(0, cursorOffset);
    return before.split('\n').length - 1;
  };
  /** 光标在其行内的列。 */
  const cursorColumn = (text: string, cursorOffset: number) => {
    const before = text.slice(0, cursorOffset);
    const line = before.split('\n').pop() ?? '';
    return line.length;
  };

  useInput(
    (input, key, event) => {
      if (selectionActive) return;
      // 编辑器往返以在……之前一个微任务恢复 stdin 结束
      // 结果落地——丢弃挤进该间隙的任何按键，以便提示的
      // setValue 绝不可覆盖新输入（反之亦然）。
      if (editorBusyRef.current) return;

      // Ctrl+Shift+E（可通过 /settings 重映射）：切换全屏草稿
      // 编辑器。在其他任何内容之前匹配，因此它在编辑时也有效
      // 以及从空闲提示中；selectionActive 已在上面返回。
      // 当该功能在 /settings 中关闭时拒绝。
      if (expandEnabled && actionMatches('expandEditor', input, key)) {
        event?.stopImmediatePropagation();
        toggleExpand();
        return;
      }

      // App 有意将一次 stdin 读取中解析出的每个按键在
      // 单次 React 更新。读取同步镜像，使每个事件看到
      // 该批次中前一事件产生的文本/光标位置。
      const value = valueRef.current;
      const cursor = cursorRef.current;
      const selection = selectionRef.current;

      // 与 Chat 更早的全局监听器共享本地 Esc 阶梯。
      if (key.escape && consumeLocalEscape()) {
        event.stopImmediatePropagation();
        return;
      }
      // 鼠标选区（拖拽 / Shift+点击 / 双击）：Backspace/Delete
      // 移除跨度；箭头/输入在下方各自的臂中处理。
      if ((key.backspace || key.delete) && selection) {
        // 移除选区是原子的：必须一步撤销，而不是折叠
        // 进入光标连续性规则原本会看到的任何内容。
        deleteInputRange(selection.start, selection.end, 'step');
        setSelectedCommand(0);
        setFileSelected(0);
        return;
      }

      // 折叠块：Esc 展开它 —— 它绝不得清除文本
      // 看起来像一行；在块尾按 Backspace / 在……按 Delete
      // 其头部用一个键删除整个块；←/→ 跳过
      // 原子块。输入永远不会展开它——光标位于其外部
      // 块，编辑落在其周围的可见文本中。
      const block = foldBlockRef.current;
      // 行级移动/编辑（↑/↓/Home/End/Ctrl+A/E/U/K/W）将
      // 块作为原子行：会落在其内部的边界
      // 钳制到其边缘。
      const clampRowStart = (pos: number) =>
        block && cursor >= block.end ? Math.max(pos, block.end) : pos;
      const clampRowEnd = (pos: number) =>
        block && cursor <= block.start ? Math.min(pos, block.start) : pos;
      if (block) {
        if ((key.backspace && cursor === block.end) || (key.delete && cursor === block.start)) {
          const next = value.slice(0, block.start) + value.slice(block.end);
          updateFoldBlock(null);
          setInput(next, block.start, 'step', block);
          setSelectedCommand(0);
          setFileSelected(0);
          return;
        }
        if (key.leftArrow && cursor === block.end) {
          setInput(value, block.start);
          return;
        }
        if (key.rightArrow && cursor === block.start) {
          setInput(value, block.end);
          return;
        }
      }

      // 当前文本的字素边界：每次光标移动 / 删除
      // 下方会吸附到这些偏移之一（绝不在簇中间）。
      const bounds = graphemeBoundaries(value);

      /** 在光标处插入文本（输入、粘贴）并关闭浮层。活动选区会被插入内容
       *  替换（标准编辑器语义）。返回插入偏移，以便调用方推导插入的
       *  区间（粘贴折叠）。 */
      const insertAtCaret = (text: string, undo: UndoMode = 'group'): number => {
        if (helpOpen) onToggleHelp();
        const sel = selectionRef.current;
        const at = sel ? sel.start : cursor;
        const next = sel
          ? value.slice(0, sel.start) + text + value.slice(sel.end)
          : value.slice(0, cursor) + text + value.slice(cursor);
        // 替换选区是原子操作（如同删除选区）：被替换的片段
        // 不得折叠进周围的已输入片段。
        setInput(next, at + text.length, sel ? 'step' : undo);
        setSelectedCommand(0);
        setFileSelected(0);
        return at;
      };

      // 括号粘贴（终端粘贴——Ctrl+Shift+V / 右键）：插入
      // 在移除终端控制符并展开制表符后位于插入符处。
      // 换行符仍是数据——它们不是 Enter——因此该分支先于
      // 整行提交规则。
      if (event?.isPasted && input.length > 0) {
        const text = sanitizePastedText(input.replace(/\r\n/g, '\n').replace(/\r/g, '\n'));
        // 桌面拖放会作为粘贴文本到达 TUI（Ghostty 转发
        // 通过 PTY 的 Shell.escape(path)，无丢弃边界）。只有
        // 确为单个明确存在的本地图像路径的粘贴会暂存为
        // 图像；任何解析/状态/暂存失败都会原样插入文本。
        const droppedPath = parsePastedImagePath(text);
        if (droppedPath !== null) {
          const lease = captureDraftImageLease();
          if (helpOpen) onToggleHelp();
          setSelectedCommand(0);
          setFileSelected(0);
          void enqueueImageWork(async () => {
            const handle = await stageImagePath(droppedPath, lease);
            const token = bindStagedImage(handle, lease);
            // Bind 和 insert 共享此同步延续：setInput 的
            // sidecar 修剪永远不会观察到已绑定但不可见的 token。
            insertClipboardAtCaret(`${token} `);
            channel.notify(stagedImageNotice(token, handle), { timeoutMs: 2500 });
          }).catch(() => {
            if (!draftImageLeaseIsCurrent(lease)) return;
            // 真实的路径/读取/暂存失败会保留终端粘贴为文本。
            // 已撤销的租约在上方处理，且不得编辑更新的草稿。
            insertClipboardAtCaret(text);
          });
          return;
        }
        // 一次粘贴是一个撤销步骤，无论它携带多少字符。
        const at = insertAtCaret(text, 'step');
        // 大段粘贴立即变成折叠块（悬停可窥视
        // 对它）；现有块会被新粘贴的范围替换。
        // 展开的编辑器从不折叠 — 粘贴到那里是纯文本
        // （折叠语义会把光标钳制到粘贴范围之外）。
        if (!expandedRef.current && isBigInput(text))
          updateFoldBlock({ start: at, end: at + text.length });
        return;
      }

      // 剪贴板粘贴（默认 Ctrl+V / Cmd+V，另有 Alt+V 别名用于
      // 拦截 Ctrl+V 的终端——组合可通过……由用户重映射
      // /settings）：原始模式将按键交给应用，因此剪贴板是
      // 在此读取——文本、文件管理器复制文件时的文件路径，或
      // 剪贴板持有原始图像时的导出临时文件路径。
      if (actionMatches('paste', input, key)) {
        if (clipboardBusyRef.current) return;
        const lease = captureDraftImageLease();
        // 预先匹配 insertAtCaret 的 overlay/选择关闭行为：该
        // 下方的异步延续只设置 value/cursor，因此落地的粘贴
        // 当帮助叠加层打开时会否则插入到其后。
        if (helpOpen) onToggleHelp();
        setSelectedCommand(0);
        setFileSelected(0);
        clipboardBusyRef.current = true;
        void readClipboard()
          .then(async (content) => {
            // 每个 `kind: image` 路径都是此……拥有的私有临时导出
            // 粘贴，包括附件配置……的 TIFF/BMP/SVG 格式
            // 无法暂存。归属不得依赖格式支持。
            const temporaryImagePath = content?.kind === 'image' ? content.path : undefined;
            try {
              if (!draftImageLeaseIsCurrent(lease)) return;
              if (content === null) {
                channel.notify(t('input-clipboard-empty'), { color: 'warning' });
                return;
              }
              if (content.kind === 'unavailable') {
                channel.notify(
                  t(
                    content.wsl === true
                      ? 'input-clipboard-unavailable-wsl'
                      : 'input-clipboard-unavailable',
                  ),
                  { color: 'warning' },
                );
                return;
              }
              if (content.kind === 'image') {
                if (imagePathMediaType(content.path) === undefined) {
                  channel.notify(t('input-image-format-unsupported'), {
                    color: 'warning',
                    timeoutMs: 5000,
                  });
                  return;
                }
                try {
                  await enqueueImageWork(async () => {
                    const handle = await stageImagePath(content.path, lease);
                    const token = bindStagedImage(handle, lease);
                    insertClipboardAtCaret(`${token} `);
                    channel.notify(stagedImageNotice(token, handle), { timeoutMs: 2500 });
                  });
                } catch (error: unknown) {
                  if (!draftImageLeaseIsCurrent(lease)) return;
                  const message = error instanceof Error ? error.message : String(error);
                  channel.notify(t('input-image-paste-failed', { err: message }), {
                    color: 'warning',
                    timeoutMs: 5000,
                  });
                }
                return;
              }
              if (content.kind === 'files') {
                // 从 Finder/Explorer 复制的图像文件像剪贴板一样暂存
                // 位图（macOS furl 只提供一张）。其他文件保留
                // 引用/@ 路径插入，且暂存失败的图像会落回
                // 回其 `@` 引用 —— mention 管道仍
                // 提交时附加它。
                let insertedStaged = false;
                try {
                  insertedStaged = await enqueueImageWork(async () => {
                    const maxImages = channel.stagedImageLimits?.()?.maxImagesPerMessage ?? 0;
                    const { parts, staged, failure, failureCode } = await stageClipboardFilePaths(
                      content.paths,
                      (path) => stageImagePath(path, lease),
                      (filePath) => formatClipboardInsert({ kind: 'files', paths: [filePath] }),
                      Math.max(0, maxImages - draftImagesRef.current.size),
                    );
                    if (!draftImageLeaseIsCurrent(lease)) {
                      discardStagedHandles(staged);
                      return true;
                    }
                    const boundTokens: string[] = [];
                    try {
                      const rendered = parts.map((part) => {
                        if (part.kind === 'text') return part.value;
                        const token = bindStagedImage(part.value, lease);
                        boundTokens.push(token);
                        return token;
                      });
                      if (failure !== '') {
                        const message =
                          failureCode === 'image-limit' ? t('input-image-paste-limit') : failure;
                        channel.notify(t('input-image-paste-failed', { err: message }), {
                          color: 'warning',
                          timeoutMs: 5000,
                        });
                      }
                      if (boundTokens.length === 0) return false;
                      // 所有绑定及其可见标签一起进入；
                      // 在较早文件保存期间输入无法剪除一个。
                      insertClipboardAtCaret(`${rendered.join(' ')} `);
                      // 一个批次无法在一行中逐项列出每张图像，但它必须
                      // 仍表明其中一些未按粘贴内容存储。
                      const adapted = staged.filter(
                        (handle) => handle.adjustment !== undefined,
                      ).length;
                      channel.notify(
                        boundTokens.length === 1
                          ? stagedImageNotice(boundTokens[0]!, staged[0]!)
                          : adapted > 0
                            ? t('input-images-staged-adapted', {
                                count: boundTokens.length,
                                adapted,
                              })
                            : t('input-images-staged', { count: boundTokens.length }),
                        { timeoutMs: 2500 },
                      );
                      return true;
                    } catch (error) {
                      for (const token of boundTokens) draftImagesRef.current.delete(token);
                      discardStagedHandles(staged);
                      throw error;
                    }
                  });
                } catch (error: unknown) {
                  if (!draftImageLeaseIsCurrent(lease)) return;
                  const message = error instanceof Error ? error.message : String(error);
                  channel.notify(t('input-image-paste-failed', { err: message }), {
                    color: 'warning',
                    timeoutMs: 5000,
                  });
                }
                if (insertedStaged) return;
                // 未暂存任何内容：落到原样文件插入。
              }
              if (!draftImageLeaseIsCurrent(lease)) return;
              // 针对实时输入状态插入：上方的读取解析了
              // 异步进行，用户可能在等待期间已输入内容。
              const text = sanitizePastedText(formatClipboardInsert(content));
              const { at } = insertClipboardAtCaret(text);
              // 与括号粘贴相同的折叠 — 但绝不在展开的
              // 编辑器（那里是纯文本，参见 isPasted 分支）。
              if (!expandedRef.current && isBigInput(text))
                updateFoldBlock({ start: at, end: at + text.length });
            } finally {
              // 剪贴板位图是此次粘贴拥有的私有临时导出，
              // 绝非持久附件存储。成功时清理它们，
              // 拒绝、草稿失效和会话替换同样如此。
              if (temporaryImagePath !== undefined) {
                await unlink(temporaryImagePath).catch(() => undefined);
              }
            }
          })
          .catch(() => {
            if (!draftImageLeaseIsCurrent(lease)) return;
            channel.notify(t('input-clipboard-read-failed'), { color: 'warning' });
          })
          .finally(() => {
            // 被拒绝的读取绝不可卡住 Ctrl+V 在余下的
            // 会话。
            clipboardBusyRef.current = false;
          });
        return;
      }

      // 帮助对修饰键和每种 Enter 变体都是模态的。粘贴
      // 上方分支是有意的例外：粘贴关闭 Help 并
      // 可见地插入。
      // 在此吞掉，避免编辑器/提交/中断分支修改隐藏的
      // 输入组件或工作回合状态；普通输入仍会在下方关闭 Help。
      if (
        helpOpen &&
        !key.escape &&
        (key.ctrl ||
          key.meta ||
          key.super ||
          key.return ||
          input.includes('\n') ||
          input.includes('\r'))
      ) {
        event.stopImmediatePropagation();
        return;
      }

      // Ctrl+G（可通过 /settings 重映射）：在……中编辑当前草稿
      // $VISUAL/$EDITOR（issue #123，readline 的 edit-and-execute-command）。
      // 草稿写入临时文件，终端交给编辑器
      // （Ink 的备用屏交接），保存的文本在返回时替换输入
      // 它不同。该工具将每种失败映射为一个结果，但
      // 此处的 catch/finally 是硬保证：被拒绝的 promise 必须
      // 绝不终止进程，且 busy 标志必须始终清除，否则
      // 编辑器键永远保持锁定。
      if (actionMatches('editor', input, key)) {
        // 打开编辑器会立即开始新的异步草稿生命周期：
        // 在终端交接前围住更早的粘贴，但保留已经
        // 绑定图像能力。下面的 setInput 只修剪用户
        // 在编辑器中实际移除。
        syncImageGeneration();
        advanceDraftRevision();
        const editorLease = captureDraftImageLease();
        editorBusyRef.current = true;
        void (async () => {
          try {
            const outcome = await editInExternalEditor(value);
            // 会话切换、清除、历史恢复和卸载都会
            // 撤销此次编辑器往返。绝不要将其旧草稿写入
            // 终端交接返回后的较新 composer。
            if (!draftImageLeaseIsCurrent(editorLease)) return;
            if (outcome.kind === 'edited') {
              // 在清除块之前先快照：回填是一次撤销
              // 步骤（D4），且 Ctrl+Z 必须恢复草稿……的折叠胶囊
              // 曾有的，而不是已清除的 null。
              const beforeBlock = foldBlockRef.current;
              updateFoldBlock(null);
              setInput(outcome.text, outcome.text.length, 'step', beforeBlock);
              setSelectedCommand(0);
              setFileSelected(0);
            } else if (outcome.kind === 'unavailable') {
              channel.notify(t('input-editor-unavailable'), { color: 'warning' });
            } else if (outcome.kind === 'failed') {
              channel.notify(t('input-editor-failed', { name: outcome.message }), {
                color: 'warning',
              });
            }
          } catch {
            if (!draftImageLeaseIsCurrent(editorLease)) return;
            channel.notify(t('input-editor-failed', { name: 'unknown' }), {
              color: 'warning',
            });
          } finally {
            editorBusyRef.current = false;
          }
        })();
        return;
      }

      // Ctrl+J 是可移植的多行回退，当终端无法
      // 在 Enter 上报告修饰键。旧式终端发送裸 LF（`enter`），
      // 而 kitty/modifyOtherKeys 将其编码为精确的 Ctrl+J 键。
      const isCtrlJ = input === 'j' && key.ctrl && !key.shift && !key.meta && !key.super;
      if ((input === '\n' && event?.keypress.name === 'enter') || isCtrlJ) {
        insertAtCaret('\n');
        return;
      }

      // 来自 Windows ConPTY 管道的整行输入（cmd 批处理 -> node）：
      // 末尾的 CR/LF 标记一整行可提交。裸 CR/CRLF 会
      // Enter，而真正的多字符管道行保留旧式的直接提交
      // 路径。展开编辑器将管道行视为数据 — CR/LF
      // 规范化为 '\n' 并插入（在那里发送需要 Ctrl+Enter），因此
      // 快速批处理绝不会将原始 '\r' 倒入草稿。
      if (input.includes('\n') || input.includes('\r')) {
        if (expandedRef.current) {
          insertAtCaret(sanitizeEditableText(input.replace(/\r\n/g, '\n').replace(/\r/g, '\n')));
          return;
        }
        if (/^[\r\n]+$/.test(input)) {
          handleEnter();
          return;
        }
        const line = (value + input).trim();
        // 未就绪：该行先成为草稿，这样被拒绝的命令仍保留它。
        if (channel.ready === false) setInput(line);
        if (/^[\/、／]/u.test(line)) {
          const matches = channel.commandCompletions(line);
          if (matches.length === 1) {
            dispatchCompletion(matches[0]!.commandLine, 'submit');
            return;
          }
        }
        if (tryRunCommand(line)) return;
        if (channel.ready === false) {
          notifyNotReady();
          return;
        }
        submitText(line);
        return;
      }
      if (key.return && isMod(key)) {
        // Ctrl+Enter / Cmd+Enter：在展开的编辑器中，这是显式的
        // 发送（Enter 在那里插入换行，因此发送需要自己的按键）；
        // 内联时它会中断运行中的轮次并处理此消息
        // 立即（Windows Terminal 发送 CSI 13;5u / 13;1;5u）。
        if (expandedRef.current) {
          submitFromEditor();
        } else {
          interruptSend();
        }
        return;
      }
      if (key.return && (key.shift || key.meta)) {
        // Shift+Enter / Option+Enter：在光标处插入换行
        // （多行输入）。仅当终端……时 Shift+Enter 才会到达
        // 支持扩展按键报告（kitty/modifyOtherKeys 白名单在
        // ink/terminal.ts）；Option+Enter (ESC CR) 是在终端上的回退
        // 无法报告 shift 的——例如 macOS Terminal.app（issue #110）。
        insertAtCaret('\n');
        return;
      }
      if (key.return && expandedRef.current) {
        // 展开编辑器：普通 Enter 插入换行（文本编辑器
        // 语义——长草稿编辑绝不能误触发发送）。该
        // 上面的 shift/meta 变体已是换行；Ctrl+Enter 发送。
        insertAtCaret('\n');
        return;
      }
      if (key.return) {
        handleEnter();
        return;
      }
      // 帮助在编辑器上方是模态的。Backtab 不得循环会话
      // 模式隐于其后，且普通 Tab 没有 Help 动作。
      if (helpOpen && key.tab) {
        event.stopImmediatePropagation();
        return;
      }
      // 补全菜单像普通 Tab 一样拥有 Backtab；不要修改
      // 用户选择候选时的后台会话模式。
      if (key.tab && key.shift && (fileOverlayOpen || overlayOpen)) {
        event.stopImmediatePropagation();
        return;
      }
      // Shift+Tab cycles the configured session modes (default: 默认 →
      // 计划模式 → 完全访问; each mode bundles plan/sandbox/approval atoms —
      // 参见 `modes` 配置）。必须位于全屏编辑器的 Tab
      // 缩进分支，使展开的编辑器也参与该循环——
      // 解析器将 backtab 报告为 key.tab + key.shift。
      if (key.tab && key.shift) {
        // 没有原生模式的后端无可循环（能力
        // 测试桩上缺失的快照 = MOSS）。
        if (
          (channel.backendCapabilities as Channel['backendCapabilities'] | undefined)?.modes ===
          false
        ) {
          channel.notify(t('capability-unavailable-backend', { name: 'mode' }), {
            color: 'warning',
            timeoutMs: 4000,
          });
          return;
        }
        // 无论哪种情况该键都会被消费。`cycleMode` 在……内部是尽力而为的
        // 通道，但此处丢弃的拒绝会成为 unhandledRejection
        // （进程守卫会重新抛出所有非 React #185 的错误），并且
        // 未处理的 rejection 会在会话仍打开时杀死 TUI——
        // 因此调用方保留自己的 catch，而不是 `void` 掉
        // promise（同级的 `/permission` 入口点也这样做）。
        void channel.cycleMode().catch((error: unknown) => {
          channel.notify(
            t('mode-switch-failed', {
              err: error instanceof Error ? error.message : String(error),
            }),
            {
              color: 'error',
              timeoutMs: 8000,
            },
          );
        });
        return;
      }
      // 展开编辑器：普通 Tab 插入缩进；Shift+Tab 已由
      // 上方，因此永远不会消失在全屏遮盖之后。
      if (expandedRef.current && key.tab) {
        if (!key.shift) insertAtCaret('    ');
        return;
      }
      if (key.tab && fileOverlayOpen) {
        const file = mentionMatches[mentionSelected];
        if (file) acceptMention(file);
        return;
      }
      if (key.tab && overlayOpen) {
        const command = suggestions[selectedCommand];
        if (command && value === completionInput) {
          updateFoldBlock(null);
          acceptCommandCompletion(command);
        }
        return;
      }
      // 模型工作时按 Tab = 排入该轮次之后（followup），
      // 不同于 Enter 的 steer（MOSS 的"tab to queue message"）。
      if (key.tab && channel.working && value.trim() !== '') {
        queueSend(value);
        return;
      }
      // 帮助是视口，而非提示历史。它有意拥有每个
      // 可见时的垂直导航事件；否则 Up/Down 会静默地
      // 遍历输入历史，而被裁剪的命令行仍不可达。
      if (helpOpen) {
        const page = Math.max(1, helpViewportHeight - 2);
        if (key.upArrow || key.wheelUp) {
          helpScrollRef.current?.scrollBy(key.wheelUp ? -3 : -1);
          event.stopImmediatePropagation();
          return;
        }
        if (key.downArrow || key.wheelDown) {
          helpScrollRef.current?.scrollBy(key.wheelDown ? 3 : 1);
          event.stopImmediatePropagation();
          return;
        }
        if (key.pageUp || key.pageDown) {
          helpScrollRef.current?.scrollBy(key.pageUp ? -page : page);
          event.stopImmediatePropagation();
          return;
        }
        if (key.home) {
          helpScrollRef.current?.scrollTo(0);
          event.stopImmediatePropagation();
          return;
        }
        if (key.end) {
          // 使用故意超大的绝对目标，而不是
          // sticky-bottom 路径：紧凑 Help 可能仍在测量嵌套
          // 此次提交中的部分，而 ScrollBox 的渲染钳制解析
          // 将目标设为精确的当前最大值，无需后续帧。
          helpScrollRef.current?.scrollTo(Number.MAX_SAFE_INTEGER);
          event.stopImmediatePropagation();
          return;
        }
      }
      if (key.meta && key.upArrow) {
        // Alt+Up：拉回最后一条待处理消息以供编辑。
        pullBackLast();
        return;
      }
      if (key.upArrow) {
        // 当有行被高亮时，停靠队列选择器拥有 ↑
        // （与 MOSS 对齐："按上键选择排队消息以
        // 编辑”）；遍历会在停靠区环绕。REF 驱动它：一个
        // stdin 读取可能携带多个 ↑（按键重复 / 合并
        // 终端），而状态值会把每个处理器固定在
        // 批处理到同一行 —— N 次按下折叠为一步。
        if (dockSelectedRef.current !== null) {
          const current = dockSelectedRef.current;
          setDockSelected(current <= 0 ? dockCount - 1 : current - 1);
          return;
        }
        // 历史遍历会占用方向键，直到回到草稿：一个
        // 召回的条目本身可以打开 @ 菜单或斜杠菜单（例如
        // `/model`），而让覆盖层在此导航会使暂存的
        // 草稿 — Down 会循环菜单行，而不是往回走。
        if (fileOverlayOpen && historyIndex.current < 0) {
          setFileSelected((index) => (index <= 0 ? mentionMatches.length - 1 : index - 1));
          return;
        }
        // 有折叠块时，尾部的光标遍历 TAIL 的行
        // （块是一个原子行）；第一个尾部行跨过
        // 块到其头部。
        if (block && cursor >= block.end) {
          const tailCursor = cursor - block.end;
          const line = cursorLine(tail, tailCursor);
          if (line > 0) {
            const upToLineStart = tail.lastIndexOf('\n', tailCursor - 1);
            const prevLineStart =
              upToLineStart <= 0 ? 0 : tail.lastIndexOf('\n', upToLineStart - 1) + 1;
            const prevLine = tail.slice(prevLineStart, upToLineStart);
            setInput(
              value,
              block.end + prevLineStart + Math.min(cursorColumn(tail, tailCursor), prevLine.length),
            );
            return;
          }
          setInput(value, block.start);
          return;
        }
        const line = cursorLine(value, cursor);
        if (line > 0) {
          // 移到上一行，并钳制到其长度。
          const upToLineStart = value.lastIndexOf('\n', cursor - 1);
          const prevLineStart =
            upToLineStart <= 0 ? 0 : value.lastIndexOf('\n', upToLineStart - 1) + 1;
          const prevLine = value.slice(prevLineStart, upToLineStart);
          setInput(value, prevLineStart + Math.min(cursorColumn(value, cursor), prevLine.length));
          return;
        }
        if (overlayOpen && historyIndex.current < 0) {
          setSelectedCommand((index) => (index <= 0 ? suggestions.length - 1 : index - 1));
          return;
        }
        // 空闲且停靠队列存在时，空草稿会将 ↑ 带入停靠
        // 选择器，优先于历史遍历（与 MOSS 对齐）。任何草稿
        // 保持 ↑ 为光标移动；上方菜单保持其优先级。
        if (
          value === '' &&
          !channel.working &&
          !expandedRef.current &&
          !overlayOpen &&
          !fileOverlayOpen &&
          dockCount > 0
        ) {
          setDockSelected(dockCount - 1);
          return;
        }
        // 遍历中途切换工作区会保留遍历开始时的草稿：
        // 编辑器显示上一个项目的条目，而不是新草稿。
        const interrupted = seedHistory();
        if (history.current.length === 0) {
          if (interrupted) restoreHistoryDraft();
          return;
        }
        if (interrupted) {
          historyIndex.current = history.current.length - 1;
        } else if (historyIndex.current < 0) {
          historyDraft.current = {
            text: value,
            images: imageRefsFor(value),
          };
          historyIndex.current = history.current.length - 1;
        } else {
          historyIndex.current = Math.max(0, historyIndex.current - 1);
        }
        const entry = history.current[historyIndex.current];
        if (entry === undefined) return;
        retractRecalledCopy(entry.text);
        updateFoldBlock(null);
        restoreDraftImages(entry);
        setInput(entry.text, entry.text.length, 'silent');
        return;
      }
      if (key.downArrow) {
        // 停靠队列选择器也拥有 ↓（在停靠区周围向下循环；
        // REF，因此一批 ↓ 每次按键前进一行 — 见 ↑）。
        if (dockSelectedRef.current !== null) {
          const current = dockSelectedRef.current;
          setDockSelected(current >= dockCount - 1 ? 0 : current + 1);
          return;
        }
        // 与上方 ↑ 相同的历史遍历归属。
        if (fileOverlayOpen && historyIndex.current < 0) {
          setFileSelected((index) => (index >= mentionMatches.length - 1 ? 0 : index + 1));
          return;
        }
        // 尾部侧 ↑ 遍历的镜像：有折叠块时插入符遍历
        // 尾部的行；超过其最后一行后，它会落到
        // 下方的覆盖层/历史处理。
        if (block && cursor >= block.end) {
          const tailCursor = cursor - block.end;
          const line = cursorLine(tail, tailCursor);
          const lines = tail.split('\n');
          if (line < lines.length - 1) {
            const nextLineStart = tail.indexOf('\n', tailCursor) + 1;
            const nextLineEnd = tail.indexOf('\n', nextLineStart);
            const nextLine = tail.slice(
              nextLineStart,
              nextLineEnd === -1 ? tail.length : nextLineEnd,
            );
            setInput(
              value,
              block.end + nextLineStart + Math.min(cursorColumn(tail, tailCursor), nextLine.length),
            );
            return;
          }
        } else if (block && cursor <= block.start) {
          // 头部侧：遍历 HEAD 的行；其最后一行跨过
          // 块到尾部（多行输入绝不进入历史）。
          const line = cursorLine(head, cursor);
          const lines = head.split('\n');
          if (line < lines.length - 1) {
            const nextLineStart = head.indexOf('\n', cursor) + 1;
            const nextLineEnd = head.indexOf('\n', nextLineStart);
            const nextLine = head.slice(
              nextLineStart,
              nextLineEnd === -1 ? head.length : nextLineEnd,
            );
            setInput(value, nextLineStart + Math.min(cursorColumn(head, cursor), nextLine.length));
            return;
          }
          setInput(value, block.end);
          return;
        }
        const line = cursorLine(value, cursor);
        const lines = value.split('\n');
        if (line < lines.length - 1) {
          const nextLineStart = value.indexOf('\n', cursor) + 1;
          const nextLineEnd = value.indexOf('\n', nextLineStart);
          const nextLine = value.slice(
            nextLineStart,
            nextLineEnd === -1 ? value.length : nextLineEnd,
          );
          setInput(value, nextLineStart + Math.min(cursorColumn(value, cursor), nextLine.length));
          return;
        }
        if (overlayOpen && historyIndex.current < 0) {
          setSelectedCommand((index) => (index >= suggestions.length - 1 ? 0 : index + 1));
          return;
        }
        // 被工作区切换打断的遍历在新……中没有位置
        // 项目的列表；↓ 仅结束它并返回草稿。
        if (seedHistory()) {
          restoreHistoryDraft();
          return;
        }
        if (historyIndex.current < 0) return;
        if (historyIndex.current >= history.current.length - 1) {
          restoreHistoryDraft();
        } else {
          historyIndex.current += 1;
          const entry = history.current[historyIndex.current];
          if (entry !== undefined) {
            restoreDraftImages(entry);
            setInput(entry.text, entry.text.length, 'silent');
          }
        }
        return;
      }
      if ((isMod(key) || key.meta) && key.leftArrow) {
        // 跳到上一个词边界（readline alt+b）。必须位于
        // 裸箭头臂：Ctrl+Left 到达为 leftArrow + ctrl。活动的
        // 选择会先折叠到其 START 边缘（编辑器语义）。
        const sel = selectionRef.current;
        setInput(value, sel ? sel.start : wordBoundaryLeft(value, cursor));
        return;
      }
      if ((isMod(key) || key.meta) && key.rightArrow) {
        // 跳到下一个单词边界（readline alt+f）。
        const sel = selectionRef.current;
        setInput(value, sel ? sel.end : wordBoundaryRight(value, cursor));
        return;
      }
      if (key.leftArrow) {
        // 在空提示上按 ← 打开会话管理器；调用方决定
        // 后端能否先将会话置于后台。
        // （命令/文件覆盖层都意味着非空文本，因此无需额外
        // 需要帮助菜单之外的关卡）。
        if (value.length === 0 && !helpOpen) {
          onBackgroundRequest?.();
          return;
        }
        // 字素步进：跳过整个簇（代理对、ZWJ emoji、
        // 组合标记），因此光标绝不落在其中。带有
        // 选择，改为折叠到其起始边缘。
        const sel = selectionRef.current;
        setInput(value, sel ? sel.start : previousGraphemeBoundary(bounds, cursor));
        return;
      }
      if (key.rightArrow) {
        const sel = selectionRef.current;
        setInput(value, sel ? sel.end : nextGraphemeBoundary(bounds, cursor));
        return;
      }
      if (key.backspace && !key.meta) {
        if (cursor === 0) return;
        const start = previousGraphemeBoundary(bounds, cursor);
        deleteInputRange(start, cursor);
        return;
      }
      if (key.delete) {
        const end = nextGraphemeBoundary(bounds, cursor);
        if (end === cursor) return;
        deleteInputRange(cursor, end);
        return;
      }
      if (key.home) {
        // 当前行的起始位置（该块是一行原子行）。
        const lineStart = clampRowStart(value.lastIndexOf('\n', cursor - 1) + 1);
        setInput(value, lineStart);
        return;
      }
      if (key.end) {
        // 当前行的末尾。
        const nextLine = value.indexOf('\n', cursor);
        setInput(value, nextLine === -1 ? value.length : clampRowEnd(nextLine));
        return;
      }
      if (isMod(key) && input === 'a') {
        const lineStart = clampRowStart(value.lastIndexOf('\n', cursor - 1) + 1);
        setInput(value, lineStart);
        return;
      }
      if (isMod(key) && input === 'e') {
        const nextLine = value.indexOf('\n', cursor);
        setInput(value, nextLine === -1 ? value.length : clampRowEnd(nextLine));
        return;
      }
      if (isMod(key) && input === 'u') {
        // 删除到行首（绝不进入块内）。
        const lineStart = clampRowStart(value.lastIndexOf('\n', cursor - 1) + 1);
        deleteInputRange(lineStart, cursor);
        return;
      }
      if (isMod(key) && input === 'k') {
        // 删除到行尾（绝不进入块内）。
        const nextLine = value.indexOf('\n', cursor);
        const end = nextLine === -1 ? value.length : clampRowEnd(nextLine);
        deleteInputRange(cursor, end);
        return;
      }
      if (actionMatches('undo', input, key)) {
        // 词级草稿撤销（可通过 /settings 重映射）。只有提示
        // 草稿有撤销空间：当键盘由面板或……拥有时
        // 对话框时此处理器不活动（useInput isActive），而空的
        // 栈为空操作，而不是回退选择器。
        undoDraft();
        return;
      }
      if ((isMod(key) && input === 'w') || (key.meta && key.backspace)) {
        // 删除光标前的单词：readline 的空白分隔
        // 规则（跳过尾随空白，然后是单词）。ICU/CJK
        // 替代方案是单独的编辑器 UX 变更，不属于草稿撤销的一部分。
        // 删除起点绝不跨越进入块内。
        deleteInputRange(clampRowStart(wordBoundaryLeft(value, cursor)), cursor);
        return;
      }
      // ── vim 模式（`/vim`） ──────────────────────────────────────────────
      // INSERT 子模式：仅拦截 Esc（返回 NORMAL——常规的
      // clear/rewind 的 Esc 语义在 vim 开启期间保持禁用）。
      // NORMAL 子模式：裸字符和 Esc 是 vim 键；help/command/
      // 文件覆盖层、修饰组合、Tab、Enter、方向键及其他
      // 结构化按键保留其现有处理程序。
      /**
       * 推进一步 vim NORMAL 模式操作。Vim 编辑从不触碰草稿栈：
       * `u` 和 `Ctrl+Z` 是两条独立的历史（见 {@link vimUndoRef}）。
       */
      const vimPushUndo = (): void => {
        const images = imageRefsFor(valueRef.current);
        const evicted =
          vimUndoRef.current.length >= UNDO_LIMIT ? vimUndoRef.current.shift() : undefined;
        vimUndoRef.current.push({ text: valueRef.current, cursor: cursorRef.current, images });
        if (evicted !== undefined) {
          discardUnretainedImages(evicted.images.map((image) => image.stageId));
        }
      };
      const vimNormalEdit = (next: string, cursorOffset: number) => {
        updateFoldBlock(null);
        setInput(next, cursorOffset, 'silent');
        setSelectedCommand(0);
        setFileSelected(0);
      };
      const vimDeleteRange = (start: number, end: number): void => {
        if (start >= end) return;
        vimPushUndo();
        updateFoldBlock(null);
        deleteInputRange(start, end, 'silent');
        setSelectedCommand(0);
        setFileSelected(0);
      };
      const handleVimNormal = (input: string) => {
        // 一个 stdin 批次可以将多个裸键合并为单个事件
        // （快速输入），因此重新读取同步镜像并重新计算
        // 字素边界：批次中的每个键都作用于
        // 其前驱产生的文本/插入符（外层 `value`/`cursor`/
        // `bounds` 仅反映批中的第一个按键）。
        const value = valueRef.current;
        const cursor = cursorRef.current;
        const bounds = graphemeBoundaries(value);
        const pending = vimPendingRef.current;
        vimPendingRef.current = '';
        // 操作符挂起（`d`）：第二个按键选择目标。
        if (pending === 'd') {
          switch (input) {
            case 'd': {
              // 删除整行，包括换行（vim `dd`）；
              // 最后一行没有换行 —— 其内容被清除
              const lineStart = vimLineStart(value, cursor);
              const lineEnd = vimLineEnd(value, cursor);
              const end = lineEnd < value.length ? lineEnd + 1 : lineEnd;
              vimDeleteRange(lineStart, end);
              return;
            }
            case '$': {
              // 删除至行尾
              const end = vimLineEnd(value, cursor);
              vimDeleteRange(cursor, end);
              return;
            }
            case '0':
            case '^': {
              // 删除至行首
              const start =
                input === '^' ? vimLineFirstNonBlank(value, cursor) : vimLineStart(value, cursor);
              vimDeleteRange(start, cursor);
              return;
            }
            case 'w': {
              // 删除至词尾
              const end = vimWordEnd(value, cursor);
              vimDeleteRange(cursor, end);
              return;
            }
            default:
              return; // 无法识别的第二个按键：取消操作符，丢弃它
          }
        }
        switch (input) {
          case 'h':
            setInput(value, previousGraphemeBoundary(bounds, cursor));
            return;
          case 'l':
            setInput(value, nextGraphemeBoundary(bounds, cursor));
            return;
          case 'j': {
            // 下移一行（单行输入：无操作）
            const line = cursorLine(value, cursor);
            const lines = value.split('\n');
            if (line >= lines.length - 1) return;
            const col = Math.min(cursorColumn(value, cursor), (lines[line + 1] ?? '').length);
            setInput(value, vimLineEnd(value, cursor) + 1 + col);
            return;
          }
          case 'k': {
            // 上移一行
            const line = cursorLine(value, cursor);
            if (line <= 0) return;
            const lines = value.split('\n');
            const col = Math.min(cursorColumn(value, cursor), (lines[line - 1] ?? '').length);
            const prevStart = vimLineStart(value, vimLineStart(value, cursor) - 1);
            setInput(value, prevStart + col);
            return;
          }
          case '0': {
            setInput(value, vimLineStart(value, cursor));
            return;
          }
          case '^': {
            setInput(value, vimLineFirstNonBlank(value, cursor));
            return;
          }
          case '$': {
            setInput(value, vimLineEnd(value, cursor));
            return;
          }
          case 'w':
            setInput(value, vimWordForward(value, cursor));
            return;
          case 'b':
            setInput(value, vimWordBackward(value, cursor));
            return;
          case 'x': {
            // 删除光标处的字符；在最末尾
            // 文本删除最后一个字符（vim：光标位于
            // `$` 后的最后一个字符，因此 `x` 仍必须删除它）。相同规则
            // 当光标正好位于草稿中间的 '\n' 之前时 — 在 `$` 之后
            // 光标在该行最后一个字符上时，`x` 必须删除那个
            // 字符，而非换行（那会合并行）。
            if (cursor > 0 && (cursor === value.length || value[cursor] === '\n')) {
              const start = previousGraphemeBoundary(bounds, cursor);
              vimDeleteRange(start, cursor);
              return;
            }
            const end = nextGraphemeBoundary(bounds, cursor);
            if (end === cursor) return;
            vimDeleteRange(cursor, end);
            return;
          }
          case 'X': {
            // 删除光标前的字符
            if (cursor === 0) return;
            const start = previousGraphemeBoundary(bounds, cursor);
            vimDeleteRange(start, cursor);
            return;
          }
          case 'd':
            vimPendingRef.current = 'd';
            return;
          case 'u': {
            // 撤销上一次 vim 编辑（其自有栈，而非 Ctrl+Z 的）
            syncImageGeneration();
            const prev = vimUndoRef.current.pop();
            if (prev === undefined) return;
            advanceDraftRevision();
            replaceDraftImages(prev.images);
            updateFoldBlock(null);
            setInput(prev.text, prev.cursor, 'silent');
            setSelectedCommand(0);
            setFileSelected(0);
            return;
          }
          case 'i': // 在光标处插入
            vimInsertRef.current = true;
            setVimInsert(true);
            return;
          case 'I': {
            // 在该行首个非空字符处插入（vim `I`）
            setInput(value, vimLineFirstNonBlank(value, cursor));
            vimInsertRef.current = true;
            setVimInsert(true);
            return;
          }
          case 'a': {
            // 在光标后插入
            setInput(value, nextGraphemeBoundary(bounds, cursor));
            vimInsertRef.current = true;
            setVimInsert(true);
            return;
          }
          case 'A': {
            // 在行尾插入
            setInput(value, vimLineEnd(value, cursor));
            vimInsertRef.current = true;
            setVimInsert(true);
            return;
          }
          case 'o': {
            // 在下方新建行，然后插入
            vimPushUndo();
            const end = vimLineEnd(value, cursor);
            vimNormalEdit(value.slice(0, end) + '\n' + value.slice(end), end + 1);
            vimInsertRef.current = true;
            setVimInsert(true);
            return;
          }
          case 'O': {
            // 在上方新建行，然后插入
            vimPushUndo();
            const start = vimLineStart(value, cursor);
            vimNormalEdit(value.slice(0, start) + '\n' + value.slice(start), start);
            vimInsertRef.current = true;
            setVimInsert(true);
            return;
          }
          default:
            return; // 无法识别的按键：忽略（在 NORMAL 模式下绝不插入）
        }
      };
      if (vimEnabledRef.current) {
        if (vimInsertRef.current) {
          // INSERT：Esc 返回 NORMAL，而不是清除/回退路径。
          if (key.escape && !helpOpen && !overlayOpen && !fileOverlayOpen) {
            event.stopImmediatePropagation();
            vimInsertRef.current = false;
            setVimInsert(false);
            return;
          }
        } else if (!helpOpen && !overlayOpen && !fileOverlayOpen) {
          if (key.escape) {
            // NORMAL：Esc 取消待处理的操作符，否则为空操作
            // （清除/回退的双 Esc 语义属于非 vim 模式）。
            vimPendingRef.current = '';
            event.stopImmediatePropagation();
            return;
          }
          const plainChar =
            input.length > 0 && !key.ctrl && !key.meta && !key.super && !key.tab && !key.return;
          if (plainChar) {
            // 空输入上的 `?` 会落到下方的帮助快捷键。
            if (input === '?' && value.length === 0) return;
            // `/` 即使在 NORMAL 下也会打开斜杠命令菜单：插入它并
            // 切换到 INSERT，以便命令的其余部分正常输入
            // （菜单打开时拥有按键）。该插入是
            // 一个 NORMAL 命令，因此它落在 vim 撤销栈上（`u` 还原
            // 它）；之后输入的任何内容都是草稿编辑，其第一个
            // 快照已包含 `/`，因此 `Ctrl+Z` 绝不会剥离
            // `/` 单独开启。
            if (input === '/') {
              const text = valueRef.current;
              const pos = cursorRef.current;
              const next = text.slice(0, pos) + '/' + text.slice(pos);
              vimPushUndo(); // NORMAL 命令：一步 vim 撤销，而非草稿编辑
              setInput(next, pos + 1, 'silent');
              setSelectedCommand(0);
              setFileSelected(0);
              vimInsertRef.current = true;
              setVimInsert(true);
              return;
            }
            event.stopImmediatePropagation();
            // 合并的多字符事件（快速输入）每个字符是一个 vim 按键
            // 字符 — handleVimNormal 每次调用都会重新读取 ref，因此
            // 像 `dd` 这样的批次与两次单独按键完全相同。
            // 一旦按键切回 INSERT（i/a/o/…），剩余的
            // 批次中的字符是普通输入并作为文本插入。
            for (let i = 0; i < input.length; i++) {
              if (vimInsertRef.current) {
                const rest = input.slice(i);
                const text = valueRef.current;
                const pos = cursorRef.current;
                const next = text.slice(0, pos) + rest + text.slice(pos);
                setInput(next, pos + rest.length);
                setSelectedCommand(0);
                setFileSelected(0);
                break;
              }
              handleVimNormal(input[i]!);
            }
            return;
          }
        }
      }

      if (key.escape) {
        // 工作中存在待处理消息时，Esc = 中断并将……停靠
        // 队列（与 MOSS 对齐）：预览停驻在通道侧，而
        // 停靠提示提供 ↑ 编辑一条 / ⏎ 全部发送 — 没有
        // 自动发送。已完全停靠的队列不会停靠新内容；该
        // 轮次仍需要其普通中止。
        if (channel.working && channel.pending.length > 0) {
          if (channel.interruptAndDock() === 0) channel.cancel();
          return;
        }
        // 单次 Esc 清除当前输入（如果有）；双击
        // 下方路径在已空输入上处理回退/清除。一个 BIG
        // 输入则折叠成一个块（Esc = 折叠开关；
        // 展开 → 折叠 → 展开循环是无损的，且清空大草稿
        // 仍可通过块删除 Backspace 或 Ctrl+C 触达）。
        if (value.length > 0) {
          if (isBigInput(value)) {
            updateFoldBlock({ start: 0, end: value.length });
            setSelectedCommand(0);
            setFileSelected(0);
            return;
          }
          // Esc 清空草稿是可撤销的（D4）：Ctrl+Z 将整个
          // 取回草稿，包括图片和折叠块。
          clearDraftUndoably();
          return;
        }
        // 连按两次 Esc 打开回退选择器。到达这里意味着草稿
        // 为空：上面每个非空分支在清除后都会返回，因此
        // 第二次点击只能是回退手势。
        if (escPendingRef.current) {
          escPendingRef.current = false;
          if (escTimerRef.current) clearTimeout(escTimerRef.current);
          onRewindRequest?.();
          return;
        }
        escPendingRef.current = true;
        channel.notify(value.length === 0 ? t('esc-again-rewind') : t('esc-again-clear'));
        escTimerRef.current = setTimeout(() => {
          escPendingRef.current = false;
        }, 3000);
        return;
      }
      if (input === '?' && value.length === 0 && !expandedRef.current) {
        onToggleHelp();
        return;
      }
      if (input && !key.ctrl && !key.meta && !key.super && !key.tab && !key.escape) {
        // 输入其他任何内容会关闭帮助菜单……
        if (helpOpen) onToggleHelp();
        // ……并离开停靠队列选择器：草稿不再为空，
        // 因此 ↑ 恢复为光标移动。
        if (dockSelectedRef.current !== null) setDockSelected(null);
        // 活动选区会被输入文本替换，光标在其后。
        const sel = selectionRef.current;
        const at = sel ? sel.start : cursor;
        const next = sel
          ? value.slice(0, sel.start) + input + value.slice(sel.end)
          : value.slice(0, cursor) + input + value.slice(cursor);
        // 替换选区是原子的，与 `insertAtCaret` 完全相同：
        // 被替换的跨度不得折叠进周围的输入序列。
        setInput(next, at + input.length, sel ? 'step' : 'group');
        setSelectedCommand(0);
        setFileSelected(0);
      }
    },
    { isActive: !suspended },
  );
  // 就绪状态遵循监听器自身的门控。无论
  // 让所有者将重放队列排入一个会丢弃所有按键的处理器
  // 在挂起期间（插件对话框、审批、……），而 `[]` effect 永远不会
  // 在面板关闭后重新触发。回调通过 ref 传递，使
  // 来自父级的行内闭包无法在每次渲染时重新触发重放。
  const onInputReadyRef = React.useRef(onInputReady);
  React.useLayoutEffect(() => {
    onInputReadyRef.current = onInputReady;
  });
  React.useEffect(() => {
    if (suspended) return;
    onInputReadyRef.current?.();
  }, [suspended]);

  // === 渲染：按输入宽度对每个逻辑行硬换行，然后显示
  // 可视行窗口，且光标所在行始终可见。
  // 窄终端：可用宽度跟随真实终端缩小，直到
  // 单列——固定下限 10 会导致过早换行并停放
  // 声明的光标超出值框的实际宽度。
  // vim 徽标（'INSERT '/'NORMAL '，7 列）位于值框之前，在
  // 同一行，因此换行预算必须减去其宽度，否则长行
  // 会在值框右边缘被裁剪。
  const vimBadgeCols = vimEnabled ? 7 : 0;
  // 行首会话入口占列：未传 onOpenSessions 时按钮整体不渲染，预算同步归还
  // （既有调用方的可用列数逐列不变）。用实测常量而不是 stringWidth：该字符
  // 是 U+1F3E0+VS15，stringWidth 按码点算 2（含 VS15 仍是 2），终端只给 1，
  // 见 HOME_BUTTON_COLS 的说明。
  const homeButtonCols = onOpenSessions === undefined ? 0 : HOME_BUTTON_COLS;
  // 补全卡片边框与输入框 idle 边框同色（plan 模式下整套面板一起变 sage
  // 绿）。`/color` 会话强调色优先于主题 promptBorder（plan 模式仍整体走
  // sage 绿）。`?? ''` 防御最小 mock channel（只声明用到的字段的回归脚
  // 本）。声明在渲染派生区之前：展开编辑器的行号高亮与边框同用此色。
  const sessionAccent = sessionColorHex(channel.sessionColor ?? '');
  const promptAccent = channel.mode.plan === true ? 'planMode' : (sessionAccent ?? 'promptBorder');
  // 展开态布局参数：编辑器独占整屏 —— 行号槽（宽度随逻辑行数伸缩）+
  // 圆角边框 2 + 两侧 padding 各 1 占列，⌸ 入口 / ❯ 前缀 / vim 徽标 /
  // ⛶ 按钮全部让位；收起态额外扣掉行首 ⌸ 入口（未渲染时 0 列）与行尾
  // ⛶ 按钮的 2 列。
  const editorLogicalLines = expanded ? value.split('\n').length : 1;
  const editorNoWidth = Math.max(2, String(editorLogicalLines).length);
  const editorGutterCols = editorNoWidth + 3;
  const inputWidth = expanded
    ? Math.max(1, columns - 4 - editorGutterCols)
    : Math.max(1, columns - 3 - vimBadgeCols - homeButtonCols - (expandEnabled ? 2 : 0));
  // 展开态无视折叠块：全屏编辑就是为了看全文（foldBlock 状态保留，
  // 收起后折叠显示恢复）。
  const block = expanded ? null : foldBlock;
  // 折叠块模型：值渲染为 [头部行][chip 行][尾部行]
  // ——无论文本多大，该块都是一个原子可视行；文本
  // 其前后保持完全可编辑，且永不展开它。
  const foldText = block ? value.slice(block.start, block.end) : value;
  const head = block ? value.slice(0, block.start) : '';
  const tail = block ? value.slice(block.end) : '';
  const headRows = block ? wrapToWidth(head, inputWidth) : [];
  const tailRows = block ? wrapToWidth(tail, inputWidth) : [];
  const chipRow = block ? headRows.length : -1;
  const visualLines = block ? [...headRows, '', ...tailRows] : wrapToWidth(value, inputWidth);
  // 插入符几何使用完整换行（不是 `value.slice(0, cursor)`）：
  // 词换行进位会移动已放置的簇，因此前缀换行会
  // 每当光标位于……内部时与显示的行不一致
  // 携带的词。
  const caretPlaced = block
    ? cursor <= block.start
      ? caretInText(head, inputWidth, cursor)
      : caretInText(tail, inputWidth, Math.max(0, cursor - block.end))
    : caretInText(value, inputWidth, cursor);
  const caretVisualLine =
    block && cursor > block.start ? headRows.length + 1 + caretPlaced.line : caretPlaced.line;
  const caretCharCol = caretPlaced.charCol;
  const caretVisualCol = caretPlaced.visualCol;

  // 折叠统计描述块（或在展开且……时为整个输入
  // ▾ 前缀提供手动整体输入折叠）。chip 显示
  // 块自身的行/字符计数 + 首行预览——预览文本
  // 其周围不受影响。
  const big = isBigInput(foldText);
  const stats = big
    ? t('input-fold-stats', { lines: foldText.split('\n').length, chars: foldText.length })
    : '';
  const peekOpen = block !== null && hovered && !selectionActive;

  // 展开态的编辑区行高预算：圆角边框 2 + 标题行 1 + 状态行 1 + 按钮行 1。
  const editorMaxRows = Math.max(1, terminalRows - EDITOR_CHROME_ROWS);
  if (expanded && caretVisualLine !== prevCaretLineRef.current) {
    // 真正的光标移动会在滚轮浏览后重新启用跟随。
    editorFreeScrollRef.current = false;
    prevCaretLineRef.current = caretVisualLine;
  }
  let windowStart: number;
  let visibleCount: number;
  if (expanded) {
    // 滚轮推动的窗口与 caret 跟随合并：自由滚动（滚轮浏览）期间不强制
    // caret 可见；caret 移动后恢复跟随。写回 ref，滚轮分支读到的就是
    // 合并后的基线。
    let win = expandedScrollRef.current;
    if (!editorFreeScrollRef.current) {
      if (caretVisualLine < win) win = caretVisualLine;
      if (caretVisualLine >= win + editorMaxRows) win = caretVisualLine - editorMaxRows + 1;
    }
    win = Math.max(0, Math.min(win, Math.max(0, visualLines.length - editorMaxRows)));
    expandedScrollRef.current = win;
    windowStart = win;
    visibleCount = editorMaxRows;
  } else {
    windowStart = Math.max(
      0,
      Math.min(caretVisualLine - MAX_VISIBLE_LINES + 1, visualLines.length - MAX_VISIBLE_LINES),
    );
    visibleCount = MAX_VISIBLE_LINES;
  }
  const visibleLines = visualLines.slice(windowStart, windowStart + visibleCount);
  // 光标窗口跳转：当光标离开 MAX_VISIBLE_LINES（输入超过
  // 它，方向键遍历长提示）整个可见带会被
  // 就地替换——同高的行，完全不同的文本。该
  // 重绘该带的逐单元格 diff 正是会经过的路径
  // 当内联视口与……哪怕差一行时就会混乱
  // terminal's scrollback ("重叠变花": old rows bleeding through the new
  // 那些）。与 shrink/floaters/editor 相同的单次重新锚定家族
  // 上面的补丁——窗口跳转是视口级别的不连续，而不是
  // 普通的内容编辑。
  const prevWindowStartRef = React.useRef(windowStart);
  React.useLayoutEffect(() => {
    if (windowStart !== prevWindowStartRef.current) {
      prevWindowStartRef.current = windowStart;
      const ink = instances.get(process.stdout) ?? instances.values().next().value;
      ink?.invalidatePrevFrame();
      ink?.reanchorViewport();
    }
  }, [windowStart]);
  // useInput 的滚轮分支需要这份几何（它在这些派生之前注册）。
  if (expanded) {
    editorViewportRef.current = { maxRows: editorMaxRows, total: visualLines.length };
  }

  // 折叠 chip 内容：块统计 + 首行预览 + 悬停提示，
  // 全部预先截断到输入宽度（该行始终为一行）。
  // `·` 分隔符是 U+30FB KATAKANA MIDDLE DOT，而不是 U+00B7：后者
  // 属于东亚模糊宽度（模型算 1 格，CJK 终端字体绘制 2 格），
  // 该行的 stats→preview→hint 截断算术全部通过
  // stringWidth——绘制为宽的作分隔符会使每个段向右偏移
  // 每个分隔符占一列，该行读起来像重叠文本。
  // U+30FB 官方也属 Ambiguous，但 get-east-asian-width 硬编码
  // 它为 Wide，且主流终端（包括西文）将其绘制为 2 格——
  // 模型与绘制宽度在实践中一致。严格遵循 wcwidth 的
  // 西文终端将其绘制为 1 格会留下多余一列，这
  // 下方的 `- 6` 余量吸收。
  const foldBadge = `▸ ${stats}`;
  const foldHint = t('input-fold-hover');
  const foldPreviewWidth = inputWidth - stringWidth(foldBadge) - stringWidth(`・${foldHint}`) - 6;
  const foldPreview =
    foldPreviewWidth >= 8 ? truncateToWidth(foldText.split('\n')[0] ?? '', foldPreviewWidth) : '';

  // 展开状态的折叠提示：位于第一个……开头的 `▾` 前缀
  // 行（仅当窗口位于顶部且不存在块时）；其
  // 单元格在点击时将整个输入再次折叠为块。
  const prefixLabel = `▾ ${stats}・`;
  const prefixCols = !block && !expanded && big && windowStart === 0 ? stringWidth(prefixLabel) : 0;

  // 每个可视行的偏移范围 [start, end)——使用与
  // wrapToWidth——因此选区高亮可以与每一行相交。使用
  // 折叠块，chip 行映射到块自身的跨度（永不被选中：
  // updateSelection 会将选区钳制到头部或尾部一侧）。
  const lineRanges: Array<[number, number]> = block
    ? [
        ...visualLineRanges(head, inputWidth),
        [block.start, block.end],
        ...visualLineRanges(tail, inputWidth).map(([s, e]): [number, number] => [
          s + block.end,
          e + block.end,
        ]),
      ]
    : visualLineRanges(value, inputWidth);

  /**
   * 单个渲染行的高亮区间，由内联提示符和展开编辑器共享：
   * 选区与图像 token 焦点保持绘制。原生光标不改动普通字形；
   * 快照使用主题填充色或反色视频绘制整个光标字素。
   * 两种模式都保留行尾空白，使终端为行尾光标
   * 留有单元格。
   */
  const rowHighlightPieces = (
    text: string,
    absoluteLine: number,
  ): Array<{ text: string; inverse: boolean; chip: boolean; caret: boolean }> => {
    const [rowStart] = lineRanges[absoluteLine] ?? [0, 0];
    // 逐字符样式：0 普通、1 芯片（暂存 token）、2 反显
    // （选区，或调色板无 `cursor` 时为插入符）、3 插入符。
    // 后填充的优先：chip < selection < caret。
    const PLAIN = 0;
    const CHIP = 1;
    const INVERSE = 2;
    const CARET = 3;
    const caretKind = cursorColor === '' ? INVERSE : CARET;
    const kinds = new Uint8Array(text.length);
    const fill = (lo: number, hi: number, kind: number): void => {
      for (let i = Math.max(lo, 0); i < Math.min(hi, text.length); i++) kinds[i] = kind;
    };
    const spans = boundImageSpans(value);
    for (const span of spans) fill(span.start - rowStart, span.end - rowStart, CHIP);
    const sel = selection;
    if (sel) fill(sel.start - rowStart, sel.end - rowStart, INVERSE);
    let endBlankCaret = false;
    if (absoluteLine === caretVisualLine) {
      const col = Math.min(caretCharCol, text.length);
      // 已暂存的 token 是一个光标簇：光标在其开头时
      // 整个 token 反转（选中芯片的外观），Delete 会移除它。
      const tokenAtCaret = spans.find((span) => span.start === rowStart + col);
      const clusterEnd =
        tokenAtCaret !== undefined
          ? Math.min(tokenAtCaret.end - rowStart, text.length)
          : nextGraphemeBoundary(graphemeBoundaries(text), col);
      if (clusterEnd > col) {
        if (!nativeCursor || tokenAtCaret !== undefined) fill(col, clusterEnd, caretKind);
      } else endBlankCaret = col === text.length;
    }
    const pieces: Array<{ text: string; inverse: boolean; chip: boolean; caret: boolean }> = [];
    let pos = 0;
    while (pos < text.length) {
      const kind = kinds[pos]!;
      let end = pos + 1;
      while (end < text.length && kinds[end] === kind) end++;
      pieces.push({
        text: text.slice(pos, end),
        inverse: kind === INVERSE,
        chip: kind === CHIP,
        caret: kind === CARET,
      });
      pos = end;
    }
    if (endBlankCaret) {
      pieces.push({
        text: ' ',
        inverse: !nativeCursor && caretKind === INVERSE,
        chip: false,
        caret: !nativeCursor && caretKind === CARET,
      });
    }
    return pieces;
  };

  /**
   * 一个光标单元格：调色板的 `cursor` 填充，字形使用调色板中
   * 与其对比的墨色；当调色板早于该键时，
   * 使用它所取代的反显块。
   */
  const caretCell = (key: React.Key, text: string): React.ReactNode =>
    cursorColor === '' ? (
      <Text key={key} inverse>
        {text}
      </Text>
    ) : (
      <Text key={key} backgroundColor={cursorColor as Color} color={cursorGlyph}>
        {text}
      </Text>
    );

  const rendered = visibleLines.map((line, index) => {
    const absoluteLine = windowStart + index;
    if (block && absoluteLine === chipRow) {
      // 折叠块的原子 chip 行：点击展开它；悬停弹出
      // 速览卡片。无论块多大，该行都只有一行。
      return (
        <Box
          key={`fold-${absoluteLine}`}
          flexDirection="row"
          onClick={(event) => {
            event.stopImmediatePropagation();
            updateFoldBlock(null);
          }}
          onMouseEnter={hoverEnter}
          onMouseLeave={hoverLeave}
        >
          <Text dimColor>{foldBadge}</Text>
          {foldPreview !== '' && <Text dimColor>・</Text>}
          {foldPreview !== '' && <Text wrap="truncate-end">{foldPreview}</Text>}
          <Text dimColor>{`・${foldHint}`}</Text>
        </Box>
      );
    }
    const withPrefix = absoluteLine === 0 && prefixCols > 0;
    const text = withPrefix ? truncateToWidth(line, inputWidth - prefixCols) : line;
    const prefix = withPrefix ? <Text dimColor>{prefixLabel}</Text> : null;
    const pieces = rowHighlightPieces(text, absoluteLine);
    return (
      <Text key={absoluteLine} wrap="truncate-end">
        {prefix}
        {pieces.length === 0
          ? ' '
          : pieces.map((piece, pieceIndex) =>
              piece.caret ? (
                caretCell(pieceIndex, piece.text)
              ) : piece.inverse ? (
                <Text key={pieceIndex} inverse>
                  {piece.text}
                </Text>
              ) : piece.chip ? (
                <Text key={pieceIndex} color="suggestion">
                  {piece.text}
                </Text>
              ) : (
                piece.text
              ),
            )}
      </Text>
    );
  });

  // ── 展开态编辑行 ────────────────────────────────────────────────────
  // 每个视觉行的逻辑行号（折行续行保留其
  // 该行的编号）：该行的范围末尾位于 '\n' 上会开始新的
  // 来自下一行的逻辑行。
  const editorRowLogical: number[] = [];
  if (expanded) {
    let count = 0;
    for (let i = 0; i < lineRanges.length; i++) {
      editorRowLogical.push(count);
      const rangeEnd = lineRanges[i]![1];
      if (value[rangeEnd] === '\n') count++;
    }
  }
  const editorRows = expanded
    ? visibleLines.map((line, index) => {
        const absoluteLine = windowStart + index;
        const isCaretRow = absoluteLine === caretVisualLine;
        const logicalNo = editorRowLogical[absoluteLine];
        const gutterLabel =
          logicalNo === undefined
            ? ' '.repeat(editorNoWidth)
            : String(logicalNo + 1).padStart(editorNoWidth, ' ');
        const pieces = rowHighlightPieces(line, absoluteLine);
        return (
          <Text
            key={absoluteLine}
            wrap="truncate-end"
            backgroundColor={isCaretRow ? 'toolCardBackgroundDim' : undefined}
          >
            <Text
              dimColor={!isCaretRow}
              bold={isCaretRow}
              color={isCaretRow ? promptAccent : undefined}
            >
              {`${gutterLabel} │ `}
            </Text>
            {pieces.map((piece, pieceIndex) =>
              piece.caret ? (
                caretCell(pieceIndex, piece.text)
              ) : piece.inverse ? (
                <Text key={pieceIndex} inverse>
                  {piece.text}
                </Text>
              ) : piece.chip ? (
                <Text key={pieceIndex} color="suggestion">
                  {piece.text}
                </Text>
              ) : (
                piece.text
              ),
            )}
          </Text>
        );
      })
    : null;

  // 预览卡片内容：块的文本按卡片内部宽度换行，
  // 上限为 PEEK_MAX_ROWS 个视觉行（预览——点击展开并
  // 编辑真实输入）。页脚报告被裁剪的剩余部分。
  const PEEK_MAX_ROWS = 10;
  const peekVisualLines: string[] = [];
  for (const line of foldText.split('\n')) {
    for (const row of wrapToWidth(line, cardContentWidth(columns))) {
      if (peekVisualLines.length >= PEEK_MAX_ROWS) break;
      peekVisualLines.push(row);
    }
    if (peekVisualLines.length >= PEEK_MAX_ROWS) break;
  }
  const peekClipped = peekVisualLines.length >= PEEK_MAX_ROWS;

  // 编辑器高度收缩：清空多行文本（Enter/Esc/Ctrl+C/
  // Backspace）会在一次提交内折叠输入区域，使
  // 状态行及其整个界面。渲染器的
  // 全损坏处理（didLayoutShift）会重绘移动过的同级，但
  // 内联模式的虚拟↔回滚对应关系需要更强的
  // 原地视口重绘 — 与 Ctrl+O 和……相同处理
  // 已加载上下文开关（参见 Chat.tsx）。一次性，仅在 SHRINK 时：
  // 增长会自然滚动终端，无需恢复。
  const contentRows = value.length === 0 ? 1 : visibleLines.length;
  noteAuxNumber('promptContentRows', contentRows);
  const prevContentRowsRef = React.useRef(contentRows);
  React.useLayoutEffect(() => {
    if (contentRows < prevContentRowsRef.current) {
      const ink = instances.get(process.stdout) ?? instances.values().next().value;
      ink?.invalidatePrevFrame();
      ink?.reanchorViewport();
    }
    prevContentRowsRef.current = contentRows;
  }, [contentRows]);

  const newestNotification = channel.notifications.at(-1);
  const toast = newestNotification;

  // 将原生终端光标停放在输入光标处（通过渲染器的
  // 光标声明机制）。终端模拟器会渲染 IME 预编辑
  // 文本和屏幕阅读器焦点位于物理光标处，因此将其停放在
  // 光标使 CJK/IME 组字显示在输入处，而不是
  // 屏幕底行；在行模式下，终端控制台回显
  // 已输入字符落在同一位置。`line`/`column` 是
  // 相对于 ref 所附加的值框。
  const valueBoxRef = useDeclaredCursor({
    line: caretVisualLine - windowStart,
    // 将声明的列钳制到换行宽度：宽于……的字素
    // 最后剩余的一列（宽度为 1 的 emoji）可能会把可视
    // 列超过 inputWidth，而停驻必须留在值框内。
    // 在展开的编辑器中，声明的盒子从其外边缘开始
    // （包含 padding + gutter），因此这些列会一并跟随，并且
    // 钳制随它们增长。
    //
    // 会话条目和 `❯ ` 位于值盒之外。内联折叠
    // 前缀在其第一行内；展开的编辑器则包含
    // 一个装订槽和填充。只添加声明节点内部的列。
    column: Math.min(
      caretVisualCol + (expanded ? editorGutterCols + 1 : caretVisualLine === 0 ? prefixCols : 0),
      expanded ? editorGutterCols + 1 + inputWidth : inputWidth,
    ),
    active:
      cursorParking &&
      !suspended &&
      !selectionActive &&
      caretVisualLine >= windowStart &&
      caretVisualLine < windowStart + visibleLines.length,
    visible: nativeCursor,
  });

  /**
   * 将相对于值框的指针位置映射为 UTF-16 偏移，
   * 使用渲染器换行时相同的字素遍历——在 CJK
   * 宽度、换行后的行和多码点簇下都精确。行会被钳制到
   * 可见窗口（v1 中拖拽移动绝不会自动滚动越过它）；
   * 折叠标签行映射为 null（其单元属于展开控件，
   * 而不属于文本）。
   */
  const localToOffset = (localCol: number, localRow: number): number | null => {
    const lastVisible = Math.min(visualLines.length - 1, windowStart + visibleCount - 1);
    const clamped = Math.max(windowStart, Math.min(windowStart + localRow, lastVisible));
    // 折叠前缀（▾）行：渲染后的首行被 prefixCols 截断，
    // 因此列和换行预算都会偏移——没有该修正
    // 从第一行开始的拖拽会落在……右侧 prefixCols 处
    // 指针（与 handleValueClick 的点击映射一致）。按在
    // 前缀单元格钳制到行首（从 0 开始拖动，就像选择
    // 整个首行向后）。
    const isPrefixRow = !block && clamped === 0 && prefixCols > 0;
    const col = isPrefixRow ? Math.max(0, localCol - prefixCols) : localCol;
    const width = isPrefixRow ? inputWidth - prefixCols : inputWidth;
    if (block) {
      if (clamped === chipRow) return null;
      return clamped < chipRow
        ? clickToCursorOffset(head, width, clamped, col)
        : block.end + clickToCursorOffset(tail, width, clamped - chipRow - 1, col);
    }
    return clickToCursorOffset(value, width, clamped, col);
  };

  /**
   * 点击定位光标：将值框内的点击（相对于框的本地行/列）通过渲染器换行时
   * 使用的同一字素遍历映射为 UTF-16 光标偏移——在 CJK 宽度、换行行和
   * 多码点簇下都精确。点击落在最接近被点击单元格的边界上（字素中段
   * 对齐到其起点）。有折叠块时，点击映射到头部/尾部文本（chip 行有自己的
   * 展开 onClick）；没有折叠块时，折叠前缀的单元格折叠整个输入。
   *
   * 拖拽协议在值框内每次按下时都会重置 ink 的多击链（它携带 onDragStart），
   * 因此双击选词在此自行检测：在 DOUBLE_CLICK_MS 内且相距一个单元格的
   * 两次点击。Shift+click 从选区起始边缘（或光标）扩展选区到点击偏移；
   * 普通点击清除选区并移动光标。
   *
   * `colOffset` 平移本地列原点：展开编辑器的值框起始于行号槽，
   * 因此其调用方减去槽宽（内联提示为 0）。
   */
  /** 普通点击 `[Image #N]` token：已暂存的 token 会报告为
   *  光标处图像（光标刚被放到其起点，因此调用方
   *  即使预览此前被关闭也会显示它）；过期的 token 则发出警告。
   *  偏移来自输入框自身的点击到光标映射，绝不来自
   *  屏幕坐标。 */
  const openStagedImageAt = (offset: number): void => {
    syncImageGeneration();
    for (const match of valueRef.current.matchAll(COMPOSER_IMAGE_TOKEN)) {
      const start = match.index ?? 0;
      if (start > offset) break;
      if (offset < start + match[0].length) {
        const stageId = draftImagesRef.current.get(match[0]);
        const image = stageId === undefined ? undefined : channel.stagedImage(stageId);
        if (image === undefined) {
          // 被 FIFO 上限驱逐或被会话切换清除：
          // 占位文本在提交时不会附加图像。原始
          // token（从不暂存）是纯文本且不显示通知。
          if (stageId !== undefined) {
            channel.notify(t('input-image-token-stale', { token: match[0] }), {
              color: 'warning',
              timeoutMs: 5000,
            });
          }
        } else {
          reportCaretImage('click');
        }
        return;
      }
    }
  };

  const handleValueClick = (e: ClickEvent, colOffset = 0) => {
    const now = Date.now();
    const modified = e.shift || e.alt || e.ctrl;
    const isDouble =
      !modified &&
      now - lastClickAtRef.current < DOUBLE_CLICK_MS &&
      Math.abs(e.col - lastClickColRef.current) <= 1 &&
      Math.abs(e.row - lastClickRowRef.current) <= 1;
    if (modified) {
      // Shift+click 是范围扩展，绝不是选词点击。它也
      // 打破本地链，使后续的普通点击无法完成
      // 在修饰键按下时开始的双击。
      lastClickAtRef.current = 0;
      lastClickColRef.current = -1;
      lastClickRowRef.current = -1;
    } else {
      lastClickAtRef.current = now;
      lastClickColRef.current = e.col;
      lastClickRowRef.current = e.row;
    }
    const localCol = e.localCol - colOffset;
    const clickedVisual = windowStart + e.localRow;
    const clamped = Math.max(0, Math.min(clickedVisual, visualLines.length - 1));
    if (block) {
      if (clamped === chipRow) return;
      const offset =
        clamped < chipRow
          ? clickToCursorOffset(
              head,
              inputWidth,
              clamped,
              localCol,
              isDouble ? 'grapheme-start' : 'nearest',
            )
          : block.end +
            clickToCursorOffset(
              tail,
              inputWidth,
              clamped - chipRow - 1,
              localCol,
              isDouble ? 'grapheme-start' : 'nearest',
            );
      if (isDouble) {
        // 选词停留在被点击的一侧：块是原子的。
        const side = offset <= block.start;
        const w = wordSelectionAt(
          value,
          offset,
          side ? 0 : block.end,
          side ? block.start : value.length,
        );
        if (w) {
          updateSelection(w.start, w.end);
          placeCaret(selectionRef.current?.end ?? w.end, 'end');
        }
        return;
      }
      if (e.shift) {
        const base = selectionRef.current ? selectionRef.current.start : cursorRef.current;
        updateSelection(base, offset);
        placeCaret(offset, 'nearest');
        return;
      }
      clearSelection();
      // 点击已暂存的 token 会将光标置于其起始位置：该 token 是
      // 光标簇，因此整体高亮。
      placeCaret(offset, 'start');
      openStagedImageAt(offset);
      return;
    }
    if (clamped === 0 && prefixCols > 0 && localCol < prefixCols) {
      // 折叠会隐藏整个可编辑投影，因此任何选区都不得
      // 在 chip 内部以不可见方式存活，并继续掌管 Ctrl+C/Delete。
      clearSelection();
      dragAnchorRef.current = null;
      setCursor(value.length);
      updateFoldBlock({ start: 0, end: value.length });
      return;
    }
    const col = clamped === 0 && prefixCols > 0 ? Math.max(0, localCol - prefixCols) : localCol;
    const offset = clickToCursorOffset(
      value,
      clamped === 0 && prefixCols > 0 ? inputWidth - prefixCols : inputWidth,
      clamped,
      col,
      isDouble ? 'grapheme-start' : 'nearest',
    );
    if (isDouble) {
      const w = wordSelectionAt(value, offset, 0, value.length);
      if (w) {
        updateSelection(w.start, w.end);
        placeCaret(selectionRef.current?.end ?? w.end, 'end');
      }
      return;
    }
    if (e.shift) {
      const base = selectionRef.current ? selectionRef.current.start : cursorRef.current;
      updateSelection(base, offset);
      placeCaret(offset, 'nearest');
      return;
    }
    clearSelection();
    placeCaret(offset, 'start');
    openStagedImageAt(offset);
  };

  /**
   * 拖拽选择（组件级拖拽协议）：按压起点
   * 由事件的 start/current 差值推导（dragstart 在
   * 第一次移动时触发），焦点跟随每次 dragmove。光标随
   * 焦点边缘移动；updateSelection 将两端钳制到同一折叠侧，
   * 因此拖拽永远无法跨越芯片行。`colOffset` 与 handleValueClick 中相同。
   */
  const handleDragStart = (e: DragEvent, colOffset = 0) => {
    const anchorLocalCol = e.localCol - (e.col - e.startCol) - colOffset;
    const anchorLocalRow = e.localRow - (e.row - e.startRow);
    const anchor = localToOffset(anchorLocalCol, anchorLocalRow);
    if (anchor === null) {
      dragAnchorRef.current = null;
      return;
    }
    dragAnchorRef.current = anchor;
    placeCaret(anchor, 'nearest');
  };
  const handleDragMove = (e: DragEvent, colOffset = 0) => {
    const anchor = dragAnchorRef.current;
    if (anchor === null) return;
    const focus = localToOffset(e.localCol - colOffset, e.localRow);
    if (focus === null) return;
    // 光标沿着焦点边缘移动，被钳制在锚点的折叠侧
    // 就像 updateSelection 钳制范围一样——光标绝不能
    // 跳过胶囊行，而选择留在后面。
    let caret = focus;
    const block = foldBlockRef.current;
    if (block) {
      caret = anchor <= block.start ? Math.min(focus, block.start) : Math.max(focus, block.end);
    }
    updateSelection(anchor, focus);
    placeCaret(normalizeCursorOffset(valueRef.current, caret), 'nearest');
  };
  const handleDragEnd = () => {
    dragAnchorRef.current = null;
  };

  // 浮层整体挂载条件：与内部面板可见条件精确同值。关闭时必须把整个
  // absolute 浮层移除——渲染器的 absolute-removed 检测只看被移除节点自身
  // 的 style.position，常驻浮层 + 移除普通子节点不会触发 blit 解毒，被
  // 覆盖的转录行会留空（见 Chat.tsx dialogOverlayOpen 注释）。展开态由
  // 全屏编辑器接管，内联浮层全部撤下。
  // dock 行是窗口化的，从不完整渲染：OverlayAbove 裁剪
  // 顶部溢出而不滚动，因此过长的 dock 会把
  // 高亮行移出屏幕，而 Enter 仍按索引撤回。该
  // 窗口保留焦点行
  // 可见（listWindow 以它为中心）；Enter 和点击行都会
  // 基于绝对停靠索引操作，因此它们始终指向该行
  // 用户看到的高亮。预算减去其他每一行
  // 待处理块的绘制（steer/followup 预览、标签、提示、内边距）
  // 使窗口始终适配覆盖层的有效高度。
  const steerPreviewCount = channel.pending.filter(
    (item) => item.placement === 'steer' && item.docked !== true,
  ).length;
  const followupPreviewCount = channel.pending.filter(
    (item) => item.placement === 'followup' && item.docked !== true,
  ).length;
  const dockWindowRows = useOverlayListRows(
    (steerPreviewCount > 0 ? 1 + steerPreviewCount : 0) +
      (followupPreviewCount > 0 ? 1 + followupPreviewCount : 0) +
      1 /* 停靠标签 */ +
      1 /* 停靠提示行 */ +
      1 /* Alt+↑ 提示 */ +
      1 /* 块 paddingBottom */,
  );
  const dockFocus = dockSelected ?? Math.max(dockCount - 1, 0);
  const { start: dockStart, end: dockEnd } = listWindow(
    dockedPending.map(() => 1),
    dockFocus,
    dockWindowRows,
  );

  const floatersOpen =
    !suspended &&
    !expanded &&
    (helpOpen || channel.pending.length > 0 || fileOverlayOpen || overlayOpen || peekOpen);
  // 顶边框右侧的会话名标签 chip：色随强调色；超宽截断，宽度
  // 随终端列数伸缩但不超过 28 显示单元。默认关闭——`/settings` 的
  // 「会话名标签」开关（moss-tui.promptSessionLabel）开启后显示。
  // “发送到 Chat”标签（side-panel §6.7）：上下文面板为该
  // 下次提交，渲染为紧贴提示符边框上方的一条带。
  // 防御性读取——宿主和旧版测试夹具挂载此输入区时传入的
  // 部分通道 stub（Chat 出于同样原因保护 `agentViewRows`），
  // 而缺少投影意味着“未附加任何内容”。渲染时的 TypeError
  // 会在这里被 ink 吞掉并静默冻结屏幕。
  const attachedContexts = channel.attachedContexts ?? [];
  const sessionTitle = channel.sessionTitle ?? '';
  const topRightLabel: InputBorderLabel | undefined =
    channel.promptSessionLabel === true && sessionTitle !== ''
      ? {
          text: truncateToWidth(sessionTitle, Math.max(8, Math.min(28, columns - 8))),
          color: channel.mode.plan === true ? 'planMode' : (sessionAccent ?? 'accent'),
          ink: 'inverseText',
        }
      : undefined;

  // 浮层最佳路径（/ 命令卡、@ 文件卡、帮助/队列）经渲染器 absolute-overlay
  // 机制覆盖转录尾部与状态行。若覆盖期间上方兄弟重绘（spinner 滴答、流式
  // 文本），覆盖单元格会混入 prevScreen 的旧转录内容——"重叠变花"的根因
  // （渲染器注释描述的同族问题）。Chat.tsx 对其浮层/高度切换都做视口重锚
  // （Ctrl+O、loaded-context）；此处为斜杠/文件浮层的开关补上同样的恢复：
  // 打开时保证卡片整块重绘、关闭时保证被覆盖行回到干净的转录内容，而非与
  // scrollback 失同步后残留花屏。
  const prevFloatersOpenRef = React.useRef(floatersOpen);
  React.useLayoutEffect(() => {
    if (floatersOpen === prevFloatersOpenRef.current) return;
    prevFloatersOpenRef.current = floatersOpen;
    const ink = instances.get(process.stdout) ?? instances.values().next().value;
    ink?.invalidatePrevFrame();
    ink?.reanchorViewport();
  }, [floatersOpen]);

  // 全屏编辑器的真实可见性同时受 expanded 与 prompt-slot suspension
  // 控制。对话框临时接管时撤下、关闭后恢复，和手动展开/收起一样都必须
  // 重锚 inline 视口；只在一次真正的 false→true 展开时归零滚动位置，
  // suspension 往返保留用户浏览到的行。
  const editorVisible = expanded && !suspended;
  const prevEditorVisibleRef = React.useRef(editorVisible);
  React.useLayoutEffect(() => {
    if (expanded && !prevExpandedRef.current) expandedScrollRef.current = 0;
    prevExpandedRef.current = expanded;
    if (editorVisible === prevEditorVisibleRef.current) return;
    prevEditorVisibleRef.current = editorVisible;
    const ink = instances.get(process.stdout) ?? instances.values().next().value;
    ink?.invalidatePrevFrame();
    ink?.reanchorViewport();
  }, [editorVisible, expanded]);

  // 会话中途编辑器打开时该功能被关闭：撤回
  // 覆盖（草稿及其他所有编辑状态均保留）。
  React.useEffect(() => {
    if (expanded && !expandEnabled) collapseEditor();
  }, [expanded, expandEnabled]);

  // ── 全屏草稿编辑节点 ────────────────────────────────────────────────
  // 每次渲染构造新鲜闭包（value/caret/handlers），经 module store 发布给
  // Chat 根部末尾的 PromptEditorLayer（树序最后 → 盖住全部后绘兄弟）。
  // useInsertionEffect 发布：sink 经 store 独立提交，useDeclaredCursor
  // 在 layout effect 与 ref 挂载时声明，编辑区稍后挂载也能接管光标。
  // 点击/拖拽坐标以内容区为原点（localCol 去掉行号槽宽度）。
  const editorNode = editorVisible ? (
    <Box
      flexDirection="column"
      width="100%"
      height="100%"
      borderStyle="round"
      borderColor={promptAccent}
      backgroundColor="toolCardBackground"
    >
      {/* 标题行：编辑图标 + 标题 · 右侧实时统计 */}
      <Box flexDirection="row" flexShrink={0} paddingLeft={1} paddingRight={1}>
        <Text bold color={promptAccent}>{`✎ ${t('input-expand-editor-title')}`}</Text>
        <Box flexGrow={1} />
        <Text dimColor>
          {t('input-fold-stats', {
            lines: value.split('\n').length,
            chars: value.length,
          })}
        </Text>
      </Box>
      {/* 编辑区：行号槽 + 全套选区/caret 高亮，点击定位/拖选/双击选词。
          坐标换算：localCol 相对 Box 外缘（含 paddingLeft），故偏移 =
          padding 1 + 行号槽宽（见 handleValueClick 的 colOffset）。滚轮走
          位置路由（onWheel），驱动展开态自己的滚动窗口。 */}
      <Box
        ref={valueBoxRef}
        flexDirection="column"
        flexGrow={1}
        flexShrink={1}
        paddingLeft={1}
        paddingRight={1}
        onClick={(event) => {
          handleValueClick(event, editorGutterCols + 1);
        }}
        onDragStart={(event) => {
          handleDragStart(event, editorGutterCols + 1);
        }}
        onDragMove={(event) => {
          handleDragMove(event, editorGutterCols + 1);
        }}
        onDragEnd={handleDragEnd}
        onWheel={(event) => {
          const viewport = editorViewportRef.current;
          if (!viewport) return;
          editorFreeScrollRef.current = true;
          const max = Math.max(0, viewport.total - viewport.maxRows);
          expandedScrollRef.current = Math.max(
            0,
            Math.min(expandedScrollRef.current + Math.round(event.deltaY), max),
          );
          setExpandedTick((tick) => tick + 1);
        }}
      >
        {editorRows}
      </Box>
      {/* 状态行：vim 徽标 · 行列 · 右侧键位提示 */}
      <Box flexDirection="row" flexShrink={0} paddingLeft={1} paddingRight={1}>
        {vimEnabled && (
          <Text bold color={vimInsert ? 'success' : 'warning'}>
            {vimInsert ? 'INSERT' : 'NORMAL'}{' '}
          </Text>
        )}
        <Text dimColor>
          {t('input-expand-editor-position', {
            line: cursorLine(value, cursor) + 1,
            col: cursorColumn(value, cursor) + 1,
          })}
        </Text>
        <Box flexGrow={1} />
        <Text dimColor>
          {`${t('input-expand-editor-hint-send')} · ${t('input-expand-editor-hint-collapse')}`}
        </Text>
      </Box>
      {/* 按钮行：主操作发送（accent 填充）+ 次操作收起，均可点击/hover */}
      <Box flexDirection="row" flexShrink={0} paddingLeft={1} paddingRight={1} columnGap={1}>
        <EditorButton
          label={`⏎ ${t('input-expand-editor-send')}`}
          hint="Ctrl+Enter"
          primary
          accent={promptAccent}
          onClick={submitFromEditor}
        />
        <EditorButton
          label={t('input-expand-editor-collapse')}
          hint="Esc"
          onClick={collapseEditor}
        />
        <Box flexGrow={1} />
        <Text dimColor>{t('input-expand-editor-scroll')}</Text>
      </Box>
    </Box>
  ) : null;
  React.useInsertionEffect(() => {
    setPromptEditorNode(editorNode);
  });
  React.useEffect(() => {
    // 卸载保险：PromptInput 被替换（问卷/面板接管）时撤下全屏浮层。
    return () => {
      setPromptEditorNode(null);
    };
  }, []);

  // 审批、提问和托管对话框面板会临时拥有 Chat 的
  // prompt 槽。保持挂载，以便异步命令能定型而不丢失
  // 其确切的文本/图片草稿，同时不贡献布局、输入、光标、
  // 编辑器层，或外部注入控制器。
  if (suspended) return null;

  return (
    <Box flexDirection="column" marginTop={1}>
      {/* 瞬态面板浮层（帮助/队列/补全）：零布局高度、向上覆盖转录尾部，
          帧高不随面板开关涨落——否则帧顶行会被滚进 scrollback 并在关闭
          重绘时二次写入（/model 切换多一份启动画的根因，见 OverlayAbove）。 */}
      {floatersOpen && (
        <OverlayAbove maxHeight={Math.max(terminalRows - 6, 1)}>
          {helpOpen && (
            <Box marginBottom={1}>
              <HelpMenu
                commands={channel.commandList}
                viewportHeight={helpViewportHeight}
                viewportWidth={columns}
                scrollRef={helpScrollRef}
                onCommandPick={(name) => {
                  // 点击命令行 = 填入 /name 并关闭帮助（Tab 补全的鼠标等价）
                  updateFoldBlock(null);
                  // `/${name} ` —— 整个填充是一步撤销。
                  setInput(`/${name} `, name.length + 2, 'step');
                  onToggleHelp();
                }}
              />
            </Box>
          )}
          {!helpOpen && channel.pending.length > 0 && (
            <Box flexDirection="column" paddingLeft={2} paddingBottom={1}>
              {channel.pending.some(
                (item) => item.placement === 'steer' && item.docked !== true,
              ) && (
                <Box flexDirection="column">
                  <Text dimColor>⚡ {t('input-pending-steer-label')}</Text>
                  {channel.pending
                    .filter((item) => item.placement === 'steer' && item.docked !== true)
                    .map((item) => (
                      <Text key={item.id} dimColor wrap="truncate">
                        {'  '}↳ {item.text}
                      </Text>
                    ))}
                </Box>
              )}
              {channel.pending.some(
                (item) => item.placement === 'followup' && item.docked !== true,
              ) && (
                <Box flexDirection="column">
                  <Text dimColor>⏳ {t('input-pending-queue-label')}</Text>
                  {channel.pending
                    .filter((item) => item.placement === 'followup' && item.docked !== true)
                    .map((item) => (
                      <Text key={item.id} dimColor wrap="truncate">
                        {'  '}↳ {item.text}
                      </Text>
                    ))}
                </Box>
              )}
              {dockCount > 0 && (
                <Box flexDirection="column">
                  <Text dimColor>
                    ⏸{' '}
                    {t(
                      dockedPending.every((item) => item.orphaned === true)
                        ? 'input-pending-orphan-label'
                        : 'input-pending-dock-label',
                    )}
                  </Text>
                  {dockedPending.slice(dockStart, dockEnd).map((item, index) => {
                    // 窗口映射到绝对 dock 索引：点击和
                    // 与用户看到同一行的高亮名称。
                    const absoluteIndex = dockStart + index;
                    return (
                      <Box
                        key={item.id}
                        // 点击停靠行 = 撤回该条进输入框编辑（与选择器 ⏎ 同路径）
                        onClick={() => {
                          editDocked(absoluteIndex);
                        }}
                      >
                        <Text
                          wrap="truncate"
                          dimColor={dockSelected === null || dockSelected !== absoluteIndex}
                          color={dockSelected === absoluteIndex ? promptAccent : undefined}
                        >
                          {'  '}
                          {dockSelected === absoluteIndex ? '❯' : '↳'} {item.text}
                        </Text>
                      </Box>
                    );
                  })}
                  <Box
                    // 点击提示行 = 全部发送（与空输入 ⏎ 同路径）
                    onClick={() => {
                      sendDocked();
                    }}
                  >
                    <Text dimColor>
                      {' '}
                      {t(
                        channel.status === 'disposed'
                          ? 'input-pending-dock-hint-disposed'
                          : channel.working
                            ? 'input-pending-dock-hint-working'
                            : 'input-pending-dock-hint',
                      )}
                    </Text>
                  </Box>
                </Box>
              )}
              <Text dimColor>
                Alt+↑{' '}
                {t(
                  channel.status === 'disposed'
                    ? 'input-pending-actions-hint-disposed'
                    : 'input-pending-actions-hint',
                )}
              </Text>
            </Box>
          )}
          {fileOverlayOpen && (
            <FileSuggestions
              files={mentionMatches}
              selectedIndex={mentionSelected}
              columns={columns}
              query={mentionTrigger?.query ?? ''}
              accent={promptAccent}
              // 点击行 = 接受该项（与 Enter 同路径）
              onPick={(index) => {
                const file = mentionMatches[index];
                if (file) acceptMention(file);
              }}
              // 滚轮 = 移动选中行（与 ↑/↓ 同路径，窗口跟随）
              onWheelStep={(step) => {
                setFileSelected((i) => Math.max(0, Math.min(mentionMatches.length - 1, i + step)));
              }}
            />
          )}
          {overlayOpen && (
            <CommandSuggestions
              commands={suggestions}
              selectedIndex={selectedCommand}
              columns={columns}
              query={'/' + (commandTrigger?.query ?? '')}
              accent={promptAccent}
              holdFrom={suggestionsHoldFrom}
              // 点击行 = 运行该命令（选中行与 Enter 共用派遣）
              onPick={(index) => {
                const command = suggestions[index];
                if (command === undefined) return;
                // 过期行（显示期间草稿已继续变化）不会
                // 拥有该点击：只运行屏幕能分发的，绝不
                // 将输入一半的草稿发送给模型。
                if (valueRef.current !== completionInput) {
                  tryRunCommand(valueRef.current);
                  return;
                }
                const live = detectMentionTrigger(valueRef.current, cursorRef.current);
                if (live?.kind === 'command' && live.start === 0 && isLocalCompletion(command)) {
                  dispatchCompletion(command.commandLine);
                } else {
                  acceptCommandCompletion(command);
                }
              }}
              // 滚轮 = 移动选中行（与 ↑/↓ 同路径，窗口跟随）
              onWheelStep={(step) => {
                setSelectedCommand((i) => Math.max(0, Math.min(suggestions.length - 1, i + step)));
              }}
            />
          )}
          {peekOpen && (
            // 悬停预览卡片：只读展示折叠内容的头部（输入框自身保持一行，
            // 布局零跳动）。点击任一行 = 固定展开进入真实输入框编辑；悬停
            // 期间鼠标直接打字同样先展开（见折叠态按键分支）。卡片自身的
            // enter/leave 维持 hovered，防止 chip→卡片过渡闪烁。
            <Box onMouseEnter={hoverEnter} onMouseLeave={hoverLeave}>
              <SuggestionCard
                title={stats}
                columns={columns}
                accent={promptAccent}
                footer={
                  peekClipped
                    ? t('input-fold-peek-footer', { lines: foldText.split('\n').length })
                    : undefined
                }
                rows={peekVisualLines.map((row, index) => (
                  <Text key={index} wrap="truncate-end">
                    {row}
                  </Text>
                ))}
                onRowPick={() => {
                  updateFoldBlock(null);
                  setHovered(false);
                }}
              />
            </Box>
          )}
        </OverlayAbove>
      )}
      {attachedContexts.length > 0 && (
        // chip 条位于提示边框正上方的带状区域——
        // `[Image #N]` token 在输入内占据的行带。
        // 芯片并排布局，每个在行尾截断，因此
        // 无论有多少面板暂存，条带始终恰好一行高
        // 上下文或其标题有多长。
        <Box
          flexDirection="row"
          width="100%"
          height={1}
          overflow="hidden"
          paddingLeft={2}
          columnGap={2}
        >
          {attachedContexts.map((item) => (
            // 每个 chip 都是独立可收缩的单元格（ink 盒按
            // 默认）因此长标题会在它自己的末尾截断，而不是
            // 将后面的芯片挤出该行。
            <Box key={item.id} overflow="hidden">
              <Text color={promptAccent} wrap="truncate-end">
                {t('prompt-attached-context-chip', { title: item.title })}
              </Text>
            </Box>
          ))}
        </Box>
      )}
      {toast && (
        // position=absolute 占用零布局高度，因此转录永远不会
        // 在通知出现/消失时偏移；该层浮动一个
        // 提示符边框上方的行，右对齐。
        <Box
          position="absolute"
          marginTop={-1}
          height={1}
          width="100%"
          paddingLeft={2}
          paddingRight={1}
          flexDirection="column"
          justifyContent="flex-end"
          overflow="hidden"
        >
          <Box justifyContent="flex-end">
            <Text color={toast.color} dimColor={!toast.color} wrap="truncate">
              {toast.text}
            </Text>
          </Box>
        </Box>
      )}
      {/* The prompt's own top/bottom border rows, self-drawn so the effort
          overlay can play on them (sweep → tier name → fade; see
          EffortInputBorder). Idle colour keeps the plan-mode accent the old
          Box border carried. */}
      <EffortInputBorder
        effort={channel.reasoningEffort}
        levels={channel.effortLevels}
        columns={columns}
        idleColor={promptAccent}
        topRightLabel={topRightLabel}
      >
        <Box flexDirection="row" alignItems="flex-start" width="100%">
          {/* ⌂ 会话列表入口：点击打开会话浏览；hover 提亮为输入框强调色。
              行首固定 2 列（`⌂` 1 列 + 分隔空格 1 列，见 homeButtonCols）；
              未传 onOpenSessions 时整体不渲染（宽度预算同步归还）。 */}
          {onOpenSessions !== undefined && (
            <Box
              flexShrink={0}
              onClick={(event) => {
                event.stopImmediatePropagation();
                onOpenSessions?.();
              }}
              onMouseEnter={() => {
                setHomeHovered(true);
              }}
              onMouseLeave={() => {
                setHomeHovered(false);
              }}
            >
              <Text
                dimColor={!homeHovered}
                bold={homeHovered}
                color={homeHovered ? promptAccent : undefined}
              >
                {HOME_BUTTON_TEXT}
              </Text>
            </Box>
          )}
          <EffortChargeGlyph
            effort={channel.reasoningEffort}
            levels={channel.effortLevels}
            working={channel.working}
          />
          {vimEnabled && (
            <Text bold color={vimInsert ? 'success' : 'warning'}>
              {vimInsert ? 'INSERT' : 'NORMAL'}{' '}
            </Text>
          )}
          <Box
            ref={expanded ? undefined : valueBoxRef}
            flexGrow={1}
            flexShrink={1}
            onClick={handleValueClick}
            onDragStart={handleDragStart}
            onDragMove={handleDragMove}
            onDragEnd={handleDragEnd}
          >
            {value.length === 0 ? (
              // 保留一个空白插入符单元格：终端绘制
              // 物理光标处的输入法预编辑（拼音），它停放在
              // 就在此处，因此其他任何东西都不得占用此单元格。
              <>
                {nativeCursor ? <Text> </Text> : caretCell('empty', ' ')}
                {/* 三幕点焰第二幕：空输入行居中短暂浮现档名大写（纯文
                    本流自带偏移空格——不引入嵌套 Box，行数恒定；有文字
                    时不显示）。3 = 行内 `❯ `（2 列）+ 空输入块光标（1
                    列）；行首 ⌂ 入口渲染时徽标之前还要多占它的列数。 */}
                <EffortTierBadge
                  effort={channel.reasoningEffort}
                  levels={channel.effortLevels}
                  columns={columns}
                  leadingColumns={3 + homeButtonCols}
                />
              </>
            ) : (
              <Box flexDirection="column">{rendered}</Box>
            )}
          </Box>
          {/* 全屏草稿编辑入口（ASCII 字形 EXPAND_MARK）：点击展开；hover 提亮为输入框强调色。
              inputWidth 已为它预留 2 列（见渲染派生区）；设置关闭时
              整体不渲染（宽度预算同步归还）。 */}
          {expandEnabled && (
            <Box
              flexShrink={0}
              onClick={(event) => {
                event.stopImmediatePropagation();
                toggleExpand();
              }}
              onMouseEnter={() => {
                setExpandHovered(true);
              }}
              onMouseLeave={() => {
                setExpandHovered(false);
              }}
            >
              <Text
                dimColor={!expandHovered}
                bold={expandHovered}
                color={expandHovered ? promptAccent : undefined}
              >
                {EXPAND_MARK}
              </Text>
            </Box>
          )}
        </Box>
      </EffortInputBorder>
      {/* Agent-view footer: "← N agents" when background sessions are
          waiting on the user, "← for agents" otherwise — the ← affordance's
          discoverability hint. Only rendered when the Chat screen supplies
          the count. */}
      {backgroundAgentsNeedingInput !== undefined && (
        <Box flexDirection="row" justifyContent="flex-end" paddingRight={2}>
          <Text dimColor>
            {backgroundAgentsNeedingInput > 0
              ? t('input-background-hint-count', { n: backgroundAgentsNeedingInput })
              : t('input-background-hint-idle')}
          </Text>
        </Box>
      )}
    </Box>
  );
}
