// UI/TUI/src/components/EffortSlider.tsx
import React from 'react';

import { t } from '../i18n';
import { Box, Text } from '../ui';
import type { EffortOption } from '../view/runtime';
import { HintLine } from './design-system/HintLine';
import { Pane } from './design-system/Pane';

/**
 * 推理强度滑块（`/effort`）：一行实时路由的
 * 适配器拥有层级，按适配器顺序排列，←/→ 移动焦点（每次移动
 * 立即通过 `channel.setEffort` 应用——滑块本身就是控件；Enter
 * 或 Esc 只是关闭它）。当前层级带 `✓`；聚焦层级的
 * 描述渲染在行下方。
 */
export function EffortSlider({
  options,
  focusIndex,
  currentId,
  levelsFallback = false,
  onPick,
}: {
  options: readonly EffortOption[];
  focusIndex: number;
  currentId: string | undefined;
  /** 当该阶梯是 CLI 标准兼容选项（模型行
   *  未声明自己的层级）时为 true：说明文字会指出这一点——
   *  无论哪种情况，级别都像模型自己的列表一样应用。 */
  levelsFallback?: boolean;
  /** 鼠标选择（全屏）：点击某档 = 移到那里并实时应用——
   *  与 ←/→ 键语义相同（滑块本身就是控件）。 */
  onPick?: (index: number) => void;
}): React.ReactNode {
  const focused = options[focusIndex];
  return (
    <Pane color="permission">
      <Box flexDirection="column">
        <Box marginBottom={1}>
          <Text color="remember" bold>
            {t('picker-title-effort')}
          </Text>
        </Box>
        <Box flexDirection="row">
          {options.map((option, index) => (
            <React.Fragment key={option.id}>
              {index > 0 ? <Text dimColor> ── </Text> : null}
              <Box
                onClick={onPick ? () => onPick(index) : undefined}
                backgroundColor={
                  onPick !== undefined && index !== focusIndex
                    ? 'userMessageBackgroundHover'
                    : undefined
                }
              >
                <Text inverse={index === focusIndex} bold={index === focusIndex}>
                  {option.name}
                </Text>
              </Box>
              {option.id === currentId ? <Text color="remember">+</Text> : null}
            </React.Fragment>
          ))}
        </Box>
        {focused?.description !== undefined ? <Text dimColor>{focused.description}</Text> : null}
        {levelsFallback ? <Text dimColor>{t('effort-fallback-tier-note')}</Text> : null}
        <Text dimColor italic>
          <HintLine text={t('hint-adjust-done')} />
        </Text>
      </Box>
    </Pane>
  );
}
