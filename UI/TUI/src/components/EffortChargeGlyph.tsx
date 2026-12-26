// UI/TUI/src/components/EffortChargeGlyph.tsx
/**
 * EffortChargeGlyph — 输入提示前缀 `❯ ` 的最高档强调与充能。
 *
 * 思考强度处于当前路线最高档期间，前缀换为点火强调色（加粗，与点焰波
 * 共用主题 ignition——同一瞬间前缀与波同色）；切到最高档的瞬间做一次
 * 150ms「充能」渐变（accentRamp 的暗端 → 全值）。冷启动已在最高档时
 * 不充能（充能只属于切换瞬间），离开最高档恢复原样的 dim 行为。
 *
 * 触发判定在渲染期做（React 官方的「props 变化即调整 state」模式，
 * 与 EffortInputBorder 同一模式）——放 effect 会晚一帧，effort 变化
 * 的首帧以全亮闪现、下一帧才跌回暗端重来。充能只动颜色，glyph 恒为
 * `❯ `，SGR-only 规则天然成立。
 *
 * 时钟复用 Ink core 共享时钟，且只在充能未满的那 150ms 内订阅；稳态
 * 零定时器、零重渲染，前缀色取记忆化常量。
 */
import React, { useContext, useEffect, useReducer, useState } from 'react';

import { ClockContext } from '../ink/components/ClockContext';
import { POINTER } from '../terminal-utils/figures';
import { accentRamp, ignitionColors } from '../trajectory/effort-ignition';
import { rgbString } from '../trajectory/motion';
import { Text, useTheme } from '../ui';
import { interpolateColor } from './spinner/spinner-utils';

/** 充能时长（ms）。 */
const CHARGE_MS = 150;

export function EffortChargeGlyph({
  effort,
  levels,
  working,
}: {
  /** 当前思考强度档 id；`undefined` 表示路线未声明。 */
  effort: string | undefined;
  /** 当前路线的档位表（低→高，末位为最高档）。 */
  levels: readonly string[] | undefined;
  /** 模型工作中时前缀照旧压暗（既有语义）。 */
  working: boolean;
}): React.ReactNode {
  const clock = useContext(ClockContext);
  const [themeName] = useTheme();
  const [chargeStartedAt, setChargeStartedAt] = useState<number | null>(null);
  const [prevEffort, setPrevEffort] = useState(effort);
  const [, forceRender] = useReducer((tick: number) => tick + 1, 0);

  const topActive =
    effort !== undefined &&
    levels !== undefined &&
    levels.length > 1 &&
    effort === levels[levels.length - 1];

  // 渲染期触发（与 EffortInputBorder 相同模式）：从
  // 现有层级切换到顶层会立即开始充能，而不是延后一个
  // 之后——新 effort 的第一帧绝不能闪成完全点亮状态。
  // 冷挂载直接进入稳态；在没有共享时钟的情况下
  // （无头嵌入）也不会有充能动画——永远不会有帧到来。
  if (effort !== prevEffort) {
    setPrevEffort(effort);
    if (topActive && clock !== null) {
      setChargeStartedAt(clock.now());
    }
  }

  // 只有 150ms 充能窗口订阅共享时钟；稳态
  // 状态没有定时器且零重渲染。
  const chargeElapsed =
    chargeStartedAt === null
      ? Infinity
      : // 在零处钳制：共享时钟可能返回陈旧的 tickTime，对于
        // 从暂停唤醒后一帧。
        Math.max(0, (clock?.now() ?? Date.now()) - chargeStartedAt);
  const charging = chargeElapsed < CHARGE_MS;
  useEffect(() => {
    if (!charging || clock === null) return;
    return clock.subscribe(() => forceRender(), /* keepAlive */ true);
  }, [charging, clock]);

  if (!topActive) return <Text dimColor={working}>{POINTER} </Text>;
  const ramp = accentRamp(ignitionColors(themeName));
  if (!charging) {
    // 稳态在每次渲染时重新推导（两次分配 + 一次混合
    // 每次按键——可忽略）而不是缓存：缓存的颜色会
    // 在浅色/深色主题切换时会过期，而档位保持活动。
    const color = rgbString(ramp.full);
    return (
      <Text bold color={color} dimColor={working}>
        {POINTER}{' '}
      </Text>
    );
  }
  const charge = Math.min(1, chargeElapsed / CHARGE_MS);
  return (
    <Text bold color={rgbString(interpolateColor(ramp.dim, ramp.full, charge))} dimColor={working}>
      {POINTER}{' '}
    </Text>
  );
}
