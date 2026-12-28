// UI/TUI/src/screens/StatusLine.tsx
import React from 'react';

import { t } from '../i18n';
import { stringWidth } from '../ink/string-width';
import type { Color } from '../ink/styles';
import { BLACK_CIRCLE, DOWN_ARROW, FIELD_SEPARATOR, UP_ARROW } from '../terminal-utils/figures';
import { formatTokens } from '../terminal-utils/format';
import {
  applyPluginFieldsOrder,
  DEFAULT_STATUS_BAR,
  formatCacheHitRate,
  formatCacheHitRateFor,
  formatContextUsage,
  normalizeStatusBar,
  resolveCacheScope,
  type StatusBarConfig,
} from '../tui-display-prefs';
import { Box, Text, useAnimationFrame, useTerminalSize, useTheme } from '../ui';
export { formatCacheHitRate } from '../tui-display-prefs';
import { formatGoalBudget } from '../channel/goal-command';
import {
  ActivityLine,
  type ActivityLineValue,
  contextPressurePct,
} from '../components/ActivityLine';
import { GoalStatusChip } from '../components/GoalTodoPanel';
import { formatClock } from '../trajectory/format';
import { type BackgroundJobState, formatJobDuration } from '../view/jobs';
import type {
  TuiStatusFieldEntry,
  TuiStatusFieldSlot,
  TuiStatusFieldTone,
} from '../view/status';

/** 为打桩通道提供的稳定回退：验证/复现装置用早于 jobs 字段的
 *  部分通道字面量渲染真实 Chat。 */
const NO_BACKGROUND_JOBS: readonly BackgroundJobState[] = [];
import type { TuiRuntime as Channel } from '../view/contracts/ui-policy';
/** 同上：partial channel 字面量可能早于 mainCost/subagentCost 字段（R4 兼容）。 */
/** 报告的会话费用：USD 为 `$0.0123`（不足一美元保留 4 位，
 *  一次会话常常只有几美分），其他货币为 `12.34 EUR`。 */
export function formatCostReport(report: {
  readonly currency: string;
  readonly amount: number;
}): string {
  const digits = report.amount < 1 ? 4 : 2;
  return report.currency === 'USD'
    ? `$${report.amount.toFixed(digits)}`
    : `${report.amount.toFixed(digits)} ${report.currency}`;
}

const NO_MAIN_COST: Channel['mainCost'] = {};
const NO_SUBAGENT_COST: Channel['subagentCost'] = [];
import { ContextBarView } from '../components/ContextBarView';
import { TooltipTarget } from '../components/Tooltip';
import { MiniWake } from '../components/trajectory/MiniWake';
import { homeDir } from '../lib/paths';
import { modeDisplayName } from '../session-modes';
import {
  compactWorkingDirectory,
  displayWorkingDirectory,
  formatProject,
} from '../sessions/format';
import { getTheme, isLightThemeActive } from '../theme';
import type { ContextOccupancy } from '../view/contracts/channel-view';
import type { WaveBand } from '../view/types';
import {
  attributeBarTokens,
  barSegments,
  channelContextOccupancy,
  contextBarBreakdown,
  contextBarSegmentColors,
  renderMiniContextBar,
  renderTpsGauge,
  renderTpsSparkline,
  speedColor,
  tpsStats,
  USED_SEGMENTS,
} from './status-metrics';

/**
 * 提示输入框下方的页脚：分段上下文进度条独占第一行，
 * 下面是状态行
 * （左组：model · tokens · think level · cache · tps
 * 仪表/迷你走势图；右组：git · cwd · title · 短会话 id，
 * 右对齐），最后是
 * 模式/提示行。页脚右侧显示最新的
 * 瞬态通知（错误为红色，警告为琥珀色）。
 *
 * 每个指标字段都支持悬停（全屏鼠标）：在字段上停留
 * 会把 ctx 读数换成迷你压力表，并把该字段的
 * 详细分解停放在空闲提示所在的补充行——
 * 页脚保持一行高，详情只是一瞥，不是布局
 * 变化。上下文条也是如此：它自身不带标签，
 * 因此悬停正是其颜色获得名称和数字的方式。
 */

/**
 * 极简 UI 的页脚配置。它忽略所有已保存的偏好（从头构建，
 * 而非 `normalizeStatusBar(channel.statusBar)`），并把
 * 装饰开关固定为关闭——共享默认值可以自由变化
 * （`contextBar` 于 2026-09 变为默认开启），极简 UI 不得跟随
 * 它们进入页脚。
 *
 * 指标字段刻意保留其 `DEFAULT_STATUS_BAR` 值：
 * 极简 UI 一直显示默认开启的指标（thinking / contextUsage /
 * cache / cost / goal）以及 model + cwd——这早于长行折叠
 * 和上下文条翻转，进一步裁剪它们是产品决策，
 * 而非回归修复。模块作用域：一个冻结对象，无每次渲染的
 * 分配。
 */
const MINIMAL_UI_STATUS_BAR: StatusBarConfig = Object.freeze({
  ...DEFAULT_STATUS_BAR,
  compact: true,
  model: true,
  cwd: true,
  contextBar: false,
  activity: false,
  trajectory: false,
  shortcutHint: false,
  // 即使从默认值开始也显式设置：插件文本绝不能
  // 跟随未来默认切换到最小 UI。
  pluginFields: false,
});

/** 稳定的空默认值，使没有插件字段的页脚不分配任何对象，
 *  并与此接缝存在之前完全一样拼入各组。 */
const NO_PLUGIN_FIELDS: readonly TuiStatusFieldEntry[] = Object.freeze([]);

/** 语义色调 → 主题颜色。页脚字段从不使用字面颜色；
 *  `dim` 是柔和的默认值，通过 `dimColor` 而非调色板键生效。 */
const FIELD_TONE_COLOR: Record<
  TuiStatusFieldTone,
  'professionalBlue' | 'success' | 'warning' | 'error' | undefined
> = {
  dim: undefined,
  accent: 'professionalBlue',
  success: 'success',
  warning: 'warning',
  error: 'error',
};

/** 以补充行明细响应悬停的页脚字段。
 *  上下文条报告单一的 `bar` 目标（见 ContextBarView）。 */
type BuiltinHoverTarget =
  | 'ctx'
  | 'mode'
  | 'effort'
  | 'cache'
  | 'tps'
  | 'tokens'
  | 'cost'
  | 'goal'
  | 'jobs'
  | 'model'
  | 'git'
  | 'sessionId'
  | 'cwd'
  | 'title'
  | 'bar';

/** 悬停 id 是开放集合：插件字段向内置项添加 `plugin:<key>`。 */
type HoverTarget = BuiltinHoverTarget | `plugin:${string}`;

/** 一个内联页脚字段：`node` 渲染在可收缩、可选
 *  悬停的 Box 内；`key` 同时作为其行中的 React key。 */
