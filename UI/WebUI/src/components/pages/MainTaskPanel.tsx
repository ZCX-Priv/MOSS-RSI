// UI/WebUI/src/components/pages/MainTaskPanel.tsx
import {
  closestCenter,
  DndContext,
  type DragEndEvent,
  PointerSensor,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import { restrictToHorizontalAxis, restrictToParentElement } from '@dnd-kit/modifiers';
import { horizontalListSortingStrategy, SortableContext, useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import {
  ArrowUp,
  Atom,
  Bot,
  ChevronLeft,
  ChevronRight,
  Circle,
  CircleAlert,
  Compass,
  Copy,
  FileDiff,
  FileText,
  FileWarning,
  Folder,
  HelpCircle,
  Inbox,
  Info,
  List,
  ListTodo,
  Loader2,
  MessageCircleMore,
  MessageCirclePlus,
  Package,
  PanelRight,
  Plus,
  ShieldCheck,
  Sparkles,
  SquareMousePointer,
  SquarePen,
  Stethoscope,
  Terminal,
  Trash2,
  Undo2,
  X,
  Zap,
} from 'lucide-react';
import {
  Fragment,
  lazy,
  memo,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';

import { useIsMobile, useWindowWidth } from '../../hooks/useMobile';
import { useOpenFilePreview } from '../../hooks/useOpenFilePreview';
import { usePlatform } from '../../hooks/usePlatform';
import { useResizable } from '../../hooks/useResizable';
import { useSessionHistory } from '../../hooks/useSessionHistory';
import { useSessionNodes } from '../../hooks/useSessionNodes';
import { useTabBarScroll } from '../../hooks/useTabBarScroll';
import { parseAttachmentBlock, stripAttachmentBlock } from '../../lib/attachment-block';
import { stripInjectBlock } from '../../lib/inject-block';
import { stripRefTags } from '../../lib/ref-tags';
import { computeReplyEnds, isEmptyAssistantPlaceholder, isSystemCard } from '../../lib/reply-end';
import {
  buildChatItems,
  type ChatListItem,
  createFoldKeyStore,
  type FoldKeyStore,
} from '../../lib/task-steps';
import { TERMINAL_SCRATCH_SCOPE } from '../../lib/terminal-scope';
import {
  looksLikeLanguage,
  resolveThinkingLang,
  THINKING_LANGUAGE_SAMPLE_CHARS,
} from '../../lib/thinking-language';
import { formatThinkingSeconds, thinkingPreview } from '../../lib/thinking-preview';
import { cn } from '../../lib/utils';
import { VirtualList, type VirtualListApi } from '../../lib/virtual-list/VirtualList';
import { onSessionTruncated } from '../../lib/ws-events';
import { archiveEntrySource, fileNameOf, MarkdownRenderer } from '../../render';

/** 文件预览分发器体积大且含大量懒加载渲染器，按需加载（不进入任务页初始 chunk） */
const FilePreviewPane = lazy(() =>
  import('../../render/file/FilePreviewPane').then((m) => ({ default: m.FilePreviewPane })),
);
import { setHydrationPaused } from '../../render/core/hydration-scheduler';
import type { OverlayType } from '../../types';
import { InsightDialog } from '../insight/InsightDialog';
import { AskAttachmentStrip } from '../shared/AskAttachmentStrip';
import { AskPromptCard } from '../shared/AskPromptCard';
import { MessageAttachmentCards } from '../shared/AttachmentCards';
import { CompactionCard } from '../shared/CompactionCard';
import { ConfirmPromptCard } from '../shared/ConfirmPromptCard';
import { ConnectionStatusTag } from '../shared/ConnectionStatusTag';
import { ControlHub } from '../shared/ControlHub';
import { type ConversationNodeItem, ConversationNodeRail } from '../shared/ConversationNodeRail';
import { FileTypeIcon } from '../shared/FileTypeIcon';
import { LazyModuleSlot } from '../shared/LazyModuleSlot';
import { MaxTurnsNoticeCard } from '../shared/MaxTurnsNoticeCard';
import { stripMentionTokens } from '../shared/mention-data';
import { MentionTokenText, useMentionLookups } from '../shared/MentionTokens';
import { MessageErrorBoundary } from '../shared/MessageErrorBoundary';
import { OutputLimitNoticeCard } from '../shared/OutputLimitNoticeCard';
import { PANEL_SHORTCUT_GROUPS, type PanelShortcutType } from '../shared/panel-shortcuts';
import { ScrollToBottomButton } from '../shared/ScrollToBottomButton';
import { SessionArtifacts } from '../shared/SessionArtifacts';
import { StatsBar } from '../shared/StatsBar';
import { TabShortcutRail } from '../shared/TabShortcutRail';
import { TaskInput } from '../shared/TaskInput';
import {
  ProcessFoldRow,
  RoundFoldNode,
  type StepRenderMode,
  TodoFoldRow,
} from '../shared/TaskStepNode';
import { ThinkingPreview } from '../shared/ThinkingPreview';
import { type ThinkingView, ThinkingViewToggle } from '../shared/ThinkingViewToggle';
import { TodoProgressCard, TodoRow } from '../shared/TodoProgressCard';
import {
  buildToolResultIndex,
  isAgentCall,
  parseAgentArgs,
  type ToolResultEntry,
  toToolResultEntry,
} from '../subagent/agent-calls';
import { type SubagentCallItem, SubagentCard } from '../subagent/SubagentCard';
import { Button } from '../ui/Button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '../ui/Collapsible';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../ui/Dialog';
import { Progress } from '../ui/Progress';
import { ScrollArea } from '../ui/ScrollArea';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '../ui/Sheet';
import { SidebarTrigger, useSidebar } from '../ui/Sidebar';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../ui/Tabs';
import { MessageActions, SystemErrorCard } from './SystemErrorCard';
// 工具卡片/程序卡片按需加载：它们携带预览/源码/diff/高亮等重渲染链，
// 拆出首屏 chunk 可显著降低 TaskPage 首包解析成本（打开会话更快可交互）。
// 通过 LazyModuleSlot 加载：失败可退避重试，且只降级单个卡片。
// 右侧面板（终端 xterm / 文件树 / 变更列表 / Computer）按需加载：
// 它们各自携带大量子依赖，但只有打开对应标签页时才需要渲染。
const TerminalPanel = lazy(() =>
  import('../shared/TerminalPanel').then((m) => ({ default: m.TerminalPanel })),
);
const ComputerPanel = lazy(() =>
  import('../shared/ComputerPanel').then((m) => ({ default: m.ComputerPanel })),
);
const FileBrowserPanel = lazy(() =>
  import('../shared/FileBrowserPanel').then((m) => ({ default: m.FileBrowserPanel })),
);
const FileChangesPanel = lazy(() =>
  import('../shared/FileChangesPanel').then((m) => ({ default: m.FileChangesPanel })),
);
const AgentBusPanel = lazy(() =>
  import('../subagent/AgentBusPanel').then((m) => ({ default: m.AgentBusPanel })),
);
// 侧边对话面板按需加载：打断 MainTaskPanel ↔ SideChatPanel 的静态循环依赖（SideChatPanel 静态复用主面板）
const SideChatLazy = lazy(() =>
  import('../side-chat/SideChatPanel').then((m) => ({ default: m.SideChatPanel })),
);
import { api } from '../../api/http';
import { wsClient } from '../../api/ws';
import { useTask } from '../../hooks/useTask';
import { hydrateAgentBus } from '../../lib/agent-bus';
import { copyText } from '../../lib/clipboard';
import { thinkingManualClosedStateKey, thinkingOpenStateKey } from '../../lib/thinking-ui';
import { setUiState, usePersistentState } from '../../lib/ui-state';
import {
  DEFAULT_SIDEBAR_TABS,
  RIGHT_PANEL_MIN_PX,
  RIGHT_PANEL_RATIO_MAX,
  RIGHT_PANEL_RATIO_MIN,
  SYSTEM_WORKING_DIRECTORY,
  useStore,
} from '../../store';
import type {
  AskQuestion,
  CompactPreview,
  ContextStats,
  SidebarTab,
  TaskMessage,
  TodoItem,
} from '../../types/api';

// 稳定引用的空数组，避免 useStore 选择器每次返回新 [] 触发 useSyncExternalStore 无限循环
const EMPTY_MESSAGES: TaskMessage[] = [];
const EMPTY_TODOS: TodoItem[] = [];

const EMPTY_QUEUE: Array<{
  id: string;
  content: string;
  timestamp: string;
  attachments?: string[];
}> = [];

// 用户消息附件：优先用后端结构化字段 message.attachments；老会话无该字段时回退
// lib/attachment-block 的 parseAttachmentBlock（同时覆盖「只发附件不打字 → 块在消息开头」）。

// 根据当前小时返回问候语 i18n key
function getGreetingKey(): string {
  const h = new Date().getHours();
  if (h >= 5 && h < 9) return 'task.greeting.morning'; // 早上好
  if (h >= 9 && h < 11) return 'task.greeting.forenoon'; // 上午好
  if (h >= 11 && h < 14) return 'task.greeting.noon'; // 中午好
  if (h >= 14 && h < 18) return 'task.greeting.afternoon'; // 下午好
  if (h >= 18 && h < 23) return 'task.greeting.evening'; // 晚上好
  return 'task.greeting.lateNight'; // 夜深了（23-4）
}

interface MainTaskPanelProps {
  /** 渲染的会话 id（主对话 taskId；空白新建页为空串；侧边对话为 sideChat.id） */
  sessionId: string;
  /**
   * 右侧边栏内嵌的侧边对话面板：
   * - 不渲染自身右侧面板 / 右侧快捷工具栏 / 左侧刻度列 / header 按钮；
   * - 不维护全局 activeSessionId / activeTaskId 指针；
   * - 右栏相关入口（附件文件预览等）代理到所属主对话。
   */
  embedded?: boolean;
  /** 输入框草稿键覆盖（草稿侧边对话用预分配 id 隔离，避免与 /task 空白页共享 '' 草稿） */
  composerKey?: string;
  /** 嵌入模式所属主对话 id（右栏入口代理目标） */
  parentSessionId?: string;
  onOpenOverlay?: (overlay: OverlayType) => void;
  /** 侧边对话发送代理（提供时覆盖默认 useTask.sendMessage 调用路径） */
  onSendMessageOverride?: (text: string, attachments?: string[]) => void | Promise<void>;
  /** 头部显示标题覆盖（侧边对话实时标题；提供时跳过 api.getTask fallback） */
  titleOverride?: string;
}

/**
 * 等待指定会话下一次「撤回/截断」事件落地（本地消息已按截断点删除）。
 * 「重新生成」先登记等待，再调截断；截断事件处理完后再重发 → 乐观新消息不会被同一次删除误删。
 * 超时兜底：WS 不可用时 1.5s 后放行。
 */
function waitNextSessionTruncated(sessionId: string, timeoutMs = 1500): Promise<void> {
  return new Promise<void>((resolve) => {
    let settled = false;
    let off: (() => void) | null = null;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      if (off) off();
      clearTimeout(timer);
      resolve();
    };
    off = onSessionTruncated((sid) => {
      if (sid === sessionId) finish();
    });
    const timer = setTimeout(finish, timeoutMs);
  });
}

/**
 * 对话区（消息列表 + 发送框）固定最大宽度：固定上限内自适应。
 * 可用宽度更小时列自身 w-full 自动收缩；不再按窗宽比例动态计算，避免小窗口下被压得过窄。
 */
const CHAT_MAX_WIDTH_PX = 768;

/**
 * 对话流垂直节奏（两级恒定间距）：
 * - 助手回复内部相邻内容块（折叠栏 / 正文 / 工具调用 / 待办等）统一 8px；
 * - 跨轮（用户消息、系统卡、每轮结尾操作栏、简洁挡整轮）统一 16px。
 * 间距只由渲染项容器的下边距唯一提供（见 renderItem），项内组件不得再自带上下外边距/内边距，
 * 避免多处 padding 叠加出忽宽忽窄的“大空行”。
 */
const CHAT_BLOCK_GAP = 'pb-2';
const CHAT_TURN_GAP = 'pb-4';

/** 右侧面板标签页（支持拖拽排序） */
interface SortableTabProps {
  tab: SidebarTab;
  isActive: boolean;
  canShowClose: boolean;
  onSelect: (id: string) => void;
  onRemove: (id: string) => void;
}
const SortableTab = memo(function SortableTab({
  tab,
  isActive,
  canShowClose,
  onSelect,
  onRemove,
}: SortableTabProps) {
  const { t } = useTranslation();
  const isMobile = useIsMobile();
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: tab.id,
  });
  // 追踪拖拽状态：拖拽结束后抑制紧随的 click 事件
  const wasDragRef = useRef(false);
  useEffect(() => {
    if (isDragging) {
      wasDragRef.current = true;
    } else if (wasDragRef.current) {
      const timer = setTimeout(() => {
        wasDragRef.current = false;
      });
      return () => clearTimeout(timer);
    }
  }, [isDragging]);

  // ── 移动端：长按 → 显示删除按钮（桌面端仍为常亮 × 按钮） ──
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [showDelete, setShowDelete] = useState(false);
  /** 长按计时器 */
  const pressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** 长按起始坐标（位移超阈值即取消，交给拖拽） */
  const pressStartRef = useRef<{ x: number; y: number } | null>(null);
  /** 本次长按已触发（抑制长按释放时紧随的 click，避免刚出现就被点掉） */
  const longPressFiredRef = useRef(false);
  /** 长按判定时长 */
  const LONG_PRESS_MS = 500;
  /** 位移阈值（超过则视为拖拽，取消长按） */
  const MOVE_CANCEL_PX = 8;

  const clearPressTimer = useCallback(() => {
    if (pressTimerRef.current !== null) {
      clearTimeout(pressTimerRef.current);
      pressTimerRef.current = null;
    }
  }, []);

  // 合并 ref（本组件根节点 + dnd 排序节点）：稳定引用，避免每次渲染重建导致节点 detach/attach
  const mergedRef = useCallback(
    (node: HTMLDivElement | null) => {
      rootRef.current = node;
      setNodeRef(node);
    },
    [setNodeRef],
  );

  // 长按监听：原生 pointer 事件（不侵入 dnd-kit 的 listeners，二者共存）
  useEffect(() => {
    if (!isMobile || !canShowClose) return;
    const el = rootRef.current;
    if (!el) return;
    const onDown = (e: PointerEvent) => {
      longPressFiredRef.current = false;
      pressStartRef.current = { x: e.clientX, y: e.clientY };
      clearPressTimer();
      pressTimerRef.current = setTimeout(() => {
        pressTimerRef.current = null;
        longPressFiredRef.current = true;
        setShowDelete(true);
      }, LONG_PRESS_MS);
    };
    const onMove = (e: PointerEvent) => {
      const start = pressStartRef.current;
      if (!start) return;
      if (
        Math.abs(e.clientX - start.x) > MOVE_CANCEL_PX ||
        Math.abs(e.clientY - start.y) > MOVE_CANCEL_PX
      ) {
        clearPressTimer();
      }
    };
    el.addEventListener('pointerdown', onDown);
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerup', clearPressTimer);
    el.addEventListener('pointercancel', clearPressTimer);
    el.addEventListener('pointerleave', clearPressTimer);
    return () => {
      clearPressTimer();
      el.removeEventListener('pointerdown', onDown);
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerup', clearPressTimer);
      el.removeEventListener('pointercancel', clearPressTimer);
      el.removeEventListener('pointerleave', clearPressTimer);
    };
  }, [isMobile, canShowClose, clearPressTimer]);

  // 组件卸载清理计时器
  useEffect(() => clearPressTimer, [clearPressTimer]);

  // 拖拽开始：取消长按并隐藏删除按钮（拖拽排序优先）
  useEffect(() => {
    if (isDragging) {
      clearPressTimer();
      setShowDelete(false);
    }
  }, [isDragging, clearPressTimer]);

  // 删除按钮显示期间：点击标签外部任意处 → 收起
  useEffect(() => {
    if (!showDelete) return;
    const onDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setShowDelete(false);
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  }, [showDelete]);

  const style = {
    transform: CSS.Translate.toString(transform),
    transition,
  };
  return (
    <div
      ref={mergedRef}
      data-tab-id={tab.id}
      style={style}
      {...attributes}
      {...listeners}
      onClick={() => {
        if (wasDragRef.current) {
          wasDragRef.current = false;
          return;
        }
        // 长按释放紧随的 click：不切换也不收起（保留刚出现的删除按钮）
        if (longPressFiredRef.current) {
          longPressFiredRef.current = false;
          return;
        }
        // 移动端已显示删除按钮时，点击标签本体 → 收起
        if (isMobile && showDelete) {
          setShowDelete(false);
          return;
        }
        onSelect(tab.id);
      }}
      className={cn(
        'group relative flex cursor-grab select-none items-center gap-1.5 rounded-lg border px-3 py-1 text-sm transition-colors',
        isDragging && 'z-10 border-border bg-muted text-foreground shadow-sm',
        isActive
          ? 'border-border bg-muted text-foreground'
          : 'border-transparent text-muted-foreground hover:bg-muted/50 hover:text-foreground',
      )}
    >
      {tab.type === 'start' ? (
        <Compass className="size-3.5" />
      ) : tab.type === 'terminal' ? (
        <Terminal className="size-3.5" />
      ) : tab.type === 'files' ? (
        <Folder className="size-3.5" />
      ) : tab.type === 'changes' ? (
        <FileDiff className="size-3.5" />
      ) : tab.type === 'computer' ? (
        <SquareMousePointer className="size-3.5" />
      ) : tab.type === 'agents' ? (
        <Bot className="size-3.5" />
      ) : tab.type === 'sidechat' ? (
        <MessageCircleMore className="size-3.5" />
      ) : tab.type === 'file' ? (
        <FileTypeIcon fileName={tab.title} size={14} className="shrink-0" />
      ) : (
        <List className="size-3.5" />
      )}
      <span
        className={cn(
          'truncate',
          tab.type === 'file' || tab.type === 'sidechat' ? 'max-w-[160px]' : 'max-w-[120px]',
        )}
        title={
          tab.type === 'file' || tab.type === 'sidechat'
            ? tab.title || (tab.type === 'sidechat' ? '侧边对话' : undefined)
            : undefined
        }
      >
        {tab.type === 'file'
          ? tab.title
          : tab.type === 'sidechat'
            ? tab.title || '侧边对话'
            : t(tab.title)}
      </span>
      {/* 关闭/删除：桌面端常亮 × 按钮；移动端长按后浮现删除按钮（单标签不显示） */}
      {canShowClose &&
        !isDragging &&
        (isMobile ? (
          showDelete ? (
            <button
              type="button"
              aria-label={t('task.deleteTab')}
              title={t('task.deleteTab')}
              onClick={(e) => {
                e.stopPropagation();
                setShowDelete(false);
                onRemove(tab.id);
              }}
              className="ml-0.5 flex size-5 shrink-0 items-center justify-center rounded text-destructive hover:bg-destructive/10"
            >
              <Trash2 className="size-3.5" />
            </button>
          ) : null
        ) : (
          <button
            type="button"
            aria-label={t('task.deleteTab')}
            title={t('task.deleteTab')}
            onClick={(e) => {
              e.stopPropagation();
              onRemove(tab.id);
            }}
            className="ml-0.5 flex size-4 shrink-0 items-center justify-center rounded hover:bg-muted"
          >
            <X className="size-3" />
          </button>
        ))}
    </div>
  );
});

