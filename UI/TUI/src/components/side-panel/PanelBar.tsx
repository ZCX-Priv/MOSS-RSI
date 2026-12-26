// UI/TUI/src/components/side-panel/PanelBar.tsx
import React from 'react';

import { stringWidth } from '../../ink/string-width';
import { Box, Text } from '../../ui';
import { useTooltip } from '../Tooltip';

type PanelBadgeLevel = 'info' | 'warning' | 'error';

export interface PanelBarTab {
  readonly id: string;
  readonly title: string;
  /** 保留注册接口兼容；窄栏模式不再渲染单字符图标。 */
  readonly icon?: string;
  readonly badge?: { readonly level: PanelBadgeLevel; readonly unread: number } | null;
}

interface PanelBarProps {
  readonly tabs: readonly PanelBarTab[];
  readonly activeId: string | undefined;
  readonly width: number;
  readonly focused: boolean;
  readonly canExpand?: boolean;
  readonly onExpand?: () => void;
  readonly onSelect?: (id: string) => void;
}

/** 固定翻页箭头与展开按钮：始终同一字符，不再随面板/状态变化。 */
const ARROW_PREV = '<';
const ARROW_NEXT = '>';
const EXPAND_GLYPH = '+';
const TAB_SEPARATOR = ' ';

function badgeColor(level: PanelBadgeLevel): 'warning' | 'error' | 'accent' {
  if (level === 'warning') return 'warning';
  if (level === 'error') return 'error';
  return 'accent';
}

/** 宽栏标签栏文字：标题 + 未读数。 */
function tabTitleLabel(tab: PanelBarTab): string {
  const unread = tab.badge?.unread ?? 0;
  return tab.title + (unread > 0 ? ` ${unread}` : '');
}

function truncateCells(text: string, maxCells: number): string {
  if (stringWidth(text) <= maxCells) return text;
  if (maxCells <= 3) return '.'.repeat(Math.max(0, maxCells));
  const budget = maxCells - 3;
  let out = '';
  let cells = 0;
  for (const char of text) {
    const width = stringWidth(char);
    if (cells + width > budget) break;
    out += char;
    cells += width;
  }
  return out + '...';
}

/** 宽栏模式下的单个标签（WebUI 风格：直接显示标题，活动项高亮加粗）。 */
function PanelTabLabel({
  tab,
  left,
  width,
  active,
  focused,
  hovered,
  onHover,
  onSelect,
}: {
  tab: PanelBarTab;
  left: number;
  width: number;
  active: boolean;
  focused: boolean;
  hovered: boolean;
  onHover: (id: string | null) => void;
  onSelect?: (id: string) => void;
}): React.ReactNode {
  const tooltip = useTooltip(tab.title);
  const label = tabTitleLabel(tab);
  const color =
    tab.badge != null
      ? badgeColor(tab.badge.level)
      : active
        ? focused
          ? 'accent'
          : 'text'
        : hovered
          ? 'accent'
          : 'inactive';
  return (
    <Box
      position="absolute"
      left={left}
      top={0}
      width={width}
      height={1}
      flexShrink={0}
      overflow="hidden"
      {...tooltip}
      onMouseEnter={(event) => {
        tooltip.onMouseEnter(event);
        onHover(tab.id);
      }}
      onMouseLeave={() => {
        tooltip.onMouseLeave();
        onHover(null);
      }}
      onClick={
        onSelect === undefined
          ? undefined
          : (event) => {
              event.stopImmediatePropagation();
              onSelect(tab.id);
            }
      }
    >
      <Text bold={active || hovered} color={color} underline={active} wrap="truncate-end">
        {label}
      </Text>
    </Box>
  );
}

/**
 * 窄栏模式：居中显示当前标签标题 + `i/n` 计数（+ 其他面板未读汇总）。
 * 不再把其他面板的单字符图标环绕标题排布，因此切换面板时顶栏不会乱码或跳动。
 */
function ActiveTabSummary({
  tab,
  titleBudget,
  count,
  unread,
  unreadColor,
  left,
  width,
  focused,
}: {
  readonly tab: PanelBarTab;
  /** 标题可用显示列数（已扣除计数与未读汇总）。 */
  readonly titleBudget: number;
  /** `i/n` 计数；空串表示不显示。 */
  readonly count: string;
  /** 其他面板未读总数；0 表示不显示。 */
  readonly unread: number;
  readonly unreadColor: 'warning' | 'error' | 'accent';
  readonly left: number;
  readonly width: number;
  readonly focused: boolean;
}): React.ReactNode {
  const clipped = stringWidth(tab.title) > titleBudget;
  const tooltip = useTooltip(tab.title);
  return (
    <Box
      position="absolute"
      left={left}
      top={0}
      width={width}
      height={1}
      justifyContent="center"
      overflow="hidden"
      {...(clipped ? tooltip : {})}
    >
      <Text bold color={focused ? 'accent' : 'inactive'} wrap="truncate-end">
        {truncateCells(tab.title, titleBudget)}
        {count !== '' ? <Text color="subtle">{` ${count}`}</Text> : null}
        {unread > 0 ? <Text color={unreadColor}>{` !${unread}`}</Text> : null}
      </Text>
    </Box>
  );
}

