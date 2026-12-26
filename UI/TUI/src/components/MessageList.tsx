// UI/TUI/src/components/MessageList.tsx
import React, { useState } from 'react';

import { transcriptRowIdentity } from '../view/contracts/read-view';
import type { TurnUsageSummary } from '../view/contracts/channel-view';
import type { Brand } from '../branding';
import { useRevealVersion } from '../hooks/useRevealVersion';
import { getLang, type Lang, subscribeLang, t } from '../i18n';
import type { DOMElement } from '../ink/dom';
import type { ClickEvent } from '../ink/events/click-event';
import { getTerminalFlushTick } from '../ink/flush-tick';
import { noteFrameCause, noteListGeometry } from '../ink/geometry-trace';
import { stringWidth } from '../ink/string-width';
import { clipPreview, type TimelineSnapshot, type TimelineTurn } from '../ink/timeline-rail';
import { truncateToWidth } from '../ink/truncate-to-width';
import { foldLongLines } from '../lib/fold-long-lines';
import { primaryComboString } from '../lib/keymap';
import { stripNarration } from '../lib/narration';
import type {
  ChatRow,
  JobGroupRow,
  JobRow,
  SubagentRow,
  ToolCallView,
  ToolResultView,
  ToolRow,
} from '../view/runtime';
import { normalizeIdePath } from '../view/ide-channel';
import type { TranscriptImage } from '../view/transcript-images';
import { BLACK_CIRCLE } from '../terminal-utils/figures';
import type { JobGroupFoldMode } from '../tui-display-prefs';
import type { ToolBackground } from '../tui-display-prefs';
import { Box, type ScrollBoxHandle, Text, useTerminalSize } from '../ui';
import { JobCard } from './chat/JobCard';
import { JobGroupHeader } from './chat/JobGroupHeader';
import { SubagentMessage } from './chat/SubagentMessage';
import { Divider } from './design-system/Divider';
import { liveOutputMaxLines, liveOutputRows } from './messages/live-output-lines';
import { MessageMetadata } from './messages/MessageMetadata';
import { TeamMessageBubble } from './messages/TeamMessageBubble';
import { TranscriptImages } from './messages/TranscriptImages';
import { AssistantTextLeafRow, ThinkingLeafRow, ToolLeafRow } from './messages/TranscriptLeaves';
import { UserPromptMessage } from './messages/UserPromptMessage';
import { useRevealScope } from './reveal-scope';
import {
  findRevealKey,
  getRevealVersion,
  revealLengthOf,
  revealTextOf,
  scopeRevealKey,
} from './smooth-reveal';
import { StreamingMarkdown } from './StreamingMarkdown';
import { TurnInterruptedRow } from './TurnInterruptedRow';
import { TurnUsageRow } from './TurnUsageRow';

/**
 * 使用 MOSS 消息布局渲染的 transcript 行：用户提示在带 `❯` 指针的灰色气泡上，
 * assistant 文本带 `●` 项目符号和 markdown，thinking 为实时三行/完整切换，
 * 随后是已定稿的 `⚓ Thinking` 行加本地化 ctrl+o 展开提示，工具调用为状态点卡片。
 * `expanded`（Ctrl+O）显示完整推理 + 完整工具参数/结果；`expandedRows`
 * （消息选择模式，Enter）展开单行；`selectedId` 高亮选中的行。
 */
/** 超长会话的渲染上限：较旧的行折叠在 Divider 之后，直到 Ctrl+E 展开。
 *  120（原为 300）：打开长会话会把整个上限绘制到主屏幕回滚缓冲区（historyPaint），
 *  且每行的首次 markdown 词法分析 + 换行约需 2-5ms——300 行会在打开时占满主线程
 *  约 6s（实测，800 行内联会话）。120 行 ≈ 4-5 屏绘制（<1s），其余位于
 *  显示先前内容的分隔线之后。transcript 是视口，不是打印输出；load-earlier 恢复较旧的行。 */
const RENDERED_ROW_CAP = 120;

/** `auto` jobGroupFold 策略的阈值：连续这么多（或
 *  更多）个 FULLY SETTLED 作业会折叠成自己的摘要行。两个作业
 *  仍然值得逐卡片阅读——仅分组轨道就已
 *  在那里省去它们的分隔线。`always` 使用 2，`never` 不使用。
 *  Ctrl+O 和点击摘要会重新打开任意分组；再次点击则折叠
 *  回去。 */
const JOB_GROUP_FOLD_MIN = 3;

// --- 布局虚拟化常量 -------------------------------------
// 离屏行渲染为固定高度的占位器，其高度来自
// 上一次 commit 的 Yoga 布局，因此纯 JS 的 Yoga 引擎从不遍历
// 它们的子树。间隔项保持滚动几何（内容高度、
// 粘性跟随、滚动条）的完全挂载列表。
/** 在可见窗口上方/下方挂载的额外内容行数。 */
const OVERSCAN_LINES = 8;
/** 首次测量前的回退行高（终端行数）。 */
const DEFAULT_ROW_HEIGHT = 2;
/** 行上方头部块的冷启动估算；由首次布局
 *  测量修正。 */
const DEFAULT_HEADER_LINES = 14;
/** 流视图切换 prop 的稳定回退值：验证/复现测试工具
 *  和嵌入方使用早于这些 prop 的 prop 集渲染 MessageList，
 *  且渲染不得抛出异常（与 Chat 的桩通道 API 相同规则）。
 *  模块作用域保持身份稳定，使 MemoRow 的浅比较和
 *  切换回调的依赖永不抖动。 */
const NO_STREAM_VIEW_TOGGLED: ReadonlySet<number> = new Set();
const NOOP_TOGGLE_STREAM_VIEW = (_rowId: number): void => {};

// --- 平滑流式显示文本 -----------------------------------------
// 渲染期读取共享的显示游标（见 smoothReveal.ts 的
// 这就是游标放在 React 之外的原因）。`active` 将游标的创建限制在
// 实时到达的内容（流式行、标记为 `fresh` 的实时定型行、
// 回放的历史完整绘制）；创建后，游标持续显示
// 直到它追上——揭示中途定格绝不能突变（那是
// “非流式投递变成平滑流”的契约）。

/** 在轨道和固定头部开启一个 turn 的行：用户行，
 *  但不是 Agent Teams 同伴消息（绝不是人类的提示）。 */
function isTurnRow(row: ChatRow): boolean {
  return row.kind === 'user' && row.label !== 'team-message';
}

/** 团队消息行显示的发送方（事件未指定时为空字符串）；
 *  其他所有行均为 undefined，按人类提示渲染。 */
function teamSenderOf(row: ChatRow): string | undefined {
  return row.label === 'team-message' ? (row.sender ?? '') : undefined;
}

/** 当叙述文本是其全部内容时，保持已定型的纯文本回复可见。 */
function assistantDisplayText(row: ChatRow): string {
  const text = row.text ?? '';
  const stripped = stripNarration(text);
  return row.streaming !== true && (row.images?.length ?? 0) === 0 && stripped.trim() === ''
    ? text
    : stripped;
}

/**
 * 空的已定稿 assistant 行（PR #383 的重复圆点 bug）：当模型调用工具而未产生文本时，
 * assistant/message 事件携带空文本——渲染为悬在工具卡片上方的一个孤立 `●` 项目符号。
 * 在虚拟化之前过滤它们（而不是在 TranscriptRow 中渲染 null）：
 * null 行永不挂载，永不进入 paintedOnce，并会永远卡住主屏幕历史绘制批处理循环。
 * 仍在流式输出的行即使文本为空也保留位置。仅含图像的行保留其内容。
 */
function rendersEmptyAssistant(row: ChatRow): boolean {
  return (
    row.kind === 'assistant' &&
    row.streaming !== true &&
    (row.images?.length ?? 0) === 0 &&
    assistantDisplayText(row).trim() === ''
  );
}

const cacheStats = {
  visibleRowsExactHits: 0,
  visibleRowsFastPathHits: 0,
  visibleRowsRebuilds: 0,
  timelineMemoHits: 0,
  timelineMemoRebuilds: 0,
};

/** 冻结数组 visibleRows 快速路径的暂存缓冲区；使用后总是
 *  立即清空，使模块作用域绝不保留行对象。 */
const fastPathOutIndices: number[] = [];
const fastPathOutRows: ChatRow[] = [];

/** 仅显示长度（布局签名；无切片分配）。 */
function revealDisplayLen(row: ChatRow, enabled: boolean, scope: string | undefined): number {
  if (row.kind !== 'assistant' && row.kind !== 'reasoning') return row.text.length;
  const text = row.kind === 'assistant' ? assistantDisplayText(row) : row.text;
  const owner = transcriptRowIdentity(row);
  const key = enabled ? scopeRevealKey(scope, owner) : findRevealKey(scope, owner);
  return key === undefined
    ? text.length
    : revealLengthOf(key, text, {
        enabled,
        active: row.streaming === true || (row.kind === 'assistant' && row.fresh === true),
      });
}

/**
 * IDE 选择路径的显示形式（T-FIX-01）：当路径位于会话 cwd 下时，去掉该前缀，
 * 使指示行显示 `src/a.ts` 而非冗长的绝对路径（UAT 发现——扩展锚定在其工作区
 * 根，而 TUI 会话 cwd 是 git 工作树根，因此原始路径冗长且重复）。
 * 纯显示层：`<attached-file>` 块仍为模型保留绝对路径。
 *
 * 比较复用 normalizeIdePath（ide-channel 锁匹配器的规范化器：反斜杠折叠为
 * 正斜杠、去除尾部斜杠、在不区分大小写的文件系统上折叠大小写），
 * 因此 Windows 形式如 `d:/x` 与 `D:\X` 仍能匹配。前缀命中返回余下部分
 * （`src/a.ts`）；其他所有情况——在 cwd 外、cwd 为空/undefined，或
 * 路径就是 cwd 本身——原样返回输入。*不是*取 basename：
 * 那会丢弃目录上下文，并在同名文件上冲突。
 * `caseInsensitive` 被参数化，使验证器可在任何宿主上固定任一模式。
 */
function displaySelectionPath(
  path: string,
  sessionCwd: string | undefined,
  caseInsensitive: boolean = process.platform === 'win32' || process.platform === 'darwin',
): string {
  if (sessionCwd === undefined || sessionCwd === '') return path;
  // 共享的规范化器（锁定匹配使用同一个）：反斜杠折叠为
  // 正斜杠、去掉末尾斜杠——这些转换保持
  // 字符位置，因此按 cwd 长度切分规范路径时
  // 在显示的相对字符串中保留文件自身的大小写。折叠
  // 只决定前缀是否匹配，从不决定切掉什么。
  const pathNorm = normalizeIdePath(path, false);
  const cwdNorm = normalizeIdePath(sessionCwd, false);
  if (cwdNorm === '' || cwdNorm.length >= pathNorm.length) return path;
  // POSIX 根 `/` 是每个绝对路径的前缀，无需再
  // 分隔符——cwd 为 `/` 时 `/repo/file.ts` 显示为 `repo/file.ts`。
  // （`startsWith('/' + '/')` 检查永远不会匹配；coderabbit 审查。）
  if (cwdNorm === '/') {
    return pathNorm.startsWith('/') ? pathNorm.slice(1) : path;
  }
  const foldedPath = normalizeIdePath(pathNorm, caseInsensitive);
  const foldedCwd = normalizeIdePath(cwdNorm, caseInsensitive);
  if (!foldedPath.startsWith(`${foldedCwd}/`)) return path;
  return pathNorm.slice(cwdNorm.length + 1);
}

/**
 * 按类型的布局签名 PARTS：决定一行渲染*高度*的每个输入的 O(1) 标识
 * （见 MessageList 中的高度缓存）。字段限定于该行自己的渲染器——
 * 全局扁平签名会过度失效（切换 diffLayout 不得丢弃用户消息的高度）。
 * 文本使用长度作为代理：每行每帧做全文哈希会击穿虚拟化的预算，
 * 而长度相同的未命中只会退化为先前行为。
 *
 * 返回 PARTS 向量而非拼接字符串：调用方与缓存向量逐槽比较
 * （全为原始值），仅当某行的输入确实变化时才分配。每行每次渲染构建拼接字符串
 * 会在每个滚动 tick 上产生 O(rows) 的分配抖动——即长会话滚动剖析中的
 * GC 占比。
 *
 * 该向量是模块级暂存缓冲区：单线程同步渲染使复用安全，未变化的情况
 * （绝大多数）不分配任何东西。保留该向量的调用方必须复制
 * （parts.slice()）。
 */
const signatureScratch: Array<string | number | boolean> = [];

/** 任务组指纹的状态码（仅作为哈希输入——各状态的值
 *  只需互不相同）。 */
function jobStatusCode(status: string): number {
  switch (status) {
    case 'running':
      return 1;
    case 'stopping':
      return 2;
    case 'completed':
      return 3;
    case 'failed':
      return 4;
    case 'killed':
      return 5;
    default:
      return 7;
  }
}