/** 「开始」标签页：面板启动器；顺序/分组与右侧竖栏共用 panel-shortcuts.ts（分组间渲染分隔线） */
interface StartPanelProps {
  /** 点击某行：面板类由宿主按类型切换/新建标签；侧边对话由宿主新建/聚焦草稿标签 */
  onOpen: (type: PanelShortcutType, titleKey: string) => void;
  /** 移动端（Android 后端）：电脑操作不可用 */
  computerUnavailable?: boolean;
  /** 空白页无当前主对话：禁用侧边对话入口（与入口按钮空 conversationId 禁用语义一致） */
  sideChatUnavailable?: boolean;
}
function StartPanel({
  onOpen,
  computerUnavailable = false,
  sideChatUnavailable = false,
}: StartPanelProps) {
  const { t } = useTranslation();
  return (
    <div className="flex h-full items-center justify-center overflow-y-auto p-4">
      <div className="flex w-full max-w-xs flex-col items-center">
        <Compass className="mb-3 size-10 text-muted-foreground/40" strokeWidth={1.5} />
        <p className="mb-8 text-xs text-muted-foreground">{t('start.hint')}</p>
        <div className="flex w-full flex-col gap-3">
          {PANEL_SHORTCUT_GROUPS.map((group, groupIndex) => (
            <Fragment key={groupIndex}>
              {group.map(({ type, titleKey, fixedLabel, descKey, Icon }) => {
                const computerBlocked = type === 'computer' && computerUnavailable;
                const sideChatBlocked = type === 'sidechat' && sideChatUnavailable;
                const unavailable = computerBlocked || sideChatBlocked;
                const label = fixedLabel ?? (titleKey ? t(titleKey) : type);
                return (
                  <button
                    key={type}
                    type="button"
                    disabled={unavailable}
                    data-testid={type === 'sidechat' ? 'side-chat-start-entry' : undefined}
                    title={computerBlocked ? t('common.mobileUnavailable') : undefined}
                    onClick={() => {
                      if (!unavailable) onOpen(type, titleKey ?? fixedLabel ?? '');
                    }}
                    className={
                      unavailable
                        ? 'flex w-full cursor-not-allowed items-center gap-3 rounded-xl border border-border bg-muted/30 px-3.5 py-3 text-left opacity-50'
                        : 'flex w-full cursor-pointer items-center gap-3 rounded-xl border border-border bg-muted/30 px-3.5 py-3 text-left transition-colors hover:bg-muted'
                    }
                  >
                    <Icon className="size-5 shrink-0 text-muted-foreground" />
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate text-sm font-medium text-foreground">{label}</span>
                      <span className="truncate text-xs text-muted-foreground">
                        {computerBlocked ? t('common.mobileUnavailableDesc') : t(descKey)}
                      </span>
                    </span>
                  </button>
                );
              })}
              {groupIndex < PANEL_SHORTCUT_GROUPS.length - 1 && (
                <div
                  role="separator"
                  aria-orientation="horizontal"
                  className="h-px w-full bg-border"
                />
              )}
            </Fragment>
          ))}
        </div>
      </div>
    </div>
  );
}

/** token 数人性化：1048576→1M、1572864→1.5M、2299→2.3k、100000→100k、194→194 */
function formatTokens(n: number): string {
  const trim = (s: string) => (s.endsWith('.0') ? s.slice(0, -2) : s);
  if (n >= 1_000_000) return trim((n / 1_000_000).toFixed(1)) + 'M';
  if (n >= 1_000) return trim((n / 1_000).toFixed(1)) + 'k';
  return String(n);
}

/** 占用百分比分级精度：≥1% 取整；0.1%~1% 保留 1 位小数；<0.1% 显示下限标记。
 *  修复大窗口低占用时 Math.round 抹成 0% 的缺陷 */
function formatPercent(ratio: number): string {
  if (!Number.isFinite(ratio) || ratio <= 0) return '0%';
  const pct = ratio * 100;
  if (pct >= 1) return `${Math.round(pct)}%`;
  if (pct >= 0.1) return `${pct.toFixed(1)}%`;
  return '<0.1%';
}

/** token 构成堆叠条：system/env/summary/history 分段配色 + 占用百分比。
 *  分段宽度基于上下文窗口：各段之和 = 实际占用，剩余空白 = 未占用。
 *  统一口径：usedTokens（LLM 真实上报 promptTokens）优先于 breakdown 估算，
 *  与底部 StatsBar"输入"同源同值；无样本时回退发送视图估算。
 *  悬停显示完整占用明细：分段构成/剩余可用/上次请求/缓存命中/自动压缩阈值 */
function ContextStackedBar({ stats }: { stats: ContextStats }) {
  const { t } = useTranslation();
  const { breakdown, windowTokens, lastUsage, avgHitRate, compaction } = stats;
  const window = Math.max(1, windowTokens);
  const usedTokens = lastUsage?.promptTokens ?? null;
  const total = usedTokens && usedTokens > 0 ? usedTokens : breakdown.total;
  // 分段按 breakdown 占比缩放到 total（真实占用与估算存在系统性偏差时保持构成比例）
  const scale = breakdown.total > 0 ? total / breakdown.total : 0;
  const segments = [
    {
      key: 'system',
      value: breakdown.system,
      color: 'bg-context-system',
      label: t('context.segSystem'),
    },
    { key: 'env', value: breakdown.env, color: 'bg-context-env', label: t('context.segEnv') },
    {
      key: 'summary',
      value: breakdown.summary,
      color: 'bg-context-summary',
      label: t('context.segSummary'),
    },
    {
      key: 'history',
      value: breakdown.history,
      color: 'bg-context-history',
      label: t('context.segHistory'),
    },
    // 规则/记忆注入段（新后端字段；值为 0 时不渲染——旧数据无噪声）
    ...(breakdown.rules
      ? [
          {
            key: 'rules',
            value: breakdown.rules,
            color: 'bg-context-rules',
            label: t('context.segRules'),
          },
        ]
      : []),
    ...(breakdown.memory
      ? [
          {
            key: 'memory',
            value: breakdown.memory,
            color: 'bg-context-memory',
            label: t('context.segMemory'),
          },
        ]
      : []),
  ];
  const percentText = formatPercent(total / window);
  const usedText = formatTokens(total);
  const windowText = formatTokens(windowTokens);
  // 悬停完整明细（原生 title 支持 \n 多行）：占用 + 分段 + 剩余 + 上次请求 + 缓存命中 + 压缩阈值
  const titleLines: string[] = [
    t('context.usageTitle', { used: usedText, total: windowText, percent: percentText }),
    ...segments.map((s) => `${s.label}: ${formatTokens(s.value)}`),
    t('context.hoverRemaining', { remaining: formatTokens(Math.max(0, window - total)) }),
  ];
  if (lastUsage) {
    titleLines.push(
      t('context.hoverLastUsage', {
        prompt: formatTokens(lastUsage.promptTokens),
        completion: formatTokens(lastUsage.completionTokens),
        cached: formatTokens(lastUsage.cachedTokens),
      }),
    );
  }
  if (lastUsage && avgHitRate != null) {
    titleLines.push(
      t('context.hoverCacheHit', {
        rate: formatPercent(
          lastUsage.promptTokens > 0 ? lastUsage.cachedTokens / lastUsage.promptTokens : 0,
        ),
        avg: formatPercent(avgHitRate),
      }),
    );
  }
  if (compaction?.enabled) {
    // 阈值口径：可用输入预算（window − max_tokens − 余量），不是窗口本身
    const usable = stats.usableInputTokens ?? window;
    const threshold = usable * compaction.compactRatio;
    const left = threshold - total;
    titleLines.push(
      left >= 0
        ? t('context.hoverCompactThreshold', {
            threshold: formatTokens(threshold),
            left: formatTokens(left),
          })
        : t('context.hoverCompactReached', { threshold: formatTokens(threshold) }),
    );
  }
  if ((stats.blocks?.length ?? 0) > 0 || (stats.foldedMessages ?? 0) > 0) {
    titleLines.push(
      t('context.hoverBlocks', {
        blocks: stats.blocks?.length ?? 0,
        folded: stats.foldedMessages ?? 0,
      }),
    );
  }
  const barTitle = titleLines.join('\n');
  return (
    <div className="flex flex-1 items-center gap-2">
      <div className="flex h-2 flex-1 overflow-hidden rounded-full bg-muted" title={barTitle}>
        {segments.map((s) => (
          <div
            key={s.key}
            className={s.color}
            style={{ width: `${Math.min(100, ((s.value * scale) / window) * 100)}%` }}
          />
        ))}
      </div>
      <span className="text-xs tabular-nums text-muted-foreground" title={barTitle}>
        {percentText}
      </span>
    </div>
  );
}

