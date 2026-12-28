// UI/TUI/src/components/messages/AssistantToolUseMessage.tsx
import { basename, dirname, extname } from 'node:path';

import * as JsDiff from 'diff';
import React from 'react';

import { cleanRenderText } from '../../channel/sanitize';
import { useRevealVersion } from '../../hooks/useRevealVersion';
import { getLang, type I18nKey, t, tOr } from '../../i18n';
import type { ClickEvent } from '../../ink/events/click-event';
import { useAnimationFrame } from '../../ink/hooks/useAnimationFrame';
import { stringWidth } from '../../ink/string-width';
import type { Color } from '../../ink/styles';
import { truncateToWidth } from '../../ink/truncate-to-width';
import { foldLongLines } from '../../lib/fold-long-lines';
import { primaryComboString } from '../../lib/keymap';
import { imagePathMediaType } from '../../lib/pasted-image-path';
import { truncateMiddle } from '../../lib/truncate-middle';
import { isMinimalUiMode } from '../../minimal-ui-mode';
import { formatDuration } from '../../terminal-utils/format';
import { getTheme, type Theme } from '../../theme';
import { formatClock } from '../../trajectory/format';
import type { ToolBackground } from '../../tui-display-prefs';
import { getNerdFontIcons, subscribeNerdFontIcons } from '../../tui-display-prefs';
import { Box, Text, useTerminalSize } from '../../ui';
import { transcriptRowIdentity } from '../../view/contracts/read-view';
import type {
  ToolCallView,
  ToolFileDiff,
  ToolPresentedFile,
  ToolResultView,
  ToolRow,
} from '../../view/runtime';
import { useTheme } from '../design-system/ThemeProvider';
import { isPatchDiff, parseFilePatch, patchHeader, type ToolPatchDiff } from '../diff-patch';
import { useRevealScope } from '../reveal-scope';
import { findRevealKey, revealLinesOf, scopeRevealKey, snapReveal } from '../smooth-reveal';
import { SplitDiffView } from '../SplitDiffView';
import { SyntaxText } from '../SyntaxText';
import { useTooltip } from '../Tooltip';
import { ToolUseLoader } from '../ToolUseLoader';
import type { AgentMessageState } from './agent-team';
import { liveOutputMaxLines, liveOutputView } from './live-output-lines';
import { presentCardSurface } from './present-card-background';
import { previewableImages } from './presented-image';
import { PresentedImageStrip, PresentedImageThumb } from './PresentedImageThumb';
import { agentMessageStateColor, agentMessageStateText } from './TranscriptLeaves';

type Props = {
  tool: ToolRow;
  /** 添加消息之间的顶部外边距。 */
  marginTopOnTurn: boolean;
  /** Ctrl+O 详细模式：显示完整 args/result 而不是预览。 */
  verbose: boolean;
  /** 消息选择模式高亮。 */
  isSelected?: boolean;
  /** 自行展开的行（点击 / Enter）；卡片保持
   *  为工具卡片配置的背景。 */
  isExpanded?: boolean;
  /**
   * 鼠标点击（全屏）：切换该行的展开状态——与点击
   * 其他转录行相同的操作。也使本地化的 ctrl+o 展开
   * 提示（lines-folded-expand）可通过鼠标操作。
   */
  onClick?(event: ClickEvent): void;
  /**
   * 轨迹指针，作为失败调用下方额外的一行 `⎿` 渲染。
   *
   * 它仅出现在最新的未见过失败上，因此即使会话有十几个
   * 失败调用，也仍只显示一个指针——失败时刻
   * 才是值得提及轨迹的地方，提及十二次
   * 不如提及一次。
   */
  footnote?: string;
  /** Diff 呈现偏好；`auto` 按终端宽度选择。 */
  diffLayout?: 'auto' | 'split' | 'unified';
  /** 普通、未选中工具卡片表面的背景处理。 */
  toolBackground?: ToolBackground;
  /**
   * 点击执行（全屏）：为工具的文件路径打开文件操作菜单。提供该回调时，
   * 卡片头部（以及 diff 路径行）中的路径会渲染为带下划线且可点击；
   * 点击会阻止冒泡，因此该行自身的折叠切换不会触发。
   */
  onOpenFile?: (path: string) => void;
  /**
   * 点击执行（全屏）：为 `present` 卡片的图像行打开
   * 共享图像预览。图像行通过其扩展名识别
   * （`imagePathMediaType`），因此会预览而不是打开
   * 文件操作菜单；没有此 prop 时该行保留 `onOpenFile`。
   */
  onPreviewFile?: (path: string) => void;
  /**
   * 模态图片预览独占终端图像预算：交付卡片的内联
   * 缩略图保留其单元格框（不重排），但不绘制像素。
   */
  suppressImageGraphics?: boolean;
  /**
   * 终端卡片头部折叠（设置项 `moss-tui.foldTerminalCommand`）：
   * 折叠的卡片保留命令标题的第一行源码，外加
   * `+N lines` 提示；详细/展开的卡片渲染完整标题。
   */
  foldTerminalCommand?: boolean;
  /**
   * 平滑流式显示（设置项 `moss-tui.smoothStreaming`）：卡片的
   * 正文（diff hunk / 写入内容——模型编写的文本，而非工具
   * 输出）在首次出现时以均匀的约 30fps 逐行显示，
   * 而不是一整块突兀地出现。只有待处理的 CALL 视图会动画；
   * 已结算的结果视图会完整绘制（真实输出是进度，而非
   * 文本），重放的卡片也是如此。
   */
  smoothReveal?: boolean;
  /** 实时到达的行（channel `fresh`）：控制揭示参与——
   *  重放的卡片必须完整绘制。 */
  fresh?: boolean;
  /** MessageList 提供的揭示版本，以避免每张卡片一个 store 订阅者。 */
  revealVersion?: number;
  revealOwner?: object;
  /** transcript 窗口上限折叠了该行的来源：完整的 args/result 载荷已被丢弃
   *  （会话日志仍保留它们），只剩预览——展开卡片会说明这一点，
   *  而不是把预览冒充为完整文本。 */
  sourceFolded?: boolean;
  /** 全屏布局：运行中的卡片显示更多实时输出行
   *  （`tool.liveOutput`：8 行而非 5 行；verbose/展开时
   *  显示整个保留的尾部）。 */
  fullscreen?: boolean;
};

/** 工具显示名称通过 `tool-name-*` 词典族本地化（i18n.ts）：
 *  MOSS 发出小写工具 id（`bash`），显示名称按语言解析——专有名词
 *  （Bash、PowerShell）在 zh 中保持不变。未映射的 id（插件、新的上游工具）
 *  回退为首字母大写的 id：那是名称，不是文案——无需翻译。
 *  键在此作为字面量出现，因此 verify-i18n 的死键扫描无需 DYNAMIC_PREFIXES 条目
 *  即可看到它们。 */
const TOOL_NAME_KEYS: Record<string, I18nKey> = {
  bash: 'tool-name-bash',
  powershell: 'tool-name-powershell',
  read: 'tool-name-read',
  glob: 'tool-name-glob',
  grep: 'tool-name-grep',
  write: 'tool-name-write',
  edit: 'tool-name-edit',
  apply_patch: 'tool-name-apply_patch',
  todo_write: 'tool-name-todo_write',
  present: 'tool-name-present',
  subagent: 'tool-name-subagent',
  web_search: 'tool-name-web_search',
};

function displayName(name: string, displayKey?: string): string {
  // 按自己的方式命名工具的后端（MOSS `Read`、`Bash`）
  // 为卡片视图提供键；原始名称是回退。
  if (displayKey !== undefined) return tOr(displayKey, name);
  const key = TOOL_NAME_KEYS[name];
  if (key !== undefined) return t(key);
  if (name.length === 0) return name;
  return name[0]!.toUpperCase() + name.slice(1);
}

function parseJsonArgs(args: string): unknown {
  try {
    return JSON.parse(args);
  } catch {
    return undefined;
  }
}

function jsonArgsLanguage(args: string): 'json' | undefined {
  return parseJsonArgs(args) === undefined ? undefined : 'json';
}

// --- SendMessage 卡片（父级向子 agent 转发消息） --------

/** 该卡片所承接的 CC 中继工具。Task* 委派已有了一等界面（子代理卡片 +
 *  瀑布图），因此本卡片所替代的原始 JSON 转储只属于 SendMessage——
 *  再为 Task 做第二种消息风格卡片会与那个界面重复。 */
const SEND_MESSAGE_TOOL = 'SendMessage';

/** SendMessage 卡片从调用参数中需要的内容：寻址目标（pin.name，否则用 `to`
 *  短 id）、正文、摘要和恢复标记。冗余的传输字段（to/type/recipient/content）
 *  从不渲染——它们只存在于原始层。 */
interface SendMessageCard {
  readonly target: string;
  readonly resuming: boolean;
  readonly text: string;
  readonly summary?: string;
}

const recOf = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
const strOf = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;

/** 解析一次 SendMessage 调用；参数不是可识别的
 *  中继形状时为 undefined（此时使用通用卡片）。 */
function sendMessageCardOf(tool: ToolRow): SendMessageCard | undefined {
  if (tool.name !== SEND_MESSAGE_TOOL) return undefined;
  const args = recOf(parseJsonArgs(tool.argsFull ?? tool.argsText));
  if (args === undefined) return undefined;
  const to = strOf(args.to) ?? strOf(args.recipient);
  const text = strOf(args.message) ?? strOf(args.text);
  if (to === undefined || text === undefined) return undefined;
  const pin = recOf(args.pin);
  const pinName = strOf(pin?.name);
  const target = pinName ?? (to.length > 8 ? `${to.slice(0, 8)}...` : to);
  return {
    target,
    resuming: args.resuming === true || args.resume === true,
    text,
    ...(strOf(args.summary) === undefined ? {} : { summary: strOf(args.summary) }),
  };
}

/** 结构化结果可显式命名的交付状态。 */
const SEND_MESSAGE_EXPLICIT: Readonly<Record<string, AgentMessageState>> = Object.freeze({
  delivered: 'delivered',
  held: 'held',
  refused: 'refused',
  expired: 'expired',
});

/** 一张 SendMessage 卡片的已结算状态——UI 侧对
 *  backends/MOSS/send-message.ts 规则的镜像（UI 层不得导入
 *  backends，verify:boundary）：仅有调用是 `issued`；错误结果是
 *  拒绝事实；命名了状态的 `delivery`/`status` 结构字段
 *  会精确标记该状态；任何其他形态——包括裸成功——都是
 *  `unknown`，绝不猜测投递状态。 */