function signatureParts(
  row: ChatRow,
  columns: number,
  expanded: boolean,
  expandedRows: ReadonlySet<number>,
  streamViewToggledRows: ReadonlySet<number>,
  thinkingVisible: boolean,
  thinkingFold: string,
  diffLayout: string,
  foldTerminalCommand: boolean,
  model: string,
  failureHintRowId: number | null | undefined,
  failureHint: string | undefined,
  displayTextLen: number,
  sessionCwd: string | undefined,
  fullscreen: boolean,
): Array<string | number | boolean> {
  signatureScratch.length = 0;
  // 通用高度输入：width 会重排每一行；kind 切换高度
  // 整体语义；文本长度驱动换行。`displayTextLen` 是
  // 平滑流式输出绘制时的已显示（REVEALED）长度（高度跟随
  // 屏幕上的内容，而不是已到达的内容）。
  signatureScratch.push(columns, row.kind, displayTextLen);
  const images = row.images;
  signatureScratch.push(images?.length ?? 0);
  if (images?.length === 1) {
    signatureScratch.push(images[0]!.width, images[0]!.height);
  }
  switch (row.kind) {
    case 'assistant':
      // 流式与已定格会切换渲染器；Ctrl+O/逐行展开会添加
      // 元数据行（模型仅展开时渲染——使空闲的 /model
      // 切换不会触碰已落定的行）。
      signatureScratch.push(
        row.streaming === true,
        expanded,
        expandedRows.has(row.id),
        expanded ? model : '',
      );
      break;
    case 'reasoning':
      // thinkingFold（预览 vs 完整）、其逐行实时覆盖，以及
      // 可见性过滤器都会改变卡片的高度。
      signatureScratch.push(
        row.streaming === true,
        row.thinkingOpen === true,
        expanded,
        expandedRows.has(row.id),
        streamViewToggledRows.has(row.id),
        thinkingVisible,
        thinkingFold,
      );
      break;
    case 'tool': {
      const tool = row.tool;
      signatureScratch.push(
        expanded,
        expandedRows.has(row.id),
        diffLayout,
        // 终端头部折叠以相同方式改变头部高度
        // diffLayout 改变主体的——没有它，/settings 开关
        // 会让已挂载的工具卡片停留在过期的缓存高度。
        foldTerminalCommand,
        tool?.status ?? '',
        // 实时参数增量会增长 argsFull/argsText（头部宽度/换行随之变化）。
        tool?.argsText?.length ?? 0,
        tool?.argsFull?.length ?? 0,
        tool?.resultText?.length ?? 0,
        tool?.resultFull?.length ?? 0,
        tool?.errorText?.length ?? 0,
        // 源折叠展开和未截断的终端退出/信号尾部
        // 在它们出现/消失时改变卡片高度——窗口折叠
        // 丢弃负载，而已结算的终端视图会添加其结论行。
        row.folded === true,
        tool?.resultView?.card ?? '',
        row.id === failureHintRowId ? (failureHint ?? '') : '',
        // 运行中调用的实时输出行（省略的头部 + 行）：
        // 一旦尾部填满卡片窗口，计数就饱和，因此一个
        // 稳定流不再使缓存高度失效。
        tool?.status === 'running'
          ? liveOutputRows(
              tool.liveOutput,
              tool.liveOutputDropped ?? 0,
              liveOutputMaxLines(expanded || expandedRows.has(row.id), fullscreen),
            )
          : 0,
      );
      break;
    }
    case 'subagent':
      // 卡片高度输入：running→settled 折叠 waterfall+tool 行（5→1 行），
      // failed 增加 error 行。缺这些字段的话 offscreen 结算后 cached
      // height 永不过期 → 滚回 blank band / 滚不到底。
      signatureScratch.push(
        row.subagent?.status ?? '',
        row.subagent?.toolCalls.length ?? 0,
        row.subagent?.outputLines.length ?? 0,
        row.subagent?.error?.length ?? 0,
      );
      break;
    case 'job': {
      // 命令展开和组折叠会改变行高；输出
      // 保持在固定的两行尾部内，与命令展开无关。
      const group = row.jobGroup;
      signatureScratch.push(
        expanded,
        expandedRows.has(row.id),
        row.job?.status ?? '',
        // 脚本文本（包括空行变化）决定展开后的高度。
        row.job?.label ?? '',
        row.job?.outputLines.length ?? 0,
        row.job?.detail?.length ?? 0,
        row.job?.progress?.length ?? 0,
        // 瀑布流会换行其尾部并保留最后几行，因此
        // 这些尾部行携带多少文本决定了实际绘制多少行。
        row.job === undefined
          ? ''
          : row.job.outputLines
              .slice(-2)
              .map((line) => `${line.text.length}:${line.gapBefore === true}`)
              .join(','),
        // 组头会添加摘要；折叠的组隐藏其卡片主体。
        group !== undefined,
        group?.head === true,
        group?.folded === true,
      );
      break;
    }
    case 'compact':
      // 折叠的单行文本与完整摘要文本。
      signatureScratch.push(expanded, expandedRows.has(row.id));
      break;
    case 'turn-summary':
      // 不可变负载，单个 truncate-end 行：仅类型开关
      // 涵盖高度语义（内容在创建后永不改变）。
      break;
    case 'user': {
      // T06：气泡上方的选择指示行会增加一个已渲染
      // 文本随宽度换行的行——其存在和内容长度
      // 是高度输入。遗漏这个会让屏幕外间隔高度
      // 字段到达时已陈旧（滚动跳变，DESIGN R4）。
      // T-FIX-01：指示器渲染相对于 cwd 的显示路径，因此
      // 签名对该字符串做哈希——切换 cwd（/workspace）
      // 改变显示形式时也必须使缓存高度失效。
      // 宽度是显示单元格宽度（emoji / CJK / 组合字符 / ANSI
      // 不同于 JS 长度），而不是 JS 字符串长度——两个路径
      // 长度相等但终端宽度不同的内容不得共享缓存的
      // 高度（coderabbit 评审，仓库宽度约定）。
      const sel = row.selectionAttached;
      signatureScratch.push(
        sel === undefined ? 0 : 1,
        sel === undefined ? 0 : stringWidth(displaySelectionPath(sel.path, sessionCwd)),
        sel === undefined ? '' : String(sel.lines ?? ''),
        // 团队消息在正文上方添加发送者行。
        teamSenderOf(row) ?? '',
      );
      // 长行折叠：展开折叠行会将折叠预览替换为
      // 原始行（数千行），因此两个展开开关都是
      // 用户行上的高度输入——与默认分支相同的理由。
      signatureScratch.push(expanded, expandedRows.has(row.id));
      break;
    }
    default:
      // notice / interrupt / local / local-output：高度跟随
      // 仅文本 + 列数（选区/背景从不改变高度）——
      // 除了长行折叠：展开折叠行会交换约 10 行
      // 原始行的折叠文本（数千），因此两个展开开关
      // 在此也是高度输入。没有它们，过期的缓存高度
      // 供给 topPad/bottomPad 和 offsets 扫描，以及展开的尾部
      // 可能因错误的滚动范围而无法到达。
      signatureScratch.push(expanded, expandedRows.has(row.id));
      break;
  }
  return signatureScratch;
}

