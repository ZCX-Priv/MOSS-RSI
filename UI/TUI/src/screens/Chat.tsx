// UI/TUI/src/screens/Chat.tsx
import React from 'react';
import {
  Fragment as __moss_Fragment,
  jsx as __moss_jsx,
  jsxs as __moss_jsxs,
} from 'react/jsx-runtime';

import { readActivityFrames } from '../activity-prefs';
import type { TuiRuntime as Channel } from '../view/contracts/ui-policy';
import type {
  AgentViewRow,
  LlmModelInfo,
  LlmProviderInfo,
  SubagentState,
} from '../view/contracts/channel-view';
import { resolveBrand, setActiveBrand } from '../branding';
import type { QuestionDraft, QuestionSelection, QuestionStore } from '../channel/questions';
import { sessionWorkingDirectory } from '../channel/working-directory';
import { WORKING_GATE_NOTICES } from '../commands';
import { previousCodePoint } from '../components/AgentMessageComposer';
import { envThemeOverride } from '../components/design-system/ThemeProvider';
import type { MathPreviewRequest } from '../components/math-preview';
import { usePageInset } from '../components/PageMargin';
import { RevealScopeContext } from '../components/reveal-scope';
import { resetRevealSession } from '../components/smooth-reveal';
import {
  getLang,
  isLang,
  type Lang,
  LANGS,
  readLangPref,
  setLang,
  subscribeLang,
  t,
  writeLangPref,
} from '../i18n';
import { execFileNoThrow } from '../lib/exec-file-no-throw';
import { actionMatches, effectiveComboDisplay, primaryComboString } from '../lib/keymap';
import { isPlainReturnInput } from '../lib/modifiers';
import { homeDir } from '../lib/paths';
import type { MathRenderRequest } from '../math/renderer';
import { readModelPref } from '../model-prefs';
import { type ModelRecentsRef, readModelRecents, recordModelUse } from '../model-recents';
import { ActivityStore, useActivity } from '../view/activity-store';
import {
  type ChannelGoal,
  type ChatRow,
  type ComposerImageRef,
  type EffortOption,
  type ExternalCommandOutcome,
  type PermissionPresetSnapshot,
  type PresetOption,
  type SkillInfo,
  type TodoPanelItem,
} from '../view/runtime';
import { TuiDialogStore } from '../view/dialogs';
import {
  cleanBlockLines,
  cleanCommandReport,
  cleanRenderText,
  cleanScalarText,
} from '../view/sanitize';
import { hasPath } from '../view/settings-editor';
import { TuiStatusStore, type TuiStatusViewUi } from '../view/status';
import type { TranscriptImage } from '../view/transcript-images';
import { presetDeprecationMessage, takePresetDeprecationNotices } from '../preset-deprecation';
import { presetOverrideFromEnv, readPresetPref } from '../preset-prefs';
import { planReload, type ReloadKind } from '../reload';
import { displayWorkingDirectory } from '../sessions/format';
import { POINTER } from '../terminal-utils/figures';
import { formatTokens } from '../terminal-utils/format';
import { readThemePref } from '../theme-prefs';
import { formatClock } from '../trajectory/format';
import {
  AlternateScreen,
  Box,
  Image,
  InputCaret,
  ScrollBox,
  type ScrollBoxHandle,
  Text,
  useApp,
  useInput,
  useTerminalSize,
  useTheme,
} from '../ui';

/** 公式预览位图按此单元格缩放比例（为 transcript 的 2×）重新排版，
 *  使卡片的 100–800% 缩放保持清晰，而不是放大内联像素。
 *  与其他图像预算一样受上限约束。 */