function sendMessageCardState(tool: ToolRow): AgentMessageState {
  if (tool.status === 'running') return 'issued';
  if (tool.status === 'error') return 'refused';
  const structured = recOf(parseJsonArgs(tool.resultFull ?? tool.resultText ?? ''));
  if (structured !== undefined) {
    for (const key of ['delivery', 'status'] as const) {
      const named = SEND_MESSAGE_EXPLICIT[strOf(structured[key]) ?? ''];
      if (named !== undefined) return named;
    }
  }
  return 'unknown';
}

/** The resumed fact of a structured result: resumedAgentId, or the pin's
 *  agent id — displayed as「已唤醒 <短id>」. */
function sendMessageResumedOf(tool: ToolRow): string | undefined {
  if (tool.status === 'running') return undefined;
  const structured = recOf(parseJsonArgs(tool.resultFull ?? tool.resultText ?? ''));
  if (structured === undefined) return undefined;
  const resumed =
    strOf(structured.resumedAgentId) ??
    strOf(recOf(structured.pin)?.agentId) ??
    strOf(recOf(structured.pin)?.id);
  return resumed === undefined
    ? undefined
    : resumed.length > 8
      ? `${resumed.slice(0, 8)}...`
      : resumed;
}

function filePathFromTool(
  tool: ToolRow,
  view: ToolCallView | ToolResultView | undefined,
): string | undefined {
  if (view !== undefined && typeof view.filePath === 'string') return view.filePath;
  if (view !== undefined && 'path' in view && typeof view.path === 'string') return view.path;
  const parsed = parseJsonArgs(tool.argsFull ?? tool.argsText);
  if (parsed !== null && typeof parsed === 'object') {
    const record = parsed as Record<string, unknown>;
    for (const key of ['file_path', 'path'])
      if (typeof record[key] === 'string') return record[key];
  }
  return undefined;
}

function languageFromPath(path: string | undefined): string | undefined {
  const language = path === undefined ? undefined : extname(path).slice(1).toLowerCase();
  return language === '' ? undefined : language;
}

// --- 结构化正文行 --------------------------------------------------
// 工具的展示视图（moss-tools 的 presentCall/presentResult，在
// 由通道提供）在此处转换为逐行渲染意图。约定是：
// 主体挂在 `  ⎿  ` 边栏（首行）/空白续行下，因此
// 工具输出在视觉上嵌套在其标题之下，而不是左对齐贴边。

/** `hint` 是轨迹指针：内敛，绝不与输出争抢。
 *  `live` 是运行中调用的实时输出行：暗色、单行（截断）。 */
type BodyTone = 'add' | 'del' | 'dim' | 'plain' | 'error' | 'hint' | 'path' | 'live';
type BodyLine = {
  readonly text: string;
  readonly tone: BodyTone;
  /** 以粗体渲染文本（已交付文件的名称）。 */
  readonly bold?: boolean;
  /** 显式主题颜色；优先于色调映射。 */
  readonly color?: keyof Theme;
  /** 在文本前渲染的彩色前缀（files 卡片的类型徽标）。 */
  readonly lead?: { readonly text: string; readonly color?: keyof Theme; readonly bold?: boolean };
  /** 该行的折叠提示：静止时暗色，悬停时变为文本色，使
   *  开关在点击前即可读（压缩行的模式）。 */
  readonly revealOnHover?: boolean;
  /** `path` 行：文本不是路径本身时点击打开的文件
   *  （移动文件的 `old → new`）。 */
  readonly target?: string;
  /** `path` 行：路径之后的弱化文本（补丁文件的 `(+N -M)`）。 */
  readonly suffix?: string;
  /** 可交付图像行：点击名称会打开共享图像预览，而不是文件操作菜单。
   *  若产出工具报告了绝对路径则直接使用；否则打开器会相对于会话 cwd
   *  解析它。 */
  readonly previewPath?: string;
};

/** 折叠的文本正文保留三行。 */
const TEXT_BODY_MAX_LINES = 3;
/** diff 主体上限为上游聊天行的 8（moss-client-ui-tool 的
 *  CHAT_DIFF_MAX_LINES）——信息密度高于日志输出。 */
const DIFF_BODY_MAX_LINES = 8;
/** 双窗格 diff 的最小终端宽度：低于此值时每个窗格
 *  会被挤压到约 50 列以下，统一视图更易读。 */
const SPLIT_DIFF_MIN_COLS = 110;
/** 详细（Ctrl+O / 展开）正文通过有界行窗口渲染：
 *  完整结果可能有数万行，在一次渲染中布局它
 *  会构建帧预算无法承受的 Yoga 树。窗口
 *  保持头部可读，并准确说明它正在显示保留源中的
 *  多少内容——源本身保留每一行。 */
const VERBOSE_BODY_WINDOW = 400;

const GUTTER_FIRST = ' > ';
const GUTTER_REST = '   ';

const add = (text: string): BodyLine => ({ text, tone: 'add' });
const del = (text: string): BodyLine => ({ text, tone: 'del' });
const dim = (text: string): BodyLine => ({ text, tone: 'dim' });
const plain = (text: string): BodyLine => ({ text, tone: 'plain' });

/** 按类别着色的工具名称（雾蓝点缀）：读取/搜索工具保持品牌蓝，
 *  修改文件的工具使用暖金点缀，执行/终端工具使用雾青。
 *  导出供子代理卡片使用，以镜像 transcript 工具卡名称样式。 */
const TOOL_NAME_MUTATE = new Set(['edit', 'write', 'apply_patch', 'multiedit', 'notebookedit']);
const TOOL_NAME_EXEC = new Set(['bash', 'bashpersistent', 'sh', 'shell', 'terminal', 'pwsh']);
export function toolNameColor(raw: string, category?: 'mutate' | 'exec' | 'other'): keyof Theme {
  // 后端声明的颜色族优先于下面的 id 启发式规则。
  if (category === 'mutate') return 'toolNameMutate';
  if (category === 'exec') return 'toolNameExec';
  if (category === 'other') return 'accent';
  const n = raw.toLowerCase();
  if (TOOL_NAME_MUTATE.has(n)) return 'toolNameMutate';
  if (TOOL_NAME_EXEC.has(n)) return 'toolNameExec';
  return 'accent';
}

/** 统一 diff 在每个变更块周围保留的上下文行数（git 的
 *  默认值）。卡片定位变更而不是重放整个文件
 *  （issue #1777）。 */
const DIFF_CONTEXT_LINES = 3;

/** 结构化重新 diff 的预算。整文件修改前/后镜像（
 *  MOSS 后端）可能任意大，而 jsdiff 的 Myers 过程会在
 *  渲染期间同步运行——完整重写一个大文件曾耗费数秒。
 *  超过此预算时 jsdiff 会中止（返回 undefined），卡片回退到
 *  有界的全文本列表；无论哪种方式，普通行数上限都会
 *  限制行数。 */
const DIFF_MAX_EDIT_LENGTH = 4000;
const DIFF_TIMEOUT_MS = 100;

/** `start,count` 作为 unified-diff 范围：git 对单行
 *  范围省略 `,1`。 */
function diffRange(start: number, count: number): string {
  return count === 1 ? String(start) : `${start},${count}`;
}

/** 统一 hunk 头中一侧的范围：以文件行号表示的 `start,count`，
 *  或当该侧文件位置未知时为 undefined。零行的一侧指的是范围之前的
 *  那一行（git 的约定），因此已知起点 S 映射为 `S + hunkStart - 2`——
 *  从 1 开始的整文件镜像保持 `0,0` 写法。
 *  没有起点时，该侧是完整的空镜像（新文件的修改前镜像或已删除文件的
 *  修改后镜像），同样也是 `0,0`。 */
function hunkRange(
  start: number | undefined,
  hunkStart: number,
  lines: number,
): string | undefined {
  if (lines === 0)
    return start === undefined ? '0,0' : diffRange(Math.max(0, start + hunkStart - 2), 0);
  return start === undefined ? undefined : diffRange(start + hunkStart - 1, lines);
}

/** 一个块的 `@@ -a,b +c,d @@` 头部；当文本的文件位置
 *  未知时为 undefined。`oldStart`/`newStart` 是差异首行文本
 *  在文件中从 1 开始的行号；只有知道文本是
 *  整文件映像（或已知切片）的生产者才能设置它们，因此缺失偏移
 *  保持无编号而非猜测（#250 P2-3）。 */
function hunkHeader(
  hunk: JsDiff.StructuredPatchHunk,
  oldStart: number | undefined,
  newStart: number | undefined,
): string | undefined {
  const oldRange = hunkRange(oldStart, hunk.oldStart, hunk.oldLines);
  const newRange = hunkRange(newStart, hunk.newStart, hunk.newLines);
  return oldRange === undefined || newRange === undefined
    ? undefined
    : `@@ -${oldRange} +${newRange} @@`;
}

/** git 统一格式中的一个 hunk 正文：上下文行保留前导
 *  空格，删除行加 `-`，新增行加 `+`。`\ No newline` 标记不含
 *  可读内容，会被丢弃（补丁解析器也如此处理）。 */
function hunkBodyLines(hunk: JsDiff.StructuredPatchHunk): BodyLine[] {
  const out: BodyLine[] = [];
  for (const raw of hunk.lines) {
    if (raw.startsWith('\\')) continue;
    const marker = raw[0] ?? ' ';
    const text = raw.slice(1);
    out.push(
      marker === '-' ? del(`-${text}`) : marker === '+' ? add(`+${text}`) : plain(` ${text}`),
    );
  }
  return out;
}

/** 补丁文件 → 其头部与编号的 hunk 行：每行在
 *  与文件最大行号等宽的边栏中携带其真实行号
 *  （删除行为旧行号，其余为新行号）；`⋯` 分隔各个 hunk。没有可读
 *  hunk 的补丁显示其自身的行，按标记着色。 */