export function MessageList({
  rows,
  expanded,
  expandedRows,
  selectedId,
  onToggleRow,
  streamViewToggledRows = NO_STREAM_VIEW_TOGGLED,
  onToggleStreamView = NOOP_TOGGLE_STREAM_VIEW,
  model,
  diffLayout = 'auto',
  thinkingFold = 'preview',
  jobGroupFold = 'auto',
  toolBackground = 'none',
  foldTerminalCommand = false,
  turnUsageRow = false,
  smoothStreaming = false,
  activityFrames,
  showAll,
  onToggleAll,
  onLoadOlder,
  olderHistory,
  thinkingVisible = true,
  historyPaintEnabled = true,
  fullscreen = false,
  registerRowRef,
  scrollHandle,
  forceMountRowId,
  newSinceRowId,
  onUnseenCount,
  onTimeline,
  failureHintRowId,
  failureHint,
  onOpenSubagent,
  onOpenSubagentView,
  onOpenJobs,
  onWatchJobOutput,
  onOpenFile,
  onPreviewFile,
  sessionCwd,
  onPreviewImage,
  suppressImageGraphics = false,
}: {
  rows: readonly ChatRow[];
  expanded: boolean;
  expandedRows: ReadonlySet<number>;
  selectedId: number | null;
  onToggleRow: (rowId: number) => void;
  /** 流式 reasoning 行相对 thinkingFold 默认视图的逐行切换。 */
  streamViewToggledRows?: ReadonlySet<number>;
  onToggleStreamView?: (rowId: number) => void;
  model: string;
  /** Edit/Write 差异展示偏好（转发给工具卡片）。 */
  diffLayout?: 'auto' | 'split' | 'unified';
  /** 来自通道的思考块显示模式（`preview`/`full`）。 */
  thinkingFold?: 'preview' | 'full';
  /** 连续作业卡片组的分组/折叠（设置项 `moss-tui.jobGroupFold`）：
   *  `auto` 将已稳定的 ≥3 个连续组折叠为摘要标题，`always` 折叠任意
   *  ≥2 的组，`never` 保持展开（点击标题仍可手动折叠一个组）。 */
  jobGroupFold?: JobGroupFoldMode;
  /** 来自实时通道设置的工具卡片背景处理。 */
  toolBackground?: ToolBackground;
  /** 来自实时通道设置的终端卡片头部折叠。 */
  foldTerminalCommand?: boolean;
  /** 来自实时通道设置的轮次用量账本行（默认关闭）：
   *  关闭时在虚拟化之前就把这些行过滤出可见窗口——账本本身仍持续供给
   *  `turnUsage`、/tokens、/status 以及页脚悬停。 */
  turnUsageRow?: boolean;
  /** 来自实时通道设置的平滑流式显现（此层默认关闭——
   *  嵌入方和验证夹具保持精确绘制行为；
   *  Chat 传入通道的 `moss-tui.smoothStreaming` 值）。 */
  smoothStreaming?: boolean;
  /** 来自 channel 的工作活动预设名称；驱动子代理
   *  卡片的运行字形，使两个指示器遵循同一设置。 */
  activityFrames?: string;
  showAll: boolean;
  onToggleAll: () => void;
  /** 从会话日志恢复被折叠掉的更早行；仅在
   *  有行被折叠（或 `olderHistory` 表明它们之前还有更多）时显示。 */
  onLoadOlder?: () => void;
  /** 会话存在早于第一行的历史（在恢复前被一次压缩
   *  截断）：在没有折叠行的情况下也显示 "load earlier"
   *  分隔条。 */
  olderHistory?: boolean;
  /** 屏幕上的任务卡片保持其输出尾部最新（返回取消监听的函数）。 */
  onWatchJobOutput?: (id: string) => () => void;
  thinkingVisible?: boolean;
  /**
   * 虚拟化窗口之外的行是否仍必须绘制
   * 一次（主屏幕模式：未绘制的行不会在终端回滚缓冲区中留下任何副本，
   * 因此预设历史会消失）。备用屏幕没有
   * 回滚缓冲区——传入 false 会跳过在打开时挂载全部内容的
   * 扩展（否则 300 行的 markdown 折叠窗口在首次绘制前
   * 要耗费数秒进行词法分析/高亮/布局）。
   */
  historyPaintEnabled?: boolean;
  /** 全屏布局：运行中的工具卡片显示更多实时输出行。 */
  fullscreen?: boolean;
  /** 转录搜索：注册每行的 DOM 元素，用于滚动到匹配项。 */
  registerRowRef?: (rowId: number, el: DOMElement | null) => void;
  /** 列表虚拟化所依据的滚动视口。 */
  scrollHandle?: ScrollBoxHandle | null;
  /** 本次必须挂载的行（scrollToElement 的寻址目标）。 */
  forceMountRowId?: number | null;
  /** 新消息药丸的“已读至”锚点：id 大于此值的行
   *  为新消息。固定在底部（没有未读）时为 null。 */
  newSinceRowId?: number | null;
  /** 报告还有多少新行位于视口底边之下。 */
  onUnseenCount?: (count: number) => void;
  /**
   * 为粘性提示头*和*对话记录的轮次轨报告对话时间线快照：每个用户轮次
   * 一个条目（稳定的行 id + 内容空间文本顶部 + 预览行），加上由视口
   * 推导出的导航目标，全部由挂载窗口使用的同一 offsets[]/base 几何计算：
   *
   *  - active：其提示顶部位于视口顶部或其上的最后一个轮次
   *    （其内容占据顶部行的轮次——正在被阅读的那个）；当轮次前内容
   *    （logo / loaded-context）占据顶部时，由第一个轮次暂代。只要存在
   *    任何轮次就绝不为 null。刻意采用顶部锚定，而非
   *    “最靠上的可见提示”：仅当轮次边界越过视口顶部时高亮才移动，
   *    因此从底部轻推时它不会跳跃，且头部/轨永远不会不一致。
   *  - upId：严格位于视口顶部上方最近的轮次（▲ 目标）。
   *  - downId：顶部下方最近且其顶部 ≤ maxScroll 的轮次——超过 maxScroll
   *    的轮次永远无法占据顶部行（渲染器在那里钳制），因此命名它们会让
   *    ▼ 永远重复自身。
   *
   * 在提交后报告，且仅在签名变化时报告。
   */
  onTimeline?: (state: TimelineSnapshot) => void;
  /**
   * 应携带轨迹脚注的行 id——最新的未读
   * 失败，或 null。始终只有一行携带它：在每个历史失败
   * 下方重复该指针正是此设计要避免的杂乱。
   */
  failureHintRowId?: number | null;
  /** 脚注文本，例如 `ctrl+t for the full trajectory`。 */
  failureHint?: string;
  /** 打开子代理详情场景（transcript 内点击子代理卡）。 */
  onOpenSubagent?: (agentId: string) => void;
  /** 从转录里的子代理卡打开主屏只读 Agent View。 */
  onOpenSubagentView?: (agentId: string, rowId: number) => void;
  /** 打开 /jobs 后台任务面板（transcript 内点击任务卡）。 */
  onOpenJobs?: (focusId?: string) => void;
  /** 点击工具卡内的文件路径（打开文件操作菜单）。 */
  onOpenFile?: (path: string) => void;
  /** 点击交付卡里的图片行（打开共享大图预览）。 */
  onPreviewFile?: (path: string) => void;
  /** 会话工作目录（fs 路径，`channel.cwd`）：IDE 选区
   *  指示行在显示时会剥离该前缀（T-FIX-01）。可选 ——
   *  早于该字段的复现/验证测试装置会以原始路径
   *  原样渲染。这是真实的 fs cwd，而不是 displayCwd：远程 URI 显示形式
   *  无法与选区路径做前缀匹配。 */
  sessionCwd?: string | undefined;
  /** 点击 transcript 缩略图（打开共享的大图预览 overlay）。 */
  onPreviewImage?: (image: TranscriptImage) => void;
  /** 模态预览打开时拥有终端图像帧预算。 */
  suppressImageGraphics?: boolean;
}) {
  const lang = React.useSyncExternalStore(subscribeLang, getLang);
  // 显示记忆按 Chat 根节点划分：重组可能以新的根挂载此会话记录
  // 在新的根下，且每个根拥有自己的行 id。
  const revealScope = useRevealScope();
  const hiddenCount = rows.length - RENDERED_ROW_CAP;
  // 思考过滤器在虚拟化之前运行，因此窗口索引能对齐。
  //
  // 指纹 memo：每次滚动 tick 都会重渲染此管线，即使
  // 什么都没变——slice + filter 会分配新的 rows 长度数组并
  // 边距预处理会分配一个每行一个条目的 Map（3200 行
  // 会话 ⇒ 每 16ms tick 约 200KB 变动，滚动中 GC 占比
  // 性能剖析）。所有输入在各 tick 间引用稳定：channel.rows
  // 是就地更新的实时数组（仅在回退/新会话时改变引用），
  // showAll/thinkingVisible 是 React 状态。原地追加的行保持
  // 身份——缓存也必须以 rows.length 为键（流式追加）。
  const visibleRowsCacheRef = React.useRef<{
    rows: readonly ChatRow[];
    rowsLength: number;
    showAll: boolean;
    thinkingVisible: boolean;
    out: ChatRow[];
    margins: ReadonlyMap<number, boolean>;
    /** 每行的 `streaming === true` 位。稳定翻转（流式标志
     * 就地清除，行身份/长度不变）会改变下方的空助手
     * 过滤，因此任何位变化时缓存都必须重建。 */
    streamBits: Uint8Array;
    /** 任务状态/切换指纹（见下文）：任务卡片原地落定，
     *  且落定的运行会改变其成员的渲染方式——以及是否渲染。 */
    jobsSig: number;
    /** 回合用量行开关：切换它会在可见窗口中添加/移除
     *  回合摘要行，而不触碰行数组。 */
    turnRowOn: boolean;
    /** `rows` 内活动窗口的起始索引。 */
    sliceStart: number;
    /** 用于 O(1) 快速路径筛选的窗口边界 id。 */
    firstId: number | undefined;
    lastId: number | undefined;
    /** 将切片相对索引 `s` 映射为 `out` 中的索引（若被过滤则为 -1），
     *  使冻结数组的流式更新能就地刷新变化行的引用，
     *  而无需重建 margins/streamBits 或递增 visGenRef。 */
    outIndexBySliceIndex: Int32Array | null;
  } | null>(null);
  /** visibleRows 缓存的代际计数器（时间线 memo 的键）。 */
  const visGenRef = React.useRef(0);
  const visibleCache = visibleRowsCacheRef.current;
  // 对 `rows` 的单次无分配遍历，计算每帧的三个事实：
  //   1. 流式位指纹：原地 `streaming = false` 写入（回合
  //      结算）跨越空助手过滤边界。
  //   2. 任务组指纹：任务状态就地落地（`row.job` 是
  //      由投影重新赋值），而展开开关存放在一个 Set 中。
  //   3. 用于“加载更早”分隔线的折叠行存在性（在……时跳过
  //      `olderHistory === true`，省去单独的 `rows.some` 遍历）。
  let streamBitsSame = visibleCache !== null && visibleCache.streamBits.length === rows.length;
  const cachedStreamBits = streamBitsSame ? visibleCache!.streamBits : null;
  let jobsSig =
    (expanded ? 1 : 0) * 7 + (jobGroupFold === 'always' ? 1 : jobGroupFold === 'never' ? 2 : 3);
  let hasOlderOrFolded = olderHistory === true;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    if (streamBitsSame && cachedStreamBits![i] !== (row.streaming === true ? 1 : 0)) {
      streamBitsSame = false;
    }
    if (row.kind === 'job' && row.job !== undefined) {
      jobsSig =
        (jobsSig * 33 +
          row.id +
          jobStatusCode(row.job.status) +
          (expandedRows.has(row.id) ? 7 : 0)) |
        0;
    }
    if (!hasOlderOrFolded && row.folded) {
      hasOlderOrFolded = true;
    }
  }
  const showAllEffective = showAll || hiddenCount <= 0;
  const sliceStart = showAllEffective ? 0 : hiddenCount;
  const headerMatches =
    visibleCache !== null &&
    visibleCache.rowsLength === rows.length &&
    visibleCache.showAll === showAllEffective &&
    visibleCache.thinkingVisible === thinkingVisible &&
    visibleCache.jobsSig === jobsSig &&
    visibleCache.turnRowOn === turnUsageRow &&
    streamBitsSame;
  let needsFullRebuild = !headerMatches;
  if (headerMatches) {
    if (visibleCache!.rows === rows) {
      cacheStats.visibleRowsExactHits++;
    } else {
      // 生产环境的 `read-view` 每次都会返回新的冻结 `rows` 容器
      // 16ms 的流式帧，同时结构化共享未变的历史
      // 行。当成员关系……时，仅刷新 `out` 中变化的行槽位
      // 类型、空 assistant 过滤状态、用户回合预览以及 job-group
      // 元数据均不变——避免完整的 slice/margins/streamBits
      // 变动并保留 `visGenRef`，使 `timelineMemoRef` 保持热。
      const prevRows = visibleCache!.rows;
      const indexMap = visibleCache!.outIndexBySliceIndex;
      let canFastPath =
        indexMap !== null &&
        visibleCache!.sliceStart === sliceStart &&
        (rows.length === 0 ||
          (rows[sliceStart]!.id === visibleCache!.firstId &&
            rows[rows.length - 1]!.id === visibleCache!.lastId));
      if (canFastPath) {
        // 隐藏前缀（在 `sliceStart` 之上）：只有用户轮次行会供给
        // `timelineMemoRef`，因此任何前缀用户行变化就退出。
        for (let i = 0; i < sliceStart; i++) {
          const prevRow = prevRows[i]!;
          const nextRow = rows[i]!;
          if (nextRow !== prevRow && (isTurnRow(prevRow) || isTurnRow(nextRow))) {
            canFastPath = false;
            break;
          }
        }
      }
      if (canFastPath) {
        const out = visibleCache!.out;
        const sliceLen = rows.length - sliceStart;
        fastPathOutIndices.length = 0;
        fastPathOutRows.length = 0;
        for (let s = 0; s < sliceLen; s++) {
          const srcIdx = sliceStart + s;
          const prevRow = prevRows[srcIdx]!;
          const nextRow = rows[srcIdx]!;
          const outIdx = indexMap![s]!;
          if (nextRow === prevRow) {
            // 生产环境的行是冻结的（`Object.isFrozen` 是 O(1)）；对于
            // 可变的测试夹具，防止原地文本编辑会
            // 跨越已结算的空助手过滤边界。
            if (
              nextRow.kind === 'assistant' &&
              nextRow.streaming !== true &&
              !Object.isFrozen(nextRow) &&
              (outIdx === -1) !== rendersEmptyAssistant(nextRow)
            ) {
              canFastPath = false;
              break;
            }
            continue;
          }
          if (nextRow.id !== prevRow.id || nextRow.kind !== prevRow.kind) {
            canFastPath = false;
            break;
          }
          if (
            nextRow.kind === 'assistant' &&
            nextRow.streaming !== true &&
            (outIdx === -1) !== rendersEmptyAssistant(nextRow)
          ) {
            canFastPath = false;
            break;
          }
          if (
            isTurnRow(nextRow) &&
            (nextRow.text !== prevRow.text ||
              (nextRow.images?.length ?? 0) !== (prevRow.images?.length ?? 0))
          ) {
            canFastPath = false;
            break;
          }
          if (nextRow.kind === 'job') {
            if ((nextRow.job !== undefined) !== (prevRow.job !== undefined)) {
              canFastPath = false;
              break;
            }
            if (outIdx !== -1) {
              const existingGroup = out[outIdx]!.jobGroup;
              if (existingGroup !== undefined) {
                if (
                  nextRow.job?.startedAt !== prevRow.job?.startedAt ||
                  nextRow.job?.finishedAt !== prevRow.job?.finishedAt
                ) {
                  canFastPath = false;
                  break;
                }
                fastPathOutIndices.push(outIdx);
                fastPathOutRows.push({ ...nextRow, jobGroup: existingGroup });
              } else {
                fastPathOutIndices.push(outIdx);
                fastPathOutRows.push(nextRow);
              }
            }
          } else if (outIdx !== -1) {
            fastPathOutIndices.push(outIdx);
            fastPathOutRows.push(nextRow);
          }
        }
        if (canFastPath) {
          for (let u = 0; u < fastPathOutIndices.length; u++) {
            out[fastPathOutIndices[u]!] = fastPathOutRows[u]!;
          }
          visibleCache!.rows = rows;
          cacheStats.visibleRowsFastPathHits++;
        } else {
          needsFullRebuild = true;
        }
        fastPathOutIndices.length = 0;
        fastPathOutRows.length = 0;
      } else {
        needsFullRebuild = true;
      }
    }
  }
  if (needsFullRebuild) {
    const sliced = showAllEffective ? rows : rows.slice(hiddenCount);
    let hasEmptyAssistant = false;
    for (const row of sliced) {
      if (rendersEmptyAssistant(row)) {
        hasEmptyAssistant = true;
        break;
      }
    }
    // 转录可能整体以冻结状态到达：会话投影
    // 同时冻结行数组和每个行对象（session-projection.ts
    // `Object.freeze(rows.map(row => Object.freeze({ ...row })))`），因此
    // 下方的直通分支必须复制而非别名引用它。该组
    // 下方的装饰是渲染局部派生状态：它搭载在
    // 这个可写数组内的浅拷贝上，绝不是共享行
    // 对象（原地写入在冻结行上会抛错，并导致 TUI
    // 在启动时——恢复/重放首帧恰好交付
    // 那种形态）。
    let out: ChatRow[] = hasEmptyAssistant
      ? sliced.filter(
          (row) => !rendersEmptyAssistant(row) && (thinkingVisible || row.kind !== 'reasoning'),
        )
      : thinkingVisible
        ? sliced.slice()
        : sliced.filter((row) => row.kind !== 'reasoning');
    // 轮次用量行（设置 `moss-tui.turnUsageRow`，默认关闭）：一个
    // 纯展示层闸门——在此过滤（而非渲染为 null）可让该
    // 行完全移出窗口，因此没有缓存高度或已挂载节点
    // 在切换后存活。账本数据本身无论如何都会收集。
    if (!turnUsageRow) out = out.filter((row) => row.kind !== 'turn-summary');
    // --- 连续任务分组 ---------------------------------------------------
    // 一批 run_in_background 调用会落为 N 张相邻的任务卡片（
    // 投影在一次同步中推送整个名册），并且每张卡片都要付出
    // 单行块边距——否则会堆积一堆几乎相同的行，而这些工作无人
    // 逐张读取卡片。改为将 ≥2 个相邻任务行作为一个组读取：
    // 成员之间去掉空行，挂在共享链
    // 轨道，首行携带运行摘要。完全结算的运行
    // （≥ JOB_GROUP_FOLD_MIN）单独折叠进该摘要。
    //
    // 折叠成员在此处移除，在虚拟化之前，因此窗口
    // 索引对齐（与思考过滤器相同的规则）。折叠是
    // 常规的逐行展开手势：点击摘要——或 Ctrl+O——
    // 重新打开运行，再次点击则折叠回去。
    //
    // 连续段是在可见（VISIBLE）列表中检测的，因此若某个连续段的头部落到了
    // RENDERED_ROW_CAP 折叠窗口之后，就从第一个可见成员开始读取
    // （此时标题统计屏幕上的内容——绝不会有缺少标题的轨道）。
    const foldedMembers = new Set<number>();
    for (let i = 0; i < out.length; i++) {
      const head = out[i]!;
      if (head.kind !== 'job' || head.job === undefined) continue;
      let end = i;
      while (end + 1 < out.length) {
        const next = out[end + 1]!;
        if (next.kind !== 'job' || next.job === undefined) break;
        end++;
      }
      const count = end - i + 1;
      if (count < 2) {
        // 单张卡片渲染得与分组出现之前完全一样（没有
        // 轨道、其自身的块边距）。无需清除：装饰
        // 存在于每次过程的浅拷贝上，绝不在共享行上。
        i = end;
        continue;
      }
      let running = 0;
      let completed = 0;
      let failed = 0;
      let killed = 0;
      let startedAt = Number.POSITIVE_INFINITY;
      let endedAt: number | undefined;
      for (let k = i; k <= end; k++) {
        const job = out[k]!.job!;
        switch (job.status) {
          case 'running':
          case 'stopping':
            running++;
            break;
          case 'completed':
            completed++;
            break;
          case 'killed':
            killed++;
            break;
          default:
            failed++;
        }
        startedAt = Math.min(startedAt, job.startedAt);
        if (job.finishedAt !== undefined)
          endedAt = Math.max(endedAt ?? job.finishedAt, job.finishedAt);
      }
      // 存在活跃成员意味着运行尚未结束：没有可冻结的时长。
      if (running > 0) endedAt = undefined;
      // 折叠策略（设置 `moss-tui.jobGroupFold`）：`auto` 等待
      // 整个运行结算，`always` 立即折叠 2 个以上的运行（实时
      // 成员包含在内——头部仍报告正在运行的内容），并且
      // `never` 将决定权留给标题点击。Ctrl+O 强制展开
      // 每次运行；标题点击落在 expandedRows 中。
      const foldMin = jobGroupFold === 'always' ? 2 : JOB_GROUP_FOLD_MIN;
      const folded =
        jobGroupFold !== 'never' &&
        count >= foldMin &&
        (jobGroupFold === 'always' || running === 0) &&
        !expanded &&
        !expandedRows.has(head.id);
      for (let k = i; k <= end; k++) {
        // 写时复制：装饰浅拷贝。`out[k].jobGroup = …` 在
        // 位置会对会话投影交付的冻结行抛出
        // （恢复/回放），在启动时使 TUI 崩溃。
        out[k] = {
          ...out[k]!,
          jobGroup: {
            head: k === i,
            last: k === end,
            count,
            folded,
            running,
            completed,
            failed,
            killed,
            startedAt,
            ...(endedAt === undefined ? {} : { endedAt }),
          },
        };
      }
      if (folded) {
        for (let k = i + 1; k <= end; k++) foldedMembers.add(out[k]!.id);
      }
      i = end;
    }
    const visibleOut =
      foldedMembers.size === 0 ? out : out.filter((row) => !foldedMembers.has(row.id));
    // 除第一个外，每个渲染块都有 1 行上边距。预扫描
    // 在完整列表上，使窗口化的行保持它在
    // 在完全挂载列表中的表现。分组成员是例外：它们位于
    // 紧贴在头部下方，也就是该分组移除的分隔线。
    const margins = new Map<number, boolean>();
    {
      let prev: ChatRow['kind'] | undefined;
      for (const row of visibleOut) {
        const member = row.jobGroup !== undefined && !row.jobGroup.head;
        margins.set(row.id, prev !== undefined && !member);
        prev = row.kind;
      }
    }
    const streamBits = new Uint8Array(rows.length);
    for (let i = 0; i < rows.length; i++) streamBits[i] = rows[i]!.streaming === true ? 1 : 0;
    const sliceLen = rows.length - sliceStart;
    const outIndexBySliceIndex = new Int32Array(sliceLen);
    let outCursor = 0;
    for (let s = 0; s < sliceLen; s++) {
      const row = rows[sliceStart + s]!;
      if (outCursor < visibleOut.length && visibleOut[outCursor]!.id === row.id) {
        outIndexBySliceIndex[s] = outCursor++;
      } else {
        outIndexBySliceIndex[s] = -1;
      }
    }
    visibleRowsCacheRef.current = {
      rows,
      rowsLength: rows.length,
      showAll: showAllEffective,
      thinkingVisible,
      out: visibleOut,
      margins,
      streamBits,
      jobsSig,
      turnRowOn: turnUsageRow,
      sliceStart,
      firstId: rows.length > 0 ? rows[sliceStart]!.id : undefined,
      lastId: rows.length > 0 ? rows[rows.length - 1]!.id : undefined,
      outIndexBySliceIndex: outCursor === visibleOut.length ? outIndexBySliceIndex : null,
    };
    visGenRef.current++;
    cacheStats.visibleRowsRebuilds++;
  }
  const visibleRows = visibleRowsCacheRef.current!.out;
  const margins = visibleRowsCacheRef.current!.margins;
  // 选中保留其高亮；展开行不会添加自己的色带。
  // 工具卡片提供配置的工具卡片表面（及其 diff 行
  // 着色）从内部进行；该带本身仍仅限于选区。
  const rowBackground = (rowId: number) => {
    const isSelected = selectedId === rowId;
    if (isSelected) return 'messageActionsBackground';
    return undefined;
  };

  // --- 布局虚拟化 ---------------------------------------------
  const { columns, rows: termRows } = useTerminalSize();
  // 平滑揭示唤醒：调度器的 tick 会触发此 hook，重新运行
  // MessageList，使下面已揭示的 `text`/行数读取提供新鲜的
  // 通过与到达的数据块相同的 MemoRow prop 管道传递值——
  // memo 未命中 → 重新渲染 → 提交后高度重测。没有这个
  // 订阅：存在于子状态中的揭示会改变行高
  // 虚拟化不可见（过期缓存高度 → 空白带）。
  // 有意使用 DefaultLane（useRevealVersion）：useSyncExternalStore 唤醒
  // 会每 33ms tick 强制一次 SyncLane 渲染，而每个此类 commit 结束
  // 在流式工作仍待处理时，会喂给 React 的嵌套更新计数器
  // 直到错误 #185 终止进程（beta.3）。
  useRevealVersion();
  // 已测量的行高，在行卸载后仍记住，以便虚拟化
  // 能计算总内容高度。有界：行 id 单调递增
  // 且行永远不会从转录中移除（foldRows 保留
  // 行），因此没有上限时此 Map 会每行永远增长一个条目。
  // 淘汰是 FIFO（最旧的行优先）；被遗忘的高度会回退到
  // DEFAULT_ROW_HEIGHT，它只会扰动深度回滚估算。
  const HEIGHTS_CACHE_MAX = 5000;
  const heightsRef = React.useRef(
    new Map<
      number,
      {
        /** 零表示已有测量值因布局变化而失效。 */
        height: number;
        signature: Array<string | number | boolean>;
      }
    >(),
  );
  /** 几何版本：每次 heightsRef 变更都会递增，使下游
   *  memo（时间线顶部）可以它为键，而不必重新推导偏移。 */
  const heightsVersionRef = React.useRef(0);
  const localRefs = React.useRef(new Map<number, DOMElement>());
  /** 至少挂载过一次（并因此绘制进终端）的行 id。粘性窗口只能在此之后跳过一行：
   *  窗口上方未绘制的行没有回滚副本，因此跳过它会把该行从用户历史中完全抹去——
   *  启动时的预设历史（会话恢复）恰好落在此处。当列表头改变身份时清除
   *  （rewind / 新会话 / loadOlder 前置必须重新绘制的恢复行）。 */
  const paintedOnceRef = React.useRef<Set<number>>(new Set());
  const paintedBaseRef = React.useRef<number | undefined>(undefined);
  /** 窗口扩展保持：窗口变宽（挂载了新行）之后，
   *  拒绝收紧，直到包含该布局的帧真正
   *  已刷新到终端（基于 flush-tick，issue #574）。React
   *  提交与终端写入是解耦的——节流延迟的前沿
   *  允许同一任务内更晚的提交取代变宽的那次，因此
   *  挂钟保持（旧的 120ms 计时器）会在漫长的冷缓存布局工作
   *  期间过期（复现中约 190ms），measure-tick
   *  重渲染仍会丢弃这些行，而它们一个字节都还没
   *  写出；从未挂载的行没有回滚副本，预置历史
   *  就此消失。一旦刷新完成，收紧在视觉上就是免费的：
   *  那些行已在回滚缓冲区中，diff 会跳过它们。 */
  const lastStartRef = React.useRef<number>(-1);
  const holdFlushTickRef = React.useRef<number>(-1);
  /** 帧预算历史绘制仍有剩余批次时为 true
   *  （主屏幕打开）：布局 effect 调度下一分片。 */
  const paintPendingRef = React.useRef(false);
  const paintTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  /** 持久历史绘制边界：批量绘制已推进到何处
   *  （visibleRows 中的索引）。-1 = 未在绘制 / 已重置（列表头部变化：
   *  rewind、新会话、loadOlder——必须从头重绘）。 */
  const paintEdgeRef = React.useRef(-1);
  const listHeadId = visibleRows[0]?.id;
  if (
    listHeadId !== undefined &&
    paintedBaseRef.current !== undefined &&
    listHeadId !== paintedBaseRef.current
  ) {
    paintedOnceRef.current = new Set();
    // 头部变化后历史也会从头重绘（回退 /
    // loadOlder 前置的行必须再次绘制）。
    paintEdgeRef.current = -1;
  }
  if (listHeadId !== undefined) paintedBaseRef.current = listHeadId;
  /** visibleRows[0] 在内容空间的偏移（标题 + 分隔线），已测量。 */
  const baseRef = React.useRef<number | null>(null);
  const measureTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const [, setMeasureTick] = React.useState(0);
  const [, setScrollTick] = React.useState(0);
  React.useEffect(
    () => () => {
      if (measureTimerRef.current !== null) {
        clearTimeout(measureTimerRef.current);
        measureTimerRef.current = null;
      }
      if (paintTimerRef.current !== null) {
        clearTimeout(paintTimerRef.current);
        paintTimerRef.current = null;
      }
    },
    [],
  );

  // 宽度变化会重排每一行——所有测量都已过期。
  const lastColumns = React.useRef(columns);
  if (lastColumns.current !== columns) {
    lastColumns.current = columns;
    for (const entry of heightsRef.current.values()) entry.height = 0;
    heightsVersionRef.current++;
    baseRef.current = null;
  }

  // --- 布局签名：过期高度失效 ------------------------
  // heightsRef 条目的存活时间超过测量它们的提交，但许多
  // 状态变化会重写行高而不改变列数：Ctrl+O
  // （expanded）、单行展开（expandedRows）、推理流→折叠、
  // 工具结果/错误/脚注到达、diff 布局切换、助手
  // 文本增长、思考可见性。此类……之前的缓存高度
  // 变化供给 topPad/bottomPad 间隔、偏移扫描以及
  // ScrollBox 使用已不存在的几何信息进行钳制——空白带、
  // 重叠行、切换后错误的 scrollTop（审计的陈旧
  // 高度缓存）。跟踪决定每一行高度的输入；变化
  // 会使缓存失效，但活动流的纯文本增长会保留
  // 其上次测量的估计值，直到已挂载行被重新测量。该
  // 窗口扩展会重新挂载失效行，供 useLayoutEffect 测量。
  // 文本身份使用长度作为 O(1) 代理——每帧全文
  // 对每一行哈希会破坏虚拟化的预算，而一个
  // 等长未命中只会退化为先前行为。
  //
  // 是向量而不是字符串：缓存存储 parts VECTOR，而
  // 比较是逐槽进行的——未变化的情况（每个已测量的行都
  // 每个滚动 tick）不分配任何东西。每行每次……拼接的字符串
  // 渲染每个 tick 产生 O(rows) 垃圾（3200 行会话 ⇒ 每秒数 MB
  // 进入次要 GC；滚动性能分析中的 GC 占比）。
  const rowSignature = (row: ChatRow) =>
    signatureParts(
      row,
      columns,
      expanded,
      expandedRows,
      streamViewToggledRows,
      thinkingVisible,
      thinkingFold,
      diffLayout,
      foldTerminalCommand,
      model,
      failureHintRowId,
      failureHint,
      revealDisplayLen(row, smoothStreaming, revealScope),
      sessionCwd,
      fullscreen,
    );
  let growingStreamNeedsMeasure = false;
  for (const row of visibleRows) {
    const parts = rowSignature(row);
    const cached = heightsRef.current.get(row.id);
    if (cached === undefined) continue;
    const cachedParts = cached.signature;
    let same = false;
    if (cachedParts.length === parts.length) {
      same = true;
      for (let s = 0; s < parts.length; s++) {
        if (parts[s] !== cachedParts[s]) {
          same = false;
          break;
        }
      }
    }
    if (same) continue;
    cached.signature = parts.slice();
    // 当流式行仅文本增长时，保留其最后测量的范围。
    // 如果它在下次测量前离开挂载窗口，回退
    // 回到 DEFAULT_ROW_HEIGHT 会制造内容坍缩。
    const growingStream =
      row.streaming === true &&
      parts.length === cachedParts.length &&
      typeof parts[2] === 'number' &&
      typeof cachedParts[2] === 'number' &&
      parts[2] >= cachedParts[2] &&
      parts.every((part, index) => index === 2 || part === cachedParts[index]);
    // 保留已挂载行的估算值，直到新的 Yoga 读取：回退
    // 这里可能会把仍可见的行从本次渲染的挂载窗口中弹出。
    // 未挂载的行确实会绘制回退间隔项，直到它重新挂载。
    // 保留估算绝不得跳过下一次全新测量。
    // 仅当 `cached.height` 实际变化（或
    // 用户轮次行的预览已变化）；一个已挂载的流式尾行，其
    // 高度估算保持不变，会在 useLayoutEffect 中递增 heightsVersionRef
    // 若 Yoga 实际测量出新高度，则让 timelineMemoRef 保持热
    // 同行流式帧。
    if (localRefs.current.has(row.id)) {
      growingStreamNeedsMeasure = true;
      if (isTurnRow(row)) heightsVersionRef.current++;
    } else if (!growingStream) {
      if (cached.height !== 0) {
        cached.height = 0;
        heightsVersionRef.current++;
      } else if (isTurnRow(row)) {
        heightsVersionRef.current++;
      }
    }
  }

  // 滚动绕过 React（命令式 DOM scrollTop）：订阅它，以便
  // 窗口跟随视口。
  React.useEffect(() => {
    if (!scrollHandle) return;
    const tick = (): void => {
      setScrollTick((t) => t + 1);
    };
    return scrollHandle.subscribe(tick);
  }, [scrollHandle]);

  // 每个用户行缓存的 rail/header 预览（原因见 timeline 块
  // 长度防护与 id 键并存）。
  const previewCacheRef = React.useRef(
    new Map<number, { len: number; imageCount: number; lang: Lang; preview: string }>(),
  );

  const heightOf = (row: ChatRow): number =>
    heightsRef.current.get(row.id)?.height || DEFAULT_ROW_HEIGHT;
  // 复用的 offsets 缓冲区：前缀扫描本身必须在每次渲染时运行
  // （heightsRef 在测量 effect 中变更），但数组不必
  // 全新——offsets 绝不会逃出此渲染作用域。新的 3200 槽数组
  // 每次滚动刻度纯粹是 GC 的养料。
  const offsetsBufRef = React.useRef<number[]>([]);
  const offsets: number[] = offsetsBufRef.current;
  offsets.length = visibleRows.length;
  let total = 0;
  for (let i = 0; i < visibleRows.length; i++) {
    offsets[i] = total;
    total += heightOf(visibleRows[i]);
  }

  // 在扫描挂载窗口前预测锚点的带符号偏移增量。
  // 重新测量的离屏占位器必须归还其临时收缩量，不能留下
  // 阅读位置被永久过度修正。对照修正后的位置扫描
  // 让锚点保持挂载；布局 effect 会细化该预测
  // 在绘制前来自新的 Yoga。绝不与跟随、滚轮欠账或
  // 用户改变的位置对抗。视口顶部下方的行（头部的
  // 回退选择）不拥有读者的位置。
  const anchorRef = React.useRef<{
    id: number;
    index: number;
    top: number;
    scrollTop: number;
  } | null>(null);
  const scrollTopRaw = scrollHandle?.getScrollTop() ?? 0;
  const pending = scrollHandle?.getPendingDelta() ?? 0;
  const viewport = scrollHandle?.getViewportHeight() ?? 24;
  const sticky = scrollHandle?.isSticky() ?? true;
  const base = baseRef.current ?? DEFAULT_HEADER_LINES;
  const prevAnchor = anchorRef.current;
  let anchorCorrection = 0;
  if (
    scrollHandle &&
    prevAnchor !== null &&
    prevAnchor.top <= prevAnchor.scrollTop &&
    !sticky &&
    pending === 0 &&
    scrollTopRaw === prevAnchor.scrollTop
  ) {
    const anchored = visibleRows[prevAnchor.index];
    if (anchored !== undefined && anchored.id === prevAnchor.id) {
      anchorCorrection = prevAnchor.top - (base + (offsets[prevAnchor.index] ?? 0));
    }
  }
  const scrollTop = Math.max(0, scrollTopRaw - anchorCorrection);

  // 挂载已提交位置与任何进行中的待定……的并集
  // 增量，加上 overscan；粘性时始终到达尾部（流式行）。
  const relTop = Math.min(scrollTop, scrollTop + pending) - OVERSCAN_LINES - base;
  const relBottom = Math.max(scrollTop, scrollTop + pending) + viewport + OVERSCAN_LINES - base;
  let start = 0;
  while (start < visibleRows.length && offsets[start] + heightOf(visibleRows[start]) <= relTop)
    start++;
  // 调整大小会使缓存高度失效，因此手动设置 scrollTop 可能越过
  // 整个估算列表。保持其最后一行挂载以重新测量：
  // 空窗口没有测量唤醒并塌缩 scrollHeight，
  // 导致会话记录空白，滚动条槽位还以为无法滚动。
  if (start === visibleRows.length && start > 0) start--;
  let end = start;
  while (end < visibleRows.length && offsets[end] < relBottom) end++;
  if (sticky || !scrollHandle) end = visibleRows.length;
  // 钉在底部：尾部行必须在每次过程保持挂载。
  // 流式行的测量高度仅在……时落入 heightsRef
  // 在连续两次 commit 之间保持挂载（useLayoutEffect 读取
  // 上一次 Yoga 计算的结果）。如果低估的 `total` 让 relTop
  // 越过它，start=len 会卸载所有内容 → 内容塌缩到
  // 头部 → 跟随逻辑把 scrollTop 拽回 0 → 下一轮重新挂载全部 → 跟随逻辑
  // 回到真实底部：一个自我维持的乒乓，会清空
  // 流中途的对话记录。
  if (sticky && visibleRows.length > 0) {
    // 粘滞（跟随底部）：视口显示内容的尾部——
    // 恰好挂载 floor walk 覆盖的尾部窗口，而不是所有
    // 来自 scrollTop 扫描。主屏幕 ScrollBox 报告其视口
    // 作为内容高度（终端本身就是滚动器），因此两者
    // 扫描和无钳制的底部遍历会在长……中挂载每一行
    // 会话——而 React 的提交会遍历每个已挂载组件的每个 fiber
    // 每帧的行（测量为长会话停滞的主因）。
    // 用户只会看到终端行：将回走覆盖范围钳制到
    // 终端视口加过扫描。
    start = Math.min(start, visibleRows.length - 1);
    // 空白带防护：粘性 scrollTop 跟踪渲染器最新的 Yoga
    // scrollHeight，而这些偏移使用逐行高度，每次测量一到
    // 晚两次提交。快速流式输出期间，精确的 scrollTop 扫描
    // 基于被低估的偏移量走得比真实视口更深，
    // 卸载仍在屏幕上的行（可见间隔带）。遍历
    // 从尾部向后使用已知高度，并至少挂载一个
    // 终端视口加上其上方内容的过扫描，因此窗口
    // 绝不会在用户正在查看的内容中打开缺口。
    let covered = Math.min(viewport, termRows) + OVERSCAN_LINES;
    let floor = visibleRows.length - 1;
    while (floor > 0 && covered > 0) {
      covered -= heightOf(visibleRows[floor]);
      floor--;
    }
    // 遍历耗尽了整个列表：每一行都在覆盖范围内——
    // 这里的 floor+1 会丢弃第 0 行（其内容随后没有终端副本
    // 任何地方；预设历史丢失了头部——CI repro-inline-scrollback）。
    start = floor === 0 && covered > 0 ? 0 : floor + 1;
    // 至少绘制一次：将窗口扩展到任何从未
    // 已被挂载。窗口跳过的行只保留其终端/scrollback
    // 副本——从未绘制的行在任何地方都没有副本，因此预设
    // 历史（会话恢复、repro-inline-scrollback 的 #39 家族）会
    // 从用户的回滚缓冲区中消失。扩展会挂载上方的一切
    // 在首帧（topPad 0，完整绘制），然后集合填满，
    // 窗口收紧到尾部。
    // 仅主屏幕（historyPaintEnabled）：替代屏幕没有
    // 回滚缓冲区——窗口外的行没有可保留的"副本"，而
    // 打开时挂载整个折叠窗口会分词/高亮/布局
    // 用户从未看到的数百行 markdown（实测：4.3 秒的
    // 在 960 行会话首次绘制前饱和主线程；该
    // 虚拟化窗口会在行滚入时按需重新挂载）。
    // 按帧预算：在一次 commit 中挂载整个窗口会占满
    // 主线程数秒（实测 6 秒墙钟，期间零帧
    // 800 行内联打开的第一秒——每个输入都排在后面
    // React 渲染）。按约 2 个已测量视口的批次扩展
    // 而是每次提交的高度；待处理批次 effect 调度
    // 下一片，因此应用绘制、排空输入并保持交互
    // 当历史在上方流入时（渐进式
    // 记录内容水合；终端随时接受落地的行）。
    const paintedOnce = paintedOnceRef.current;
    let paintPending = false;
    if (historyPaintEnabled) {
      // 持久批次边缘：粘性底部遍历将 start 重置到
      // 每帧尾部，因此从 `start` 开始的每帧预算遍历会重新消耗
      // 其全部预算花在已绘制的行上，永远不会到达更深
      // 未绘制的（实测：无限 0.3ms/帧的批次循环）。
      // 记住绘制已推进到多远；每个批次都扩展那个
      // 按预算向上扩展边缘。
      if (paintEdgeRef.current < 0) paintEdgeRef.current = start;
      let firstUnpainted = -1;
      for (let i = 0; i < paintEdgeRef.current; i++) {
        if (!paintedOnce.has(visibleRows[i]!.id)) {
          firstUnpainted = i;
          break;
        }
      }
      if (firstUnpainted !== -1) {
        // 预算：将绘制边缘向上扩展约半个视口的
        // 每次提交的已测量内容（高度估算；未知行回退
        // 回到 DEFAULT_ROW_HEIGHT 并略微过量挂载——无害）。
        // 实测：更大的批次（2 个视口）会带来 50ms+ 的首次换行
        // yoga 合并到一帧；半个视口使批次接近
        // 16ms 帧预算，同时仍在……中完成 800 行的打开
        // 远低于两秒的后台批次。
        let budget = Math.min(viewport, termRows) / 2 + OVERSCAN_LINES;
        let j = paintEdgeRef.current;
        while (j > firstUnpainted && budget > 0) {
          j--;
          budget -= heightOf(visibleRows[j]!);
        }
        paintEdgeRef.current = j;
        start = Math.min(start, j);
        paintPending = j > 0;
      }
    } else {
      paintEdgeRef.current = -1;
    }
    paintPendingRef.current = paintPending;
    // 已知过期的行高必须重新测量，使其间隔项跟随
    // 新布局。缺失的条目要么从未被测量，要么已从缓存中老化淘汰；
    // 把它拉回窗口会挤掉另一行来占位。
    // 流式行在其流结束时定格为新的测量值。
    for (let i = 0; i < start; i++) {
      if (visibleRows[i]!.streaming === true) continue;
      const rowId = visibleRows[i]!.id;
      if (heightsRef.current.get(rowId)?.height === 0) {
        start = i;
        break;
      }
    }
    // 展开保持——在扩展之后，以便跟踪最终窗口：
    // 在具有该布局的帧被……之前绝不收紧超过放宽
    // 已刷新（自加宽以来 getTerminalFlushTick 已推进）。挂载
    // 随后丢弃该行的测量 tick 重渲染只绘制
    // 被丢弃的布局，而该行的已绘制一次标记（在第一次
    // 提交）是谎言；保持到 flush 才使标记成真。
    if (
      lastStartRef.current >= 0 &&
      start > lastStartRef.current &&
      getTerminalFlushTick() === holdFlushTickRef.current
    ) {
      start = lastStartRef.current;
    }
    if (lastStartRef.current < 0 || start < lastStartRef.current) {
      holdFlushTickRef.current = getTerminalFlushTick();
    }
    lastStartRef.current = start;
  }
  // 尾侧失效高度扩展（见上面的起始侧循环
  // 了解原理和两道防护）：位于窗口下方、高度
  // 刚失效的……重新挂载以重新测量，使 bottomPad 保持真实
  // 几何，同时用户阅读向上滚动的内容而尾部仍在流式输出。
  // 对非粘性视图运行；粘性视图无论如何都会挂载尾部。流式
  // 行被跳过 — 此循环是……的实测热路径
  // 流式读取时停滞（流式尾部行位于……下方
  // 窗口，并按块失效）。
  for (let i = end; i < visibleRows.length; i++) {
    if (visibleRows[i]!.streaming === true) continue;
    const rowId = visibleRows[i]!.id;
    if (heightsRef.current.get(rowId)?.height === 0) end = i + 1;
  }
  if (forceMountRowId !== undefined && forceMountRowId !== null) {
    const idx = visibleRows.findIndex((row) => row.id === forceMountRowId);
    if (idx !== -1) {
      start = Math.min(start, idx);
      end = Math.max(end, idx + 1);
    }
  }
  // 失败脚注是行内容，而不是定位请求。固定其
  // 行还会挂载之后的所有工具卡片，直到 trajectory 被打开，
  // 在余下的工具密集型对话中使虚拟化失效。
  // 当滚动到视野中时会重新出现；只有 forceMountRowId 会为定位而扩大。
  const topPad = offsets[start] ?? 0;
  const mountedBottom = end < visibleRows.length ? offsets[end] : total;
  const bottomPad = total - mountedBottom;
  noteListGeometry({
    start,
    end,
    topPad,
    bottomPad,
    total,
    base,
    sticky,
    pending,
    viewport,
    termRows,
    columns,
    rowCount: visibleRows.length,
  });

  // 新消息胶囊计数：位于已见锚点之后且其顶边
  // 仍低于视口底部。与窗口相同的行空间计算
  // （偏移量是行空间，scrollTop 是内容空间——减去头部
  // 基数）。随着用户向下滚动穿过新行而递减；到达
  // 每个新行都已在屏幕上出现。提交后报告（父级
  // 用未变化的值调用 setState 是 React 空操作，因此每次渲染的
  // effect 仅在计数实际变化时重新渲染）。
  let unseenCount = 0;
  if (newSinceRowId !== null && newSinceRowId !== undefined) {
    const firstNew = visibleRows.findIndex((row) => row.id > newSinceRowId);
    if (firstNew !== -1) {
      const seenBottom = scrollTop + viewport - base;
      for (let i = firstNew; i < visibleRows.length; i++) {
        if (offsets[i]! >= seenBottom) unseenCount++;
      }
    }
  }
  const lastUnseenReportRef = React.useRef(-1);
  React.useEffect(() => {
    if (unseenCount !== lastUnseenReportRef.current) {
      lastUnseenReportRef.current = unseenCount;
      onUnseenCount?.(unseenCount);
    }
  });

  // 对话时间线快照：每个用户轮次一个条目（稳定 id +
  // 内容空间文本顶部 + 预览），加上由视口推导出的目标
  // 同时被粘性提示头部（active）和会话记录
  // 轮次轨道（活动高亮、▲/▼）。顶部锚定语义：active = 提示顶部位于或高于……的最后一个轮次
  // 视口顶部——内容拥有顶部行的轮次，"该轮次
  // 正在被阅读"——当轮次前内容时由第一轮次代替
  // （logo / 已加载上下文）占据顶部。只有当
  // 轮次边界越过视口顶部，而绝不会在后续提示
  // 只是在屏幕更下方可见，因此当……时无法跳变
  // 从底部轻推，且头部/轨道永远不会不一致。该
  // 使用投影顶部（scrollTop + pending），以便边界穿越
  // 在滚轮突发时登记，而不是晚一个排空帧。同样的
  // 与挂载窗口相同的行空间数学（偏移量是行空间，
  // scrollTop 内容空间——加上头部基准）。downId 另外
  // 要求轮次顶部 ≤ maxScroll：渲染器钳制 scrollTop
  // 在那里，因此越过它的轮次永远无法拥有顶部行，而命名它
  // 会让 ▼ 永远重复自己（卡住 ▼ 的 bug）。报告
  // 提交后，仅在签名变化时。
  let timelineTurns: TimelineTurn[] = [];
  let activeTurnIndex: number | null = null;
  let pinnedTurnIndex: number | null = null;
  let upTurnIndex: number | null = null;
  let downTurnIndex: number | null = null;
  const timelineMemoRef = React.useRef<{ key: string; turns: TimelineTurn[] } | null>(null);
  {
    // 拆分为 (a) 按几何记忆化的轮次列表和 (b) 每帧
    // 零分配的目标扫描。在拆分之前，此块在……时重建
    // 每个滚动 tick：一个 800 对象的 turns 数组、一个 800 条目的
    // measuredTops Map，以及报告 effect 的 turns.map().join('|')
    // 签名——在……上每秒滚动产生数百 KB 的变动
    // 工具密集的会话。
    //
    // (a) turns/tops/folded 仅在几何变化时才改变：行高
    // （heightsVersion——每次修改 heightsRef 时递增），可见的
    // 窗口的内容（visGen — 在 visibleRows 缓存
    // 重建）、测得的头部基准或 rows 数组增长。键
    // 基于这些，以及纯图像预览使用的语言。
    const memo = timelineMemoRef.current;
    const memoKey = `${visGenRef.current}:${heightsVersionRef.current}:${base}:${rows.length}:${columns}:${lang}`;
    if (memo === null || memo.key !== memoKey) {
      cacheStats.timelineMemoRebuilds++;
      const previewCache = previewCacheRef.current;
      if (previewCache.size > 2000) previewCache.clear();
      // 折叠窗口内轮次的实测顶部（用户行从不
      // 被思考开关过滤，因此不在……中的用户行
      // visibleRows 恰好是一个折叠行）。
      const measuredTops = new Map<number, number>();
      for (let i = 0; i < visibleRows.length; i++) {
        const row = visibleRows[i]!;
        if (!isTurnRow(row)) continue;
        measuredTops.set(row.id, base + offsets[i]! + (margins.get(row.id) === true ? 1 : 0));
      }
      // 遍历所有行（而非折叠窗口）：轨道必须覆盖整个
      // 对话——工具密集的会话把 300 行塞进少数
      // 轮次数量，仅窗口内轮次会让轨道显示“2-3 个节点”。
      // 折叠轮次携带 folded:true + top:-1；它们的顶部未知
      // 直到展开（它们都在视口上方，因此活动/向下
      // 基于已测量轮次不受影响；▲ 可能指向折叠的轮次——其
      // 点击走揭示路径，而非 scrollTo）。
      const turns: TimelineTurn[] = [];
      for (const row of rows) {
        if (!isTurnRow(row)) continue;
        let cached = previewCache.get(row.id);
        const imageCount = row.images?.length ?? 0;
        if (
          cached === undefined ||
          cached.len !== row.text.length ||
          cached.imageCount !== imageCount ||
          cached.lang !== lang
        ) {
          cached = {
            len: row.text.length,
            imageCount,
            lang,
            preview:
              row.text === '' && imageCount > 0
                ? t('transcript-image-message', { count: imageCount })
                : clipPreview(row.text),
          };
          previewCache.set(row.id, cached);
        }
        const textTop = measuredTops.get(row.id);
        if (textTop !== undefined) {
          turns.push({ id: row.id, top: textTop, preview: cached.preview });
        } else {
          turns.push({ id: row.id, top: -1, preview: cached.preview, folded: true });
        }
      }
      timelineMemoRef.current = { key: memoKey, turns };
    } else {
      cacheStats.timelineMemoHits++;
    }
    timelineTurns = timelineMemoRef.current!.turns;
    // (b) 逐帧目标扫描 — 纯粹基于……的整数比较
    // 记忆化列表；viewTop 是投影的（scrollTop + pending），因此
    // 边界跨越在滚轮突发期间注册，而不是一次排空
    // 晚一帧。downId 还要求 top ≤ maxScroll：
    // 渲染器在那里钳制 scrollTop，因此越过它的轮次永远无法拥有
    // 顶行，而命名它会让 ▼ 永远重复自己。
    const viewTop = scrollTop + pending;
    const maxScroll = Math.max(0, (scrollHandle?.getScrollHeight() ?? 0) - viewport);
    for (let i = 0; i < timelineTurns.length; i++) {
      const t = timelineTurns[i]!;
      if (t.folded === true) {
        // 折叠上方 ⇒ 严格位于视口上方：合法的 ▲ 目标。
        upTurnIndex = i;
        continue;
      }
      if (t.top <= viewTop) activeTurnIndex = i;
      if (t.top < viewTop) upTurnIndex = i;
      if (downTurnIndex === null && t.top > viewTop && t.top <= maxScroll) {
        downTurnIndex = i;
      }
    }
    if (timelineTurns.length > 0 && activeTurnIndex === null) activeTurnIndex = 0;
    if (activeTurnIndex !== null) {
      const active = timelineTurns[activeTurnIndex]!;
      if (active.folded === true || active.top < viewTop) pinnedTurnIndex = activeTurnIndex;
    }
  }
  const timeline: TimelineSnapshot = {
    turns: timelineTurns,
    activeId: activeTurnIndex === null ? null : timelineTurns[activeTurnIndex]!.id,
    pinnedId: pinnedTurnIndex === null ? null : timelineTurns[pinnedTurnIndex]!.id,
    upId: upTurnIndex === null ? null : timelineTurns[upTurnIndex]!.id,
    downId: downTurnIndex === null ? null : timelineTurns[downTurnIndex]!.id,
  };
  const lastTimelineReportRef = React.useRef<TimelineSnapshot | null>(null);
  React.useEffect(() => {
    // 值级去重，而非几何键级：memo key 固定到
    // heightsVersion，而增长的流式行在每次提交时都会递增它，
    // 因此按键固定的签名每次都会重新报告相同的快照
    // 长流的提交。每次报告都是派发到……的 setState
    // 来自此被动效果的 Chat；它在提交时作为待处理残留落地
    // 末尾，使提交保持脏状态并喂给 React 的嵌套更新
    // 计数器（连续 50 次脏提交 → 错误 #185，beta.3
    // 崩溃）。下方的 O(turns) 比较是整数/字符串引用
    // 仅比较——相对于 memo 的拼接字符串签名，这很廉价
    // 键被替换，并且它恰好在快照内容变化时触发。
    const prev = lastTimelineReportRef.current;
    if (
      prev !== null &&
      prev.activeId === timeline.activeId &&
      prev.pinnedId === timeline.pinnedId &&
      prev.upId === timeline.upId &&
      prev.downId === timeline.downId &&
      prev.turns.length === timeline.turns.length &&
      prev.turns.every((t, i) => {
        const n = timeline.turns[i]!;
        return t.id === n.id && t.top === n.top && t.folded === n.folded && t.preview === n.preview;
      })
    )
      return;
    lastTimelineReportRef.current = timeline;
    onTimeline?.(timeline);
  });

  // 滚动锚定，上方渲染时过程的提交半部分。
  // commit 之后：测量已挂载的行，从……推导内容空间基准
  // 首个已挂载行的 Yoga top，并将渲染时的 scrollTop 钳制到
  // 已挂载覆盖范围，使突发滚动永不显示空白间隔。
  React.useLayoutEffect(() => {
    let changed = false;
    for (let i = start; i < end; i++) {
      const row = visibleRows[i]!;
      const element = localRefs.current.get(row.id);
      if (element === undefined) continue;
      paintedOnceRef.current.add(row.id);
      const height = element.yogaNode?.getComputedHeight();
      if (height === undefined || height <= 0) continue;
      const cached = heightsRef.current.get(row.id);
      if (cached?.height === height) continue;
      if (cached === undefined) {
        if (heightsRef.current.size >= HEIGHTS_CACHE_MAX) {
          const oldest = heightsRef.current.keys().next().value;
          if (oldest !== undefined) heightsRef.current.delete(oldest);
        }
        heightsRef.current.set(row.id, { height, signature: rowSignature(row).slice() });
      } else {
        cached.height = height;
      }
      heightsVersionRef.current++;
      changed = true;
    }
    const firstMounted = visibleRows[start];
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- 运行时守卫：空的列表窗口
    const firstEl = firstMounted ? localRefs.current.get(firstMounted.id) : undefined;
    const top = firstEl?.yogaNode?.getComputedTop();
    if (top !== undefined) {
      const measured = top - (offsets[start] ?? 0);
      if (baseRef.current !== measured) {
        baseRef.current = measured;
        changed = true;
      }
    }
    if (scrollHandle) {
      // 新的边界也必须随前缀的真实高度移动：一个估算的
      // 否则 max 会把大于 overscan 的正向修正量钳掉。
      const mountedTop = top ?? base + topPad;
      const lastMounted = visibleRows[end - 1];
      const lastYoga = lastMounted ? localRefs.current.get(lastMounted.id)?.yogaNode : undefined;
      const mountedEnd =
        lastYoga === undefined
          ? base + mountedBottom
          : lastYoga.getComputedTop() + lastYoga.getComputedHeight();
      if (sticky || (start === 0 && end >= visibleRows.length)) {
        // Sticky 仍需要 MIN 钳制：第一次向上滚轮会打破粘性
        // 在 DOM 上（ScrollBox.scrollBy）比 React 早好几帧
        // 提交新的挂载窗口，其间的 drain 帧绘制
        // 未挂载间隔行作为空白带。钳制到当前
        // 已挂载顶部显示边缘内容，直到 React 追上——同样的
        // 与稳态滚动路径相同的行为。MAX 钳制保持
        // 禁用：粘性跟随会把 scrollTop 推到每一帧新的
        // maxScroll，陈旧的已挂载最大值会将其钳制掉。
        const min = start > 0 ? Math.max(0, mountedTop - viewport) : undefined;
        scrollHandle.setClampBounds(min, undefined);
      } else {
        // 没有顶部间隔项时，已挂载的头部必须在 Home 处仍可到达。
        const min = start > 0 ? Math.max(0, mountedTop - viewport) : 0;
        // 仅当未挂载内容仍位于窗口下方时才有上限钳制
        // （bottomPad 间隔）：它用于将绘制固定到已挂载边缘
        // 在超出 React 窗口重渲染速度的突发滚动期间。一旦
        // 尾部完全挂载（bottomPad 0）时就不存在未挂载间隙——
        // 估算的 `mountedBottom` 可能比真实 Yoga 少一行
        // 范围（引擎 flex-basis 缓存与最终子布局漂移，参见
        // render-node-to-output 的 scrollHeight 下限），以及估算钳制
        // 然后会在每次非粘性绘制时剔除最后一行 —
        // 滚走再滚回的尾部丢失。保持 max 开放；渲染器
        // 仍以该帧真实的 maxScroll 为上限。
        scrollHandle.setClampBounds(
          min,
          bottomPad <= 0 ? undefined : Math.max(min, mountedEnd - viewport),
        );
      }
      // 即使本次渲染保留了旧的高度估计，Yoga 也是新鲜的。
      // 在绘制前而非稍后的测量 tick 时细化预测，并且
      // 重新检查输入意图，以防滚动在渲染与提交之间移动。
      const anchorBase = baseRef.current ?? base;
      let anchoredTop = scrollHandle.getScrollTop();
      if (
        prevAnchor !== null &&
        prevAnchor.top <= prevAnchor.scrollTop &&
        visibleRows[prevAnchor.index]?.id === prevAnchor.id &&
        !scrollHandle.isSticky() &&
        scrollHandle.getPendingDelta() === 0 &&
        anchoredTop === prevAnchor.scrollTop
      ) {
        const measuredTop = localRefs.current.get(prevAnchor.id)?.yogaNode?.getComputedTop();
        const correction =
          measuredTop === undefined ? anchorCorrection : prevAnchor.top - measuredTop;
        if (correction !== 0) {
          scrollHandle.anchorBy(-correction);
          anchoredTop = scrollHandle.getScrollTop();
        }
      } else if (anchorCorrection !== 0) {
        changed = true;
      }
      // 在与修正相同的新鲜坐标中选取并记录。
      // 在刚读取之后记录旧偏移量会再次消耗该增量。
      let pick = start;
      let pickedTop = anchorBase + (offsets[start] ?? 0);
      for (let i = start; i < end; i++) {
        const row = visibleRows[i]!;
        const rowTop =
          localRefs.current.get(row.id)?.yogaNode?.getComputedTop() ??
          anchorBase + (offsets[i] ?? 0);
        if (i === start || rowTop <= anchoredTop) {
          pick = i;
          pickedTop = rowTop;
        }
        if (rowTop > anchoredTop) break;
      }
      const picked = visibleRows[pick];
      anchorRef.current =
        picked === undefined
          ? null
          : { id: picked.id, index: pick, top: pickedTop, scrollTop: anchoredTop };
    }
    if ((changed || growingStreamNeedsMeasure) && measureTimerRef.current === null) {
      // 布局修正可能级联影响许多行。让出到下一个
      // 宏任务，以免 React 将有效的收敛计为嵌套
      // 当流式/揭示提交已在进行中时的更新。
      measureTimerRef.current = setTimeout(() => {
        measureTimerRef.current = null;
        noteFrameCause('measure');
        setMeasureTick((t) => t + 1);
      }, 0);
    }
    // 历史绘制延续（主屏幕打开）：更多从未绘制的
    // 仍有批次——在宏任务队列上调度下一片，以便
    // 待处理的输入事件（滚轮、按键）在批次之间排空，应用
    // 在预设历史流式载入时保持可交互。0 超时是
    // 足够：每批的挂载+测量工作是有界的（约 2 个视口），
    // 不同于之前使主……饱和的单次提交全量挂载
    // 线程持续数秒。
    if (paintPendingRef.current && paintTimerRef.current === null) {
      paintTimerRef.current = setTimeout(() => {
        paintTimerRef.current = null;
        if (!paintPendingRef.current) return;
        noteFrameCause('measure');
        setMeasureTick((t) => t + 1);
      }, 0);
    }
  });

  // useCallback：该引用供给 MemoRow 的浅比较；一个新的
  // 每次渲染都创建闭包会破坏每一行的 memo。
  const setRowRef = React.useCallback(
    (rowId: number, el: DOMElement | null): void => {
      if (el) localRefs.current.set(rowId, el);
      else localRefs.current.delete(rowId);
      registerRowRef?.(rowId, el);
    },
    [registerRowRef],
  );

  return (
    <>
      {hasOlderOrFolded && <ClickableDivider title={t('load-earlier')} onClick={onLoadOlder} />}
      {!showAll && hiddenCount > 0 && (
        <ClickableDivider
          title={t('show-previous-messages', {
            n: hiddenCount,
            key: primaryComboString('showAll'),
          })}
          onClick={onToggleAll}
        />
      )}
      {topPad > 0 && <Box height={topPad} flexShrink={0} />}
      {visibleRows.slice(start, end).map((row) => {
        // 预遍历结果使窗口化行保持全量挂载
        // 间距；只有整个列表的第一行没有。
        const marginTopOnTurn = margins.get(row.id) === true;
        const tool = row.tool;
        const subagent = row.kind === 'subagent' ? row.subagent : undefined;
        const job = row.kind === 'job' ? row.job : undefined;
        const jobGroup = row.kind === 'job' ? row.jobGroup : undefined;
        const revealVersion =
          smoothStreaming &&
          row.kind === 'tool' &&
          row.fresh === true &&
          row.tool?.status === 'running' &&
          row.tool.resultView === undefined
            ? getRevealVersion()
            : 0;
        // 平滑揭示向 chunk 喂入的同一个扁平化文本 prop 喂入，
        // 并保持流式布局存活，直到显现追上
        // （在揭示中途稳定不得突变 — 一次性的非流式
        // 交付仍作为流绘制）。
        let displayText = row.text;
        let displayStreaming = row.streaming === true;
        if (row.kind === 'assistant' && smoothStreaming) {
          const stripped = assistantDisplayText(row);
          displayText = revealTextOf(
            scopeRevealKey(revealScope, transcriptRowIdentity(row)),
            stripped,
            {
              enabled: true,
              active: displayStreaming || row.fresh === true,
            },
          );
          displayStreaming = displayStreaming || displayText.length !== stripped.length;
        } else if (row.kind === 'assistant') {
          displayText = assistantDisplayText(row);
        } else if (row.kind === 'reasoning' && smoothStreaming) {
          displayText = revealTextOf(
            scopeRevealKey(revealScope, transcriptRowIdentity(row)),
            row.text,
            { enabled: true, active: displayStreaming },
          );
        }
        return (
          <MemoRow
            key={row.id}
            rowId={row.id}
            kind={row.kind}
            text={displayText}
            compactSummaryPreview={row.compactPreview}
            interruptBackend={row.interruptBackend}
            images={row.images}
            textFull={row.kind === 'reasoning' ? row.text : undefined}
            executionTarget={row.executionTarget}
            selectionAttached={row.selectionAttached}
            sender={teamSenderOf(row)}
            streaming={displayStreaming}
            thinkingOpen={row.thinkingOpen === true}
            durationMs={row.durationMs}
            reasoningTokens={row.reasoningTokens}
            time={row.time}
            marginTopOnTurn={marginTopOnTurn}
            isSelected={selectedId === row.id}
            isExpanded={expandedRows.has(row.id)}
            expanded={expanded}
            model={model}
            diffLayout={diffLayout}
            thinkingFold={thinkingFold}
            toolBackground={toolBackground}
            foldTerminalCommand={foldTerminalCommand}
            smoothStreaming={smoothStreaming}
            fresh={row.fresh === true}
            revealVersion={revealVersion}
            toolRevealOwner={tool === undefined ? undefined : transcriptRowIdentity(row)}
            activityFrames={activityFrames}
            background={rowBackground(row.id)}
            toolCallId={tool?.callId}
            toolName={tool?.name}
            toolArgsText={tool?.argsText}
            toolArgsFull={tool?.argsFull}
            toolStatus={tool?.status}
            toolResultText={tool?.resultText}
            toolResultFull={tool?.resultFull}
            toolErrorText={tool?.errorText}
            toolFootnote={failureHintRowId === row.id ? failureHint : undefined}
            toolCallView={tool?.callView}
            toolResultView={tool?.resultView}
            toolStartedAt={tool?.startedAt}
            toolDurationMs={tool?.durationMs}
            toolSourceFolded={row.folded === true}
            toolLiveOutput={tool?.liveOutput}
            toolLiveOutputDropped={tool?.liveOutputDropped}
            fullscreen={fullscreen}
            turnUsage={row.turnUsage}
            subagent={subagent}
            job={job}
            jobGroup={jobGroup}
            onToggleRow={onToggleRow}
            onToggleStreamView={onToggleStreamView}
            streamViewToggled={streamViewToggledRows.has(row.id)}
            onOpenSubagent={onOpenSubagent}
            onOpenSubagentView={onOpenSubagentView}
            onOpenJobs={onOpenJobs}
            onWatchJobOutput={onWatchJobOutput}
            onOpenFile={onOpenFile}
            onPreviewFile={onPreviewFile}
            sessionCwd={sessionCwd}
            onPreviewImage={onPreviewImage}
            suppressImageGraphics={suppressImageGraphics}
            setRowRef={setRowRef}
          />
        );
      })}
      {bottomPad > 0 && <Box height={bottomPad} flexShrink={0} />}
    </>
  );
}