type FieldPart = {
  key: string;
  node: React.ReactNode;
  /** 当字段在悬停时显示详细读数时存在。 */
  id?: HoverTarget;
  /** 当字段自身文本可能被截断时存在：悬停弹出
   *  包含完整字符串的提示（例如右对齐组用完列时
   *  在词中间被截断的会话标题）。 */
  tooltip?: string;
  /** 点击目标（全屏鼠标）：后端模式分段打开
   *  /permission 选择器。 */
  onClick?: () => void;
  /** Flex 收缩权重；默认为 1。0 保护该行在压力下绝不能
   *  失去的字段（模型）；较长的 cwd 字段会比其他字段
   *  更早让出宽度。 */
  flexShrink?: number;
};

/**
 * 将字段部分渲染为由 Byline 分隔符（` · `）连接的
 * 同级可收缩 Box。每字段一个 Box 的布局使各个
 * 字段可悬停——单个 Text 内的 Byline 无法携带逐字段鼠标
 * 矩形——代价是在压力下各自截断每个字段，
 * 而不是截断连接字符串的尾部。
 */
function FieldLine({
  parts,
  hoverProps,
}: {
  parts: readonly FieldPart[];
  hoverProps: (id: HoverTarget) => {
    onMouseEnter: () => void;
    onMouseLeave: () => void;
  };
}): React.ReactNode {
  const visible = parts.filter(
    (part) => part.node !== null && part.node !== undefined && part.node !== false,
  );
  return (
    <>
      {visible.map((part, index) => (
        <React.Fragment key={part.key}>
          {index > 0 ? (
            <Text dimColor wrap="truncate">
              {FIELD_SEPARATOR}
            </Text>
          ) : null}
          <Box
            flexShrink={part.flexShrink ?? 1}
            {...(part.id === undefined ? {} : hoverProps(part.id))}
            {...(part.onClick === undefined ? {} : { onClick: part.onClick })}
          >
            {part.tooltip === undefined || part.tooltip === '' ? (
              <Text wrap="truncate">{part.node}</Text>
            ) : (
              <TooltipTarget content={part.tooltip}>
                <Text wrap="truncate">{part.node}</Text>
              </TooltipTarget>
            )}
          </Box>
        </React.Fragment>
      ))}
    </>
  );
}

/** 将一个宿主归一化的插件字段纳入 `FieldPart`。仅当插件声明了
 *  详情时才存在 id（因此也存在悬停提示）：
 *  悬停时无话可说的字段不得捕获指针。 */
function toFieldPart(field: TuiStatusFieldEntry): FieldPart {
  const id: `plugin:${string}` = `plugin:${field.key}`;
  const color = FIELD_TONE_COLOR[field.tone];
  return {
    key: id,
    ...(field.detail === undefined ? {} : { id }),
    ...(field.onClick === undefined ? {} : { onClick: field.onClick }),
    node:
      color === undefined ? (
        <Text dimColor>{field.text}</Text>
      ) : (
        <Text color={color}>{field.text}</Text>
      ),
  };
}

/** Working 进度条：固定 7 格轨道 + 两格光标（暗拖尾 + 亮头）左右往返。 */
const WORKING_BAR_SLOTS = 7;
const WORKING_BAR_STEP_MS = 100;

function workingBarPosition(time: number): number {
  const span = WORKING_BAR_SLOTS - 2;
  const cycle = span * 2;
  const step = Math.floor(time / WORKING_BAR_STEP_MS) % cycle;
  return step <= span ? step : cycle - step;
}

/** 底部提示行的 Working 指示器：仅在 working 时挂载，固定宽度不引起布局抖动。 */
function WorkingProgress({ escHint }: { escHint: string }): React.ReactNode {
  const [, time] = useAnimationFrame(WORKING_BAR_STEP_MS);
  const position = workingBarPosition(time);
  const cells: React.ReactNode[] = [];
  for (let index = 0; index < WORKING_BAR_SLOTS; index++) {
    if (index === position) {
      cells.push(
        <Text key={index} color="inactive" dimColor>
          █
        </Text>,
      );
    } else if (index === position + 1) {
      cells.push(
        <Text key={index} color="professionalBlue">
          █
        </Text>,
      );
    } else {
      cells.push(
        <Text key={index} color="inactive">
          ▏
        </Text>,
      );
    }
  }
  return (
    <Box flexDirection="row" gap={2} flexShrink={1} minWidth={0}>
      <Box flexDirection="row" flexShrink={0}>
        {cells}
      </Box>
      <Text color="inactiveShimmer" wrap="truncate">
        {t('statusline-working-label')}
      </Text>
      <Text color="inactiveShimmer" wrap="truncate">
        {escHint}
      </Text>
    </Box>
  );
}

/** 空闲提示按宽度渐进展示：? 快捷键 > / 命令 > # 引用 > @ 工作台；首项始终保留。 */
function idleShortcutHint(columns: number): string {
  const items = [
    t('statusline-hint-shortcuts'),
    t('statusline-hint-commands'),
    t('statusline-hint-mentions'),
    t('statusline-hint-workspaces'),
  ];
  let hint = items[0] ?? '';
  const budget = Math.max(0, columns - 4);
  for (const item of items.slice(1)) {
    const candidate = hint + FIELD_SEPARATOR + item;
    if (stringWidth(candidate) > budget) break;
    hint = candidate;
  }
  return hint;
}