function patchLines(diff: ToolPatchDiff, multiFile: boolean): BodyLine[] {
  const parsed = parseFilePatch(diff);
  const header = patchHeader(diff, parsed, multiFile);
  const out: BodyLine[] = [
    header.kind === 'path'
      ? { text: header.path, tone: 'path', target: header.target, suffix: header.suffix }
      : dim(header.text),
  ];
  if (parsed.raw !== undefined) {
    for (const line of parsed.raw)
      out.push(line.startsWith('+') ? add(line) : line.startsWith('-') ? del(line) : plain(line));
    return out;
  }
  const width = String(parsed.maxLineNo).length;
  parsed.hunks.forEach((hunk, index) => {
    if (index > 0) out.push(dim('...'));
    for (const line of hunk.lines) {
      const no = String((line.kind === 'del' ? line.oldNo : line.newNo) ?? '').padStart(width);
      if (line.kind === 'del') out.push(del(`${no} - ${line.text}`));
      else if (line.kind === 'add') out.push(add(`${no} + ${line.text}`));
      else out.push(plain(`${no}   ${line.text}`));
    }
  });
  return out;
}

/** diff 联合中的旧/新文本成员（补丁 diff 通过
 *  {@link patchLines} 渲染）。 */
type ToolTextDiff = Exclude<ToolFileDiff, ToolPatchDiff>;

/** 一侧的文本 → 显示行（上游 contentLines 规则：空文本为 0 行；单个尾随
 *  换行是终止符，而非一行；内部空行保留）。hunk 路径从 jsdiff 得到相同规则；
 *  此处列举只是超预算时的回退方案。 */