/** 系统上下文分段折叠栏（「系统」标签页内的动态一栏栏） */
function SystemSectionItem({
  section,
}: {
  section: { id: string; title: string; tokens: number; content: string; defaultOpen?: boolean };
}) {
  return (
    <Collapsible defaultOpen={section.defaultOpen}>
      <CollapsibleTrigger className="group flex w-full items-center gap-1 rounded-md px-1.5 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground data-[state=open]:text-foreground">
        <ChevronRight className="size-3 transition-transform group-data-[state=open]:rotate-90" />
        <span className="truncate font-medium">{section.title}</span>
        <span className="ml-auto shrink-0 tabular-nums">~{section.tokens}</span>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="mt-1 max-h-48 overflow-y-auto whitespace-pre-wrap break-words rounded-md bg-muted/40 p-2 text-[11px] leading-relaxed">
          {section.content}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

/** 渲染单条消息 */
interface MessageBubbleProps {
  /** 当前会话 id（按需翻译 API 需要） */
  sessionId: string;
  message: TaskMessage;
  /** 消息级稳定排序键：相同错误合并时决定哪条消息展示完整错误卡 */
  orderBase: string;
  /**
   * 渲染模式：
   * - all：完整消息（独立消息）；
   * - body：仅正文（正文块）；
   * - thinking：仅思考行（过程段的思考片段）；
   * - tools：仅工具卡（过程段的工具片段）。
   */
  mode?: StepRenderMode;
  toolIconMap: Record<string, string>;
  /** 工具结果全局索引（跨消息匹配；见页面内的 buildToolResultIndex） */
  toolResults: Map<string, ToolResultEntry>;
  /** 流式生成中禁用撤回（防竞态） */
  truncateDisabled?: boolean;
  onTruncate?: (message: TaskMessage) => void;
  onCopy?: (content: string) => void;
  /** 统一 AI 回复操作栏「重新生成」：重跑该回复所对应的用户消息（回滚到该 user 消息后重发） */
  onRegenerate?: (message: TaskMessage) => void;
  /** 生成中禁用重新生成（防并发 run） */
  regenerateDisabled?: boolean;
  /** 是否渲染操作栏（每条「总 AI 消息」= 每段回复结尾都为 true；复制按钮据此出现） */
  showActions?: boolean;
  /** 是否展示「重新生成」按钮（仅最新一段回复结尾为 true） */
  showRegenerate?: boolean;
  /** 错误卡片「诊断」：打开 AI 错误诊断弹窗（入参为原始 provider 错误文本） */
  onDiagnose?: (errorDetail: string) => void;
  /** 轮数触顶卡「继续执行」：发送继续消息起新 run（轮数重新计数） */
  onContinue?: () => void;
  /** 生成中禁用继续按钮（防并发 run） */
  continueDisabled?: boolean;
  /** 点击用户消息附件卡片：在右侧边栏打开该文件预览标签页 */
  onOpenAttachment?: (path: string) => void;
  /**
   * 是否允许渐进渲染占位（默认 true 保持既有行为）。
   * 首屏可见项传 false → 直接完整渲染 Markdown（首帧即终态，无「明文占位→升级」闪动）；
   * overscan 区条目传 true → 占位后渐进水合（升级在视口外，不可见）。
   */
  deferContent?: boolean;
}
const MessageBubble = memo(function MessageBubble({
  sessionId,
  message,
  orderBase,
  mode = 'all',
  toolIconMap,
  toolResults,
  truncateDisabled,
  onTruncate,
  onCopy,
  onRegenerate,
  regenerateDisabled,
  showActions,
  showRegenerate,
  onDiagnose,
  onContinue,
  continueDisabled,
  onOpenAttachment,
  deferContent = true,
}: MessageBubbleProps) {
  const { t, i18n } = useTranslation();
  const stepDisplay = useStore((s) => s.stepDisplay);
  /** 正文 / 思考 / 工具卡的可见性由渲染模式决定 */
  const showContent = mode === 'all' || mode === 'body';
  const showThinking = mode === 'all' || mode === 'thinking';
  const showTools = mode === 'all' || mode === 'tools';
  // 思考区折叠状态：折叠时不挂载 MarkdownRenderer（长会话单条思考可达 6~13 万字符，
  // 折叠态仍渲染会同步解析全文并产生大量 DOM/水合任务，是上滑黑屏与启动卡死的主因）。
  // key 带会话与挡位：旧消息 id 可能是 `h<index>`，不带会话前缀会跨会话冲突；切挡位按新默认值重置。
  // 所有挡位（含详细 / 原始内容）默认收起，只显示状态行。
  const [thinkingOpen, setThinkingOpen] = usePersistentState(
    thinkingOpenStateKey(sessionId, message.id, stepDisplay),
    false,
  );
  // 原文/译文显示选择：按消息记住；默认原文，点击「译文」后才按需翻译
  const [thinkingView, setThinkingView] = usePersistentState<ThinkingView>(
    `${sessionId}:${message.id}:thinkingView`,
    'original',
  );
  // 思维链已是当前界面语言时，无需「原文/译文」切换（只取首段采样，避免流式期间全量扫描）
  const thinkingLangSample = (message.thinking ?? '').slice(0, THINKING_LANGUAGE_SAMPLE_CHARS);
  const thinkingInUiLanguage = useMemo(
    () => looksLikeLanguage(thinkingLangSample, resolveThinkingLang(i18n.language)),
    [thinkingLangSample, i18n.language],
  );
  const hasThinkingTranslation = !!message.thinkingTranslation;
  const translationPending = !!message.thinkingTranslationPending;
  const showingThinkingTranslation =
    thinkingView === 'translation' && (hasThinkingTranslation || translationPending);
  // 展示层剥离 `[mxxxx]`（实时 thinking 不改数据/offset，仅渲染时过滤）
  const thinkingText = stripRefTags(
    showingThinkingTranslation ? (message.thinkingTranslation ?? '') : (message.thinking ?? ''),
  );
  // 已触发按需翻译但译文未到：显示「翻译中…」
  const thinkingPending =
    showingThinkingTranslation && !hasThinkingTranslation && translationPending;
  // 按需翻译：仅在用户切换到译文时调用（请求中/失败重试由 ref 与 pending 状态约束）
  const translateRequestedRef = useRef(false);
  /** 旧持久化视图只自动补触发一次，失败后不进入重试循环 */
  const autoTranslateTriedRef = useRef(false);
  const requestThinkingTranslation = useCallback(() => {
    if (translateRequestedRef.current) return;
    if (message.streaming || message.thinkingStreaming) return;
    if (hasThinkingTranslation || translationPending) return;
    translateRequestedRef.current = true;
    autoTranslateTriedRef.current = true;
    const store = useStore.getState();
    // 清空可能存在的旧语言译文：译文分片 offset 从 0 开始，需与本地缓冲对齐
    store.updateMessage(sessionId, message.id, {
      thinkingTranslation: undefined,
      thinkingTranslationPending: true,
    });
    void api
      .translateThinking(sessionId, message.serverMessageId ?? message.id, message.historyIndex)
      .then((resp) => {
        if ('cached' in resp) {
          store.updateMessage(sessionId, message.id, {
            thinkingTranslation: resp.translation,
            thinkingTranslationLang: resp.lang,
            thinkingTranslationPending: false,
          });
        }
      })
      .catch((err) => {
        console.warn('translateThinking failed:', err);
        store.updateMessage(sessionId, message.id, { thinkingTranslationPending: false });
        setThinkingView('original');
        toast.error(t('task.thinkingTranslateFailed'));
      })
      .finally(() => {
        translateRequestedRef.current = false;
      });
  }, [
    sessionId,
    message.id,
    message.serverMessageId,
    message.historyIndex,
    message.streaming,
    message.thinkingStreaming,
    hasThinkingTranslation,
    translationPending,
    setThinkingView,
    t,
  ]);
  // 当前语言思维链无需译文视图：若持久化视图仍是 translation，复位为原文
  useEffect(() => {
    if (thinkingInUiLanguage && thinkingView === 'translation') setThinkingView('original');
  }, [thinkingInUiLanguage, thinkingView, setThinkingView]);
  // 兼容旧持久化选择：之前选过「译文」的消息，加载后补触发一次按需翻译（只一次）
  // 非思考模式（正文块 / 工具块）不挂载思考 UI，跳过副作用，避免同一消息多实例重复请求。
  useEffect(() => {
    if (!showThinking) return;
    if (autoTranslateTriedRef.current) return;
    if (
      thinkingView === 'translation' &&
      !thinkingInUiLanguage &&
      !hasThinkingTranslation &&
      !translationPending &&
      !message.streaming &&
      !message.thinkingStreaming
    ) {
      requestThinkingTranslation();
    }
  }, [
    showThinking,
    thinkingView,
    thinkingInUiLanguage,
    hasThinkingTranslation,
    translationPending,
    message.streaming,
    message.thinkingStreaming,
    requestThinkingTranslation,
  ]);
  // 翻译结束：失败/跳过时回退原文并提示
  useEffect(() => {
    if (!showThinking) return;
    if (!message.thinking) return;
    const key = message.serverMessageId ?? message.id;
    return wsClient.onMessage((msg) => {
      if (msg.type !== 'assistant-thinking-translation-end') return;
      const payload = (msg.payload ?? {}) as {
        messageId?: string;
        ok?: boolean;
        skipped?: boolean;
      };
      if (payload.messageId !== key) return;
      if (!payload.ok || payload.skipped) {
        setThinkingView('original');
        if (payload.skipped) toast.info(t('task.thinkingTranslateSkipped'));
        else toast.error(t('task.thinkingTranslateFailed'));
      }
    });
  }, [message.thinking, message.id, message.serverMessageId, setThinkingView, t]);
  const handleThinkingViewChange = (next: ThinkingView) => {
    if (next === 'translation') {
      if (!hasThinkingTranslation && !translationPending) {
        if (message.streaming || message.thinkingStreaming) {
          toast.info(t('task.thinkingTranslateWait'));
          return;
        }
        requestThinkingTranslation();
      }
    }
    setThinkingView(next);
  };
  // 显式思考：流式思考期间每 100ms 刷新一次「当前时刻」，驱动状态行秒数递增（0.1s 分辨率；非思考消息不启动定时器）
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (!message.thinkingStreaming) return;
    setNowMs(Date.now());
    const id = setInterval(() => setNowMs(Date.now()), 100);
    return () => clearInterval(id);
  }, [message.thinkingStreaming]);
  // 思考已用时（毫秒；渲染时经 formatThinkingSeconds 格式化）：
  // ① 完成后优先用后端持久化的 thinkingMs（刷新/重进会话仍可见）
  // ② 否则用本地记录的 thinkingStartedAt（流式中实时计时，完成后用 thinkingEndedAt 冻结兜底）
  // ③ 都没有（旧数据）→ 不显示秒数
  let thinkMs: number | null = null;
  if (message.thinkingMs != null) {
    thinkMs = Math.max(0, message.thinkingMs);
  } else if (message.thinkingStartedAt) {
    const started = Date.parse(message.thinkingStartedAt);
    if (Number.isFinite(started)) {
      if (message.thinkingStreaming) {
        thinkMs = Math.max(0, nowMs - started);
      } else if (message.thinkingEndedAt) {
        const ended = Date.parse(message.thinkingEndedAt);
        if (Number.isFinite(ended)) thinkMs = Math.max(0, ended - started);
      }
    }
  }
  // 思考预览：流式期间显示最新片段；翻译视图在译文仍在生成时保持可见并持续刷新。
  // 简洁/标准挡不显示预览（仅保留状态行与秒数），详细/原始挡保持原行为。
  const thinkingPreviewSuppressed = stepDisplay === 'compact' || stepDisplay === 'standard';
  const showThinkingPreview =
    !thinkingPreviewSuppressed &&
    (message.thinkingStreaming || (showingThinkingTranslation && translationPending));
  const thinkPreview = showThinkingPreview
    ? stripRefTags(
        showingThinkingTranslation
          ? message.thinkingTranslation
            ? thinkingPreview(message.thinkingTranslation)
            : translationPending
              ? t('task.thinkingTranslating')
              : ''
          : thinkingPreview(message.thinking),
      )
    : '';
  // 命令注入块（LLM 可见、UI 不可见）先剥离：气泡/附件解析/正文/复制都在「可见文本」上进行，
  // 刷新后从会话 JSON 重新加载同样走这里 → 不会突然显现模板正文
  const visibleContent = stripInjectBlock(message.content);
  // 用户消息附件：结构化字段优先（新消息，后端持久化），缺失时回退解析正文附件块（老会话）。
  // 正文一律剥离附件块，避免把 "附件：- 路径" 原文渲染进气泡。
  const parsed = message.role === 'user' ? parseAttachmentBlock(visibleContent) : null;
  const structuredPaths = message.attachments?.length ? message.attachments : null;
  const userPaths = structuredPaths ?? parsed?.paths ?? [];
  const userBody = structuredPaths
    ? (parsed?.body ?? stripAttachmentBlock(visibleContent))
    : (parsed?.body ?? visibleContent);
  const hasUserBody = userBody.trim().length > 0;

  // 系统提示消息：居中气泡（防御性保留；skill 持久模式已废弃，正常流程不再产生）
  if (message.role === 'system') {
    return (
      <div className="flex justify-center">
        <div className="flex items-center gap-1.5 rounded-full border border-border bg-muted px-3 py-1 text-xs text-muted-foreground">
          <Sparkles className="size-3 shrink-0" />
          <span className="max-w-md truncate">{message.content}</span>
        </div>
      </div>
    );
  }
  // 上下文压缩卡片：独立于普通气泡的居中卡片（前后 token 对比 + 摘要可展开 + 原文可恢复）
  if (message.compaction) {
    return <CompactionCard compaction={message.compaction} sessionId={sessionId} />;
  }
  // 轮数触顶提示卡：居中卡片（上限说明 + 继续执行按钮）
  if (message.maxTurnsNotice) {
    return (
      <MaxTurnsNoticeCard
        notice={message.maxTurnsNotice}
        onContinue={onContinue}
        disabled={continueDisabled}
      />
    );
  }
  // 输出长度触顶提示卡：居中卡片（截断说明 + 继续生成按钮）
  if (message.outputLimitNotice) {
    return (
      <OutputLimitNoticeCard
        notice={message.outputLimitNotice}
        onContinue={onContinue}
        disabled={continueDisabled}
      />
    );
  }
  // 防御：tool 已被适配层合并进 assistant；此处不应出现
  if (message.role === 'tool') return null;
  if (message.role === 'user') {
    return (
      <div className="group flex flex-col items-end gap-1">
        {userPaths.length > 0 && (
          <MessageAttachmentCards paths={userPaths} onOpen={onOpenAttachment ?? (() => {})} />
        )}
        {/* 只发附件不打字时正文为空：不渲染空气泡，只显示上方附件卡片行 */}
        {hasUserBody && (
          <div className="max-w-[80%] rounded-2xl border border-border bg-primary/10 px-3 py-2 text-sm text-foreground shadow-sm break-words whitespace-pre-wrap dark:bg-primary dark:text-primary-foreground dark:shadow-[0_2px_14px_rgba(0,0,0,0.35)]">
            <MentionTokenText text={userBody} onOpenFile={onOpenAttachment ?? (() => {})} />
          </div>
        )}
        {/* 操作行：复制 + 撤回（hover 显示；触屏常显；生成中撤回禁用） */}
        <div className="flex items-center gap-0.5 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100 max-md:opacity-100">
          <button
            type="button"
            title={t('task.messageCopy')}
            aria-label={t('task.messageCopy')}
            onClick={() => onCopy?.(visibleContent)}
            className="flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <Copy className="size-3.5" />
          </button>
          <button
            type="button"
            title={truncateDisabled ? t('task.truncateDisabled') : t('task.truncateMessage')}
            aria-label={t('task.truncateMessage')}
            disabled={truncateDisabled}
            onClick={() => onTruncate?.(message)}
            className="flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Undo2 className="size-3.5" />
          </button>
        </div>
      </div>
    );
  }

  // 工具调用分流：agent 调用走专属卡片，run_code 走程序/界面卡，其余走通用折叠卡
  // （todo 由 todo 折叠行 / 原始内容挡的进度卡代表，不进入通用工具卡）
  const agentCalls = message.toolCalls?.filter((tc) => isAgentCall(tc)) ?? [];
  const runCodeCalls = message.toolCalls?.filter((tc) => tc.name === 'run_code') ?? [];
  const otherCalls =
    message.toolCalls?.filter(
      (tc) => tc.name !== 'todo' && tc.name !== 'ask' && tc.name !== 'run_code' && !isAgentCall(tc),
    ) ?? [];

  // 模型请求失败「系统错误卡片」：实时（WS error）与历史恢复（system-error 消息）同构渲染。
  // 顶部固定标题 + 右侧「错误诊断」按钮；底部操作栏（复制 + 重新生成）仅在回复结尾出现，且不含 Harness 诊断。
  if (message.isError) {
    return (
      <SystemErrorCard
        message={message}
        onCopy={onCopy}
        onRegenerate={onRegenerate ? () => onRegenerate(message) : undefined}
        regenerateDisabled={regenerateDisabled}
        showActions={showActions}
        showRegenerate={showRegenerate}
        onDiagnose={onDiagnose}
      />
    );
  }

  // 历史空占位 assistant（无正文、无思考、无工具调用、无中断标记）：不渲染空气泡。
  // 这类消息来自进程中断/空回合，刷新后若渲染会留下无意义的空白间隙。
  if (isEmptyAssistantPlaceholder(message)) {
    return null;
  }

  // assistant 消息
  return (
    <div className="group/message flex min-w-0 flex-col gap-2">
      {/* thinking 折叠区：显式思考状态行（默认折叠；流式中展示实时秒数与最新片段预览，完成后保留总耗时）。
          折叠态不渲染正文：长会话 thinking 总量可达百万字符，折叠时仍解析/水合会把主线程打死。 */}
      {showThinking && message.thinking && (
        <details
          className="group min-w-0 overflow-hidden"
          open={thinkingOpen}
          onToggle={(e) => setThinkingOpen((e.currentTarget as HTMLDetailsElement).open)}
        >
          <summary
            className="flex min-w-0 cursor-pointer items-center gap-1.5 text-xs text-muted-foreground"
            onClick={(e) => {
              // 仅用户点击触发（程序化 setUiState 不触发 click）：记录本次是手动收起还是手动展开，
              // 供聚合行展开时决定是否强制展开该思考正文。
              const details = e.currentTarget.parentElement;
              if (details instanceof HTMLDetailsElement) {
                setUiState(
                  thinkingManualClosedStateKey(sessionId, message.id, stepDisplay),
                  details.open,
                );
              }
            }}
          >
            <ChevronRight className="size-3.5 shrink-0 transition-transform group-open:rotate-90" />
            {message.thinkingStreaming ? (
              <Loader2 className="size-3.5 shrink-0 animate-spin" />
            ) : (
              <Atom className="size-3.5 shrink-0" />
            )}
            <span className="shrink-0">
              {message.thinkingStreaming ? t('task.thinkingStreaming') : t('task.thinkingDone')}
            </span>
            {thinkMs != null && (
              <>
                <span className="shrink-0">·</span>
                <span className="shrink-0 tabular-nums">
                  {t('task.thinkingElapsed', { sec: formatThinkingSeconds(thinkMs) })}
                </span>
              </>
            )}
            {/* 预览仅在折叠态展示：展开后全文可见，隐藏预览避免重复。
                横向滚动发生在预览自身容器内，不撑宽会话布局。 */}
            <ThinkingPreview text={thinkPreview} />
            {/* 原文/译文胶囊仅在思维链展开且不是当前界面语言时显示 */}
            {thinkingOpen && !!message.thinking && !thinkingInUiLanguage && (
              <span
                className="ml-auto flex shrink-0 pl-2"
                onClick={(e) => {
                  // 胶囊位于 summary 内：阻止点击触发 details 折叠
                  e.preventDefault();
                  e.stopPropagation();
                }}
              >
                <ThinkingViewToggle
                  view={thinkingView}
                  pending={thinkingPending}
                  onChange={handleThinkingViewChange}
                />
              </span>
            )}
          </summary>
          {thinkingOpen && (
            <div className="mt-2">
              {thinkingPending ? (
                <div className="text-xs text-muted-foreground">{t('task.thinkingTranslating')}</div>
              ) : (
                <MarkdownRenderer
                  text={thinkingText}
                  // 译文流式生成期间同样按「未闭合」渲染，避免每个分片都整段解析
                  streaming={
                    showingThinkingTranslation ? translationPending : !!message.thinkingStreaming
                  }
                  variant="compact"
                  // 展开后也强制渐进水合（不随 inViewport 关闭）：超长思考按块分帧解析，
                  // 避免展开瞬间同步解析整段导致长任务。
                  defer
                />
              )}
            </div>
          )}
        </details>
      )}
      {/* 正文：完整显示（简洁挡的折叠由「一轮回复」节点承担，不再折叠单条正文） */}
      {showContent && message.content && !message.isError && (
        <div className="text-sm text-foreground">
          {/* 流式 spinner 经 cursor 渲染进文本流末尾，与最后一行文字同行（见 MarkdownRenderer / markdown.css） */}
          <MarkdownRenderer
            text={visibleContent}
            streaming={!!message.streaming}
            defer={deferContent && !message.streaming}
            cursor={
              message.streaming ? (
                <Loader2 className="ml-1 inline size-3 animate-spin" />
              ) : undefined
            }
          />
        </div>
      )}
      {/* agent 工具调用 → 合并为一张 Subagent 大卡片（头部 + 每行一个子代理，行可展开过程/报告）：
          结果统一从全局索引取（长耗时工具的结果消息未必紧邻本消息） */}
      {showTools && agentCalls.length > 0 && (
        <MessageErrorBoundary scope="card" orderKey={`${orderBase}:agent`}>
          <SubagentCard
            calls={agentCalls.map((tc): SubagentCallItem => {
              const matched = toolResults.get(tc.id);
              const args = parseAgentArgs(tc) ?? {};
              return {
                toolCallId: tc.id,
                template: args.template ?? '',
                task: args.task ?? '',
                ...(args.mode ? { mode: args.mode } : {}),
                status: tc.status,
                resultText: matched?.text,
                isError: matched?.isError,
                ...(matched?.lazy ? { lazy: true } : {}),
                ...(matched?.agentName ? { name: matched.agentName } : {}),
                ...(matched?.agentStatus ? { persistedStatus: matched.agentStatus } : {}),
              };
            })}
          />
        </MessageErrorBoundary>
      )}
      {/* todo 工具调用由「任务步骤节点」代表（lib/task-steps.ts），不再单独渲染进度卡 */}
      {/* ask 工具调用 → 渲染为可折叠问答卡片（默认折叠；仅已完成、有结果时渲染；进行中的由底部 AskPromptCard 处理） */}
      {showTools &&
        message.toolCalls
          ?.filter((tc) => tc.name === 'ask')
          .map((tc) => {
            const matchedResult = message.toolResults?.find((tr) => tr.toolCallId === tc.id);
            if (!matchedResult) return null; // 只渲染已完成的 ask
            const fullText = matchedResult.result.content
              .filter((c) => c.type === 'text')
              .map((c) => (c.type === 'text' ? c.text : ''))
              .join('\n');

            // 入参：questions 数组（新）或 question 单题（旧，attachments 在顶层）
            let args: { questions?: AskQuestion[]; question?: string; attachments?: string[] } = {};
            try {
              args = JSON.parse(tc.arguments || '{}') as {
                questions?: AskQuestion[];
                question?: string;
                attachments?: string[];
              };
            } catch {
              args = {};
            }

            // 结构化展示块（后端 metadata.display；locale 由后端统一，前端直接渲染）
            const meta = matchedResult.result.metadata as
              | {
                  action?: 'accept' | 'cancel';
                  questions?: AskQuestion[];
                  display?: Array<{ question: string; answer: string; attachments?: string[] }>;
                }
              | undefined;

            // agent 题面附件优先取归一化后的 meta.questions（含 attachments，覆盖新旧入参形态）；
            // 无 metadata（老会话）才回退 tc.arguments，并把旧扁平顶层 attachments 折进单题
            const metaQuestions =
              meta?.questions && meta.questions.length > 0 ? meta.questions : undefined;
            const argQuestions: AskQuestion[] =
              Array.isArray(args.questions) && args.questions.length > 0
                ? args.questions
                : args.question
                  ? [
                      {
                        id: 'q0',
                        question: args.question,
                        ...(Array.isArray(args.attachments) && args.attachments.length > 0
                          ? { attachments: args.attachments }
                          : {}),
                      },
                    ]
                  : [];
            const inputQuestions = metaQuestions ?? argQuestions;

            // display 为空（老会话）时回退：单题从文本解析「问题/用户回答」
            let display = meta?.display ?? [];
            if (display.length === 0) {
              if (meta?.action === 'cancel') {
                display = inputQuestions.map((q) => ({
                  question: q.question,
                  answer: '',
                  attachments: [],
                }));
              } else {
                let answerText = fullText;
                const marker = fullText.indexOf('用户回答：');
                if (marker !== -1) answerText = fullText.slice(marker + '用户回答：'.length);
                display = [
                  {
                    question: inputQuestions[0]?.question ?? '',
                    answer: answerText,
                    attachments: [],
                  },
                ];
              }
            }
            const cancelled = meta?.action === 'cancel';
            const onOpen = onOpenAttachment ?? (() => {});

            return (
              <details
                key={tc.id}
                className="group rounded-lg border border-border bg-card shadow-sm"
              >
                <summary className="flex cursor-pointer items-center gap-1.5 rounded-lg p-3">
                  <HelpCircle className="size-3.5 shrink-0 text-primary-strong" />
                  <span className="shrink-0 text-xs font-medium text-foreground">
                    {/* 非原始挡位套用统一工具文案；原始内容挡位显示原始工具名 ask */}
                    {stepDisplay === 'raw' ? 'ask' : t('task.toolCopy.ask.done')}
                  </span>
                  {display[0]?.question && (
                    <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                      {display[0].question}
                    </span>
                  )}
                  {display.length > 1 && (
                    <span className="shrink-0 text-[11px] text-muted-foreground">
                      {t('task.askQuestionCount', { count: display.length })}
                    </span>
                  )}
                  {cancelled && (
                    <span className="shrink-0 text-[11px] text-muted-foreground">
                      {t('task.askCancelledInline')}
                    </span>
                  )}
                  <ChevronRight className="size-3.5 shrink-0 text-muted-foreground transition-transform group-open:rotate-90" />
                </summary>
                <div className="flex flex-col gap-2.5 px-3 pb-3">
                  {display.map((blk, i) => {
                    // agent 题面附件（按题序对齐）
                    const agentAttachments = inputQuestions[i]?.attachments ?? [];
                    return (
                      <div key={i} className="flex flex-col gap-2">
                        <div className="flex flex-col gap-1">
                          <div className="text-xs text-muted-foreground/70">
                            {t('task.askQuestion')}
                          </div>
                          <p className="whitespace-pre-wrap text-sm text-foreground">
                            {blk.question}
                          </p>
                        </div>
                        {agentAttachments.length > 0 && (
                          <AskAttachmentStrip
                            items={agentAttachments.map((p) => ({ path: p, name: fileNameOf(p) }))}
                            onOpen={onOpen}
                          />
                        )}
                        {!cancelled && (
                          <div className="flex flex-col gap-1">
                            <div className="text-xs text-muted-foreground/70">
                              {t('task.askReply')}
                            </div>
                            <p className="whitespace-pre-wrap text-sm text-foreground">
                              <MentionTokenText
                                text={stripAttachmentBlock(blk.answer)}
                                onOpenFile={onOpen}
                              />
                            </p>
                          </div>
                        )}
                        {!cancelled && blk.attachments && blk.attachments.length > 0 && (
                          <AskAttachmentStrip
                            items={blk.attachments.map((p) => ({ path: p, name: fileNameOf(p) }))}
                            onOpen={onOpen}
                          />
                        )}
                      </div>
                    );
                  })}
                </div>
              </details>
            );
          })}
      {/* run_code 专属卡片：程序 / 日志 / 工具调用 / 界面 */}
      {showTools && runCodeCalls.length > 0 && (
        <div className="flex flex-col gap-2">
          {runCodeCalls.map((tc, cardIndex) => {
            const matchedResult = message.toolResults?.find((tr) => tr.toolCallId === tc.id);
            const indexed = toolResults.get(tc.id);
            return (
              <LazyModuleSlot
                key={tc.id}
                moduleKey="shared/RunCodeCard"
                importer={() => import('../shared/RunCodeCard')}
                orderKey={`${orderBase}:run:${cardIndex}`}
                fallback={<div className="h-5" />}
              >
                {(mod) => (
                  <mod.RunCodeCard
                    toolCall={tc}
                    result={matchedResult?.result}
                    fallbackText={indexed?.text}
                    fallbackIsError={indexed?.isError}
                    iconMap={toolIconMap}
                  />
                )}
              </LazyModuleSlot>
            );
          })}
        </div>
      )}
      {/* 非 todo/ask/agent/run_code 工具调用（可折叠：展开显示参数与结果）。
          agent 工具已由上方专属卡片渲染。 */}
      {showTools && otherCalls.length > 0 && (
        <div className="flex flex-col gap-2">
          {otherCalls.map((tc, cardIndex) => {
            const matchedResult = message.toolResults?.find((tr) => tr.toolCallId === tc.id);
            // 结果文本/错误标记回退到全局索引：长耗时工具的结果消息可能不紧邻本消息
            const indexed = toolResults.get(tc.id);
            return (
              <LazyModuleSlot
                key={tc.id}
                moduleKey="shared/ToolCallDetails"
                importer={() => import('../shared/ToolCallDetails')}
                orderKey={`${orderBase}:tool:${cardIndex}`}
                fallback={<div className="h-5" />}
              >
                {(mod) => (
                  <mod.ToolCallDetails
                    toolCall={tc}
                    result={matchedResult?.result}
                    fallbackText={indexed?.text}
                    fallbackIsError={indexed?.isError}
                    iconMap={toolIconMap}
                    stateKey={`${message.id}:tool:${tc.id}`}
                  />
                )}
              </LazyModuleSlot>
            );
          })}
        </div>
      )}
      {/* 上次进程中断遗留的未完成回复：标注在真正的断点（所有正文与工具卡片之后） */}
      {message.interrupted && (
        <div className="flex items-center gap-1 text-xs text-warning">
          <CircleAlert className="size-3.5 shrink-0" />
          <span>{t('task.interruptedReply')}</span>
        </div>
      )}
      {/* 操作栏已外置为回合尾的 replyFooter 虚拟列表项（见 task-steps.ts）：
          它永远排在整段回复的所有折叠行之后，纯工具/纯思考回复也显示。
          错误卡的操作栏仍由 SystemErrorCard 自带。 */}
    </div>
  );
});

