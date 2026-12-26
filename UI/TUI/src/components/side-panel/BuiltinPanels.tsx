// UI/TUI/src/components/side-panel/BuiltinPanels.tsx
/** 在共享面板存储中注册内置面板。 */
import React from 'react';

import { t } from '../../i18n';
import { GoalTodoPanel, type GoalTodoPanelScrollHandle } from '../GoalTodoPanel';
import { JobsPanel } from '../JobsPanel';
import { type AgentComposeTarget, agentComposeTargetOf } from '../messages/agent-team';
import { SubagentDashboard } from '../SubagentDashboard';
import { SubagentDetailScene } from '../SubagentDetailScene';
import { agentViewStore } from './agent-view-store';
import { AgentBusPanel } from './AgentBusPanel';
import { BtwPanelAdapter } from './btw/BtwPanelAdapter';
import { FileChangesPanel } from './FileChangesPanel';
import { FilesPanel } from './FilesPanel';
import { InfoPanel } from './InfoPanel';
import { jobsFocusStore } from './jobs-focus-store';
import { panelStore } from './panel-store';
import { PluginsPanel } from './plugins/PluginsPanel';
import { useSidePanelChannel } from './SidePanelRuntimeContext';
import {
  subagentFailureRead,
  subagentFailureScope,
  useUnreadSubagentFailures,
} from './subagent-failure-read';
import { SummaryPanel } from './SummaryPanel';
import { TerminalPanel } from './TerminalPanel';
import { TrajectoryPanel } from './TrajectoryPanel';
import type { PanelProps } from './types';
import { usePanelInput } from './usePanelInput';
import { WorkspacePanel } from './WorkspacePanel';

/** todo：GoalTodoPanel 的 panel variant（同一份 store，不重写业务）。 */
function TodoPanelAdapter({ width, height, focused, visible }: PanelProps): React.ReactNode {
  const channel = useSidePanelChannel();
  // 折叠态是面板内局部 state（默认展开）——不接 Chat 的 ctrl/cmd+q 热键
  // 状态，两个形态各自独立。头部行点击与键盘（Enter/空格）走同一 toggle：
  // 修复前头部行 onClick 没接（GoalTodoPanel 的 onToggle 未传），
  // 侧栏里点折叠头是死控件。
  const [collapsed, setCollapsed] = React.useState(false);
  const scrollRef = React.useRef<GoalTodoPanelScrollHandle | null>(null);
  const toggleCollapsed = React.useCallback(() => setCollapsed((previous) => !previous), []);
  // v2.1 分发：活动面板先吃键。↑/↓ 滚动（内容超出时逐行），Enter/Space
  // 折叠；Esc / Ctrl / Meta 返回 false，宿主回退与聊天全局键照旧。
  usePanelInput(
    (input, key) => {
      if (key.ctrl || key.meta || key.escape) return false;
      if (key.upArrow === true) {
        scrollRef.current?.scrollBy(-1);
        return true;
      }
      if (key.downArrow === true) {
        scrollRef.current?.scrollBy(1);
        return true;
      }
      if (key.return_ !== true && input !== ' ') return false;
      toggleCollapsed();
      return true;
    },
    { active: focused && visible },
  );
  // 行模型由组件按真实折行数（目标/状态/blocked/折叠头/todo）构建，宿主
  // 不再猜预算；wrapWidth 仍是 todo 的折行宽。
  return (
    <GoalTodoPanel
      channel={channel}
      variant="panel"
      visible={visible}
      collapsed={collapsed}
      onToggle={toggleCollapsed}
      width={width}
      height={height}
      scrollRef={scrollRef}
      // 折行宽 = 面板宽 − 左右 padding 2 − 树形前缀 3 − 状态 glyph 2，
      // 再留 1 格余量防 ink 二次折行（长行溢出超过约束会把同行定宽列挤折）。
      wrapWidth={Math.max(10, width - 8)}
    />
  );
}

/**
 * jobs：JobsPanel 的 panel variant（同一份 roster/kill 语义，布局与
 * 键盘按侧栏契约重排）。badge 派生：running>0 → info；面板不可见
 * 期间新出现的 failed → error（unread 计数）；两者皆无 → 清空。
 * 面板可见时把当前 failed 集合记为已读并清 badge（running 仍亮点）。
 */