function sideLines(text: string): string[] {
  if (text === '') return [];
  const lines = text.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/** 当 diff 过大、无法在渲染预算内分块时使用的全文回退：
 *  先删除行再添加行，没有 hunk 头（此处位置
 *  未知）。普通行数上限像对待其他正文一样约束行数。 */
function wholeTextDiffLines(diff: ToolTextDiff): BodyLine[] {
  const out: BodyLine[] = [];
  if (diff.oldText !== null) for (const line of sideLines(diff.oldText)) out.push(del(`-${line}`));
  for (const line of sideLines(diff.newText)) out.push(add(`+${line}`));
  return out;
}

/** 一个旧/新文件差异 → git 风格块：每个块显示其变更加上
 *  {@link DIFF_CONTEXT_LINES} 行上下文，删除行和新增行相邻，
 *  并且——当后端告知文本起始位置时——块头部
 *  带真实文件行号。没有偏移量时块不打印数字，
 *  而由 `⋯` 分隔块（#250 P2-3，#1777）。 */
function oldNewDiffLines(diff: ToolTextDiff): BodyLine[] {
  const patch = JsDiff.structuredPatch(
    '',
    '',
    diff.oldText ?? '',
    diff.newText,
    undefined,
    undefined,
    {
      context: DIFF_CONTEXT_LINES,
      maxEditLength: DIFF_MAX_EDIT_LENGTH,
      timeout: DIFF_TIMEOUT_MS,
    },
  );
  // 超出预算：改用有界列表以保持帧响应性。
  if (patch === undefined) return wholeTextDiffLines(diff);
  const out: BodyLine[] = [];
  patch.hunks.forEach((hunk, index) => {
    const header = hunkHeader(hunk, diff.oldStart, diff.newStart);
    if (header !== undefined) out.push(dim(header));
    else if (index > 0) out.push(dim('...'));
    // 逐行追加：一个 hunk 每个文件行可携带一行，而展开
    // 将大数组传入单个 `push` 调用会触及引擎的参数上限。
    for (const line of hunkBodyLines(hunk)) out.push(line);
  });
  return out;
}

/** 差异块 → 统一卡片行。头部已为常见的单块情况携带路径；
 *  多块时用路径行分隔文件，用 `⋯` 分隔同一文件中
 *  分散的块（上游 DiffBlock）。旧/新文件差异会重新差异化为
 *  git 风格块（#1777）；补丁文件（`ToolFileDiff.patch`）
 *  通过 {@link patchLines} 渲染。 */
function diffLines(diffs: readonly ToolFileDiff[]): BodyLine[] {
  const out: BodyLine[] = [];
  let prevPath: string | undefined;
  for (const diff of diffs) {
    if (isPatchDiff(diff)) {
      out.push(...patchLines(diff, diffs.length > 1));
      prevPath = diff.path;
      continue;
    }
    if (diffs.length > 1) {
      if (diff.path !== prevPath) out.push({ text: diff.path, tone: 'path' });
      else out.push(dim('...'));
    }
    prevPath = diff.path;
    // 同样的逐行追加规则：超预算回退会列出每个源行。
    for (const line of oldNewDiffLines(diff)) out.push(line);
  }
  return out;
}

/** 拼接视图内容载荷中的文本块（read/通用卡片）。 */
function contentLines(
  content: ReadonlyArray<{ readonly type: string; readonly text?: string }> | undefined,
): BodyLine[] {
  const text = (content ?? [])
    .map((block) => (block.type === 'text' ? (block.text ?? '') : ''))
    .join('')
    .trimEnd();
  if (text === '') return [];
  return text.split('\n').map(plain);
}

type PresentFamily = 'doc' | 'data' | 'deck' | 'media' | 'code' | 'archive' | 'other';

/** 扩展名 → 呈现族；所有未列出的都是 `other`。 */
const PRESENT_EXT_FAMILY: Readonly<Record<string, PresentFamily>> = {
  pdf: 'doc',
  doc: 'doc',
  docx: 'doc',
  md: 'doc',
  txt: 'doc',
  rtf: 'doc',
  odt: 'doc',
  pages: 'doc',
  csv: 'data',
  tsv: 'data',
  xls: 'data',
  xlsx: 'data',
  json: 'data',
  jsonl: 'data',
  yaml: 'data',
  yml: 'data',
  sql: 'data',
  parquet: 'data',
  ppt: 'deck',
  pptx: 'deck',
  key: 'deck',
  odp: 'deck',
  png: 'media',
  jpg: 'media',
  jpeg: 'media',
  gif: 'media',
  webp: 'media',
  svg: 'media',
  mp4: 'media',
  mov: 'media',
  mp3: 'media',
  wav: 'media',
  zip: 'archive',
  tar: 'archive',
  gz: 'archive',
  tgz: 'archive',
  rar: 'archive',
  '7z': 'archive',
  ts: 'code',
  tsx: 'code',
  js: 'code',
  jsx: 'code',
  py: 'code',
  go: 'code',
  rs: 'code',
  c: 'code',
  cpp: 'code',
  h: 'code',
  sh: 'code',
  java: 'code',
  rb: 'code',
  php: 'code',
  html: 'code',
  css: 'code',
};

/** 扩展特定的徽章，都恰好四个单元格；族徽章填充其余部分。 */
const PRESENT_EXT_CHIP: Readonly<Record<string, string>> = {
  pdf: 'PDF',
  md: 'MD',
  csv: 'CSV',
  json: 'JSON',
  jsonl: 'JSON',
  yaml: 'YAML',
  yml: 'YAML',
  docx: 'DOC',
  xls: 'XLS',
  xlsx: 'XLS',
  pptx: 'PPT',
  jpeg: 'JPG',
  jpg: 'JPG',
  webp: 'WEBP',
  html: 'HTML',
  cpp: 'CPP',
  tsx: 'TSX',
  jsx: 'JSX',
  ts: 'TS',
  js: 'JS',
  py: 'PY',
  go: 'GO',
  rs: 'RS',
  sh: 'SH',
  c: 'C',
  h: 'H',
  txt: 'TXT',
  mp4: 'MP4',
  mov: 'MOV',
  mp3: 'MP3',
  wav: 'WAV',
};

const PRESENT_FAMILY_CHIP: Readonly<Record<PresentFamily, string>> = {
  doc: 'DOC',
  data: 'DAT',
  deck: 'PPT',
  media: 'IMG',
  code: 'COD',
  archive: 'ZIP',
  other: 'FIL',
};

/** 类型颜色复用现有主题色系：不新增色阶。 */
const PRESENT_FAMILY_COLOR: Readonly<Record<PresentFamily, keyof Theme>> = {
  doc: 'ide',
  data: 'success',
  deck: 'toolNameMutate',
  media: 'merged',
  code: 'toolNameExec',
  archive: 'warning',
  other: 'subtle',
};

/** Nerd Font（Font Awesome）字形，每个占一个单元格；由需手动开启的设置选用。 */
const PRESENT_FAMILY_ICON: Readonly<Record<PresentFamily, string>> = {
  doc: '\uf15c',
  data: '\uf1c3',
  deck: '\uf1c4',
  media: '\uf1c5',
  code: '\uf121',
  archive: '\uf1c6',
  other: '\uf15b',
};

const PRESENT_EXT_ICON: Readonly<Record<string, string>> = {
  pdf: '\uf1c1',
  md: '\uf48a',
  doc: '\uf1c2',
  docx: '\uf1c2',
  xls: '\uf1c3',
  xlsx: '\uf1c3',
  csv: '\uf1c3',
  ppt: '\uf1c4',
  pptx: '\uf1c4',
};

const PRESENT_BAR = '\u258d';
/** 条形 + 四单元格徽章/单单元格图标 + 内边距：名称始终从这里开始。 */
const PRESENT_LEAD_WIDTH = 6;
/** 文件目录与其描述之间的分隔符。 */
const PRESENT_DETAIL_SEPARATOR = '  \u00b7  ';
/** 预览工作也以代码单元为界：零宽文本不消耗单元格。 */
const PRESENT_PREVIEW_CODE_UNITS = 1024;
const PRESENT_PREVIEW_CELLS = 512;
/** 展开字段可以换行，但任意日志/模型文本保持有界。 */
const PRESENT_EXPANDED_CODE_UNITS = 32_768;

function presentText(value: string, expanded = false): string {
  const limit = expanded ? PRESENT_EXPANDED_CODE_UNITS : PRESENT_PREVIEW_CODE_UNITS;
  let bounded = value.slice(0, limit);
  if (bounded.length < value.length && /[\uD800-\uDBFF]$/u.test(bounded))
    bounded = bounded.slice(0, -1);
  // 展开时不做单元格截断：cleanRenderText 随后测量一次，
  // 无需其逐前缀裁剪循环。在此之前预览输入很小
  // 该循环或卡片的中段截断都可以检查它们。
  const text = cleanRenderText(bounded, expanded ? Infinity : PRESENT_PREVIEW_CELLS);
  return bounded.length < value.length && !text.endsWith('...') ? `${text}...` : text;
}

function presentChip(ext: string, family: PresentFamily): string {
  const chip = Object.hasOwn(PRESENT_EXT_CHIP, ext)
    ? PRESENT_EXT_CHIP[ext]!
    : PRESENT_FAMILY_CHIP[family];
  return chip.padEnd(4, ' ');
}

/** 二进制单位，小于 10 保留一位小数（2.4 MB），大于则不保留（12 MB）。 */
function presentSizeText(size: number): string {
  if (size < 1024) return `${size} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = size / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(value >= 10 ? 0 : 1).replace(/\.0$/u, '')} ${units[unit]}`;
}

/** 区域感知的短时间戳：今天显示时间，昨天显示“昨天”，否则显示月/日。 */
function presentTimeText(mtimeMs: number): string {
  const locale = getLang() === 'zh' ? 'zh-CN' : 'en-US';
  const then = new Date(mtimeMs);
  const now = new Date();
  if (then.toDateString() === now.toDateString()) {
    return new Intl.DateTimeFormat(locale, {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(then);
  }
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (then.toDateString() === yesterday.toDateString()) {
    return new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(-1, 'day');
  }
  return new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric' }).format(then);
}

/** 文件的目录（带尾部斜杠）以及净化后的描述。 */
function presentDetail(file: ToolPresentedFile): { dir: string; description: string | undefined } {
  const directory = presentText(dirname(file.path));
  const description = presentText(file.description ?? '');
  const dir =
    directory === '.' || directory === ''
      ? ''
      : directory.endsWith('/') || directory.endsWith('\\')
        ? directory
        : `${directory}/`;
  return {
    dir,
    description: description === '' ? undefined : description,
  };
}

/** 声明的总大小，仅当每个文件都报告了它。 */
function presentedTotalSize(files: readonly ToolPresentedFile[]): number | undefined {
  if (files.length === 0 || files.some((file) => file.size === undefined)) return undefined;
  return files.reduce((sum, file) => sum + (file.size ?? 0), 0);
}

/**
 * 交付卡片：每个文件一行粗体、可点击的行（类型徽标/图标 +
 * 基名 + 右对齐的大小/时间）。单个折叠的交付物会附加
 * 目录/描述预览。展开的卡片显示解析后的路径和
 * 描述，不受预览的单元格限制，并在卡片内换行。
 */
function presentedFileLines(
  files: readonly ToolPresentedFile[],
  columns: number,
  icons: boolean,
  expanded: boolean,
): BodyLine[] {
  const rowBudget = Math.max(24, columns - 6);
  const lines: BodyLine[] = [];
  for (const file of files) {
    const displayName = presentText(basename(file.path));
    const ext = extname(displayName).slice(1).toLowerCase();
    const family = Object.hasOwn(PRESENT_EXT_FAMILY, ext) ? PRESENT_EXT_FAMILY[ext]! : 'other';
    const token = icons
      ? Object.hasOwn(PRESENT_EXT_ICON, ext)
        ? PRESENT_EXT_ICON[ext]!
        : PRESENT_FAMILY_ICON[family]
      : presentChip(ext, family);
    const lead = icons ? `${PRESENT_BAR}${token}    ` : `${PRESENT_BAR}${token} `;
    const metaParts: string[] = [];
    if (file.size !== undefined) metaParts.push(presentSizeText(file.size));
    if (file.mtimeMs !== undefined) metaParts.push(presentTimeText(file.mtimeMs));
    // 先丢弃时间戳，再丢弃大小，最后才压缩名称。
    while (
      metaParts.length > 0 &&
      rowBudget - PRESENT_LEAD_WIDTH - stringWidth(metaParts.join(' \u00b7 ')) - 2 < 12
    ) {
      metaParts.pop();
    }
    const meta = metaParts.join(' \u00b7 ');
    const nameBudget = Math.max(
      12,
      rowBudget - PRESENT_LEAD_WIDTH - (meta === '' ? 0 : stringWidth(meta) + 2),
    );
    const shownName = truncateMiddle(displayName, nameBudget);
    const gap =
      meta === ''
        ? 0
        : Math.max(2, rowBudget - PRESENT_LEAD_WIDTH - stringWidth(shownName) - stringWidth(meta));
    // 预览覆盖层可渲染的栅格图像（与
    // 输入区暂存，见 imagePathMediaType）会打开预览；其他所有
    // 可交付物——以及媒体类别中的视频/音频——保留菜单。
    const target = file.target ?? file.path;
    lines.push({
      text: meta === '' ? shownName : `${shownName}${' '.repeat(gap)}`,
      tone: 'plain',
      bold: true,
      target,
      ...(imagePathMediaType(target) === undefined ? {} : { previewPath: target }),
      lead: { text: lead, color: PRESENT_FAMILY_COLOR[family] },
      ...(meta === '' ? {} : { suffix: meta }),
    });
    if (expanded) {
      // 让折行路径与摘要的大小/时间列保持分离。
      lines.push({ text: presentText(target, true), tone: 'path', target });
      const description = presentText(file.description ?? '', true);
      if (description !== '')
        lines.push({ text: `${' '.repeat(PRESENT_LEAD_WIDTH)}${description}`, tone: 'dim' });
      continue;
    }
    if (files.length !== 1) continue;
    const { dir, description } = presentDetail(file);
    if (dir === '' && description === undefined) continue;
    const detailBudget = rowBudget - PRESENT_LEAD_WIDTH;
    const dirShown =
      dir === '' ? '' : truncateMiddle(dir, Math.max(8, Math.floor(detailBudget * 0.55)));
    const descRoom =
      detailBudget -
      stringWidth(dirShown) -
      (dirShown === '' ? 0 : stringWidth(PRESENT_DETAIL_SEPARATOR));
    const desc =
      description !== undefined && descRoom >= 6
        ? stringWidth(description) > descRoom
          ? `${truncateToWidth(description, descRoom - 1)}\u2026`
          : description
        : undefined;
    const detail =
      dirShown === ''
        ? (desc ?? '')
        : `${dirShown}${desc === undefined ? '' : `${PRESENT_DETAIL_SEPARATOR}${desc}`}`;
    if (detail !== '')
      lines.push({ text: `${' '.repeat(PRESENT_LEAD_WIDTH)}${detail}`, tone: 'dim' });
  }
  return lines;
}

/** 呈现器提供的标题；`files` 卡片拥有其本地化计数标题。 */
function viewTitle(view: ToolCallView | ToolResultView | undefined): string | undefined {
  return view === undefined || view.card === 'files' ? undefined : view.title;
}

/** 每张卡片的主体行；未知/缺失的形状返回 []，使调用方
 *  回退到原始结果文本。 */
function viewLines(
  view: ToolCallView | ToolResultView,
  columns: number,
  icons: boolean,
  expanded: boolean,
): BodyLine[] {
  switch (view.card) {
    case 'diff':
      return diffLines(view.diffs);
    case 'terminal': {
      // 调用侧的终端卡片尚无输出；只有 presentResult 的
      // 做。`in` 收窄调用/结果联合类型而无需额外类型。
      // 退出码/信号行不是正文内容：组件会渲染
      // 它们在线数上限之后（见 terminalExitLines），这样长输出可以
      // 绝不折叠掉失败结论。
      const out = (('output' in view ? view.output : undefined) ?? '').trimEnd();
      return out === '' ? [] : out.split('\n').map(plain);
    }
    case 'read':
      return contentLines('content' in view ? view.content : undefined);
    case 'generic':
      return contentLines('content' in view ? view.content : undefined);
    case 'files':
      // 单个可交付物无需展开即可显示其目录/描述；
      // 多个项在卡片展开前各自保持一行。
      return presentedFileLines(view.files, columns, icons, expanded);
    case 'search': {
      if (view.shape === 'paths') {
        const lines = view.paths.map(plain);
        if (view.truncated) lines.push(dim(t('search-results-total', { n: view.total })));
        return lines;
      }
      const lines: BodyLine[] = [];
      for (const file of view.files) {
        lines.push(plain(file.path));
        for (const match of file.matches) {
          lines.push(plain(`${match.lineNumber}: ${match.line}`));
        }
      }
      if (view.truncated) lines.push(dim(`... (${view.total} total)`));
      return lines;
    }
    default:
      return [];
  }
}

/** 折叠提示的紧凑字符计数器（1.2k / 3.4M）。 */
function compactChars(count: number): string {
  if (count < 10_000) return String(count);
  if (count < 10_000_000) return `${(count / 1000).toFixed(1)}k`;
  return `${(count / 1_000_000).toFixed(1)}M`;
}

/** Fold-hint parts: "3 行", "1.2k 字符" or "3 行 · 1.2k 字符" — one count per
 *  fold kind that actually hid something, composed in the localized unit
 *  words so the sentence grammar stays with i18n. */
function foldHintParts(hiddenLines: number, hiddenChars: number): string {
  const parts: string[] = [];
  if (hiddenLines > 0) parts.push(t('tool-card-lines-unit', { n: hiddenLines }));
  if (hiddenChars > 0) parts.push(t('tool-card-chars-unit', { n: compactChars(hiddenChars) }));
  return parts.join(' | ');
}

/** 折叠正文在超出卡片行预算时折叠；详细模式（Ctrl+O）
 *  始终不设上限。与 wrapText 的 "one extra line is shown directly" 一致。
 *  仅行折叠保留历史共享提示（lines-folded-expand），
 *  字节级一致；如果折叠还（或仅）裁剪了长行内的
 *  字符，则使用组合指示器，使隐藏量保持真实。 */
function capLines(
  lines: BodyLine[],
  max: number,
  verbose: boolean,
  hiddenChars: number,
): BodyLine[] {
  if (verbose || lines.length <= max) return lines;
  if (lines.length - max === 1) return lines;
  const hiddenLines = lines.length - max;
  // 在可见行内部被裁剪的字符带有自己的行内标记
  // （fold-long-lines）；提示会汇总行折叠所隐藏的内容——
  // 包含被切掉行的被裁剪字符——因此“有多少被
  // 隐藏"答案在一处。仅行的折叠保留历史
  // 共享提示字节完全相同。
  const hint =
    hiddenChars > 0
      ? {
          ...dim(
            t('tool-card-lines-hidden', {
              parts: foldHintParts(hiddenLines, hiddenChars),
              key: primaryComboString('transcript'),
            }),
          ),
          revealOnHover: true,
        }
      : {
          ...dim(
            t('lines-folded-expand', { n: hiddenLines, key: primaryComboString('transcript') }),
          ),
          revealOnHover: true,
        };
  return [...lines.slice(0, max), hint];
}

/** 正文行的长行裁剪（utils/fold-long-lines.ts）：上面的行数上限约束一张卡片
 *  绘制多少行，这里约束单行可以绘制多少行。对压缩文件的 `read`、最后一行
 *  永不换行的终端结果，或 `write` 载荷，都是单个 10 万字符的行——在
 *  `wrap="wrap"` 下，无论行预算如何，正文每帧都会排布数千个视觉行。
 *  当每一行都放得下时保持恒等（同一数组、同一行对象），因此普通卡片零分配。 */
function foldBodyLines(lines: BodyLine[]): { lines: BodyLine[]; hiddenChars: number } {
  let out: BodyLine[] | undefined;
  let hiddenChars = 0;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    const folded = foldLongLines(line.text);
    if (folded.hiddenChars === 0) {
      out?.push(line);
      continue;
    }
    out ??= lines.slice(0, index);
    out.push({ ...line, text: folded.text });
    hiddenChars += folded.hiddenChars;
  }
  return out === undefined ? { lines, hiddenChars: 0 } : { lines: out, hiddenChars };
}

/** 来自呈现视图的头部标题：终端卡片保持
 *  `Name(command)` 形状；其他一切渲染工具自己的标题
 *  （`Edit /path`、`Read /path (1 - 100)`），第一个词加粗。
 *  结果视图的标题仅在存在时替换调用视图的标题——
 *  已结算的终端卡片携带输出但没有自己的标题。 */
/** 头部参数显示预算：括号摘要是指针，而非
 *  载荷——完整参数位于详细/展开正文中。流式
 *  工具调用的参数可增长到数百 KB，每帧将其
 *  换行到头部 Text 曾是长输出停滞的主要原因（通过
 *  wrap-ansi 计算字符串宽度，在性能剖析中占 60%+ CPU）。 */
const HEADER_ARGS_BUDGET = 480;

function clipHeaderArgs(args: string): string {
  if (args.length <= HEADER_ARGS_BUDGET) return args;
  return `${args.slice(0, HEADER_ARGS_BUDGET)}...`;
}

/** 终端卡片头部折叠形状：实际渲染的行、多行折叠
 *  隐藏的源码行数，以及长行裁剪隐藏的字符数。 */
type FoldedTitle = { first: string; hiddenLines: number; hiddenChars: number };

/** 将多行终端命令标题折叠为其第一条源码行。
 *  原地统计 '\n' 分隔符，而不是物化行数组——
 *  运行中的卡片每秒重渲染，流式命令可达
 *  数百 KB，而上方 HEADER_ARGS_BUDGET 注释
 *  挡在头部之外的那份确切开销，不能经由折叠悄悄回流。
 *  （单独的 \r 标题并非 presentCall 产生的形态；CRLF 仅在首行
 *  规范化。）
 *
 *  两种独立折叠：
 *   - `foldLines`（`moss-tui.foldTerminalCommand` 设置）：多行
 *     脚本折叠为其第一条源码行，并报告为 `+N lines`。
 *   - 长行裁剪（始终开启——utils/fold-long-lines.ts）：命令常常是
 *     一整条巨大的单行（`python -c …`、压缩后的 blob、粘贴的
 *     `curl` 正文）。此头部 Text 会换行，因此未裁剪的 200k 字符命令
 *     会在卡片头部本身排布数千行——正是 HEADER_ARGS_BUDGET
 *     挡在行参数半区之外的同一种卡顿。
 *
 *  单条短标题返回 undefined：无需折叠，渲染与未折叠卡片保持
 *  字节一致（且头部保持 tooltip 静默）。 */
function foldTerminalTitle(title: string, foldLines: boolean): FoldedTitle | undefined {
  const firstEnd = title.indexOf('\n');
  let hiddenLines = 0;
  let body = title;
  if (firstEnd !== -1 && foldLines) {
    let separators = 1;
    for (let at = title.indexOf('\n', firstEnd + 1); at !== -1; at = title.indexOf('\n', at + 1))
      separators++;
    // 尾随换行是终止符，而不是一行。
    hiddenLines = separators - (title.endsWith('\n') ? 1 : 0);
    body = title.slice(0, title.charCodeAt(firstEnd - 1) === 13 ? firstEnd - 1 : firstEnd);
  }
  const clipped = foldLongLines(body);
  if (hiddenLines <= 0 && clipped.hiddenChars === 0) return undefined;
  return {
    first: clipped.text,
    hiddenLines: Math.max(0, hiddenLines),
    hiddenChars: clipped.hiddenChars,
  };
}

/** 当 header 隐藏了内容（折叠的脚本 / 被截断的参数 / 因宽度截断的标题）时，
 *  追加到 header 悬停 tooltip 的补充行：开始或结束的挂钟时间，
 *  以及最终结果的退出码 / 信号——
 *  即 header 的相对 `· 2m` 标签和正文的
 *  `Running… (…)` 行都没有说明的一切。时长有意排除在外：同一个值
 *  在卡片和浮层各显示一次，正是本 tooltip 旨在避免的那类
 *  噪音。完全可见的 header 不弹出任何内容（包括元信息）——
 *  重复或注释屏幕上已有内容的浮层是噪音，不是细节。
 *  该行没有计时数据时返回 ''。 */
function toolCardMetaTooltip(tool: ToolRow, isRunning: boolean, isError: boolean): string {
  const parts: string[] = [];
  const startedAt = tool.startedAt;
  if (isRunning) {
    if (startedAt !== undefined)
      parts.push(t('tool-tip-started', { time: formatClock(startedAt) }));
  } else {
    const durationMs = tool.durationMs;
    if (startedAt !== undefined && durationMs !== undefined) {
      parts.push(
        t(isError ? 'tool-tip-failed' : 'tool-tip-finished', {
          time: formatClock(startedAt + durationMs),
        }),
      );
    }
  }
  const resultView = tool.resultView;
  if (resultView !== undefined && resultView.card === 'terminal') {
    if (
      'exitCode' in resultView &&
      resultView.exitCode !== undefined &&
      resultView.exitCode !== 0
    ) {
      parts.push(t('tool-tip-exit', { code: resultView.exitCode }));
    }
    if ('signal' in resultView && resultView.signal !== undefined) {
      parts.push(t('tool-tip-signal', { name: String(resultView.signal) }));
    }
  }
  return parts.join(' | ');
}

/** 卡片头部尾部中紧邻文件路径段之前的边界字符。 */
const isHeaderPathBoundary = (ch: string | undefined): boolean =>
  ch === undefined || ch === ' ' || ch === '(';

/** 在头部 `tail`（前导工具词之后的所有内容）中定位 `filePath`，
 *  不与前导词或更早的路径段冲突。 */
function filePathOffset(tail: string, filePath: string): number {
  // `Edit /path` / `Read /path (1 - 100)`：路径紧跟在开头空格之后。
  if (
    tail.startsWith(` ${filePath}`) &&
    (tail.length === filePath.length + 1 || tail[filePath.length + 1] === ' ')
  ) {
    return 1;
  }
  // `Patch(stopped) · path`：path 位于尾部末尾。
  const atEnd = tail.length - filePath.length;
  if (atEnd >= 0 && tail.endsWith(filePath) && isHeaderPathBoundary(tail[atEnd - 1])) {
    return atEnd;
  }
  // `Patch(path)` / `Patch(old → new)`：路径紧邻右括号 `)` 之前。
  const beforeClose = tail.length - filePath.length - 1;
  if (
    beforeClose >= 0 &&
    tail.endsWith(`${filePath})`) &&
    isHeaderPathBoundary(tail[beforeClose - 1])
  ) {
    return beforeClose;
  }
  return tail.indexOf(filePath);
}

function HeaderTitle({
  name,
  title,
  isTerminal,
  folded,
  displayArgs,
  argsLanguage,
  nameColor,
  filePath,
  onOpenFile,
  metaTooltip,
  headerTextBudget,
}: {
  name: string;
  title: string | undefined;
  isTerminal: boolean;
  /** 终端卡片折叠结果（多行标题、折叠开启、非详细模式）。 */
  folded: FoldedTitle | undefined;
  displayArgs: string;
  argsLanguage?: 'json';
  nameColor: keyof Theme;
  /** 可点击的文件目标：当已设置且出现在标题中时，该路径段
   *  渲染为带下划线且可点击（打开文件菜单）。 */
  filePath?: string;
  onOpenFile?: (path: string) => void;
  /** 当页眉隐藏时，用于页眉悬停提示的补充行
   *  （折叠的脚本 / 裁剪的参数 / 按宽度截断的标题）：
   *  开始/结束实际时间、终端退出代码/信号——这些是
   *  相对标签和正文的 Running… 行没有说明的全部内容。惰性 getter，
   *  在显示时解析，使运行中卡片的开始时间保持最新。'' =
   *  无。完全可见的页眉不会弹出任何提示。 */
  metaTooltip: () => string;
  /**
   * 头部行上非终端单行标题的列预算——`useTerminalSize().columns`（已做边距调整）
   * 减去该行的固定装饰：加载点 2 + 悬停 ▾ 指示器 2（指针停留时存在）+
   * 已定稿的耗时芯片 + transcript 边槽的余量。只有此标题在截断末尾的 Text 中渲染，
   * 因此只有它会被布局宽度切割（终端标题换行；参数由 480 字符预算裁剪）——
   * 此预算仅门控该切割。
   */
  headerTextBudget: number;
}): React.ReactNode {
  // 悬停提示规则：仅当标题确实遮挡了内容时才弹出——
  // 折叠的终端脚本、超出 480 字符预算被裁剪的参数，或
  // 由布局宽度截断（truncate-end）的非终端单行标题。一个 header
  // 完全适合其行的保持静默：重复或注释的浮动
  // 指针旁已可见的文本是噪音，而非细节。空
  // 内容在 hook 内是空操作。
  const headerTooltip = useTooltip(() => {
    const meta = metaTooltip();
    const withMeta = (full: string): string => (meta === '' ? full : `${full}\n${meta}`);
    if (folded !== undefined) return withMeta(title ?? '');
    if (title === undefined && clipHeaderArgs(displayArgs) !== displayArgs)
      return withMeta(displayArgs);
    // 宽度截断：只有非终端的标题 Text 是 truncate-end——
    // 当长单行标题溢出时，确实会被布局截断
    // 行。终端标题改为换行（默认 Text 换行，不隐藏任何内容）
    // 以及 480 预算内的 args 也会折行；它们永远不会到达此门控。
    if (title !== undefined && !isTerminal && stringWidth(title.trim()) > headerTextBudget) {
      return withMeta(title.trim());
    }
    // 头部完全可见：没有隐藏内容，无需添加——保持静默。
    return '';
  });
  if (title === undefined) {
    return (
      <>
        <Box flexShrink={0}>
          <Text bold color={nameColor} wrap="truncate-end">
            {name}
          </Text>
        </Box>
        {displayArgs !== '' && (
          <Box flexWrap="nowrap" {...headerTooltip}>
            <Text>(</Text>
            <SyntaxText
              text={clipHeaderArgs(displayArgs)}
              sourceText={displayArgs}
              language={argsLanguage}
            />
            <Text>)</Text>
          </Box>
        )}
      </>
    );
  }
  if (isTerminal) {
    return (
      <>
        <Box flexShrink={0}>
          <Text bold color={nameColor} wrap="truncate-end">
            {name}
          </Text>
        </Box>
        <Box flexWrap="nowrap" {...headerTooltip}>
          {folded === undefined ? (
            <Text>({title})</Text>
          ) : (
            <>
              <Text>({folded.first})</Text>
              {folded.hiddenLines > 0 && (
                <Text
                  dimColor
                >{` ${t('lines-folded-expand', { n: folded.hiddenLines, key: primaryComboString('transcript') })}`}</Text>
              )}
            </>
          )}
        </Box>
      </>
    );
  }
  const trimmed = title.trim();
  if (trimmed === '') {
    return (
      <Box flexShrink={0}>
        <Text bold color={nameColor} wrap="truncate-end">
          {name}
        </Text>
      </Box>
    );
  }
  // 强调色只覆盖开头的词。写成 `Name(args)` 的标题
  // （会话搜索卡片、`Patch(...)` 或任何回显其
  // 像终端卡片那样输入）没有可供切分的空间，因此
  // 左括号也是分隔符——否则整个标题都会带上
  // 工具色调。在定位可点击路径之前拆分，这样 `(` / `(stopped)
  // · ` / `old → ` 永不继承工具强调色，短路径（`a`、`stop`）
  // 无法在前导词内匹配。
  const cuts = [trimmed.indexOf(' '), trimmed.indexOf('(')].filter((at) => at > 0);
  const cut = cuts.length === 0 ? -1 : Math.min(...cuts);
  const head = cut === -1 ? trimmed : trimmed.slice(0, cut);
  const tail = cut === -1 ? '' : trimmed.slice(cut);
  // 可点击路径：当调用方解析出一个出现在……中的文件路径
  // 标题（`Edit /path (1 - 100)`、`Patch(path)`、`Patch(old → new)`），
  // 将该段渲染为带下划线且可点击。该点击会停止传播
  // 因此该行的折叠切换不会触发。
  if (onOpenFile !== undefined && filePath !== undefined && filePath !== '') {
    const matchInTail = cut !== -1 ? filePathOffset(tail, filePath) : -1;
    if (matchInTail >= 0) {
      const beforePath = tail.slice(0, matchInTail);
      const afterPath = tail.slice(matchInTail + filePath.length);
      return (
        <Box flexWrap="nowrap" {...headerTooltip}>
          <Box flexShrink={0}>
            <Text bold color={nameColor} wrap="truncate-end">
              {head}
            </Text>
          </Box>
          {beforePath !== '' && (
            <Box flexShrink={stringWidth(beforePath) <= 14 ? 0 : 1}>
              <Text bold={false} color="text" wrap="truncate-end">
                {beforePath}
              </Text>
            </Box>
          )}
          <Box
            onClick={(event: ClickEvent) => {
              event.stopImmediatePropagation();
              onOpenFile(filePath);
            }}
          >
            <Text underline wrap="truncate-end">
              {filePath}
            </Text>
          </Box>
          {afterPath !== '' && (
            <Box flexShrink={stringWidth(afterPath) <= 2 ? 0 : 1}>
              <Text bold={false} color="text" wrap="truncate-end">
                {afterPath}
              </Text>
            </Box>
          )}
        </Box>
      );
    }
    if (cut === -1 && trimmed === filePath) {
      return (
        <Box flexWrap="nowrap" {...headerTooltip}>
          <Box
            onClick={(event: ClickEvent) => {
              event.stopImmediatePropagation();
              onOpenFile(filePath);
            }}
          >
            <Text underline wrap="truncate-end">
              {filePath}
            </Text>
          </Box>
        </Box>
      );
    }
  }
  return (
    <Box flexWrap="nowrap" {...headerTooltip}>
      <Text bold color={nameColor} wrap="truncate-end">
        {head}
        <Text bold={false} color="text">
          {tail}
        </Text>
      </Text>
    </Box>
  );
}

/**
 * 工具调用卡片：带闪烁状态点的 `● Edit /path` 头部，然后是 `  ⎿  ` 边栏下
 * 的结构化正文——红/绿 diff 块、终端输出、读取内容——而非原始结果转储。
 * 通道会按调用捕获这些结构化视图。
 */
export function AssistantToolUseMessage({
  tool,
  marginTopOnTurn,
  verbose,
  isSelected = false,
  isExpanded = false,
  onClick,
  footnote,
  diffLayout = 'auto',
  toolBackground = 'none',
  onOpenFile,
  onPreviewFile,
  suppressImageGraphics = false,
  foldTerminalCommand = false,
  smoothReveal = false,
  fresh = false,
  revealVersion,
  revealOwner,
  sourceFolded = false,
  fullscreen = false,
}: Props): React.ReactNode {
  // MessageList 持有唯一的生产订阅并传递版本号
  // 属性只传给活动揭示行。独立消费者保留回退
  // 订阅，使组件契约保持自包含。
  // 有意使用 DefaultLane（useRevealVersion）：useSyncExternalStore 唤醒
  // 每 tick 强制一次 SyncLane 渲染，而重复的同步提交以
  // 流式待处理工作会喂给 React 的嵌套更新计数器（error #185）。
  useRevealVersion(revealVersion === undefined);
  // 按根划分的键空间：重组可能在新根下渲染此卡片。
  const revealScope = useRevealScope();
  // 直接渲染在更新之间复用第一个工具对象的 token。保持
  // 仅其 token，使折叠的参数/结果可在挂载期间收集。
  const owner = React.useMemo(
    () => revealOwner ?? transcriptRowIdentity(tool),
    [revealOwner, tool.callId],
  );
  const isRunning = tool.status === 'running';
  const isError = tool.status === 'error';
  const sendMessage = sendMessageCardOf(tool);
  // 发送消息卡片的原始层（args/result JSON）在 verbose 或
  // a row click — the click is the mouse user's only「看全量」path.
  const sendMessageRawOpen = sendMessage !== undefined && (verbose || isExpanded);
  const displayArgs = verbose ? (tool.argsFull ?? tool.argsText) : tool.argsText;
  const result = tool.resultFull ?? tool.resultText;
  // 定型视图携带已应用的 diff / 实际输出；运行期间，
  // 调用视图已显示待处理的变更。
  const view = tool.resultView ?? tool.callView;
  const [themeName] = useTheme();
  const theme = getTheme(themeName);
  // 即使普通工具背景被配置，交付物仍保留自己的外观
  // 关闭；极简 UI 会随其他装饰色一起丢弃它。
  const presentSurface =
    view?.card === 'files' && !isMinimalUiMode()
      ? presentCardSurface(toolBackground, theme)
      : undefined;
  const name = displayName(tool.name, view?.displayKey ?? tool.callView?.displayKey);
  const minWidth = stringWidth(name) + 2;
  const filePath = filePathFromTool(tool, view);
  const nerdFontIcons = React.useSyncExternalStore(subscribeNerdFontIcons, getNerdFontIcons);
  const presentedSize = view?.card === 'files' ? presentedTotalSize(view.files) : undefined;
  const syntaxLanguage =
    view?.card === 'read' || view?.card === 'generic' || view === undefined
      ? languageFromPath(filePath)
      : undefined;
  // presentResult 可能省略标题（终端结果携带输出，而不是一个
  // 命令）——此时采用调用视图的标题。SendMessage 卡片拥有
  // 直接作为其标题：`SendMessage → <target>`（加上恢复标记），
  // 原始参数括号不进入标题栏。
  const headerTitle =
    sendMessage !== undefined
      ? `${displayName(tool.name)} > ${sendMessage.target}${sendMessage.resuming ? ` | ${t('send-message-card-resuming')}` : ''}`
      : view?.card === 'files'
        ? `${name}(${t('tool-present-files', { count: view.files.length })}${presentedSize === undefined ? '' : ` | ${presentSizeText(presentedSize)}`})`
        : (viewTitle(tool.resultView) ?? viewTitle(tool.callView));
  const headerIsTerminal = view?.card === 'terminal';
  // 折叠终端 header：多行命令脚本（受设置控制）加上
  // 常开的长行裁剪，一旦卡片为 verbose/展开状态则两者均关闭
  // （Ctrl+O 和行点击都落在 `verbose` 中，因此展开复用
  // 现有状态机）。基于标题引用做 memo：已定型的标题
  // 从不变化，因此运行中卡片的 1s useAnimationFrame tick
  // 重渲染而无需重新扫描。`lang` 加入依赖，因为内联
  // 标记已本地化。
  const lang = getLang();
  const foldedHeader = React.useMemo(
    () =>
      headerIsTerminal && !verbose && headerTitle !== undefined
        ? foldTerminalTitle(headerTitle, foldTerminalCommand)
        : undefined,
    [headerIsTerminal, foldTerminalCommand, verbose, headerTitle, lang],
  );

  // 调用运行期间的实时计时时钟：
  // 1s tick 会重新渲染卡片；经过时间从挂钟 ref 推导。
  const [viewportRef] = useAnimationFrame(isRunning ? 1000 : null);
  const elapsedMs = isRunning
    ? tool.startedAt !== undefined
      ? Date.now() - tool.startedAt
      : undefined
    : tool.durationMs;
  const elapsedText = elapsedMs !== undefined ? ` | ${formatDuration(elapsedMs)}` : '';

  // 主体行：优先使用结构化视图，原始结果文本作为回退
  // （没有呈现器的工具，或等待 loadOlder 的折叠行）。
  // 宽终端会将 diff 渲染为双栏并排视图：该
  // 折叠预览使每个终端行保留一个源行（截断），因此
  // 卡片保持固定高度，而展开视图对每个窗格换行并填充
  // 较短的一侧，以便两栏保持行对齐。两者都不适合扁平
  // 增/删行模型。
  const { columns } = useTerminalSize();
  // 交付的图片：一张挂在其行下方，多张成为联系
  // 位于行下方的条带——卡片绝不会为每个文件生成一张大缩略图。
  // 窄终端和极简 UI 保留普通回执：卡片必须
  // 不生成无法良好显示的图片。
  const deliveredImages =
    view?.card === 'files' && !isError && !isMinimalUiMode() && columns >= 48
      ? previewableImages(view.files)
      : [];
  const inlineThumbPath = deliveredImages.length === 1 ? deliveredImages[0] : undefined;
  const stripPaths = deliveredImages.length > 1 ? deliveredImages : undefined;
  // 交互行在指针停留时会增加一个 ▾/▴ 展开列
  // （固定，其他位置无布局偏移）。tooltip 在显示时解析——
  // 也就是说恰好在该列存在期间——因此预算必须预留
  // 仅为可点击卡片……；非交互行从不渲染它。
  const interactive = onClick !== undefined;
  // 标题 Text 的 header 行预算。useTerminalSize() 已报告
  // 经边距调整的内容宽度，因此这是……的固定装饰
  // 仅单行：loader 点 2 + hover ▾ 指示器 2（交互行，在
  // 指针停留时出现）+ 已定型的耗时 chip。根据
  // 渲染器（probe-tooltip-truncation）：一个末尾截断的标题，其
  // 宽度超过 columns − loader − ▾ − chip 时在屏幕上确实会被截断，即
  // 提示时间；等于或低于预算的任何内容都能完整容纳，且绝不
  // 弹出提示框。没有额外余量，且工具名不扣除——一个
  // 非终端标题自带其第一个词，因此重复计算名称
  // 把门控推得紧了约 10 列，并让完全可见的标题浮动。
  const headerTextBudget = Math.max(
    0,
    columns -
      2 -
      (interactive ? 2 : 0) -
      (!isRunning && elapsedText !== '' ? stringWidth(elapsedText) : 0),
  );
  const useSplitDiff =
    !isError &&
    view?.card === 'diff' &&
    (diffLayout === 'split' || (diffLayout !== 'unified' && columns >= SPLIT_DIFF_MIN_COLS));
  // 运行中调用的实时输出：有界尾部中最新的几行，
  // 已净化并按单元格裁剪到主体宽度（liveOutputLines.ts）。
  // 基于尾部本身做 memo，因此 1s 耗时 tick 重渲染时无需
  // 重新扫描；只有新块（新字符串）才会重新计算。
  const liveText =
    isRunning && !isError && sendMessage === undefined && !useSplitDiff
      ? (tool.liveOutput ?? '')
      : '';
  const liveDropped = tool.liveOutputDropped ?? 0;
  const liveMaxLines = liveOutputMaxLines(verbose, fullscreen);
  const liveWidth = Math.max(1, columns - 4);
  const liveView = React.useMemo(
    () =>
      liveText === '' ? undefined : liveOutputView(liveText, liveDropped, liveMaxLines, liveWidth),
    [liveText, liveDropped, liveMaxLines, liveWidth],
  );
  // 结构化正文（diff hunk / 工具输出 / 读取内容）基于
  // 视图标识：运行中的卡片会在 1s 耗时 tick 时重渲染，并在
  // 每个显示步骤，且统一 diff 布局会重新 diff 其旧/新文本
  // 拆分为 git hunk——MOSS 卡片携带整个文件。`lang` 加入
  // 本地化行的依赖（补丁统计、搜索总数）。
  const viewBody = React.useMemo(
    () =>
      useSplitDiff || view === undefined
        ? undefined
        : viewLines(view, columns, nerdFontIcons, verbose),
    [useSplitDiff, view, lang, columns, nerdFontIcons, verbose],
  );
  let body: BodyLine[] = [];
  if (sendMessage !== undefined) {
    // 正文 = message 文本预览（长文走既有的三行折叠），summary 作副行；
    // to/type/recipient/content 等原始字段只在 raw 层出现。
    body = sendMessage.text.split('\n').map(plain);
    if (sendMessage.summary !== undefined) {
      body.push(dim(`${t('send-message-card-summary-label')}: ${sendMessage.summary}`));
    }
    // 失败文案不属于 raw 层：折叠态也要看得见拒绝原因。
    if (isError && tool.errorText !== undefined && tool.errorText !== '') {
      body.push(
        ...tool.errorText.split('\n').map((line) => ({ text: line, tone: 'error' as const })),
      );
    }
    if (sendMessageRawOpen) {
      const rawArgs = (verbose ? tool.argsFull : undefined) ?? tool.argsText;
      body.push(dim(t('send-message-card-args')));
      body.push(...rawArgs.split('\n').map(dim));
      const rawResult = tool.resultFull ?? tool.resultText;
      if (rawResult !== undefined && rawResult !== '') {
        body.push(dim(t('send-message-card-result')));
        body.push(...rawResult.split('\n').map(dim));
      }
    }
  } else if (isError) {
    // 像其他所有正文一样感知行：多行错误（堆栈跟踪）
    // 经过与工具输出相同的行预算和折叠提示——
    // 退出行解决的结论可见性问题不能成为……的借口
    // 折叠卡片中无界的错误正文。
    if (tool.errorText)
      body = tool.errorText.split('\n').map((text): BodyLine => ({ text, tone: 'error' }));
  } else if (!useSplitDiff) {
    if (viewBody !== undefined) body = viewBody;
    if (body.length === 0 && result) {
      body = result.trimEnd().split('\n').map(plain);
    }
    if (isRunning && body.length === 0) {
      body = [
        dim(
          t('tool-running-elapsed', {
            duration: formatDuration(Math.max(0, Date.now() - (tool.startedAt ?? Date.now()))),
          }),
        ),
      ];
    }
  }
  const cap = view?.card === 'diff' ? DIFF_BODY_MAX_LINES : TEXT_BODY_MAX_LINES;
  // 展开态（点击/verbose）的 SendMessage 卡不截断——raw 层就是「全量」。
  const bodyUncapped = verbose || sendMessageRawOpen;
  // 在下游任何内容读取正文之前先裁剪长行：语法
  // highlighter 按行索引遍历 `bodySource`，因此折叠后的文本必须
  // 两者的唯一事实来源。
  const foldedBody = bodyUncapped ? { lines: body, hiddenChars: 0 } : foldBodyLines(body);
  const bodyLines = foldedBody.lines;
  const bodySource = bodyLines.map((line) => line.text).join('\n');
  const argsLanguage = jsonArgsLanguage(displayArgs);
  const capped = capLines(bodyLines, cap, bodyUncapped, foldedBody.hiddenChars);
  // verbose 主体遍历有界窗口（见 VERBOSE_BODY_WINDOW）：尾部
  // 保留在保留的源中，卡片会说明其显示的内容。
  const lines =
    verbose && capped.length > VERBOSE_BODY_WINDOW
      ? [
          ...capped.slice(0, VERBOSE_BODY_WINDOW),
          {
            ...dim(
              t('tool-card-window-shown', { shown: VERBOSE_BODY_WINDOW, total: capped.length }),
            ),
            revealOnHover: false,
          },
        ]
      : capped;
  // 终端结论位于所有上限之外（脚注的规则）：一个
  // 长输出绝不能把非零退出码或 kill 信号折叠掉——
  // 完成后的卡片无需悬停提示也能让失败信息保持可读。
  const terminalExitLines: BodyLine[] = [];
  if (!isError && tool.resultView !== undefined && tool.resultView.card === 'terminal') {
    const rv = tool.resultView;
    if (rv.exitCode !== undefined && rv.exitCode !== 0) {
      terminalExitLines.push({ text: t('tool-exit-code', { code: rv.exitCode }), tone: 'error' });
    }
    if (rv.signal !== undefined) {
      terminalExitLines.push({
        text: t('tool-killed-signal', { name: String(rv.signal) }),
        tone: 'error',
      });
    }
  }
  // 完整与预览的切换（仅展开卡片——折叠卡片是
  // 按设计就是预览，其折叠指示器已经说明了这一点）：一个折叠的
  // SOURCE 无法扩展到超出其预览，而仅结构化的结果具有
  // 没有可展开的原始完整文本。两者都如此说明，而不是将
  // 可见切片当作全部。
  const disclosure: BodyLine[] = verbose
    ? sourceFolded
      ? [dim(t('tool-card-source-truncated'))]
      : tool.resultFull === undefined &&
          tool.resultView !== undefined &&
          !isRunning &&
          view?.card !== 'files'
        ? [dim(t('tool-card-full-unavailable'))]
        : []
    : [];
  // 脚注位于上限之外：它是指针而非内容，且
  // 长错误正文绝不能成为其消失的原因。
  const rendered: BodyLine[] = [
    ...lines,
    ...disclosure,
    ...terminalExitLines,
    ...(footnote === undefined ? [] : [{ text: footnote, tone: 'hint' as const }]),
  ];
  // 平滑揭示（按行单元，仅待处理的 CALL 主体）：模型撰写的散文
  // （diff hunk、写入内容）以约 30fps 流入；已定型的 RESULT 视图、
  // 错误主体、verbose/展开卡片以及回放（非全新）卡片都
  // 绘制完整。每次不可显示的渲染都会用 `snapReveal` 回收一个
  // 光标，在其卡片不再符合条件的那一刻（结果到达、用户
  // 已展开）—— 幂等，渲染期间安全。
  const revealable =
    smoothReveal &&
    !isError &&
    isRunning &&
    view !== undefined &&
    tool.resultView === undefined &&
    !verbose &&
    !isExpanded &&
    fresh;
  let revealedLineCount = rendered.length;
  if (revealable) {
    revealedLineCount = revealLinesOf(scopeRevealKey(revealScope, owner), rendered.length, {
      enabled: true,
      active: true,
    });
  } else {
    const key = findRevealKey(revealScope, owner);
    if (key !== undefined) snapReveal(key);
  }
  const revealedLines: BodyLine[] =
    revealedLineCount >= rendered.length ? rendered : rendered.slice(0, revealedLineCount);
  // 实时输出位于行上限和平滑揭示之外：它是
  // 工具的真实进度（绝不是散文），因此它完整绘制，正位于
  // 主体（运行行），一旦主体本身完全显示。
  // 省略头部计入每个更早的行，无论被丢弃还是在窗口之上。
  const liveLines: BodyLine[] =
    liveView === undefined
      ? []
      : [
          ...(liveView.omitted > 0
            ? [dim(t('tool-live-omitted', { count: liveView.omitted }))]
            : []),
          ...liveView.lines.map((text): BodyLine => ({ text, tone: 'live' })),
        ];
  const shownLines: BodyLine[] =
    liveLines.length === 0 || revealedLines.length < rendered.length
      ? revealedLines
      : [...lines, ...liveLines, ...rendered.slice(lines.length)];
  // 一张卡片可能两次列出同一文件；内联缩略图属于
  // 携带它的第一行，绝不两者都加。
  const inlineThumbRow =
    inlineThumbPath === undefined
      ? -1
      : shownLines.findIndex((line) => line.previewPath === inlineThumbPath);
  // 所配置的处理就是普通卡片自身的外观，因此它保持在
  // 行展开时依然如此——增大主体不得让卡片丢失
  // 用户选择的表面。选中是例外：它主导该行。
  const cardToolBackground = isSelected ? 'none' : toolBackground;
  // ThemedBox 在渲染时解析原始 `rgb(...)`/`ansi:` 字符串；
  // 品牌化 Color 类型是它所期望的边界。
  const ordinaryBackground: Color | keyof Theme | undefined =
    presentSurface !== undefined
      ? (presentSurface.background as Color)
      : cardToolBackground === 'subtle'
        ? 'toolCardBackgroundDim'
        : cardToolBackground === 'strong'
          ? 'toolCardBackground'
          : undefined;
  // 嵌套的拆分 diff 上下文面板必须让位于绘制该卡片的任何内容：
  // `none` 使它们保持透明，使选区高亮，或根
  // 卡片展开时配置的外观，会透出而不是叠加
  // 其上再次填充。
  const ordinaryToolBackground = isSelected || isExpanded ? 'none' : toolBackground;
  // 可点击切换行的悬停提示：主题的工具卡片蓝色
  // 在指针停留时标记调用的内容区域（
  // toolBackground 处理会提升一级到强卡片外观），
  // 折叠的折叠提示（lines-folded-expand）从暗色变为正常文本，
  // 已用时钟停止变暗，且 ▾/▴ 表明该行是一个开关。
  // 无布局变化：指示器是标题行上的固定列，
  // 正文从不移动。
  const [hovered, setHovered] = React.useState(false);
  const hoverTint = interactive && hovered && !isSelected;
  // SendMessage 结果行：状态只取结果里明确给出的值；resumedAgentId/pin
  // 显示为「已唤醒 <短id>」；没有明确状态时注明送达状态未知。
  const sendMessageState = sendMessage === undefined ? undefined : sendMessageCardState(tool);
  const sendMessageResumed = sendMessage === undefined ? undefined : sendMessageResumedOf(tool);

  return (
    <Box
      ref={viewportRef}
      flexDirection="row"
      justifyContent="space-between"
      marginTop={marginTopOnTurn ? 1 : 0}
      width="100%"
      onClick={onClick}
      // 只有选区会绘制高亮；配置的处理方式适用于
      // 到普通卡片。diff 行着色保留——它们是内容，不是界面元素。
      backgroundColor={
        isSelected
          ? 'messageActionsBackground'
          : hoverTint
            ? ((presentSurface?.hover as Color | undefined) ?? 'toolCardBackground')
            : ordinaryBackground
      }
      onMouseEnter={interactive ? () => setHovered(true) : undefined}
      onMouseLeave={interactive ? () => setHovered(false) : undefined}
    >
      <Box flexDirection="column" flexGrow={1}>
        <Box flexDirection="row" flexWrap="nowrap" minWidth={minWidth}>
          <ToolUseLoader
            shouldAnimate={isRunning}
            isUnresolved={isRunning}
            isError={isError}
            toolName={tool.name}
          />
          <HeaderTitle
            name={name}
            title={headerTitle}
            isTerminal={headerIsTerminal}
            folded={foldedHeader}
            displayArgs={displayArgs}
            argsLanguage={argsLanguage}
            nameColor={toolNameColor(tool.name, view?.category ?? tool.callView?.category)}
            filePath={filePath}
            onOpenFile={onOpenFile}
            metaTooltip={() => toolCardMetaTooltip(tool, isRunning, isError)}
            headerTextBudget={headerTextBudget}
          />
          {!isRunning && (
            <Box flexWrap="nowrap">
              <Text dimColor={!hovered}>{elapsedText}</Text>
            </Box>
          )}
          {hovered && (
            <Box flexShrink={0}>
              <Text dimColor>{isExpanded ? '^' : 'v'}</Text>
            </Box>
          )}
        </Box>
        {useSplitDiff && view?.card === 'diff' ? (
          <Box flexDirection="row">
            <Box width={3} flexShrink={0}>
              <Text dimColor>{GUTTER_FIRST}</Text>
            </Box>
            <SplitDiffView
              diffs={view.diffs}
              width={columns - 4}
              maxRows={DIFF_BODY_MAX_LINES}
              verbose={verbose}
              toolBackground={ordinaryToolBackground}
              reveal={revealable ? { key: scopeRevealKey(revealScope, owner, 'split') } : undefined}
            />
          </Box>
        ) : (
          shownLines.map((line, index) => {
            // 图像交付物打开共享预览；其他所有
            // 可点击行保留文件操作菜单。
            const previewPath =
              line.previewPath !== undefined && onPreviewFile !== undefined
                ? line.previewPath
                : undefined;
            const openPath =
              previewPath === undefined &&
              onOpenFile !== undefined &&
              (line.tone === 'path' || line.target !== undefined)
                ? (line.target ?? line.text)
                : undefined;
            const thumbPath =
              line.previewPath !== undefined && index === inlineThumbRow
                ? line.previewPath
                : undefined;
            return (
              <React.Fragment key={index}>
                <Box flexDirection="row">
                  <Box width={3} flexShrink={0}>
                    <Text
                      color={
                        line.tone === 'add'
                          ? 'diffAddedWord'
                          : line.tone === 'del'
                            ? 'diffRemovedWord'
                            : line.tone === 'path'
                              ? 'ide'
                              : undefined
                      }
                      dimColor={line.tone !== 'add' && line.tone !== 'del' && line.tone !== 'path'}
                    >
                      {index === 0 ? GUTTER_FIRST : GUTTER_REST}
                    </Text>
                  </Box>
                  <Box flexGrow={1}>
                    {line.lead !== undefined && (
                      <Text color={line.lead.color} bold={line.lead.bold}>
                        {line.lead.text}
                      </Text>
                    )}
                    {previewPath !== undefined || openPath !== undefined ? (
                      <Box
                        onClick={(event: ClickEvent) => {
                          // 阻止传播，使该行的折叠开关不会
                          // 点击路径时触发。
                          event.stopImmediatePropagation();
                          if (previewPath !== undefined) onPreviewFile?.(previewPath);
                          else if (openPath !== undefined) onOpenFile?.(openPath);
                        }}
                      >
                        <Text
                          color={line.tone === 'path' ? 'ide' : line.color}
                          underline={line.tone === 'path'}
                          bold={line.bold}
                        >
                          {line.text}
                        </Text>
                        {line.suffix !== undefined && <Text dimColor>{line.suffix}</Text>}
                      </Box>
                    ) : (
                      <Text
                        bold={line.bold}
                        color={
                          line.color ??
                          (line.tone === 'add'
                            ? 'diffAddedWord'
                            : line.tone === 'del'
                              ? 'diffRemovedWord'
                              : line.tone === 'error'
                                ? 'error'
                                : line.tone === 'hint'
                                  ? 'subtle'
                                  : line.tone === 'path'
                                    ? 'ide'
                                    : undefined)
                        }
                        dimColor={
                          (line.tone === 'dim' && !(line.revealOnHover === true && hovered)) ||
                          line.tone === 'live'
                        }
                        wrap={line.tone === 'live' ? 'truncate-end' : 'wrap'}
                      >
                        {line.tone === 'plain' && syntaxLanguage !== undefined ? (
                          <SyntaxText
                            text={line.text}
                            sourceText={bodySource}
                            lineIndex={index}
                            language={syntaxLanguage}
                          />
                        ) : line.text === '' ? (
                          ' '
                        ) : (
                          line.text
                        )}
                        {line.suffix !== undefined && <Text dimColor>{line.suffix}</Text>}
                      </Text>
                    )}
                  </Box>
                </Box>
                {thumbPath !== undefined && (
                  <Box flexDirection="column" paddingLeft={3}>
                    <PresentedImageThumb
                      path={thumbPath}
                      availableColumns={columns - 6}
                      onPreview={onPreviewFile ?? onOpenFile}
                      suppressGraphics={suppressImageGraphics}
                      spacer={index < shownLines.length - 1}
                    />
                  </Box>
                )}
              </React.Fragment>
            );
          })
        )}
        {stripPaths !== undefined && (
          <Box flexDirection="column" paddingLeft={3}>
            <PresentedImageStrip
              paths={stripPaths}
              onPreview={onPreviewFile ?? onOpenFile}
              suppressGraphics={suppressImageGraphics}
              spacer
            />
          </Box>
        )}
        {sendMessage !== undefined && sendMessageState !== undefined && (
          <Box flexDirection="row">
            <Box width={3} flexShrink={0}>
              <Text dimColor>{GUTTER_REST}</Text>
            </Box>
            <Text color={agentMessageStateColor(sendMessageState)}>
              {agentMessageStateText(sendMessageState)}
            </Text>
            {sendMessageResumed !== undefined && (
              <Text
                dimColor
              >{` | ${t('send-message-card-resumed', { id: sendMessageResumed })}`}</Text>
            )}
            {sendMessageState === 'unknown' && (
              <Text dimColor italic>{` | ${t('agent-message-no-delivery-fact')}`}</Text>
            )}
          </Box>
        )}
        {useSplitDiff &&
          disclosure.length > 0 &&
          disclosure.map((line, index) => (
            <Box key={`disclosure-${index}`} flexDirection="row">
              <Box width={3} flexShrink={0}>
                <Text dimColor>{GUTTER_REST}</Text>
              </Box>
              <Text dimColor>{line.text}</Text>
            </Box>
          ))}
        {useSplitDiff && footnote !== undefined && (
          <Box flexDirection="row">
            <Box width={3} flexShrink={0}>
              <Text dimColor>{GUTTER_REST}</Text>
            </Box>
            <Text color="subtle">{footnote}</Text>
          </Box>
        )}
      </Box>
    </Box>
  );
}
