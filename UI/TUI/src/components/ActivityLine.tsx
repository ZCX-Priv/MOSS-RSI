// UI/TUI/src/components/ActivityLine.tsx
import React from 'react';

import type { ContextOccupancy } from '../view/contracts/channel-view';
import { t } from '../i18n';
import type { ActivityView } from '../view/activity-store';
import { getTheme } from '../theme';
import { Text, useAnimationFrame } from '../ui';
import { resolvePreset } from './activity-frames';
import { useTheme } from './design-system/ThemeProvider';
import { BRAND, FLASH, ICE, sweep } from './shimmer';
import { parseRGB } from './spinner/spinner-utils';

/**
 * 来自通道单一占用率读数的上下文压力百分比（0–100）
 * （见 `view/context-occupancy.ts`），未知时为 undefined ——
 * 由工作活动行的 spinner 行和状态行位置共享
 * （琥珀色 ≥ 80%，红色 ≥ 95%）。
 */
export function contextPressurePct(occupancy: ContextOccupancy | undefined): number | undefined {
  if (
    occupancy === undefined ||
    occupancy.contextWindow === undefined ||
    occupancy.contextWindow <= 0
  ) {
    return undefined;
  }
  return Math.round((occupancy.usedTokens / occupancy.contextWindow) * 100);
}

/**
 * 工作活动行，可渲染在旋转加载指示器槽位（
 * 轮次运行时——与随机动词加载动画并列），或状态栏上
 * （空闲后显示为轮次摘要卡片）。动画
 * 指示帧、冰蓝色微光扫过该行、琥珀色/红色
 * `⚠ ctx N%` 压力前缀，以及用于加载动画位置的尾部 token
 * 后缀。完成摘要则以品牌雾蓝色静态渲染。
 */
/** 该行渲染的字段，来自工作活动插件的投影。 */
export interface ActivityLineValue {
  readonly phase: ActivityView['phase'];
  readonly line: string;
}

export function ActivityLine({
  activity,
  activityFrames,
  warnPct,
  warnDanger,
  suffix,
}: {
  activity: ActivityLineValue;
  activityFrames: string | undefined;
  warnPct?: number;
  warnDanger?: boolean;
  suffix?: string;
}): React.ReactNode {
  // 60ms 帧：shimmer 扫光每帧前进一列（是
  // 移植的 200ms 节奏 —— 缓慢爬行读起来像卡顿）。
  const [, time] = useAnimationFrame(60);
  const [themeName] = useTheme();
  const theme = getTheme(themeName);
  const preset = React.useMemo(() => resolvePreset(activityFrames), [activityFrames]);
  const frameIndex = Math.floor(time / preset.intervalMs) % preset.frames.length;
  const frame = preset.frames[frameIndex] ?? '|';
  const color = activity.phase === 'done' || activity.phase === 'tool' ? 'accent' : 'activity';
  const baseRGB =
    activity.phase === 'tool'
      ? (parseRGB(theme.accent) ?? BRAND)
      : (parseRGB(theme.activity) ?? ICE);

  return (
    <Text wrap="truncate">
      {activity.phase !== 'done' && <Text color={color}>{frame} </Text>}
      {warnPct !== undefined && warnPct >= 80 && (
        <Text color={warnDanger ? 'error' : 'warning'}>
          {t('activity-ctx-warn')}
          {warnPct}% |{' '}
        </Text>
      )}
      {activity.phase === 'done' ? (
        <Text color={color}>{activity.line}</Text>
      ) : (
        <Text>{sweep(activity.line, time, baseRGB, FLASH, 60)}</Text>
      )}
      {suffix !== undefined && <Text dimColor>{suffix}</Text>}
    </Text>
  );
}
