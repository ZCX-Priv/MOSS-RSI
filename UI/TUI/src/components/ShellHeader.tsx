// UI/TUI/src/components/ShellHeader.tsx
// 主界面常驻顶栏（深空任务控制台）：品牌 + 会话标题 + 连接/模型/权限/分支。
//
// 只挂在 SidePanelLayout 的聊天列 children 顶部：不改变侧栏几何，侧栏展开时
// 使用聊天列的 TerminalSizeContext 自动收窄。所有宽度按显示列计算，字段按
// 优先级裁剪，避免中文/英文截断时折行。
import React from 'react';

import { t } from '../i18n';
import { stringWidth } from '../ink/string-width';
import { modeDisplayName } from '../session-modes';
import { truncateWidth } from '../sessions/format';
import { FIELD_SEPARATOR } from '../terminal-utils/figures';
import type { Theme } from '../theme';
import { Box, Text, useTerminalSize } from '../ui';
import type { TuiRuntime as Channel } from '../view/contracts/ui-policy';

/** 顶栏后端模式（来自 Chat 的 backendModeStatus2）。 */
export interface ShellBackendMode {
  readonly id: string;
  readonly name: string;
}

/** 连接状态：标记 + 本地化标签 + 语义色。 */
export interface ConsoleConnectionState {
  readonly mark: '*' | 'o' | 'x';
  readonly key: 'console-status-online' | 'console-status-connecting' | 'console-status-offline';
  readonly color: 'success' | 'warning' | 'error';
}

/** 权限/工作模式状态：名称 + 语义色。 */
export interface ConsoleModeState {
  readonly name: string;
  readonly color: keyof Theme;
}

/** 当前连接状态（顶栏与首页运行状态卡共用同一口径）。 */
export function connectionStateOf(
  channel: Pick<Channel, 'ready' | 'startupFailure' | 'status'>,
): ConsoleConnectionState {
  if (channel.startupFailure !== undefined || channel.status === 'disposed') {
    return { mark: 'x', key: 'console-status-offline', color: 'error' };
  }
  if (channel.ready === true) {
    return { mark: '*', key: 'console-status-online', color: 'success' };
  }
  return { mark: 'o', key: 'console-status-connecting', color: 'warning' };
}

/** 当前权限/工作模式（与 StatusLine 的 plan / 显式标记规则保持一致）。 */
export function modeStateOf(
  channel: Pick<Channel, 'mode'>,
  backendMode: ShellBackendMode | undefined,
): ConsoleModeState {
  if (backendMode !== undefined) {
    const color: keyof Theme =
      backendMode.id === 'plan'
        ? 'planMode'
        : backendMode.id === 'bypassPermissions' || backendMode.id === 'dontAsk'
          ? 'warning'
          : 'inactiveShimmer';
    return { name: backendMode.name, color };
  }
  const needsMarker =
    channel.mode.plan === true ||
    channel.mode.sandbox === 'danger-full-access' ||
    channel.mode.approval === 'never';
  return {
    name: modeDisplayName(channel.mode),
    color: channel.mode.plan === true ? 'planMode' : needsMarker ? 'warning' : 'inactiveShimmer',
  };
}

interface HeaderPart {
  readonly key: string;
  readonly text: string;
  readonly color: keyof Theme;
}

/** 标题最窄保留列数（给右侧字段裁剪预留）。 */
const MIN_TITLE_WIDTH = 12;
/** HUD 强调线左侧色段列数。 */
const ACCENT_RULE_WIDTH = 6;
const BRAND_SEGMENT = '▌ MOSS';
const BRAND_SEPARATOR = '  //  ';

/**
 * 主对话顶栏：固定两行（标题行 + HUD 强调线）。
 * 小屏/极窄返回 null；minimalUi 下不渲染。
 */
export function ShellHeader({
  channel,
  backendMode,
}: {
  readonly channel: Channel;
  readonly backendMode?: ShellBackendMode | undefined;
}): React.ReactElement | null {
  const { columns, rows } = useTerminalSize();
  if (channel.minimalUi === true || rows < 14 || columns < 28) return null;

  const inner = columns - 2;
  const rawTitle = channel.sessionTitle;
  const titleText = rawTitle === '' || rawTitle === 'MOSS' ? t('shell-new-session') : rawTitle;
  const connection = connectionStateOf(channel);
  const mode = modeStateOf(channel, backendMode);
  const modelName = channel.modelDisplay ?? channel.model;

  const rightCandidates: HeaderPart[] = [];
  rightCandidates.push({
    key: 'connection',
    text: `${connection.mark} ${t(connection.key)}`,
    color: connection.color,
  });
  if (modelName !== '') {
    rightCandidates.push({ key: 'model', text: modelName, color: 'inactiveShimmer' });
  }
  if (mode.name !== '') {
    rightCandidates.push({ key: 'mode', text: mode.name, color: mode.color });
  }
  if (channel.gitBranch !== undefined && channel.gitBranch !== '') {
    rightCandidates.push({ key: 'branch', text: channel.gitBranch, color: 'professionalBlue' });
  }

  const brandWidth = stringWidth(BRAND_SEGMENT) + stringWidth(BRAND_SEPARATOR);
  const sepWidth = stringWidth(FIELD_SEPARATOR);
  // 右侧字段按优先级纳入：连接 > 模型 > 权限 > 分支；始终给标题留 12 列。
  let rightBudget = Math.max(0, inner - brandWidth - MIN_TITLE_WIDTH - 1);
  const rightParts: HeaderPart[] = [];
  for (const part of rightCandidates) {
    const cost = stringWidth(part.text) + (rightParts.length > 0 ? sepWidth : 0);
    if (cost > rightBudget) continue;
    rightParts.push(part);
    rightBudget -= cost;
  }
  const rightWidth = rightParts.reduce(
    (sum, part, index) => sum + stringWidth(part.text) + (index > 0 ? sepWidth : 0),
    0,
  );
  const titleBudget = Math.max(0, inner - brandWidth - rightWidth - (rightWidth > 0 ? 1 : 0));
  const title = truncateWidth(titleText, titleBudget);
  const gap = Math.max(0, inner - brandWidth - stringWidth(title) - rightWidth);

  return (
    <Box flexDirection="column" width={columns} flexShrink={0}>
      <Box paddingX={1} width={columns} flexShrink={0}>
        <Text wrap="truncate-end">
          <Text color="accent" bold>
            {BRAND_SEGMENT}
          </Text>
          <Text color="subtle">{BRAND_SEPARATOR}</Text>
          <Text color="text" bold>
            {title}
          </Text>
          {gap > 0 ? <Text>{' '.repeat(gap)}</Text> : null}
          {rightParts.map((part, index) => (
            <React.Fragment key={part.key}>
              {index > 0 ? <Text color="subtle">{FIELD_SEPARATOR}</Text> : null}
              <Text color={part.color}>{part.text}</Text>
            </React.Fragment>
          ))}
        </Text>
      </Box>
      <Box paddingX={1} width={columns} flexShrink={0}>
        <Text wrap="truncate-end">
          <Text color="accent">{'─'.repeat(Math.min(ACCENT_RULE_WIDTH, inner))}</Text>
          <Text color="subtle">{'─'.repeat(Math.max(0, inner - ACCENT_RULE_WIDTH))}</Text>
        </Text>
      </Box>
    </Box>
  );
}