const MATH_PREVIEW_SCALE = 2;
const MATH_PREVIEW_MAX_COLUMNS = 480;
const MATH_PREVIEW_MAX_ROWS = 64;
import { statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import type { RawTrajEvent as SessionEvent } from '../view/contracts/channel-view';
import { type CopyReplyResult, parseCopyCount, resolveCopyReply } from '../channel/copy-reply';
import { goalStatusLines, parseGoalCommand } from '../channel/goal-command';
import {
  type PermissionPanelDecision,
  type PermissionPanelOutcome,
  type PermissionPanelSource,
  PermissionStore,
} from '../channel/permissions';
import { timelineHasContent } from '../channel/timeline';
import { isBootSafeCommand, isUnavailableLocalCommand } from '../commands';
import { DEFAULT_PRESET, FRAME_PRESETS, PRESET_NAMES } from '../components/activity-frames';
import { ActivityLine, contextPressurePct } from '../components/ActivityLine';
import { ApprovalPanel } from '../components/approvals/ApprovalPanel';
import { ChannelPicker } from '../components/ChannelPicker';
import { ChatTitle } from '../components/ChatTitle';
import { ExtensionDialog } from '../components/ExtensionDialog';
import { MessageList } from '../components/MessageList';
import { agentComposeTargetOf, type AgentViewSource } from '../components/messages/agent-team';
import { presentedImageFacade } from '../components/messages/presented-image';
import { OverlayAbove } from '../components/OverlayAbove';
import { type PromptDraftCache, resolveBindingGeneration } from '../components/prompt-draft-cache';
import { PromptEditorLayer, usePromptEditorOpen } from '../components/PromptEditor';
import { type PromptController, PromptInput } from '../components/PromptInput';
import { AskUserQuestionPanel } from '../components/questions/AskUserQuestionPanel';
import { ScrollbarGutter } from '../components/ScrollbarGutter';
import { ShellHeader } from '../components/ShellHeader';
import { agentViewStore } from '../components/side-panel/agent-view-store';
import { btwThreads } from '../components/side-panel/btw/threads';
import { jobsFocusStore } from '../components/side-panel/jobs-focus-store';
import { panelStore } from '../components/side-panel/panel-store';
import type { PanelPickerRow } from '../components/side-panel/PanelPicker';
import { pluginPanelServiceAvailable } from '../components/side-panel/plugins/plugin-panel-service';
import { SidePanelColumn } from '../components/side-panel/SidePanelColumn';
import { SidePanelLayout } from '../components/side-panel/SidePanelLayout';
import {
  subagentFailureRead,
  subagentFailureScope,
} from '../components/side-panel/subagent-failure-read';
import {
  requestTaskTimelinePanelOpen,
  TASK_TIMELINE_PANEL_ID,
  TaskTimelineStrip,
  useTaskTimelinePanel,
} from '../components/side-panel/timeline/TimelineRegistration';
import { type SidePanelController, useSidePanel } from '../components/side-panel/useSidePanel';
import { splashFontIdOf } from '../components/splash-fonts';
import { teamMemberCounts } from '../components/team-roster';
import { TimelineRail } from '../components/TimelineRail';
import { TooltipLayer } from '../components/Tooltip';
import { miniWakeWidth } from '../components/trajectory/MiniWake';
import { turnUsageParts } from '../components/TurnUsageRow';
import { WelcomeDashboard } from '../components/WelcomeDashboard';
import { useThinkingStatus, WorkingSpinner } from '../components/WorkingSpinner';
import { type HistoryEntry, loadHistory } from '../history';
import { markHomeSeen } from '../home-prefs';
import { useExternalVersion } from '../hooks/useExternalVersion';
import { createLazyView } from '../hooks/useLazyComponent';
import { NoSelect } from '../ink/components/NoSelect';
import type { DOMElement } from '../ink/dom';
import { useCopyOnSelect } from '../ink/hooks/useCopyOnSelect';
import { type ProgramBlockedPrompt, useProgramStatus } from '../ink/hooks/useProgramStatus';
import { useSearchHighlight } from '../ink/hooks/useSearchHighlight';
import { useSelection } from '../ink/hooks/useSelection';
import { useTerminalFocus } from '../ink/hooks/useTerminalFocus';
import { instances } from '../ink/instances';
import { setClipboard } from '../ink/termio/osc';
import { supportsProgramStatus } from '../ink/termio/osc7501';
import type { TimelineSnapshot } from '../ink/timeline-rail';
import { consumeBoundaryRecoveryRemount } from '../ink/update-overflow-guard';
import { TerminalWriteContext } from '../ink/useTerminalNotification';
import { resolveTargetPath } from '../lib/file-target';
import { formatLoadedContextReport } from '../lib/loaded-context';
import { openExternal, openFile, revealInFileManager } from '../lib/open-external';
import { classifyOpenTarget } from '../lib/url-guard';
import type { InjectController } from '../view/inject-channel';
import type { TuiMentionHost } from '../view/mention-providers';
import type { MigratePickerRow } from '../view/migrate/picker';
import {
  type ActivitySample,
  collectNewestMtime,
  recentAgentsFrom,
} from '../view/migrate/recent-agents';
import type {
  PluginInstallFlow,
  PluginInstallSink,
  PluginInstallStep,
} from '../view/plugin-install';
import type {
  PluginManageFlow,
  PluginManageSink,
  PluginManageStep,
} from '../view/plugin-manage';
import type {
  ProviderWizardOutcome,
  runOAuthLogin as RunOAuthLoginFn,
  runProviderWizard as RunProviderWizardFn,
} from '../view/provider-wizard';
import type { TuiShortcutHost } from '../view/shortcuts';
import type { TeamCommandSink } from '../view/team-mode';
import type { TuiThemeHost } from '../view/themes';
import { extendTrajectory, projectWave, type TrajBuild } from '../view/trajectory';
import { clearOnboardingDraft } from '../onboarding-draft';
import { markOnboardingDone } from '../onboarding-prefs';
import { PERMISSION_PRESET_AUTO, permissionPresetLabel } from '../permission-preset-labels';
import { modeDisplayName } from '../session-modes';
import { isValidSessionColor, SESSION_COLOR_NAMES } from '../terminal-utils/session-colors';
import { AUTO_THEME_NAME, getAutoThemeBase } from '../theme';
import { listThemeCatalog } from '../theme-catalog';
import { readTrajectorySeen, writeTrajectorySeen } from '../trajectory-prefs';
import { normalizeScrollGutter } from '../tui-display-prefs';
import { getBtwContextBudget, getBtwContextTurns } from '../tui-display-prefs';
import type { TuiWorkspaceCommandResult, TuiWorkspaceTarget } from '../workspaces';
import {
  backendModeStatus as modeStatus,
  backendPermissionCommand,
  parseMcpCommand,
} from './chat/backend-commands';
import { useBackendChannels } from './chat/useBackendChannels';
import { useModelPicker } from './chat/useModelPicker';
import { usePluginWriteFlow } from './chat/usePluginWriteFlow';
import {
  type ChatOverlay,
  chatOverlayReducer,
  dialogOverlayVisible,
  NO_OVERLAY,
  type WorkspaceFlowInput,
  wrapIndex,
} from './chat-overlay';
import { channelContextOccupancy } from './status-metrics';
import { formatCostReport, StatusLine } from './StatusLine';

/** 即使对未声明类型的插件，也会剥离 focus/global-input 接口面。本地
 * 点击、悬停和已捕获的拖拽留在视图内，因此予以保留。 */
function StatusViewBox({
  ref: _ref,
  tabIndex: _tabIndex,
  autoFocus: _autoFocus,
  onContextMenu: _onContextMenu,
  onFocus: _onFocus,
  onFocusCapture: _onFocusCapture,
  onBlur: _onBlur,
  onBlurCapture: _onBlurCapture,
  onKeyDown: _onKeyDown,
  onKeyDownCapture: _onKeyDownCapture,
  onWheel: _onWheel,
  ...props
}: React.ComponentProps<typeof Box>): React.ReactNode {
  return <Box {...props} />;
}

/** 文本 ref 会暴露宿主 DOM 节点；状态文本仅用于展示。 */
function StatusViewText({
  ref: _ref,
  ...props
}: React.ComponentProps<typeof Text>): React.ReactNode {
  return <Text {...props} />;
}

/** 富状态视图接收仅限指针交互的布局/文本原语，绝不接收完整 UI 套件中的
 * input、channel、raw-ANSI 或 terminal-write 部分。 */
const STATUS_VIEW_UI = Object.freeze({
  Box: StatusViewBox,
  Image,
  Text: StatusViewText,
  useTerminalSize,
}) satisfies TuiStatusViewUi;

/** 供通道没有事件日志的宿主共享的空快照。 */
const NO_EVENTS: readonly SessionEvent[] = [];
/** 供通道没有 agent-view 接缝的宿主共享的空快照。 */
const EMPTY_AGENT_VIEW_ROWS: readonly never[] = [];
/** 供可选外部 store 共享的空操作取消订阅函数。 */
const NOOP_UNSUBSCRIBE = (): void => {};

/** 对应 `FileActionsPanel` 的 3 个操作（打开、定位、复制），且无需急切导入。 */
const FILE_ACTION_COUNT = 3;

/** 用于 `/auth` 和 `/provider` 流程的懒加载动态包装函数。 */
const lazyRunOAuthLogin: typeof RunOAuthLoginFn = (...args) =>
  import('../view/provider-wizard').then((m) => m.runOAuthLogin(...args));
const lazyRunProviderWizard: typeof RunProviderWizardFn = (...args) =>
  import('../view/provider-wizard').then((m) => m.runProviderWizard(...args));

/**
 * 用于非初始场景、浮层、选择器和条件性底部面板的按需懒加载视图。每个视图都
 * 完全不在初始模块图中（并且在 `esbuild --splitting` 下干净拆分），首次挂载时
 * 无需 `<Suspense>` 即可加载一次，后续再次打开时同步渲染。
 *
 * 经同步性断言的首屏/中断界面（`AskUserQuestionPanel`、
 * `ApprovalPanel`、`ExtensionDialog`、`SidePanelLayout`、`SidePanelColumn`、
 * `PromptEditorLayer`）保持静态导入，以维持零闪烁
 * 和即时按键重放契约。
 */
const Settings = createLazyView(() => import('./Settings').then((m) => m.Settings));
const SessionSupervisor = createLazyView(() =>
  import('./SessionSupervisor').then((m) => m.SessionSupervisor),
);
const SessionTree = createLazyView(() => import('./SessionTree').then((m) => m.SessionTree));
const TrajectoryScene = createLazyView(() =>
  import('./TrajectoryScene').then((m) => m.TrajectoryScene),
);
const Onboarding = createLazyView(() => import('./Onboarding').then((m) => m.Onboarding));
const AgentTranscriptScene = createLazyView(() =>
  import('./AgentTranscriptScene').then((m) => m.AgentTranscriptScene),
);
const SubagentDashboard = createLazyView(() =>
  import('../components/SubagentDashboard').then((m) => m.SubagentDashboard),
);
const JobsPanel = createLazyView(() => import('../components/JobsPanel').then((m) => m.JobsPanel));
const SubagentDetailScene = createLazyView(() =>
  import('../components/SubagentDetailScene').then((m) => m.SubagentDetailScene),
);
const BtwThreadScene = createLazyView(() =>
  import('../components/side-panel/btw/BtwThreadScene').then((m) => m.BtwThreadScene),
);
const PluginSceneBoundary = createLazyView(() =>
  import('../components/PluginSceneBoundary').then((m) => m.PluginSceneBoundary),
);
const PluginStatusViewBoundary = createLazyView(() =>
  import('../components/PluginStatusViewBoundary').then((m) => m.PluginStatusViewBoundary),
);
const HelpMenu = createLazyView(() => import('../components/HelpMenu').then((m) => m.HelpMenu));
const ModelPicker = createLazyView(() =>
  import('../components/ModelPicker').then((m) => m.ModelPicker),
);
const SkillsPicker = createLazyView(() =>
  import('../components/SkillsPicker').then((m) => m.SkillsPicker),
);
const SkillsPickerLoading = createLazyView(() =>
  import('../components/SkillsPicker').then((m) => m.SkillsPickerLoading),
);
const MigratePicker = createLazyView(() =>
  import('../components/MigratePicker').then((m) => m.MigratePicker),
);
const MigrateConfirm = createLazyView(() =>
  import('../components/MigratePicker').then((m) => m.MigrateConfirm),
);
const WorkspacePicker = createLazyView(() =>
  import('../components/WorkspacePicker').then((m) => m.WorkspacePicker),
);
const WorkspaceMenuPicker = createLazyView(() =>
  import('../components/WorkspaceMenuPicker').then((m) => m.WorkspaceMenuPicker),
);
const WorkspaceFlowPicker = createLazyView(() =>
  import('../components/WorkspaceFlowPicker').then((m) => m.WorkspaceFlowPicker),
);
const ThemePicker = createLazyView(() =>
  import('../components/ThemePicker').then((m) => m.ThemePicker),
);
const HistorySearchDialog = createLazyView(() =>
  import('../components/HistorySearchDialog').then((m) => m.HistorySearchDialog),
);
const RewindPicker = createLazyView(() =>
  import('../components/RewindPicker').then((m) => m.RewindPicker),
);
const ImagePreviewOverlay = createLazyView(() =>
  import('../components/ImagePreviewOverlay').then((m) => m.ImagePreviewOverlay),
);
const PluginInstallPane = createLazyView(() =>
  import('../components/PluginInstallPane').then((m) => m.PluginInstallPane),
);
const PluginManagePane = createLazyView(() =>
  import('../components/PluginManagePane').then((m) => m.PluginManagePane),
);
const RecapPanel = createLazyView(() =>
  import('../components/RecapPanel').then((m) => m.RecapPanel),
);
const TipsPanel = createLazyView(() => import('../components/TipsPanel').then((m) => m.TipsPanel));
const FileActionsPanel = createLazyView(() =>
  import('../components/FileActionsPanel').then((m) => m.FileActionsPanel),
);
const BtwPanelFallback = createLazyView(() =>
  import('../components/BtwPanel').then((m) => m.BtwPanelFallback),
);
const GoalTodoPanel = createLazyView(() =>
  import('../components/GoalTodoPanel').then((m) => m.GoalTodoPanel),
);
const LoadedContextPanel = createLazyView(() =>
  import('../components/LoadedContextPanel').then((m) => m.LoadedContextPanel),
);
const PanelPicker = createLazyView(() =>
  import('../components/side-panel/PanelPicker').then((m) => m.PanelPicker),
);
const ActivityPicker = createLazyView(() =>
  import('../components/ActivityPicker').then((m) => m.ActivityPicker),
);
const ColorPicker = createLazyView(() =>
  import('../components/ColorPicker').then((m) => m.ColorPicker),
);
const EffortSlider = createLazyView(() =>
  import('../components/EffortSlider').then((m) => m.EffortSlider),
);
const PresetPicker = createLazyView(() =>
  import('../components/PresetPicker').then((m) => m.PresetPicker),
);
const PermissionsPicker = createLazyView(() =>
  import('../components/PermissionsPicker').then((m) => m.PermissionsPicker),
);
const ModePicker = createLazyView(() =>
  import('../components/ModePicker').then((m) => m.ModePicker),
);
const PlanPicker = createLazyView(() =>
  import('../components/PlanPicker').then((m) => m.PlanPicker),
);
const LangPicker = createLazyView(() =>
  import('../components/LangPicker').then((m) => m.LangPicker),
);
const ThinkingToggle = createLazyView(() =>
  import('../components/ThinkingToggle').then((m) => m.ThinkingToggle),
);
const AutoRecapRow = createLazyView(() =>
  import('../components/AutoRecapRow').then((m) => m.AutoRecapRow),
);
const CompactionStatusRow = createLazyView(() =>
  import('../components/CompactionStatusRow').then((m) => m.CompactionStatusRow),
);

/**
 * 用于 12 秒最近活动提示的仅含名称的根描述符（对应
 * `src/view/migrate/adapters/*` 中的 5 个适配器和 `picker.ts` 中的
 * `MIGRATE_SCAN_SPECS`），因此后台 mtime 检查绝不会把 22 个模块的
 * 迁移/解析器依赖图拉入 Chat 的初始加载。
 */
const MIGRATE_HINT_SOURCES: ReadonlyArray<{
  readonly id: string;
  readonly label: string;
  readonly roots: () => readonly string[];
  readonly maxDepth: number;
  readonly fileMatch: (name: string) => boolean;
}> = [
  {
    id: 'omp',
    label: 'OMP',
    roots: () => [join(homedir(), '.omp', 'agent', 'sessions')],
    maxDepth: 3,
    fileMatch: (name) => name.endsWith('.jsonl'),
  },
  {
    id: 'zcode',
    label: 'zcode',
    roots: () => [join(homedir(), '.zcode', 'v2', 'sessions')],
    maxDepth: 3,
    fileMatch: (name) => name.endsWith('.json'),
  },
  {
    id: 'grok-build',
    label: 'Grok Build',
    roots: () => {
      const grokHome = process.env.GROK_HOME?.trim();
      return [
        join(
          grokHome !== undefined && grokHome !== '' ? grokHome : join(homedir(), '.grok'),
          'sessions',
        ),
      ];
    },
    maxDepth: 2,
    fileMatch: (name) => name === 'chat_history.jsonl',
  },
];

const COMMAND_RESULT_CELLS = 200;

/** transcript 块的每行宽度预算（`/plugins`、`/goal`）：比
 *  COMMAND_RESULT_CELLS 宽得多，后者的 200 单元格单行规则无法
 *  容纳完整的目标描述。这仍然是一个上限，而不是“无限制”。 */
const LOCAL_BLOCK_CELLS = 4000;

/** 单次 `moss-tui migrate` 子进程运行的时长上限。发现阶段会解析每个源
 *  文件，但正常导入数千条对话会远在此限制内完成；若没有上限，卡死的
 *  子进程会让循环永远挂起。 */
const MIGRATE_CHILD_TIMEOUT_MS = 30 * 60 * 1000;

/**
 * 中断在 TUI 发出提示之前可以保持未收敛状态的时长。正常的
 * abort 会在远不到一秒内结束该回合；忽略其
 * `AbortSignal` 的工具会让 agent 循环永远等待（moss-agent-loop 在 abort 时会等待
 * 每个已分发的工具），因此 `working`/`cancelPending` 永远不会清除。
 * 该提示将 `/restart` 指明为恢复出口；它只是终结那种每个按键都似乎
 * 毫无作用的无声死局。
 */
const INTERRUPT_STUCK_MS = 10_000;

function cleanCommandError(error: unknown): string {
  try {
    if (error instanceof Error) {
      return typeof error.message === 'string'
        ? cleanRenderText(error.message, COMMAND_RESULT_CELLS)
        : '';
    }
    return cleanScalarText(error, COMMAND_RESULT_CELLS);
  } catch {
    return '';
  }
}

/** 从选择器中选择实验性的 `auto` 预设时会先询问，除非
 *  会话已经处于该预设。手动输入 `/permission auto` 则不会询问。 */
function needsAutoConfirm(snapshot: PermissionPresetSnapshot, value: string | undefined): boolean {
  return value === PERMISSION_PRESET_AUTO && snapshot.autoConfirmed !== true;
}

/** 当前身份的显示名称，与选择器各行一样进行了本地化。 */
function currentPermissionName(snapshot: PermissionPresetSnapshot): string | undefined {
  const current = snapshot.current;
  if (current === undefined) return undefined;
  return current.kind === 'preset' ? permissionPresetLabel(current) : current.name;
}

function clonePermissionPresetSnapshot(
  snapshot: PermissionPresetSnapshot,
): PermissionPresetSnapshot {
  return {
    availability: snapshot.availability,
    options: snapshot.options.map((option) => ({ ...option })),
    ...(snapshot.current === undefined ? {} : { current: { ...snapshot.current } }),
    ...(snapshot.autoConfirmed === true ? { autoConfirmed: true } : {}),
  };
}

/** 消息选择光标可以落到的行类型。 */
const SELECTABLE_KINDS = new Set<ChatRow['kind']>([
  'user',
  'assistant',
  'tool',
  'reasoning',
  'interrupt',
  'local',
  'local-output',
  'compact',
]);

/** 供按模式门控的派生行共享的空列表（引用稳定，因此
 *  模式关闭时下游消费者永远不会看到变化的 prop）。 */
const NO_ROWS: readonly ChatRow[] = [];

/** `max` → `Max`（effort 级别从适配器传入时为小写）。 */
function capitalize(text: string): string {
  return text.length === 0 ? text : text[0].toUpperCase() + text.slice(1);
}

/**
 * `/tokens` 和 `/status` 打印的占用率行。
 *
 * 占用率只有一个来源（见 `view/context-occupancy.ts`）：这与页脚的
 * ctx 字段、分段条和上下文偏低警告使用的读数相同 —— 绝不是会话累计的
 * 未缓存输入量，后者的数量级完全不同。
 * @param channel - 实时通道接口。
 * @returns 本地化后的行，或在窗口大小未知时返回 `undefined`。
 */
function contextOccupancyLine(channel: Channel): string | undefined {
  const occupancy = channelContextOccupancy(channel);
  if (
    occupancy === undefined ||
    occupancy.contextWindow === undefined ||
    occupancy.contextWindow <= 0
  )
    return undefined;
  const percent = Math.max(
    0,
    Math.min(100, Math.round((occupancy.usedTokens / occupancy.contextWindow) * 100)),
  );
  return t('context-occupancy', {
    percent,
    used: formatTokens(occupancy.usedTokens),
    window: formatTokens(occupancy.contextWindow),
  });
}

/** 单行可搜索的 transcript 文本（`/` 增量搜索）：
 *  用户文本、助手文本、thinking、工具参数/结果、本地输出。 */
function searchableText(row: ChatRow): string {
  switch (row.kind) {
    case 'tool':
      return row.tool
        ? `${row.tool.name} ${row.tool.argsText} ${row.tool.resultText ?? ''} ${row.tool.errorText ?? ''}`
        : '';
    default:
      return row.text;
  }
}

/**
 * 主聊天界面：可滚动的 transcript
 * （向上滚动时，视口正在显示的用户消息固定在 transcript 上方，
 * 并带有一个 1 列宽的迷你地图滚动条，每条用户消息对应一个节点
 * —— 当前消息的节点高亮显示，点击节点
 * 可跳转到它）、临时通知、工作 spinner、带边框的
 * 提示词
 * 输入框（含斜杠命令浮层）以及固定在
 * 底部的状态行。
 *
 * Ctrl+O 全局切换展开详情；Shift+↑ 进入消息选择
 * 模式（↑/↓ 移动，Enter 展开选中行，Esc 退出）；Ctrl+C
 * 中断正在运行的回合，或在空闲时要求再次按 Ctrl+C
 * 退出；向上滚动时按 Enter 跳回底部。
 */

/**
 * 供在没有 approval 接缝的情况下渲染 Chat 的宿主（无头验证脚本）共享的
 * 惰性审批 store。从不向其写入，因此其
 * 快照保持为 null，审批面板永远不会挂载。
 */
let fallbackApprovalStore: PermissionStore | undefined;

/**
 * 供没有 moss-tui-extensions 行的宿主（无头验证脚本、裸嵌入）渲染 Chat 时
 * 共享的惰性扩展 store。从不写入，因此
 * 插件对话框/状态贡献永远不会挂载，且
 * 任何快捷键都不会匹配。
 */
let fallbackDialogStore: TuiDialogStore | undefined;
let fallbackStatusStore: TuiStatusStore | undefined;
/** 没有组合根 store 的独立挂载（测试、裸嵌入）。 */
let fallbackActivityStore: ActivityStore | undefined;

/** 单次光标预览关闭的标识：图片上的 token（其标题），
 *  因此同一张图片暂存两次时按 token 分别关闭。 */
function peekKey(image: TranscriptImage, title: string | undefined): string {
  return `${title ?? ''} ${image.id}`;
}

/** 区分并发挂载的 Chat 根的 reveal 键空间。 */
let revealRootSequence = 0;

/**
 * 用户向上滚动时显示在 ScrollBox 上方的固定提示词标题栏。当该提示词
 * 滚出到它上方后，它会固定住视口顶部正在显示的那个回合的提示词，因此
 * 它跟踪的是用户正在阅读哪个回合，而不是始终携带最新的提示词。若没有
 * 这样的提示词（它仍位于顶行，或顶部由 logo 占据），该行
 * 渲染为空白，而不是重复屏幕上的文本。固定为 1 行，因此
 * 文本变化或变为空白时 ScrollBox 永远不会移动。
 */
function PinnedTurnHeader({
  text,
  onClick,
}: {
  text: string | null;
  onClick: () => void;
}): React.ReactNode {
  const { columns } = useTerminalSize();
  if (text === null) return <Box flexShrink={0} width="100%" height={1} />;
  // 单行 Box 不会裁剪其子元素。在截断之前先展平硬换行，
  // 否则后面的提示词行会向下画到 transcript 的侧边空白区。
  const label = cleanRenderText(`${POINTER} ${text}`, Math.max(1, columns - 1));
  return (
    <Box
      flexShrink={0}
      width="100%"
      height={1}
      overflow="hidden"
      paddingRight={1}
      onClick={onClick}
    >
      <Text color="userPromptLabel" bold wrap="truncate-end">
        {label}
      </Text>
    </Box>
  );
}

/** 向上滚动且出现新内容时显示的 `↓ N new messages` 胶囊标签。 */
function NewMessagesPill({
  count,
  onClick,
}: {
  count: number;
  onClick: () => void;
}): React.ReactNode {
  const [hover, setHover] = React.useState(false);
  return (
    // noSelect：该胶囊是界面控件（按钮），而非 transcript。若不设置，
    // 其文本行就是普通可选单元格 —— 锚定在
    // 屏幕底部的选区（或横跨屏幕的选区）会捕获
    // "↓ 回到底部（Enter/End）" into the copy on release. noSelect keeps the
    // click/hover 绑定（dispatchClick 会忽略 noSelect），并且只会将
    // 这些单元格从高亮和 getSelectedText 中移除。
    <NoSelect paddingX={2} paddingTop={1}>
      <Box
        backgroundColor={hover ? 'userMessageBackgroundHover' : 'background'}
        onClick={onClick}
        onMouseEnter={() => {
          setHover(true);
        }}
        onMouseLeave={() => {
          setHover(false);
        }}
      >
        <Text color="inverseText" bold>
          {' '}
          {count > 0
            ? t(count === 1 ? 'new-message' : 'new-messages', { n: count })
            : t('back-to-bottom')}{' '}
        </Text>
      </Box>
    </NoSelect>
  );
}

/**
 * `/` 增量搜索栏：位于提示词输入框上方的
 * 单行，包含查询内容、块状光标以及
 * 匹配计数器（`current/count`），无匹配时显示红色的 `no matches`。
 */ function TranscriptSearch({
  query,
  cursorOffset,
  count,
  current,
}: {
  query: string;
  cursorOffset: number;
  count: number;
  current: number;
}): React.ReactNode {
  const caretOffset =
    cursorOffset < query.length ? previousCodePoint(query, cursorOffset + 1) : query.length;
  const cursorChar = [...query.slice(caretOffset)][0] ?? ' ';
  return (
    // noSelect：该栏自身的文本不能匹配搜索查询（
    // 否则屏幕空间高亮会自匹配）。
    <NoSelect
      borderTopDimColor
      borderBottom={false}
      borderLeft={false}
      borderRight={false}
      borderStyle="single"
      marginTop={1}
      paddingLeft={2}
      width="100%"
    >
      <Text>/</Text>
      <Text>{query.slice(0, caretOffset)}</Text>
      <InputCaret>{cursorChar}</InputCaret>
      {caretOffset < query.length && <Text>{query.slice(caretOffset + cursorChar.length)}</Text>}
      <Box flexGrow={1} />
      {query && count === 0 ? (
        <Text color="error">{t('search-no-matches')} </Text>
      ) : count > 0 ? (
        <Text dimColor>
          {Math.min(current + 1, count)}/{count}
          {'  '}
        </Text>
      ) : null}
    </NoSelect>
  );
}

type PermissionOverlay = Extract<ChatOverlay, { kind: 'permission' }>;

interface ChatProps {
  readonly channel: Channel;
  readonly questionStore: QuestionStore;
  readonly approvalStore?: PermissionStore | undefined;
  readonly extensionDialogs?: TuiDialogStore | undefined;
  readonly extensionStatus?: TuiStatusStore | undefined;
  readonly activityStore?: ActivityStore | undefined;
  readonly extensionShortcuts?: TuiShortcutHost | undefined;
  readonly extensionMentions?: TuiMentionHost | undefined;
  readonly themeHost?: TuiThemeHost | undefined;
  readonly onExit: () => void;
  readonly onRestart?: (() => void) | undefined;
  readonly onRestartFreshSession?: ((notice: string) => void) | undefined;
  readonly onPluginInstall?:
    ((rawArgs: string, sink: PluginInstallSink) => PluginInstallFlow | undefined) | undefined;
  readonly onPluginManage?:
    ((rawArgs: string, sink: PluginManageSink) => PluginManageFlow | undefined) | undefined;
  readonly onTeamCommand?:
    ((rawInput: string, sink: TeamCommandSink) => Promise<readonly string[]>) | undefined;
  readonly fullscreen?: boolean | undefined;
  readonly trajectorySeen?: boolean | undefined;
  readonly injectControllerRef?: React.RefObject<InjectController | null> | undefined;
  readonly promptControllerRef?: React.RefObject<PromptController | null> | undefined;
  readonly renderScene?: ((id: string, channel: Channel) => React.ReactNode) | undefined;
  readonly openHomeOnBoot?: boolean | undefined;
  readonly onboardingOnBoot?: boolean | undefined;
}

interface RecapState {
  raw: string;
  summary: string;
  error: string | undefined;
  done: boolean;
  titleApplied: boolean;
  auto: boolean;
  expanded: boolean;
  rowsAtTrigger?: number;
  title?: string;
}

interface TodoFooterSnapshot {
  agentId: string;
  goal: ChannelGoal | undefined;
  todos: readonly TodoPanelItem[];
}

interface TodoFooterOverride extends TodoFooterSnapshot {
  hidden: boolean;
}

interface WorkspaceMenuOption {
  id: string;
  label: string;
  description: string;
}

interface AgentViewState {
  agentId: string;
  source: AgentViewSource;
}

interface SearchMatch {
  row: ChatRow;
  index: number;
}

interface SearchMatchesCache {
  rows: readonly ChatRow[];
  length: number;
  version: number;
  query: string;
  matches: SearchMatch[];
}

interface PermissionFocus {
  overlay: PermissionOverlay;
  index: number;
}

interface PermissionResync {
  overlay: PermissionOverlay;
  live: PermissionPresetSnapshot;
}

export function Chat({
  channel: channel3,
  questionStore,
  approvalStore,
  extensionDialogs,
  extensionStatus,
  activityStore,
  extensionShortcuts,
  extensionMentions,
  themeHost,
  onExit: onExit2,
  onRestart,
  onRestartFreshSession,
  onPluginInstall,
  onPluginManage,
  onTeamCommand,
  fullscreen = false,
  trajectorySeen: trajectorySeenProp,
  injectControllerRef,
  promptControllerRef: promptControllerRefProp,
  renderScene,
  openHomeOnBoot,
  onboardingOnBoot,
}: ChatProps): React.ReactNode {
  const writeRaw = React.useContext(TerminalWriteContext);
  useExternalVersion(channel3.subscribe, () => channel3.version);
  const failureScope = subagentFailureScope(channel3);
  const lang = React.useSyncExternalStore(subscribeLang, getLang);
  const promptEditorOpen = usePromptEditorOpen();
  const subscribeQuestions = React.useCallback(
    (listener: () => void) => questionStore.subscribe(listener),
    [questionStore],
  );
  const questionSnapshot = React.useSyncExternalStore(subscribeQuestions, () =>
    questionStore.getSnapshot(),
  );
  const approvals = approvalStore ?? (fallbackApprovalStore ??= new PermissionStore());
  const subscribeApprovals = React.useCallback(
    (listener: () => void) => approvals.subscribe(listener),
    [approvals],
  );
  const approvalSnapshot = React.useSyncExternalStore(subscribeApprovals, () =>
    approvals.getSnapshot(),
  );
  const dialogs = extensionDialogs ?? (fallbackDialogStore ??= new TuiDialogStore());
  const subscribeDialogs = React.useCallback(
    (listener: () => void) => dialogs.subscribe(listener),
    [dialogs],
  );
  const dialogSnapshot = React.useSyncExternalStore(subscribeDialogs, () => dialogs.getSnapshot());
  const statusContributions = extensionStatus ?? (fallbackStatusStore ??= new TuiStatusStore());
  const activityValues = activityStore ?? (fallbackActivityStore ??= new ActivityStore());
  const workingActivity = useActivity(activityValues, channel3.sessionId);
  const subscribeStatus = React.useCallback(
    (listener: () => void) => statusContributions.subscribe(listener),
    [statusContributions],
  );
  const statusEntries = React.useSyncExternalStore(subscribeStatus, () =>
    statusContributions.getSnapshot(),
  );
  const statusViews = React.useSyncExternalStore(subscribeStatus, () =>
    statusContributions.getViewSnapshot(),
  );
  const statusFields = React.useSyncExternalStore(subscribeStatus, () =>
    statusContributions.getFieldSnapshot(),
  );
  React.useEffect(() => {
    statusContributions.setFieldErrorHandler((key) => {
      channel3.notify(t('ext-status-field-failed', { key }), { color: 'error', timeoutMs: 4e3 });
    });
    return () => statusContributions.setFieldErrorHandler(void 0);
  }, [statusContributions, channel3]);
  React.useEffect(() => {
    if (extensionShortcuts === void 0) return;
    return extensionShortcuts.setErrorHandler((combo) => {
      channel3.notify(t('ext-shortcut-failed', { combo }), { color: 'error', timeoutMs: 4e3 });
    });
  }, [extensionShortcuts, channel3]);
  const [expanded, setExpanded] = React.useState(false);
  const [helpOpen, setHelpOpen] = React.useState(false);
  const [handle, setHandle] = React.useState<ScrollBoxHandle | null>(null);
  const [timeline, setTimeline] = React.useState<TimelineSnapshot>({
    turns: [],
    activeId: null,
    pinnedId: null,
    upId: null,
    downId: null,
  });
  const [selectionActive, setSelectionActive] = React.useState(false);
  const [selectedId, setSelectedId] = React.useState<number | null>(null);
  const [expandedRows, setExpandedRows] = React.useState<Set<number>>(
    () => /* @__PURE__ */ new Set(),
  );
  const [streamViewToggledRows, setStreamViewToggledRows] = React.useState<Set<number>>(
    () => /* @__PURE__ */ new Set(),
  );
  const [overlay, dispatchOverlay] = React.useReducer(chatOverlayReducer, NO_OVERLAY);
  const overlayRef = React.useRef(overlay);
  overlayRef.current = overlay;
  const [migrateRows, setMigrateRows] = React.useState<MigratePickerRow[] | null>(null);
  const [migrateChecked, setMigrateChecked] = React.useState<Set<string>>(
    /* @__PURE__ */ new Set(),
  );
  const [migratePending, setMigratePending] = React.useState<MigratePickerRow[]>([]);
  const [migrateHintAgent, setMigrateHintAgent] = React.useState<string | null>(null);
  const permissionOverlayFocusRef = React.useRef<PermissionFocus | null>(null);
  React.useEffect(() => {
    if (overlay.kind === 'permission') {
      if (permissionOverlayFocusRef.current?.overlay !== overlay) {
        permissionOverlayFocusRef.current = { overlay, index: overlay.index };
      }
    } else {
      permissionOverlayFocusRef.current = null;
    }
  }, [overlay]);
  const permissionResyncRef = React.useRef<PermissionResync | null>(null);
  React.useEffect(() => {
    if (overlay.kind !== 'permission') {
      permissionResyncRef.current = null;
      return;
    }
    let live: PermissionPresetSnapshot;
    try {
      live = channel3.permissionPresets();
    } catch {
      return;
    }
    const seen = permissionResyncRef.current;
    if (seen?.overlay === overlay && seen.live === live) return;
    permissionResyncRef.current = { overlay, live };
    const values = (snapshot4: PermissionPresetSnapshot) =>
      snapshot4.options.map((option) => option.value).join('\n');
    if (
      values(live) === values(overlay.snapshot) &&
      live.availability === overlay.snapshot.availability &&
      live.current?.value === overlay.snapshot.current?.value &&
      live.current?.kind === overlay.snapshot.current?.kind &&
      live.autoConfirmed === overlay.snapshot.autoConfirmed
    )
      return;
    if (live.availability === 'unavailable' || live.options.length === 0) {
      dispatchOverlay({ type: 'close-if', kind: 'permission' });
      return;
    }
    const focusIndex =
      permissionOverlayFocusRef.current?.overlay === overlay
        ? permissionOverlayFocusRef.current.index
        : overlay.index;
    const focused =
      overlay.confirm === true
        ? PERMISSION_PRESET_AUTO
        : overlay.snapshot.options[focusIndex]?.value;
    const liveCurrent = live.current?.kind === 'preset' ? live.current.value : void 0;
    const index =
      [focused, liveCurrent]
        .map((value) => live.options.findIndex((option) => option.value === value))
        .find((found) => found >= 0) ?? Math.min(1, live.options.length - 1);
    const confirm =
      overlay.confirm === true &&
      live.options.some((option) => option.value === PERMISSION_PRESET_AUTO);
    if (overlay.confirm === true && !confirm)
      channel3.notify(t('permission-auto-unavailable'), { color: 'warning' });
    dispatchOverlay({
      type: 'open-if',
      overlay: {
        kind: 'permission',
        index,
        snapshot: clonePermissionPresetSnapshot(live),
        ...(confirm ? { confirm } : {}),
      },
      when: ['permission'],
    });
  });
  const [models, setModels] = React.useState<readonly LlmModelInfo[]>([]);
  const [modelsLoading, setModelsLoading] = React.useState(false);
  const modelCatalogGeneration = React.useRef(0);
  const [providerInfos, setProviderInfos] = React.useState<readonly LlmProviderInfo[]>([]);
  const modelProviderTabs = channel3.backendCapabilities?.modelRoutes !== 'backend';
  const recentsBackend = channel3.backendCapabilities?.backendId;
  const [modelRecents, setModelRecents] = React.useState<readonly ModelRecentsRef[]>(() =>
    modelProviderTabs ? readModelRecents(void 0, recentsBackend) : [],
  );
  const switchModelRecorded = (provider: string, id: string, name?: string): Promise<boolean> => {
    if (name !== void 0) channel3.notify(t('model-switching', { name }));
    return channel3.switchModel(provider, id).then((ok) => {
      if (!ok) return ok;
      if (name !== void 0) channel3.notify(t('model-switched', { name }));
      if (modelProviderTabs)
        setModelRecents(recordModelUse({ provider, id }, void 0, recentsBackend));
      return ok;
    });
  };
  const refreshProviderCatalog = React.useCallback(() => {
    channel3.invalidateModelCompletion();
    const generation = ++modelCatalogGeneration.current;
    void channel3
      .listModels()
      .then((list) => {
        if (generation === modelCatalogGeneration.current) setModels(list);
      })
      .catch(() => void 0);
    void channel3
      .listProviders()
      .then((list) => {
        if (generation === modelCatalogGeneration.current) setProviderInfos(list);
      })
      .catch(() => {
        if (generation === modelCatalogGeneration.current) setProviderInfos([]);
      });
  }, [channel3]);
  const onboardingSignIn = React.useCallback(
    (provider: string) => {
      const oauth = channel3.providerSetup()?.oauth;
      if (oauth === void 0) {
        channel3.notify(t('provider-oauth-unmounted', { provider }), {
          color: 'warning',
          timeoutMs: 8e3,
        });
        return Promise.resolve('failed');
      }
      return lazyRunOAuthLogin(
        {
          ask: (
            request: Parameters<QuestionStore['ask']>[0],
            options?: Parameters<QuestionStore['ask']>[1],
          ) => questionStore.ask(request, options),
          notify: (text: string, options?: Parameters<Channel['notify']>[1]) =>
            channel3.notify(text, options),
          pushLocal: (title: string, lines: readonly string[]) => channel3.pushLocal(title, lines),
        },
        oauth,
        provider,
      )
        .then((outcome) => {
          if (outcome === 'added' || outcome === 'signed-out') refreshProviderCatalog();
          return outcome;
        })
        .catch(() => 'failed');
    },
    [channel3, questionStore, refreshProviderCatalog],
  );
  const runProviderSetup = React.useCallback(() => {
    const host2 = channel3.providerSetup();
    if (host2 === void 0) {
      channel3.notify(t('provider-unavailable'), { color: 'warning', timeoutMs: 8e3 });
      return Promise.resolve('failed');
    }
    return lazyRunProviderWizard({
      host: host2,
      ask: (
        request: Parameters<QuestionStore['ask']>[0],
        options?: Parameters<QuestionStore['ask']>[1],
      ) => questionStore.ask(request, options),
      notify: (text: string, options?: Parameters<Channel['notify']>[1]) =>
        channel3.notify(text, options),
      pushLocal: (title: string, lines: readonly string[]) => channel3.pushLocal(title, lines),
      working: () => channel3.working,
      switchModel: (provider: string, model: string) => switchModelRecorded(provider, model),
      currentModel: () => channel3.model,
    })
      .then((outcome) => {
        if (
          outcome === 'added' ||
          outcome === 'updated' ||
          outcome === 'deleted' ||
          outcome === 'signed-out'
        ) {
          refreshProviderCatalog();
        }
        return outcome;
      })
      .catch(() => 'failed');
  }, [channel3, questionStore, refreshProviderCatalog, switchModelRecorded]);
  const modelPicker = useModelPicker({
    channel: channel3,
    models,
    providers: providerInfos,
    recents: modelProviderTabs ? modelRecents : void 0,
    open: overlay.kind === 'model',
    onCancel: () => dispatchOverlay({ type: 'close-if', kind: 'model' }),
    onPick: (model, effort) => {
      dispatchOverlay({ type: 'close-if', kind: 'model' });
      void switchModelRecorded(model.provider, model.id, model.name).then((ok) => {
        if (ok && effort !== void 0) return channel3.setEffort(effort);
      });
    },
  });
  const [skillsList, setSkillsList] = React.useState<readonly SkillInfo[] | null>(null);
  const recoveryRemountOnBoot = consumeBoundaryRecoveryRemount();
  const heldBootScreensRef = React.useRef<{ home: boolean; onboarding: boolean } | undefined>(
    channel3.ready === false && !recoveryRemountOnBoot
      ? { home: openHomeOnBoot === true, onboarding: onboardingOnBoot === true }
      : void 0,
  );
  const [supervisorOpen, setSupervisorOpen] = React.useState(
    openHomeOnBoot === true && !recoveryRemountOnBoot && channel3.ready !== false,
  );
  const overlayCommandNames = React.useMemo(
    () => /* @__PURE__ */ new Set(['model', 'effort', 'plan', 'preset', 'permission']),
    [],
  );
  const pushPluginLocal = (lines: readonly string[]): void => {
    channel3.pushLocal('/plugin', lines, { preserveWhitespace: true });
  };
  const pushPluginReport = (rawInput: string): void => {
    const originAgentBinding = channel3.agentBindingGeneration;
    void channel3.pluginsInfo(rawInput).then((lines) => {
      if (channel3.agentBindingGeneration !== originAgentBinding) return;
      pushPluginLocal(lines);
    });
  };
  const [pluginWriteRevision, setPluginWriteRevision] = React.useState(0);
  const bumpPluginWriteRevision = () => {
    setPluginWriteRevision((r) => r + 1);
  };
  const pluginInstall = usePluginWriteFlow<PluginInstallStep, PluginInstallFlow>({
    overlayKind: 'plugin-install',
    overlay,
    dispatchOverlay,
    pushLocal: pushPluginLocal,
    initialStep: { kind: 'done' },
    // 装了半截就关浮层会把 profile 留在半装状态：取消由服务自己结算（回滚）。
    cancelOnClose: (flow: PluginInstallFlow) => flow.cancel(),
    failureLine: (error) =>
      t('plugins-install-failed', { reason: cleanScalarText(error, COMMAND_RESULT_CELLS) }),
    onDone: bumpPluginWriteRevision,
  });
  const startPluginInstall = (rawArgs: string): boolean => {
    const flow = onPluginInstall?.(rawArgs, {
      binding: () => channel3.agentBindingGeneration,
      // 回合运行中改 profile 会触发应用／HMR：门禁在流程里（inspect 之前与写入之前各查一次）。
      busy: () => channel3.working,
      onLines: pushPluginLocal,
    });
    if (flow === void 0) return false;
    pluginInstall.start(flow, flow.begin());
    return true;
  };
  const cancelPluginInstall = () => {
    const view = pluginInstall.view;
    if (view === void 0) return;
    pluginInstall.run(view.flow.cancel());
  };
  const pluginManage = usePluginWriteFlow<PluginManageStep, PluginManageFlow>({
    overlayKind: 'plugin-manage',
    overlay,
    dispatchOverlay,
    pushLocal: pushPluginLocal,
    initialStep: { kind: 'done' },
    failureLine: (error) =>
      t('plugins-manage-failed', { reason: cleanScalarText(error, COMMAND_RESULT_CELLS) }),
    onDone: bumpPluginWriteRevision,
  });
  const teamMembers = () => {
    const team = channel3.team;
    return team === void 0
      ? { total: 0, active: 0, unseen: 0 }
      : teamMemberCounts(team, [...channel3.subagents], channel3.sessionId);
  };
  const startPluginManage = (rawArgs: string): boolean => {
    const flow = onPluginManage?.(rawArgs, {
      binding: () => channel3.agentBindingGeneration,
      // 回合运行中改 profile 会触发应用／HMR：门禁在流程里（解析之前与写入之前各查一次）。
      busy: () => channel3.working,
      onLines: pushPluginLocal,
      teamActiveMembers: teamMembers,
    });
    if (flow === void 0) return false;
    pluginManage.start(flow, flow.begin());
    return true;
  };
  const managePluginRef = React.useRef<
    (action: 'enable' | 'disable' | 'remove', target: string) => void
  >(() => void 0);
  managePluginRef.current = (action, target) => {
    if (overlay.kind !== 'none') return;
    const rawArgs = `${action} ${target}`;
    if (startPluginManage(rawArgs)) return;
    const originAgentBinding = channel3.agentBindingGeneration;
    void channel3.pluginsInfo(rawArgs).then((lines) => {
      if (channel3.agentBindingGeneration !== originAgentBinding) return;
      pushPluginLocal(lines);
    });
  };
  const handleManagePlugin = React.useCallback(
    (action: 'enable' | 'disable' | 'remove', target: string) => {
      managePluginRef.current(action, target);
    },
    [],
  );
  const installPluginRef = React.useRef<() => void>(() => void 0);
  installPluginRef.current = () => {
    if (overlay.kind !== 'none') return;
    sidePanelRef.current?.focusChat();
    if (promptControllerRef.current?.hasText() === true) {
      channel3.notify(t('plugins-panel-install-prompt-busy'), { timeoutMs: 4e3 });
      return;
    }
    setHistoryFill('/plugin install ');
  };
  const handleInstallPlugin = React.useCallback(() => {
    installPluginRef.current();
  }, []);
  const showPluginDiagnosticsRef = React.useRef<() => void>(() => void 0);
  showPluginDiagnosticsRef.current = () => {
    sidePanelRef.current?.focusChat();
    pushPluginReport('');
  };
  const handleShowPluginDiagnostics = React.useCallback(() => {
    showPluginDiagnosticsRef.current();
  }, []);
  const host = channel3.backendChannels?.();
  const {
    rows: channelRows,
    open: openChannelPicker,
    pick: pickChannel,
    setMode: runBackendModeCommand,
  } = useBackendChannels({
    channel: channel3,
    host,
    questionStore,
    dispatchOverlay,
    onRestartFreshSession,
    runOAuthLogin: lazyRunOAuthLogin,
  });
  const [onboardingOpen, setOnboardingOpen] = React.useState(
    onboardingOnBoot === true && !recoveryRemountOnBoot && channel3.ready !== false,
  );
  const [onboardingPending, setOnboardingPending] = React.useState(
    onboardingOnBoot === true && !recoveryRemountOnBoot,
  );
  const brand = resolveBrand(channel3.brand, channel3.backendCapabilities?.backendId);
  React.useEffect(() => {
    setActiveBrand(brand);
  }, [brand]);
  const [treeOpen, setTreeOpen] = React.useState(false);
  const [agentViewReturnId, setAgentViewReturnId] = React.useState<string | undefined>(void 0);
  const subscribeAgentView = React.useCallback(
    (listener: () => void) => channel3.subscribeAgentView?.(listener) ?? NOOP_UNSUBSCRIBE,
    [channel3],
  );
  const agentViewRows = React.useSyncExternalStore<readonly AgentViewRow[]>(
    subscribeAgentView,
    () => channel3.agentViewRows?.() ?? EMPTY_AGENT_VIEW_ROWS,
  );
  let backgroundAgentsNeedingInput = 0;
  for (let i = 0; i < agentViewRows.length; i++) {
    const row = agentViewRows[i];
    if (row.status === 'needs-input' && !row.current) backgroundAgentsNeedingInput++;
  }
  const backgroundToAgentView = React.useCallback(() => {
    agentViewOpenSessionRef.current = channel3.agentId;
    setSupervisorOpen(true);
  }, [channel3]);
  const [settingsOpen, setSettingsOpen] = React.useState(false);
  const channelReady = channel3.ready;
  const channelStartupFailed = channel3.startupFailure !== void 0;
  React.useEffect(() => {
    const held = heldBootScreensRef.current;
    if (held === void 0) return;
    if (channelStartupFailed) {
      heldBootScreensRef.current = void 0;
      return;
    }
    if (channelReady === false) return;
    heldBootScreensRef.current = void 0;
    if (settingsOpen || treeOpen) return;
    if (held.onboarding) setOnboardingOpen(true);
    if (held.home) setSupervisorOpen(true);
  }, [channelReady, channelStartupFailed, settingsOpen, treeOpen]);
  const [workspaceTargets, setWorkspaceTargets] = React.useState<readonly TuiWorkspaceTarget[]>([]);
  const workspaceFlowRequestRef = React.useRef(0);
  const workspaceFlowAbortRef = React.useRef<AbortController | null>(null);
  const [presetOptions, setPresetOptions] = React.useState<readonly PresetOption[]>([]);
  const presetsReady = channel3.ready !== false;
  const presetsServed = !isUnavailableLocalCommand('preset', channel3.backendCapabilities);
  const [effortOptions, setEffortOptions] = React.useState<readonly EffortOption[]>([]);
  const [effortLevelsFallback, setEffortLevelsFallback] = React.useState(false);
  const [themeName, setTheme] = useTheme();
  const { rows: terminalRows } = useTerminalSize();
  const helpCoverScrollRef = React.useRef<ScrollBoxHandle | null>(null);
  const helpCoverViewportHeight = Math.max(3, Math.min(terminalRows - 7, 15));
  const [showAllMessages, setShowAllMessages] = React.useState(false);
  const [minimizedQuestionKey, setMinimizedQuestionKey] = React.useState<string | null>(null);
  const questionMinimized =
    questionSnapshot !== null && minimizedQuestionKey === questionSnapshot.key;
  const [todoCollapsed, setTodoCollapsed] = React.useState(false);
  const [todoFooterOverride, setTodoFooterOverride] = React.useState<
    TodoFooterOverride | undefined
  >(void 0);
  const todoFooterOverrideMatches =
    !channel3.working &&
    todoFooterOverride !== void 0 &&
    todoFooterOverride.agentId === channel3.agentId &&
    todoFooterOverride.goal === channel3.goal &&
    todoFooterOverride.todos === channel3.todos;
  const completedTodoSnapshot = React.useRef<TodoFooterSnapshot | undefined>(void 0);
  if (channel3.goal?.phase !== 'complete') completedTodoSnapshot.current = void 0;
  else if (
    channel3.working ||
    completedTodoSnapshot.current?.goal !== channel3.goal ||
    completedTodoSnapshot.current?.agentId !== channel3.agentId
  ) {
    completedTodoSnapshot.current = {
      agentId: channel3.agentId,
      goal: channel3.goal,
      todos: channel3.todos,
    };
  }
  const completedTodoFooter =
    channel3.goal?.phase === 'complete' &&
    !channel3.working &&
    completedTodoSnapshot.current?.todos === channel3.todos;
  const todoFooterHidden = todoFooterOverrideMatches
    ? todoFooterOverride.hidden
    : completedTodoFooter;
  const toggleTodoFooter = () => {
    if (channel3.working) setTodoCollapsed((previous) => !previous);
    else
      setTodoFooterOverride({
        hidden: !todoFooterHidden,
        agentId: channel3.agentId,
        goal: channel3.goal,
        todos: channel3.todos,
      });
  };
  const [thinkingVisible, setThinkingVisible] = React.useState(true);
  const [historyEntries, setHistoryEntries] = React.useState<HistoryEntry[]>([]);
  const [historyFill, setHistoryFill] = React.useState<string | null>(null);
  const rewindRequestRef = React.useRef(0);
  const [btwOverlayOpen, setBtwOverlayOpen] = React.useState(false);
  const [btwSceneOpen, setBtwSceneOpen] = React.useState(false);
  const btwOverlayThread = React.useSyncExternalStore(btwThreads.subscribe, () =>
    btwOverlayOpen ? btwThreads.get(String(channel3.agentId)) : void 0,
  );
  const closeBtwOverlay = () => {
    btwThreads.abortActive(String(channel3.agentId));
    setBtwOverlayOpen(false);
  };
  const btwSurfaceFree = () =>
    approvalSnapshot === null &&
    dialogSnapshot === null &&
    questionSnapshot === null &&
    overlay.kind === 'none' &&
    !helpOpen &&
    !supervisorOpen &&
    !treeOpen &&
    !settingsOpen &&
    !jobsPanelOpen &&
    !sceneOpen &&
    channel3.pluginScene === void 0 &&
    !subagentDashboardOpen &&
    subagentDetailId === null &&
    !onboardingOpen &&
    !btwSceneOpen &&
    !promptEditorOpen;
  const [recap, setRecap] = React.useState<RecapState | null>(null);
  const recapAbortRef = React.useRef<AbortController | null>(null);
  const closeRecap = () => {
    recapAbortRef.current?.abort();
    recapAbortRef.current = null;
    setRecap(null);
  };
  const autoRecapSessionId = channel3.agentId;
  React.useEffect(() => {
    setRecap(null);
    if (!channel3.autoRecapOnOpen) return;
    if (!channel3.rows.some((row) => row.kind === 'user' || row.kind === 'assistant')) return;
    recapAbortRef.current?.abort();
    const controller = new AbortController();
    recapAbortRef.current = controller;
    const lastUserId = channel3.rows.filter((row) => row.kind === 'user').at(-1)?.id ?? -1;
    setRecap({
      raw: '',
      summary: '',
      error: void 0,
      done: false,
      titleApplied: false,
      auto: true,
      expanded: false,
      rowsAtTrigger: lastUserId,
    });
    void channel3
      .recapRecent({
        signal: controller.signal,
        onText: (delta) => setRecap((prev) => (prev ? { ...prev, raw: prev.raw + delta } : prev)),
      })
      .then((result) => {
        if (controller.signal.aborted) return;
        setRecap((prev) => {
          if (prev === null || !prev.auto) return prev;
          if (result.summary === null) return null;
          return {
            ...prev,
            summary: result.summary,
            title: result.title,
            error: result.error,
            done: true,
          };
        });
      })
      .catch(() => {
        if (!controller.signal.aborted) setRecap(null);
      });
    return () => controller.abort();
  }, [autoRecapSessionId]);
  let lastUserRowId = -1;
  if (recap !== null && recap.auto && recap.rowsAtTrigger !== void 0) {
    const rows = channel3.rows;
    for (let i = rows.length - 1; i >= 0; i--) {
      const row = rows[i];
      if (row.kind === 'user' && row.label !== 'team-message') {
        lastUserRowId = row.id;
        break;
      }
    }
  }
  React.useEffect(() => {
    if (
      recap !== null &&
      recap.auto &&
      recap.rowsAtTrigger !== void 0 &&
      lastUserRowId > recap.rowsAtTrigger
    ) {
      closeRecap();
    }
  }, [lastUserRowId, recap]);
  const repaintTranscript = () => {
    const ink2 = instances.get(process.stdout) ?? instances.values().next().value;
    setTimeout(() => {
      handle?.scrollToBottom();
      ink2?.clearScrollbackAndRedraw();
    }, 0);
  };
  const revealScopeRef = React.useRef<string | undefined>(void 0);
  if (revealScopeRef.current === void 0)
    revealScopeRef.current = `chat-root-${++revealRootSequence}`;
  const bindingGeneration = channel3.agentBindingGeneration;
  const revealScope = `${revealScopeRef.current}:b${bindingGeneration}`;
  React.useEffect(() => () => resetRevealSession(revealScope), [revealScope]);
  const lastAgentIdRef = React.useRef<string | undefined>(void 0);
  const lastResetScopeRef = React.useRef(revealScope);
  React.useEffect(() => {
    const id = channel3.agentId;
    if (lastAgentIdRef.current === void 0) {
      lastAgentIdRef.current = id;
      return;
    }
    if (lastAgentIdRef.current === id) return;
    lastAgentIdRef.current = id;
    const sameKeyspace = lastResetScopeRef.current === revealScope;
    lastResetScopeRef.current = revealScope;
    if (sameKeyspace) resetRevealSession(revealScope);
    setExpanded(false);
    setExpandedRows(/* @__PURE__ */ new Set());
    setSelectedId(null);
    setSelectionActive(false);
    setShowAllMessages(false);
    setLoadedContextOpen(false);
    setSearchQuery('');
    setSearchCursor(0);
    setSearchCount(0);
    setSearchCurrent(0);
    setBtwOverlayOpen(false);
    repaintTranscript();
  }, [channel3.agentId]);
  const agentViewOpenSessionRef = React.useRef<string | undefined>(void 0);
  const suppressLogoIntroRef = React.useRef(false);
  const [subagentDashboardOpen, setSubagentDashboardOpen] = React.useState(false);
  const [jobsPanelOpen, setJobsPanelOpen] = React.useState(false);
  const [jobsPanelFocusId, setJobsPanelFocusId] = React.useState<string | null>(null);
  const sidePanelRef = React.useRef<SidePanelController | null>(null);
  const openJobsPanel = React.useCallback((focusId?: string) => {
    const sidePanel2 = sidePanelRef.current;
    if (sidePanel2 !== null && sidePanel2.split && sidePanel2.enabledPanelIds.includes('jobs')) {
      if (typeof focusId === 'string' && focusId !== '') jobsFocusStore.request(focusId);
      sidePanel2.openPanel('jobs', { focus: true });
      return;
    }
    if (typeof focusId === 'string' && focusId !== '') setJobsPanelFocusId(focusId);
    setJobsPanelOpen(true);
  }, []);
  const jobControlRef = React.useRef(channel3.jobControl);
  jobControlRef.current = channel3.jobControl;
  const jobOutputWatchable = typeof channel3.jobControl?.watchOutput === 'function';
  const watchJobOutput = React.useMemo(
    () =>
      jobOutputWatchable
        ? (id: string) => jobControlRef.current?.watchOutput?.(id) ?? (() => void 0)
        : void 0,
    [jobOutputWatchable],
  );
  const openSubagentDashboard = React.useCallback(() => {
    const sidePanel2 = sidePanelRef.current;
    if (
      sidePanel2 !== null &&
      sidePanel2.split &&
      sidePanel2.enabledPanelIds.includes('subagents')
    ) {
      sidePanel2.openPanel('subagents', { focus: true });
      return;
    }
    setSubagentDashboardOpen(true);
  }, []);
  const [subagentDetailId, setSubagentDetailId] = React.useState<string | null>(null);
  const [agentView, setAgentView] = React.useState<AgentViewState | null>(null);
  const openAgentView = React.useCallback((agentId: string, source: AgentViewSource) => {
    setAgentView({ agentId, source });
  }, []);
  const switchViewedAgent = React.useCallback((agentId: string) => {
    setAgentView((prev) => (prev === null ? prev : { ...prev, agentId }));
  }, []);
  const openSubagentViewFromCard = React.useCallback(
    (agentId: string, rowId: number) => {
      openAgentView(agentId, { kind: 'transcript-card', rowId });
    },
    [openAgentView],
  );
  React.useEffect(
    () =>
      agentViewStore.subscribe(() => {
        const request = agentViewStore.get();
        if (request === null) return;
        const source: AgentViewSource =
          request.source === 'agents-dashboard'
            ? { kind: 'agents-dashboard', ...(request.panel ? { panel: true } : {}) }
            : {
                kind: 'agent-detail',
                agentId: request.agentId,
                ...(request.panel ? { panel: true } : {}),
              };
        setAgentView({ agentId: request.agentId, source });
      }),
    [],
  );
  const exitAgentView = React.useCallback((source: AgentViewSource) => {
    setAgentView(null);
    const sidePanel2 = sidePanelRef.current;
    const panelReturn =
      sidePanel2 !== null && sidePanel2.split && sidePanel2.enabledPanelIds.includes('subagents');
    if (source.kind === 'agents-dashboard') {
      if (source.panel === true && panelReturn) sidePanel2.openPanel('subagents', { focus: true });
      else setSubagentDashboardOpen(true);
      return;
    }
    if (source.kind === 'agent-detail') {
      if (source.panel === true && panelReturn) sidePanel2.openPanel('subagents', { focus: true });
      else setSubagentDetailId(source.agentId);
    }
  }, []);
  const [logoNonce, setLogoNonce] = React.useState(0);
  React.useEffect(() => () => recapAbortRef.current?.abort(), []);
  const [sceneOpen, setSceneOpen] = React.useState(false);
  const closeScene = React.useCallback(() => {
    setSceneOpen(false);
  }, []);
  const heldBootScreenPending =
    heldBootScreensRef.current !== void 0 &&
    (heldBootScreensRef.current.onboarding || heldBootScreensRef.current.home);
  const deprecationToastVisible =
    !onboardingOpen && !heldBootScreenPending && channel3.pluginScene === void 0;
  React.useEffect(() => {
    if (!deprecationToastVisible) return;
    for (const hit of takePresetDeprecationNotices()) {
      const message = presetDeprecationMessage(hit.id, hit.resolved);
      if (message !== void 0) channel3.notify(message, { color: 'warning', timeoutMs: 1e4 });
    }
  }, [
    channel3,
    channel3.agentPreset,
    channel3.sessionId,
    agentViewRows.length,
    deprecationToastVisible,
  ]);
  const openScene = React.useCallback(
    (options?: { fullscreen?: boolean }) => {
      seenFailuresRef.current = trajectoryRef.current?.counts.errors ?? 0;
      setTrajectorySeen((previous) => {
        if (!previous) writeTrajectorySeen();
        return true;
      });
      const controller = sidePanelRef.current;
      if (
        options?.fullscreen !== true &&
        controller !== null &&
        controller.split &&
        controller.enabledPanelIds.includes('trajectory')
      ) {
        controller.openPanel('trajectory', { focus: true });
        return;
      }
      setSceneOpen(true);
    },
    [channel3],
  );
  const closeHome = React.useCallback(() => {
    suppressLogoIntroRef.current = true;
    markHomeSeen();
    const returnTo = agentViewReturnId;
    setAgentViewReturnId(void 0);
    setSupervisorOpen(false);
    if (returnTo !== void 0 && returnTo !== channel3.agentId) {
      void channel3
        .resumeTo(returnTo)
        .then((result) => {
          if (result.ok) repaintTranscript();
        })
        .catch(() => void 0);
    }
  }, [agentViewReturnId, channel3, repaintTranscript]);
  const closeOnboarding = React.useCallback(
    (outcome: 'skipped' | 'done') => {
      setOnboardingOpen(false);
      clearOnboardingDraft();
      if (outcome === 'done') {
        const written = markOnboardingDone();
        setOnboardingPending(false);
        channel3.notify(t(written ? 'onboarding-finished' : 'onboarding-write-failed'), {
          color: written ? 'success' : 'warning',
          timeoutMs: written ? 3e3 : 6e3,
        });
      } else {
        channel3.notify(t('onboarding-skipped'), { timeoutMs: 4e3 });
      }
    },
    [channel3],
  );
  const loadedContextVisible = channel3.rows.length === 0 && channel3.loadedContext !== void 0;
  const [loadedContextOpen, setLoadedContextOpen] = React.useState(false);
  const toggleLoadedContext = React.useCallback(() => {
    setLoadedContextOpen((previous) => !previous);
  }, []);
  const renderedLoadedContextOpen = React.useRef(loadedContextOpen);
  React.useLayoutEffect(() => {
    if (renderedLoadedContextOpen.current === loadedContextOpen) return;
    renderedLoadedContextOpen.current = loadedContextOpen;
    const ink2 = instances.get(process.stdout) ?? instances.values().next().value;
    ink2?.invalidatePrevFrame();
    ink2?.reanchorViewport();
  }, [loadedContextOpen]);
  const currentCwd = sessionWorkingDirectory(channel3);
  const cwdRef = React.useRef(currentCwd);
  React.useEffect(() => {
    cwdRef.current = currentCwd;
  }, [currentCwd]);
  const openFileActions = React.useCallback(
    (rawPath: string, when?: readonly ChatOverlay['kind'][]) => {
      const resolved = resolveTargetPath(rawPath, cwdRef.current);
      let isDir = false;
      try {
        isDir = statSync(resolved).isDirectory();
      } catch {
        isDir = false;
      }
      const fileActions: ChatOverlay = { kind: 'file-actions', path: resolved, index: 0, isDir };
      dispatchOverlay(
        when === void 0
          ? { type: 'open', overlay: fileActions }
          : { type: 'open-if', overlay: fileActions, when },
      );
    },
    [],
  );
  const runFileAction = React.useCallback(
    (index: number, path: string) => {
      if (index === 0) openFile(path);
      else if (index === 1) revealInFileManager(path);
      else
        void setClipboard(path).then((raw) => {
          if (raw) writeRaw?.(raw);
        });
    },
    [writeRaw],
  );
  const openImagePreview = React.useCallback(
    (image: TranscriptImage, title?: string) => {
      const gallery: { image: TranscriptImage; title?: string }[] = channel3.rows.flatMap((row) =>
        (row.images ?? []).map((image2) => ({ image: image2 })),
      );
      let index = gallery.findIndex((entry2) => entry2.image === image);
      if (index < 0) {
        index = gallery.length;
        gallery.push({ image, title });
      }
      dispatchOverlay({
        type: 'open',
        overlay: {
          kind: 'image-preview',
          image,
          gallery,
          index,
          ...(title === void 0 ? {} : { title }),
        },
      });
    },
    [channel3],
  );
  const openPresentedImage = React.useCallback(
    (rawPath: string) => {
      const path = resolveTargetPath(rawPath, cwdRef.current);
      const generation = previewGenerationRef.current;
      const request = ++presentedImageRequestRef.current;
      const openedFrom = overlayRef.current.kind;
      void presentedImageFacade(path).then((image) => {
        if (
          request !== presentedImageRequestRef.current ||
          previewGenerationRef.current !== generation
        )
          return;
        if (image === void 0) {
          openFileActions(path, [openedFrom]);
          return;
        }
        dispatchOverlay({
          type: 'open-if',
          when: [openedFrom],
          overlay: {
            kind: 'image-preview',
            image,
            gallery: [{ image }],
            index: 0,
            title: t('tool-name-present'),
          },
        });
      });
    },
    [openFileActions],
  );
  const openMathPreview = React.useCallback(
    (preview3: MathPreviewRequest) => {
      const scaled: MathRenderRequest = {
        ...preview3.request,
        cellSize: {
          width: preview3.request.cellSize.width * MATH_PREVIEW_SCALE,
          height: preview3.request.cellSize.height * MATH_PREVIEW_SCALE,
        },
        maxColumns: Math.min(
          preview3.request.maxColumns * MATH_PREVIEW_SCALE,
          MATH_PREVIEW_MAX_COLUMNS,
        ),
        maxRows: Math.min(preview3.request.maxRows * MATH_PREVIEW_SCALE, MATH_PREVIEW_MAX_ROWS),
      };
      const image = {
        id: `math:${preview3.tex}`,
        width: preview3.source.width,
        height: preview3.source.height,
        name: preview3.tex,
        mediaType: 'image/png',
        read: async () => {
          const [{ renderMathRaster: renderMathRaster2 }, { rasterToPng: rasterToPng2 }] =
            await Promise.all([import('../math/renderer'), import('../components/math-preview')]);
          const rendered = await renderMathRaster2(scaled);
          return rasterToPng2(rendered.ok ? rendered.raster.source : preview3.source);
        },
      };
      openImagePreview(image, preview3.tex);
    },
    [openImagePreview],
  );
  React.useEffect(() => {
    let disposed = false;
    let clearOpener:
      ((next: ((request: MathPreviewRequest) => void) | undefined) => void) | undefined;
    void import('../components/math-preview')
      .then(({ setMathPreviewOpener: setMathPreviewOpener2 }) => {
        if (disposed) return;
        clearOpener = setMathPreviewOpener2;
        setMathPreviewOpener2(openMathPreview);
      })
      .catch(() => void 0);
    return () => {
      disposed = true;
      clearOpener?.(void 0);
    };
  }, [openMathPreview]);
  const previewBindingGeneration =
    channel3.agentBindingGeneration ?? channel3.stagedImageGeneration?.() ?? 0;
  const previewGenerationRef = React.useRef(previewBindingGeneration);
  const presentedImageRequestRef = React.useRef(0);
  const imagePreviewOwned = previewGenerationRef.current === previewBindingGeneration;
  React.useEffect(() => {
    if (previewGenerationRef.current === previewBindingGeneration) return;
    previewGenerationRef.current = previewBindingGeneration;
    dispatchOverlay({ type: 'close-if', kind: 'image-preview' });
  }, [previewBindingGeneration]);
  const previewBlocked =
    questionSnapshot !== null || approvalSnapshot !== null || dialogSnapshot !== null;
  React.useEffect(() => {
    if (overlay.kind === 'image-preview' && previewBlocked) {
      dispatchOverlay({ type: 'close-if', kind: 'image-preview' });
    }
  }, [overlay.kind, previewBlocked]);
  const [caretPreview, setCaretPreview] = React.useState<{
    image: TranscriptImage;
    title?: string;
  } | null>(null);
  const [peekSuppressed, setPeekSuppressed] = React.useState<string | null>(null);
  const handleCaretImage = React.useCallback(
    (image: TranscriptImage | undefined, title: string | undefined, reason: 'caret' | 'click') => {
      if (image === void 0) {
        setCaretPreview(null);
        setPeekSuppressed(null);
        return;
      }
      setCaretPreview({ image, ...(title === void 0 ? {} : { title }) });
      const key = peekKey(image, title);
      setPeekSuppressed((current2) => (reason === 'click' || current2 !== key ? null : current2));
    },
    [],
  );
  const peekPreview =
    !previewBlocked &&
    overlay.kind === 'none' &&
    caretPreview !== null &&
    peekSuppressed !== peekKey(caretPreview.image, caretPreview.title)
      ? caretPreview
      : null;
  const dismissPeek = () => {
    if (peekPreview !== null) setPeekSuppressed(peekKey(peekPreview.image, peekPreview.title));
  };
  const activePreview =
    !previewBlocked && overlay.kind === 'image-preview'
      ? {
          image: overlay.image,
          ...(overlay.title === void 0 ? {} : { title: overlay.title }),
          peek: false,
        }
      : peekPreview !== null
        ? { ...peekPreview, peek: true }
        : null;
  const handleOpenTarget = React.useCallback(
    (url: string) => {
      const classification = classifyOpenTarget(url);
      if (classification.kind === 'file-actions') {
        openFileActions(classification.path);
        return;
      }
      if (classification.kind === 'external') {
        openExternal(url);
        return;
      }
    },
    [openFileActions],
  );
  React.useEffect(() => {
    const ink2 = instances.get(process.stdout) ?? instances.values().next().value;
    if (ink2) ink2.onHyperlinkClick = handleOpenTarget;
    return () => {
      const current2 = instances.get(process.stdout) ?? instances.values().next().value;
      if (current2) current2.onHyperlinkClick = void 0;
    };
  }, [handleOpenTarget]);
  const searchActive = overlay.kind === 'search';
  const [searchQuery, setSearchQuery] = React.useState('');
  const [searchCursor, setSearchCursor] = React.useState(0);
  const [searchCount, setSearchCount] = React.useState(0);
  const [searchCurrent, setSearchCurrent] = React.useState(0);
  const searchAnchorRef = React.useRef(0);
  const rowRefsRef = React.useRef(/* @__PURE__ */ new Map<number, DOMElement>());
  const { setQuery: setHighlight } = useSearchHighlight();
  const subscribeScrollHandle = React.useCallback(
    (cb: () => void) => (handle ? handle.subscribe(cb) : NOOP_UNSUBSCRIBE),
    [handle],
  );
  const isSticky = React.useSyncExternalStore(subscribeScrollHandle, () =>
    handle ? handle.isSticky() : true,
  );
  const subscribeTooltipInvalidation = React.useCallback(
    (listener: () => void) => (handle ? handle.subscribe(listener) : () => {}),
    [handle],
  );
  const lastSeenRowIdRef = React.useRef<number | null>(null);
  const [unseenCount, setUnseenCount] = React.useState(0);
  React.useEffect(() => {
    if (isSticky) {
      lastSeenRowIdRef.current = null;
      setUnseenCount(0);
    } else if (lastSeenRowIdRef.current === null) {
      lastSeenRowIdRef.current = channel3.rows.length
        ? channel3.rows[channel3.rows.length - 1].id
        : -1;
    }
  }, [isSticky, channel3.rows]);
  const showPill = !isSticky;
  const exitPendingRef = React.useRef(false);
  const exitTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const ownPromptControllerRef = React.useRef<PromptController | null>(null);
  const promptControllerRef = promptControllerRefProp ?? ownPromptControllerRef;
  const promptDraftRef = React.useRef<PromptDraftCache>({ current: null });
  const channelRef = React.useRef(channel3);
  channelRef.current = channel3;
  React.useEffect(() => {
    return () => {
      const snapshot4 = promptDraftRef.current.current;
      promptDraftRef.current.current = null;
      if (snapshot4 === null) return;
      const queued = /* @__PURE__ */ new Set<string>();
      for (const item of channelRef.current.pending) {
        for (const image of item.images ?? []) queued.add(image.stageId);
      }
      for (const [, stageId] of snapshot4.images) {
        if (queued.has(stageId)) continue;
        if (channelRef.current.hasStagedImage?.(stageId) === true) {
          channelRef.current.discardStagedImage(stageId);
        }
      }
    };
  }, []);
  const draftSessionId = channel3.agentId;
  const draftBindingGeneration = resolveBindingGeneration(channel3);
  const composerImageGeneration = channel3.stagedImageGeneration?.() ?? 0;
  const draftSessionRef = React.useRef<{
    id: string;
    generation: number;
    imageGeneration: number;
  }>({
    id: draftSessionId,
    generation: draftBindingGeneration,
    imageGeneration: composerImageGeneration,
  });
  const pendingFillRef = React.useRef<string | null>(null);
  React.useLayoutEffect(() => {
    const previous = draftSessionRef.current;
    draftSessionRef.current = {
      id: draftSessionId,
      generation: draftBindingGeneration,
      imageGeneration: composerImageGeneration,
    };
    if (previous.id === draftSessionId) return;
    if (previous.id === '' && previous.imageGeneration === composerImageGeneration) {
      const snapshot4 = promptDraftRef.current.current;
      if (snapshot4?.ownerAgentId === '' && snapshot4.bindingGeneration === previous.generation) {
        promptDraftRef.current.current = {
          ...snapshot4,
          ownerAgentId: String(draftSessionId),
          bindingGeneration: draftBindingGeneration,
        };
      }
      return;
    }
    promptDraftRef.current.current = null;
    if (pendingFillRef.current === draftSessionId) {
      pendingFillRef.current = null;
      return;
    }
    promptControllerRef.current?.clear();
  }, [draftSessionId, draftBindingGeneration]);
  const previewGallery =
    activePreview === null
      ? []
      : activePreview.peek
        ? (promptControllerRef.current?.previewImages?.() ?? [activePreview])
        : overlay.kind === 'image-preview'
          ? (overlay.gallery ?? [activePreview])
          : [];
  const previewIndex = activePreview?.peek
    ? previewGallery.findIndex(
        (entry2) =>
          entry2.image.id === activePreview.image.id && entry2.title === activePreview.title,
      )
    : overlay.kind === 'image-preview'
      ? (overlay.index ?? 0)
      : -1;
  const stepPreview = (delta: 1 | -1) => {
    if (!activePreview?.peek) {
      dispatchOverlay({ type: 'image-step', delta });
      return;
    }
    const index = previewIndex + delta;
    const entry2 = previewGallery[index];
    if (!entry2) return;
    setPeekSuppressed(peekKey(activePreview.image, activePreview.title));
    dispatchOverlay({
      type: 'open',
      overlay: { kind: 'image-preview', ...entry2, gallery: previewGallery, index },
    });
  };
  React.useEffect(() => {
    if (!injectControllerRef) return;
    injectControllerRef.current = {
      append: (text) => {
        promptControllerRef.current?.append(text);
      },
      submit: () => {
        const controller = promptControllerRef.current;
        if (!controller) return;
        const text = controller.append('').trim();
        if (text === '' || refusedAtStartup(void 0)) return;
        channel3.submit(text);
        controller.clear();
        channel3.notify(channel3.working ? t('input-sent-after-turn') : t('input-injected'), {
          timeoutMs: 2500,
        });
      },
    };
    return () => {
      injectControllerRef.current = null;
    };
  });
  const requestExit = () => {
    if (exitPendingRef.current) {
      onExit2();
    } else {
      exitPendingRef.current = true;
      channel3.notify(t('exit-press-again'));
      exitTimerRef.current = setTimeout(() => {
        exitPendingRef.current = false;
      }, 3e3);
    }
  };
  React.useEffect(() => {
    return () => {
      if (exitTimerRef.current) clearTimeout(exitTimerRef.current);
    };
  }, []);
  const responseLengthRef = React.useRef(0);
  const uploadTokensRef = React.useRef(0);
  const loadingStartTimeRef = React.useRef(0);
  const totalPausedMsRef = React.useRef(0);
  const pauseStartTimeRef = React.useRef<number | null>(null);
  responseLengthRef.current = channel3.responseChars;
  const lastUploadTokens =
    channel3.lastUsage === void 0
      ? 0
      : channel3.lastUsage.input + channel3.lastUsage.cacheRead + channel3.lastUsage.cacheWrite;
  uploadTokensRef.current = lastUploadTokens;
  loadingStartTimeRef.current = channel3.turnStart;
  const thinkingStatus = useThinkingStatus(channel3.spinnerMode === 'thinking');
  const terminalFocused = useTerminalFocus();
  const { stdout } = useApp();
  React.useLayoutEffect(() => {
    instances.get(stdout)?.invalidatePrevFrame();
  }, [channel3.rows.length, stdout]);
  // 一轮回复落定（working true→false）：思考 ticker/活动行卸载、最后一段流式文本
  // 落定之后做一次整屏擦除重绘，确保流式期间可能积在物理屏空白格上的旧字形被清掉。
  const prevWorkingRef = React.useRef(channel3.working);
  React.useLayoutEffect(() => {
    if (prevWorkingRef.current && !channel3.working) {
      instances.get(stdout)?.invalidatePrevFrame();
    }
    prevWorkingRef.current = channel3.working;
  }, [channel3.working, stdout]);
  // 回复期间的关键帧重绘：流式输出时每秒做一次整屏擦除重绘，任何可能残留在
  // 静止行/空白格上的旧字形都会在 ≤1s 内被清掉，不必等新内容覆盖那格才消失。
  React.useEffect(() => {
    if (!channel3.working) return;
    const timer = setInterval(() => {
      instances.get(stdout)?.invalidatePrevFrame();
    }, 900);
    return () => clearInterval(timer);
  }, [channel3.working, stdout]);
  React.useEffect(() => {
    if (!handle) return;
    return handle.subscribe(() => {
      instances.get(stdout)?.invalidatePrevFrame();
    });
  }, [handle, stdout]);
  const programStatusEnabled = React.useMemo(
    () => supportsProgramStatus(stdout.isTTY === true),
    [stdout],
  );
  const migrateHintShownRef = React.useRef(false);
  React.useEffect(() => {
    setMigrateHintAgent(null);
    if (migrateHintShownRef.current) return;
    let disposed = false;
    let hintTimer: ReturnType<typeof setTimeout> | undefined;
    const timer = setTimeout(() => {
      migrateHintShownRef.current = true;
      void (async () => {
        const newest = await new Promise<ActivitySample[]>((resolve6) => {
          setImmediate(() => {
            if (disposed) {
              resolve6([]);
              return;
            }
            resolve6(
              MIGRATE_HINT_SOURCES.map((source) => ({
                agentId: source.id,
                label: source.label,
                newestMtimeMs: collectNewestMtime(
                  source.roots(),
                  source.fileMatch,
                  source.maxDepth,
                ),
              })),
            );
          });
        });
        if (disposed) return;
        const top = recentAgentsFrom(newest, Date.now())[0];
        if (top !== void 0) {
          channel3.notify(t('migrate-hint-notify', { agent: top.label }), { timeoutMs: 1e4 });
          setMigrateHintAgent(top.agentId);
          hintTimer = setTimeout(
            () => setMigrateHintAgent((current2) => (current2 === top.agentId ? null : current2)),
            1e4,
          );
        }
      })();
    }, 12e3);
    return () => {
      disposed = true;
      clearTimeout(timer);
      if (hintTimer !== void 0) clearTimeout(hintTimer);
    };
  }, [channel3]);
  useCopyOnSelect(
    (text) => channel3.notify(t('copied-chars', { n: text.length }), { timeoutMs: 1500 }),
    // 拒绝过期选区：高亮的行已在原位置被替换
    // （流式覆盖），因此没有复制任何内容 —— 要说明原因，而不是
    // 让高亮悄无声息地消失。
    () => channel3.notify(t('copy-refused-stale'), { timeoutMs: 2500 }),
  );
  const {
    clearSelection: clearMouseSelection,
    hasSelection: hasMouseSelection,
    getState: getMouseSelectionState,
  } = useSelection();
  const programStatusBlocked = React.useMemo<ProgramBlockedPrompt | null>(() => {
    if (approvalSnapshot !== null) {
      const detail = approvalSnapshot.command ?? approvalSnapshot.reason ?? approvalSnapshot.title;
      return {
        kind: 'permission',
        message: t('program-status-approval', {
          tool:
            detail === void 0
              ? approvalSnapshot.toolName
              : `${approvalSnapshot.toolName} | ${detail}`,
        }),
      };
    }
    if (dialogSnapshot !== null) {
      return {
        kind: 'question',
        message: t('program-status-dialog', { title: dialogSnapshot.title }),
      };
    }
    if (questionSnapshot !== null) {
      const { header, question, purpose } = questionSnapshot.question;
      return {
        kind: purpose === 'auth' ? 'auth' : 'question',
        message: t('program-status-question', { question: header ?? question }),
      };
    }
    return null;
  }, [approvalSnapshot, dialogSnapshot, questionSnapshot, lang]);
  useProgramStatus({
    channel: channel3,
    blocked: programStatusBlocked,
    enabled: programStatusEnabled,
  });
  const handleWorkspaceResult = (result: TuiWorkspaceCommandResult): void => {
    workspaceFlowAbortRef.current = null;
    if (result.kind === 'target') {
      dispatchOverlay({ type: 'close-if', kind: 'workspace-flow' });
      void channel3.switchWorkspace(result.target);
      return;
    }
    if (result.choices.length === 0) {
      dispatchOverlay({ type: 'close-if', kind: 'workspace-flow' });
      channel3.notify(t('workspace-command-empty'));
      return;
    }
    dispatchOverlay({
      type: 'open-if',
      overlay: { kind: 'workspace-flow', flow: result, index: 0, busy: false, input: null },
      when: ['none', 'workspace-flow'],
    });
  };
  const runWorkspaceFlowAction = (
    action: (signal: AbortSignal) => TuiWorkspaceCommandResult | Promise<TuiWorkspaceCommandResult>,
  ): void => {
    const request = ++workspaceFlowRequestRef.current;
    const controller = new AbortController();
    workspaceFlowAbortRef.current = controller;
    dispatchOverlay({ type: 'flow-busy', busy: true });
    void Promise.resolve()
      .then(() => action(controller.signal))
      .then((result) => {
        if (request === workspaceFlowRequestRef.current) handleWorkspaceResult(result);
      })
      .catch((error) => {
        if (request !== workspaceFlowRequestRef.current) return;
        workspaceFlowAbortRef.current = null;
        dispatchOverlay({ type: 'flow-busy', busy: false });
        channel3.notify(
          t('workspace-command-failed', {
            err: error instanceof Error ? error.message : String(error),
          }),
          { color: 'error', timeoutMs: 8e3 },
        );
      });
  };
  const workspaceMenuOptions: WorkspaceMenuOption[] = [
    { id: 'resume', label: 'resume', description: t('workspace-menu-resume-desc') },
    { id: 'rename', label: 'rename', description: t('workspace-menu-rename-desc') },
    { id: 'open', label: 'open', description: t('workspace-menu-open-desc') },
    // 可选调用：验证/复现脚本和嵌入方会用桩替换 channel
    // 而不提供 workspace-commands API —— 渲染不得对它们抛出异常
    // （渲染抛出异常会卸载整个 Ink 根节点）。
    ...(channel3.workspaceCommands?.() ?? [])
      .filter((command) => !['resume', 'rename', 'open'].includes(command.name.toLowerCase()))
      .map((command) => ({
        id: command.name,
        label: command.name,
        description: command.description,
      })),
  ];
  const openWorkspaceTarget = (reference: string): void => {
    void channel3
      .resolveWorkspace(reference)
      .then((target) => {
        if (target === void 0) {
          channel3.notify(t('workspace-uri-invalid', { uri: reference }), {
            color: 'error',
            timeoutMs: 8e3,
          });
          return;
        }
        void channel3.switchWorkspace(target);
      })
      .catch((error) => {
        channel3.notify(
          t('workspace-uri-failed', {
            err: error instanceof Error ? error.message : String(error),
          }),
          { color: 'error', timeoutMs: 8e3 },
        );
      });
  };
  const openWorkspaceResume = (): void => {
    void channel3
      .listWorkspaces()
      .then((targets) => {
        if (targets.length === 0) {
          channel3.notify(t('workspace-none'));
          return;
        }
        setWorkspaceTargets(targets);
        dispatchOverlay({
          type: 'open-if',
          overlay: {
            kind: 'workspace-picker',
            index: Math.max(
              0,
              targets.findIndex((target) => target.cwd === channel3.cwd),
            ),
          },
          when: ['none'],
        });
      })
      .catch((error) => {
        channel3.notify(
          t('workspace-list-failed', {
            err: error instanceof Error ? error.message : String(error),
          }),
          { color: 'error' },
        );
      });
  };
  const runWorkspaceMenuOption = (option: WorkspaceMenuOption | undefined): void => {
    dispatchOverlay({ type: 'close-if', kind: 'workspace-menu' });
    if (option === void 0) return;
    if (option.id === 'resume') {
      openWorkspaceResume();
    } else if (option.id === 'rename') {
      channel3.notify(t('workspace-rename-usage'));
    } else if (option.id === 'open') {
      channel3.notify(t('workspace-open-usage'));
    } else {
      void channel3
        .runWorkspaceCommand(option.id, '')
        .then((result) => {
          if (result !== void 0) handleWorkspaceResult(result);
        })
        .catch((error) => {
          channel3.notify(
            t('workspace-command-failed', {
              err: error instanceof Error ? error.message : String(error),
            }),
            { color: 'error', timeoutMs: 8e3 },
          );
        });
    }
  };
  const runExternalCommand = (
    name: string,
    rawInput: string,
    images: readonly ComposerImageRef[] = [],
    render?: { report?: boolean; block?: boolean; onSuccess?: () => void },
  ): Promise<boolean> => {
    const originAgentBinding = channel3.agentBindingGeneration;
    return channel3
      .runExternalCommandOutcome(name, rawInput, images)
      .then((outcome) => {
        if (channel3.agentBindingGeneration !== originAgentBinding) return false;
        if (outcome === void 0) {
          channel3.notify(t('command-not-found', { name }), { color: 'error' });
          return false;
        }
        if (outcome.kind !== 'error') render?.onSuccess?.();
        if (render?.report === true) {
          const { lines, truncated } = cleanCommandReport(outcome.text);
          if (truncated) lines.push(t('command-output-truncated'));
          if (lines.length > 0)
            channel3.pushLocal(`/${name}`, lines, { lineLimit: 65536, preserveWhitespace: true });
          if (outcome.kind === 'error') {
            const cleaned = cleanRenderText(outcome.text, COMMAND_RESULT_CELLS);
            if (cleaned !== '') channel3.notify(cleaned, { color: 'error' });
          }
        } else if (render?.block === true && outcome.kind !== 'error') {
          const lines = cleanBlockLines(outcome.text, LOCAL_BLOCK_CELLS);
          if (lines.length > 0)
            channel3.pushLocal(`/${name}`, lines, { lineLimit: LOCAL_BLOCK_CELLS });
        } else {
          const cleaned = cleanRenderText(outcome.text, COMMAND_RESULT_CELLS);
          if (cleaned !== '') {
            channel3.notify(cleaned, outcome.kind === 'error' ? { color: 'error' } : void 0);
          }
        }
        return outcome.consumeDraft;
      })
      .catch((error) => {
        if (channel3.agentBindingGeneration !== originAgentBinding) return false;
        const detail = cleanCommandError(error);
        if (detail !== '') channel3.notify(detail, { color: 'error' });
        return false;
      });
  };
  const runPermissionCommand = (
    rawInput: string,
    images: readonly ComposerImageRef[] = [],
  ): Promise<boolean> => {
    const originAgentBinding = channel3.agentBindingGeneration;
    const mounted = channel3.commandList.some(
      (command) => command.external && command.name === 'permission',
    );
    const run = mounted
      ? channel3.runExternalCommandOutcome('permission', rawInput, images)
      : channel3
          .runPermissionPreset(rawInput.trim())
          .then((ok) => (ok ? { kind: 'success', text: '', consumeDraft: true } : void 0));
    return run
      .then((outcome) => {
        if (channel3.agentBindingGeneration !== originAgentBinding) return false;
        if (outcome === void 0) {
          channel3.notify(t('command-not-found', { name: 'permission' }), { color: 'error' });
          return false;
        }
        const cleaned = cleanRenderText(outcome.text, COMMAND_RESULT_CELLS);
        if (cleaned !== '') {
          channel3.notify(cleaned, outcome.kind === 'error' ? { color: 'error' } : void 0);
        }
        return outcome.consumeDraft;
      })
      .catch((error) => {
        if (channel3.agentBindingGeneration !== originAgentBinding) return false;
        const detail = cleanCommandError(error);
        if (detail !== '') channel3.notify(detail, { color: 'error' });
        return false;
      });
  };
  const applyLang = (lang2: Lang): void => {
    const ok = writeLangPref(lang2);
    setLang(lang2);
    const settingsHost = channel3.settingsHost();
    const tuiView = settingsHost
      ?.listNamespaces()
      .find((entry2) => entry2.ns === channel3.settingsNamespace);
    if (settingsHost !== void 0 && tuiView !== void 0) {
      void settingsHost
        .write(
          channel3.settingsNamespace,
          [{ op: 'set', path: ['lang'], value: lang2 }],
          tuiView.revision,
        )
        .catch(() => {});
    }
    channel3.notify(
      ok ? t('lang-switched', { lang: lang2 }) : t('lang-switch-failed', { lang: lang2 }),
      { color: ok ? 'success' : 'error' },
    );
  };
  const reloadKindLabel = (kind: ReloadKind): string => {
    switch (kind) {
      case 'theme':
        return t('reload-kind-theme');
      case 'lang':
        return t('reload-kind-lang');
      case 'preset':
        return t('reload-kind-preset');
      case 'model':
        return t('reload-kind-model');
      case 'activity':
        return t('reload-kind-activity');
      default:
        return String(kind);
    }
  };
  const collectMigrateRows = (): Promise<MigratePickerRow[]> =>
    import('../view/migrate/picker').then(
      ({ collectMigratePickerRows: collectMigratePickerRows2 }) =>
        new Promise<MigratePickerRow[]>((resolve6) => {
          setImmediate(() => resolve6(collectMigratePickerRows2(Date.now())));
        }),
    );
  const runMigrateChild = async (
    parts2: readonly string[],
  ): Promise<{ code: number | null; out: string }> => {
    const { dirname: dirname7 } = await import('node:path');
    const { fileURLToPath: fileURLToPath8 } = await import('node:url');
    const { resolveOwnBin: resolveOwnBin2 } = await import('../view/migrate/bin-path');
    const bin = resolveOwnBin2(dirname7(fileURLToPath8(import.meta.url)));
    if (bin === void 0) {
      channel3.notify(t('migrate-spawn-failed'), { color: 'error', timeoutMs: 8e3 });
      return { code: -1, out: '' };
    }
    const result = await execFileNoThrow(process.execPath, [bin, 'migrate', ...parts2], {
      timeout: MIGRATE_CHILD_TIMEOUT_MS,
    });
    if (result.code === null) {
      return {
        code: null,
        out: `${result.stdout}${result.stderr}${t('migrate-child-timeout', { minutes: MIGRATE_CHILD_TIMEOUT_MS / 6e4 })}
`,
      };
    }
    if (result.code === 1 && result.stdout === '' && result.stderr === '') {
      channel3.notify(t('migrate-spawn-failed'), { color: 'error', timeoutMs: 8e3 });
    }
    return { code: result.code, out: `${result.stdout}${result.stderr}` };
  };
  const spawnMigrateSources = (rows: readonly MigratePickerRow[], dryRun: boolean): void => {
    const allOut: string[] = [];
    let failures = 0;
    void (async () => {
      const { parseImportSummary: parseImportSummary2 } =
        await import('../view/migrate/picker');
      for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        channel3.notify(
          t(dryRun ? 'migrate-previewing-source' : 'migrate-importing-source', {
            label: row.label,
            i: i + 1,
            n: rows.length,
          }),
          { timeoutMs: 4e3 },
        );
        const { code, out } = await runMigrateChild(
          dryRun ? [row.agentId, '--dry-run'] : [row.agentId],
        );
        allOut.push(
          ...out
            .split('\n')
            .map((line) => cleanRenderText(line, 400))
            .filter(Boolean),
        );
        if (code !== 0) failures += 1;
        const summary = parseImportSummary2(out).find((entry2) => entry2.agentId === row.agentId);
        if (!dryRun && summary !== void 0) {
          channel3.notify(
            t('migrate-source-done', {
              label: row.label,
              imported: summary.imported,
              existing: summary.existing,
            }),
            { timeoutMs: 6e3 },
          );
        }
      }
      const fallbackLine =
        failures > 0
          ? t('migrate-failed', { n: failures })
          : t(dryRun ? 'migrate-all-previewed' : 'migrate-all-done', { n: rows.length });
      channel3.pushLocal('/migrate', allOut.length > 0 ? allOut : [fallbackLine]);
      channel3.notify(
        failures === 0
          ? t(dryRun ? 'migrate-all-previewed' : 'migrate-all-done', { n: rows.length })
          : t('migrate-failed', { n: failures }),
        failures === 0 ? { timeoutMs: 6e3 } : { color: 'error', timeoutMs: 1e4 },
      );
    })();
  };
  const refusedAtStartup = (name?: string): boolean => {
    if (channel3.ready !== false || (name !== void 0 && isBootSafeCommand(name))) return false;
    channel3.notify(
      t('startup-not-ready', { backend: channel3.backendCapabilities.backendLabel }),
      { color: 'warning', timeoutMs: 2500 },
    );
    return true;
  };
  const runCommand = (
    name: string,
    rawInput: string = '',
    images: readonly ComposerImageRef[] = [],
    onTransition?: () => void,
  ): boolean | Promise<boolean> => {
    if (refusedAtStartup(name)) return true;
    switch (name) {
      case 'activity': {
        const parts2 = rawInput.trim().split(/\s+/).filter(Boolean);
        if (parts2[0] === 'status') {
          setHelpOpen(false);
          channel3.pushLocal('/activity', [
            t('activity-current-preset', { name: channel3.activityFrames ?? DEFAULT_PRESET }),
            t('activity-switch-hint'),
            t('activity-persist-hint'),
          ]);
          return true;
        }
        if (parts2[0] === 'frames') {
          setHelpOpen(false);
          if (parts2[1]) {
            channel3.setActivityFrames(parts2[1].toLowerCase());
            return true;
          }
          const current2 = channel3.activityFrames;
          channel3.pushLocal('/activity', [
            t('activity-current-direct', { name: current2 ?? DEFAULT_PRESET }),
            ...PRESET_NAMES.map(
              (name2) =>
                `${name2.padEnd(10)} ${name2 === 'random' ? t('activity-random-each') : FRAME_PRESETS[name2].frames.slice(0, 5).join(' ')}${name2 === current2 ? t('activity-current-marker') : ''}`,
            ),
          ]);
          return true;
        }
        if (parts2.length > 0) {
          channel3.notify(t('activity-usage'), { color: 'warning' });
          return true;
        }
        setHelpOpen(false);
        dispatchOverlay({
          type: 'open',
          overlay: {
            kind: 'activity',
            index: Math.max(0, PRESET_NAMES.indexOf(channel3.activityFrames ?? 'random')),
          },
        });
        return true;
      }
      case 'preset': {
        const parts2 = rawInput.trim().split(/\s+/).filter(Boolean);
        if (parts2[0] === 'status') {
          setHelpOpen(false);
          const deprecationNotice = presetDeprecationMessage(channel3.agentPreset);
          channel3.pushLocal('/preset', [
            t('preset-current', { name: channel3.agentPreset ?? t('preset-roster-missing') }),
            ...(deprecationNotice === void 0 ? [] : [deprecationNotice]),
            t('preset-switch-hint'),
            t('preset-persist-hint'),
            t('preset-lock-hint'),
          ]);
          return true;
        }
        if (parts2.length > 0) {
          setHelpOpen(false);
          void channel3.switchPreset(parts2[0]);
          return true;
        }
        setHelpOpen(false);
        onTransition?.();
        dispatchOverlay({
          type: 'open',
          overlay: {
            kind: 'preset',
            index: Math.max(
              0,
              presetOptions.findIndex((preset) => preset.id === channel3.agentPreset),
            ),
          },
        });
        void channel3.listPresets().then((list) => {
          if (list.length === 0) {
            dispatchOverlay({ type: 'close-if', kind: 'preset' });
            channel3.notify(t('preset-roster-unmounted'), { color: 'warning' });
            return;
          }
          setPresetOptions(list);
          const index = list.findIndex((preset) => preset.id === channel3.agentPreset);
          dispatchOverlay({ type: 'set-index', kind: 'preset', index: index >= 0 ? index : 0 });
        });
        return true;
      }
      case 'effort': {
        const parts2 = rawInput.trim().split(/\s+/).filter(Boolean);
        if (parts2[0] === 'status') {
          setHelpOpen(false);
          channel3.pushLocal('/effort', [
            t('effort-current', { name: channel3.reasoningEffort ?? '-' }),
            t('effort-usage'),
          ]);
          return true;
        }
        if (parts2.length > 0) {
          setHelpOpen(false);
          void channel3.setEffort(parts2[0]);
          return true;
        }
        setHelpOpen(false);
        void channel3.listEfforts().then(({ efforts, defaultEffort, levelsFallback }) => {
          if (efforts.length <= 1) return;
          setEffortOptions(efforts);
          setEffortLevelsFallback(levelsFallback === true);
          const current2 = channel3.reasoningEffort ?? defaultEffort;
          const index = efforts.findIndex((effort) => effort.id === current2);
          dispatchOverlay({
            type: 'open-if',
            overlay: { kind: 'effort', index: index >= 0 ? index : 0 },
            when: ['none'],
          });
        });
        return true;
      }
      case 'lang': {
        const parts2 = rawInput.trim().split(/\s+/).filter(Boolean);
        if (parts2[0] === 'status') {
          setHelpOpen(false);
          channel3.pushLocal('/lang', [
            t('lang-current', { lang: getLang() }),
            t('lang-switch-hint'),
            t('lang-persist-hint'),
          ]);
          return true;
        }
        if (parts2.length > 0) {
          setHelpOpen(false);
          if (isLang(parts2[0])) {
            applyLang(parts2[0]);
          } else {
            channel3.notify(t('lang-unknown', { lang: parts2[0] }), { color: 'error' });
          }
          return true;
        }
        setHelpOpen(false);
        dispatchOverlay({
          type: 'open',
          overlay: { kind: 'lang', index: getLang() === 'zh' ? 0 : 1 },
        });
        return true;
      }
      case 'theme': {
        const parts2 = rawInput.trim().split(/\s+/).filter(Boolean);
        if (parts2[0] === 'status') {
          setHelpOpen(false);
          channel3.pushLocal('/theme', [
            t('theme-current', { name: themeName }),
            // `auto` 通过终端背景检测来解析；显示
            // 它当前映射到哪个调色板。
            ...(themeName === AUTO_THEME_NAME
              ? [t('theme-auto-resolved', { name: getAutoThemeBase() })]
              : []),
            t('theme-switch-hint'),
            t('theme-persist-hint'),
            t('theme-custom-hint'),
          ]);
          return true;
        }
        if (parts2.length > 0) {
          setHelpOpen(false);
          const ok = setTheme(parts2[0]);
          channel3.notify(
            ok
              ? t('theme-switched-saved', { name: parts2[0] })
              : t('theme-unknown', { name: parts2[0] }),
            { color: ok ? 'success' : 'error' },
          );
          return true;
        }
        setHelpOpen(false);
        dispatchOverlay({
          type: 'open',
          overlay: {
            kind: 'theme',
            index: Math.max(
              0,
              listThemeCatalog(themeHost).findIndex((item) => item.name === themeName),
            ),
          },
        });
        return true;
      }
      case 'color': {
        setHelpOpen(false);
        const parts2 = rawInput.trim().split(/\s+/).filter(Boolean);
        if (parts2.length === 0) {
          dispatchOverlay({
            type: 'open',
            overlay: {
              kind: 'color',
              index: Math.max(0, SESSION_COLOR_NAMES.indexOf(channel3.sessionColor)),
            },
          });
          return true;
        }
        if (parts2[0] === 'status') {
          channel3.pushLocal('/color', [
            channel3.sessionColor === ''
              ? t('color-current-none')
              : t('color-current', { name: channel3.sessionColor }),
            t('color-usage', { list: SESSION_COLOR_NAMES.join('/') }),
          ]);
          return true;
        }
        if (parts2[0] === 'reset') {
          channel3.setSessionColor('');
          channel3.notify(t('color-reset'));
          return true;
        }
        const colorName = parts2[0].toLowerCase();
        if (!isValidSessionColor(colorName)) {
          channel3.notify(
            t('color-unknown', { name: colorName, list: SESSION_COLOR_NAMES.join(' | ') }),
            { color: 'error' },
          );
          return true;
        }
        channel3.setSessionColor(colorName);
        channel3.notify(t('color-set', { name: colorName }), { color: 'success' });
        return true;
      }
      case 'new': {
        setHelpOpen(false);
        void channel3.newSession().then((ok) => {
          if (!ok) return;
          setExpanded(false);
          setExpandedRows(/* @__PURE__ */ new Set());
          setStreamViewToggledRows(/* @__PURE__ */ new Set());
          setSelectedId(null);
          setSelectionActive(false);
          setShowAllMessages(false);
          setLoadedContextOpen(false);
          handle?.scrollTo(0);
          channel3.notify(t('new-session-started'));
          const ink2 = instances.get(process.stdout) ?? instances.values().next().value;
          setTimeout(() => {
            handle?.scrollTo(0);
            ink2?.clearScrollbackAndRedraw();
          }, 0);
        });
        return true;
      }
      case 'clear':
        channel3.clear();
        resetRevealSession(revealScope);
        setExpandedRows(/* @__PURE__ */ new Set());
        setStreamViewToggledRows(/* @__PURE__ */ new Set());
        setSelectedId(null);
        setSelectionActive(false);
        return true;
      case 'compact': {
        const compact = channel3.capabilities().compact;
        if (compact.route === 'local') {
          channel3.compact();
          return true;
        }
        if (compact.route === 'registry') return runExternalCommand('compact', rawInput, images);
        channel3.notify(
          t('capability-unavailable', { name: 'compact', reason: t(compact.reasonKey) }),
          { color: 'warning', timeoutMs: 8e3 },
        );
        return true;
      }
      case 'trace':
        setHelpOpen(false);
        openScene();
        return true;
      case 'context': {
        setHelpOpen(false);
        const context = channel3.loadedContext;
        if (context === void 0) {
          channel3.notify(t('context-unavailable'), { color: 'warning' });
          return true;
        }
        channel3.pushLocal('/context', formatLoadedContextReport(context));
        return true;
      }
      case 'help':
        setHelpOpen(true);
        return true;
      case 'model': {
        const parts2 = rawInput.trim().split(/\s+/).filter(Boolean);
        if (parts2.length > 0) {
          setHelpOpen(false);
          const spec = parts2[0];
          const slash = spec.indexOf('/');
          const singleProvider = channel3.backendCapabilities?.modelRoutes === 'backend';
          const provider =
            slash >= 0 ? spec.slice(0, slash) : singleProvider ? channel3.provider : void 0;
          const id = slash >= 0 ? spec.slice(slash + 1) : spec;
          if (provider === void 0 || id.length === 0 || provider.length === 0) {
            channel3.notify(t('model-usage'), { color: 'warning' });
            return true;
          }
          void channel3.listModels().then((list) => {
            const model = list.find((m) => m.provider === provider && m.id === id);
            if (model === void 0) {
              channel3.notify(t('model-unknown', { spec }), { color: 'error', timeoutMs: 8e3 });
              return;
            }
            void switchModelRecorded(provider, id, model.name);
          });
          return true;
        }
        setHelpOpen(false);
        const latestRecent = modelRecents[0];
        if (
          modelProviderTabs &&
          channel3.provider !== '' &&
          channel3.model !== '' &&
          (latestRecent?.provider !== channel3.provider || latestRecent?.id !== channel3.model)
        ) {
          setModelRecents(
            recordModelUse(
              { provider: channel3.provider, id: channel3.model },
              void 0,
              recentsBackend,
            ),
          );
        }
        modelPicker.reset();
        onTransition?.();
        dispatchOverlay({ type: 'open', overlay: { kind: 'model' } });
        setModelsLoading(true);
        const generation = ++modelCatalogGeneration.current;
        void channel3
          .listModels()
          .then((list) => {
            if (generation !== modelCatalogGeneration.current) return;
            setModels(list);
            setModelsLoading(false);
          })
          .catch(() => {
            if (generation !== modelCatalogGeneration.current) return;
            setModelsLoading(false);
            channel3.notify(t('model-load-failed'), { color: 'error' });
          });
        if (modelProviderTabs)
          void channel3
            .listProviders()
            .then((list) => {
              if (generation === modelCatalogGeneration.current) setProviderInfos(list);
            })
            .catch(() => {
              if (generation === modelCatalogGeneration.current) setProviderInfos([]);
            });
        return true;
      }
      case 'skills': {
        const parts2 = rawInput.trim().split(/\s+/).filter(Boolean);
        if (parts2.length > 0) {
          setHelpOpen(false);
          void channel3.listSkills().then((list) => {
            if (list === void 0) {
              channel3.notify(t('skills-load-failed'), { color: 'error' });
              return;
            }
            const skill = list.find((s) => s.name === parts2[0]);
            if (skill === void 0) {
              channel3.notify(t('skills-unknown', { name: parts2[0] }), { color: 'error' });
              return;
            }
            if (skill.userInvocable) setHistoryFill(`/${skill.name} `);
            else
              channel3.notify(t('skills-not-invocable', { name: parts2[0] }), { color: 'warning' });
          });
          return true;
        }
        setHelpOpen(false);
        setSkillsList(null);
        dispatchOverlay({ type: 'open', overlay: { kind: 'skills', index: 0 } });
        void channel3.listSkills().then((list) => {
          if (list === void 0) {
            dispatchOverlay({ type: 'close-if', kind: 'skills' });
            channel3.notify(t('skills-load-failed'), { color: 'error' });
            return;
          }
          setSkillsList(list);
        });
        return true;
      }
      case 'provider': {
        setHelpOpen(false);
        void runProviderSetup();
        return true;
      }
      case 'thinking':
        setHelpOpen(false);
        dispatchOverlay({
          type: 'open',
          overlay: { kind: 'thinking', focus: thinkingVisible ? 0 : 1 },
        });
        return true;
      case 'tokens': {
        const usage = channel3.lastUsage;
        const lines = [];
        if (usage !== void 0) {
          const upload = usage.input + usage.cacheRead + usage.cacheWrite;
          const rate = upload > 0 ? ((usage.cacheRead / upload) * 100).toFixed(1) : '0.0';
          lines.push(
            `${t('tokens-request-upload', {
              upload: formatTokens(upload),
              input: formatTokens(usage.input),
              read: formatTokens(usage.cacheRead),
              write: formatTokens(usage.cacheWrite),
              rate,
            })} | ${t('usage-sampled-at', { time: formatClock(usage.at) })}`,
          );
        }
        const turn = channel3.turnUsage;
        if (turn !== void 0)
          lines.push(`${t('usage-turn-summary')} ${turnUsageParts(turn).join(' | ')}`);
        lines.push(
          t('tokens-session-breakdown', {
            input: formatTokens(channel3.tokens.input),
            output: formatTokens(channel3.tokens.output),
            read: formatTokens(channel3.tokens.cacheRead),
            write: formatTokens(channel3.tokens.cacheWrite),
          }),
        );
        const occupancyLine = contextOccupancyLine(channel3);
        if (occupancyLine !== void 0) lines.push(occupancyLine);
        channel3.notify(lines.join('\n'));
        return true;
      }
      case 'resume':
      /**
       * `/resume`、`/home` 和 `/agentview` 是同一个界面。
       *
       * 它们曾是同一领域的三种实现，却彼此偏离：
       * 同一会话可能被三者同时列出，各自拥有自己的选择
       * 模型，以及各自对打开一个会话意味着什么的理解。保留这三个
       * 命令是为了肌肉记忆，而不是为了三个界面 —— 它们中的每一个
       * 都落在这里，运行在同一个运行时上。
       */
      case 'home': {
        setHelpOpen(false);
        const capabilities = channel3.backendCapabilities;
        const controller = sidePanelRef.current;
        if (
          (capabilities === void 0 || capabilities.commands.includes('workspace')) &&
          controller !== null &&
          controller.split &&
          controller.enabledPanelIds.includes('workspace')
        ) {
          controller.openPanel('workspace', { focus: true });
          return true;
        }
        agentViewOpenSessionRef.current = channel3.agentId;
        setSupervisorOpen(true);
        return true;
      }
      case 'agentview': {
        setHelpOpen(false);
        agentViewOpenSessionRef.current = channel3.agentId;
        setSupervisorOpen(true);
        return true;
      }
      case 'bg':
      case 'background': {
        setHelpOpen(false);
        backgroundToAgentView();
        return true;
      }
      case 'workspace': {
        setHelpOpen(false);
        const trimmed = rawInput.trim();
        const separator = trimmed.search(/\s/u);
        const subcommand = (separator < 0 ? trimmed : trimmed.slice(0, separator)).toLowerCase();
        const input = separator < 0 ? '' : trimmed.slice(separator).trim();
        if (subcommand === '') {
          onTransition?.();
          dispatchOverlay({ type: 'open', overlay: { kind: 'workspace-menu', index: 0 } });
        } else if (subcommand === 'resume') {
          openWorkspaceResume();
        } else if (subcommand === 'rename') {
          if (input.length === 0) channel3.notify(t('workspace-rename-usage'));
          else void channel3.renameWorkspace(input);
        } else if (subcommand === 'open') {
          if (input.length === 0) channel3.notify(t('workspace-open-usage'));
          else openWorkspaceTarget(input);
        } else if (
          channel3
            .workspaceCommands()
            .some(
              (command) =>
                command.name.toLowerCase() === subcommand ||
                command.aliases?.some((alias) => alias.toLowerCase() === subcommand),
            )
        ) {
          void channel3
            .runWorkspaceCommand(subcommand, input)
            .then((result) => {
              if (result !== void 0) handleWorkspaceResult(result);
            })
            .catch((error) => {
              channel3.notify(
                t('workspace-command-failed', {
                  err: error instanceof Error ? error.message : String(error),
                }),
                { color: 'error', timeoutMs: 8e3 },
              );
            });
        } else {
          channel3.notify(t('workspace-command-unknown', { command: subcommand }), {
            color: 'error',
          });
        }
        return true;
      }
      case 'rename': {
        setHelpOpen(false);
        const title = rawInput.trim();
        if (title.length === 0) {
          channel3.pushLocal('/rename', [
            t('rename-current', { title: channel3.sessionTitle || '-' }),
            t('rename-usage'),
          ]);
          return true;
        }
        channel3.renameSession(title);
        channel3.notify(t('rename-done', { title }));
        return true;
      }
      case 'rewind':
        setHelpOpen(false);
        openRewind();
        return true;
      case 'tree': {
        setHelpOpen(false);
        setTreeOpen(true);
        return true;
      }
      case 'fork': {
        setHelpOpen(false);
        void channel3.forkSession();
        return true;
      }
      case 'exit':
      case 'quit':
      case 'q':
        onExit2();
        return true;
      case 'status': {
        const usage = channel3.lastUsage;
        const lines = [
          `${t('status-model', { model: channel3.model })}${channel3.reasoningEffort ? ` | ${capitalize(channel3.reasoningEffort)} effort` : ''}`,
          `${t('status-state', { state: channel3.working ? t('status-working') : t('status-idle') })}`,
          `${t('status-session', { id: channel3.agentId })}`,
          `${t('status-dir', { cwd: displayWorkingDirectory(channel3) })}${channel3.gitBranch ? ` | ${channel3.gitBranch}` : ''}`,
          t('tokens-session-total', {
            input: formatTokens(channel3.tokens.input),
            output: formatTokens(channel3.tokens.output),
          }),
        ];
        if (usage !== void 0) {
          const total = usage.input + usage.cacheRead + usage.cacheWrite;
          const rate = total > 0 ? ((usage.cacheRead / total) * 100).toFixed(1) : '0.0';
          lines.push(
            `${t('cost-cache-rate', { rate, read: formatTokens(usage.cacheRead), write: formatTokens(usage.cacheWrite) })} | ${t('usage-sampled-at', { time: formatClock(usage.at) })}`,
          );
        }
        const turn = channel3.turnUsage;
        if (turn !== void 0)
          lines.push(`${t('usage-turn-summary')} ${turnUsageParts(turn).join(' | ')}`);
        const occupancyLine = contextOccupancyLine(channel3);
        if (occupancyLine !== void 0) lines.push(occupancyLine);
        if (channel3.sessionTitle) lines.push(t('status-title', { title: channel3.sessionTitle }));
        setHelpOpen(false);
        channel3.pushLocal('/status', lines);
        return true;
      }
      case 'cost': {
        const usage = channel3.lastUsage;
        const lines = [
          t('tokens-session-total', {
            input: formatTokens(channel3.tokens.input),
            output: formatTokens(channel3.tokens.output),
          }),
        ];
        if (usage !== void 0) {
          const total = usage.input + usage.cacheRead + usage.cacheWrite;
          const rate = total > 0 ? ((usage.cacheRead / total) * 100).toFixed(1) : '0.0';
          lines.push(
            t('cost-cache-hit-rate', {
              rate,
              read: formatTokens(usage.cacheRead),
              write: formatTokens(usage.cacheWrite),
            }),
          );
        }
        const report = channel3.costReport;
        if (report !== void 0) {
          lines.push(
            `${formatCostReport(report)} | ${t(report.source === 'backend' ? 'cost-source-backend' : 'status-cost-note')}`,
          );
          setHelpOpen(false);
          channel3.pushLocal('/cost', lines);
          return true;
        }
        lines.push(t('cost-note-no-amount'));
        setHelpOpen(false);
        channel3.pushLocal('/cost', lines);
        return true;
      }
      case 'settings': {
        setHelpOpen(false);
        setSettingsOpen(true);
        return true;
      }
      case 'continue': {
        setHelpOpen(false);
        const candidates = agentViewRows.filter(
          (row) => !row.current && row.id !== channel3.agentId && row.title.trim() !== '',
        );
        const latest = candidates.reduce<AgentViewRow | undefined>(
          (acc, row) => (acc === void 0 || row.updatedAt > acc.updatedAt ? row : acc),
          void 0,
        );
        if (latest === void 0) {
          channel3.notify(t('continue-none'), { color: 'error', timeoutMs: 6e3 });
          agentViewOpenSessionRef.current = channel3.agentId;
          setSupervisorOpen(true);
          return true;
        }
        void channel3
          .resumeTo(latest.id)
          .then((result) => {
            if (!result.ok) {
              channel3.notify(t('continue-failed'), { color: 'error', timeoutMs: 8e3 });
              agentViewOpenSessionRef.current = channel3.agentId;
              setSupervisorOpen(true);
              return;
            }
            channel3.notify(t('resume-resumed'));
            suppressLogoIntroRef.current = true;
            setAgentViewReturnId(void 0);
            repaintTranscript();
          })
          .catch(() => {
            channel3.notify(t('continue-failed'), { color: 'error', timeoutMs: 8e3 });
          });
        return true;
      }
      case 'setup': {
        setHelpOpen(false);
        setOnboardingOpen(true);
        return true;
      }
      case 'config': {
        const userHome = process.env.USERPROFILE ?? '';
        const lines = [
          t('doctor-example-config', { path: 'moss tui' }),
          t('doctor-user-config', { path: `${userHome}/.moss/tui/prefs.json` }),
          '',
          t('doctor-launch-hint'),
          t('doctor-route-hint'),
        ];
        setHelpOpen(false);
        channel3.pushLocal('/config', lines);
        return true;
      }
      case 'doctor':
        setHelpOpen(false);
        channel3.pushLocal('/doctor', channel3.doctorInfo());
        return true;
      case 'migrate': {
        setHelpOpen(false);
        void (async () => {
          const [
            { resolveMigrateCommand: resolveMigrateCommand2 },
            { MIGRATION_ADAPTERS: MIGRATION_ADAPTERS2 },
          ] = await Promise.all([
            import('../view/migrate/picker'),
            import('../view/migrate'),
          ]);
          const command = resolveMigrateCommand2(
            rawInput,
            MIGRATION_ADAPTERS2.map((adapter) => adapter.id),
          );
          if (command.kind === 'unknown') {
            channel3.notify(t('migrate-unknown-agent', { agent: command.agentId }), {
              color: 'error',
              timeoutMs: 8e3,
            });
            return;
          }
          if (command.kind === 'usage') {
            channel3.notify(t('migrate-usage'), { color: 'error', timeoutMs: 8e3 });
            return;
          }
          if (command.kind === 'dry-run-needs-source') {
            channel3.notify(t('migrate-dry-run-needs-source'), { color: 'error', timeoutMs: 8e3 });
            return;
          }
          if (command.kind === 'import') {
            const rows = migrateRows ?? (await collectMigrateRows());
            const row = rows.find((candidate) => candidate.agentId === command.agentId);
            if (row === void 0) {
              channel3.notify(t('migrate-unknown-agent', { agent: command.agentId }), {
                color: 'error',
                timeoutMs: 8e3,
              });
              return;
            }
            if (command.dryRun) {
              spawnMigrateSources([row], true);
              return;
            }
            setMigratePending([row]);
            setMigrateChecked(/* @__PURE__ */ new Set([row.agentId]));
            dispatchOverlay({ type: 'open', overlay: { kind: 'migrate-confirm' } });
            return;
          }
          setMigrateRows(null);
          setMigrateChecked(/* @__PURE__ */ new Set());
          dispatchOverlay({ type: 'open', overlay: { kind: 'migrate', index: 0 } });
          void collectMigrateRows().then(setMigrateRows);
        })();
        return true;
      }
      case 'plugin': {
        setHelpOpen(false);
        if (startPluginManage(rawInput)) return true;
        if (startPluginInstall(rawInput)) return true;
        if (
          rawInput.trim() === '' &&
          pluginPanelServiceAvailable(channel3) &&
          sidePanel.splitAvailable &&
          sidePanel.enabledPanelIds.includes('plugins')
        ) {
          sidePanel.openPanel('plugins', { focus: true });
          return true;
        }
        pushPluginReport(rawInput);
        return true;
      }
      case 'team': {
        setHelpOpen(false);
        if (onTeamCommand === void 0) {
          channel3.pushLocal('/team', [t('team-cmd-unavailable')]);
          return true;
        }
        const originAgentBinding = channel3.agentBindingGeneration;
        void onTeamCommand(rawInput, { members: teamMembers }).then(
          (lines) => {
            if (channel3.agentBindingGeneration !== originAgentBinding) return;
            channel3.pushLocal('/team', [...lines]);
          },
          (error) => {
            if (channel3.agentBindingGeneration !== originAgentBinding) return;
            channel3.pushLocal('/team', [
              t('plugins-manage-failed', { reason: cleanCommandError(error) }),
            ]);
          },
        );
        return true;
      }
      case 'export': {
        const target = channel3.exportSession();
        channel3.notify(
          target === null ? t('export-failed') : t('export-saved', { target }),
          target === null ? { color: 'error', timeoutMs: 8e3 } : { timeoutMs: 8e3 },
        );
        return true;
      }
      case 'copy': {
        const index = parseCopyCount(rawInput);
        if (index === void 0) {
          channel3.notify(t('copy-usage'), { color: 'warning', timeoutMs: 4e3 });
          return true;
        }
        let result;
        try {
          result = resolveCopyReply(
            channel3.rows,
            index,
            () => {
              channel3.loadOlder();
              return channel3.rows;
            },
            { working: channel3.working },
          );
        } catch (error) {
          channel3.notify(t('copy-restore-failed', { err: cleanCommandError(error) }), {
            color: 'error',
            timeoutMs: 8e3,
          });
          return true;
        }
        if (result.kind === 'empty') {
          channel3.notify(t('copy-no-reply'), { color: 'warning', timeoutMs: 4e3 });
          return true;
        }
        if (result.kind === 'out-of-range') {
          channel3.notify(t('copy-out-of-range', { count: result.count }), {
            color: 'warning',
            timeoutMs: 4e3,
          });
          return true;
        }
        if (result.kind === 'streaming') {
          channel3.notify(t('copy-streaming'), { color: 'warning', timeoutMs: 4e3 });
          return true;
        }
        if (result.kind === 'folded') {
          channel3.notify(t('copy-folded'), { color: 'warning', timeoutMs: 6e3 });
          return true;
        }
        const text = result.text;
        void setClipboard(text)
          .then((raw) => {
            if (raw) writeRaw?.(raw);
            channel3.notify(t('copied-chars', { n: text.length }), { timeoutMs: 1500 });
          })
          .catch(() => void 0);
        return true;
      }
      case 'init': {
        const backend = channel3.backendInit?.();
        if (backend !== void 0) {
          void backend.run();
          return true;
        }
        const result = channel3.initWorkspace();
        if (result === null) channel3.notify(t('agentsmd-create-failed'), { color: 'error' });
        else if (result === 'exists') channel3.notify(t('agentsmd-exists'));
        else channel3.notify(t('agentsmd-created', { result }));
        return true;
      }
      case 'jobs': {
        setHelpOpen(false);
        if (sidePanel.split && sidePanel.enabledPanelIds.includes('jobs')) {
          sidePanel.openPanel('jobs', { focus: true });
        } else {
          setJobsPanelFocusId(null);
          setJobsPanelOpen(true);
        }
        return true;
      }
      case 'panel': {
        setHelpOpen(false);
        if (rawInput.trim() === '' && sidePanel.splitAvailable && panelPickerRows.length > 0) {
          const current2 = panelPickerRows.findIndex((row) => row.id === sidePanel.activePanelId);
          dispatchOverlay({
            type: 'open',
            overlay: { kind: 'panel', index: Math.max(0, current2) },
          });
          return true;
        }
        if (sidePanel.command(rawInput)) return true;
        const arg = rawInput.trim().toLowerCase();
        const target =
          arg === '' || arg === 'focus' || arg === 'toggle' || arg === 'zoom'
            ? sidePanel.activePanelId
            : arg;
        if (target === 'jobs') {
          setJobsPanelFocusId(null);
          setJobsPanelOpen(true);
          return true;
        }
        if (target === 'subagents') {
          setSubagentDashboardOpen(true);
          return true;
        }
        if (
          arg === 'toggle' ||
          arg === 'focus' ||
          arg === 'zoom' ||
          arg === '' ||
          target !== void 0
        ) {
          channel3.notify(t('panel-unavailable-hint'));
          return true;
        }
        return false;
      }
      case 'agents': {
        setHelpOpen(false);
        const originAgentBinding = channel3.agentBindingGeneration;
        void channel3
          .listSubagents()
          .then((lines) => {
            if (channel3.agentBindingGeneration !== originAgentBinding) return;
            channel3.pushLocal('/agents', lines);
          })
          .catch(() => void 0);
        return true;
      }
      case 'permission': {
        const mounted = channel3.commandList.some(
          (command) => command.external && command.name === 'permission',
        );
        let serviceUsable = false;
        try {
          serviceUsable = channel3.permissionPresets().availability === 'runtime';
        } catch {
          serviceUsable = false;
        }
        const reachable = mounted || serviceUsable;
        const parts2 = rawInput.trim().split(/\s+/).filter(Boolean);
        if (reachable && parts2[0] === 'status') {
          setHelpOpen(false);
          const snapshot4 = channel3.permissionPresets();
          if (snapshot4.options.some((option) => option.value === 'status')) {
            return runPermissionCommand(rawInput, images);
          }
          const currentName =
            snapshot4.availability === 'unavailable'
              ? t('permission-roster-unavailable')
              : (currentPermissionName(snapshot4) ?? '-');
          channel3.pushLocal('/permission', [
            t('permission-current', { name: currentName }),
            t('permission-policy-hint'),
            t('permission-approval-hint'),
            t('permission-root-hint', { cwd: channel3.cwd }),
            t('permission-path-hint'),
          ]);
          return true;
        }
        if (reachable && parts2.length === 0) {
          setHelpOpen(false);
          const snapshot4 = channel3.permissionPresets();
          if (snapshot4.availability === 'unavailable' || snapshot4.options.length === 0) {
            return runPermissionCommand(rawInput, images);
          }
          const currentValue =
            snapshot4.current?.kind === 'preset' ? snapshot4.current.value : void 0;
          const currentIndex =
            currentValue === void 0
              ? -1
              : snapshot4.options.findIndex((option) => option.value === currentValue);
          const index =
            currentIndex >= 0 ? currentIndex : Math.min(1, snapshot4.options.length - 1);
          onTransition?.();
          dispatchOverlay({
            type: 'open',
            overlay: {
              kind: 'permission',
              index,
              snapshot: clonePermissionPresetSnapshot(snapshot4),
            },
          });
          return true;
        }
        if (reachable) {
          setHelpOpen(false);
          return runPermissionCommand(rawInput, images);
        }
        const native = backendPermissionCommand(
          channel3.backendModes?.()?.snapshot(),
          rawInput,
          modeDisplayName(channel3.mode),
        );
        if (native === void 0) return false;
        if (native.kind === 'unknown') {
          channel3.notify(t('permission-mode-unknown', { id: native.id }), { color: 'error' });
          return true;
        }
        setHelpOpen(false);
        if (native.kind === 'status') channel3.pushLocal('/permission', native.lines);
        else if (native.kind === 'picker') {
          onTransition?.();
          dispatchOverlay({ type: 'open', overlay: native.overlay });
        } else void runBackendModeCommand(native.mode.id, native.mode.name);
        return true;
      }
      case 'plan': {
        const plan = channel3.capabilities().plan;
        const mounted = plan.route !== 'none';
        const parts2 = rawInput.trim().split(/\s+/).filter(Boolean);
        const argument = parts2.length === 1 && parts2[0] === 'on' ? '' : rawInput;
        if (mounted && parts2.length === 0) {
          setHelpOpen(false);
          onTransition?.();
          dispatchOverlay({
            type: 'open',
            overlay: { kind: 'plan', index: channel3.mode.plan === true ? 0 : 1 },
          });
          return true;
        }
        if (mounted) {
          setHelpOpen(false);
          return runExternalCommand('plan', argument, images);
        }
        return false;
      }
      case 'add-dir':
        setHelpOpen(false);
        channel3.pushLocal('/add-dir', [
          t('permission-root-hint', { cwd: channel3.cwd }),
          t('permission-path-hint'),
        ]);
        return true;
      case 'hooks':
        setHelpOpen(false);
        channel3.pushLocal('/hooks', [t('hooks-not-mounted'), t('hooks-mount-hint')]);
        return true;
      case 'mcp': {
        setHelpOpen(false);
        const control = channel3.backendMcp?.();
        const request = parseMcpCommand(rawInput);
        if (control !== void 0 && request.kind !== 'status') {
          if (request.kind === 'usage')
            channel3.notify(t('mcp-control-usage'), { color: 'warning' });
          else if (request.kind === 'reconnect') void control.reconnect(request.name);
          else void control.toggle(request.name, request.enabled);
          return true;
        }
        channel3.pushLocal('/mcp', channel3.mcpStatus());
        return true;
      }
      case 'reload': {
        setHelpOpen(false);
        const tuiNamespace = channel3
          .settingsHost()
          ?.listNamespaces()
          .find((entry2) => entry2.ns === channel3.settingsNamespace);
        const plan = planReload({
          envTheme: envThemeOverride(),
          envLang: isLang(process.env.MOSS_TUI_LANG) ? process.env.MOSS_TUI_LANG : void 0,
          themePref: readThemePref(),
          currentTheme: themeName,
          langPref: readLangPref(),
          currentLang: getLang(),
          langOverriddenBySettings: tuiNamespace !== void 0 && hasPath(tuiNamespace.user, ['lang']),
          configuredLang: channel3.configuredLang,
          envPreset: presetOverrideFromEnv(),
          presetPref: readPresetPref(),
          currentPreset: channel3.agentPreset,
          modelPref: readModelPref(),
          currentModel: { provider: channel3.provider, model: channel3.model },
          configuredActivity: channel3.configuredActivityFrames,
          activityPref: readActivityFrames(),
          currentActivity: channel3.activityFrames,
        });
        for (const item of plan.apply) {
          switch (item.kind) {
            case 'theme':
              setTheme(item.to);
              break;
            case 'lang':
              // ReloadApplied 未按 kind 判别 to 的取值，lang 分支的 to 必为 Lang。
              applyLang(item.to as Lang);
              break;
            case 'preset':
              void channel3.switchPreset(item.to);
              break;
            case 'model':
              if (item.route !== void 0) {
                void switchModelRecorded(item.route.provider, item.route.model);
              }
              break;
            case 'activity':
              channel3.setActivityFrames(item.to);
              break;
          }
        }
        const lines = [t('reload-header')];
        for (const item of plan.apply) {
          lines.push(
            t('reload-applied', {
              kind: reloadKindLabel(item.kind),
              from: item.from,
              to: item.to,
            }),
          );
        }
        for (const kind of plan.unchanged) {
          lines.push(t('reload-unchanged', { kind: reloadKindLabel(kind) }));
        }
        for (const skip of plan.skipped) {
          const key =
            skip.reason === 'env-wins'
              ? 'reload-skipped-env'
              : skip.reason === 'config-wins'
                ? 'reload-skipped-config'
                : 'reload-skipped-invalid';
          lines.push(t(key, { kind: reloadKindLabel(skip.kind) }));
        }
        lines.push(t('reload-footer'));
        channel3.pushLocal('/reload', lines);
        return true;
      }
      case 'goal': {
        if (
          channel3.commandList.some((command2) => command2.external && command2.name === 'goal')
        ) {
          setHelpOpen(false);
          return runExternalCommand(name, rawInput, images, { block: rawInput.trim() === '' });
        }
        const goals = channel3.backendGoals?.();
        if (goals === void 0) return false;
        setHelpOpen(false);
        const command = parseGoalCommand(rawInput);
        switch (command.kind) {
          case 'status':
            channel3.pushLocal('/goal', goalStatusLines(channel3.goal), {
              lineLimit: LOCAL_BLOCK_CELLS,
            });
            return true;
          case 'invalid':
            channel3.notify(command.reason, { color: 'error' });
            return Promise.resolve(false);
          case 'set':
            return goals.set(
              command.objective,
              command.tokenBudget === void 0 ? void 0 : { tokenBudget: command.tokenBudget },
            );
          case 'pause':
            return goals.pause();
          case 'resume':
            return goals.resume();
          case 'clear':
            return goals.clear();
        }
      }
      case 'channel': {
        setHelpOpen(false);
        if (overlay.kind === 'channel') dispatchOverlay({ type: 'close' });
        else openChannelPicker();
        return true;
      }
      case 'restart':
        setHelpOpen(false);
        if (onRestart === void 0) {
          channel3.notify(t('restart-unavailable'), { color: 'warning' });
        } else {
          channel3.notify(
            t(channel3.working ? 'restart-during-turn' : 'restart-starting'),
            channel3.working ? { color: 'warning', timeoutMs: 6e3 } : void 0,
          );
          onRestart();
        }
        return true;
      case 'vim': {
        setHelpOpen(false);
        const on2 = promptControllerRef.current?.toggleVim() ?? false;
        channel3.notify(t(on2 ? 'vim-on' : 'vim-off'));
        return true;
      }
      case 'terminal-setup':
        setHelpOpen(false);
        channel3.pushLocal('/terminal-setup', [
          t('terminal-setup-hint'),
          t('terminal-paste-hint', { keys: effectiveComboDisplay('paste') }),
        ]);
        return true;
      case 'recap': {
        setHelpOpen(false);
        recapAbortRef.current?.abort();
        const controller = new AbortController();
        recapAbortRef.current = controller;
        setRecap({
          raw: '',
          summary: '',
          error: void 0,
          done: false,
          titleApplied: false,
          auto: false,
          expanded: true,
        });
        void channel3
          .recapRecent({
            signal: controller.signal,
            onText: (delta) =>
              setRecap((prev) => (prev ? { ...prev, raw: prev.raw + delta } : prev)),
          })
          .then((result) => {
            if (controller.signal.aborted) return;
            setRecap((prev) =>
              prev
                ? {
                    ...prev,
                    summary: result.summary ?? prev.raw,
                    title: result.title,
                    error: result.error,
                    done: true,
                  }
                : prev,
            );
          })
          .catch((error) => {
            if (controller.signal.aborted) return;
            setRecap((prev) =>
              prev
                ? {
                    ...prev,
                    error: error instanceof Error ? error.message : String(error),
                    done: true,
                  }
                : prev,
            );
          });
        return true;
      }
      case 'btw': {
        setHelpOpen(false);
        const question = rawInput.trim();
        if (!question) {
          channel3.notify(t('btw-usage'), { timeoutMs: 3e3 });
          return true;
        }
        const btwResult = btwThreads.submit(
          String(channel3.agentId),
          question,
          (q, options) => channel3.sideQuestion(q, options),
          { recentTurnsLimit: getBtwContextTurns(), contextBudget: getBtwContextBudget() },
        );
        if (!btwResult.ok) {
          channel3.notify(t('btw-thread-busy'), { color: 'warning', timeoutMs: 3e3 });
          return true;
        }
        const btwPanelEnabled = sidePanel.enabledPanelIds.includes('btw');
        if (btwSurfaceFree()) {
          if (btwPanelEnabled && sidePanel.splitAvailable) sidePanel.openPanel('btw');
          else setBtwOverlayOpen(true);
        } else {
          channel3.notify(t('btw-surface-busy'), { color: 'warning', timeoutMs: 4e3 });
        }
        return true;
      }
      case 'timeline': {
        if (
          !channel3.commandList.some((command) => command.external && command.name === 'timeline')
        )
          return false;
        setHelpOpen(false);
        if (rawInput.trim() !== '' && channel3.working) {
          channel3.notify(t(WORKING_GATE_NOTICES.timeline), { color: 'warning' });
          return true;
        }
        return runExternalCommand(name, rawInput, images, {
          report: true,
          onSuccess: requestTaskTimelinePanelOpen,
        });
      }
      case 'tips':
        setHelpOpen(false);
        dispatchOverlay({ type: 'open', overlay: { kind: 'tips' } });
        return true;
      case 'connect':
        setHelpOpen(false);
        channel3.pushLocal('/connect', [t('connect-none')]);
        return true;
      default: {
        const external = channel3.commandList.find(
          (command) => command.external && command.name === name,
        );
        if (external) {
          setHelpOpen(false);
          return runExternalCommand(name, rawInput, images, { report: true });
        }
        return false;
      }
    }
  };
  const selectableRows = selectionActive
    ? channel3.rows.filter((row) => SELECTABLE_KINDS.has(row.kind))
    : NO_ROWS;
  const historyQuery = overlay.kind === 'history' ? overlay.query : '';
  const historyMatches = React.useMemo(() => {
    const q = historyQuery.trim().toLowerCase();
    return q ? historyEntries.filter((e) => e.text.toLowerCase().includes(q)) : historyEntries;
  }, [historyEntries, historyQuery]);
  const rewindRows =
    overlay.kind === 'rewind'
      ? channel3.rows.filter((row) => row.kind === 'user' && row.label === void 0).reverse()
      : NO_ROWS;
  const openRewind = () => {
    if (channel3.backendCapabilities?.rewind === false) {
      channel3.notify(t('capability-unavailable-backend', { name: 'rewind' }), {
        color: 'warning',
        timeoutMs: 4e3,
      });
      return;
    }
    const candidates = channel3.rows
      .filter((row) => row.kind === 'user' && row.label === void 0)
      .reverse();
    if (candidates.length === 0) {
      channel3.notify(t('rewind-none'));
      return;
    }
    rewindRequestRef.current += 1;
    dispatchOverlay({
      type: 'open',
      overlay: { kind: 'rewind', index: 0, confirm: null, modes: null, modeIndex: 0, busy: false },
    });
  };
  const requestRewindConfirm = async (row: ChatRow): Promise<void> => {
    const token = ++rewindRequestRef.current;
    dispatchOverlay({ type: 'rewind-busy', busy: true });
    const decision = await channel3.promptRewind(row);
    if (token !== rewindRequestRef.current) return;
    if (decision === 'cancel') {
      dispatchOverlay({ type: 'rewind-busy', busy: false });
      return;
    }
    dispatchOverlay({ type: 'rewind-decision', confirm: row, modes: decision?.modes ?? null });
  };
  const performRewind = async (row: ChatRow, mode: string | null = null): Promise<void> => {
    const text = await channel3.rewindTo(row, mode);
    if (text !== null) {
      pendingFillRef.current = String(channel3.agentId);
      setHistoryFill(text);
      channel3.notify(t('rewind-done'));
    }
  };
  const trajectoryRef = React.useRef<TrajBuild | null>(null);
  trajectoryRef.current = extendTrajectory(
    trajectoryRef.current,
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- 运行时保护：无头宿主渲染 Chat 时 channel 可能不完整
    channel3.traceEvents?.() ?? NO_EVENTS,
  );
  const trajectory = trajectoryRef.current;
  const { columns: terminalColumns } = useTerminalSize();
  const pageInsetX = usePageInset().x;
  const sidePanel = useSidePanel({
    columns: terminalColumns,
    fullscreen,
    editorOpen: promptEditorOpen,
  });
  const taskTimeline = channel3.timeline;
  useTaskTimelinePanel(taskTimeline, sidePanel.enabledPanelIds);
  const btwPanelOnScreen =
    sidePanel.enabledPanelIds.includes('btw') &&
    sidePanel.split &&
    sidePanel.activePanelId === 'btw';
  const btwOverlayVisible =
    btwOverlayOpen && !btwPanelOnScreen && !promptEditorOpen && questionSnapshot === null;
  const openPanelFullscreen = React.useCallback(
    (panelId: string) => {
      if (panelId === 'jobs') {
        sidePanelRef.current?.focusChat();
        setJobsPanelOpen(true);
        return;
      }
      if (panelId === 'subagents') {
        sidePanelRef.current?.focusChat();
        setSubagentDashboardOpen(true);
        return;
      }
      if (panelId === 'trajectory') {
        sidePanelRef.current?.focusChat();
        openScene({ fullscreen: true });
        return;
      }
      if (panelId === 'workspace') {
        sidePanelRef.current?.focusChat();
        setSupervisorOpen(true);
        return;
      }
      if (panelId === 'btw') {
        sidePanelRef.current?.focusChat();
        setBtwSceneOpen(true);
      }
    },
    [openScene],
  );
  sidePanelRef.current = sidePanel;
  const chatColumns = sidePanel.chatColumns;
  const wakeWidth = miniWakeWidth(chatColumns);
  const panelStoreEntries = React.useSyncExternalStore(panelStore.subscribe, () =>
    panelStore.list(),
  );
  const panelPickerRows = React.useMemo(
    () =>
      sidePanel.enabledPanelIds
        .map((id) => panelStoreEntries.find((entry2) => entry2.definition.id === id))
        .filter((entry2) => entry2 !== void 0)
        .map((entry2) => ({
          id: entry2.definition.id,
          title:
            entry2.definition.titleKey !== void 0
              ? t(entry2.definition.titleKey)
              : (entry2.definition.title ?? entry2.definition.id),
          icon: entry2.definition.icon,
          badge: entry2.badge,
        })),
    [panelStoreEntries, sidePanel.enabledPanelIds, lang],
  );
  const wakeBand = React.useMemo(
    () =>
      wakeWidth === 0
        ? void 0
        : projectWave(trajectory.nodes, Math.min(wakeWidth, trajectory.nodes.length), 'sequence'),
    // 节点数组会被增量折叠就地修改，因此其
    // length 才是真正可靠的依赖；其引用永不变化。
    // oxlint-disable-next-line react-hooks/exhaustive-deps
    [trajectory.nodes, trajectory.counts.rows, wakeWidth],
  );
  const [trajectorySeen, setTrajectorySeen] = React.useState(
    () => trajectorySeenProp ?? readTrajectorySeen(),
  );
  const seenFailuresRef = React.useRef(0);
  const unreadFailures = Math.max(0, trajectory.counts.errors - seenFailuresRef.current);
  const failureHintRowId = React.useMemo(() => {
    if (unreadFailures === 0) return null;
    for (let index = channel3.rows.length - 1; index >= 0; index--) {
      const row = channel3.rows[index];
      if (row?.kind === 'tool' && row.tool?.status === 'error') return row.id;
    }
    return null;
  }, [channel3.rows, channel3.version, unreadFailures]);
  const [forceMountRowId, setForceMountRowId] = React.useState<number | null>(null);
  const seekRow = (rowId: number): void => {
    const el = rowRefsRef.current.get(rowId);
    if (el) {
      handle?.scrollToElement(el);
      return;
    }
    setForceMountRowId(rowId);
  };
  const revealAndSeekRow = (rowId: number): void => {
    if (!showAllMessages) setShowAllMessages(true);
    seekRow(rowId);
  };
  React.useLayoutEffect(() => {
    if (forceMountRowId === null) return;
    const el = rowRefsRef.current.get(forceMountRowId);
    if (el) {
      handle?.scrollToElement(el);
      setTimeout(() => setForceMountRowId(null), 0);
    }
  });
  const searchMatchesCacheRef = React.useRef<SearchMatchesCache | null>(null);
  const getSearchMatches = (): SearchMatch[] => {
    const q = searchQuery.toLowerCase();
    if (!q) return [];
    const rows = channel3.rows;
    const cached = searchMatchesCacheRef.current;
    if (
      cached !== null &&
      cached.rows === rows &&
      cached.length === rows.length &&
      cached.version === channel3.version &&
      cached.query === q
    ) {
      return cached.matches;
    }
    const matches: SearchMatch[] = [];
    for (let index = 0; index < rows.length; index++) {
      const row = rows[index];
      if (searchableText(row).toLowerCase().includes(q)) {
        matches.push({ row, index });
      }
    }
    searchMatchesCacheRef.current = {
      rows,
      length: rows.length,
      version: channel3.version,
      query: q,
      matches,
    };
    return matches;
  };
  React.useEffect(() => {
    if (!searchActive) return;
    setHighlight(searchQuery);
    const searchMatches = getSearchMatches();
    const count = searchMatches.length;
    setSearchCount(count);
    const current2 = Math.min(searchCurrent, Math.max(0, count - 1));
    setSearchCurrent(current2);
    const target = searchMatches[current2];
    if (target) {
      seekRow(target.row.id);
    }
  }, [searchQuery, searchActive]);
  React.useEffect(() => {
    if (!searchActive) return;
    const searchMatches = getSearchMatches();
    const target = searchMatches[searchCurrent];
    if (target) {
      seekRow(target.row.id);
    }
  }, [searchCurrent]);
  const enterSelection = () => {
    setSelectionActive(true);
    const last = selectableRows[selectableRows.length - 1];
    setSelectedId(last ? last.id : null);
  };
  const moveSelection = (delta: number): void => {
    if (selectedId === null) return;
    const index = selectableRows.findIndex((row) => row.id === selectedId);
    if (index < 0) return;
    const next = selectableRows[index + delta];
    if (next) setSelectedId(next.id);
  };
  const toggleRowExpanded = React.useCallback((rowId: number) => {
    setExpandedRows((previous) => {
      const next = new Set(previous);
      if (next.has(rowId)) next.delete(rowId);
      else next.add(rowId);
      return next;
    });
  }, []);
  const toggleStreamView = React.useCallback((rowId: number) => {
    setStreamViewToggledRows((previous) => {
      const next = new Set(previous);
      if (next.has(rowId)) next.delete(rowId);
      else next.add(rowId);
      return next;
    });
  }, []);
  const registerRowRef = React.useCallback((rowId: number, el: DOMElement | null) => {
    if (el) rowRefsRef.current.set(rowId, el);
    else rowRefsRef.current.delete(rowId);
  }, []);
  const lastModalEnterAtRef = React.useRef(0);
  const interruptWatchdogRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const interruptWarnedRef = React.useRef(false);
  const clearInterruptWatchdog = React.useCallback(() => {
    if (interruptWatchdogRef.current !== null) clearTimeout(interruptWatchdogRef.current);
    interruptWatchdogRef.current = null;
  }, []);
  React.useEffect(() => {
    if (!channel3.working || !channel3.cancelPending) {
      clearInterruptWatchdog();
      interruptWarnedRef.current = false;
      return;
    }
    if (interruptWatchdogRef.current !== null) return;
    interruptWatchdogRef.current = setTimeout(() => {
      interruptWatchdogRef.current = null;
      if (!channel3.working || !channel3.cancelPending || interruptWarnedRef.current) return;
      interruptWarnedRef.current = true;
      channel3.notify(t('interrupt-stuck'), { color: 'warning', timeoutMs: 1e4 });
    }, INTERRUPT_STUCK_MS);
  }, [channel3.working, channel3.cancelPending]);
  React.useEffect(() => () => clearInterruptWatchdog(), [clearInterruptWatchdog]);
  useInput(
    (input, key, event) => {
      if (
        btwOverlayVisible ||
        overlay.kind === 'tips' ||
        (recap !== null && (!recap.auto || recap.expanded))
      )
        return;
      if (onboardingOpen) return;
      if (treeOpen) return;
      if (supervisorOpen) return;
      if (settingsOpen) return;
      if (subagentDashboardOpen || subagentDetailId !== null) return;
      if (agentView !== null) return;
      if (jobsPanelOpen) return;
      if (btwSceneOpen) return;
      if (sceneOpen || channel3.pluginScene !== void 0) return;
      if (key.wheelUp || key.wheelDown) {
        if (helpOpen || sidePanel.focus === 'panel') return;
        const overlayModal =
          overlay.kind !== 'none' &&
          (overlay.kind !== 'workspace-picker' || workspaceTargets.length > 0);
        if (overlayModal) return;
        handle?.scrollBy(key.wheelUp ? -3 : 3);
        event.stopImmediatePropagation();
        return;
      }
      if ((key.pageUp || key.pageDown) && fullscreen) {
        if (helpOpen || sidePanel.focus === 'panel') return;
        const overlayModal =
          overlay.kind !== 'none' &&
          (overlay.kind !== 'workspace-picker' || workspaceTargets.length > 0);
        if (overlayModal) return;
        const viewport = handle?.getViewportHeight() ?? 0;
        const page = viewport > 1 ? viewport - 1 : 12;
        handle?.scrollBy(key.pageUp ? -page : page);
        event.stopImmediatePropagation();
        return;
      }
      if (helpOpen) return;
      if (approvalSnapshot !== null || dialogSnapshot !== null) return;
      if (questionSnapshot !== null) {
        if (questionMinimized && !isSticky && (isPlainReturnInput(input, key) || key.end)) {
          handle?.scrollToBottom();
          event.stopImmediatePropagation();
        }
        return;
      }
      if (overlay.kind === 'model') {
        if (actionMatches('sidePanel', input, key) || actionMatches('sidePanelZoom', input, key)) {
          if (sidePanel.handleKey(input, key, event)) return;
        }
        const now = Date.now();
        const confirm = isPlainReturnInput(input, key) && now - lastModalEnterAtRef.current >= 80;
        if (confirm) lastModalEnterAtRef.current = now;
        modelPicker.handleKey(input, key, confirm);
        event.stopImmediatePropagation();
        return;
      }
      if (
        overlay.kind !== 'plugin-manage' &&
        overlay.kind !== 'plugin-install' &&
        sidePanel.handleKey(input, key, event)
      )
        return;
      const returnCandidate = isPlainReturnInput(input, key);
      const returnNow = Date.now();
      const plainReturn = returnCandidate && returnNow - lastModalEnterAtRef.current >= 80;
      if (plainReturn) lastModalEnterAtRef.current = returnNow;
      if (overlay.kind === 'image-preview') {
        if (key.escape || (key.ctrl && input === 'c') || plainReturn) {
          dispatchOverlay({ type: 'close' });
        } else if (!key.ctrl && !key.meta && !key.shift && (key.leftArrow || key.rightArrow)) {
          dispatchOverlay({ type: 'image-step', delta: key.leftArrow ? -1 : 1 });
        }
        event.stopImmediatePropagation();
        return;
      }
      if (peekPreview !== null && key.escape) {
        dismissPeek();
        event.stopImmediatePropagation();
        return;
      }
      if (
        overlay.kind === 'none' &&
        key.escape &&
        (hasMouseSelection() || getMouseSelectionState()?.isDragging)
      ) {
        clearMouseSelection();
        event.stopImmediatePropagation();
        return;
      }
      if (overlay.kind === 'search') {
        if (key.escape || (key.ctrl && input === 'c')) {
          dispatchOverlay({ type: 'close' });
          setHighlight('');
          handle?.scrollTo(searchAnchorRef.current);
        } else if (plainReturn) {
          if (searchCount === 0) setSearchQuery('');
          dispatchOverlay({ type: 'close' });
        } else if (key.backspace) {
          if (searchCursor > 0) {
            setSearchQuery(
              searchQuery.slice(0, searchCursor - 1) + searchQuery.slice(searchCursor),
            );
            setSearchCursor(searchCursor - 1);
          }
        } else if (key.delete) {
          if (searchCursor < searchQuery.length) {
            setSearchQuery(
              searchQuery.slice(0, searchCursor) + searchQuery.slice(searchCursor + 1),
            );
          }
        } else if (key.leftArrow) {
          setSearchCursor((c) => Math.max(0, c - 1));
        } else if (key.rightArrow) {
          setSearchCursor((c) => Math.min(searchQuery.length, c + 1));
        } else if (key.home) {
          setSearchCursor(0);
        } else if (key.end) {
          setSearchCursor(searchQuery.length);
        } else if (!key.ctrl && !key.meta && !key.super && input) {
          const next = searchQuery.slice(0, searchCursor) + input + searchQuery.slice(searchCursor);
          setSearchQuery(next);
          setSearchCursor(searchCursor + input.length);
        }
        event.stopImmediatePropagation();
        return;
      }
      if (
        expanded &&
        input === 'n' &&
        searchQuery &&
        searchCount > 0 &&
        !key.ctrl &&
        !key.meta &&
        !key.super
      ) {
        setSearchCurrent((i) => (i >= searchCount - 1 ? 0 : i + 1));
        event.stopImmediatePropagation();
        return;
      }
      if (
        expanded &&
        input === 'N' &&
        searchQuery &&
        searchCount > 0 &&
        !key.ctrl &&
        !key.meta &&
        !key.super
      ) {
        setSearchCurrent((i) => (i <= 0 ? searchCount - 1 : i - 1));
        event.stopImmediatePropagation();
        return;
      }
      if (overlay.kind === 'help') {
        const page = Math.max(1, helpCoverViewportHeight - 2);
        if (key.upArrow || key.wheelUp) {
          helpCoverScrollRef.current?.scrollBy(key.wheelUp ? -3 : -1);
        } else if (key.downArrow || key.wheelDown) {
          helpCoverScrollRef.current?.scrollBy(key.wheelDown ? 3 : 1);
        } else if (key.pageUp || key.pageDown) {
          helpCoverScrollRef.current?.scrollBy(key.pageUp ? -page : page);
        } else if (key.home) {
          helpCoverScrollRef.current?.scrollTo(0);
        } else if (key.end) {
          helpCoverScrollRef.current?.scrollTo(Number.MAX_SAFE_INTEGER);
        } else if (key.escape || (key.ctrl && (input === 'c' || input === 'd')) || plainReturn) {
          dispatchOverlay({ type: 'close' });
        }
        event.stopImmediatePropagation();
        return;
      }
      if (overlay.kind === 'thinking') {
        if (key.upArrow || key.downArrow) {
          dispatchOverlay({ type: 'move', delta: key.upArrow ? -1 : 1, count: 2 });
        } else if (plainReturn) {
          const visible = overlay.focus === 0;
          setThinkingVisible(visible);
          dispatchOverlay({ type: 'close' });
          channel3.notify(
            t('thinking-toggled', { state: visible ? t('thinking-on') : t('thinking-off') }),
          );
        } else if (key.escape) {
          dispatchOverlay({ type: 'close' });
        }
        return;
      }
      if (overlay.kind === 'workspace-flow') {
        const { flow, busy, input: flowInput } = overlay;
        if (key.escape) {
          if (flowInput !== null && !busy) {
            dispatchOverlay({ type: 'flow-input', input: null });
            return;
          }
          workspaceFlowAbortRef.current?.abort();
          workspaceFlowAbortRef.current = null;
          workspaceFlowRequestRef.current += 1;
          dispatchOverlay({ type: 'close' });
          return;
        }
        if (busy) return;
        if (flowInput !== null) {
          const choice = flow.choices.find((candidate) => candidate.id === flowInput.choiceId);
          const editor = choice?.input;
          if (plainReturn) {
            const value = flowInput.value.trim();
            if (value.length === 0) {
              channel3.notify(t('workspace-flow-input-empty'), { color: 'warning' });
            } else if (editor !== void 0) {
              runWorkspaceFlowAction((signal) => editor.submit(value, signal));
            }
          } else if (key.backspace && flowInput.cursor > 0) {
            dispatchOverlay({
              type: 'flow-input-edit',
              value:
                flowInput.value.slice(0, flowInput.cursor - 1) +
                flowInput.value.slice(flowInput.cursor),
              cursor: flowInput.cursor - 1,
            });
          } else if (key.delete && flowInput.cursor < flowInput.value.length) {
            dispatchOverlay({
              type: 'flow-input-edit',
              value:
                flowInput.value.slice(0, flowInput.cursor) +
                flowInput.value.slice(flowInput.cursor + 1),
              cursor: flowInput.cursor,
            });
          } else if (key.leftArrow) {
            dispatchOverlay({
              type: 'flow-input-edit',
              value: flowInput.value,
              cursor: Math.max(0, flowInput.cursor - 1),
            });
          } else if (key.rightArrow) {
            dispatchOverlay({
              type: 'flow-input-edit',
              value: flowInput.value,
              cursor: Math.min(flowInput.value.length, flowInput.cursor + 1),
            });
          } else if (input.length > 0 && !key.ctrl && !key.meta && !key.super && !key.tab) {
            dispatchOverlay({
              type: 'flow-input-edit',
              value:
                flowInput.value.slice(0, flowInput.cursor) +
                input +
                flowInput.value.slice(flowInput.cursor),
              cursor: flowInput.cursor + input.length,
            });
          }
          return;
        }
        if (key.upArrow || key.downArrow) {
          dispatchOverlay({
            type: 'move',
            delta: key.upArrow ? -1 : 1,
            count: flow.choices.length,
          });
        } else if (key.tab && !key.shift) {
          const choice = flow.choices[overlay.index];
          if (choice?.input !== void 0) {
            const value = choice.input.initialValue ?? '';
            const flowInputNext = {
              choiceId: choice.id,
              value,
              cursor: value.length,
              ...(choice.input.placeholder === void 0
                ? {}
                : { placeholder: choice.input.placeholder }),
            };
            dispatchOverlay({ type: 'flow-input', input: flowInputNext });
          }
        } else if (plainReturn) {
          const choice = flow.choices[overlay.index];
          if (choice !== void 0) {
            runWorkspaceFlowAction((signal) => choice.choose(signal));
          }
        }
        return;
      }
      if (overlay.kind === 'workspace-picker') {
        if (key.upArrow || key.downArrow) {
          dispatchOverlay({
            type: 'move',
            delta: key.upArrow ? -1 : 1,
            count: workspaceTargets.length,
          });
        } else if (plainReturn) {
          const target = workspaceTargets[overlay.index];
          dispatchOverlay({ type: 'close' });
          if (target !== void 0) void channel3.switchWorkspace(target);
        } else if (key.escape) {
          dispatchOverlay({ type: 'close' });
        }
        return;
      }
      if (overlay.kind === 'workspace-menu') {
        const menu = workspaceMenuOptions;
        if (key.upArrow || key.downArrow) {
          dispatchOverlay({ type: 'move', delta: key.upArrow ? -1 : 1, count: menu.length });
        } else if (plainReturn) {
          const option = menu[overlay.index];
          runWorkspaceMenuOption(option);
        } else if (key.escape) {
          dispatchOverlay({ type: 'close' });
        }
        return;
      }
      if (overlay.kind === 'skills') {
        const list = skillsList ?? [];
        if (key.upArrow || key.downArrow) {
          dispatchOverlay({ type: 'move', delta: key.upArrow ? -1 : 1, count: list.length });
        } else if (plainReturn) {
          const skill = list[overlay.index];
          dispatchOverlay({ type: 'close' });
          if (skill?.userInvocable) setHistoryFill(`/${skill.name} `);
        } else if (key.escape) {
          dispatchOverlay({ type: 'close' });
        }
        return;
      }
      if (migrateHintAgent !== null && overlay.kind === 'none') {
        if (plainReturn && !(promptControllerRef.current?.hasText() ?? false)) {
          const agent = migrateHintAgent;
          event.stopImmediatePropagation();
          setMigrateHintAgent(null);
          setMigrateRows(null);
          setMigrateChecked(/* @__PURE__ */ new Set([agent]));
          dispatchOverlay({ type: 'open', overlay: { kind: 'migrate', index: 0 } });
          void collectMigrateRows().then(setMigrateRows);
          return;
        }
        setMigrateHintAgent(null);
      }
      if (overlay.kind === 'migrate') {
        const rows = migrateRows ?? [];
        if (key.upArrow || key.downArrow) {
          dispatchOverlay({ type: 'move', delta: key.upArrow ? -1 : 1, count: rows.length });
        } else if (key.escape) {
          dispatchOverlay({ type: 'close' });
        } else if (rows.length > 0) {
          const row = rows[overlay.index];
          if (input === ' ' && row !== void 0) {
            setMigrateChecked((current2) => {
              const next = new Set(current2);
              if (next.has(row.agentId)) next.delete(row.agentId);
              else next.add(row.agentId);
              return next;
            });
          } else if (input === 'a' && !key.ctrl && !key.meta) {
            setMigrateChecked((current2) =>
              current2.size >= rows.length
                ? /* @__PURE__ */ new Set()
                : new Set(rows.map((candidate) => candidate.agentId)),
            );
          } else if (plainReturn) {
            const chosen =
              migrateChecked.size > 0
                ? rows.filter((candidate) => migrateChecked.has(candidate.agentId))
                : row !== void 0
                  ? [row]
                  : [];
            if (chosen.length > 0) {
              setMigratePending(chosen);
              dispatchOverlay({ type: 'close' });
              dispatchOverlay({ type: 'open', overlay: { kind: 'migrate-confirm' } });
            }
          }
        }
        return;
      }
      if (overlay.kind === 'migrate-confirm') {
        if (key.escape) {
          dispatchOverlay({ type: 'close' });
          dispatchOverlay({ type: 'open', overlay: { kind: 'migrate', index: 0 } });
        } else if (plainReturn) {
          dispatchOverlay({ type: 'close' });
          spawnMigrateSources(migratePending, false);
        } else if (input === 'd' && !key.ctrl && !key.meta) {
          dispatchOverlay({ type: 'close' });
          spawnMigrateSources(migratePending, true);
        }
        return;
      }
      if (overlay.kind === 'activity') {
        if (key.upArrow || key.downArrow) {
          dispatchOverlay({
            type: 'move',
            delta: key.upArrow ? -1 : 1,
            count: PRESET_NAMES.length,
          });
        } else if (plainReturn) {
          const name = PRESET_NAMES[overlay.index];
          dispatchOverlay({ type: 'close' });
          if (name) channel3.setActivityFrames(name);
        } else if (key.escape) {
          dispatchOverlay({ type: 'close' });
        }
        return;
      }
      if (overlay.kind === 'color') {
        if (key.upArrow || key.downArrow) {
          dispatchOverlay({
            type: 'move',
            delta: key.upArrow ? -1 : 1,
            count: SESSION_COLOR_NAMES.length,
          });
        } else if (plainReturn) {
          const name = SESSION_COLOR_NAMES[overlay.index];
          dispatchOverlay({ type: 'close' });
          if (name) {
            channel3.setSessionColor(name);
            channel3.notify(t('color-set', { name }), { color: 'success' });
          }
        } else if (key.escape) {
          dispatchOverlay({ type: 'close' });
        }
        return;
      }
      if (overlay.kind === 'effort') {
        if (key.leftArrow || key.rightArrow) {
          const delta = key.leftArrow ? -1 : 1;
          const next = wrapIndex(overlay.index, delta, effortOptions.length);
          dispatchOverlay({ type: 'move', delta, count: effortOptions.length });
          const option = effortOptions[next];
          if (option) void channel3.setEffort(option.id);
        } else if (plainReturn || key.escape) {
          dispatchOverlay({ type: 'close' });
        }
        return;
      }
      if (overlay.kind === 'preset') {
        if (key.upArrow || key.downArrow) {
          dispatchOverlay({
            type: 'move',
            delta: key.upArrow ? -1 : 1,
            count: presetOptions.length,
          });
        } else if (plainReturn) {
          const option = presetOptions[overlay.index];
          dispatchOverlay({ type: 'close' });
          if (option) void channel3.switchPreset(option.id);
        } else if (key.escape) {
          dispatchOverlay({ type: 'close' });
        }
        return;
      }
      if (overlay.kind === 'permission' && overlay.confirm === true) {
        if (plainReturn) {
          permissionOverlayFocusRef.current = null;
          dispatchOverlay({ type: 'close' });
          void runPermissionCommand(` ${PERMISSION_PRESET_AUTO}`);
        } else if (key.escape) {
          dispatchOverlay({ type: 'open', overlay: { ...overlay, confirm: false } });
        }
        return;
      }
      if (overlay.kind === 'permission') {
        if (key.upArrow || key.downArrow) {
          const currentIndex =
            permissionOverlayFocusRef.current?.overlay === overlay
              ? permissionOverlayFocusRef.current.index
              : overlay.index;
          const nextIndex = wrapIndex(
            currentIndex,
            key.upArrow ? -1 : 1,
            overlay.snapshot.options.length,
          );
          permissionOverlayFocusRef.current = { overlay, index: nextIndex };
          dispatchOverlay({ type: 'set-index', kind: 'permission', index: nextIndex });
        } else if (plainReturn) {
          const currentIndex =
            permissionOverlayFocusRef.current?.overlay === overlay
              ? permissionOverlayFocusRef.current.index
              : overlay.index;
          const option = overlay.snapshot.options[currentIndex];
          permissionOverlayFocusRef.current = null;
          if (needsAutoConfirm(overlay.snapshot, option?.value)) {
            dispatchOverlay({
              type: 'open',
              overlay: { ...overlay, index: currentIndex, confirm: true },
            });
            return;
          }
          dispatchOverlay({ type: 'close' });
          if (option !== void 0) void runPermissionCommand(` ${option.value}`);
        } else if (key.escape) {
          permissionOverlayFocusRef.current = null;
          dispatchOverlay({ type: 'close' });
        }
        return;
      }
      if (overlay.kind === 'mode') {
        if (key.upArrow || key.downArrow) {
          dispatchOverlay({
            type: 'move',
            delta: key.upArrow ? -1 : 1,
            count: overlay.modes.length,
          });
        } else if (plainReturn) {
          const option = overlay.modes[overlay.index];
          dispatchOverlay({ type: 'close' });
          if (option !== void 0) void runBackendModeCommand(option.id, option.name);
        } else if (key.escape) {
          dispatchOverlay({ type: 'close' });
        }
        return;
      }
      if (overlay.kind === 'plugin-install') {
        const view = pluginInstall.view;
        if (view === void 0 || view.busy) {
          if (key.escape) {
            cancelPluginInstall();
            event.stopImmediatePropagation();
          }
          return;
        }
        if (view.step.kind === 'confirm') {
          if (plainReturn) {
            pluginInstall.run(view.flow.confirm());
            event.stopImmediatePropagation();
          } else if (key.escape) {
            pluginInstall.close();
            event.stopImmediatePropagation();
          }
        } else if (view.step.kind === 'grant') {
          if (plainReturn) {
            pluginInstall.run(view.flow.grant());
            event.stopImmediatePropagation();
          } else if (key.escape) {
            pluginInstall.close();
            event.stopImmediatePropagation();
          }
        } else if (view.step.kind === 'build-blocked') {
          if (plainReturn) {
            pluginInstall.run(view.flow.approve(view.step.builds));
            event.stopImmediatePropagation();
          } else if (key.escape) {
            pluginInstall.close();
            event.stopImmediatePropagation();
          }
        } else if (view.step.kind === 'incompatible') {
          if (plainReturn) {
            pluginInstall.run(view.flow.acceptRisk());
            event.stopImmediatePropagation();
          } else if (key.escape) {
            pluginInstall.close();
            event.stopImmediatePropagation();
          }
        } else if (key.escape) {
          pluginInstall.close();
          event.stopImmediatePropagation();
        }
        return;
      }
      if (overlay.kind === 'plugin-manage') {
        const view = pluginManage.view;
        if (view === void 0 || view.busy) {
          if (key.escape) {
            pluginManage.close();
            event.stopImmediatePropagation();
          }
          return;
        }
        if (plainReturn) {
          pluginManage.run(view.flow.confirm());
          event.stopImmediatePropagation();
        } else if (key.escape) {
          pluginManage.close();
          event.stopImmediatePropagation();
        }
        return;
      }
      if (overlay.kind === 'channel') {
        if (key.upArrow || key.downArrow) {
          dispatchOverlay({ type: 'move', delta: key.upArrow ? -1 : 1, count: channelRows.length });
        } else if (plainReturn) {
          pickChannel(overlay.index);
        } else if (key.escape) {
          dispatchOverlay({ type: 'close' });
        }
        return;
      }
      if (overlay.kind === 'plan') {
        if (key.upArrow || key.downArrow) {
          dispatchOverlay({ type: 'move', delta: key.upArrow ? -1 : 1, count: 2 });
        } else if (plainReturn) {
          const on2 = overlay.index === 0;
          dispatchOverlay({ type: 'close' });
          void runExternalCommand('plan', on2 ? '' : ' off');
        } else if (key.escape) {
          dispatchOverlay({ type: 'close' });
        }
        return;
      }
      if (overlay.kind === 'lang') {
        if (key.upArrow || key.downArrow) {
          dispatchOverlay({ type: 'move', delta: key.upArrow ? -1 : 1, count: 2 });
        } else if (plainReturn) {
          const lang2 = LANGS[overlay.index];
          dispatchOverlay({ type: 'close' });
          if (lang2 !== void 0) applyLang(lang2);
        } else if (key.escape) {
          dispatchOverlay({ type: 'close' });
        }
        return;
      }
      if (overlay.kind === 'panel') {
        if (key.upArrow || key.downArrow) {
          dispatchOverlay({
            type: 'move',
            delta: key.upArrow ? -1 : 1,
            count: panelPickerRows.length,
          });
        } else if (plainReturn) {
          const row = panelPickerRows[overlay.index];
          dispatchOverlay({ type: 'close' });
          if (row !== void 0) sidePanel.openPanel(row.id, { focus: true });
        } else if (key.escape) {
          dispatchOverlay({ type: 'close' });
        }
        return;
      }
      if (overlay.kind === 'theme') {
        const options = listThemeCatalog(themeHost);
        if (key.upArrow || key.downArrow) {
          dispatchOverlay({ type: 'move', delta: key.upArrow ? -1 : 1, count: options.length });
        } else if (plainReturn) {
          dispatchOverlay({ type: 'close' });
          const name = options[overlay.index]?.name;
          if (name !== void 0) {
            const ok = setTheme(name);
            channel3.notify(
              ok ? t('theme-switched-saved', { name }) : t('theme-switch-failed', { name }),
              { color: ok ? 'success' : 'error' },
            );
          }
        } else if (key.escape) {
          dispatchOverlay({ type: 'close' });
        }
        return;
      }
      if (overlay.kind === 'history') {
        const { query, cursor, focus } = overlay;
        if (key.escape) {
          dispatchOverlay({ type: 'close' });
        } else if (key.ctrl && (input === 'c' || input === 'd')) {
          dispatchOverlay({ type: 'close' });
        } else if (plainReturn) {
          const entry2 = historyMatches[focus];
          if (entry2) {
            setHistoryFill(entry2.text);
            dispatchOverlay({ type: 'close' });
          }
        } else if (key.upArrow) {
          if (historyMatches.length > 0) {
            dispatchOverlay({ type: 'move', delta: -1, count: historyMatches.length });
          }
        } else if (key.downArrow || actionMatches('history', input, key)) {
          if (historyMatches.length > 0) {
            dispatchOverlay({ type: 'move', delta: 1, count: historyMatches.length });
          }
        } else if (key.backspace) {
          if (cursor > 0) {
            dispatchOverlay({
              type: 'history-edit',
              query: query.slice(0, cursor - 1) + query.slice(cursor),
              cursor: cursor - 1,
              focus: 0,
            });
          }
        } else if (key.delete) {
          if (cursor < query.length) {
            dispatchOverlay({
              type: 'history-edit',
              query: query.slice(0, cursor) + query.slice(cursor + 1),
              focus: 0,
            });
          }
        } else if (key.leftArrow) {
          if (cursor > 0) {
            const ch = [...query.slice(0, cursor)].pop();
            dispatchOverlay({ type: 'history-edit', cursor: cursor - ch!.length });
          }
        } else if (key.rightArrow) {
          if (cursor < query.length) {
            const ch = [...query.slice(cursor)][0];
            dispatchOverlay({ type: 'history-edit', cursor: cursor + ch.length });
          }
        } else if (key.home) {
          dispatchOverlay({ type: 'history-edit', cursor: 0 });
        } else if (key.end) {
          dispatchOverlay({ type: 'history-edit', cursor: query.length });
        } else if (!key.ctrl && !key.meta && !key.super && input) {
          dispatchOverlay({
            type: 'history-edit',
            query: query.slice(0, cursor) + input + query.slice(cursor),
            cursor: cursor + input.length,
            focus: 0,
          });
        }
        return;
      }
      if (overlay.kind === 'rewind') {
        if (overlay.busy) {
          if (key.escape) {
            rewindRequestRef.current += 1;
            dispatchOverlay({ type: 'rewind-busy', busy: false });
          }
          return;
        }
        if (overlay.confirm !== null) {
          const row = overlay.confirm;
          if (overlay.modes !== null) {
            const optionCount = overlay.modes.length + 1;
            if (key.upArrow || key.downArrow) {
              dispatchOverlay({ type: 'move', delta: key.upArrow ? -1 : 1, count: optionCount });
            } else if (plainReturn) {
              const mode =
                overlay.modeIndex === 0 ? null : (overlay.modes[overlay.modeIndex - 1]?.id ?? null);
              dispatchOverlay({ type: 'close' });
              void performRewind(row, mode);
            } else if (key.escape) {
              dispatchOverlay({ type: 'rewind-back' });
            }
            return;
          }
          if (plainReturn) {
            dispatchOverlay({ type: 'close' });
            void performRewind(row);
          } else if (key.escape) {
            dispatchOverlay({ type: 'rewind-back' });
          }
        } else if (key.upArrow || key.downArrow) {
          dispatchOverlay({ type: 'move', delta: key.upArrow ? -1 : 1, count: rewindRows.length });
        } else if (plainReturn) {
          const row = rewindRows[overlay.index];
          if (row) void requestRewindConfirm(row);
        } else if (key.escape) {
          dispatchOverlay({ type: 'close' });
        }
        return;
      }
      if (overlay.kind === 'file-actions') {
        if (key.upArrow || key.downArrow) {
          dispatchOverlay({ type: 'move', delta: key.upArrow ? -1 : 1, count: FILE_ACTION_COUNT });
        } else if (plainReturn) {
          const path = overlay.path;
          dispatchOverlay({ type: 'close' });
          runFileAction(overlay.index, path);
        } else if (key.escape) {
          dispatchOverlay({ type: 'close' });
        }
        return;
      }
      if (actionMatches('trajectory', input, key)) {
        openScene();
        return;
      }
      if (actionMatches('dashboard', input, key)) {
        openSubagentDashboard();
        event.stopImmediatePropagation();
        return;
      }
      if (actionMatches('contextPanel', input, key) && loadedContextVisible) {
        toggleLoadedContext();
        return;
      }
      if (actionMatches('history', input, key) && !helpOpen) {
        setHistoryEntries(loadHistory(channel3.cwd));
        dispatchOverlay({
          type: 'open',
          overlay: { kind: 'history', query: '', cursor: 0, focus: 0 },
        });
        return;
      }
      if (key.shift && key.upArrow && !selectionActive && !helpOpen) {
        enterSelection();
      } else if (selectionActive) {
        if (key.upArrow) {
          moveSelection(-1);
        } else if (key.downArrow) {
          moveSelection(1);
        } else if (plainReturn && selectedId !== null) {
          toggleRowExpanded(selectedId);
        } else if (key.escape) {
          setSelectionActive(false);
          setSelectedId(null);
        }
      } else if (key.escape && promptControllerRef.current?.consumeEscape()) {
        event.stopImmediatePropagation();
      } else if (
        key.escape &&
        channel3.working &&
        !helpOpen &&
        !promptControllerRef.current?.vimActive()
      ) {
        const undocked = channel3.pending.some((item) => item.docked !== true);
        if (undocked) {
          if (channel3.interruptAndDock() === 0 && !channel3.cancelPending) channel3.cancel();
        } else if (channel3.cancelPending) {
          channel3.notify(t(interruptWarnedRef.current ? 'interrupt-stuck' : 'interrupt-pending'), {
            color: 'warning',
            timeoutMs: interruptWarnedRef.current ? 1e4 : 4e3,
          });
        } else {
          channel3.cancel();
        }
        event.stopImmediatePropagation();
      } else if (
        key.escape &&
        !helpOpen &&
        !channel3.working &&
        channel3.compaction?.cancellable === true &&
        !promptControllerRef.current?.vimActive()
      ) {
        channel3.cancelCompact();
        event.stopImmediatePropagation();
      } else if (actionMatches('transcript', input, key) && !helpOpen) {
        setExpanded((previous) => !previous);
        const ink2 = instances.get(process.stdout) ?? instances.values().next().value;
        ink2?.reanchorViewport();
      } else if (input === '/' && !key.ctrl && !key.meta && !key.super && !helpOpen) {
        if (expanded) {
          searchAnchorRef.current = handle?.getScrollTop() ?? 0;
          setSearchQuery('');
          setSearchCursor(0);
          setSearchCurrent(0);
          setSearchCount(0);
          dispatchOverlay({ type: 'open', overlay: { kind: 'search' } });
          event.stopImmediatePropagation();
        }
      } else if (key.ctrl && (input === 'c' || input === 'd')) {
        if (input === 'c' && !channel3.working && channel3.compaction?.cancellable === true) {
          channel3.cancelCompact();
          exitPendingRef.current = false;
          if (exitTimerRef.current) clearTimeout(exitTimerRef.current);
        } else if (channel3.working) {
          if (channel3.cancelPending) {
            onExit2();
          } else {
            channel3.cancel();
            exitPendingRef.current = false;
            if (exitTimerRef.current) clearTimeout(exitTimerRef.current);
          }
        } else if (input === 'c' && promptControllerRef.current?.consumeSelectionCopy()) {
          exitPendingRef.current = false;
          if (exitTimerRef.current) clearTimeout(exitTimerRef.current);
        } else if (input === 'c' && promptControllerRef.current?.hasText()) {
          promptControllerRef.current.clear();
          exitPendingRef.current = false;
          if (exitTimerRef.current) clearTimeout(exitTimerRef.current);
        } else {
          requestExit();
        }
      } else if (actionMatches('redraw', input, key)) {
        instances.get(process.stdout)?.forceRedraw();
        event.stopImmediatePropagation();
      } else if (actionMatches('showAll', input, key)) {
        setShowAllMessages((previous) => !previous);
        event.stopImmediatePropagation();
      } else if (actionMatches('todoFold', input, key)) {
        toggleTodoFooter();
        event.stopImmediatePropagation();
      } else if (plainReturn && !isSticky) {
        handle?.scrollToBottom();
      } else if (key.end && !isSticky) {
        handle?.scrollToBottom();
        event.stopImmediatePropagation();
      } else if (extensionShortcuts !== void 0 && extensionShortcuts.dispatch(input, key)) {
        event.stopImmediatePropagation();
      }
    },
    {
      // Chat 的全局层必须先于 composer 及其托管的
      // 各个面板看到每一个按键（处理器的 yield 守卫和 readline 遮蔽
      // 都以此为前提），无论它们是否在同一个
      // commit 中挂载 —— 子 effects 先运行，因此追加顺序会让
      // 首次挂载的 PromptInput 排在 Chat 前面（#1155）。
      prepend: true,
    },
  );
  const activityWarnPct = contextPressurePct(channelContextOccupancy(channel3));
  const activitySlot = channel3.activityEnabled && !channel3.minimalUi;
  const compactionBadge = channel3.compaction === void 0 ? void 0 : t('compact-badge');
  const approvalPanelNode =
    approvalSnapshot !== null
      ? /* @__PURE__ */ __moss_jsx(
          ApprovalPanel,
          {
            approval: approvalSnapshot,
            background: approvalSnapshot.agentId !== channel3.agentId,
            onDecide: (outcome: PermissionPanelOutcome, decision: PermissionPanelDecision) =>
              approvals.decide(outcome, decision),
          },
          approvalSnapshot.key,
        )
      : null;
  const questionPanelNode =
    questionSnapshot !== null
      ? /* @__PURE__ */ __moss_jsx(
          AskUserQuestionPanel,
          {
            question: questionSnapshot.question,
            position: questionSnapshot.position,
            total: questionSnapshot.total,
            answered: questionSnapshot.answered,
            initialDraft: questionSnapshot.draft,
            onAnswer: (selection: QuestionSelection) => {
              if (!questionStore.stillCurrent(questionSnapshot.key)) return;
              questionStore.answerCurrent(selection);
            },
            onCancel: () => questionStore.cancelCurrent(),
            onEscape: (draft: QuestionDraft) => {
              const live = questionStore.getSnapshot();
              if (live?.canGoBack) {
                questionStore.backCurrent(
                  questionStore.stillCurrent(questionSnapshot.key) ? draft : void 0,
                );
                return;
              }
              if (live !== null && questionStore.stillCurrent(questionSnapshot.key)) {
                questionStore.cancelCurrent();
              }
            },
            onBack: questionSnapshot.canGoBack
              ? (draft: QuestionDraft) => {
                  if (!questionStore.stillCurrent(questionSnapshot.key)) return;
                  questionStore.backCurrent(draft);
                }
              : void 0,
            onForward: questionSnapshot.canGoForward
              ? (draft: QuestionDraft) => {
                  if (!questionStore.stillCurrent(questionSnapshot.key)) return;
                  questionStore.forwardCurrent(draft);
                }
              : void 0,
            collapsed: questionMinimized,
            onExpand: () => setMinimizedQuestionKey(null),
            onToggleFold: () =>
              setMinimizedQuestionKey((previous) =>
                previous === questionSnapshot.key ? null : questionSnapshot.key,
              ),
            fullscreen,
          },
          questionSnapshot.key,
        )
      : null;
  const interruptPanel = approvalPanelNode ?? questionPanelNode;
  const backendModeStatus2 = modeStatus(channel3.backendModes?.()?.snapshot(), () => {
    void runCommand('permission', '');
  });
  const backendCaps = channel3.backendCapabilities;
  const modelPickerStatus =
    backendCaps?.models === false
      ? void 0
      : {
          onOpen: () => {
            void runCommand('model', '');
          },
        };
  const effortPickerStatus =
    backendCaps?.effort === false
      ? void 0
      : {
          onOpen: () => {
            void runCommand('effort', '');
          },
        };
  const pickerPanels = /* @__PURE__ */ __moss_jsxs(__moss_Fragment, {
    children: [
      overlay.kind === 'help' &&
        /* @__PURE__ */ __moss_jsx(Box, {
          flexDirection: 'column',
          marginBottom: 1,
          children: /* @__PURE__ */ __moss_jsx(HelpMenu, {
            commands: channel3.commandList,
            viewportHeight: helpCoverViewportHeight,
            viewportWidth: chatColumns,
            scrollRef: helpCoverScrollRef,
            onCommandPick: (name: string) => {
              dispatchOverlay({ type: 'close' });
              promptControllerRef.current?.append('/' + name + ' ');
            },
          }),
        }),
      overlay.kind === 'thinking' &&
        /* @__PURE__ */ __moss_jsx(ThinkingToggle, {
          currentValue: thinkingVisible,
          focusIndex: overlay.focus,
          onPick: (index: number) => {
            const visible = index === 0;
            setThinkingVisible(visible);
            dispatchOverlay({ type: 'close' });
            channel3.notify(
              t('thinking-toggled', { state: visible ? t('thinking-on') : t('thinking-off') }),
            );
          },
        }),
      overlay.kind === 'workspace-picker' &&
        workspaceTargets.length > 0 &&
        /* @__PURE__ */ __moss_jsx(Box, {
          flexDirection: 'column',
          marginTop: 1,
          children: /* @__PURE__ */ __moss_jsx(WorkspacePicker, {
            targets: workspaceTargets,
            focusIndex: overlay.index,
            currentCwd: channel3.cwd,
            onPick: (index: number) => {
              const target = workspaceTargets[index];
              dispatchOverlay({ type: 'close' });
              if (target !== void 0) void channel3.switchWorkspace(target);
            },
          }),
        }),
      overlay.kind === 'workspace-menu' &&
        /* @__PURE__ */ __moss_jsx(Box, {
          flexDirection: 'column',
          marginTop: 1,
          children: /* @__PURE__ */ __moss_jsx(WorkspaceMenuPicker, {
            options: workspaceMenuOptions,
            focusIndex: overlay.index,
            onPick: (index: number) => {
              runWorkspaceMenuOption(workspaceMenuOptions[index]);
            },
          }),
        }),
      overlay.kind === 'workspace-flow' &&
        /* @__PURE__ */ __moss_jsx(Box, {
          flexDirection: 'column',
          marginTop: 1,
          children: /* @__PURE__ */ __moss_jsx(WorkspaceFlowPicker, {
            title: overlay.flow.title,
            choices: overlay.flow.choices,
            focusIndex: overlay.index,
            busy: overlay.busy,
            input: overlay.input,
            onPick: (index: number) => {
              const choice = overlay.flow.choices[index];
              if (choice === void 0) return;
              dispatchOverlay({ type: 'set-index', kind: 'workspace-flow', index });
              runWorkspaceFlowAction((signal) => choice.choose(signal));
            },
          }),
        }),
      overlay.kind === 'model' &&
        /* @__PURE__ */ __moss_jsx(Box, {
          flexDirection: 'column',
          marginTop: 1,
          children: /* @__PURE__ */ __moss_jsx(ModelPicker, {
            groups: modelPicker.groups,
            provider: modelPicker.provider,
            models: modelPicker.models,
            focusIndex: modelPicker.index,
            currentModel: `${channel3.provider}/${channel3.model}`,
            loading: modelsLoading,
            efforts: modelPicker.efforts,
            effortId: modelPicker.effortId,
            effortsLoading: modelPicker.effortsLoading,
            effortError: modelPicker.effortError,
            levelsFallback: modelPicker.levelsFallback,
            cursorZone: modelPicker.cursorZone,
            onProvider: modelPicker.focusProvider,
            onFocus: modelPicker.focusModel,
            onEffort: modelPicker.pickEffort,
            onMove: modelPicker.moveModel,
            onConfirm: modelPicker.confirm,
            onCancel: modelPicker.cancel,
          }),
        }),
      overlay.kind === 'migrate' &&
        /* @__PURE__ */ __moss_jsx(Box, {
          flexDirection: 'column',
          marginTop: 1,
          children: /* @__PURE__ */ __moss_jsx(MigratePicker, {
            rows: migrateRows ?? [],
            focusIndex: overlay.index,
            checked: migrateChecked,
            loading: migrateRows === null,
            onPick: (index: number) => {
              const row = (migrateRows ?? [])[index];
              if (!row) return;
              setMigrateChecked((current2) => {
                const next = new Set(current2);
                if (next.has(row.agentId)) next.delete(row.agentId);
                else next.add(row.agentId);
                return next;
              });
            },
          }),
        }),
      overlay.kind === 'migrate-confirm' &&
        /* @__PURE__ */ __moss_jsx(Box, {
          flexDirection: 'column',
          marginTop: 1,
          children: /* @__PURE__ */ __moss_jsx(MigrateConfirm, { rows: migratePending }),
        }),
      overlay.kind === 'skills' &&
        /* @__PURE__ */ __moss_jsx(Box, {
          flexDirection: 'column',
          marginTop: 1,
          children:
            skillsList === null
              ? /* @__PURE__ */ __moss_jsx(SkillsPickerLoading, {})
              : /* @__PURE__ */ __moss_jsx(SkillsPicker, {
                  skills: skillsList,
                  focusIndex: overlay.index,
                  onPick: (index: number) => {
                    const skill = skillsList[index];
                    if (!skill) return;
                    dispatchOverlay({ type: 'close' });
                    if (skill.userInvocable) setHistoryFill(`/${skill.name} `);
                  },
                }),
        }),
      overlay.kind === 'activity' &&
        /* @__PURE__ */ __moss_jsx(Box, {
          flexDirection: 'column',
          marginTop: 1,
          children: /* @__PURE__ */ __moss_jsx(ActivityPicker, {
            focusIndex: overlay.index,
            currentPreset: channel3.activityFrames,
            onPick: (index: number) => {
              dispatchOverlay({ type: 'close' });
              const name = PRESET_NAMES[index];
              if (name) channel3.setActivityFrames(name);
            },
          }),
        }),
      overlay.kind === 'color' &&
        /* @__PURE__ */ __moss_jsx(Box, {
          flexDirection: 'column',
          marginTop: 1,
          children: /* @__PURE__ */ __moss_jsx(ColorPicker, {
            focusIndex: overlay.index,
            currentColor: channel3.sessionColor,
            onPick: (index: number) => {
              dispatchOverlay({ type: 'close' });
              const name = SESSION_COLOR_NAMES[index];
              if (name) {
                channel3.setSessionColor(name);
                channel3.notify(t('color-set', { name }), { color: 'success' });
              }
            },
          }),
        }),
      overlay.kind === 'panel' &&
        panelPickerRows.length > 0 &&
        /* @__PURE__ */ __moss_jsx(Box, {
          flexDirection: 'column',
          marginTop: 1,
          children: /* @__PURE__ */ __moss_jsx(PanelPicker, {
            rows: panelPickerRows,
            focusIndex: overlay.index,
            activeId: sidePanel.activePanelId,
            onPick: (index: number) => {
              const row = panelPickerRows[index];
              dispatchOverlay({ type: 'close' });
              if (row !== void 0) sidePanel.openPanel(row.id, { focus: true });
            },
          }),
        }),
      overlay.kind === 'effort' &&
        effortOptions.length > 1 &&
        /* @__PURE__ */ __moss_jsx(Box, {
          flexDirection: 'column',
          marginTop: 1,
          children: /* @__PURE__ */ __moss_jsx(EffortSlider, {
            options: effortOptions,
            focusIndex: overlay.index,
            currentId: channel3.reasoningEffort,
            levelsFallback: effortLevelsFallback,
            onPick: (index: number) => {
              dispatchOverlay({ type: 'set-index', kind: 'effort', index });
              const option = effortOptions[index];
              if (option) void channel3.setEffort(option.id);
            },
          }),
        }),
      overlay.kind === 'preset' &&
        presetOptions.length > 0 &&
        /* @__PURE__ */ __moss_jsx(Box, {
          flexDirection: 'column',
          marginTop: 1,
          children: /* @__PURE__ */ __moss_jsx(PresetPicker, {
            presets: presetOptions,
            focusIndex: overlay.index,
            currentPreset: channel3.agentPreset,
            onPick: (index: number) => {
              dispatchOverlay({ type: 'close' });
              const option = presetOptions[index];
              if (option) void channel3.switchPreset(option.id);
            },
          }),
        }),
      overlay.kind === 'permission' &&
        overlay.snapshot.options.length > 0 &&
        /* @__PURE__ */ __moss_jsx(Box, {
          flexDirection: 'column',
          marginTop: 1,
          children: /* @__PURE__ */ __moss_jsx(PermissionsPicker, {
            options: overlay.snapshot.options,
            focusIndex: overlay.index,
            currentValue: overlay.snapshot.current?.value,
            cwd: channel3.cwd,
            confirming: overlay.confirm === true,
            onConfirm: () => {
              if (approvalSnapshot !== null || questionSnapshot !== null || dialogSnapshot !== null)
                return;
              permissionOverlayFocusRef.current = null;
              dispatchOverlay({ type: 'close' });
              void runPermissionCommand(` ${PERMISSION_PRESET_AUTO}`);
            },
            onCancelConfirm: () => {
              if (approvalSnapshot !== null || questionSnapshot !== null || dialogSnapshot !== null)
                return;
              dispatchOverlay({ type: 'open', overlay: { ...overlay, confirm: false } });
            },
            onPick: (index: number) => {
              if (approvalSnapshot !== null || questionSnapshot !== null || dialogSnapshot !== null)
                return;
              const option = overlay.snapshot.options[index];
              if (needsAutoConfirm(overlay.snapshot, option?.value)) {
                dispatchOverlay({ type: 'open', overlay: { ...overlay, index, confirm: true } });
                return;
              }
              dispatchOverlay({ type: 'close' });
              if (option !== void 0) void runPermissionCommand(` ${option.value}`);
            },
          }),
        }),
      overlay.kind === 'mode' &&
        overlay.modes.length > 0 &&
        /* @__PURE__ */ __moss_jsx(Box, {
          flexDirection: 'column',
          marginTop: 1,
          children: /* @__PURE__ */ __moss_jsx(ModePicker, {
            modes: overlay.modes,
            focusIndex: overlay.index,
            currentId: overlay.currentId,
            onPick: (index: number) => {
              if (approvalSnapshot !== null || questionSnapshot !== null || dialogSnapshot !== null)
                return;
              const option = overlay.modes[index];
              dispatchOverlay({ type: 'close' });
              if (option !== void 0) void runBackendModeCommand(option.id, option.name);
            },
          }),
        }),
      overlay.kind === 'plugin-install' &&
        pluginInstall.view !== void 0 &&
        /* @__PURE__ */ __moss_jsx(Box, {
          flexDirection: 'column',
          marginTop: 1,
          children: /* @__PURE__ */ __moss_jsx(PluginInstallPane, {
            step: pluginInstall.view.step,
            busy: pluginInstall.view.busy,
          }),
        }),
      overlay.kind === 'plugin-manage' &&
        pluginManage.view !== void 0 &&
        /* @__PURE__ */ __moss_jsx(Box, {
          flexDirection: 'column',
          marginTop: 1,
          children: /* @__PURE__ */ __moss_jsx(PluginManagePane, {
            step: pluginManage.view.step,
            busy: pluginManage.view.busy,
          }),
        }),
      overlay.kind === 'channel' &&
        /* @__PURE__ */ __moss_jsx(Box, {
          flexDirection: 'column',
          marginTop: 1,
          children: /* @__PURE__ */ __moss_jsx(ChannelPicker, {
            rows: channelRows,
            focusIndex: overlay.index,
            onPick: (index: number) => {
              if (approvalSnapshot !== null || questionSnapshot !== null || dialogSnapshot !== null)
                return;
              pickChannel(index);
            },
          }),
        }),
      overlay.kind === 'plan' &&
        /* @__PURE__ */ __moss_jsx(Box, {
          flexDirection: 'column',
          marginTop: 1,
          children: /* @__PURE__ */ __moss_jsx(PlanPicker, {
            focusIndex: overlay.index,
            currentOn: channel3.mode.plan === true,
            onPick: (index: number) => {
              dispatchOverlay({ type: 'close' });
              const on2 = index === 0;
              void runExternalCommand('plan', on2 ? '' : ' off');
            },
          }),
        }),
      overlay.kind === 'lang' &&
        /* @__PURE__ */ __moss_jsx(Box, {
          flexDirection: 'column',
          marginTop: 1,
          children: /* @__PURE__ */ __moss_jsx(LangPicker, {
            focusIndex: overlay.index,
            currentLang: getLang(),
            onPick: (index: number) => {
              const lang2 = LANGS[index];
              if (lang2 === void 0) return;
              dispatchOverlay({ type: 'close' });
              applyLang(lang2);
            },
          }),
        }),
      overlay.kind === 'theme' &&
        /* @__PURE__ */ __moss_jsx(Box, {
          flexDirection: 'column',
          marginTop: 1,
          children: /* @__PURE__ */ __moss_jsx(ThemePicker, {
            focusIndex: overlay.index,
            currentTheme: themeName,
            themeHost,
            onPick: (index: number) => {
              dispatchOverlay({ type: 'close' });
              const name = listThemeCatalog(themeHost)[index]?.name;
              if (name !== void 0) {
                const ok = setTheme(name);
                channel3.notify(
                  ok ? t('theme-switched-saved', { name }) : t('theme-switch-failed', { name }),
                  { color: ok ? 'success' : 'error' },
                );
              }
            },
          }),
        }),
      overlay.kind === 'history' &&
        /* @__PURE__ */ __moss_jsx(Box, {
          flexDirection: 'column',
          marginTop: 1,
          children: /* @__PURE__ */ __moss_jsx(HistorySearchDialog, {
            query: overlay.query,
            cursorOffset: overlay.cursor,
            matches: historyMatches,
            focusIndex: overlay.focus,
            onPick: (index: number) => {
              const entry2 = historyMatches[index];
              if (entry2) {
                setHistoryFill(entry2.text);
                dispatchOverlay({ type: 'close' });
              }
            },
          }),
        }),
      overlay.kind === 'rewind' &&
        /* @__PURE__ */ __moss_jsx(Box, {
          flexDirection: 'column',
          marginTop: 1,
          children: /* @__PURE__ */ __moss_jsx(RewindPicker, {
            rows: rewindRows,
            focusIndex: overlay.index,
            confirmRow: overlay.confirm,
            modes: overlay.modes,
            modeIndex: overlay.modeIndex,
            busy: overlay.busy,
            onPickRow: (index: number) => {
              dispatchOverlay({ type: 'set-index', kind: 'rewind', index });
            },
            onConfirm: () => {
              const row = overlay.confirm;
              if (row === null) return;
              dispatchOverlay({ type: 'close' });
              void performRewind(row);
            },
            onPickMode: (index: number) => {
              const row = overlay.confirm;
              if (row === null) return;
              const mode = index === 0 ? null : (overlay.modes?.[index - 1]?.id ?? null);
              dispatchOverlay({ type: 'close' });
              void performRewind(row, mode);
            },
          }),
        }),
      overlay.kind === 'file-actions' &&
        /* @__PURE__ */ __moss_jsx(Box, {
          flexDirection: 'column',
          marginTop: 1,
          children: /* @__PURE__ */ __moss_jsx(FileActionsPanel, {
            path: overlay.path,
            isDir: overlay.isDir,
            focusIndex: overlay.index,
            onPick: (index: number) => {
              const path = overlay.path;
              dispatchOverlay({ type: 'close' });
              runFileAction(index, path);
            },
          }),
        }),
      overlay.kind === 'search' &&
        /* @__PURE__ */ __moss_jsx(TranscriptSearch, {
          query: searchQuery,
          cursorOffset: searchCursor,
          count: searchCount,
          current: searchCurrent,
        }),
    ],
  });
  const withTitle = (content: React.ReactNode) =>
    /* @__PURE__ */ __moss_jsxs(RevealScopeContext.Provider, {
      value: revealScope,
      children: [
        /* @__PURE__ */ __moss_jsx(ChatTitle, {
          title: channel3.sessionTitle,
          working: channel3.working,
          focused: terminalFocused,
        }),
        content,
      ],
    });
  const screenOpen =
    channel3.pluginScene !== void 0 ||
    supervisorOpen ||
    settingsOpen ||
    subagentDetailId !== null ||
    subagentDashboardOpen ||
    sceneOpen ||
    agentView !== null ||
    onboardingOpen;
  if (interruptPanel !== null && screenOpen) {
    const node = /* @__PURE__ */ __moss_jsx(Box, {
      flexDirection: 'column',
      width: '100%',
      paddingX: 1,
      children: interruptPanel,
    });
    return withTitle(
      fullscreen ? node : /* @__PURE__ */ __moss_jsx(AlternateScreen, { children: node }),
    );
  }
  const pluginScene = channel3.pluginScene;
  if (pluginScene !== void 0) {
    const node = /* @__PURE__ */ __moss_jsx(PluginSceneBoundary, {
      id: pluginScene.id,
      onError: (id: string, error: Error) => {
        channel3.notify(t('plugin-scene-crashed', { id, err: error.message }), { color: 'error' });
        channel3.closePluginScene();
      },
      children: renderScene
        ? renderScene(pluginScene.id, channel3)
        : /* @__PURE__ */ __moss_jsxs(Text, { children: ['Scene unavailable: ', pluginScene.id] }),
    });
    return withTitle(
      fullscreen ? node : /* @__PURE__ */ __moss_jsx(AlternateScreen, { children: node }),
    );
  }
  if (onboardingOpen) {
    const node = /* @__PURE__ */ __moss_jsx(Onboarding, {
      channel: channel3,
      themeHost,
      onClose: closeOnboarding,
      onApplyLang: applyLang,
      onProviderSignIn: onboardingSignIn,
      onProviderAddProvider: runProviderSetup,
      onRunCommand: (name: string) => {
        if (!overlayCommandNames.has(name)) closeOnboarding('skipped');
        void runCommand(name, '');
      },
    });
    return withTitle(
      fullscreen ? node : /* @__PURE__ */ __moss_jsx(AlternateScreen, { children: node }),
    );
  }
  if (supervisorOpen) {
    const agentRowOf = (sessionId: string) => agentViewRows.find((row) => row.id === sessionId);
    const supervisorNode = /* @__PURE__ */ __moss_jsx(SessionSupervisor, {
      channel: channel3,
      home: homeDir(),
      onClose: closeHome,
      approval: approvalSnapshot,
      onApprove: (outcome: PermissionPanelOutcome, decision: PermissionPanelDecision) =>
        approvals.decide(outcome, decision),
      onOpenSession: async (sessionId: string) => {
        const result = await channel3.resumeTo(sessionId);
        if (!result.ok) return result;
        channel3.notify(t('resume-resumed'));
        suppressLogoIntroRef.current = true;
        setAgentViewReturnId(void 0);
        setSupervisorOpen(false);
        repaintTranscript();
        return result;
      },
      onNewSession: async (target: TuiWorkspaceTarget) => {
        const ok = await channel3.switchWorkspace(target);
        if (ok) {
          suppressLogoIntroRef.current = true;
          setAgentViewReturnId(void 0);
          setSupervisorOpen(false);
          repaintTranscript();
        }
        return ok;
      },
      onStopSession: async (sessionId: string) =>
        channel3.stopBackgroundAgent?.(sessionId) ?? false,
      liveStateOf: (sessionId: string) => {
        const row = agentRowOf(sessionId);
        if (row !== void 0)
          return { status: row.status, live: row.live, current: row.current, summary: row.summary };
        const hasAgentView = channel3.backendCapabilities?.commands.includes('agentview') ?? true;
        if (hasAgentView || sessionId !== channel3.agentId) return void 0;
        return {
          status: channel3.working ? 'working' : 'idle',
          live: true,
          current: true,
          summary: '',
        };
      },
    });
    const supervisorScene = /* @__PURE__ */ __moss_jsxs(__moss_Fragment, {
      children: [supervisorNode, /* @__PURE__ */ __moss_jsx(TooltipLayer, {})],
    });
    return withTitle(
      fullscreen
        ? supervisorScene
        : /* @__PURE__ */ __moss_jsx(AlternateScreen, { children: supervisorScene }),
    );
  }
  if (treeOpen) {
    const tree = /* @__PURE__ */ __moss_jsx(SessionTree, {
      channel: channel3,
      currentSessionId: channel3.agentId,
      onClose: () => setTreeOpen(false),
      onRestoreText: (text: string) => {
        pendingFillRef.current = String(channel3.agentId);
        setHistoryFill(text);
      },
    });
    return withTitle(
      fullscreen ? tree : /* @__PURE__ */ __moss_jsx(AlternateScreen, { children: tree }),
    );
  }
  if (settingsOpen) {
    const screen = /* @__PURE__ */ __moss_jsx(Settings, {
      channel: channel3,
      onClose: () => setSettingsOpen(false),
      statusFields,
    });
    return withTitle(
      fullscreen ? screen : /* @__PURE__ */ __moss_jsx(AlternateScreen, { children: screen }),
    );
  }
  if (agentView !== null) {
    const viewSubagent = channel3.subagents.find((s) => s.agentId === agentView.agentId);
    if (!viewSubagent) {
      setAgentView(null);
      return null;
    }
    const messageControl = channel3.subagentControl?.message;
    const loadTranscript = channel3.subagentControl?.history;
    const viewMessages =
      messageControl === void 0
        ? []
        : messageControl
            .messages()
            .filter((m) => m.from === agentView.agentId || m.to === agentView.agentId);
    const viewTarget = agentComposeTargetOf(
      agentView.agentId,
      new Map(
        channel3.subagents.map((s) => [
          s.agentId,
          s.name !== void 0 && s.name !== '' ? s.name : s.description,
        ]),
      ),
    );
    const viewScene = /* @__PURE__ */ __moss_jsx(AgentTranscriptScene, {
      subagent: viewSubagent,
      onFailureRead: (agent: SubagentState) => subagentFailureRead.acknowledge(failureScope, agent),
      source: agentView.source,
      onExit: () => exitAgentView(agentView.source),
      ...(loadTranscript === void 0 ? {} : { loadTranscript }),
      messages: viewMessages,
      ...(messageControl === void 0
        ? {}
        : { compose: { control: messageControl, target: viewTarget } }),
      roster: channel3.subagents,
      onSwitchAgent: switchViewedAgent,
    });
    return withTitle(
      fullscreen ? viewScene : /* @__PURE__ */ __moss_jsx(AlternateScreen, { children: viewScene }),
    );
  }
  if (subagentDetailId !== null) {
    const subagent = channel3.subagents.find((s) => s.agentId === subagentDetailId);
    if (!subagent) {
      setSubagentDetailId(null);
      openSubagentDashboard();
      return null;
    }
    const detailControl = channel3.subagentControl?.message;
    const detailMessages =
      detailControl === void 0
        ? []
        : detailControl
            .messages()
            .filter((m) => m.from === subagent.agentId || m.to === subagent.agentId);
    const detailTarget = agentComposeTargetOf(
      subagent.agentId,
      new Map(
        channel3.subagents.map((s) => [
          s.agentId,
          s.name !== void 0 && s.name !== '' ? s.name : s.description,
        ]),
      ),
    );
    const scene = /* @__PURE__ */ __moss_jsx(SubagentDetailScene, {
      subagent,
      onFailureRead: (agent: SubagentState) => subagentFailureRead.acknowledge(failureScope, agent),
      onInterrupt: (id: string) => channel3.subagentControl?.interrupt(id),
      ...(channel3.subagentControl?.history === void 0
        ? {}
        : { loadTranscript: channel3.subagentControl.history }),
      onOpenView: () =>
        openAgentView(subagent.agentId, { kind: 'agent-detail', agentId: subagent.agentId }),
      messages: detailMessages,
      ...(detailControl === void 0
        ? {}
        : { compose: { control: detailControl, target: detailTarget } }),
      onBack: () => {
        setSubagentDetailId(null);
        setSubagentDashboardOpen(true);
      },
    });
    return withTitle(
      fullscreen ? scene : /* @__PURE__ */ __moss_jsx(AlternateScreen, { children: scene }),
    );
  }
  if (jobsPanelOpen) {
    const panel = /* @__PURE__ */ __moss_jsx(JobsPanel, {
      jobs: channel3.backgroundJobs ?? [],
      initialFocusId: jobsPanelFocusId ?? void 0,
      onClose: () => {
        setJobsPanelOpen(false);
        setJobsPanelFocusId(null);
      },
      onWatchOutput: watchJobOutput,
      onKill: (id: string) => {
        if (channel3.jobControl?.kill(id) !== true) {
          channel3.notify(t('jobs-kill-failed', { id }), { color: 'error' });
        }
      },
    });
    return withTitle(
      fullscreen ? panel : /* @__PURE__ */ __moss_jsx(AlternateScreen, { children: panel }),
    );
  }
  if (btwSceneOpen) {
    const scene = /* @__PURE__ */ __moss_jsx(BtwThreadScene, {
      channel: channel3,
      onClose: () => setBtwSceneOpen(false),
      onFocusChat: sidePanel.focusChat,
    });
    return withTitle(
      fullscreen ? scene : /* @__PURE__ */ __moss_jsx(AlternateScreen, { children: scene }),
    );
  }
  if (subagentDashboardOpen) {
    const dashboard = /* @__PURE__ */ __moss_jsx(SubagentDashboard, {
      subagents: [...channel3.subagents],
      team: channel3.team,
      sessionId: channel3.sessionId,
      onSelect: (id: string) => {
        setSubagentDashboardOpen(false);
        setSubagentDetailId(id);
      },
      onOpenView: (id: string) => openAgentView(id, { kind: 'agents-dashboard' }),
      messages: channel3.subagentControl?.message?.messages(),
      onClose: () => setSubagentDashboardOpen(false),
    });
    return withTitle(
      fullscreen ? dashboard : /* @__PURE__ */ __moss_jsx(AlternateScreen, { children: dashboard }),
    );
  }
  const promptSelectionActive = selectionActive || overlay.kind !== 'none' || btwOverlayVisible;
  const promptReplacementOpen =
    approvalPanelNode !== null ||
    dialogSnapshot !== null ||
    overlay.kind === 'tips' ||
    (recap !== null && (!recap.auto || recap.expanded)) ||
    btwOverlayVisible ||
    questionPanelNode !== null;
  if (sceneOpen) {
    const scene = /* @__PURE__ */ __moss_jsx(TrajectoryScene, {
      channel: channel3,
      build: trajectory,
      onClose: closeScene,
    });
    return withTitle(
      fullscreen ? scene : /* @__PURE__ */ __moss_jsx(AlternateScreen, { children: scene }),
    );
  }
  const dialogOverlayOpen =
    dialogOverlayVisible(overlay, {
      workspaceTargetCount: workspaceTargets.length,
      effortOptionCount: effortOptions.length,
      presetOptionCount: presetOptions.length,
      panelCount: panelPickerRows.length,
    }) &&
    !(
      overlay.kind === 'permission' &&
      (approvalSnapshot !== null || questionSnapshot !== null || dialogSnapshot !== null)
    );
  const anchorUserRowId = timeline.pinnedId;
  const anchorUserText =
    anchorUserRowId === null
      ? null
      : (channel3.rows.find((row) => row.id === anchorUserRowId)?.text ?? null);
  const imagePreviewRegion = promptEditorOpen
    ? { columns: chatColumns, rows: terminalRows }
    : { columns: chatColumns, rows: handle?.getViewportHeight() ?? terminalRows };
  const imagePreviewNode =
    activePreview !== null && (activePreview.peek || imagePreviewOwned)
      ? /* @__PURE__ */ __moss_jsx(ImagePreviewOverlay, {
          image: activePreview.image,
          title: activePreview.title,
          navigation:
            previewGallery.length > 1 && previewIndex >= 0
              ? {
                  index: previewIndex,
                  total: previewGallery.length,
                  onPrevious: () => stepPreview(-1),
                  onNext: () => stepPreview(1),
                }
              : void 0,
          onClose: activePreview.peek
            ? () => setPeekSuppressed(peekKey(activePreview.image, activePreview.title))
            : () => dispatchOverlay({ type: 'close-if', kind: 'image-preview' }),
          region: imagePreviewRegion,
        })
      : null;
  const showWelcome =
    channel3.minimalUi !== true &&
    channel3.rows.length === 0 &&
    !channel3.working &&
    (channel3.sessionId === '' || channel3.ready);
  const fillQuickCommand = (name: string): void => {
    sidePanelRef.current?.focusChat();
    setHistoryFill(`/${name} `);
  };
  const resumeFromHome = (sessionId: string): void => {
    sidePanelRef.current?.focusChat();
    void channel3
      .resumeTo(sessionId)
      .then((result) => {
        if (!result.ok) return;
        channel3.notify(t('resume-resumed'));
        repaintTranscript();
      })
      .catch(() => {});
  };
  return withTitle(
    /* @__PURE__ */ __moss_jsxs(Box, {
      flexDirection: 'column',
      flexGrow: 1,
      width: '100%',
      children: [
        /* @__PURE__ */ __moss_jsxs(SidePanelLayout, {
          geometry: sidePanel.geometry,
          focus: sidePanel.focus,
          onActivateChat: sidePanel.focusChat,
          onActivatePanel: sidePanel.focusPanel,
          onResize: sidePanel.resize,
          side: /* @__PURE__ */ __moss_jsx(SidePanelColumn, {
            width: sidePanel.panelColumns,
            controller: sidePanel,
            channel: channel3,
            activity: workingActivity,
            attention: {
              approvals: approvalSnapshot !== null ? 1 : 0,
              questions: questionSnapshot !== null ? 1 : 0,
            },
            trajectory,
            onExpand: openPanelFullscreen,
            managePlugin: handleManagePlugin,
            showPluginDiagnostics: handleShowPluginDiagnostics,
            installPlugin: handleInstallPlugin,
            pluginWriteRevision,
          }),
          children: [
            <ShellHeader key="shell-header" channel={channel3} backendMode={backendModeStatus2} />,
            !isSticky &&
              timeline.activeId !== null &&
              /* @__PURE__ */ __moss_jsx(PinnedTurnHeader, {
                text: anchorUserText || null,
                onClick: () => {
                  const turn = timeline.turns.find((t2) => t2.id === anchorUserRowId);
                  if (turn) handle?.scrollTo(turn.top);
                  else if (anchorUserRowId !== null) seekRow(anchorUserRowId);
                  else handle?.scrollToBottom();
                },
              }),
            /* @__PURE__ */ __moss_jsxs(Box, {
              flexDirection: 'row',
              flexGrow: 1,
              flexShrink: 1,
              marginRight: sidePanel.split ? 0 : -pageInsetX,
              children: [
                /* @__PURE__ */ __moss_jsxs(ScrollBox, {
                  ref: setHandle,
                  flexDirection: 'column',
                  flexGrow: 1,
                  flexShrink: 1,
                  stickyScroll: true,
                  children: [
                    showWelcome ? (
                      <WelcomeDashboard
                        key="welcome-dashboard"
                        channel={channel3}
                        backendMode={backendModeStatus2}
                        fontId={splashFontIdOf(channel3.splashFont)}
                        interactive={fullscreen}
                        onQuickCommand={fillQuickCommand}
                        onResumeSession={resumeFromHome}
                      />
                    ) : null,
                    loadedContextVisible &&
                      /* @__PURE__ */ __moss_jsx(LoadedContextPanel, {
                        context: channel3.loadedContext,
                        open: loadedContextOpen,
                        onToggle: toggleLoadedContext,
                      }),
                    /* @__PURE__ */ __moss_jsx(MessageList, {
                      rows: channel3.rows,
                      failureHintRowId,
                      failureHint: t('traj-hint-failure', {
                        key: primaryComboString('trajectory'),
                      }),
                      expanded,
                      expandedRows,
                      selectedId: selectionActive ? selectedId : null,
                      onToggleRow: toggleRowExpanded,
                      streamViewToggledRows,
                      onToggleStreamView: toggleStreamView,
                      model: channel3.modelDisplay ?? channel3.model,
                      diffLayout: channel3.diffLayout,
                      thinkingFold: channel3.thinkingFold,
                      jobGroupFold: channel3.jobGroupFold,
                      toolBackground: channel3.toolBackground,
                      foldTerminalCommand: channel3.foldTerminalCommand,
                      turnUsageRow: channel3.turnUsageRow,
                      smoothStreaming: channel3.smoothStreaming,
                      activityFrames: channel3.activityFrames,
                      showAll: showAllMessages,
                      thinkingVisible,
                      historyPaintEnabled: !fullscreen,
                      fullscreen,
                      onToggleAll: () => {
                        setShowAllMessages((previous) => !previous);
                      },
                      onLoadOlder: () => channel3.loadOlder(),
                      registerRowRef,
                      scrollHandle: handle,
                      forceMountRowId,
                      newSinceRowId: isSticky ? null : lastSeenRowIdRef.current,
                      onUnseenCount: setUnseenCount,
                      onTimeline: setTimeline,
                      onOpenSubagent: setSubagentDetailId,
                      onOpenSubagentView: openSubagentViewFromCard,
                      onOpenJobs: openJobsPanel,
                      onOpenFile: openFileActions,
                      onPreviewFile: openPresentedImage,
                      sessionCwd: channel3.cwd,
                      onPreviewImage: openImagePreview,
                      suppressImageGraphics: activePreview !== null,
                      olderHistory: channel3.olderHistory,
                      onWatchJobOutput: watchJobOutput,
                    }),
                  ],
                }),
                (() => {
                  const gutter = normalizeScrollGutter(channel3.scrollGutter);
                  if (gutter === 'hidden') return null;
                  if (gutter === 'scrollbar') {
                    return /* @__PURE__ */ __moss_jsx(ScrollbarGutter, {
                      handle,
                      terminalWidth: chatColumns,
                    });
                  }
                  return /* @__PURE__ */ __moss_jsx(TimelineRail, {
                    handle,
                    turns: timeline.turns,
                    activeId: timeline.activeId,
                    upId: timeline.upId,
                    downId: timeline.downId,
                    terminalWidth: chatColumns,
                    hoverEnabled: !promptSelectionActive,
                    onRevealTurn: revealAndSeekRow,
                  });
                })(),
                !promptEditorOpen && imagePreviewNode,
              ],
            }),
            /* @__PURE__ */ __moss_jsxs(Box, {
              flexDirection: 'column',
              flexShrink: 0,
              children: [
                showPill &&
                  /* @__PURE__ */ __moss_jsx(NewMessagesPill, {
                    count: unseenCount,
                    onClick: () => handle?.scrollToBottom(),
                  }),
                channel3.working &&
                  (activitySlot &&
                  workingActivity !== void 0 &&
                  workingActivity.line !== '' &&
                  workingActivity.phase !== 'idle'
                    ? // 工作活动行取代随机动词 spinner
                      // 在回合运行期间：插件的实时行（thinking 文案 /
                      // 正在运行的工具 / 叙述）就是状态，同时将 spinner
                      // 槽位的 token 计数器保留为后缀。只有真实的活动
                      // 数据才会替换 spinner —— 在首个事件之前，或
                      // 在 `activity: false` 时，仍会渲染经典 spinner。该行
                      // 紧贴左边缘（无内边距），使自述读起来像
                      // transcript 的一部分，并与下方的 `❯` 提示符对齐。
                      /* @__PURE__ */ __moss_jsx(Box, {
                        marginTop: 1,
                        children: /* @__PURE__ */ __moss_jsx(ActivityLine, {
                          activity: workingActivity,
                          activityFrames: channel3.activityFrames,
                          warnPct: activityWarnPct,
                          warnDanger: activityWarnPct !== void 0 && activityWarnPct >= 95,
                          suffix: `${lastUploadTokens > 0 ? ` | ^ ${formatTokens(lastUploadTokens)}` : ''} | v ${formatTokens(Math.round(channel3.responseChars / 4))} tokens${compactionBadge === void 0 ? '' : ` | ${compactionBadge}`}`,
                        }),
                      })
                    : /* @__PURE__ */ __moss_jsx(WorkingSpinner, {
                        mode: channel3.spinnerMode,
                        hasActiveTools: channel3.activeToolCount > 0,
                        responseLengthRef,
                        uploadTokensRef,
                        loadingStartTimeRef,
                        totalPausedMsRef,
                        pauseStartTimeRef,
                        thinkingStatus,
                        suffix: compactionBadge,
                      })),
                !channel3.working &&
                  channel3.compaction !== void 0 && // 手动 `/compact` 在会话空闲时运行：该行占用
                  // spinner 槽位，使屏幕在其约 25-70 秒内永不显得卡死。
                  /* @__PURE__ */ __moss_jsx(CompactionStatusRow, {
                    compaction: channel3.compaction,
                    activityPreset: activitySlot ? channel3.activityFrames : void 0,
                  }),
                !(sidePanel.split && sidePanel.enabledPanelIds.includes('todo')) &&
                  !todoFooterHidden &&
                  (channel3.goal !== void 0 || (channel3.todos?.length ?? 0) > 0) &&
                  /* @__PURE__ */ __moss_jsx(GoalTodoPanel, {
                    channel: channel3,
                    collapsed: todoCollapsed,
                    onToggle: toggleTodoFooter,
                    idleDismissal: true,
                  }),
                !(sidePanel.split && sidePanel.activePanelId === TASK_TIMELINE_PANEL_ID) &&
                  timelineHasContent(taskTimeline) &&
                  taskTimeline.trees.length > 0 &&
                  /* @__PURE__ */ __moss_jsx(TaskTimelineStrip, { timeline: taskTimeline }),
                recap !== null &&
                  recap.auto &&
                  !recap.expanded &&
                  /* @__PURE__ */ __moss_jsx(AutoRecapRow, {
                    summary: recap.summary,
                    streaming: !recap.done,
                    onExpand: () => setRecap((prev) => (prev ? { ...prev, expanded: true } : prev)),
                    onDismiss: () => closeRecap(),
                  }),
                statusEntries.length > 0 && // 插件状态贡献（tuiStatus 接缝）：合并为一行，
                  // 由 Text 换行契约截断 —— 布局归宿主所有，
                  // 插件只拥有自己的文本。
                  /* @__PURE__ */ __moss_jsx(Text, {
                    dimColor: true,
                    wrap: 'truncate',
                    children: statusEntries.map((entry2) => entry2.text).join(' | '),
                  }),
                activePreview === null &&
                  statusViews.map((view) =>
                    /* @__PURE__ */ __moss_jsx(
                      PluginStatusViewBoundary,
                      {
                        viewKey: view.key,
                        onError: (key: string, error: Error) =>
                          statusContributions.reportViewError(key, error),
                        children: /* @__PURE__ */ __moss_jsx(Box, {
                          flexDirection: 'column',
                          flexShrink: 0,
                          maxHeight: view.maxRows,
                          overflow: 'hidden',
                          children: /* @__PURE__ */ __moss_jsx(Box, {
                            flexDirection: 'column',
                            flexShrink: 0,
                            children: React.createElement(view.component, {
                              React: React,
                              ui: STATUS_VIEW_UI,
                            }),
                          }),
                        }),
                      },
                      `${view.key}:${view.registrationId}`,
                    ),
                  ),
                /* @__PURE__ */ __moss_jsxs(Box, {
                  flexDirection: 'column',
                  flexShrink: 0,
                  children: [
                    approvalPanelNode !== null
                      ? approvalPanelNode
                      : dialogSnapshot !== null
                        ? /* @__PURE__ */ __moss_jsx(
                            ExtensionDialog,
                            {
                              dialog: dialogSnapshot,
                              onDecide: (value: unknown) =>
                                dialogs.decide(dialogSnapshot.key, value),
                              onCancel: () => dialogs.cancel(dialogSnapshot.key),
                            },
                            dialogSnapshot.key,
                          )
                        : overlay.kind === 'tips'
                          ? /* @__PURE__ */ __moss_jsx(Box, {
                              flexDirection: 'column',
                              marginTop: 1,
                              children: /* @__PURE__ */ __moss_jsx(TipsPanel, {
                                onClose: () => dispatchOverlay({ type: 'close-if', kind: 'tips' }),
                              }),
                            })
                          : recap !== null && (!recap.auto || recap.expanded)
                            ? /* @__PURE__ */ __moss_jsx(Box, {
                                flexDirection: 'column',
                                marginTop: 1,
                                children: /* @__PURE__ */ __moss_jsx(RecapPanel, {
                                  summary: recap.summary,
                                  title: recap.title,
                                  error: recap.error,
                                  streaming: !recap.done,
                                  titleApplied: recap.titleApplied,
                                  onClose: () => {
                                    if (recap.auto) {
                                      setRecap((prev) =>
                                        prev ? { ...prev, expanded: false } : prev,
                                      );
                                    } else {
                                      closeRecap();
                                    }
                                  },
                                  onCopy: () => {
                                    void setClipboard(recap.summary ?? '').then((raw) => {
                                      if (raw) writeRaw?.(raw);
                                    });
                                    channel3.notify(
                                      t('copied-chars', { n: (recap.summary ?? '').length }),
                                      { timeoutMs: 1500 },
                                    );
                                  },
                                  onApplyTitle: () => {
                                    if (recap.title === void 0 || recap.titleApplied) return;
                                    channel3.renameSession(recap.title);
                                    setRecap((prev) =>
                                      prev ? { ...prev, titleApplied: true } : prev,
                                    );
                                    channel3.notify(
                                      t('recap-title-applied-notify', { title: recap.title }),
                                      { color: 'success' },
                                    );
                                  },
                                }),
                              })
                            : btwOverlayVisible
                              ? // 浮层只在 btw 线程没有真正上屏时显示：面板未启用，或分栏渲不
                                // 出来（窄屏 / inline / splitEnabled=false），或分栏
                                // 在、但画的是别的面板。侧栏真的显示 btw 线程时浮层立即让位——
                                // 单一 surface（判定见 btwPanelOnScreen）。
                                /* @__PURE__ */ __moss_jsx(Box, {
                                  flexDirection: 'column',
                                  marginTop: 1,
                                  children: /* @__PURE__ */ __moss_jsx(BtwPanelFallback, {
                                    thread: btwOverlayThread,
                                    onClose: closeBtwOverlay,
                                    onCopy: (answer: string) => {
                                      void setClipboard(answer).then((raw) => {
                                        if (raw) writeRaw?.(raw);
                                      });
                                      channel3.notify(t('copied-chars', { n: answer.length }), {
                                        timeoutMs: 1500,
                                      });
                                    },
                                  }),
                                })
                              : questionPanelNode !== null
                                ? questionPanelNode
                                : null,
                    /* @__PURE__ */ __moss_jsx(
                      PromptInput,
                      {
                        channel: channel3,
                        mentionProviders: extensionMentions,
                        suspended: promptReplacementOpen,
                        cursorParking: overlay.kind === 'none' && sidePanel.focus !== 'panel',
                        draftCache: promptDraftRef.current,
                        onInputReady: () => {},
                        helpOpen,
                        onToggleHelp: () => {
                          setHelpOpen((previous) => !previous);
                        },
                        onRunCommand: runCommand,
                        selectionActive: promptSelectionActive,
                        fillText: historyFill,
                        onFillConsumed: () => setHistoryFill(null),
                        onRewindRequest: openRewind,
                        onBackgroundRequest: backgroundToAgentView,
                        onOpenSessions: () => {
                          agentViewOpenSessionRef.current = channel3.agentId;
                          setSupervisorOpen(true);
                        },
                        backendLabel: channel3.backendCapabilities.backendLabel,
                        backgroundAgentsNeedingInput:
                          // 只有真实 channel 提供该接缝；在 agent-view 之前的测试
                          // 桩不得增加底部行（依赖布局的
                          // 回归测试固定了可见行数）。该底部行仅在
                          // 有会话确实在等待（N > 0）时才渲染：
                          // 常驻的空闲行会在每个真实 channel 上
                          // 偷走一行 transcript —— 一行就足以将启动
                          // 标题完全滚出较矮的终端，暂停其视口
                          // 时钟，并改变每一项行数布局不变量。
                          channel3.agentViewRows !== void 0 && backgroundAgentsNeedingInput > 0
                            ? backgroundAgentsNeedingInput
                            : void 0,
                        controllerRef: promptControllerRef,
                        onCaretImage: handleCaretImage,
                        caretPreviewOpen: peekPreview !== null,
                        onDismissCaretPreview: dismissPeek,
                      },
                      'prompt-input',
                    ),
                    /* @__PURE__ */ __moss_jsx(StatusLine, {
                      channel: channel3,
                      activity: workingActivity,
                      selectionActive,
                      helpOpen,
                      pluginFields: statusFields,
                      backendMode: backendModeStatus2,
                      modelPicker: modelPickerStatus,
                      effortPicker: effortPickerStatus,
                      wake:
                        wakeBand === void 0
                          ? void 0
                          : {
                              band: wakeBand,
                              hint: trajectorySeen ? void 0 : primaryComboString('trajectory'),
                              onOpen: openScene,
                              hoverHint: primaryComboString('trajectory'),
                            },
                    }),
                    dialogOverlayOpen &&
                      /* @__PURE__ */ __moss_jsx(OverlayAbove, {
                        maxHeight: Math.max(terminalRows - 8, 1),
                        children: pickerPanels,
                      }),
                  ],
                }),
              ],
            }),
            /* @__PURE__ */ __moss_jsx(TooltipLayer, {
              invalidationKey: `${overlay.kind}:${dialogOverlayOpen}:${btwOverlayVisible}`,
              subscribeInvalidation: subscribeTooltipInvalidation,
            }),
          ],
        }),
        /* @__PURE__ */ __moss_jsx(PromptEditorLayer, {}),
        promptEditorOpen && imagePreviewNode,
      ],
    }),
  );
}