export function StatusLine({
  channel,
  selectionActive = false,
  helpOpen = false,
  backendMode,
  modelPicker,
  effortPicker,
  wake,
  activity: projectedActivity,
  pluginFields,
}: {
  channel: Channel;
  selectionActive?: boolean;
  helpOpen?: boolean;
  /** 插件页脚字段（`tuiStatus.setField`），已由适配器
   *  规范化。它们以三个槽位加入现有的左/右组——
   *  `left-tail`（左组末尾）、`right-head`（右组开头）和
   *  `right-tail`（行的右边缘）。缺失/空时渲染的正是
   *  此接缝发现的页脚：无额外 Box、无间隙、无 flex 变化。 */
  pluginFields?: readonly TuiStatusFieldEntry[];
  /** 后端自身的权限模式（类型化 `modes` 能力）：
   *  `id` 是后端模式 id（default / acceptEdits / plan /
   *  bypassPermissions / dontAsk / auto …），`name` 是后端给出的
   *  标签，`onOpen` 打开与命令相同的 /permission 选择器。
   *  存在时：模式段始终显示——包括基础模式，因为用户
   *  要求看到当前权限级别——其颜色和文本均来自后端，
   *  绝不来自 MOSS 模式原子。
   *  它还会忽略 `statusBar.mode` 字段开关（见下方门禁：
   *  安全读数优先于装饰偏好）；它唯一让步的是
   *  极简 UI。不存在时（MOSS 或没有 modes 的后端）：
   *  渲染与下方的 modeMarked 规则逐字节一致。 */
  backendMode?: {
    readonly id: string;
    readonly name: string;
    readonly onOpen: () => void;
  };
  /** 模型段的点击目标：与命令打开的 /model 选择器
   *  相同。仅当后端提供模型目录时存在
   *  （backendCapabilities.models——MOSS 和 MOSS 后端都提供）；
   *  缺失 = 该段与之前渲染完全一致，其悬停详情
   *  保留纯路由读数，不含点击提示行。 */
  modelPicker?: {
    readonly onOpen: () => void;
  };
  /** think-level 片段与 /effort 的契约相同：仅当
   *  后端提供 effort 能力时才存在。悬停 id 随之携带
   *  ——该片段的整条详情行就是交互提示。 */
  effortPicker?: {
    readonly onOpen: () => void;
  };
  /** working-activity 插件为本会话发布的活动值。
   *  当组合提供它时，优先于通道自己的副本。 */
  activity?: ActivityLineValue;
  /**
   * 将会话投影到状态栏的少数几列上，以及
   * 会自动消失的按键提示。挂载的 MiniWake 拥有自己的动画时钟。
   *
   * 一条展示会话形态的条带，以静态标签无法做到的方式
   * 持续证明其占用空间的价值，并且它把失败信号放在位置中，
   * 而不是角落里的计数。在无头嵌入中缺省，因为那里没有
   * 任何东西会折叠事件日志。
   */
  wake?: {
    band: WaveBand;
    hint?: string;
    /** 该条带的点击目标：打开轨迹场景。 */
    onOpen?: () => void;
    /** 指针停留在条带上时显示的快捷键。 */
    hoverHint?: string;
  };
}) {
  const { columns } = useTerminalSize();
  const [themeName] = useTheme();
  const [hover, setHover] = React.useState<HoverTarget | null>(null);
  const hoverProps = React.useCallback(
    (id: HoverTarget) => ({
      onMouseEnter: () => setHover(id),
      // 受保护的离开：来自指针已离开字段的迟到离开事件必须
      // 不覆盖它所进入的字段。
      onMouseLeave: () => setHover((current) => (current === id ? null : current)),
    }),
    [],
  );

  const statusBar: StatusBarConfig = channel.minimalUi
    ? // 极简 UI 覆盖每个字段开关：仅 model + cwd，因此
      // 页脚永远不会增加装饰，无论已保存的偏好如何。
      MINIMAL_UI_STATUS_BAR
    : normalizeStatusBar(channel.statusBar);
  // 插件字段通过三道关卡：用户开关（在最小
  // UI）、用户的有序列表（空 = 无，`*` = 全部保持不变，groups =
  // 排序并重新分配槽位），以及它们自己的 `minColumns`。下面的一切
  // 将它们拼入内置项所用的相同分组，因此空情形
  // 空操作。
  const pluginFieldsVisible = statusBar.pluginFields && channel.minimalUi !== true;
  const visibleFields = pluginFieldsVisible
    ? applyPluginFieldsOrder(pluginFields ?? NO_PLUGIN_FIELDS, statusBar.pluginFieldsOrder).filter(
        (field) => columns >= field.minColumns,
      )
    : NO_PLUGIN_FIELDS;
  const inSlot = (slot: TuiStatusFieldSlot): FieldPart[] =>
    visibleFields.filter((field) => field.slot === slot).map(toFieldPart);
  // Provider 工作区在主机别名之外还暴露远程显示路径；
  // 只有本地目标的 cwd/displayCwd 值相同可折叠。
  const currentCwd = displayWorkingDirectory(channel);
  const displayCwd =
    channel.displayCwd === channel.cwd ? formatProject(currentCwd, homeDir()) : currentCwd;
  const usage = channel.lastUsage;
  // 本页脚中每个 ctx 界面背后只有一次占用率读取（字段、
  // 其悬停仪表、分段条、工作行的压力前缀）：
  // 当组合挂载时使用 MOSS 自己的 `contextPressure` 投影
  // token 计量器，否则用上次请求的计费样本。上方的 `usage` 仍是
  // 缓存/成本字段的来源——“上一次请求花费多少”以及“
  // 窗口现在有多满" 是不同的问题。
  const occupancy = channelContextOccupancy(channel);
  const contextUsed = occupancy?.usedTokens;
  const contextWindow = occupancy?.contextWindow;
  const contextParts: FieldPart[] = [];

  if (statusBar.thinking && channel.reasoningEffort !== undefined) {
    contextParts.push({
      key: 'effort',
      // 悬停 id 仅随点击目标携带：该段的整个
      // 详情行本身就是提示（level + /effort），因此承诺它
      // 背后没有选择器的话就是假的。
      ...(effortPicker === undefined
        ? {}
        : { id: 'effort' as const, onClick: effortPicker.onOpen }),
      node: <Text color="inactiveShimmer">{channel.reasoningEffort}</Text>,
    });
  }
  const modeNeedsExplicitMarker =
    channel.mode.plan === true ||
    channel.mode.sandbox === 'danger-full-access' ||
    channel.mode.approval === 'never';
  const modeMarked = channel.modeIndex > 0 || modeNeedsExplicitMarker;
  // 后端原生权限模式是 SAFETY 读数（bypassPermissions
  // = 每个确认都已关闭），因此该段优先级高于
  // `statusBar.mode` 字段开关：只要后端报告了……就显示
  // 模式，即使在默认 `mode: false` 下。唯一不能盖过它的
  // 是最小 UI（`minimalUi === true` 将页脚固定为 model + cwd——
  // 用户显式选择不得被替换）。没有后端模式时
  // (MOSS) 该规则保持与之前字节完全相同：`statusBar.mode` AND
  // modeMarked.
  if (backendMode === undefined ? statusBar.mode && modeMarked : channel.minimalUi !== true) {
    // 后端模式携带自己的颜色规则——两个破坏性 id
    // 警告，plan 保留自己的颜色，其他所有（未标记的基础
    // 包括 mode）以弱化样式渲染；MOSS 原子从不渗入。没有
    // 后端模式下 MOSS 规则成立：任何……都使用警告色
    // 需要显式标记，plan 保留自己的标记。
    const modeColour =
      backendMode === undefined
        ? channel.mode.plan === true
          ? 'planMode'
          : modeMarked
            ? 'warning'
            : 'inactiveShimmer'
        : backendMode.id === 'bypassPermissions' || backendMode.id === 'dontAsk'
          ? 'warning'
          : backendMode.id === 'plan'
            ? 'planMode'
            : 'inactiveShimmer';
    contextParts.push({
      key: 'mode',
      ...(backendMode === undefined ? {} : { id: 'mode' as const, onClick: backendMode.onOpen }),
      node: (
        <Text color={modeColour}>
          {backendMode === undefined ? modeDisplayName(channel.mode) : backendMode.name}
        </Text>
      ),
    });
  }

  const formattedContext = statusBar.contextUsage
    ? formatContextUsage(contextUsed, contextWindow, statusBar.compact)
    : undefined;
  // ctx 字段的两副面孔：空闲读数，以及悬停状态——一个
  // 原地压力条（用户喜欢的 "文本变成条" 变形）。
  //
  // 构造上宽度稳定：空闲可变部分是
  // `P + " (" + C + ")"`（任意顺序；P = 百分比文本，C = 计数）——
  // len(P)+len(C)+3 个单元格。悬停变体是 `▕+bar+▏ + " " + P`——
  // 3+barLen+len(P) 个单元格。取 barLen = len(C) 使它们相等，因此
  // morph 会原地交换字形，且没有同级字段、分隔符或
  // 右对齐组移动一个单元格（第一次尝试使用了固定
  // 10 格仪表，导致整行跳动）。
  const ctxParts = (() => {
    if (formattedContext === undefined) return undefined;
    const open = formattedContext.indexOf(' (');
    if (open < 0) return undefined;
    const first = formattedContext.slice(0, open);
    const second = formattedContext.slice(open + 2, -1);
    if (first.endsWith('%')) return { percent: first, counts: second };
    if (second.endsWith('%')) return { percent: second, counts: first };
    return undefined;
  })();
  const ctxHoverBarWidth = ctxParts?.counts.length ?? 0;
  const ctxNode =
    formattedContext === undefined ? undefined : hover === 'ctx' &&
      ctxParts !== undefined &&
      ctxHoverBarWidth > 0 &&
      contextUsed !== undefined &&
      contextWindow !== undefined ? (
      <Text color="inactiveShimmer">
        <Text dimColor>ctx </Text>
        {renderMiniContextBar(contextUsed, contextWindow, ctxHoverBarWidth)} {ctxParts.percent}
      </Text>
    ) : (
      <Text color="inactiveShimmer">
        <Text dimColor>ctx </Text>
        {formattedContext}
      </Text>
    );
  if (statusBar.cache) {
    // 在扣除边距和面板之后，按可用内容宽度解析。
    const cacheRate = formatCacheHitRateFor(
      resolveCacheScope(statusBar.cacheScope, columns),
      usage,
      channel.tokens,
    );
    if (cacheRate !== undefined) {
      contextParts.push({
        key: 'cache',
        id: 'cache',
        node: (
          <Text color="inactiveShimmer">
            <Text dimColor>{t('status-cache-label')}</Text>
            {cacheRate}
          </Text>
        ),
      });
    }
  }

  let tpsPart: FieldPart | undefined;
  // `tps > 0` 且必须是有限数：0/NaN 只会在 idle 时留下一个只画 " t/s" 的空
  // 字段（状态行上出现「· · t/s」的双分隔就是它），不携带任何信息。
  if (
    statusBar.tps &&
    channel.tps !== undefined &&
    Number.isFinite(channel.tps) &&
    channel.tps > 0
  ) {
    if (channel.working && channel.tpsSamples.length === 0) {
      tpsPart = {
        key: 'tps',
        id: 'tps',
        node: (
          <Text>
            {renderTpsGauge(channel.tps, channel.tps)}{' '}
            <Text dimColor>{Math.round(channel.tps)} tps</Text>
          </Text>
        ),
      };
    } else if (channel.tpsSamples.length > 0) {
      const peak = Math.max(...channel.tpsSamples.map((sample) => sample.tps), channel.tps);
      tpsPart = {
        key: 'tps',
        id: 'tps',
        node: (
          <Text>
            {channel.working
              ? renderTpsGauge(channel.tps, peak)
              : renderTpsSparkline(channel.tpsSamples)}{' '}
            {speedColor(channel.tps, `${Math.round(channel.tps)}`)} tps
          </Text>
        ),
      };
    } else {
      tpsPart = {
        key: 'tps',
        id: 'tps',
        node: <Text dimColor>{Math.round(channel.tps)} t/s</Text>,
      };
    }
  }

  const selectionBadge = formatSelectionBadge(channel.selection);
  // 短 id 命名后端自己的会话，id `--resume`
  // 采用。MOSS 会话的 id 即其 agent id；桩通道
  // 没有会话 ref 时回退到 agent id。
  const sessionShortId = channel.sessionRef?.sessionId ?? channel.agentId;
  // 后台任务芯片（ctx.jobs；/jobs）：运行中/停止中的实时计数
  // 任务，仅在非零时显示——静默的零不是信息。
  // 不受偏好设置门控：它像 goal 一样是瞬时情境状态
  // chip，而不是 chrome。悬停会列出运行中的作业及其耗时。
  // 标记是 ●，不是 ⚙（U+2699 是 EA 歧义的：ink 测量为 1 格，CJK
  // 终端字体绘制 2 → 计数会与字形重叠）。
  const liveJobs = (channel.backgroundJobs ?? NO_BACKGROUND_JOBS).filter(
    (job) => job.status === 'running' || job.status === 'stopping',
  );
  const jobsPart: FieldPart | undefined =
    liveJobs.length === 0
      ? undefined
      : {
          key: 'jobs',
          id: 'jobs',
          node: (
            <Text color="toolDotTask">
              {BLACK_CIRCLE} {liveJobs.length}
            </Text>
          ),
        };
  // 占位符的后端仍在打开：提前说明，以便
  // 在 MOSS 同步加载之前绘制的帧不是静默帧。
  const startingPart: FieldPart | undefined =
    channel.ready === false && channel.startupFailure === undefined
      ? {
          key: 'starting',
          node: (
            <Text color="warning">
              {t('status-starting', {
                backend: channel.backendCapabilities?.backendLabel ?? 'MOSS',
              })}
            </Text>
          ),
        }
      : undefined;
  const builtinLeft: FieldPart[] = [
    ...(startingPart !== undefined ? [startingPart] : []),
    ...(statusBar.model
      ? [
          {
            key: 'model',
            id: 'model' as const,
            flexShrink: 0,
            ...(modelPicker === undefined ? {} : { onClick: modelPicker.onOpen }),
            node: <Text color="inactiveShimmer">{channel.modelDisplay ?? channel.model}</Text>,
          },
        ]
      : []),
    ...(tpsPart !== undefined ? [tpsPart] : []),
    ...(jobsPart !== undefined ? [jobsPart] : []),
    ...contextParts,
    // 输入/输出 tokens（与 WebUI StatsBar 同口径）：输入 = 本次请求的
    // prompt（未命中缓存 + 命中缓存两段之和），输出 = completion。
    // 还没有任何 usage 时不画 `0→0`——那只是个占位噪声。
    ...(statusBar.tokens &&
    channel.tokens.input + channel.tokens.output + channel.tokens.cacheRead > 0
      ? [
          {
            key: 'tokens',
            id: 'tokens' as const,
            node: (
              <Text color="inactiveShimmer">
                {UP_ARROW}
                {formatTokens(channel.tokens.input + channel.tokens.cacheRead)} {DOWN_ARROW}
                {formatTokens(channel.tokens.output)}
              </Text>
            ),
          },
        ]
      : []),
    // 估计的会话花费（≈¥）：仅适用于MOSS 提供商。
    // 一旦有已定价金额或至少一个未定价 token 就可见（一个
    // 全新且完全定价的零会话会继续把 ¥0.00 当作噪声隐藏；未定价
    // usage still needs the 未计价 marker). The estimate merges the main
    // 会话（按模型）与子代理自身持久用量，因此委派
    // work no longer silently undercounts. The trailing 峰/谷 marker shows
    // 当前计费窗口；total>0 的形态不变。悬停显示
    // 细分项。
    // 报告自身会话成本的后端（后端自报费用）
    // 优先于本地 MOSS 估算：报告的数字就是账单。
    ...(statusBar.cost && channel.costReport !== undefined
      ? [
          {
            key: 'cost',
            id: 'cost' as const,
            node: (
              <Text color="inactiveShimmer">
                {channel.costReport.source === 'estimate' ? t('status-cost-label') : ''}
                {formatCostReport(channel.costReport)}
              </Text>
            ),
          },
        ]
      : []),
  ];

  const builtinRight: FieldPart[] = [
    // 实时 IDE 选区徽标优先：它跟踪用户在编辑器内的手势，
    // 页脚中最新的信号（T-FIX-02）。没有 IDE 时不出现——
    // 无占位符，与官方 MOSS 页脚一致。
    ...(selectionBadge !== undefined
      ? [
          {
            key: 'ideSelection',
            node: (
              <Text color="ide" wrap="truncate">
                {selectionBadge}
              </Text>
            ),
          },
        ]
      : []),
    // Goal 芯片优先：会话级状态高于仓库/位置细节。
    ...(statusBar.goal && channel.goal !== undefined
      ? [
          {
            key: 'goal',
            id: 'goal' as const,
            node: <GoalStatusChip goal={channel.goal} minimal={channel.minimalUi} />,
          },
        ]
      : []),
    ...(statusBar.gitBranch && channel.gitBranch
      ? [
          {
            key: 'git',
            id: 'git' as const,
            node: <Text color="professionalBlue">{channel.gitBranch}</Text>,
          },
        ]
      : []),
    ...(statusBar.cwd
      ? [
          {
            key: 'cwd',
            id: 'cwd' as const,
            flexShrink: 2,
            node: (
              <Text color="inactiveShimmer">
                {statusBar.compact ? compactCwd(channel, displayCwd) : displayCwd}
              </Text>
            ),
          },
        ]
      : []),
    ...(statusBar.sessionTitle && channel.sessionTitle
      ? [
          {
            key: 'title',
            id: 'title' as const,
            // 当右对齐组使标题在单词中间截断时
            // 溢出；工具提示携带完整字符串。
            tooltip: channel.sessionTitle,
            node: <Text dimColor>{channel.sessionTitle}</Text>,
          },
        ]
      : []),
    // 短 id 放最后：来源标签跟在其所标识的内容之后，而
    // 8 字符形式是会话日志文件名的开头，因此一个
    // 截断的渲染仍为 --resume 指出正确的日志。
    ...(statusBar.sessionId && sessionShortId
      ? [
          {
            key: 'sessionId',
            id: 'sessionId' as const,
            node: <Text dimColor>{`#${sessionShortId.slice(0, 8)}`}</Text>,
          },
        ]
      : []),
  ];

  // 插件字段按槽位加入内建分组——不新增第三组，不新增
  // Box。`left-tail` 和 `right-head` 不移动任何宿主单元格；`right-tail`
  // 会把右侧组向左推，这是该槽位明确的代价。
  const leftFields: FieldPart[] = [...builtinLeft, ...inSlot('left-tail')];
  const rightFields: FieldPart[] = [
    ...inSlot('right-head'),
    ...builtinRight,
    ...inSlot('right-tail'),
  ];

  const hint = selectionActive
    ? t('statusline-hint-select')
    : channel.working
      ? // 已请求但尚未收敛的中断："esc to
        // interrupt" 会承诺一个该通道按约定忽略的动作
        // （且卡住的轮次可能永远保持此状态）。说明该状态
        // 取而代之，因此该键永远不会显得失效。
        t(channel.cancelPending ? 'statusline-hint-interrupting' : 'statusline-hint-working')
      : statusBar.shortcutHint && !helpOpen
        ? idleShortcutHint(columns)
        : '';
  const activity = projectedActivity;
  const showActivity =
    statusBar.activity &&
    !channel.working &&
    activity !== undefined &&
    activity.line !== '' &&
    activity.phase !== 'idle';
  const showTrajectory = statusBar.trajectory && wake !== undefined;

  // 下面的根 Box 在 width={columns} 内绘制 paddingX={1}，因此
  // 内容区域宽 `columns - 2` 个单元格——用相同的
  // 算术或它的右边缘比状态行的……短 2 列
  // （v0.8.0 的 paddingX 2→1 收紧使旧的 `columns - 4` 过期了）。
  const barWidth = columns - 2;
  // 空段的深色兜底：MOSS 档冷灰、MOSS 档暖墨（品牌档见 branding.ts）。
  // 明暗问色板而不是比主题名：浅色主题不一定叫 `light`（pink-day、用户/插件
  // 色板也可以是浅色），只有真彩/ANSI 的深色默认档才需要显式的 free 段色。
  const barColors: { freeFill: Color; freeText: Color } | undefined = isLightThemeActive(themeName)
    ? undefined
    : { freeFill: '#2E3440', freeText: '#8D95A6' };
  const barVisible =
    statusBar.contextBar &&
    channel.contextBarEnabled &&
    barWidth >= 14 &&
    contextUsed !== undefined &&
    contextWindow !== undefined;

  // 悬停字段的补充行读数：替换空闲
  // 提示（绝不是活动行），当指针停留在字段上时。
  const detail = buildHoverDetail(
    hover,
    visibleFields,
    channel,
    occupancy,
    usage,
    columns,
    barColors,
    backendMode,
    modelPicker,
    contextBarSegmentColors(getTheme(themeName)),
  );
  const trailer: React.ReactNode =
    detail !== null ? detail : hint !== '' ? <Text color="inactiveShimmer">{hint}</Text> : null;
  // Working 时底部提示行左对齐显示进度条 + Working + Esc 提示；空闲/选择态/
  // hover 明细保持原有布局与优先级。
  const showWorkingProgress = channel.working && !selectionActive && detail === null;
  const workingEscHint = t(
    channel.cancelPending ? 'statusline-hint-interrupting' : 'statusline-hint-working',
  );
  const compactFields = [...leftFields, ...rightFields];
  const fullLeftFields = [
    ...leftFields,
    ...(ctxNode !== undefined ? [{ key: 'context', id: 'ctx' as const, node: ctxNode }] : []),
  ];
  const hasStatusFields = compactFields.length > 0 || ctxNode !== undefined;
  // 只要页脚带有可悬停装饰就会挂载——空闲时它可能位于
  // 空白。最小 UI 保留旧契约：无悬停详情，该行
  // 仅为真实内容出现（其默认值从不产生）。
  const showSupplementalRow =
    (!channel.minimalUi && (hasStatusFields || barVisible)) ||
    showActivity ||
    showTrajectory ||
    hint !== '';

  return (
    // 宽度固定到终端而非继承：`width="100%"`
    // 按*父节点*的宽度解析，而它所在的底部装饰
    // 通过交叉轴拉伸确定尺寸，而不是确定值。当那
    // 解析返回不定时，该列回落到内容宽度——该
    // 上下文条（按 `columns` 确定大小的字符串）仍横跨终端
    // 而它下方的两个 flex 行会提前停止，截断会话
    // 标题在词中断开，并使右对齐的 wake 滞留在行中。
    // 从该条已使用的同一来源获取宽度，使
    // 三行通过构造保持一致。verify-trace-scene 的 D 部分遍历
    // 宽度阶梯，并断言 wake 在每个宽度都到达右边距。
    <Box paddingX={1} width={columns} flexShrink={0}>
      <Box flexDirection="column" width="100%">
        {/* Row 1: segmented context bar, its own line, first (the bar sits directly under the transcript). Rendered
            as per-segment Boxes so the fill can react to the pointer; the bar
            carries no labels — hovering it parks the breakdown of every
            content type on the supplemental row. */}
        {barVisible ? (
          <ContextBarView
            segments={channel.contextSegments}
            breakdown={channel.contextBreakdown}
            usedTokens={contextUsed ?? 0}
            contextWindow={contextWindow ?? 0}
            width={barWidth}
            colors={barColors}
            onHover={(hovered) =>
              setHover((current) => (hovered ? 'bar' : current === 'bar' ? null : current))
            }
          />
        ) : null}
        {/* Row 2: optional status fields — every field is independently gated. */}
        {hasStatusFields ? (
          statusBar.compact ? (
            <Box flexDirection="row" justifyContent="space-between" gap={2}>
              <Box flexGrow={1} flexShrink={1} flexDirection="row" overflow="hidden">
                <FieldLine parts={compactFields} hoverProps={hoverProps} />
              </Box>
              {ctxNode !== undefined ? (
                <Box flexShrink={0} {...hoverProps('ctx')}>
                  <Text wrap="truncate">{ctxNode}</Text>
                </Box>
              ) : null}
            </Box>
          ) : (
            <Box flexDirection="row" justifyContent="space-between" gap={2}>
              <Box flexGrow={1} flexShrink={1} flexDirection="row" overflow="hidden">
                <FieldLine parts={fullLeftFields} hoverProps={hoverProps} />
              </Box>
              <Box justifyContent="flex-end" flexShrink={2} flexDirection="row" overflow="hidden">
                <FieldLine parts={rightFields} hoverProps={hoverProps} />
              </Box>
            </Box>
          )
        ) : null}
        {/* Row 3: one stable hint/activity/detail area plus an optional
            wake. Permanently mounted at a fixed height — hover swaps what it
            says, never whether it exists or how tall it is. */}
        {showSupplementalRow ? (
          <Box
            height={1}
            overflow="hidden"
            flexDirection="row"
            justifyContent="space-between"
            gap={2}
          >
            <Box
              flexDirection="row"
              flexGrow={1}
              justifyContent={
                showActivity
                  ? trailer !== null
                    ? 'space-between'
                    : 'flex-start'
                  : showWorkingProgress
                    ? 'flex-start'
                    : 'flex-end'
              }
              gap={2}
            >
              {showActivity && activity !== undefined ? (
                <ActivityLine
                  activity={activity}
                  activityFrames={channel.activityFrames}
                  warnPct={contextPressurePct(occupancy)}
                  warnDanger={(contextPressurePct(occupancy) ?? 0) >= 95}
                />
              ) : showWorkingProgress ? (
                <WorkingProgress escHint={workingEscHint} />
              ) : (
                trailer
              )}
              {showActivity ? trailer : null}
            </Box>
            {showTrajectory && wake !== undefined ? (
              <MiniWake
                band={wake.band}
                hint={wake.hint}
                working={channel.working}
                onOpen={wake.onOpen}
                hoverHint={wake.hoverHint}
              />
            ) : null}
          </Box>
        ) : null}
      </Box>
    </Box>
  );
}