export function PanelBar({
  tabs,
  activeId,
  width,
  focused,
  canExpand,
  onExpand,
  onSelect,
}: PanelBarProps): React.ReactNode {
  const [expandHovered, setExpandHovered] = React.useState(false);
  const [hoveredTab, setHoveredTab] = React.useState<string | null>(null);
  const activeIndex = Math.max(
    0,
    tabs.findIndex((tab) => tab.id === activeId),
  );
  const active = tabs[activeIndex];
  const hasArrows = tabs.length > 1;
  const contentWidth = Math.max(0, width - 2);
  const arrowWidth = hasArrows ? 1 : 0;
  const expandWidth = canExpand === true ? 1 : 0;
  const middleStart = arrowWidth;
  const middleWidth = Math.max(0, contentWidth - arrowWidth * 2 - expandWidth);

  // 宽度足够时显示全部标签标题（WebUI 风格标签栏）；过窄时退回「当前标题 + i/n 计数」。
  const stripLabels = tabs.map(tabTitleLabel);
  const stripWidth =
    stripLabels.reduce((sum, label) => sum + stringWidth(label), 0) +
    Math.max(0, tabs.length - 1) * stringWidth(TAB_SEPARATOR);
  const stripFits = tabs.length > 0 && stripWidth <= middleWidth;
  const stripPositions: {
    readonly tab: PanelBarTab;
    readonly left: number;
    readonly width: number;
  }[] = [];
  if (stripFits) {
    let cursor = middleStart;
    for (let index = 0; index < tabs.length; index += 1) {
      const tab = tabs[index]!;
      const labelWidth = stringWidth(stripLabels[index]!);
      stripPositions.push({ tab, left: cursor, width: labelWidth });
      cursor += labelWidth + stringWidth(TAB_SEPARATOR);
    }
  }

  // 窄栏模式下的「当前标题 + 计数」。其他面板的未读汇总成 `!N`，
  // 避免隐藏单字符图标后丢掉未读提示。空间不足时按「未读 → 计数」顺序舍弃，
  // 标题始终保留。
  const unreadTabs =
    !stripFits && active !== undefined
      ? tabs.filter((tab) => tab.id !== active.id && (tab.badge?.unread ?? 0) > 0)
      : [];
  const unreadTotal = unreadTabs.reduce((sum, tab) => sum + (tab.badge?.unread ?? 0), 0);
  const unreadLevel: PanelBadgeLevel = unreadTabs.some((tab) => tab.badge?.level === 'error')
    ? 'error'
    : unreadTabs.some((tab) => tab.badge?.level === 'warning')
      ? 'warning'
      : 'info';
  const countText =
    !stripFits && active !== undefined && tabs.length > 1
      ? `${activeIndex + 1}/${tabs.length}`
      : '';
  const unreadWidth = unreadTotal > 0 ? stringWidth(` !${unreadTotal}`) : 0;
  const countWidth = countText === '' ? 0 : stringWidth(` ${countText}`);
  const showCount = countText !== '' && countWidth + 4 <= middleWidth;
  const showUnread =
    unreadTotal > 0 && (showCount ? countWidth : 0) + unreadWidth + 4 <= middleWidth;
  const metaWidth = (showCount ? countWidth : 0) + (showUnread ? unreadWidth : 0);
  const titleBudget = Math.max(4, middleWidth - metaWidth);

  const changePanel = (delta: number): void => {
    if (active === undefined || tabs.length <= 1) return;
    onSelect?.(tabs[(activeIndex + delta + tabs.length) % tabs.length]!.id);
  };

  return (
    <Box height={1} flexShrink={0} paddingX={1} overflow="hidden">
      <Box width={contentWidth} height={1} position="relative" overflow="hidden" flexShrink={0}>
        {stripFits ? (
          stripPositions.map((item) => (
            <PanelTabLabel
              key={item.tab.id}
              tab={item.tab}
              left={item.left}
              width={item.width}
              active={item.tab.id === activeId}
              focused={focused}
              hovered={hoveredTab === item.tab.id}
              onHover={setHoveredTab}
              onSelect={onSelect}
            />
          ))
        ) : active !== undefined ? (
          <ActiveTabSummary
            tab={active}
            titleBudget={titleBudget}
            count={showCount ? countText : ''}
            unread={showUnread ? unreadTotal : 0}
            unreadColor={badgeColor(unreadLevel)}
            left={middleStart}
            width={middleWidth}
            focused={focused}
          />
        ) : null}
        {hasArrows && (
          <>
            <Box
              position="absolute"
              left={0}
              top={0}
              width={1}
              height={1}
              justifyContent="center"
              onClick={(event) => {
                event.stopImmediatePropagation();
                changePanel(-1);
              }}
            >
              <Text color={focused ? 'accent' : 'inactive'}>{ARROW_PREV}</Text>
            </Box>
            <Box
              position="absolute"
              left={contentWidth - expandWidth - 1}
              top={0}
              width={1}
              height={1}
              justifyContent="center"
              onClick={(event) => {
                event.stopImmediatePropagation();
                changePanel(1);
              }}
            >
              <Text color={focused ? 'accent' : 'inactive'}>{ARROW_NEXT}</Text>
            </Box>
          </>
        )}
        {canExpand === true && (
          <Box
            position="absolute"
            left={contentWidth - 1}
            top={0}
            width={1}
            height={1}
            justifyContent="center"
            onMouseEnter={() => {
              setExpandHovered(true);
            }}
            onMouseLeave={() => {
              setExpandHovered(false);
            }}
            onClick={(event) => {
              event.stopImmediatePropagation();
              onExpand?.();
            }}
          >
            <Text bold={expandHovered} color={expandHovered || focused ? 'accent' : 'inactive'}>
              {EXPAND_GLYPH}
            </Text>
          </Box>
        )}
      </Box>
    </Box>
  );
}
