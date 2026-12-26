// UI/TUI/src/components/WelcomeDashboard.tsx
// 空会话欢迎首页（深空任务控制台）：迷你品牌英雄区 + 工作区 / 最近会话 /
// 快捷键 / 快捷操作四张 HUD 卡片。
//
// 布局全部按 useTerminalSize() 的可见列数计算数值宽度：宽屏双列、窄屏单列、
// 矮屏压缩；内容放在转录 ScrollBox 内，超高可滚动，绝不挤压底部输入框。
// 数据只读既有 channel 接口（cachedSessions / listSessions / resumeTo 回调），
// 不新增定时器、不轮询。
import React from 'react';

import type { TuiRuntime as Channel } from '../view/contracts/ui-policy';
import type { SessionSummary } from '../view/contracts/channel-session';
import { t } from '../i18n';
import { stringWidth } from '../ink/string-width';
import { comboDisplay, primaryComboString } from '../lib/keymap';
import { homeDir } from '../lib/paths';
import {
  displayWorkingDirectory,
  formatProject,
  formatWhen,
  projectName,
  truncateWidth,
} from '../sessions/format';
import { normalizeWorkspaceCwd } from '../sessions/view';
import type { Theme } from '../theme';
import { Box, Text, useTerminalSize } from '../ui';
import { LogoV2 } from './LogoV2';
import { modeStateOf, type ShellBackendMode } from './ShellHeader';

/** 根盒左右内边距（与 StatusLine / ShellHeader 的 paddingX=1 对齐）。 */
const ROOT_PADDING_X = 1;
/** 双列中间留白列数。 */
const COLUMN_GAP = 2;
/** 双列最小终端列数（扣除页边距后的内容区列数）。 */
const DUAL_COLUMN_MIN_COLUMNS = 92;
/** 密度阈值（内容区行数）。 */
const ROOMY_MIN_ROWS = 38;
const STANDARD_MIN_ROWS = 30;
/** 运行状态卡的固定标签列宽（容纳英文 Context / Session 7 列 + 1 空格）。 */
const FIELD_LABEL_WIDTH = 8;
/** 卡片最小可渲染宽度。 */
const MIN_CARD_WIDTH = 12;

type Density = 'roomy' | 'standard' | 'compact';
type RuntimeLevel = 'full' | 'noSession' | 'compact';

interface DashboardLayout {
  readonly density: Density;
  readonly wide: boolean;
  readonly showHero: boolean;
  readonly innerWidth: number;
  readonly leftWidth: number;
  readonly rightWidth: number;
  readonly recentLimit: number;
  readonly actionCount: number;
  readonly runtimeLevel: RuntimeLevel;
  readonly wsCompact: boolean;
  readonly showWorkspace: boolean;
  /** 卡片之间的空行数（0 = 紧凑贴排，1 = 常规呼吸）。 */
  readonly gap: number;
}

interface LayoutCandidate {
  readonly showHero: boolean;
  readonly gap: number;
  readonly wsCompact: boolean;
  readonly runtimeLevel: RuntimeLevel;
  readonly recentLimit: number;
  readonly actionCount: number;
  readonly showWorkspace: boolean;
}

/** 底部输入簇（marginTop + 三行边框）+ StatusLine 两行的固定占用。 */
const BOTTOM_CHROME_ROWS = 6;
/** 英雄区总高：LogoV2 marginTop(1) + 7 行内容 + 与卡片间的 1 行留白。 */
const HERO_ROWS = 9;
/** 快捷键动作卡在窄列退化为单列时最多显示 4 项。 */
const MAX_SINGLE_COLUMN_ACTIONS = 4;

/** 动作网格列数：由卡片内容宽度决定。 */
function actionColumnCount(cardWidth: number): number {
  return Math.max(0, cardWidth - 2) >= 34 ? 2 : 1;
}

/** 快捷键卡主体行数（6 个常用快捷键组合）。 */
function runtimeBodyRows(level: RuntimeLevel): number {
  return level === 'full' ? 6 : level === 'noSession' ? 4 : 3;
}