export function MainTaskPanel({
  sessionId,
  embedded = false,
  composerKey,
  parentSessionId,
  onOpenOverlay,
  onSendMessageOverride,
  titleOverride,
}: MainTaskPanelProps) {
  const { t } = useTranslation();
  // 既有主体逻辑全部以 taskId 为会话标识：映射为 sessionId 入参，避免大面积改名
  const taskId = sessionId;
  const navigate = useNavigate();
  const workingDirectory = useStore((s) => s.workingDirectory);

  // 注册实时文件监控：任务打开 / 工作目录变化时绑定该目录（同一 cwd 重复注册只更新会话归属）。
  // 外部编辑器、终端脚本、后台进程的改动都会由 watcher 记录并进入「文件变更」面板。
  // 嵌入的侧边对话面板不渲染文件/变更面板：跳过重复目录注册，避免干扰主对话的 watch 归属。
  useEffect(() => {
    if (embedded) return;
    if (!taskId || !workingDirectory || workingDirectory === SYSTEM_WORKING_DIRECTORY) return;
    void api.watchFiles(workingDirectory, taskId).catch(() => {
      // 监控注册失败不阻断页面（面板仍可展示已有历史）
    });
  }, [taskId, workingDirectory, embedded]);
  // 右侧面板展开态（会话级）/宽度（全局）：store 内存态而非本地 state，TaskPage 因路由
  // 切换重挂载时保持不重置；开合按会话独立（一个会话收起不影响其他会话），宽度作为
  // UI 偏好跨会话共享；taskId 为空串（空白页）时读写 '' key，建会话时随对话转移
  const rightPanelOpen = useStore((s) => s.rightPanelOpenBySession[taskId] ?? false);
  const setRightPanelOpen = useStore((s) => s.setRightPanelOpen);
  // 右侧面板宽度 = 占整窗比例 × 窗口宽度（外观设置三档预设 + 拖拽微调，比例持久化）
  const rightPanelRatio = useStore((s) => s.rightPanelRatio);
  const setRightPanelRatio = useStore((s) => s.setRightPanelRatio);
  const isMobile = useIsMobile();
  const windowWidth = useWindowWidth();
  // 移动端（Android 后端）：电脑控制不可用 → 入口置灰/隐藏
  const { platform } = usePlatform();
  const computerUnavailable = platform.isAndroid;
  // 移动端侧边栏抽屉开合态：展开时顶栏「新建对话」快捷按钮自动隐藏（抽屉内已有同名按钮）
  const { openMobile } = useSidebar();

  // 右侧面板像素宽度：比例 × 窗宽（比例已由 store 钳制在 [窄, 宽] 区间）；
  // 再用 240px 兜底，防止极端窄窗口下面板不可用
  const rightPanelPx = Math.max(RIGHT_PANEL_MIN_PX, Math.round(rightPanelRatio * windowWidth));

  // 对话区宽度：固定上限 CHAT_MAX_WIDTH_PX + w-full 自适应（可用宽度不足时自动收缩、居中）。
  const chatMaxWidth = CHAT_MAX_WIDTH_PX;

  // 右侧面板拖拽调宽（仅桌面端内嵌 aside）：范围＝「窄 ~ 宽」，拖动像素宽度换算为精确比例
  const rightResize = useResizable({
    side: 'left',
    min: Math.round(RIGHT_PANEL_RATIO_MIN * windowWidth),
    max: Math.round(RIGHT_PANEL_RATIO_MAX * windowWidth),
    onChange: (px) => {
      // manual=true：拖拽产生的宽度 → 设置项显示「自定义」
      if (windowWidth > 0) setRightPanelRatio(px / windowWidth, true);
    },
  });

  // 右侧面板标签页拖拽排序
  const tabSensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
  );
  const handleTabDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    reorderSidebarTabs(taskId, String(active.id), String(over.id));
  };

  const messages = useStore((s) => s.messagesBySession[taskId] ?? EMPTY_MESSAGES);
  // 会话末尾产物入口的统计起点：最后一条用户消息时刻（没有用户消息则不渲染）
  const lastUserTs = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (messages[i].role === 'user') return messages[i].timestamp;
    }
    return undefined;
  }, [messages]);
  const stepDisplay = useStore((s) => s.stepDisplay);
  /**
   * 回复结尾索引（一次性 O(n) 预计算；见 lib/reply-end.ts）：
   * - replyEndIds：所有「一段 AI 回复的结尾」消息 id → 这些消息才挂「复制」按钮
   * - lastReplyEndId：最新的一段回复结尾 → 仅它挂「重新生成 / 诊断(Harness)」
   *
   * 流式更新通常只替换尾部消息：若尾部消息的 role / 是否有可操作正文未变，
   * 直接复用上一次结果，避免每帧全量扫描长会话。
   */
  const replyEndsCacheRef = useRef<{
    messages: readonly TaskMessage[];
    ends: ReturnType<typeof computeReplyEnds>;
  }>({ messages: EMPTY_MESSAGES, ends: { replyEndIds: new Set(), lastReplyEndId: null } });
  const { replyEndIds, lastReplyEndId } = useMemo(() => {
    const cache = replyEndsCacheRef.current;
    const prev = cache.messages;
    if (messages.length > 0 && messages.length === prev.length) {
      let prefixSame = true;
      for (let i = 0; i < messages.length - 1; i += 1) {
        if (messages[i] !== prev[i]) {
          prefixSame = false;
          break;
        }
      }
      const oldTail = prev[prev.length - 1];
      const newTail = messages[messages.length - 1];
      const hasBody = (m: TaskMessage): boolean =>
        m.isError ||
        (m.toolCalls?.length ?? 0) > 0 ||
        (m.thinking ?? '').trim().length > 0 ||
        m.content.trim().length > 0;
      if (
        prefixSame &&
        oldTail.id === newTail.id &&
        oldTail.role === newTail.role &&
        isSystemCard(oldTail) === isSystemCard(newTail) &&
        hasBody(oldTail) === hasBody(newTail)
      ) {
        cache.messages = messages;
        return cache.ends;
      }
    }
    const ends = computeReplyEnds(messages);
    replyEndsCacheRef.current = { messages, ends };
    return ends;
  }, [messages]);

  /**
   * 折叠行稳定身份 store（按会话隔离）：上滑 prepend / 流式 append 时保持 run/round
   * 的 key 不变，避免虚拟列表换 key 重挂载导致 usePersistentState 查不到展开状态。
   * 仅在渲染期做「会话变化则换 store」的缓存判断，不产生外部副作用。
   */
  const foldKeysRef = useRef<{ session: string; store: FoldKeyStore }>({
    session: '',
    store: createFoldKeyStore(),
  });
  if (foldKeysRef.current.session !== taskId) {
    foldKeysRef.current = { session: taskId, store: createFoldKeyStore() };
  }

  /**
   * 虚拟列表项：消息 / 任务步骤节点 / 简洁挡「一轮回复」节点 / 回合尾操作栏。
   * - 用户消息、系统卡、错误卡独立成项（key 仍为消息 id，左侧会话刻度跳转不受影响）；
   * - 标准/详细/原始：todo 生命周期与「无正文的思考/工具段」合并为步骤节点（见 lib/task-steps.ts）；
   * - 简洁：每轮回复合并为一个折叠节点（摘要行 + 最终正文）；
   * - 每个回复结尾额外产生 replyFooter 项，操作栏永远在整段回复的所有折叠行之后。
   * 分组是 O(n) 纯计算（不解析参数 JSON），流式期间可安全重算。
   */
  const chatItems = useMemo<ChatListItem[]>(
    () =>
      buildChatItems(messages, stepDisplay, {
        replyEndIds,
        foldKeys: foldKeysRef.current.store,
      }),
    [messages, stepDisplay, replyEndIds, taskId],
  );
  /**
   * 是否存在真实可折叠的内容（run / todo / 简洁挡有折叠的 round）：
   * 详细与原始内容挡不折叠过程，因此不算折叠状态。
   * 折叠状态下历史整段加载（折叠内容仍懒挂载）；无折叠时保持正常分页懒加载。
   */
  const hasFoldItems = useMemo(() => {
    if (stepDisplay === 'detailed' || stepDisplay === 'raw') return false;
    return chatItems.some(
      (item) =>
        item.kind === 'run' ||
        item.kind === 'todo' ||
        (item.kind === 'round' && item.round.hasFold),
    );
  }, [chatItems, stepDisplay]);
  /**
   * 工具结果全局索引（toolCallId → 结果文本/错误标记）。
   * 长耗时工具（subagent / 建队）的结果消息不保证紧邻其 assistant 消息，
   * 卡片必须跨整条消息列表取结果，否则刷新后报告与 teamId 全丢。
   *
   * 增量缓存：流式期间 store 每次追加都会产生新数组（每 rAF 一次），全量重建
   * O(n) 会随会话长度线性放大；append-only 时前缀引用不变，仅增量扫描尾部，
   * 前缀引用变化（工具结果原地更新 / 上滑 prepend / catchup patch）才全量重建。
   */
  const toolResultCacheRef = useRef<{
    messages: readonly TaskMessage[];
    index: Map<string, ToolResultEntry>;
  }>({
    messages: EMPTY_MESSAGES,
    index: new Map(),
  });
  const toolResultIndex = useMemo(() => {
    const cache = toolResultCacheRef.current;
    const prev = cache.messages;
    // 流式更新最常见形态：长度不变、仅尾部消息对象被替换。
    // 若被替换的消息没有工具结果，索引完全不变 → 直接复用旧 Map 引用，
    // 避免所有 MessageBubble 因 toolResults prop 身份变化而全量重渲。
    if (messages.length === prev.length && messages.length > 0) {
      let changedIndex = -1;
      let changedCount = 0;
      for (let i = 0; i < messages.length; i += 1) {
        if (messages[i] === prev[i]) continue;
        changedCount += 1;
        changedIndex = i;
        if (changedCount > 1) break;
      }
      if (changedCount === 1) {
        const changed = messages[changedIndex];
        if (!changed.toolResults || changed.toolResults.length === 0) {
          cache.messages = messages;
          return cache.index;
        }
        // 同长度但确实带工具结果：只把新增 toolCallId 合并进索引；
        // 已存在的 id 保持 first-wins（与全量重建一致）。
        let index: Map<string, ToolResultEntry> | null = null;
        for (const entry of changed.toolResults) {
          if (!entry.toolCallId) continue;
          if (cache.index.has(entry.toolCallId)) continue;
          if (!index) index = new Map(cache.index);
          index.set(entry.toolCallId, toToolResultEntry(entry.result));
        }
        if (index) {
          toolResultCacheRef.current = { messages, index };
          return index;
        }
        cache.messages = messages;
        return cache.index;
      }
    }
    if (messages.length > prev.length) {
      let prefixSame = true;
      for (let i = 0; i < prev.length; i++) {
        if (messages[i] !== prev[i]) {
          prefixSame = false;
          break;
        }
      }
      if (prefixSame) {
        // append-only：复用已有索引，仅扫描新增尾部（first-wins 语义与全量重建一致）
        const index = cache.index;
        for (let i = prev.length; i < messages.length; i++) {
          const results = messages[i].toolResults;
          if (!results) continue;
          for (const entry of results) {
            if (!entry.toolCallId || index.has(entry.toolCallId)) continue;
            index.set(entry.toolCallId, toToolResultEntry(entry.result));
          }
        }
        cache.messages = messages;
        return index;
      }
    }
    // prepend（上滑加载更早历史）：旧数组是新数组的「后缀」——复用旧索引（浅拷贝），
    // 只扫描新增的前缀并覆盖同 toolCallId（prepend 的新消息在时间序更早，first-wins 语义下优先）。
    // 避免每次上滑都全量重建 Map 并重复 join 全部工具结果文本（长会话下是上滑卡顿的来源之一）。
    if (messages.length > prev.length) {
      const offset = messages.length - prev.length;
      let suffixSame = true;
      for (let i = 0; i < prev.length; i++) {
        if (messages[offset + i] !== prev[i]) {
          suffixSame = false;
          break;
        }
      }
      if (suffixSame) {
        const index = new Map(cache.index);
        for (let i = 0; i < offset; i++) {
          const results = messages[i].toolResults;
          if (!results) continue;
          for (const entry of results) {
            if (!entry.toolCallId) continue;
            index.set(entry.toolCallId, toToolResultEntry(entry.result));
          }
        }
        toolResultCacheRef.current = { messages, index };
        return index;
      }
    }
    const index = buildToolResultIndex(messages);
    toolResultCacheRef.current = { messages, index };
    return index;
  }, [messages]);
  /** token 名单：队列预览 / 标题剥离用（与气泡渲染同口径） */
  const lookups = useMentionLookups();
  const isGenerating = useStore((s) => s.generatingBySession[taskId] ?? false);
  /** run 阶段：自动选模中时尾部占位显示「选择模型中」，完成后切回「响应中」 */
  const runPhase = useStore((s) => s.runPhaseBySession[taskId]);
  const isSending = useStore((s) => s.sendingBySession[taskId] ?? false);
  const isStopping = useStore((s) => s.stoppingBySession[taskId] ?? false);
  /** 会话恢复 / 尾部同步：与「空闲」是互斥展示态（不能同时显示两个矛盾状态） */
  const isRestoring = useStore((s) => s.wsRestoringBySession[taskId] ?? false);
  const isSyncing = useStore((s) => s.syncingBySession[taskId] ?? false);
  const task = useStore((s) => s.tasks.find((tk) => tk.id === taskId));
  // 隐藏会话（subagent 衍生任务）不在侧边栏列表，store.tasks 查不到 → 直连接口兜底标题
  const [fallbackTitle, setFallbackTitle] = useState<string | null>(null);
  const todos = useStore((s) => s.todosBySession[taskId] ?? EMPTY_TODOS);
  const pendingAsks = useStore((s) => s.pendingAsks);
  const pendingConfirms = useStore((s) => s.pendingConfirms);
  /** 自动审查进行中的会话计数（主会话 key；子代理审查已归属到父会话） */
  const reviewingSessions = useStore((s) => s.reviewingSessions);
  /**
   * 本任务可见的待确认权限：主会话自身 + 其派生的子代理（source.parentSessionId === taskId）。
   * 子代理确认汇总到主会话中控岛，卡片上标注权限来源。
   */
  const sessionConfirms = useMemo(
    () =>
      pendingConfirms.filter((c) => c.sessionId === taskId || c.source?.parentSessionId === taskId),
    [pendingConfirms, taskId],
  );
  const messageQueue = useStore((s) => s.messageQueueBySession[taskId] ?? EMPTY_QUEUE);
  const removeFromMessageQueue = useStore((s) => s.removeFromMessageQueue);
  // 当前会话 run 统计（中控岛下方指标栏）与中控岛展开模块
  const runStats = useStore((s) => s.runStatsBySession[taskId]);
  const hubActiveModule = useStore((s) => s.hubActiveModuleBySession[taskId]);
  const setHubActiveModule = useStore((s) => s.setHubActiveModule);

  // ===== 中控岛自动展开/折叠 =====
  // 仅「新提问 / 新权限确认」到达时自动展开对应模块；处理完成后自动折叠。
  // Todo 不再自动展开（只随 chip 手动切换，面板内容仍随 store 实时刷新）。
  const prevAskCountRef = useRef(0);
  const prevConfirmCountRef = useRef(0);
  /** 上一次处理的会话 id（切换会话时重置基准，防跨会话比较误触发） */
  const lastHubTaskIdRef = useRef('');

  /** 用户手动切换模块（chips 点击/折叠按钮） */
  const handleHubModuleChange = useCallback(
    (moduleId: string | null) => {
      setHubActiveModule(taskId, moduleId);
    },
    [setHubActiveModule, taskId],
  );

  // 自动行为：新提问/权限确认到达 → 自动展开并切换对应类别；回答/处理后 → 默认折叠。
  useEffect(() => {
    if (!taskId) return;
    // 会话切换：重置基准状态（在比较前执行，避免旧会话计数误触发）
    if (lastHubTaskIdRef.current !== taskId) {
      lastHubTaskIdRef.current = taskId;
      prevAskCountRef.current = 0;
      prevConfirmCountRef.current = 0;
    }
    const askCount = pendingAsks.filter((a) => a.sessionId === taskId).length;
    const confirmCount = sessionConfirms.length;
    const prevAsk = prevAskCountRef.current;
    const prevConfirm = prevConfirmCountRef.current;
    prevAskCountRef.current = askCount;
    prevConfirmCountRef.current = confirmCount;

    // 新提问到达：切换/展开 ask（阻塞 agent，最高优先级）
    if (askCount > prevAsk) {
      setHubActiveModule(taskId, 'ask');
      return;
    }
    // 提问清空（已回答）：默认折叠；仍有待确认权限则切过去
    if (prevAsk > 0 && askCount === 0 && hubActiveModule === 'ask') {
      setHubActiveModule(taskId, confirmCount > 0 ? 'permission' : null);
      return;
    }
    // 新权限确认到达：切换/展开 permission
    if (confirmCount > prevConfirm) {
      setHubActiveModule(taskId, 'permission');
      return;
    }
    // 权限确认清空（已处理）：默认折叠；仍有待答提问则切回去
    if (prevConfirm > 0 && confirmCount === 0 && hubActiveModule === 'permission') {
      setHubActiveModule(taskId, askCount > 0 ? 'ask' : null);
    }
  }, [pendingAsks, pendingConfirms, hubActiveModule, taskId, setHubActiveModule]);

  // ===== 消息撤回（截断）状态机 =====
  /** 待确认的撤回目标（用户消息） */
  const [truncateTarget, setTruncateTarget] = useState<TaskMessage | null>(null);
  // ===== 滚动控制（自建虚拟列表：followOutput 仅在「已在底部」时跟随）=====
  const listApiRef = useRef<VirtualListApi | null>(null);
  const [atBottom, setAtBottom] = useState(true);
  /** 滚动容器 DOM 的 state 副本：供对话节点导航（当前节点判定 / 跳转）使用 */
  const [scrollerEl, setScrollerEl] = useState<HTMLDivElement | null>(null);
  /** 跟随态快照（供发送时读取最新值，不触发重渲染） */
  const atBottomRef = useRef(true);
  /** 预览加载中 */
  const [truncateLoading, setTruncateLoading] = useState(false);
  /** 预览结果 */
  const [truncatePreview, setTruncatePreview] = useState<{
    messagesToRemove: Array<{ index: number; role: string; content: string }>;
    fileChanges: Array<{ absPath: string; operation: string; toolName: string; timestamp: string }>;
    rollbackSkippedReason?: 'no-file-history' | 'no-timestamp';
  } | null>(null);
  /** 执行中 */
  const [truncating, setTruncating] = useState(false);
  // ===== AI 错误诊断弹窗 =====
  const [diagnosisOpen, setDiagnosisOpen] = useState(false);
  const [diagnosisError, setDiagnosisError] = useState('');
  // Harness 缺陷诊断弹窗（操作栏「诊断」按钮触发；与错误诊断弹窗相互独立）
  const [harnessOpen, setHarnessOpen] = useState(false);
  const context = useStore((s) => s.contextBySession[taskId]);
  /** 上下文引擎统计（token 构成/缓存命中/压缩状态/系统分段；stats API + WS 事件维护） */
  const contextStats = useStore((s) => s.contextStatsBySession[taskId]);

  // ===== 手动压缩状态机（空闲可用 + 确认对话框） =====
  const [compactDialogOpen, setCompactDialogOpen] = useState(false);
  const [compactPreview, setCompactPreview] = useState<CompactPreview | null>(null);
  const [compactPreviewLoading, setCompactPreviewLoading] = useState(false);
  const [compacting, setCompacting] = useState(false);

  // 右侧边栏标签页：按会话隔离（taskId → { tabs, activeId }）；无记录的会话回退默认「开始」
  const sessionTabs = useStore((s) => s.sidebarTabsBySession[taskId]);
  const sidebarTabs = useMemo(() => sessionTabs?.tabs ?? DEFAULT_SIDEBAR_TABS, [sessionTabs]);
  const activeSidebarTabId = sessionTabs?.activeId ?? sidebarTabs[0]?.id ?? null;
  const addSidebarTab = useStore((s) => s.addSidebarTab);
  const removeSidebarTab = useStore((s) => s.removeSidebarTab);
  const setActiveSidebarTab = useStore((s) => s.setActiveSidebarTab);
  const reorderSidebarTabs = useStore((s) => s.reorderSidebarTabs);
  const resetSidebarTabs = useStore((s) => s.resetSidebarTabs);
  const convertSidebarTab = useStore((s) => s.convertSidebarTab);
  const requestCloseSideChat = useStore((s) => s.requestCloseSideChat);
  const clearComposerDraft = useStore((s) => s.clearComposerDraft);
  const createSideChat = useStore((s) => s.createSideChat);
  const toolIconMap = useStore((s) => s.toolIconMap);
  const { sendMessage, abort, editQueuedMessage, sendQueuedNow } = useTask();
  // 统一文件预览入口：桌面端 → 右侧边栏标签；移动端 → 仅侧边栏入口走标签，其余走弹层
  const openFilePreview = useOpenFilePreview();

  // 点击消息流附件卡片：按平台/来源决定预览方式并展开面板
  // 嵌入侧边对话：文件预览在所属主对话的右侧边栏打开（避免嵌套右栏/不可见标签）
  const openAttachment = useCallback(
    (path: string) => {
      openFilePreview(embedded && parentSessionId ? parentSessionId : taskId, path);
    },
    [openFilePreview, taskId, embedded, parentSessionId],
  );

  // 当前活跃标签对象
  const activeTab = sidebarTabs.find((t) => t.id === activeSidebarTabId) ?? sidebarTabs[0];
  // 压缩包内层标签：稳定引用地构造其内容源（否则 effect 依赖抖动 → 反复重新提取）
  const archiveEntry = activeTab?.type === 'file' ? activeTab.archiveEntry : undefined;
  const fileTabSource = useMemo(
    () => (archiveEntry ? archiveEntrySource(archiveEntry) : undefined),
    [archiveEntry],
  );
  // 终端标签存在时面板常驻保活（切到其它标签只隐藏、不卸载）
  const hasTerminalTab = sidebarTabs.some((tab) => tab.type === 'terminal');

  // 「开始」面板：面板类打开/切换到某类型标签；当前正在看的「开始」页原地变身，不再新开标签。
  // 侧边对话入口走草稿/聚焦逻辑（不转换当前开始页标签）。
  const openTabType = useCallback(
    (type: PanelShortcutType, titleKey: string) => {
      if (type === 'sidechat') {
        if (taskId) createSideChat(taskId);
        return;
      }
      // 已开该类型 → 直接切换
      const existing = sidebarTabs.find((tab) => tab.type === type);
      if (existing) {
        setActiveSidebarTab(taskId, existing.id);
        return;
      }
      // 未开 → 当前是「开始」页则原地转换，否则新增（多开始页时不会误改其它页）
      if (activeTab?.type === 'start') convertSidebarTab(taskId, activeTab.id, type, titleKey);
      else addSidebarTab(taskId, type, titleKey);
    },
    [
      sidebarTabs,
      activeTab,
      addSidebarTab,
      setActiveSidebarTab,
      convertSidebarTab,
      taskId,
      createSideChat,
    ],
  );

  // 右侧快捷工具栏：面板类先展开面板，再切换到已有标签或新建对应标签；
  // 侧边对话入口直接走新建/聚焦草稿逻辑（createSideChat 内部负责展开右侧面板）。
  const openShortcutTab = useCallback(
    (type: PanelShortcutType, titleKey: string) => {
      if (type === 'sidechat') {
        if (taskId) createSideChat(taskId);
        return;
      }
      setRightPanelOpen(taskId, true);
      const existing = sidebarTabs.find((tab) => tab.type === type);
      if (existing) {
        setActiveSidebarTab(taskId, existing.id);
        return;
      }
      addSidebarTab(taskId, type, titleKey);
    },
    [sidebarTabs, addSidebarTab, setActiveSidebarTab, setRightPanelOpen, taskId, createSideChat],
  );

  // 右侧边栏标签切换/关闭（稳定引用：SortableTab 为 memo 组件）：
  // - 侧边对话草稿标签：直接移除标签（不弹确认、不产生后端数据），并清理该草稿的输入草稿；
  // - 侧边对话正式标签：走「是否保留对话记录」确认弹窗（保留/不保留由弹窗动作处理标签移除）；
  // - 其它标签：沿用原有直接移除行为。
  const handleSelectTab = useCallback(
    (id: string) => setActiveSidebarTab(taskId, id),
    [setActiveSidebarTab, taskId],
  );
  const handleRemoveTab = useCallback(
    (id: string) => {
      const tab = sidebarTabs.find((tb) => tb.id === id);
      if (tab?.type === 'sidechat' && tab.sideChatId) {
        if (tab.sideChatDraft) {
          clearComposerDraft(tab.sideChatId);
          removeSidebarTab(taskId, id);
        } else {
          requestCloseSideChat(tab.sideChatId);
        }
        return;
      }
      removeSidebarTab(taskId, id);
    },
    [sidebarTabs, taskId, removeSidebarTab, requestCloseSideChat, clearComposerDraft],
  );

  // 标签栏单行横向滚动：按「一个标签页」滚动 + 新建/激活标签自动滚入视野（哪边还有内容才显示箭头）
  const {
    ref: tabBarRef,
    canScrollLeft: canScrollTabsLeft,
    canScrollRight: canScrollTabsRight,
    onScroll: onTabBarScroll,
    scrollByTab: scrollTabs,
    scrollTabIntoView: scrollTabIntoView,
  } = useTabBarScroll<HTMLDivElement>();

  // 新建/激活/排序后让当前标签自动滚入视野（已完整可见时为空操作）
  useEffect(() => {
    scrollTabIntoView(activeTab?.id);
  }, [activeTab?.id, sidebarTabs.length, scrollTabIntoView]);

  // 隐藏会话标题兜底：store.tasks 无该任务（subagent 衍生会话已被侧边栏过滤）时，
  // 直连 /api/tasks/:id 取标题；任务进入 store 后自动让位（task 存在则清空兜底）。
  // 侧边对话由 titleOverride 提供实时标题，跳过该请求；主对话详情同时回填 sideChats 元数据。
  useEffect(() => {
    if (!taskId || task || titleOverride !== undefined) {
      setFallbackTitle(null);
      return;
    }
    let alive = true;
    void api
      .getTask(taskId)
      .then((resp) => {
        if (!alive) return;
        setFallbackTitle(resp.task.title);
        if (Array.isArray(resp.task.sideChats)) {
          useStore.getState().syncSideChatsForParent(taskId, resp.task.sideChats);
        }
      })
      .catch(() => {
        if (alive) setFallbackTitle(null);
      });
    return () => {
      alive = false;
    };
  }, [taskId, task, titleOverride]);

  // 多智能体总线水合：刷新后恢复 async 后台子代理的运行/完成状态（一次请求，失败静默）
  useEffect(() => {
    if (!taskId) return;
    let alive = true;
    void api
      .getAgentBusSnapshot({ root: taskId, limit: 200 })
      .then((snapshot) => {
        if (alive) hydrateAgentBus(snapshot.members);
      })
      .catch(() => {
        // 总线不可用/后端未就绪：实时事件与历史文本仍可兜底
      });
    return () => {
      alive = false;
    };
  }, [taskId]);

  // ===== 会话编排（订阅 + 状态快照 + 分页 + 断线对齐 + 半截流式续接）=====
  // 历史加载 / todos / 上下文 / 统计 / 压缩卡片 / 半截草稿恢复全部收敛在 hook 内，
  // 组件只消费结果（分页游标、加载态、上滑加载更早）。
  const {
    loadOlder,
    hasMoreBefore,
    loadingBefore,
    loaded: historyLoaded,
    reload: reloadHistory,
    prefetchMore,
  } = useSessionHistory(taskId, listApiRef, { loadAllOlder: hasFoldItems, activate: !embedded });

  /**
   * 启动里程碑：会话首屏历史真正就绪后才标记（Splash 据此判定「页面已加载完成」）。
   * 空白页（taskId=''）由 Splash 直接视为就绪，无需标记。
   */
  const bootSessionMarkedRef = useRef<string | null>(null);
  useEffect(() => {
    if (!taskId || !historyLoaded) return;
    if (bootSessionMarkedRef.current === taskId) return;
    bootSessionMarkedRef.current = taskId;
    useStore.getState().markSessionReady(taskId);
  }, [taskId, historyLoaded]);

  // ===== 自动滚动（自建虚拟列表接管）=====
  // followOutput 仅在「已在底部」时跟随 → 用户上滑查看历史时绝不被拉回；
  // atBottomStateChange 同步按钮显隐；scrollToBottom 走列表 api 的 scrollToBottom。
  const scrollToBottom = useCallback((behavior: ScrollBehavior = 'smooth') => {
    listApiRef.current?.scrollToBottom(behavior);
  }, []);
  const handleAtBottomChange = useCallback((v: boolean) => {
    atBottomRef.current = v;
    setAtBottom(v);
  }, []);

  /**
   * 列表未挂载时（空白页 / 历史未加载）滚动状态失去意义：
   * 复位为「在底部」，避免上一会话用户上滑后残留的 atBottom=false
   * 让「返回底部」按钮在空白页幽灵出现（列表不在，无人能回调重置）。
   */
  useEffect(() => {
    if (messages.length > 0) return;
    if (atBottomRef.current) return;
    atBottomRef.current = true;
    setAtBottom(true);
  }, [messages.length]);

  /** 滚动容器 DOM（用于判定「是否真的在顶部」，见 handleStartReached） */
  const scrollerElRef = useRef<HTMLDivElement | null>(null);

  /**
   * 接近顶部 → 静默加载更早的一页（阈值由 VirtualList.startReachedThreshold 控制）。
   * 不再手动判定 scrollTop：VirtualList 已按 800px 预取距离触发，观感是「无限流」。
   */
  const handleStartReached = useCallback(() => {
    loadOlder();
  }, [loadOlder]);

  /**
   * 首屏 / 切回会话：末页到达后强制定位到最新消息（每会话一次）。
   * 为什么需要：虚拟列表的 initialBottom 只在「首次带数据的渲染」生效，
   * 而切回会话时列表可能先用 store 里的旧缓存渲染、随后被末页替换；
   * 显式定位一次可保证任何路径下「打开会话即看到最新消息」。
   */
  const tailAnchoredRef = useRef<string | null>(null);
  useEffect(() => {
    if (!taskId || messages.length === 0) return;
    const meta = useStore.getState().historyMetaBySession[taskId];
    if (!meta?.loaded) return;
    if (tailAnchoredRef.current === taskId) return;
    tailAnchoredRef.current = taskId;
    requestAnimationFrame(() => {
      listApiRef.current?.scrollToBottom('auto');
      atBottomRef.current = true;
      setAtBottom(true);
    });
  }, [taskId, messages.length]);

  const contextFiles = context?.files ?? [];
  const totalTokens = context?.totalTokens ?? 0;
  const maxTokens = context?.maxTokens ?? 1;
  const contextPercent = maxTokens > 0 ? Math.round((totalTokens / maxTokens) * 100) : 0;

  // 「响应中」占位门控：生成中且尾条尚无可视输出时显示。
  // 后端首个 assistant 事件（thinking / tool-call-delta）会先建出一条空占位 assistant 消息，
  // 若仍按「尾条非 assistant」判定，提示会在占位无内容时凭空消失（用户看到的「一片死寂」）。
  const tail = messages[messages.length - 1];
  const tailHasVisibleOutput =
    !!tail &&
    tail.role === 'assistant' &&
    (tail.content.trim().length > 0 ||
      (tail.thinking ?? '').trim().length > 0 ||
      (tail.toolCalls?.length ?? 0) > 0);
  const showTailThinking = isGenerating && !tailHasVisibleOutput;
  const thinkingText =
    runPhase === 'selecting-model' ? t('task.selectingModel') : t('task.thinking');

  // ===== 右侧面板 Tab 切换状态机 =====
  // 默认"系统"；仅当 LLM 真实读取文件（WS context-updated，read/grep/glob）时自动切到"文件"；
  // 用户手动切换后不再自动切换（尊重用户操作）；切换会话时重置回"系统"。
  const [contextTab, setContextTab] = useState('system');
  const contextTabUserTouchedRef = useRef(false);
  const prevTaskIdRef = useRef(taskId);
  const contextFileReadSeq = useStore((s) => s.contextFileReadSeqBySession[taskId]);
  // LLM 新读取文件（seq 递增）且用户未手动切换过 → 自动切到"文件"
  useEffect(() => {
    if (contextFileReadSeq == null || contextFileReadSeq < 1) return;
    if (contextTabUserTouchedRef.current) return;
    setContextTab('files');
  }, [contextFileReadSeq]);
  // 会话切换：重置为默认"系统"，恢复自动切换能力
  useEffect(() => {
    if (prevTaskIdRef.current === taskId) return;
    prevTaskIdRef.current = taskId;
    contextTabUserTouchedRef.current = false;
    setContextTab('system');
  }, [taskId]);
  // 进入空白页（新任务）时重置右侧边栏标签为默认「开始」（覆盖侧边栏/移动端各新任务入口）
  // 嵌入的草稿侧边对话 taskId 也为 ''，但属于父会话右栏内的草稿面板，不得重置新任务空白页的标签
  const prevTabsTaskIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (embedded) return;
    if (taskId === '' && prevTabsTaskIdRef.current !== '') resetSidebarTabs('');
    prevTabsTaskIdRef.current = taskId;
  }, [taskId, resetSidebarTabs, embedded]);
  // 受控值防御：contextTab 指向的条件 tab（summary）消失时回退"系统"
  const contextTabValue =
    contextTab === 'summary' && !contextStats?.breakdown?.summary ? 'system' : contextTab;

  // 空状态：发送消息后创建任务并跳转；任务态：直接发送到当前 session
  const handleSend = useCallback(
    async (text: string, attachments?: string[]) => {
      // 发送后总是回到最新消息（上滑读历史时也回底，刻度列随滚动回到最新节点）：
      // 已在底部用瞬时定位（无视觉跳动），否则平滑（超远距离由 scrollToBottom 内部降级为瞬时）
      scrollToBottom(atBottomRef.current ? 'auto' : 'smooth');
      if (onSendMessageOverride) {
        // 侧边对话：交由调用方走同一主任务区发送函数（useTask.sendMessage）
        await onSendMessageOverride(text, attachments);
        return;
      }
      if (taskId) {
        sendMessage(text, { taskId, attachments });
      } else {
        // 空白页首条消息：sendMessage 同步预分配会话 id、写入乐观任务与用户消息后，
        // 通过 onSessionReady 立即导航 —— 配合 flushSync 同步应用路由，点发送即刻就是任务页，
        // 不存在「taskId 为空」的过渡帧（无需居中/底部加载态）。
        sendMessage(text, {
          // 显式声明空白页 = 新建会话：禁止 sendMessage 回退到遗留的 activeTaskId
          // （否则会静默投递到旧 session 且因未视为新建而不导航）
          taskId: '',
          attachments,
          onSessionReady: (id) => {
            // 面板开合状态随对话转移到新会话，避免 navigate 重挂载后收起
            useStore.getState().migrateRightPanelState('', id);
            // flushSync：同步提交路由更新；否则 navigate 走低优先级 transition，
            // 期间 taskId 仍为空 → 仍会渲染空白页（欢迎页）一帧
            navigate(`/task/${id}`, { flushSync: true });
          },
        });
      }
    },
    [taskId, sendMessage, navigate, scrollToBottom, onSendMessageOverride],
  );

  /** 轮数触顶卡「继续执行」：稳定引用（内联箭头每次渲染都新建，会让 MessageBubble 的 memo 恒失效 → 整列表重渲） */
  const handleContinue = useCallback(
    () => void handleSend(t('task.maxTurnsContinue')),
    [handleSend, t],
  );

  // ===== 消息撤回流程 =====
  /** 点击撤回按钮：拉取预览并弹确认框 */
  const handleTruncateClick = useCallback(
    async (message: TaskMessage) => {
      if (!taskId || isGenerating) return;
      setTruncateTarget(message);
      setTruncatePreview(null);
      setTruncateLoading(true);
      try {
        const resp = await api.previewTruncate(taskId, message.timestamp, message.content);
        setTruncatePreview({
          messagesToRemove: resp.messagesToRemove,
          fileChanges: resp.fileChanges,
          ...(resp.rollbackSkippedReason
            ? { rollbackSkippedReason: resp.rollbackSkippedReason }
            : {}),
        });
      } catch {
        // 预览失败（后端未就绪/旧消息无时间戳）：仍允许执行（只删消息）
        setTruncatePreview({ messagesToRemove: [], fileChanges: [] });
      } finally {
        setTruncateLoading(false);
      }
    },
    [taskId, isGenerating],
  );

  /** 确认撤回：执行截断（软删除 + 文件回滚），toast 提供恢复入口 */
  const handleTruncateConfirm = useCallback(async () => {
    if (!taskId || !truncateTarget) return;
    setTruncating(true);
    try {
      const resp = await api.truncateSession(
        taskId,
        truncateTarget.timestamp,
        truncateTarget.content,
      );
      // 撤回用户消息 → 正文（剥离注入块/附件块）+ 附件自动回填发送框，供用户修改后重发。
      // 先剥注入块再剥附件块（与发送顺序「正文 → 附件块 → 注入块」一致）。
      if (truncateTarget.role === 'user') {
        const body = stripAttachmentBlock(stripInjectBlock(truncateTarget.content));
        const parsed = parseAttachmentBlock(truncateTarget.content);
        const paths = [
          ...new Set([...(truncateTarget.attachments ?? []), ...(parsed?.paths ?? [])]),
        ];
        if (body.trim() || paths.length > 0) {
          useStore.getState().injectComposer(body, paths, undefined, taskId);
        }
      }
      // 撤回期间不允许生成中操作；历史变更后运行/错误态都由后端重算，
      // 这里先本地清理，随后以 session-truncated.payload.error 为准。
      useStore.getState().clearGroupRuntimeSession(taskId);
      useStore.getState().touchSessionRuntime(taskId);
      const hasFiles = resp.rolledBackFiles > 0;
      toast(t('task.truncateDone', { count: resp.removedCount, files: resp.rolledBackFiles }), {
        description: hasFiles
          ? t('task.truncateFilesRolled', { files: resp.rolledBackFiles })
          : undefined,
        action: {
          label: t('task.truncateRestore'),
          onClick: async () => {
            try {
              const restoreResp = await api.restoreTruncate(taskId);
              // 防御性刷新：WS 断线重连期间 session-restored 事件可能丢失，
              // 恢复成功后直接按末页整体重载（WS 正常时两者幂等一致）
              if (restoreResp.restoredCount > 0) {
                useStore.getState().setTruncateBackup(taskId, undefined);
                await reloadHistory();
              }
            } catch {
              toast.error(t('task.truncateRestoreFailed'));
            }
          },
        },
        duration: 15000,
      });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('task.truncateFailed'));
    } finally {
      setTruncating(false);
      setTruncateTarget(null);
      setTruncatePreview(null);
    }
  }, [taskId, truncateTarget, t, reloadHistory]);

  /** 复制消息文本 */
  const handleCopyMessage = useCallback(
    (content: string) => {
      void copyText(content).then((ok) => {
        if (ok) toast.success(t('task.messageCopied'));
        else toast.error(t('common.copyManualHint'));
      });
    },
    [t],
  );

  /** 打开 AI 错误诊断弹窗（入参为原始 provider 错误文本） */
  const handleDiagnose = useCallback((errorDetail: string) => {
    setDiagnosisError(errorDetail);
    setDiagnosisOpen(true);
  }, []);

  /** 打开 Harness 缺陷诊断弹窗（操作栏「诊断」按钮触发；基于当前会话任务流链路 + 日志） */
  const handleDiagnoseHarness = useCallback(() => {
    setHarnessOpen(true);
  }, []);

  /**
   * 统一 AI 回复操作栏「重新生成」：
   * 1) 由**服务端**在完整历史上定位「最后一条真实用户消息」为重跑起点
   *    （前端只加载最后一页，本地可能找不到该 user 消息 → 旧实现会静默失败）；
   * 2) 截断到该 user 消息（rollbackFiles:false —— 仅软删除消息，不回滚此前工具产生的文件变更）；
   * 3) 以原内容 + 附件重发，重新走一次 run。
   */
  const handleRegenerate = useCallback(
    async (_message: TaskMessage) => {
      if (!taskId || isGenerating) return;
      let target: { timestamp: string; content: string; attachments?: string[] };
      try {
        target = (await api.getRegenerateTarget(taskId)).userMessage;
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t('task.regenerateFailed'));
        return;
      }
      try {
        // 1) 先登记等待本会话下一次「撤回/截断」事件落地（避免乐观新消息被同一次删除误删）
        const truncated = waitNextSessionTruncated(taskId);
        // 2) 后端截断到该 user 消息（不回滚此前工具产生的文件变更）
        await api.truncateSession(taskId, target.timestamp, target.content, {
          rollbackFiles: false,
        });
        // 3) 等本地删除落地后再重发
        await truncated;
        // 清除撤回备份：本条消息即将被重发，避免「恢复」把旧消息重复插回
        useStore.getState().setTruncateBackup(taskId, undefined);
        sendMessage(target.content, {
          taskId,
          ...(target.attachments?.length ? { attachments: target.attachments } : {}),
        });
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t('task.regenerateFailed'));
      }
    },
    [taskId, isGenerating, sendMessage, t],
  );

  // ===== 手动压缩流程 =====
  /** 点击压缩按钮：拉取预览并弹确认框（运行中禁用由按钮 disabled 保证） */
  const handleCompactClick = useCallback(async () => {
    if (!taskId || isGenerating) return;
    setCompactDialogOpen(true);
    setCompactPreview(null);
    setCompactPreviewLoading(true);
    try {
      const preview = await api.compactPreview(taskId);
      setCompactPreview(preview);
    } catch {
      // 预览失败（无引擎/会话空）：弹框仍显示，提示不可压缩
      setCompactPreview(null);
    } finally {
      setCompactPreviewLoading(false);
    }
  }, [taskId, isGenerating]);

  /** 确认压缩：执行手动压缩，完成后 toast（卡片由 WS compaction-completed 插入消息流） */
  const handleCompactConfirm = useCallback(async () => {
    if (!taskId || compacting) return;
    setCompacting(true);
    try {
      const result = await api.manualCompact(taskId);
      if (result.ok && result.compaction) {
        // WS 不可达时兜底插入卡片 + 更新 stats
        const s = useStore.getState();
        const existing = s.messagesBySession[taskId] ?? [];
        if (!existing.some((m) => m.id === `compaction_${result.compaction!.id}`)) {
          s.setMessages(taskId, [
            ...existing,
            {
              id: `compaction_${result.compaction.id}`,
              role: 'assistant',
              content: result.compaction.summary,
              timestamp: result.compaction.at,
              compaction: result.compaction,
            },
          ]);
        }
        void api
          .getContextStats(taskId)
          .then((stats) => useStore.getState().setContextStats(taskId, stats))
          .catch(() => {});
        setCompactDialogOpen(false);
      } else {
        toast.error(result.error ?? t('context.compactFailed'));
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('context.compactFailed'));
    } finally {
      setCompacting(false);
    }
  }, [taskId, compacting, t]);

  // 右侧面板内容（移动端 Sheet 与桌面端 aside 共用，避免重复 JSX）
  const rightPanelContent = (
    <>
      {/* Panel Header：标签页栏 + 新建标签页按钮 */}
      <div className="flex h-12 items-center gap-2 border-b border-border px-3">
        {/* 标签页栏 */}
        {/* 左滚动箭头：仅当左侧还有未滚动到内容时显示（与附件栏同款规则） */}
        {canScrollTabsLeft && (
          <button
            type="button"
            onClick={() => scrollTabs(-1)}
            title={t('task.scrollTabsLeft')}
            className="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <ChevronLeft className="size-4" />
          </button>
        )}
        <DndContext
          sensors={tabSensors}
          collisionDetection={closestCenter}
          modifiers={[restrictToHorizontalAxis, restrictToParentElement]}
          onDragEnd={handleTabDragEnd}
        >
          <SortableContext
            items={sidebarTabs.map((t) => t.id)}
            strategy={horizontalListSortingStrategy}
          >
            <div
              ref={tabBarRef}
              onScroll={onTabBarScroll}
              className="flex flex-1 items-center gap-1.5 overflow-x-auto no-scrollbar scroll-smooth"
            >
              {sidebarTabs.map((tab) => (
                <SortableTab
                  key={tab.id}
                  tab={tab}
                  isActive={tab.id === activeTab?.id}
                  canShowClose={tab.type !== 'start' || sidebarTabs.length > 1}
                  onSelect={handleSelectTab}
                  onRemove={handleRemoveTab}
                />
              ))}
            </div>
          </SortableContext>
        </DndContext>
        {/* 右滚动箭头：仅当右侧还有未滚动到内容时显示 */}
        {canScrollTabsRight && (
          <button
            type="button"
            onClick={() => scrollTabs(1)}
            title={t('task.scrollTabsRight')}
            className="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <ChevronRight className="size-4" />
          </button>
        )}
        {/* 新建标签页：每次点击新增一个「开始」页 */}
        <Button
          variant="ghost"
          size="icon-sm"
          title={t('task.newTab')}
          aria-label={t('task.newTab')}
          onClick={() => addSidebarTab(taskId, 'start', 'start.title')}
        >
          <Plus />
        </Button>
      </div>

      {/* 标签内容路由 */}
      <div className="flex flex-1 flex-col overflow-hidden">
        {activeTab?.type === 'start' && (
          <StartPanel
            onOpen={openTabType}
            computerUnavailable={computerUnavailable}
            sideChatUnavailable={!taskId}
          />
        )}
        {activeTab?.type === 'summary' && (
          <>
            <TodoProgressCard todos={todos} variant="sidebar" className="border-b border-border" />
            {/* Context Section（上下文引擎：token 构成/缓存命中/动态分类/手动压缩） */}
            <div className="flex flex-1 flex-col gap-2 overflow-hidden p-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                  <span>{t('task.context')}</span>
                  <Info className="size-3 text-muted-foreground" />
                </div>
                <Button
                  variant="ghost"
                  size="xs"
                  disabled={isGenerating || compacting || !taskId}
                  title={
                    isGenerating ? t('context.compressDisabledRunning') : t('context.compressHint')
                  }
                  onClick={handleCompactClick}
                >
                  {compacting ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : (
                    <Package className="size-3.5" />
                  )}
                  {t('task.compress')}
                </Button>
              </div>

              {/* token 构成堆叠条 + 百分比 + 缓存命中率徽章 */}
              <div className="flex items-center gap-2">
                {contextStats ? (
                  <ContextStackedBar stats={contextStats} />
                ) : (
                  <>
                    <Progress value={contextPercent} className="flex-1" />
                    <span className="text-xs text-muted-foreground">{contextPercent}%</span>
                  </>
                )}
                {contextStats?.avgHitRate != null && (
                  <span
                    className="flex items-center gap-0.5 rounded-full border px-1.5 py-0.5 text-[10px] tabular-nums"
                    title={t('context.cacheHitHint')}
                    style={{
                      color:
                        contextStats.avgHitRate >= 0.6
                          ? 'var(--palette-success)'
                          : contextStats.avgHitRate >= 0.3
                            ? 'var(--palette-warning)'
                            : 'var(--palette-danger)',
                      borderColor:
                        contextStats.avgHitRate >= 0.6
                          ? 'var(--palette-success)'
                          : contextStats.avgHitRate >= 0.3
                            ? 'var(--palette-warning)'
                            : 'var(--palette-danger)',
                    }}
                  >
                    <Zap className="size-2.5" />
                    {Math.round(contextStats.avgHitRate * 100)}%
                  </span>
                )}
              </div>

              {/* 动态标签：默认 系统；LLM 读取文件后自动切到 文件；有活跃技能/压缩摘要时动态追加 */}
              <Tabs
                value={contextTabValue}
                onValueChange={(v) => {
                  contextTabUserTouchedRef.current = true;
                  setContextTab(v);
                }}
                className="flex flex-1 flex-col gap-2 overflow-hidden"
              >
                <TabsList>
                  <TabsTrigger value="system">{t('context.tabSystem')}</TabsTrigger>
                  <TabsTrigger value="files">{t('task.files')}</TabsTrigger>
                  {contextStats?.breakdown?.summary ? (
                    <TabsTrigger value="summary">{t('context.tabSummary')}</TabsTrigger>
                  ) : null}
                </TabsList>

                {/* 系统标签页：折叠栏展示系统上下文各段（身份/规则/规范引导/环境/工具定义/技能） */}
                <TabsContent value="system" className="flex-1 min-h-0 overflow-hidden">
                  <ScrollArea className="h-full">
                    <div className="flex flex-col gap-1 pr-1">
                      {contextStats?.systemSections?.length ? (
                        contextStats.systemSections.map((section) => (
                          <SystemSectionItem key={section.id} section={section} />
                        ))
                      ) : (
                        <span className="px-2 py-4 text-xs text-muted-foreground">
                          {t('context.noSystemSections')}
                        </span>
                      )}
                      {/* 压缩摘要折叠栏（系统页常驻入口） */}
                      {contextStats?.compaction?.lastCompaction && (
                        <SystemSectionItem
                          section={{
                            id: 'last-compaction',
                            title: t('context.lastCompaction'),
                            tokens: contextStats.compaction?.activeSummaryTokens ?? 0,
                            content: contextStats.compaction?.lastCompaction?.summary ?? '',
                            defaultOpen: false,
                          }}
                        />
                      )}
                    </div>
                  </ScrollArea>
                </TabsContent>

                {/* 文件标签页：上下文文件轨迹 */}
                <TabsContent value="files" className="flex-1 min-h-0 overflow-hidden">
                  <ScrollArea className="h-full">
                    <div className="flex w-full flex-col gap-0.5">
                      {contextFiles.length === 0 ? (
                        <span className="px-2 py-4 text-xs text-muted-foreground">
                          {t('task.noContextFiles')}
                        </span>
                      ) : (
                        contextFiles.map((file) => {
                          // 文件已被删除（事件 reason）或磁盘上不存在（后端存在性校验 missing）→ 灰色 + 删除线 + 禁用
                          const removed = file.reason === 'delete' || file.missing === true;
                          // 分离 文件名 / 目录部分（同时兼容 / 与 \；无分隔符时 dir 为空）
                          const sepIdx = Math.max(
                            file.path.lastIndexOf('/'),
                            file.path.lastIndexOf('\\'),
                          );
                          const name = sepIdx >= 0 ? file.path.slice(sepIdx + 1) : file.path;
                          const dir = sepIdx >= 0 ? file.path.slice(0, sepIdx) : '';
                          return (
                            <Button
                              key={file.path}
                              variant="ghost"
                              size="xs"
                              disabled={removed}
                              onClick={() =>
                                openFilePreview(taskId, file.path, { fromSidebar: true })
                              }
                              className="w-full min-w-0 justify-start gap-1.5 font-normal"
                              title={removed ? t('task.fileRemovedFromContext') : file.path}
                            >
                              <FileText
                                className={cn(
                                  'size-3.5 shrink-0',
                                  removed ? 'text-muted-foreground' : 'text-primary-strong',
                                )}
                              />
                              <span className="flex min-w-0 flex-1 items-baseline gap-1.5 overflow-hidden text-left">
                                <span
                                  className={cn(
                                    'max-w-[60%] shrink-0 truncate',
                                    removed && 'text-muted-foreground line-through',
                                  )}
                                >
                                  {name}
                                </span>
                                {dir && (
                                  <span className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground">
                                    {dir}
                                  </span>
                                )}
                              </span>
                            </Button>
                          );
                        })
                      )}
                    </div>
                  </ScrollArea>
                </TabsContent>

                {/* 摘要标签页：活跃压缩摘要全文 */}
                {contextStats?.breakdown?.summary ? (
                  <TabsContent value="summary" className="flex-1 min-h-0 overflow-hidden">
                    <ScrollArea className="h-full">
                      <div className="whitespace-pre-wrap break-words px-1 py-2 text-xs leading-relaxed text-foreground">
                        {contextStats.compaction?.lastCompaction?.summary ?? t('context.noSummary')}
                      </div>
                    </ScrollArea>
                  </TabsContent>
                ) : null}
              </Tabs>
            </div>
          </>
        )}
        {/* 终端面板常驻保活：切到其它侧栏标签时只隐藏、不卸载。
            旧实现每次切回都重建全部 xterm 并重放整段历史，是切换卡顿的主因。 */}
        {hasTerminalTab && (
          <div
            className={
              activeTab?.type === 'terminal'
                ? 'flex min-h-0 flex-1 flex-col overflow-hidden'
                : 'hidden'
            }
          >
            <Suspense fallback={<div className="flex-1" />}>
              <TerminalPanel
                key={taskId}
                sessionId={taskId || TERMINAL_SCRATCH_SCOPE}
                active={activeTab?.type === 'terminal'}
              />
            </Suspense>
          </div>
        )}
        {activeTab?.type === 'files' && (
          <Suspense fallback={<div className="flex-1" />}>
            <FileBrowserPanel key={taskId} sessionId={taskId} />
          </Suspense>
        )}
        {activeTab?.type === 'changes' && (
          <Suspense fallback={<div className="flex-1" />}>
            <FileChangesPanel key={taskId} sessionId={taskId} workingDirectory={workingDirectory} />
          </Suspense>
        )}
        {activeTab?.type === 'computer' && (
          <Suspense fallback={<div className="flex-1" />}>
            <ComputerPanel key={taskId} sessionId={taskId} active />
          </Suspense>
        )}
        {activeTab?.type === 'agents' && (
          <Suspense fallback={<div className="flex-1" />}>
            <AgentBusPanel key={taskId} sessionId={taskId} />
          </Suspense>
        )}
        {/* 侧边对话标签：在右侧边栏内渲染侧边对话面板（嵌入复用 MainTaskPanel；嵌入面板自身不渲染右栏） */}
        {!embedded && activeTab?.type === 'sidechat' && activeTab.sideChatId && (
          <Suspense fallback={<div className="flex flex-1" />}>
            <SideChatLazy
              key={activeTab.id}
              parentId={taskId}
              sideChatId={activeTab.sideChatId}
              draft={activeTab.sideChatDraft === true}
              onOpenOverlay={onOpenOverlay}
            />
          </Suspense>
        )}
        {activeTab?.type === 'file' && (activeTab.filePath || activeTab.archiveEntry) && (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <Suspense
              fallback={
                <div className="flex flex-1 items-center justify-center p-4 text-sm text-muted-foreground">
                  …
                </div>
              }
            >
              {fileTabSource ? (
                <FilePreviewPane source={fileTabSource} active sessionId={taskId} />
              ) : (
                <FilePreviewPane path={activeTab.filePath} active sessionId={taskId} />
              )}
            </Suspense>
          </div>
        )}
      </div>
    </>
  );

  /**
   * 对话节点：来自后端全量用户提问（不受分页影响）。
   * 之前由 messages 推导 → 懒加载只加载末页时，早期节点缺失（「节点显示不全」的根因）。
   * 本地新发的用户消息先合并进来（服务端节点列表刷新前也能立即看到新节点）。
   */
  // 嵌入侧边对话不渲染左侧刻度列：跳过节点列表请求，避免每个侧边对话标签额外拉取接口
  const { nodes: sessionNodes } = useSessionNodes(embedded ? '' : taskId);
  /** 本地用户消息 → 节点（按 messages.length 缓存，避免流式每 token 重建） */
  const localNodeCacheRef = useRef<{ session: string; len: number; nodes: ConversationNodeItem[] }>(
    {
      session: '',
      len: -1,
      nodes: [],
    },
  );
  const localNodes = useMemo<ConversationNodeItem[]>(() => {
    const cache = localNodeCacheRef.current;
    if (cache.session === taskId && cache.len === messages.length) return cache.nodes;
    const nodes: ConversationNodeItem[] = [];
    for (const msg of messages) {
      if (msg.role !== 'user') continue;
      if (msg.compaction || msg.maxTurnsNotice || msg.outputLimitNotice) continue;
      const body = stripAttachmentBlock(stripInjectBlock(msg.content)).replace(/\s+/g, ' ').trim();
      nodes.push({
        id: msg.id,
        index: typeof msg.historyIndex === 'number' ? msg.historyIndex : -1,
        label: body
          ? body.length > 120
            ? `${body.slice(0, 119)}…`
            : body
          : t('task.nodeAttachmentOnly'),
      });
    }
    localNodeCacheRef.current = { session: taskId, len: messages.length, nodes };
    return nodes;
  }, [taskId, messages, t]);

  const conversationNodes = useMemo<ConversationNodeItem[]>(() => {
    const seen = new Set(sessionNodes.map((node) => node.id));
    const out: ConversationNodeItem[] = sessionNodes.map((node) => ({
      id: node.id,
      index: node.index,
      label: node.label || t('task.nodeAttachmentOnly'),
    }));
    for (const node of localNodes) {
      if (!seen.has(node.id)) out.push(node);
    }
    return out;
  }, [sessionNodes, localNodes, t]);

  /** 跳转节点：已加载 → 直接滚动；未加载 → 按绝对下标取一页并合并后滚动 */
  const handleJumpNode = useCallback(
    async (node: ConversationNodeItem): Promise<void> => {
      const listApi = listApiRef.current;
      if (listApi && listApi.getItemOffset(node.id) !== null) {
        listApi.scrollToKey(node.id, 'smooth');
        return;
      }
      // 本地乐观消息（尚未持久化）没有服务端下标：无法按页拉取，保持当前位置
      if (node.index < 0) return;
      try {
        const resp = await api.getSessionHistory(taskId, { before: node.index + 1, limit: 30 });
        const st = useStore.getState();
        st.mergeHistory(taskId, resp.messages, 'prepend', resp.page);
        // 双 rAF：等合并提交 + 虚拟列表前缀和重排后再定位
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            listApiRef.current?.scrollToKey(node.id, 'auto');
          });
        });
      } catch {
        // 拉取失败：保持当前位置（不阻塞导航）
      }
    },
    [taskId],
  );

  /**
   * 单条消息气泡渲染（稳定引用）：独立消息与步骤节点内的子消息共用。
   * inViewport（精确视口内）→ deferContent=false：可见项首帧直接渲染终态（完整 Markdown/思考），
   * 不再先出「纯文本占位」再升级；overscan 区条目仍走占位→渐进水合（升级发生在视口外，不可见）。
   * mode=body：折叠节点内只渲染正文（隐藏思考/工具），用于「折叠过程但正文不折叠」。
   */
  const renderMessage = useCallback(
    (msg: TaskMessage, index: number, inViewport: boolean, mode: StepRenderMode = 'all') => {
      // 空 assistant 占位整条不渲染（含外层 padding）：否则会在页脚「响应中」上方
      // 留下几 px 幽灵高度，表现为「响应中先出现、随后下移几 px 才出现正文」。
      if (isEmptyAssistantPlaceholder(msg)) return null;
      // 复制按钮：每条「总 AI 消息」（每段回复结尾）都带。
      // 生成中一律隐藏：运行中的尾部回复随时可能继续输出（切页/重连后单条消息的
      // streaming 标记可能已定稿），此时展示复制/重新生成/诊断会让未完成回复看起来已结束。
      const showActions = !isGenerating && replyEndIds.has(msg.id);
      // 重新生成 / 诊断(Harness)：仅最新的一段回复结尾
      const isLastReply = msg.id === lastReplyEndId;
      // 稳定排序键：相同错误合并时，靠前的消息展示唯一一张完整错误卡。
      // 历史消息优先用持久化下标（加载更早历史时不会整体位移，避免无谓重渲）。
      const orderIndex =
        typeof msg.historyIndex === 'number' && msg.historyIndex >= 0 ? msg.historyIndex : index;
      const orderBase = `${String(orderIndex).padStart(6, '0')}:${msg.id}`;
      return (
        <MessageErrorBoundary
          scope="message"
          orderKey={orderBase}
          resetKey={`${msg.id}|${msg.content.length}|${msg.streaming ? 1 : 0}|${msg.toolCalls?.length ?? 0}`}
        >
          <MessageBubble
            sessionId={taskId}
            message={msg}
            orderBase={orderBase}
            mode={mode}
            toolIconMap={toolIconMap}
            toolResults={toolResultIndex}
            truncateDisabled={isGenerating}
            onTruncate={handleTruncateClick}
            onCopy={handleCopyMessage}
            onRegenerate={handleRegenerate}
            regenerateDisabled={isGenerating}
            showActions={showActions}
            showRegenerate={isLastReply}
            onDiagnose={handleDiagnose}
            onContinue={handleContinue}
            continueDisabled={isGenerating}
            onOpenAttachment={openAttachment}
            deferContent={!inViewport}
          />
        </MessageErrorBoundary>
      );
    },
    [
      taskId,
      toolIconMap,
      toolResultIndex,
      replyEndIds,
      lastReplyEndId,
      isGenerating,
      handleTruncateClick,
      handleCopyMessage,
      handleRegenerate,
      handleDiagnose,
      handleContinue,
      openAttachment,
    ],
  );

  /** 虚拟列表条目：消息 / 待办头 / 正文 / 连续过程段 / 简洁挡一轮（子消息复用 renderMessage） */
  const renderItem = useCallback(
    (item: ChatListItem, index: number, inViewport: boolean, stickyActive: boolean) => {
      if (item.kind === 'round') {
        return (
          <div className={cn('min-w-0 px-4', CHAT_TURN_GAP)}>
            <RoundFoldNode
              round={item.round}
              sessionId={taskId}
              level={stepDisplay}
              sticky={stickyActive}
              renderChild={(child, mode) => renderMessage(child, index, inViewport, mode)}
            />
          </div>
        );
      }
      if (item.kind === 'todoCard') {
        return (
          <div className={cn('min-w-0 px-4 pt-0', CHAT_BLOCK_GAP)}>
            <TodoProgressCard todos={item.todos} variant="inline" />
          </div>
        );
      }
      if (item.kind === 'todo') {
        return (
          <div className={cn('min-w-0 px-4 pt-0', CHAT_BLOCK_GAP)}>
            <TodoFoldRow
              todo={item.todo}
              sessionId={taskId}
              level={stepDisplay}
              foldable={stepDisplay !== 'detailed' && stepDisplay !== 'raw'}
              sticky={stickyActive}
              renderChild={(child, mode) => renderMessage(child, index, inViewport, mode)}
            />
          </div>
        );
      }
      if (item.kind === 'body') {
        return (
          <div className={cn('min-w-0 px-4', CHAT_BLOCK_GAP)}>
            {renderMessage(item.message, index, inViewport, 'body')}
          </div>
        );
      }
      if (item.kind === 'run') {
        return (
          <div className={cn('min-w-0 px-4', CHAT_BLOCK_GAP)}>
            <ProcessFoldRow
              run={item.run}
              sessionId={taskId}
              level={stepDisplay}
              foldable={stepDisplay !== 'detailed' && stepDisplay !== 'raw'}
              sticky={stickyActive}
              renderChild={(child, mode) => renderMessage(child, index, inViewport, mode)}
            />
          </div>
        );
      }
      if (item.kind === 'replyFooter') {
        // 操作栏独立成项：永远排在整段回复的所有折叠行之后。
        // 生成中 / 该条仍在流式时隐藏（与旧逻辑一致）；条目高度归零，结束后由 RO 重新测量。
        if (isGenerating || item.message.streaming) return null;
        return (
          <div className={cn('min-w-0 px-4', CHAT_TURN_GAP)}>
            <MessageActions
              content={stripInjectBlock(item.message.content)}
              onCopy={handleCopyMessage}
              onRegenerate={() => handleRegenerate(item.message)}
              regenerateDisabled={isGenerating}
              showRegenerate={item.message.id === lastReplyEndId}
              showDiagnose={item.message.id === lastReplyEndId}
              onDiagnose={handleDiagnoseHarness}
            />
          </div>
        );
      }
      const msg = item.message;
      if (isEmptyAssistantPlaceholder(msg)) return null;
      // 续接气泡（同一段回复内的中间轮次：assistant 且非回复结尾、非系统卡）→ 收紧底部留白，
      // 使多轮工具调用（每轮一个气泡）读起来像紧凑的工具序列；段结尾/用户/系统卡保留 16px 分隔。
      const isContinuation =
        msg.role === 'assistant' && !replyEndIds.has(msg.id) && !isSystemCard(msg);
      return (
        <div className={cn('min-w-0 px-4', isContinuation ? CHAT_BLOCK_GAP : CHAT_TURN_GAP)}>
          {renderMessage(msg, index, inViewport)}
        </div>
      );
    },
    [
      renderMessage,
      taskId,
      stepDisplay,
      replyEndIds,
      isGenerating,
      lastReplyEndId,
      handleCopyMessage,
      handleRegenerate,
      handleDiagnoseHarness,
    ],
  );

  return (
    <div className="flex flex-1 min-h-0 overflow-hidden">
      {/* Task Area */}
      <div className="flex flex-1 min-h-0 flex-col overflow-hidden">
        {/* Task Header — 移动端：三栏 grid（左 trigger + 新建快捷 + 居中标题 + 右按钮） */}
        <div className="grid h-12 grid-cols-3 items-center px-3 md:hidden">
          <div className="flex items-center gap-1">
            {!embedded && (
              <>
                <SidebarTrigger />
                {/* 新建对话快捷入口：复用侧边栏「新任务」按钮逻辑；仅浏览任务时显示，
                    侧边栏抽屉展开时自动消失（抽屉内已有该按钮） */}
                {taskId && !openMobile && (
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    title={t('sidebar.newTask')}
                    aria-label={t('sidebar.newTask')}
                    onClick={() => {
                      useStore.getState().setActiveTaskId(null);
                      useStore.getState().setActiveSession(null);
                      navigate('/task');
                    }}
                  >
                    <MessageCirclePlus />
                  </Button>
                )}
              </>
            )}
          </div>
          <h2 className="truncate text-center text-sm font-medium text-foreground">
            {titleOverride ?? task?.title ?? fallbackTitle ?? t('task.newTask')}
          </h2>
          <div className="ml-auto flex items-center gap-0.5">
            {!embedded && (
              <Button
                variant="ghost"
                size="icon-sm"
                onClick={() => setRightPanelOpen(taskId, !rightPanelOpen)}
                title={rightPanelOpen ? t('task.collapseRightPanel') : t('task.expandRightPanel')}
              >
                <PanelRight />
              </Button>
            )}
          </div>
        </div>
        {/* Task Header — 桌面端：标题 + 右按钮 */}
        <div className="hidden h-12 items-center justify-between px-4 md:flex">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-medium text-foreground">
              {titleOverride ?? task?.title ?? fallbackTitle ?? t('task.newTask')}
            </h2>
          </div>
          <div className="flex items-center gap-0.5">
            {!embedded && (
              <Button
                variant="ghost"
                size="icon-sm"
                onClick={() => setRightPanelOpen(taskId, !rightPanelOpen)}
                title={rightPanelOpen ? t('task.collapseRightPanel') : t('task.expandRightPanel')}
              >
                <PanelRight />
              </Button>
            )}
          </div>
        </div>

        {/* 消息区行：左 = 节点刻度列，中 = 对话列（最大宽度居中），右 = 快捷工具栏列（md+ 恒占位）。
            两侧各预留 56px 空槽，保证刻度/工具栏与消息内容之间始终有间距、不遮挡正文。 */}
        <div className="flex min-h-0 flex-1">
          {/* 左侧刻度列：固定 56px 空槽（md+ 才占位），与右侧快捷工具栏列对称；嵌入侧边对话不占槽位 */}
          {!embedded && (
            <div className="relative hidden w-14 shrink-0 md:block">
              {/* 对话节点导航：左侧细刻度，当前节点蓝色高亮；悬停弹详情卡片，点击平滑跳到对应提问 */}
              <ConversationNodeRail
                scroller={scrollerEl}
                nodes={conversationNodes}
                getOffset={(id) => listApiRef.current?.getItemOffset(id) ?? null}
                onJump={handleJumpNode}
              />
            </div>
          )}
          {/* 对话列：固定最大宽度（CHAT_MAX_WIDTH_PX）+ 水平居中；可用宽度不足时由 w-full 自动收缩。
            header 与消息区保持整宽，以保证桌面端 header 右侧的面板开关始终贴着右栏 */}
          <div
            className="mx-auto flex min-h-0 min-w-0 w-full flex-1 flex-col"
            style={{ maxWidth: chatMaxWidth }}
          >
            {/* Task Messages（自建虚拟列表：无论会话多长，DOM 中只挂载视口附近的消息；
            relative wrapper 让「返回底部」按钮悬浮于滚动区上方、不随内容滚动） */}
            <div className="relative min-h-0 flex-1">
              {/* 三态门控：有消息 → 列表；空白页或**已确认**为空 → 欢迎页；
              非空白页且历史尚未加载 → 「加载中…」占位（不再是纯空白）。
              「加载中（状态未知）」与「确认为空（状态已知）」必须区分：前者渲染欢迎页会与随后的
              记录形成「欢迎页 → 记录」整块内容切换（用户看到的「闪两次」根因）。
              但加载中也不能留白：打开已有会话时先出明确的载入占位，记录到达后直接替换。 */}
              {messages.length > 0 ? (
                /* 仅在已有消息时才挂载虚拟列表：空数据时先挂载会让列表停在顶部
               （切回会话/刷新后不显示最新消息）。自建列表 initialBottom 兜底首帧定位；
               容器不做整体淡入（opacity 起点为 0 会造成暗色主题下「黑一下」的空帧）。 */
                <VirtualList
                  className="task-scroll-area"
                  apiRef={listApiRef}
                  items={chatItems}
                  // 会话标识：合并路由后切换会话不再重挂组件，列表需据此重置贴底跟随与高度缓存
                  sessionKey={taskId}
                  // 稳定 key：用户消息保持消息 id（左侧刻度跳转依赖它）；步骤节点用 step:<首条消息 id>
                  itemKey={(item) => item.key}
                  // 滚动容器句柄：startReached 需据 scrollTop 判定「是否真的在顶部」；
                  // 同步一份 state 给对话节点导航（滚动监听 / 当前节点判定）
                  registerScroller={(el) => {
                    scrollerElRef.current = el;
                    setScrollerEl(el);
                  }}
                  onStartReached={handleStartReached}
                  // 速度感知预取：快速上滑且接近顶部时才补一页（避免翻太快出现空窗）。
                  // 预算/节流/在途去重都在 useSessionHistory.prefetchOlder 内部完成（一页 20 条）。
                  onScrollMetrics={(m) => {
                    if (m.velocity < 0.3) return;
                    const sc = scrollerElRef.current;
                    if (!sc || m.scrollTop > sc.clientHeight * 2.5) return;
                    prefetchMore();
                  }}
                  // 滚动期间只暂停 Markdown 水合（帧预算让给滚动），不改变已渲染内容的形态：
                  // 强制退回纯文本占位会在上滑时闪一下再重排。停止 120ms 后恢复水合并补一页缓冲。
                  onScrollingChange={(scrolling) => {
                    setHydrationPaused(scrolling);
                    if (!scrolling) prefetchMore();
                  }}
                  initialBottom
                  // 接近顶部自动预取 + 内容不足 1.5 屏时自动补页（去掉任何「上滑加载」提示）
                  startReachedThreshold={800}
                  autoFill
                  // 仅在「已在底部」时跟随追加：用户上滑看历史时绝不打扰
                  followOutput
                  atBottomThreshold={100}
                  onAtBottomChange={handleAtBottomChange}
                  overscan={400}
                  renderItem={renderItem}
                  header={null}
                  footer={
                    <div className="px-4 pb-2">
                      {!embedded && !isGenerating && lastUserTs && taskId ? (
                        <SessionArtifacts
                          sessionId={taskId}
                          sinceIso={lastUserTs}
                          onOpenChanges={() => {
                            // 只切换标签不会展开右栏：面板关闭时点击必须先把面板打开
                            setRightPanelOpen(taskId, true);
                            openTabType('changes', 'task.fileChanges');
                          }}
                          onOpenFile={openAttachment}
                        />
                      ) : null}
                      {showTailThinking ? (
                        <div className="flex items-center gap-2 pb-2 text-muted-foreground">
                          <Loader2 className="size-4 animate-spin" />
                          <span className="text-sm">{thinkingText}</span>
                        </div>
                      ) : (
                        <div className="h-2" />
                      )}
                    </div>
                  }
                />
              ) : taskId === '' || historyLoaded ? (
                /* 欢迎页：仅「空白页（无历史可加载）」或「历史已加载且确认为空」两种情况渲染。
               运行中/空白页发送中补一行「响应中…」，不做假等待。 */
                <div className="flex h-full flex-col items-center justify-center gap-3">
                  <img src="/MOSS.png" alt="MOSS" className="size-18 object-cover" />
                  <p className="text-xl font-semibold text-muted-foreground">
                    {t(getGreetingKey())}
                    {t('task.greeting.prompt')}
                  </p>
                  {isGenerating && (
                    <div className="flex items-center gap-2 text-muted-foreground">
                      <Loader2 className="size-4 animate-spin" />
                      <span className="text-sm">{thinkingText}</span>
                    </div>
                  )}
                </div>
              ) : (
                /* 会话历史加载中：显示明确的载入占位，避免打开会话后先看到整块空白 */
                <div className="flex h-full flex-col items-center justify-center gap-2 text-muted-foreground">
                  <Loader2 className="size-5 animate-spin" />
                  <span className="text-sm">{t('common.loading')}</span>
                </div>
              )}
              {/* 返回底部按钮：不在底部时显示；流式生成中显示顺时针跑马灯 */}
              <ScrollToBottomButton
                // 仅在列表存在（有消息）时才可能显示；空白页 / 未加载时按钮无语义，直接隐藏
                visible={messages.length > 0 && !atBottom}
                streaming={isGenerating}
                onClick={() => scrollToBottom('smooth')}
              />
            </div>

            {/* 消息撤回确认弹窗（预览卡片：将删除的消息 + 将回滚的文件变更） */}
            <Dialog
              open={truncateTarget !== null}
              onOpenChange={(open) => {
                if (!open && !truncating) {
                  setTruncateTarget(null);
                  setTruncatePreview(null);
                }
              }}
            >
              <DialogContent size="md">
                <DialogHeader>
                  <DialogTitle>{t('task.truncateTitle')}</DialogTitle>
                  <DialogDescription>{t('task.truncateDescription')}</DialogDescription>
                </DialogHeader>
                <DialogBody className="text-sm">
                  {truncateLoading ? (
                    <div className="flex items-center justify-center gap-2 py-4 text-muted-foreground">
                      <Loader2 className="size-4 animate-spin" />
                      <span className="text-xs">{t('task.truncateLoading')}</span>
                    </div>
                  ) : (
                    <>
                      {/* 将删除的消息 */}
                      <div>
                        <div className="mb-1 text-xs font-medium text-foreground">
                          {t('task.truncateMessages', {
                            count: truncatePreview?.messagesToRemove.length ?? 0,
                          })}
                        </div>
                        <div className="no-scrollbar max-h-32 overflow-auto rounded-md border border-border p-2">
                          {truncatePreview && truncatePreview.messagesToRemove.length > 0 ? (
                            truncatePreview.messagesToRemove.map((m) => (
                              <div
                                key={m.index}
                                className="whitespace-nowrap py-0.5 text-xs text-muted-foreground"
                              >
                                <span className="mr-1 opacity-60">[{m.role}]</span>
                                {m.content}
                              </div>
                            ))
                          ) : (
                            <span className="text-xs text-muted-foreground">
                              {t('task.truncateNoPreview')}
                            </span>
                          )}
                        </div>
                      </div>
                      {/* 将回滚的文件变更 */}
                      <div>
                        <div className="mb-1 flex items-center gap-1 text-xs font-medium text-foreground">
                          <FileWarning className="size-3.5 text-warning" />
                          {t('task.truncateFiles', {
                            count: truncatePreview?.fileChanges.length ?? 0,
                          })}
                        </div>
                        {/* 回滚被跳过的原因（诚实降级：不再静默，用户明确知道文件不会回滚） */}
                        {truncatePreview?.rollbackSkippedReason && (
                          <div className="mb-1 rounded-md border border-warning/40 bg-warning/10 px-2 py-1.5 text-xs text-warning">
                            {truncatePreview.rollbackSkippedReason === 'no-file-history'
                              ? t('task.truncateSkipNoHistory')
                              : t('task.truncateSkipNoTimestamp')}
                          </div>
                        )}
                        <div className="no-scrollbar max-h-32 overflow-auto rounded-md border border-border p-2">
                          {truncatePreview && truncatePreview.fileChanges.length > 0 ? (
                            truncatePreview.fileChanges.map((f) => (
                              <div
                                key={`${f.absPath}-${f.timestamp}`}
                                className="whitespace-nowrap py-0.5 text-xs text-muted-foreground"
                              >
                                <span className="mr-1 rounded bg-muted px-1 py-px text-[10px]">
                                  {f.operation}
                                </span>
                                {f.absPath}
                              </div>
                            ))
                          ) : (
                            <span className="text-xs text-muted-foreground">
                              {t('task.truncateNoFiles')}
                            </span>
                          )}
                        </div>
                      </div>
                    </>
                  )}
                </DialogBody>
                <DialogFooter>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setTruncateTarget(null);
                      setTruncatePreview(null);
                    }}
                    disabled={truncating}
                  >
                    {t('task.truncateCancel')}
                  </Button>
                  <Button
                    variant="destructive"
                    size="sm"
                    onClick={handleTruncateConfirm}
                    disabled={truncateLoading || truncating}
                  >
                    {truncating ? (
                      <Loader2 className="size-3.5 animate-spin" />
                    ) : (
                      <Undo2 className="size-3.5" />
                    )}
                    {t('task.truncateConfirm')}
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>

            {/* AI 错误诊断弹窗（仅错误报告；链路式流式）：错误卡头部「错误诊断」按钮触发 */}
            <InsightDialog
              open={diagnosisOpen}
              onOpenChange={setDiagnosisOpen}
              title={t('task.errorDiagnoseTitle')}
              kind="cause"
              icon={<Stethoscope className="size-4 text-destructive" />}
              {...(taskId ? { sessionId: taskId } : {})}
              providerError={diagnosisError}
            />

            {/* Harness 缺陷诊断弹窗（链路式流式）：操作栏「诊断」按钮触发（基于当前会话任务流链路 + 日志） */}
            <InsightDialog
              open={harnessOpen}
              onOpenChange={setHarnessOpen}
              title={t('task.harnessDiagnoseTitle')}
              kind="harness"
              icon={<Stethoscope className="size-4 text-primary-strong" />}
              {...(taskId ? { sessionId: taskId } : {})}
            />

            {/* 手动压缩确认框：预估压缩范围/收益/保留尾部 */}
            <Dialog
              open={compactDialogOpen}
              onOpenChange={(open) => !compacting && setCompactDialogOpen(open)}
            >
              <DialogContent size="md">
                <DialogHeader>
                  <DialogTitle className="flex items-center gap-1.5">
                    <Package className="size-4 text-primary-strong" />
                    {t('context.compactDialogTitle')}
                  </DialogTitle>
                  <DialogDescription>{t('context.compactDialogDesc')}</DialogDescription>
                </DialogHeader>
                <DialogBody>
                  {compactPreviewLoading ? (
                    <div className="flex items-center gap-2 py-6 text-xs text-muted-foreground">
                      <Loader2 className="size-3.5 animate-spin" />
                      <span>{t('context.compactPreviewLoading')}</span>
                    </div>
                  ) : compactPreview && compactPreview.compactableCount > 0 ? (
                    <>
                      <div className="grid grid-cols-2 gap-2 text-xs">
                        <div className="rounded-md border border-border p-2">
                          <div className="text-muted-foreground">
                            {t('context.compactableMessages')}
                          </div>
                          <div className="mt-0.5 text-base font-medium tabular-nums text-foreground">
                            {compactPreview.compactableCount}
                          </div>
                        </div>
                        <div className="rounded-md border border-border p-2">
                          <div className="text-muted-foreground">
                            {t('context.compactableTokens')}
                          </div>
                          <div className="mt-0.5 text-base font-medium tabular-nums text-foreground">
                            ~{compactPreview.compactableTokens.toLocaleString()}
                          </div>
                        </div>
                        <div className="rounded-md border border-border p-2">
                          <div className="text-muted-foreground">{t('context.tailKeepCount')}</div>
                          <div className="mt-0.5 text-base font-medium tabular-nums text-foreground">
                            {compactPreview.tailKeepCount}
                          </div>
                        </div>
                        <div className="rounded-md border border-border p-2">
                          <div className="text-muted-foreground">{t('context.estimatedAfter')}</div>
                          <div className="mt-0.5 text-base font-medium tabular-nums text-success">
                            ~{compactPreview.estimatedAfterTokens.toLocaleString()}
                          </div>
                        </div>
                      </div>
                      <div className="rounded-md bg-muted/50 p-2 text-xs leading-relaxed text-muted-foreground">
                        {t('context.compactDialogNote')}
                      </div>
                    </>
                  ) : (
                    <div className="py-4 text-center text-xs text-muted-foreground">
                      {t('context.compactNothing')}
                    </div>
                  )}
                </DialogBody>
                <DialogFooter>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setCompactDialogOpen(false)}
                    disabled={compacting}
                  >
                    {t('task.truncateCancel')}
                  </Button>
                  <Button
                    size="sm"
                    onClick={handleCompactConfirm}
                    disabled={
                      compacting ||
                      compactPreviewLoading ||
                      !compactPreview ||
                      compactPreview.compactableCount === 0
                    }
                  >
                    {compacting ? (
                      <Loader2 className="size-3.5 animate-spin" />
                    ) : (
                      <Package className="size-3.5" />
                    )}
                    {t('context.compactConfirm')}
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>

            {/* 通用中控岛：独立于发送框的平级组件（todo / ask / 权限确认），默认折叠。
            连接状态胶囊置于 chips 行最左（「空闲/运行中」状态的右边，替代原常驻状态条） */}
            <div className="shrink-0 px-3">
              <ControlHub
                leading={<ConnectionStatusTag sessionId={taskId} />}
                status={
                  // 单一派生状态（互斥优先级）：恢复 > 同步 > 停止中 > 审查中 > 运行中 > 空闲。
                  // 审查中 = 有待确认权限（手动审批）或自动审查进行中，二者都让用户感知「正在审查」。
                  isRestoring || isSyncing ? (
                    <>
                      <Loader2 className="size-3.5 animate-spin text-primary-strong" />
                      <span className="text-xs font-medium text-primary-strong">
                        {isRestoring ? t('conn.restoringSession') : t('conn.syncing')}
                      </span>
                    </>
                  ) : isStopping ? (
                    <>
                      <Loader2 className="size-3.5 animate-spin text-primary-strong" />
                      <span className="text-xs font-medium text-primary-strong">
                        {t('hub.statusStopping')}
                      </span>
                    </>
                  ) : sessionConfirms.length > 0 || (reviewingSessions[taskId] ?? 0) > 0 ? (
                    <>
                      <Loader2 className="size-3.5 animate-spin text-primary-strong" />
                      <span className="text-xs font-medium text-primary-strong">
                        {t('hub.statusReviewing')}
                      </span>
                    </>
                  ) : isGenerating ? (
                    <>
                      <Loader2 className="size-3.5 animate-spin text-primary-strong" />
                      <span className="text-xs font-medium text-primary-strong">
                        {t('hub.statusRunning')}
                      </span>
                    </>
                  ) : (
                    <>
                      <Circle className="size-2.5 fill-current text-muted-foreground/50" />
                      <span className="text-xs font-medium text-muted-foreground">
                        {t('hub.statusIdle')}
                      </span>
                    </>
                  )
                }
                activeModuleId={hubActiveModule}
                onActiveModuleChange={handleHubModuleChange}
                modules={[
                  {
                    id: 'todo',
                    icon: ListTodo,
                    title: t('hub.todoModule'),
                    badge: todos.filter((td) => td.status !== 'completed').length,
                    render: () =>
                      todos.length === 0 ? (
                        <div className="flex items-center gap-1.5 px-1 py-2 text-xs text-muted-foreground">
                          <ListTodo className="size-3.5" />
                          {t('task.noTodos')}
                        </div>
                      ) : (
                        <div className="flex flex-col gap-2">
                          {todos.map((item) => (
                            <TodoRow key={item.id} item={item} />
                          ))}
                        </div>
                      ),
                  },
                  // 队列模块：排队等待发送的消息（合并为一条），仅当队列非空时出现
                  ...(messageQueue.length > 0
                    ? [
                        {
                          id: 'queue',
                          icon: Inbox,
                          title: t('hub.queueModule'),
                          badge: messageQueue.length,
                          render: () => {
                            const queued = messageQueue[0];
                            if (!queued) return null;
                            const text =
                              stripMentionTokens(
                                stripAttachmentBlock(stripInjectBlock(queued.content)),
                                lookups,
                              ) ||
                              (queued.attachments?.[0]
                                ? fileNameOf(queued.attachments[0])
                                : queued.content);
                            const iconBtn =
                              'flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground';
                            return (
                              <div className="flex flex-col gap-2">
                                {/* 头行：图标 + 计数 + 右侧三键（编辑 / 删除 / 中断发送） */}
                                <div className="flex items-center gap-2">
                                  <Inbox className="size-3.5 shrink-0 text-muted-foreground" />
                                  <span className="inline-flex min-w-5 items-center justify-center rounded-full bg-muted px-1.5 text-[11px] font-semibold text-foreground">
                                    {messageQueue.length}
                                  </span>
                                  <div className="ml-auto flex shrink-0 items-center gap-0.5">
                                    <button
                                      type="button"
                                      onClick={() => editQueuedMessage(taskId, queued.id)}
                                      className={iconBtn}
                                      title={t('hub.editQueued')}
                                    >
                                      <SquarePen className="size-3.5" />
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => removeFromMessageQueue(taskId, queued.id)}
                                      className={iconBtn}
                                      title={t('hub.deleteQueued')}
                                    >
                                      <Trash2 className="size-3.5" />
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => void sendQueuedNow(taskId, queued.id)}
                                      className={iconBtn}
                                      title={t('hub.sendQueuedNow')}
                                    >
                                      <ArrowUp className="size-3.5" />
                                    </button>
                                  </div>
                                </div>
                                {/* 正文：合并后的完整内容（换行 + 分隔符已保留） */}
                                <div className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words rounded-lg border border-border bg-muted/30 p-2 text-xs leading-relaxed text-foreground">
                                  {text}
                                </div>
                              </div>
                            );
                          },
                        },
                      ]
                    : []),
                  // ask 模块：动态独立分类，仅当存在待回答提问时出现（同一 session 合并为一张多问题向导卡片）
                  ...(pendingAsks.filter((a) => a.sessionId === taskId).length > 0
                    ? [
                        {
                          id: 'ask',
                          icon: HelpCircle,
                          title: t('hub.askModule'),
                          badge: pendingAsks
                            .filter((a) => a.sessionId === taskId)
                            .reduce((n, a) => n + a.questions.length, 0),
                          render: () => (
                            <AskPromptCard
                              asks={pendingAsks.filter((a) => a.sessionId === taskId)}
                              onOpenAttachment={openAttachment}
                              className="border-0 bg-transparent p-0 shadow-none"
                            />
                          ),
                        },
                      ]
                    : []),
                  {
                    id: 'permission',
                    icon: ShieldCheck,
                    title: t('hub.permissionModule'),
                    badge: sessionConfirms.length,
                    render: () => {
                      const confirms = sessionConfirms;
                      if (confirms.length === 0) {
                        return (
                          <div className="flex items-center gap-1.5 px-1 py-2 text-xs text-muted-foreground">
                            <ShieldCheck className="size-3.5" />
                            {t('hub.noPending')}
                          </div>
                        );
                      }
                      return (
                        <ConfirmPromptCard
                          confirms={confirms}
                          className="border-0 bg-transparent p-0 shadow-none"
                        />
                      );
                    },
                  },
                ]}
              />
            </div>

            {/* Task Input */}
            <div className="shrink-0 p-3 pt-1.5">
              <TaskInput
                draftKey={composerKey ?? taskId}
                isGenerating={isGenerating}
                isSending={isSending}
                isStopping={isStopping}
                showDirectoryBadge={messages.length === 0 && !isGenerating}
                onAbort={() => abort(taskId)}
                onOpenOverlay={onOpenOverlay}
                onSend={handleSend}
                onOpenAttachment={openAttachment}
              />
              {/* 运行指标栏（轮/步/耗时累计 + 引擎实时 token/命中） */}
              <StatsBar stats={runStats} contextStats={contextStats} />
            </div>
          </div>
          {/* 右侧快捷工具栏列：固定 56px 空槽（md+ 才占位），与 header 的侧栏开关同一竖列；
            内容靠上；新任务空白页（taskId 为空）与嵌入侧边对话不渲染工具栏 */}
          {!embedded && (
            <div className="relative hidden w-14 shrink-0 items-start justify-center pt-2 md:flex">
              {taskId ? (
                <TabShortcutRail activeType={activeTab?.type} onOpen={openShortcutTab} />
              ) : null}
            </div>
          )}
        </div>
      </div>

      {/* Right Panel — 移动端：Sheet 抽屉；桌面端：内嵌 aside；嵌入的侧边对话面板不渲染自身右栏 */}
      {!embedded &&
        (isMobile ? (
          <Sheet open={rightPanelOpen} onOpenChange={(open) => setRightPanelOpen(taskId, open)}>
            <SheetContent
              side="right"
              showCloseButton={false}
              className="w-[85%] max-w-sm gap-0 bg-card p-0 text-card-foreground"
            >
              <SheetHeader className="sr-only">
                <SheetTitle>{t('task.taskSummary')}</SheetTitle>
                <SheetDescription>{t('task.taskSummary')}</SheetDescription>
              </SheetHeader>
              {rightPanelContent}
            </SheetContent>
          </Sheet>
        ) : (
          // 常驻渲染 + 宽度过渡（替代条件挂载的瞬跳）：收起时 width=0 由 overflow-hidden 裁切。
          // 拖拽调宽时移除 transition 保证跟手；invisible 离散过渡：收起动画播完才隐藏、展开立即显示
          <aside
            className={cn(
              'anim-panel relative flex flex-col overflow-hidden border-l border-border bg-card',
              !rightResize.resizing && 'transition-[width,visibility] duration-200 ease-out',
              !rightPanelOpen && 'invisible',
            )}
            style={{ width: rightPanelOpen ? rightPanelPx : 0 }}
            aria-hidden={!rightPanelOpen}
          >
            <div
              {...rightResize.bind}
              className="absolute inset-y-0 -left-[3px] z-10 w-1.5 cursor-col-resize touch-none select-none after:absolute after:inset-y-0 after:left-1/2 after:w-[2px] after:-translate-x-1/2 after:bg-transparent hover:after:bg-border"
            />
            {/* 内容固定宽度 wrapper：宽度动画期间内容不被挤压变形（外层裁切）。
              仅展开时挂载内容：收起态不再初始化 Terminal(xterm)/文件树/变更/Computer 等重面板，
              避免「面板没开」也消耗内存与首屏 CPU（宽度过渡仍由外层 width 动画保留）。 */}
            <div
              className="flex h-full min-h-0 flex-col overflow-hidden"
              style={{ width: rightPanelPx }}
            >
              {rightPanelOpen && rightPanelContent}
            </div>
          </aside>
        ))}
    </div>
  );
}