function JobsPanelAdapter({ focused, visible }: PanelProps): React.ReactNode {
  const channel = useSidePanelChannel();
  const jobs = channel.backgroundJobs;
  const version = channel.version;
  const focusRequest = React.useSyncExternalStore(jobsFocusStore.subscribe, jobsFocusStore.get);
  // 按需读取任务输出的后端会保留已聚焦任务的
  // 在此面板显示时保持尾部最新（与全屏相同的接缝
  // 面板和转录卡片使用）；每个能力一个身份。
  const jobControlRef = React.useRef(channel.jobControl);
  jobControlRef.current = channel.jobControl;
  const outputWatchable = typeof channel.jobControl?.watchOutput === 'function';
  const watchOutput = React.useMemo(
    () =>
      outputWatchable
        ? (id: string) => jobControlRef.current?.watchOutput?.(id) ?? (() => undefined)
        : undefined,
    [outputWatchable],
  );
  // 已读基线：上次 visible=true 时见过的 failed id 集合。
  const seenFailedRef = React.useRef<ReadonlySet<string>>(new Set());
  React.useEffect(() => {
    const running = jobs.filter(
      (job) => job.status === 'running' || job.status === 'stopping',
    ).length;
    const failedIds = new Set(jobs.filter((job) => job.status === 'failed').map((job) => job.id));
    if (visible) {
      seenFailedRef.current = failedIds;
      panelStore.setBadge('jobs', running > 0 ? { level: 'info', unread: 0 } : null);
      return;
    }
    let unread = 0;
    for (const id of failedIds) if (!seenFailedRef.current.has(id)) unread += 1;
    panelStore.setBadge(
      'jobs',
      unread > 0 ? { level: 'error', unread } : running > 0 ? { level: 'info', unread: 0 } : null,
    );
    // 徽标源自频道版本提升
  }, [version, visible]);
  return (
    <JobsPanel
      jobs={jobs}
      variant="panel"
      focused={focused}
      visible={visible}
      focusRequest={focusRequest}
      onWatchOutput={watchOutput}
      onKill={(id: string) => {
        // 存根通道（验证测试架）没有 jobControl — 显示
        // 与拒绝终止相同的失败 toast，而不是抛出异常。
        if (channel.jobControl?.kill(id) !== true) {
          channel.notify(t('jobs-kill-failed', { id }), { color: 'error' });
        }
      }}
      onSendToChat={(job) => {
        // 附加本地化的任务摘要作为下一条消息的上下文。
        if (typeof channel.attachContext !== 'function') return;
        const lines = job.outputLines ?? [];
        const statusLabel = {
          running: t('jobs-status-running'),
          stopping: t('jobs-status-stopping'),
          completed: t('jobs-status-completed'),
          failed: t('jobs-status-failed'),
          killed: t('jobs-status-killed'),
        }[job.status];
        const command = job.command !== undefined && job.command !== '' ? job.command : job.label;
        const summary = [
          t('jobs-panel-context-heading', { id: job.id, status: statusLabel }),
          t('jobs-panel-context-command', { command }),
          lines.length > 0
            ? t('jobs-panel-context-output', { n: Math.min(10, lines.length) }) +
              '\n' +
              lines
                .slice(-10)
                .map((line) => line.text)
                .join('\n')
            : t('jobs-panel-context-no-output'),
        ].join('\n');
        channel.attachContext({
          source: 'panel',
          sourceId: job.id,
          title: t('jobs-panel-context-title', { id: job.id }),
          content: summary,
        });
        channel.notify(t('panel-sent-to-chat', { title: job.id }), { color: 'success' });
      }}
    />
  );
}

/** agents 面板的二级路由：dashboard ↔ detail。 */
type AgentsRoute = 'dashboard' | { readonly detail: string };

/** 主屏 Agent View 盖过 Chat 时整棵主树（含本面板）会卸载；重挂载时从这里
 *  恢复最后的路由。 */
let lastAgentsRoute: AgentsRoute = 'dashboard';

/**
 * agents：仪表板和详情场景共享面板的代理名册和
 * 消息控制。当另一个面板处于活动状态时，该路由保持挂载。徽章
 * 反映运行中的代理和未读失败。
 */