/**
 * 快捷键卡条目：只放常用的快捷键组合（随 keymap 重映射变化）。
 * `?`、`/`、`#`、`@` 等单符号入口统一放在聊天主界面底部提示行，不混进这里。
 */
const SHORTCUT_ROWS = [
  { key: comboDisplay(primaryComboString('sidePanel')), labelKey: 'home-shortcut-sidepanel' },
  { key: comboDisplay(primaryComboString('transcript')), labelKey: 'home-shortcut-transcript' },
  { key: comboDisplay(primaryComboString('trajectory')), labelKey: 'home-shortcut-trajectory' },
  { key: comboDisplay(primaryComboString('history')), labelKey: 'home-shortcut-history' },
  { key: 'Ctrl+C', labelKey: 'home-shortcut-interrupt' },
  { key: 'Ctrl+D', labelKey: 'home-shortcut-exit' },
] as const;

/** 估算某个候选配置在给定内容尺寸下的总行数（与渲染布局同口径）。 */
function candidateHeight(
  candidate: LayoutCandidate,
  hasBranch: boolean,
  wide: boolean,
  rightWidth: number,
  innerWidth: number,
): number {
  const workspaceRows = candidate.showWorkspace
    ? 1 + (candidate.wsCompact ? 2 : hasBranch ? 3 : 2)
    : 0;
  const recentRows = candidate.recentLimit > 0 ? 1 + candidate.recentLimit : 0;
  const runtimeRows = 1 + runtimeBodyRows(candidate.runtimeLevel);
  const actionCardWidth = wide ? rightWidth : innerWidth;
  const actionCols = actionColumnCount(actionCardWidth);
  const effectiveActions =
    actionCols === 1
      ? Math.min(candidate.actionCount, MAX_SINGLE_COLUMN_ACTIONS)
      : candidate.actionCount;
  const actionRows = 1 + Math.max(1, Math.ceil(effectiveActions / actionCols));
  let cardsHeight: number;
  if (wide) {
    const leftHeight =
      workspaceRows + (workspaceRows > 0 && recentRows > 0 ? candidate.gap : 0) + recentRows;
    const rightHeight = runtimeRows + candidate.gap + actionRows;
    cardsHeight = Math.max(leftHeight, rightHeight);
  } else {
    const parts: number[] = [];
    if (workspaceRows > 0) parts.push(workspaceRows);
    parts.push(runtimeRows);
    if (recentRows > 0) parts.push(recentRows);
    parts.push(actionRows);
    cardsHeight =
      parts.reduce((sum, value) => sum + value, 0) + candidate.gap * Math.max(0, parts.length - 1);
  }
  return (candidate.showHero ? HERO_ROWS : 0) + cardsHeight;
}

/**
 * 纯函数布局计算：按内容区列/行输出响应式策略。
 *
 * 与固定密度表不同，这里按「可见转录视口行数」筛选候选配置：在保证输入框
 * 与底部状态栏固定贴底的前提下，优先保留品牌英雄区、完整卡片与呼吸间距；
 * 屏幕变矮时依次压缩最近会话条数、运行状态行、卡片间距并隐藏次要卡片，
 * 避免 ScrollBox 因内容超高自动滚到底部而把首屏顶部裁掉。
 */