// --- 逐行记忆化 ---------------------------------------------------
// channel.ts 原地修改行（`text += chunk`、`tool.status = ...`），
// 因此行对象标识永远无法检测更新。MemoRow 将每个
// 渲染字段展平为原始类型 props：React.memo 的默认浅比较
// 之后会将每次变更视为变化了的字符串/数字，而未改动的
// 行以 O(1) 比较相等，并完全跳过渲染 + reconciler diff。
// 在此之前，每个流式块都会重渲染每个已挂载行（约 30-40
// 位于虚拟化窗口内）并重新运行每行的 markdown 管线——
// 长会话卡顿的主要来源。
type MemoRowProps = {
  compactSummaryPreview?: string;
  rowId: number;
  kind: ChatRow['kind'];
  text: string;
  interruptBackend?: string;
  images: readonly TranscriptImage[] | undefined;
  /** 推理行：完整的未显现文本——实时三行预览
   *  滚动条跟随最新到达的内容（绝不跟随显现进度），而
   *  展开的正文显示 `text` 中已显现的切片。 */
  textFull?: string;
  executionTarget: string | undefined;
  /** IDE 选区指示器（用户行）：渲染在提示气泡上方。 */
  selectionAttached: ChatRow['selectionAttached'];
  sender: ChatRow['sender'];
  /** 用于指示器显示路径相对化的会话 cwd（T-FIX-01）。 */
  sessionCwd: string | undefined;
  streaming: boolean;
  thinkingOpen: boolean;
  durationMs: number | undefined;
  /** 仅计数推理行的估算思考 token 数。 */
  reasoningTokens: number | undefined;
  time: number | undefined;
  marginTopOnTurn: boolean;
  isSelected: boolean;
  isExpanded: boolean;
  expanded: boolean;
  model: string;
  /** Edit/Write 差异展示偏好（转发给工具卡片）。 */
  diffLayout: 'auto' | 'split' | 'unified';
  /** 平滑流式显示（转发给思考/工具渲染器）。 */
  smoothStreaming: boolean;
  /** 实时到达的行标志（驱动工具卡片显示参与）。 */
  fresh: boolean;
  /** 活动工具揭示的版本 tick；为 0 时已定型行保持 memo 化。 */
  revealVersion: number;
  toolRevealOwner?: object;
  thinkingFold: 'preview' | 'full';
  toolBackground: ToolBackground;
  /** 终端卡片的标题折叠（转发给工具卡片）。 */
  foldTerminalCommand: boolean;
  /** 工作活动预设名称；驱动子 agent 卡片的运行字形。 */
  activityFrames: string | undefined;
  background: 'messageActionsBackground' | undefined;
  // ToolRow，展平：通道会原地写入状态/结果字段，
  // 因此传入对象本身会让变更对 memo 不可见。
  toolCallId: string | undefined;
  toolName: string | undefined;
  toolArgsText: string | undefined;
  toolArgsFull: string | undefined;
  toolStatus: ToolRow['status'] | undefined;
  toolResultText: string | undefined;
  toolResultFull: string | undefined;
  toolErrorText: string | undefined;
  /** 轨迹脚注，最多出现在一行上（最新的失败）。 */
  toolFootnote: string | undefined;
  /** 展示视图是一次性设置的稳定引用（创建 / 落定），因此在
   *  原地变更模型下普通的引用比较仍然正确。 */
  toolCallView: ToolCallView | undefined;
  toolResultView: ToolResultView | undefined;
  toolStartedAt: number | undefined;
  toolDurationMs: number | undefined;
  /** 行级来源折叠（窗口上限丢弃了完整载荷）：展开的
   *  卡片会声明仅含预览，而不是把它冒充为完整文本。 */
  toolSourceFolded: boolean;
  /** 运行中调用的实时输出尾部（字符串：每个新 chunk 都是
   *  新值，因此只有该卡片的 memo 未命中）及其丢弃计数。 */
  toolLiveOutput: string | undefined;
  toolLiveOutputDropped: number | undefined;
  /** 全屏布局（运行中的卡片显示更多实时输出行）。 */
  fullscreen: boolean;
  /** 回合摘要负载（kind === 'turn-summary'）；在 turn.end 时创建的
   *  一次性不可变 ref，因此普通 ref 比较即可。 */
  turnUsage: TurnUsageSummary | undefined;
  // SubagentRow，稳定 ref（子代理生命周期事件更新 store，而非
  // 行 ref 本身，因此普通 ref 比较保持正确）。
  subagent: SubagentRow | undefined;
  // JobRow，更新约定与 SubagentRow 相同（每次任务提交时替换）。
  job: JobRow | undefined;
  /** 连续任务卡片组的分组装饰（见 JobGroupRow）。 */
  jobGroup: JobGroupRow | undefined;
  onToggleRow: (rowId: number) => void;
  /** 流式 reasoning 行在三行预览/全文间切换；落定行用 onToggleRow。 */
  onToggleStreamView: (rowId: number) => void;
  /** 是否反转该流式行的 thinkingFold 默认视图。 */
  streamViewToggled: boolean;
  onOpenSubagent: ((agentId: string) => void) | undefined;
  onOpenSubagentView: ((agentId: string, rowId: number) => void) | undefined;
  onOpenJobs: ((focusId?: string) => void) | undefined;
  onWatchJobOutput: ((id: string) => () => void) | undefined;
  onOpenFile: ((path: string) => void) | undefined;
  onPreviewFile: ((path: string) => void) | undefined;
  onPreviewImage: ((image: TranscriptImage) => void) | undefined;
  suppressImageGraphics: boolean;
  setRowRef: (rowId: number, el: DOMElement | null) => void;
};