type UsageSnapshot = {
  input: number;
  cacheRead: number;
  cacheWrite: number;
  /** 采样挂钟时间（产生消息的事件时间）。 */
  at: number;
};

/**
 * 悬停页脚字段时的补充行读数。技术性标签
 * token（ctx、free、read、sys……）与页脚字段本身一样保持
 * 不本地化；句子则通过 t()。没有悬停内容时返回 null
 * （或悬停超出了其数据生命周期，字段门控使这种
 * 情况几乎不可能发生）。
 */
/** 后端报告的订阅窗口，格式如 `5h 68% · 7d 87%`。 */
function formatRateLimit(rateLimit: Channel['rateLimit']): string | undefined {
  const windows = rateLimit?.windows ?? [];
  if (windows.length === 0) return undefined;
  const label = (name: string): string =>
    name === 'five_hour'
      ? t('status-rate-limit-five-hour')
      : name === 'seven_day'
        ? t('status-rate-limit-seven-day')
        : name;
  return windows
    .map((window) => `${label(window.name)} ${Math.round(window.utilization * 100)}%`)
    .join(' | ');
}

function buildHoverDetail(
  hover: HoverTarget | null,
  fields: readonly TuiStatusFieldEntry[],
  channel: Channel,
  occupancy: ContextOccupancy | undefined,
  usage: UsageSnapshot | undefined,
  columns: number,
  barColors: { freeFill: Color; freeText: Color } | undefined,
  backendMode: { readonly name: string } | undefined,
  modelPicker: { readonly onOpen: () => void } | undefined,
  usedColors: readonly Color[],
): React.ReactNode | null {
  if (hover === null) return null;
  // 插件字段优先：其详情是宿主净化后的原样文本。一个字段
  // 在悬停中途消失的（已释放、重新加载、被过滤掉）只是不
  // 找到并穿透为 null——空闲提示也以同样方式返回
  // 内置项使用的受保护离开规则。
  if (hover.startsWith('plugin:')) {
    const field = fields.find((candidate) => `plugin:${candidate.key}` === hover);
    return field?.detail === undefined ? null : <Text color="inactiveShimmer">{field.detail}</Text>;
  }
  const contextUsed = occupancy?.usedTokens;
  // 悬停界面报告与上方字段/条相同的占用率；
  // 下方的 'model' chip 保持为纯路由容量读数。
  const window = occupancy?.contextWindow;
  const dim = (label: string): React.ReactNode => <Text dimColor>{label}</Text>;

  if (hover === 'bar') {
    if (window === undefined || window <= 0 || contextUsed === undefined) return null;
    // 该条的无文本设计在此发挥作用：这一行就是它的图例，因此
    // 每个条目以与其名称相同颜色的标签开头，数字
    // 是上方填充所依据的份额——归属于
    // 占用情况，因此五个条目加上 `free` 构成整个窗口。
    const { entries, separator } = contextBarBreakdown(
      attributeBarTokens(
        barSegments(channel.contextSegments, channel.contextBreakdown),
        contextUsed,
      ),
      contextUsed,
      window,
      columns,
      { used: usedColors, freeFill: barColors?.freeFill },
    );
    if (entries.length === 0) return null;
    return (
      <Text wrap="truncate">
        {entries.map((entry, index) => (
          <React.Fragment key={entry.key}>
            {index > 0 ? dim(separator) : null}
            <Text backgroundColor={entry.color}> </Text>
            {entry.label}
          </React.Fragment>
        ))}
      </Text>
    );
  }

  switch (hover) {
    case 'ctx': {
      if (contextUsed === undefined || window === undefined || window <= 0) return null;
      const free = Math.max(0, window - contextUsed);
      // ctx 询问的悬停收益：百分比 + 计数 + 空闲，然后
      // 分段明细作为可截断的尾部（没有进度条——该行的
      // 原地变形和上方的分段条已携带仪表）。
      // 匹配进度条的归属份额，包括其已测量使用量
      // 当无法归因任何内容类别时的回退。
      const sizes = attributeBarTokens(
        barSegments(channel.contextSegments, channel.contextBreakdown),
        contextUsed,
      );
      const hasComposition = USED_SEGMENTS.some((segment) => sizes[segment.key] > 0);
      const segments = hasComposition
        ? USED_SEGMENTS.map(
            (segment) => `${segment.labels[1] ?? segment.key} ${formatTokens(sizes[segment.key])}`,
          ).join(' | ')
        : `${t('context-bar-used')} ${formatTokens(contextUsed)}`;
      return (
        <Text wrap="truncate">
          {((contextUsed / window) * 100).toFixed(1)}% | {formatTokens(contextUsed)}/
          {formatTokens(window)} | {dim('free ')}
          {formatTokens(free)}
          {' | '}
          {segments}
        </Text>
      );
    }
    case 'mode': {
      // 只有模式段携带悬停 id（其点击目标）；
      // 详情在询问时说明字段和可操作提示。
      // 后端拥有的模式会自行命名（MOSS 规范只会显示
      // 此处 MOSS 循环自己的标签）。
      return (
        <Text wrap="truncate">
          {dim('mode ')}
          {backendMode?.name ?? modeDisplayName(channel.mode)} | {t('status-detail-mode')}
        </Text>
      );
    }
    case 'effort': {
      // 思考级别段的整条详情行就是可操作提示（
      // 悬停 id 随点击目标一起传递——见上方字段），因此
      // 没有选择器在其后时，此情况不可达。
      return (
        <Text wrap="truncate">
          {dim('effort ')}
          {channel.reasoningEffort} | {t('status-detail-effort')}
        </Text>
      );
    }
    case 'cache': {
      const rate = formatCacheHitRate(usage);
      const session = channel.tokens;
      const sessionRate = formatCacheHitRateFor('session', undefined, session);
      if (usage === undefined || rate === undefined) {
        if (sessionRate === undefined) return null;
        // 会话范围仍可在下一次请求报告之前渲染
        // 用量。其悬停提示必须描述该可用的累计样本。
        return (
          <Text wrap="truncate">
            {dim('cache ')}
            {dim('session ')}
            {sessionRate}
            {(session.cacheRead ?? 0) > 0 ? (
              <>
                {' | '}
                {dim('read ')}
                {formatTokens(session.cacheRead ?? 0)}
              </>
            ) : null}
            {(session.cacheWrite ?? 0) > 0 ? (
              <>
                {' | '}
                {dim('write ')}
                {formatTokens(session.cacheWrite ?? 0)}
              </>
            ) : null}
            {' | '}
            {dim('input ')}
            {formatTokens(session.input ?? 0)}
          </Text>
        );
      }
      // 缓存拆分在传输中是可选的（`cacheReadTokens?` /
      // `cacheWriteTokens?`），以及从不写入提示缓存的路线
      // 报告零或省略该字段——每条 MOSS 路线都会做其一或
      // 另一个。零分量不会表达速率未表达的内容，且
      // 将缺失渲染为 `0` 会断言一个没有 provider 发送过的数字。
      // 将两个范围都保留在现有的单行详情中。缺失或
      // 零缓存桶将其在配对中的一半保持为 `–`。
      const side = (value: number | undefined): string =>
        (value ?? 0) > 0 ? formatTokens(value ?? 0) : '-';
      if (sessionRate === undefined) {
        // 尚无累计用量：仅请求形式，无配对也无 `–`
        // （没有第二侧可供比较）。
        return (
          <Text wrap="truncate">
            {dim('cache ')}
            {rate}
            {usage.cacheRead > 0 ? (
              <>
                {' | '}
                {dim('read ')}
                {formatTokens(usage.cacheRead)}
              </>
            ) : null}
            {usage.cacheWrite > 0 ? (
              <>
                {' | '}
                {dim('write ')}
                {formatTokens(usage.cacheWrite)}
              </>
            ) : null}
            {' | '}
            {dim('input ')}
            {formatTokens(usage.input)}
          </Text>
        );
      }
      return (
        <Text wrap="truncate">
          {dim('cache ')}
          {rate}
          {' | '}
          {dim('session ')}
          {sessionRate}
          {usage.cacheRead > 0 || (session.cacheRead ?? 0) > 0 ? (
            <>
              {' | '}
              {dim('read ')}
              {side(usage.cacheRead)}/{side(session.cacheRead)}
            </>
          ) : null}
          {usage.cacheWrite > 0 || (session.cacheWrite ?? 0) > 0 ? (
            <>
              {' | '}
              {dim('write ')}
              {side(usage.cacheWrite)}/{side(session.cacheWrite)}
            </>
          ) : null}
          {/* input is always reported (0 is a real billable count, not an
              absence), so it never takes the `–` placeholder. */}
          {' | '}
          {dim('input ')}
          {formatTokens(usage.input)}/{formatTokens(session.input ?? 0)}
        </Text>
      );
    }
    case 'tps': {
      if (channel.tps === undefined) return null;
      const stats = tpsStats(channel.tpsSamples, Date.now());
      return (
        <Text wrap="truncate">
          {dim('tps ')}
          {Math.round(channel.tps)} | {dim('avg60 ')}
          {stats.avg.toFixed(1)} | {dim('mean ')}
          {stats.mean.toFixed(1)} | {dim('p95 ')}
          {stats.p95.toFixed(1)}
        </Text>
      );
    }
    case 'tokens': {
      const { input, output, cacheRead, cacheWrite } = channel.tokens;
      // 悬停在一处回答 "what moved" —— 会话
      // 总计带缓存拆分（未缓存的 in/out 与……保持分开
      // 缓存移动；零不渲染任何内容，而不是捏造的 0），
      // 总计所在的窗口，以及最后一次请求采样的时间，
      // 以及上一个已完成轮次的迷你摘要（在轮次结束后保留
      // 结束 — 每轮和累计绝不混合成一个数字）。
      const last = channel.turnUsage;
      return (
        <Text wrap="truncate">
          {dim('in ')}
          {formatTokens(input)} | {dim('out ')}
          {formatTokens(output)}
          {cacheRead > 0 ? (
            <>
              {' | '}
              {dim('cache read ')}
              {formatTokens(cacheRead)}
            </>
          ) : null}
          {cacheWrite > 0 ? (
            <>
              {' | '}
              {dim('cache write ')}
              {formatTokens(cacheWrite)}
            </>
          ) : null}
          {' | '}
          {dim('total ')}
          {formatTokens(input + output + cacheRead + cacheWrite)}
          {window !== undefined && window > 0 ? (
            <>
              {' | '}
              {dim('ctx ')}
              {formatTokens(window)}
            </>
          ) : null}
          {usage !== undefined ? (
            <>
              {' | '}
              {t('usage-sampled-at', { time: formatClock(usage.at) })}
            </>
          ) : null}
          {last !== undefined ? (
            <>
              {' | '}
              {t('usage-last-turn')} ^{formatTokens(last.input)} v{formatTokens(last.output)}
              {last.cacheKnown && last.cacheRead + last.cacheWrite > 0 ? (
                <>
                  {' '}
                  {t('usage-cache-segment', {
                    parts: `${formatTokens(last.cacheRead)}/${formatTokens(last.cacheWrite)}`,
                  })}
                </>
              ) : null}
              {last.retries > 0 ? <> | {t('usage-retry-segment', { n: last.retries })}</> : null}
            </>
          ) : null}
        </Text>
      );
    }
    case 'cost': {
      const report = channel.costReport;
      if (report !== undefined) {
        const { input, output, cacheRead } = channel.tokens;
        // 后端报告的订阅窗口随之携带：账单和
        // 套餐的剩余额度回答同一个“这花了多少”的一瞥。
        const usage = formatRateLimit(channel.rateLimit);
        return (
          <Text wrap="truncate">
            {formatCostReport(report)} | {dim('in ')}
            {formatTokens(input)}
            {' | '}
            {dim('out ')}
            {formatTokens(output)} | {dim('cache ')}
            {formatTokens(cacheRead)}
            {' | '}
            {t(report.source === 'backend' ? 'cost-source-backend' : 'status-cost-note')}
            {usage === undefined ? null : (
              <>
                {' | '}
                {t('status-rate-limit', { usage })}
              </>
            )}
          </Text>
        );
      }
      return null;
    }
    case 'goal': {
      const goal = channel.goal;
      if (goal === undefined) return null;
      // 有预算的目标（衡量 token/时间的后端）读取其
      // 花费，而不是轮数。
      return goal.budget === undefined ? (
        <Text wrap="truncate">
          {dim('goal ')}
          {goal.phase} | {dim('r')}
          {goal.roundsStarted}/{goal.maxGoalRounds} | {goal.objective}
        </Text>
      ) : (
        <Text wrap="truncate">
          {dim('goal ')}
          {goal.phase} | {formatGoalBudget(goal.budget)} | {goal.objective}
        </Text>
      );
    }
    case 'jobs': {
      const live = (channel.backgroundJobs ?? NO_BACKGROUND_JOBS).filter(
        (job) => job.status === 'running' || job.status === 'stopping',
      );
      if (live.length === 0) return null;
      const shown = live.slice(0, 3);
      const rest = live.length - shown.length;
      return (
        <Text wrap="truncate">
          {dim('jobs ')}
          {shown.map((job) => `${job.id} ${job.label} (${formatJobDuration(job)})`).join(' | ')}
          {rest > 0 ? ` | +${rest}` : ''}
        </Text>
      );
    }
    case 'model': {
      // 当显示名称掩盖原始 id 时（modelDisplay 映射一个
      // 友好/别名名称），悬停会同时显示两者——请求的别名
      // 用户选择的以及路由运行的原始 id。相同的字符串渲染
      // 一次；未知映射时不凭空捏造。
      return (
        <Text wrap="truncate">
          {dim('model ')}
          {channel.modelDisplay ?? channel.model}
          {channel.modelDisplay !== undefined && channel.modelDisplay !== channel.model ? (
            <>
              {' ('}
              {channel.model}
              {')'}
            </>
          ) : null}
          {' | '}
          {dim('provider ')}
          {channel.provider}
          {channel.contextWindow !== undefined ? (
            <>
              {' '}
              | {dim('ctx ')}
              {formatTokens(channel.contextWindow)}
            </>
          ) : null}
          {modelPicker !== undefined ? <> | {t('status-detail-model')}</> : null}
        </Text>
      );
    }
    case 'git': {
      if (channel.gitBranch === undefined) return null;
      return (
        <Text wrap="truncate">
          {dim('git ')}
          {channel.gitBranch}
        </Text>
      );
    }
    case 'sessionId':
      return (
        <Text wrap="truncate">
          {dim('# ')}
          {channel.sessionRef?.sessionId ?? channel.agentId} | {t('status-detail-session-id')}
        </Text>
      );
    case 'cwd':
      return (
        <Text wrap="truncate">
          {dim('cwd ')}
          {displayWorkingDirectory(channel)}
        </Text>
      );
    case 'title':
      return (
        <Text wrap="truncate">
          {dim('title ')}
          {channel.sessionTitle}
        </Text>
      );
    default:
      return null;
  }
}