function AgentsPanelAdapter({ focused, visible }: PanelProps): React.ReactNode {
  const channel = useSidePanelChannel();
  const subagents = channel.subagents;
  const unreadFailures = useUnreadSubagentFailures(channel);
  const failureScope = subagentFailureScope(channel);
  const version = channel.version;
  const [route, setRoute] = React.useState<AgentsRoute>(lastAgentsRoute);
  React.useEffect(() => {
    lastAgentsRoute = route;
  }, [route]);
  // subagentControl.message 缺失 = 没有 composer 和消息流。可选链是给没有
  // subagentControl 的桩 channel（回归夹具）用的。
  const messageControl = channel.subagentControl?.message;
  const detailAgentId = typeof route === 'object' ? route.detail : null;
  const detailMessages =
    detailAgentId !== null && messageControl !== undefined
      ? messageControl.messages().filter((m) => m.from === detailAgentId || m.to === detailAgentId)
      : [];
  const detailTarget: AgentComposeTarget | undefined = React.useMemo(() => {
    if (detailAgentId === null) return undefined;
    const labels = new Map(subagents.map((s) => [s.agentId, s.description]));
    // 名册可能滞后于路由
    return labels.has(detailAgentId) ? agentComposeTargetOf(detailAgentId, labels) : undefined;
  }, [detailAgentId, subagents]);
  const detailCompose =
    detailTarget !== undefined && messageControl !== undefined
      ? { control: messageControl, target: detailTarget }
      : undefined;
  // 仅团队配置的失败保留其仪表板确认。
  const seenTeamFailures = React.useRef<ReadonlySet<string>>(new Set());
  React.useEffect(() => {
    const running = subagents.filter(
      (s) => s.status === 'running' || s.status === 'starting',
    ).length;
    const agentIds = new Set(subagents.map((agent) => agent.agentId));
    const teamFailures = new Set(
      (channel.team?.members ?? [])
        .filter((member) => member.phase === 'failed' && !agentIds.has(member.id))
        .map((member) => member.id),
    );
    if (visible) {
      // 可见的仪表板会确认每个失败的子项（原有的
      // 徽章约定）；详情视图还会确认一个目标。
      seenTeamFailures.current = teamFailures;
      for (const agent of subagents)
        if (agent.status === 'failed') subagentFailureRead.acknowledge(failureScope, agent);
      panelStore.setBadge('agents', running > 0 ? { level: 'info', unread: 0 } : null);
      return;
    }
    const unread = new Set(unreadFailures);
    for (const id of teamFailures) if (!seenTeamFailures.current.has(id)) unread.add(id);
    panelStore.setBadge(
      'agents',
      unread.size > 0
        ? { level: 'error', unread: unread.size }
        : running > 0
          ? { level: 'info', unread: 0 }
          : null,
    );
  }, [version, visible, unreadFailures]);

  // 行暂时不在名册里（会话切换 / replay 尚未回填）时退回 dashboard，但不清
  // 路由：行回来后用户原来看的那一页还在——这正是 enabled 挂载策略要保的
  // 状态。
  const detail =
    typeof route === 'object' ? subagents.find((s) => s.agentId === route.detail) : undefined;
  if (typeof route === 'object' && detail !== undefined) {
    return (
      <SubagentDetailScene
        subagent={detail}
        onFailureRead={(agent) => subagentFailureRead.acknowledge(failureScope, agent)}
        variant="panel"
        focused={focused}
        visible={visible}
        onBack={() => setRoute('dashboard')}
        onInterrupt={(id: string) => channel.subagentControl?.interrupt(id)}
        {...(channel.subagentControl?.history === undefined
          ? {}
          : { loadTranscript: channel.subagentControl.history })}
        onOpenView={() => agentViewStore.request(detail.agentId, 'agent-detail', true)}
        messages={detailMessages}
        {...(detailCompose === undefined ? {} : { compose: detailCompose })}
      />
    );
  }
  return (
    <SubagentDashboard
      subagents={subagents}
      team={channel.team}
      sessionId={channel.sessionId}
      variant="panel"
      focused={focused}
      visible={visible}
      onSelect={(id: string) => setRoute({ detail: id })}
      onOpenView={(id: string) => agentViewStore.request(id, 'agents-dashboard', true)}
      messages={messageControl?.messages()}
    />
  );
}

let registered = false;