function computeLayout(columns: number, rows: number, hasBranch: boolean): DashboardLayout {
  const density: Density =
    rows >= ROOMY_MIN_ROWS ? 'roomy' : rows >= STANDARD_MIN_ROWS ? 'standard' : 'compact';
  const innerWidth = Math.max(0, columns - ROOT_PADDING_X * 2);
  const wide = columns >= DUAL_COLUMN_MIN_COLUMNS;
  const leftWidth = wide ? Math.max(0, Math.floor((innerWidth - COLUMN_GAP) / 2)) : innerWidth;
  const rightWidth = wide ? Math.max(0, innerWidth - COLUMN_GAP - leftWidth) : innerWidth;
  const topbarRows = rows >= 14 && columns >= 28 ? 2 : 0;
  const budget = Math.max(1, rows - topbarRows - BOTTOM_CHROME_ROWS);

  const heroOptions = wide ? [true, false] : [false];
  const workspaceOptions = [true, false];
  const wsCompactOptions = density === 'compact' ? [true] : [false, true];
  const runtimeOptions: readonly RuntimeLevel[] =
    density === 'compact' ? ['compact'] : ['full', 'noSession', 'compact'];
  const recentOptions =
    density === 'compact'
      ? [2, 1, 0]
      : density === 'standard'
        ? wide
          ? [4, 3, 2, 1, 0]
          : [3, 2, 1, 0]
        : [5, 4, 3, 2, 1, 0];
  const actionOptions = density === 'compact' ? [4] : [6, 4];
  const gapOptions = [1, 0];

  const runtimeScore: Record<RuntimeLevel, number> = {
    full: 60,
    noSession: 30,
    compact: 10,
  };

  let best: {
    readonly candidate: LayoutCandidate;
    readonly total: number;
    readonly score: number;
  } | null = null;
  let minimal: { readonly candidate: LayoutCandidate; readonly total: number } | null = null;
  for (const showHero of heroOptions) {
    for (const showWorkspace of workspaceOptions) {
      for (const wsCompact of wsCompactOptions) {
        for (const runtimeLevel of runtimeOptions) {
          for (const recentLimit of recentOptions) {
            for (const actionCount of actionOptions) {
              for (const gap of gapOptions) {
                const candidate: LayoutCandidate = {
                  showHero,
                  gap,
                  wsCompact,
                  runtimeLevel,
                  recentLimit,
                  actionCount,
                  showWorkspace,
                };
                const total = candidateHeight(candidate, hasBranch, wide, rightWidth, innerWidth);
                if (minimal === null || total < minimal.total) minimal = { candidate, total };
                if (total > budget) continue;
                let score = 0;
                if (candidate.showHero) score += 1000;
                if (candidate.showWorkspace) score += 200;
                if (candidate.recentLimit > 0) score += 100 + candidate.recentLimit * 8;
                score += runtimeScore[candidate.runtimeLevel];
                score += candidate.actionCount * 3;
                if (!candidate.wsCompact) score += 20;
                score += candidate.gap * 6;
                if (best === null || score > best.score) best = { candidate, total, score };
              }
            }
          }
        }
      }
    }
  }

  // 极端小屏：无候选完全装下时退回最矮配置，交给 ScrollBox 滚动并保住输入框。
  const chosen = (
    best ??
    minimal ?? {
      candidate: {
        showHero: false,
        gap: 0,
        wsCompact: true,
        runtimeLevel: 'compact' as RuntimeLevel,
        recentLimit: 0,
        actionCount: 4,
        showWorkspace: false,
      },
      total: 0,
      score: 0,
    }
  ).candidate;

  return {
    density,
    wide,
    showHero: chosen.showHero,
    innerWidth,
    leftWidth,
    rightWidth,
    recentLimit: chosen.recentLimit,
    actionCount: chosen.actionCount,
    runtimeLevel: chosen.runtimeLevel,
    wsCompact: chosen.wsCompact,
    showWorkspace: chosen.showWorkspace,
    gap: chosen.gap,
  };
}

const QUICK_ACTIONS = [
  { cmd: 'model', key: 'home-action-model' },
  { cmd: 'theme', key: 'home-action-theme' },
  { cmd: 'settings', key: 'home-action-settings' },
  { cmd: 'tips', key: 'home-action-tips' },
  { cmd: 'help', key: 'home-action-help' },
  { cmd: 'new', key: 'home-action-new' },
] as const;

/** 标签列按显示宽度补齐空格（CJK 宽度安全）。 */
function padLabel(label: string, width: number): string {
  const clipped = truncateWidth(label, width);
  const pad = Math.max(0, width - stringWidth(clipped));
  return clipped + ' '.repeat(pad);
}