/** 带鼠标悬停色调的“加载更早/显示上一条”分隔行——
 *  否则可点击性不可见（审计 C-04）。 */
function ClickableDivider({
  title,
  onClick,
}: {
  title: string;
  onClick?: () => void;
}): React.ReactNode {
  const [hovered, setHovered] = useState(false);
  return (
    <Box
      marginTop={1}
      onClick={onClick}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      backgroundColor={hovered ? 'userMessageBackgroundHover' : undefined}
    >
      <Divider title={title} />
    </Box>
  );
}

function TranscriptRow({
  rowId,
  kind,
  text,
  compactSummaryPreview,
  interruptBackend,
  images,
  textFull,
  executionTarget,
  selectionAttached,
  sender,
  sessionCwd,
  streaming,
  thinkingOpen,
  durationMs,
  reasoningTokens,
  time,
  marginTopOnTurn,
  isSelected,
  isExpanded,
  expanded,
  model,
  diffLayout,
  smoothStreaming,
  fresh,
  revealVersion,
  toolRevealOwner,
  thinkingFold,
  toolBackground,
  foldTerminalCommand,
  activityFrames,
  background,
  toolCallId,
  toolName,
  toolArgsText,
  toolArgsFull,
  toolStatus,
  toolResultText,
  toolResultFull,
  toolErrorText,
  toolFootnote,
  toolCallView,
  toolResultView,
  toolStartedAt,
  toolDurationMs,
  toolSourceFolded,
  toolLiveOutput,
  toolLiveOutputDropped,
  fullscreen,
  turnUsage,
  subagent,
  job,
  jobGroup,
  onToggleRow,
  onToggleStreamView,
  streamViewToggled,
  onOpenSubagent,
  onOpenSubagentView,
  onOpenJobs,
  onWatchJobOutput,
  onOpenFile,
  onPreviewFile,
  onPreviewImage,
  suppressImageGraphics,
  setRowRef,
}: MemoRowProps): React.ReactNode {
  const ref = React.useCallback(
    (el: DOMElement | null): void => {
      setRowRef(rowId, el);
    },
    [setRowRef, rowId],
  );
  // 可折叠行（工具卡/思考/compact 摘要）共用：点击切换展开，全宽行右侧
  // 空白（屏幕缓冲未写入单元格）不触发——点击空白想选字/拖拽时不再误触
  // 展开/收起（审计 C-03/cellIsBlank 零消费）。纯文本行（user/assistant）
  // 平时不可点：转录是阅读区（用户反馈），折叠语义留给带视觉指示的行——
  // 唯一例外是**被折叠的超长单行**：那时整行就是展开开关（见 foldClickable）。
  const foldOnClick = React.useCallback(
    (event: ClickEvent): void => {
      if (event.cellIsBlank) return;
      onToggleRow(rowId);
    },
    [onToggleRow, rowId],
  );
  // 当前回合仍展开的 reasoning 行：点击在三行预览/全文间切换。它反转
  // thinkingFold 的默认值，回合落定后语义自动回到 foldOnClick。
  const streamViewOnClick = React.useCallback(
    (event: ClickEvent): void => {
      if (event.cellIsBlank) return;
      onToggleStreamView(rowId);
    },
    [onToggleStreamView, rowId],
  );
  // 任务组：点击组头行折叠/展开整组（与工具卡的折叠同一套手势：行点击 =
  // expandedRows 切换，Ctrl+O 展开全部）。
  const toggleJobGroup = React.useCallback((): void => {
    onToggleRow(rowId);
  }, [onToggleRow, rowId]);
  // 子代理卡：点击打开详情场景（不是折叠）。
  const openSubagent = React.useCallback(() => {
    if (subagent !== undefined) onOpenSubagent?.(subagent.agentId);
  }, [onOpenSubagent, subagent]);
  // compact 摘要折叠行 hover 轻指示（∴ 提亮，不刷背景）。
  const [compactHovered, setCompactHovered] = useState(false);

  // 长单行在布局前被裁剪（utils/fold-long-lines.ts）：
  // 否则一次 300k 字符的粘贴或压缩 JS 行会换行成数千
  // 视觉行，而这种逐帧换行——而非行数——主导了
  // 帧。Ctrl+O（全局）和行点击（逐行，同一个 `expandedRows`
  // 手势消息选择模式使用）两者都会再次绘制原始文本。
  // 推理行被有意排除：它们的预览已经是固定的
  // 三行滚动条。工具卡片折叠在自己的标题/主体内
  // （AssistantToolUseMessage），其文本从不通过此 prop 传递。
  // `lang` 是依赖项，因为折叠标记是本地化的：某行
  // /lang 之后未变化的重新渲染不得保留先前的语言。
  const lang = getLang();
  const foldable = kind !== 'reasoning' && kind !== 'tool';
  const folded = React.useMemo(
    () => (foldable ? foldLongLines(text) : { text, hiddenChars: 0, foldedLines: 0 }),
    [foldable, text, lang],
  );
  const displayText = expanded || isExpanded ? text : folded.text;
  // 鼠标切换：只有 ACTUALLY 隐藏了内容的行才可点击（一个
  // 普通消息保持惰性，使普通点击和拖动选择继续
  // 在那里生效）。流式行也可点击——与
  // 工具卡片运行时的契约相同：点击会绘制完整的 ARRIVED 文本，并且
  // 展开持续增长它。
  const foldClickable = foldable && folded.hiddenChars > 0;

  switch (kind) {
    case 'user':
      return (
        <Box
          flexDirection="column"
          ref={ref}
          preferHyperlinks
          onClick={foldClickable ? foldOnClick : undefined}
        >
          {selectionAttached && (
            <Text dimColor>
              {'[] '}
              {t('selection-attached', {
                lines: selectionAttached.lines,
                count: selectionAttached.lines,
                path: displaySelectionPath(selectionAttached.path, sessionCwd),
              })}
            </Text>
          )}
          {text !== '' && sender !== undefined && (
            <TeamMessageBubble
              sender={sender}
              text={displayText}
              marginTopOnTurn={marginTopOnTurn}
              isSelected={isSelected}
            />
          )}
          {text !== '' && sender === undefined && (
            <UserPromptMessage
              text={displayText}
              marginTopOnTurn={marginTopOnTurn}
              isSelected={isSelected}
            />
          )}
          {images !== undefined && (
            <Box marginTop={text === '' && marginTopOnTurn ? 1 : 0}>
              <TranscriptImages
                images={images}
                onPreview={onPreviewImage}
                suppressGraphics={suppressImageGraphics}
              />
            </Box>
          )}
        </Box>
      );
    case 'assistant':
      return streaming ? (
        <Box
          alignItems="flex-start"
          flexDirection="row"
          marginTop={marginTopOnTurn ? 1 : 0}
          width="100%"
          backgroundColor={background}
          ref={ref}
          preferHyperlinks
          onClick={foldClickable ? foldOnClick : undefined}
        >
          <Box minWidth={2}>
            <Text color="text">{BLACK_CIRCLE}</Text>
          </Box>
          <Box flexDirection="column">
            {/* Narration was handled before reveal and measurement. */}
            <StreamingMarkdown>{displayText}</StreamingMarkdown>
            {images !== undefined && (
              <TranscriptImages
                images={images}
                indent={0}
                onPreview={onPreviewImage}
                suppressGraphics={suppressImageGraphics}
              />
            )}
          </Box>
        </Box>
      ) : (
        <Box
          width="100%"
          flexDirection="column"
          backgroundColor={background}
          ref={ref}
          preferHyperlinks
          onClick={foldClickable ? foldOnClick : undefined}
        >
          {expanded && (
            <Box flexDirection="row" justifyContent="flex-end" gap={1} marginTop={1}>
              <MessageMetadata timestamp={time} model={model} />
            </Box>
          )}
          <AssistantTextLeafRow
            text={displayText}
            marginTopOnTurn={marginTopOnTurn}
            isSelected={isSelected}
            isExpanded={isExpanded}
          />
          {images !== undefined && (
            <TranscriptImages
              images={images}
              onPreview={onPreviewImage}
              suppressGraphics={suppressImageGraphics}
            />
          )}
        </Box>
      );
    case 'reasoning': {
      // 该设置选择实时默认值；点击行会反转它。全局
      // 或逐行记录内容展开始终优先并显示完整文本。
      const turnOpen = streaming || thinkingOpen;
      const streamPreview =
        turnOpen &&
        !expanded &&
        !isExpanded &&
        (streamViewToggled ? thinkingFold === 'full' : thinkingFold === 'preview');
      return (
        <Box flexDirection="column" ref={ref}>
          <ThinkingLeafRow
            thinking={text}
            textFull={textFull}
            marginTopOnTurn={marginTopOnTurn}
            streaming={streaming}
            preview={streamPreview}
            // 已稳定的行保持稳定即折叠的默认行为，并通过
            // expandedRows/Ctrl+O 展开；当前轮次的行是预览或完整。
            verbose={isExpanded || expanded || (turnOpen && !streamPreview)}
            durationMs={durationMs}
            reasoningTokens={reasoningTokens}
            isSelected={isSelected}
            onClick={turnOpen ? streamViewOnClick : foldOnClick}
          />
        </Box>
      );
    }
    case 'tool': {
      if (
        toolCallId === undefined ||
        toolName === undefined ||
        toolArgsText === undefined ||
        toolStatus === undefined ||
        toolStartedAt === undefined
      ) {
        return null;
      }
      // 每次渲染时从扁平化 props 重建——廉价的对象字面量，
      // 且只有当 memo 放行时才会到达 AssistantToolUseMessage。
      const tool: ToolRow = {
        callId: toolCallId,
        name: toolName,
        argsText: toolArgsText,
        argsFull: toolArgsFull,
        status: toolStatus,
        resultText: toolResultText,
        resultFull: toolResultFull,
        errorText: toolErrorText,
        callView: toolCallView,
        resultView: toolResultView,
        startedAt: toolStartedAt,
        durationMs: toolDurationMs,
        ...(toolLiveOutput === undefined ? {} : { liveOutput: toolLiveOutput }),
        ...(toolLiveOutputDropped === undefined
          ? {}
          : { liveOutputDropped: toolLiveOutputDropped }),
      };
      return (
        <Box flexDirection="column" ref={ref}>
          <ToolLeafRow
            tool={tool}
            marginTopOnTurn={marginTopOnTurn}
            verbose={isExpanded || expanded}
            isSelected={isSelected}
            isExpanded={isExpanded}
            footnote={toolFootnote}
            diffLayout={diffLayout}
            toolBackground={toolBackground}
            smoothReveal={smoothStreaming}
            revealOwner={toolRevealOwner}
            fresh={fresh}
            revealVersion={revealVersion}
            foldTerminalCommand={foldTerminalCommand}
            onClick={foldOnClick}
            onOpenFile={onOpenFile}
            onPreviewFile={onPreviewFile}
            images={images}
            onPreviewImage={onPreviewImage}
            suppressImageGraphics={suppressImageGraphics}
            sourceFolded={toolSourceFolded}
            fullscreen={fullscreen}
          />
        </Box>
      );
    }
    case 'notice':
      return (
        <Box
          marginTop={1}
          ref={ref}
          preferHyperlinks
          onClick={foldClickable ? foldOnClick : undefined}
        >
          <Divider title={` ${displayText} `} />
        </Box>
      );
    case 'interrupt':
      return (
        <Box marginTop={1} ref={ref}>
          <TurnInterruptedRow backendLabel={interruptBackend} />
        </Box>
      );
    case 'turn-summary':
      // 轮次的收尾账本：安静的右对齐
      // 徽标——元数据不引导阅读流。没有上边距，它
      // 属于上面的块。width="100%" 才让 flex-end 意味着
      // 记录内容的右边距（自动宽度的行没有什么可推
      // 针对）。
      if (turnUsage === undefined) return null;
      return (
        <Box paddingLeft={2} width="100%" flexDirection="row" justifyContent="flex-end" ref={ref}>
          <TurnUsageRow usage={turnUsage} />
        </Box>
      );
    case 'local':
      // `!` 模式命令回显。
      return (
        <Box
          marginTop={1}
          backgroundColor={background}
          ref={ref}
          preferHyperlinks
          onClick={foldClickable ? foldOnClick : undefined}
        >
          <Text color="bashBorder">
            !{executionTarget ? ` [${executionTarget}]` : ''} {displayText}
          </Text>
        </Box>
      );
    case 'local-output':
      return (
        <Box
          paddingLeft={2}
          backgroundColor={background}
          ref={ref}
          preferHyperlinks
          onClick={foldClickable ? foldOnClick : undefined}
        >
          <Text dimColor>{displayText}</Text>
        </Box>
      );
    case 'compact':
      // 压缩后摘要默认为折叠的单行，带一个
      // 文本预览；Ctrl+O（全局）、消息选择 Enter 或点击
      // 揭示完整摘要。
      return (
        <Box
          marginTop={marginTopOnTurn ? 1 : 0}
          paddingLeft={2}
          backgroundColor={background}
          ref={ref}
          preferHyperlinks
          onClick={foldOnClick}
          onMouseEnter={() => setCompactHovered(true)}
          onMouseLeave={() => setCompactHovered(false)}
        >
          {expanded || isExpanded ? (
            <Text dimColor>{text}</Text>
          ) : (
            <Text dimColor italic color={compactHovered ? 'text' : undefined}>
              <Text color={compactHovered ? 'text' : undefined}>*</Text>{' '}
              {t('compact-summary-folded')} | {compactPreview(compactSummaryPreview ?? displayText)}{' '}
              {t('hint-expand-ctrl-o', { key: primaryComboString('transcript') })}
            </Text>
          )}
        </Box>
      );
    case 'subagent':
      if (!subagent) return null;
      return (
        <Box flexDirection="column" ref={ref}>
          <SubagentMessage
            subagent={subagent}
            marginTopOnTurn={marginTopOnTurn}
            activityFrames={activityFrames}
            isExpanded={isExpanded}
            onClick={openSubagent}
            onOpenView={
              onOpenSubagentView === undefined
                ? undefined
                : () => onOpenSubagentView(subagent.agentId, rowId)
            }
          />
        </Box>
      );
    case 'job': {
      if (!job) return null;
      // 分组连续段渲染为一个块：头部行携带摘要
      // 行，成员挂在共享轨道上，而折叠的运行只保留
      // 该摘要（其成员已在上游从窗口丢弃）。
      const groupHead = jobGroup !== undefined && jobGroup.head;
      return (
        <Box
          flexDirection="column"
          // 头部的块边距上移到组（摘要行
          // 正是将运行与其之前内容分开的东西）；下方卡片
          // 它绝不能添加第二个空行。
          marginTop={groupHead && marginTopOnTurn ? 1 : 0}
          ref={ref}
        >
          {groupHead && <JobGroupHeader group={jobGroup} onToggle={toggleJobGroup} />}
          {groupHead && jobGroup.folded ? null : (
            <JobCard
              job={job}
              expanded={isExpanded !== expanded}
              onToggle={toggleJobGroup}
              marginTopOnTurn={groupHead ? false : marginTopOnTurn}
              // 点击卡片会打开聚焦于该任务的 panel，而不是名册头部。
              onClick={onOpenJobs === undefined ? undefined : () => onOpenJobs(job.id)}
              onWatchOutput={onWatchJobOutput}
            />
          )}
        </Box>
      );
    }
  }
}

/** 折叠的紧凑摘要预览：空白压平，并以省略号
 *  截断，使折叠行绝不换行。`limit` 是终端单元格数，因此
 *  CJK 宽字符计双倍，且绝不在字形中间拆分。 */
function compactPreview(text: string, limit = 60): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return stringWidth(flat) <= limit ? flat : `${truncateToWidth(flat, limit - 3)}...`;
}

const MemoRow = React.memo(TranscriptRow);