/** 幂等：重复调用（夹具多次挂载）不再注册。 */
export function registerBuiltinPanels(): void {
  if (registered) return;
  registered = true;
  // ── WebUI 右侧栏对齐的 5 个默认标签（顺序：任务摘要 → 文件 → 终端 → 智能体 → 文件变更）──
  panelStore.register(
    {
      id: 'summary',
      titleKey: 'panel-title-summary',
      icon: '=',
      order: 1,
      source: 'builtin',
      mountPolicy: 'enabled',
      defaultEnabled: true,
      minColumns: 24,
      capabilities: { scroll: true },
      component: SummaryPanel,
    },
    'builtin',
  );
  panelStore.register(
    {
      id: 'files',
      titleKey: 'panel-title-files',
      icon: 'f',
      order: 2,
      source: 'builtin',
      mountPolicy: 'enabled',
      defaultEnabled: true,
      minColumns: 24,
      capabilities: { scroll: true },
      component: FilesPanel,
    },
    'builtin',
  );
  panelStore.register(
    {
      id: 'terminal',
      titleKey: 'panel-title-terminal',
      icon: '>',
      order: 3,
      source: 'builtin',
      mountPolicy: 'enabled',
      defaultEnabled: true,
      minColumns: 28,
      capabilities: { scroll: true },
      component: TerminalPanel,
    },
    'builtin',
  );
  panelStore.register(
    {
      id: 'agents',
      titleKey: 'panel-title-agents',
      icon: 'a',
      order: 4,
      source: 'builtin',
      mountPolicy: 'enabled',
      defaultEnabled: true,
      minColumns: 24,
      capabilities: { scroll: true },
      component: AgentBusPanel,
    },
    'builtin',
  );
  panelStore.register(
    {
      id: 'changes',
      titleKey: 'panel-title-changes',
      icon: '~',
      order: 5,
      source: 'builtin',
      mountPolicy: 'enabled',
      defaultEnabled: true,
      minColumns: 24,
      capabilities: { scroll: true },
      component: FileChangesPanel,
    },
    'builtin',
  );
  // ── 以下为旧 TUI 面板：保留注册供 /panel 手动启用，默认不启用 ──────────
  panelStore.register(
    {
      id: 'todo',
      titleKey: 'panel-title-todo',
      icon: 't',
      order: 110,
      source: 'builtin',
      mountPolicy: 'enabled',
      defaultEnabled: false,
      component: TodoPanelAdapter,
    },
    'builtin',
  );
  panelStore.register(
    {
      id: 'jobs',
      titleKey: 'panel-title-jobs',
      icon: 'j',
      order: 120,
      source: 'builtin',
      mountPolicy: 'enabled',
      defaultEnabled: false,
      minColumns: 28,
      // 整屏对应物 = /jobs 的整屏 JobsPanel；PanelBar 右端因此有全屏按钮。
      capabilities: { scroll: true, sendToChat: true, fullscreen: true },
      component: JobsPanelAdapter,
    },
    'builtin',
  );
  panelStore.register(
    {
      id: 'subagents',
      titleKey: 'panel-title-subagents',
      icon: 's',
      order: 130,
      source: 'builtin',
      mountPolicy: 'enabled',
      defaultEnabled: false,
      // 整屏对应物 = Ctrl+A 的 SubagentDashboard。
      capabilities: { scroll: true, fullscreen: true },
      component: AgentsPanelAdapter,
    },
    'builtin',
  );
  panelStore.register(
    {
      id: 'info',
      titleKey: 'panel-title-info',
      icon: 'i',
      order: 115,
      source: 'builtin',
      mountPolicy: 'enabled',
      defaultEnabled: false,
      minColumns: 24,
      capabilities: { scroll: true },
      component: InfoPanel,
    },
    'builtin',
  );
  panelStore.register(
    {
      id: 'trajectory',
      titleKey: 'panel-title-trajectory',
      icon: 'r',
      order: 125,
      source: 'builtin',
      mountPolicy: 'enabled',
      defaultEnabled: false,
      minColumns: 28,
      // 整屏对应物 = Ctrl+T / /trace 的 TrajectoryScene（分屏时那两者也走本面板）。
      capabilities: { scroll: true, fullscreen: true },
      component: TrajectoryPanel,
    },
    'builtin',
  );
  panelStore.register(
    {
      id: 'workspace',
      titleKey: 'panel-title-workspace',
      icon: 'w',
      order: 135,
      source: 'builtin',
      mountPolicy: 'enabled',
      defaultEnabled: false,
      minColumns: 28,
      // 整屏对应物 = /home 的工作区主页（分屏时 /home 也走本面板）。
      capabilities: { scroll: true, fullscreen: true },
      component: WorkspacePanel,
    },
    'builtin',
  );
  panelStore.register(
    {
      id: 'btw',
      titleKey: 'panel-title-btw',
      icon: '?',
      order: 122,
      source: 'builtin',
      mountPolicy: 'enabled',
      defaultEnabled: false,
      minColumns: 28,
      // 整屏对应物 = 全屏的 BtwThreadScene（Esc 返回侧栏，不清 thread/draft）。
      capabilities: { scroll: true, sendToChat: true, fullscreen: true },
      component: BtwPanelAdapter,
    },
    'builtin',
  );
  panelStore.register(
    {
      id: 'memory',
      titleKey: 'panel-title-memory',
      icon: 'm',
      order: 140,
      source: 'builtin',
      mountPolicy: 'enabled',
      defaultEnabled: false,
      component: InfoPanel,
    },
    'builtin',
  );
  panelStore.register(
    {
      id: 'plugins',
      titleKey: 'panel-title-plugins',
      icon: 'p',
      order: 138,
      source: 'builtin',
      mountPolicy: 'active',
      defaultEnabled: false,
      minColumns: 28,
      capabilities: { scroll: true },
      component: PluginsPanel,
    },
    'builtin',
  );
}