/** 一张 HUD 卡片：`▌ 标题 ──── meta` 头 + 暗底主体。 */
function HudSection({
  title,
  meta,
  width,
  children,
  marginBottom = 1,
}: {
  readonly title: string;
  readonly meta?: string | undefined;
  readonly width: number;
  readonly children: React.ReactNode;
  readonly marginBottom?: number;
}): React.ReactElement | null {
  if (width < MIN_CARD_WIDTH) return null;
  const titleText = ` ${title} `;
  const metaText = meta !== undefined && meta !== '' ? ` ${meta}` : '';
  const used = 1 + stringWidth(titleText) + (metaText !== '' ? stringWidth(metaText) : 0);
  const ruleWidth = Math.max(0, width - used);
  return (
    <Box flexDirection="column" width={width} marginBottom={marginBottom} flexShrink={0}>
      <Box width={width} height={1} flexShrink={0}>
        <Text wrap="truncate-end">
          <Text color="accent" bold>
            ▌
          </Text>
          <Text color="text" bold>
            {titleText}
          </Text>
          <Text color="subtle">{'─'.repeat(ruleWidth)}</Text>
          {metaText !== '' ? <Text color="inactive">{metaText}</Text> : null}
        </Text>
      </Box>
      <Box
        flexDirection="column"
        width={width}
        paddingX={1}
        overflow="hidden"
        backgroundColor="toolCardBackgroundDim"
      >
        {children}
      </Box>
    </Box>
  );
}

/** 可点击 / 悬停行：仅 interactive 时挂鼠标事件，inline 模式保持静态展示。 */
function HomeRow({
  width,
  interactive,
  onActivate,
  children,
}: {
  readonly width: number;
  readonly interactive: boolean;
  readonly onActivate?: (() => void) | undefined;
  readonly children: React.ReactNode;
}): React.ReactElement {
  const [hovered, setHovered] = React.useState(false);
  const active = interactive && onActivate !== undefined;
  return (
    <Box
      width={width}
      height={1}
      flexShrink={0}
      overflow="hidden"
      backgroundColor={active && hovered ? 'selectionBg' : undefined}
      onClick={active ? () => onActivate?.() : undefined}
      onMouseEnter={active ? () => setHovered(true) : undefined}
      onMouseLeave={active ? () => setHovered(false) : undefined}
    >
      {children}
    </Box>
  );
}

/** 一行日期/标签右对齐文本。 */
function SpreadLine({
  width,
  left,
  right,
  leftColor = 'text',
  rightColor = 'inactive',
  bold = false,
}: {
  readonly width: number;
  readonly left: string;
  readonly right: string;
  readonly leftColor?: keyof Theme;
  readonly rightColor?: keyof Theme;
  readonly bold?: boolean;
}): React.ReactElement {
  const rightText = truncateWidth(right, Math.max(0, Math.floor(width / 2)));
  const rightWidth = stringWidth(rightText);
  const leftBudget = Math.max(0, width - (rightText !== '' ? rightWidth + 1 : 0));
  const leftText = truncateWidth(left, leftBudget);
  const gap = rightText !== '' ? Math.max(1, width - stringWidth(leftText) - rightWidth) : 0;
  return (
    <Text wrap="truncate-end">
      <Text color={leftColor} bold={bold}>
        {leftText}
      </Text>
      {rightText !== '' ? (
        <>
          <Text>{' '.repeat(gap)}</Text>
          <Text color={rightColor}>{rightText}</Text>
        </>
      ) : null}
    </Text>
  );
}

/** 快捷键键值行：固定 8 列键列 + 截断说明。 */
function ShortcutRow({
  width,
  keyLabel,
  value,
  color = 'inactiveShimmer',
}: {
  readonly width: number;
  readonly keyLabel: string;
  readonly value: string;
  readonly color?: keyof Theme;
}): React.ReactElement {
  return (
    <Box width={width} height={1} flexShrink={0}>
      <Text wrap="truncate-end">
        <Text color="accent">{padLabel(keyLabel, FIELD_LABEL_WIDTH)}</Text>
        <Text color={color}>{truncateWidth(value, Math.max(0, width - FIELD_LABEL_WIDTH))}</Text>
      </Text>
    </Box>
  );
}

/**
 * 欢迎首页仪表盘。所有交互都通过回调交给 Chat 处理：
 *  - onQuickCommand(cmd): 将 `/cmd ` 填入输入框并聚焦；
 *  - onResumeSession(id): 直接调用 channel.resumeTo 恢复历史会话。
 */
