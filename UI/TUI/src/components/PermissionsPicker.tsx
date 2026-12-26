// UI/TUI/src/components/PermissionsPicker.tsx
import React from 'react';

import { t } from '../i18n';
import type { PermissionPresetOption } from '../view/runtime';
import {
  PERMISSION_PRESET_AUTO,
  permissionPresetDescription,
  permissionPresetLabel,
} from '../permission-preset-labels';
import { Box, Text } from '../ui';
import { HintLine } from './design-system/HintLine';
import { Pane } from './design-system/Pane';
import { Select } from './Select';

/**
 * `/permission` 沙箱预设选择器。命令本身由 MOSS 侧注册
 * （moss-sandbox-policy / moss-base permission-presets 行）；
 * 裸 `/permission` 打开此选择器，Enter 会通过与手动输入参数
 * 相同的外部命令路径分派 `/permission <preset>`。名册来自
 * 适配器快照，因此宿主插件无需改动 UI 即可贡献额外的
 * 预设标识。
 *
 * MOSS 的实验性 `auto` 预设标记为 EXP，首次选择它时会显示
 * 会话级风险确认（`confirming`）；按键由 Chat 拥有。
 */
export function PermissionsPicker({
  options,
  focusIndex,
  currentValue,
  cwd,
  confirming = false,
  onPick,
  onConfirm,
  onCancelConfirm,
}: {
  options: readonly PermissionPresetOption[];
  focusIndex: number;
  currentValue: string | undefined;
  cwd: string;
  /** 显示 Auto review 风险确认，而不是列表。 */
  confirming?: boolean;
  /** 鼠标选择（全屏）：点击行的绝对索引（Chat 使用
   *  与键盘 Enter 相同的代码路径应用）。 */
  onPick?: (index: number) => void;
  /** 风险确认上的鼠标确认/返回（全屏）；
   *  键盘路径在 Chat 中保持 Enter / Esc。 */
  onConfirm?: () => void;
  onCancelConfirm?: () => void;
}): React.ReactNode {
  if (confirming) return <AutoReviewConfirm onConfirm={onConfirm} onCancel={onCancelConfirm} />;
  return (
    <Pane color="permission">
      <Box flexDirection="column">
        <Box marginBottom={1}>
          <Text color="remember" bold>
            {t('permission-picker-title')}
          </Text>
        </Box>
        <Select
          options={options.map((option) => ({
            value: option.value,
            label:
              option.value === PERMISSION_PRESET_AUTO ? (
                <>
                  {permissionPresetLabel(option)}{' '}
                  <Text color="warning">{t('permission-preset-exp-tag')}</Text>
                </>
              ) : (
                permissionPresetLabel(option)
              ),
            description: permissionPresetDescription(option),
          }))}
          focusIndex={focusIndex}
          selectedValue={currentValue}
          onPick={onPick ? (index) => onPick(index) : undefined}
        />
        <Text dimColor italic>
          <HintLine text={t('hint-confirm-exit')} />
        </Text>
        <Text dimColor>{t('permission-root-hint', { cwd })}</Text>
      </Box>
    </Pane>
  );
}

const AUTO_CONFIRM_POINTS = [
  'permission-auto-confirm-session',
  'permission-auto-confirm-sandbox',
  'permission-auto-confirm-cost',
  'permission-auto-confirm-risk',
] as const;

function AutoReviewConfirm({
  onConfirm,
  onCancel,
}: {
  onConfirm?: () => void;
  onCancel?: () => void;
}): React.ReactNode {
  return (
    <Pane color="permission">
      <Box flexDirection="column">
        <Box marginBottom={1}>
          <Text color="warning" bold>
            {t('permission-auto-confirm-title')}
          </Text>
        </Box>
        {AUTO_CONFIRM_POINTS.map((key) => (
          // 项目符号列 + 收缩主体：换行后的行悬挂在文本下方。
          <Box key={key}>
            <Text>| </Text>
            <Box flexShrink={1}>
              <Text>{t(key)}</Text>
            </Box>
          </Box>
        ))}
        {onConfirm !== undefined && onCancel !== undefined && (
          <Box marginTop={1}>
            <Select
              options={[
                { value: 'enable', label: t('permission-auto-confirm-enable') },
                { value: 'back', label: t('permission-auto-confirm-back') },
              ]}
              focusIndex={0}
              selectedValue={undefined}
              onPick={(index) => (index === 0 ? onConfirm() : onCancel())}
            />
          </Box>
        )}
      </Box>
      <Text dimColor italic>
        <HintLine text={t('permission-auto-confirm-actions')} />
      </Text>
    </Pane>
  );
}