/**
 * 提示词页脚中的实时 IDE 选区徽标（T-FIX-02），仿照 MOSS
 * Code 的 `⧉ N lines selected`：仅英文（与其他所有页脚字段一样），
 * 区分单复数，行数来自快照的从 0 开始的闭区间
 * 范围。`undefined`（尚无 IDE / 被 isEmpty 通知清除）
 * 时不渲染任何字段——手动启动的会话绝不会显示
 * 占位符。导出供 scripts/verify-ide-channel.tsx 使用。
 */
function formatSelectionBadge(
  selection: { startLine: number; endLine: number; isEmpty?: boolean } | undefined,
): string | undefined {
  if (selection === undefined || selection.isEmpty === true) return undefined;
  const lines = selection.endLine - selection.startLine + 1;
  return `[] ${lines} ${lines === 1 ? 'line' : 'lines'} selected`;
}

function basename(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] ?? path;
}

/** 紧凑页脚 cwd：在会话移动之前显示纯项目名，之后显示
 *  以项目为锚点的面包屑（`project›relative`），
 *  并指明移出项目后落到的目录。锚点
 *  调暗，使相对部分读作位置，而非名称的一部分。 */
function compactCwd(channel: Channel, displayCwd: string): React.ReactNode {
  const breadcrumb = compactWorkingDirectory(channel, homeDir());
  if (breadcrumb === undefined) return basename(displayCwd);
  return (
    <>
      <Text dimColor>{breadcrumb.anchor}</Text>
      {`${breadcrumb.separator}${breadcrumb.target}`}
    </>
  );
}