export function WelcomeDashboard({
  channel,
  backendMode,
  fontId,
  interactive = false,
  onQuickCommand,
  onResumeSession,
}: {
  readonly channel: Channel;
  readonly backendMode?: ShellBackendMode | undefined;
  readonly fontId?: string | undefined;
  readonly interactive?: boolean;
  readonly onQuickCommand: (cmd: string) => void;
  readonly onResumeSession: (sessionId: string) => void;
}): React.ReactElement {
  const { columns, rows } = useTerminalSize();

  const [sessions, setSessions] = React.useState<readonly SessionSummary[] | undefined>(() =>
    channel.cachedSessions(),
  );
  React.useEffect(() => {
    const cached = channel.cachedSessions();
    if (cached !== undefined) {
      setSessions(cached);
      return;
    }
    if (channel.ready !== true) return;
    let alive = true;
    void channel
      .listSessions()
      .then((list) => {
        if (alive) setSessions(list);
      })
      .catch(() => {
        if (alive) setSessions([]);
      });
    return () => {
      alive = false;
    };
  }, [channel, channel.ready]);

  const currentSessionId = channel.sessionId;
  const currentCwd = normalizeWorkspaceCwd(channel.cwd);
  const recentSessions = React.useMemo(() => {
    if (sessions === undefined) return undefined;
    return [...sessions]
      .filter((session) => session.hasPrompt !== false && session.id !== currentSessionId)
      .sort((left, right) => right.updatedAt - left.updatedAt);
  }, [sessions, currentSessionId]);
  const hereCount = React.useMemo(() => {
    if (sessions === undefined || channel.cwd === '') return 0;
    return sessions.filter(
      (session) =>
        session.hasPrompt !== false &&
        session.id !== currentSessionId &&
        normalizeWorkspaceCwd(session.cwd) === currentCwd,
    ).length;
  }, [sessions, channel.cwd, currentSessionId, currentCwd]);
  const now = React.useMemo(() => Date.now(), [sessions]);

  const mode = modeStateOf(channel, backendMode);
  const modelName = channel.modelDisplay ?? channel.model;
  const workDir = displayWorkingDirectory(channel);
  const project = workDir === '' ? '--' : projectName(workDir);
  const displayPath = workDir === '' ? '--' : formatProject(workDir, homeDir());
  const branch =
    channel.gitBranch !== undefined && channel.gitBranch !== '' ? channel.gitBranch : undefined;
  const layout = computeLayout(columns, rows, branch !== undefined);

  /** 工作区卡片。 */
  const workspaceCard = (cardWidth: number, marginBottom: number): React.ReactNode => {
    const bodyWidth = Math.max(0, cardWidth - 2);
    const countText = hereCount > 0 ? t('home-workspace-sessions', { n: hereCount }) : '';
    const pathText = truncateWidth(displayPath, bodyWidth);
    const rows: React.ReactNode[] = [];
    if (layout.wsCompact) {
      const branchText = branch !== undefined ? `${t('info-row-branch')} ${branch}` : '';
      rows.push(
        <Box key="project" width={bodyWidth} height={1} flexShrink={0}>
          <SpreadLine
            width={bodyWidth}
            left={project}
            right={branchText}
            leftColor="text"
            rightColor="professionalBlue"
            bold
          />
        </Box>,
        <Text key="path" color="inactive" wrap="truncate-end">
          {pathText}
        </Text>,
      );
      return (
        <HudSection
          key="workspace"
          title={t('home-workspace-title')}
          meta={countText !== '' ? countText : undefined}
          width={cardWidth}
          marginBottom={marginBottom}
        >
          {rows}
        </HudSection>
      );
    }
    rows.push(
      <Box key="project" width={bodyWidth} height={1} flexShrink={0}>
        <SpreadLine
          width={bodyWidth}
          left={project}
          right={countText}
          leftColor="text"
          rightColor="inactive"
          bold
        />
      </Box>,
      <Text key="path" color="inactive" wrap="truncate-end">
        {pathText}
      </Text>,
    );
    if (branch !== undefined) {
      const label = `${t('info-row-branch')} `;
      const branchBudget = Math.max(0, bodyWidth - stringWidth(label));
      rows.push(
        <Text key="branch" wrap="truncate-end">
          <Text color="inactive">{label}</Text>
          <Text color="professionalBlue">{truncateWidth(branch, branchBudget)}</Text>
        </Text>,
      );
    }
    return (
      <HudSection
        key="workspace"
        title={t('home-workspace-title')}
        width={cardWidth}
        marginBottom={marginBottom}
      >
        {rows}
      </HudSection>
    );
  };

  /** 最近会话卡片。 */
  const recentCard = (cardWidth: number, marginBottom: number): React.ReactNode => {
    const bodyWidth = Math.max(0, cardWidth - 2);
    const items: React.ReactNode[] = [];
    if (recentSessions === undefined) {
      items.push(
        <Text key="loading" color="inactive" wrap="truncate-end">
          {t('home-recent-loading')}
        </Text>,
      );
    } else if (recentSessions.length === 0) {
      items.push(
        <Text key="empty" color="inactive" wrap="truncate-end">
          {t('home-recent-empty')}
        </Text>,
      );
    } else {
      for (const session of recentSessions.slice(0, layout.recentLimit)) {
        const rawTitle = (session.title?.text ?? '').replace(/\s+/g, ' ').trim();
        // 后端对未命名会话回退为产品名 MOSS：这里统一显示「未命名会话」，避免多行同名。
        const title = rawTitle === '' || rawTitle === 'MOSS' ? t('home-recent-untitled') : rawTitle;
        const when = formatWhen(session.updatedAt, now);
        items.push(
          <HomeRow
            key={session.id}
            width={bodyWidth}
            interactive={interactive}
            onActivate={() => onResumeSession(session.id)}
          >
            <SpreadLine
              width={bodyWidth}
              left={title}
              right={when}
              leftColor="text"
              rightColor="inactive"
            />
          </HomeRow>,
        );
      }
    }
    const meta =
      recentSessions !== undefined && recentSessions.length > layout.recentLimit
        ? t('home-recent-count', { n: recentSessions.length })
        : undefined;
    return (
      <HudSection
        key="recent"
        title={t('home-recent-title')}
        meta={meta}
        width={cardWidth}
        marginBottom={marginBottom}
      >
        {items}
      </HudSection>
    );
  };

  /** 快捷键卡片：常用快捷键组合（随 keymap 重映射）。 */
  const shortcutsCard = (cardWidth: number, marginBottom: number): React.ReactNode => {
    const bodyWidth = Math.max(0, cardWidth - 2);
    const visibleRows = SHORTCUT_ROWS.slice(0, runtimeBodyRows(layout.runtimeLevel));
    return (
      <HudSection
        key="shortcuts"
        title={t('home-shortcuts-title')}
        width={cardWidth}
        marginBottom={marginBottom}
      >
        {visibleRows.map((row) => (
          <ShortcutRow
            key={row.labelKey}
            width={bodyWidth}
            keyLabel={row.key}
            value={t(row.labelKey)}
          />
        ))}
      </HudSection>
    );
  };

  /** 快捷操作卡片：`[/cmd] 文案` 胶囊网格，点击填入命令前缀。 */
  const actionsCard = (cardWidth: number, marginBottom: number): React.ReactNode => {
    const bodyWidth = Math.max(0, cardWidth - 2);
    const columnCount = bodyWidth >= 34 ? 2 : 1;
    const actionPool = columnCount === 1 ? QUICK_ACTIONS.slice(0, 4) : QUICK_ACTIONS;
    const actions = actionPool.slice(0, layout.actionCount);
    const cellWidth = columnCount === 2 ? Math.max(0, Math.floor((bodyWidth - 2) / 2)) : bodyWidth;
    const rows: React.ReactNode[] = [];
    for (let start = 0; start < actions.length; start += columnCount) {
      const rowActions = actions.slice(start, start + columnCount);
      rows.push(
        <Box key={`row-${start}`} flexDirection="row" width={bodyWidth} height={1} flexShrink={0}>
          {rowActions.map((action, index) => (
            <React.Fragment key={action.cmd}>
              {index > 0 ? <Box width={2} height={1} flexShrink={0} /> : null}
              <HomeRow
                width={cellWidth}
                interactive={interactive}
                onActivate={() => onQuickCommand(action.cmd)}
              >
                <Text wrap="truncate-end">
                  <Text color="subtle">[</Text>
                  <Text color="accent">/{action.cmd}</Text>
                  <Text color="subtle">]</Text>
                  <Text> </Text>
                  <Text color="inactive">{t(action.key)}</Text>
                </Text>
              </HomeRow>
            </React.Fragment>
          ))}
        </Box>,
      );
    }
    return (
      <HudSection
        key="actions"
        title={t('home-actions-title')}
        width={cardWidth}
        marginBottom={marginBottom}
      >
        {rows}
      </HudSection>
    );
  };

  /** 按可见卡片列表与统一间距渲染（最后一张不带底部空行）。 */
  const renderCards = (
    cards: ReadonlyArray<(marginBottom: number) => React.ReactNode>,
  ): React.ReactNode[] =>
    cards.map((render, index) => render(index === cards.length - 1 ? 0 : layout.gap));

  const leftCards: Array<(marginBottom: number) => React.ReactNode> = [];
  const rightCards: Array<(marginBottom: number) => React.ReactNode> = [];
  if (layout.wide) {
    if (layout.showWorkspace)
      leftCards.push((marginBottom) => workspaceCard(layout.leftWidth, marginBottom));
    if (layout.recentLimit > 0)
      leftCards.push((marginBottom) => recentCard(layout.leftWidth, marginBottom));
    rightCards.push((marginBottom) => shortcutsCard(layout.rightWidth, marginBottom));
    rightCards.push((marginBottom) => actionsCard(layout.rightWidth, marginBottom));
  }
  const singleCards: Array<(marginBottom: number) => React.ReactNode> = [];
  if (!layout.wide) {
    const workspaceEntry = (marginBottom: number): React.ReactNode =>
      workspaceCard(layout.innerWidth, marginBottom);
    const recentEntry = (marginBottom: number): React.ReactNode =>
      recentCard(layout.innerWidth, marginBottom);
    const runtimeEntry = (marginBottom: number): React.ReactNode =>
      shortcutsCard(layout.innerWidth, marginBottom);
    const actionsEntry = (marginBottom: number): React.ReactNode =>
      actionsCard(layout.innerWidth, marginBottom);
    if (layout.density === 'compact') {
      if (layout.showWorkspace) singleCards.push(workspaceEntry);
      singleCards.push(runtimeEntry);
      if (layout.recentLimit > 0) singleCards.push(recentEntry);
      singleCards.push(actionsEntry);
    } else {
      if (layout.showWorkspace) singleCards.push(workspaceEntry);
      if (layout.recentLimit > 0) singleCards.push(recentEntry);
      singleCards.push(runtimeEntry);
      singleCards.push(actionsEntry);
    }
  }

  return (
    <Box flexDirection="column" width={columns} flexShrink={0} paddingX={ROOT_PADDING_X}>
      {layout.showHero ? (
        <>
          <LogoV2
            mini
            model={modelName}
            effort={mode.name}
            cwd=""
            fontId={fontId}
            align="center"
            chrome="full"
          />
          <Box height={1} flexShrink={0} />
        </>
      ) : null}
      {layout.wide ? (
        <Box flexDirection="row" alignItems="flex-start" width={layout.innerWidth} flexShrink={0}>
          <Box flexDirection="column" width={layout.leftWidth} flexShrink={0}>
            {renderCards(leftCards)}
          </Box>
          <Box width={COLUMN_GAP} height={1} flexShrink={0} />
          <Box flexDirection="column" width={layout.rightWidth} flexShrink={0}>
            {renderCards(rightCards)}
          </Box>
        </Box>
      ) : (
        <Box flexDirection="column" width={layout.innerWidth} flexShrink={0}>
          {renderCards(singleCards)}
        </Box>
      )}
    </Box>
  );
}
