// UI/TUI/src/components/ModelPicker.tsx
import React from 'react';

import { t } from '../i18n';
import { useDeclaredCursor, useNativeCursor } from '../ink/hooks/useDeclaredCursor';
import { stringWidth } from '../ink/string-width';
import { truncateToWidth } from '../ink/truncate-to-width';
import type { ModelGroupRow } from '../model-groups';
import { RECENTS_GROUP_PROVIDER } from '../model-groups';
import type { ModelCursorZone } from '../screens/chat/useModelPicker';
import { Box, Text, useTerminalSize } from '../ui';
import type { EffortOption, LlmModelInfo } from '../view/contracts/channel-view';
import { HintLine } from './design-system/HintLine';
import { ListItem } from './design-system/ListItem';
import { Pane } from './design-system/Pane';
import { listWindow } from './list-window';
import { useOverlayListRows } from './OverlayAbove';

/**
 * 可选的 provider 标签页、窗口化模型列表，以及聚焦模型的 effort 草稿。
 *
 * 原生插入符停在用户最后触碰的区域
 * （`cursorZone`）：provider 条、聚焦的模型行或 effort
 * 条。带光标动画或拖尾效果的终端随后会让
 * 插入符从一个区域滑到下一个区域。静态渲染保留绘制的高亮
 * （反显标签、❯ 指针）作为回退。
 */
export function ModelPicker({
  groups,
  provider,
  models,
  focusIndex,
  currentModel,
  loading,
  efforts,
  effortId,
  effortsLoading,
  effortError,
  levelsFallback,
  cursorZone = 'model',
  onProvider,
  onFocus,
  onEffort,
  onMove,
  onConfirm,
  onCancel,
}: {
  groups: readonly ModelGroupRow[];
  provider: string;
  models: readonly LlmModelInfo[];
  focusIndex: number;
  currentModel: string;
  loading: boolean;
  efforts: readonly EffortOption[];
  effortId: string | undefined;
  effortsLoading: boolean;
  effortError: boolean;
  levelsFallback: boolean;
  /** 拥有原生插入符的区域；缺失时回退到模型列表。 */
  cursorZone?: ModelCursorZone;
  onProvider(provider: string): void;
  onFocus(index: number): void;
  onEffort(index: number): void;
  onMove(delta: 1 | -1): void;
  onConfirm(): void;
  onCancel(): void;
}): React.ReactNode {
  const { columns } = useTerminalSize();
  const width = Math.max(1, columns - 4); // Pane 的水平内边距。
  const availableRows = useOverlayListRows(0);
  const showProviders = groups.length > 0;
  const shortcuts = [
    ...(showProviders ? [{ text: t('hint-model-provider'), onPick: undefined }] : []),
    { text: t('hint-model-navigation'), onPick: undefined },
    { text: t('hint-model-select'), onPick: onConfirm },
    { text: t('hint-model-cancel'), onPick: onCancel },
  ];
  const shortcutRows: (typeof shortcuts)[] = [];
  let usedWidth = 0;
  for (const shortcut of shortcuts) {
    const cellWidth = stringWidth(shortcut.text.replaceAll('**', ''));
    if (shortcutRows.length === 0 || usedWidth + 3 + cellWidth > width) {
      shortcutRows.push([shortcut]);
      usedWidth = cellWidth;
    } else {
      shortcutRows.at(-1)!.push(shortcut);
      usedWidth += 3 + cellWidth;
    }
  }
  const frameRows = showProviders ? 7 : 6;
  const gaps = showProviders ? 3 : 2;
  const compact = availableRows < frameRows + shortcutRows.length + gaps + 3;
  const showHeaderHints = availableRows >= frameRows + shortcutRows.length + 2;
  const description =
    efforts.find((effort) => effort.id === effortId)?.description ??
    (levelsFallback ? t('effort-fallback-tier-note') : undefined);
  const showDescription = !compact && description !== undefined;
  const showEfforts = availableRows >= 3;
  // 窗格 2 + 标题 1 + 可选标签 1 + 力度 2 + 包装边距 1，
  // 加上宽度感知的标题、分区间隔和可选描述。
  // 短锚点只显示聚焦的名称，位于 effort 和操作之前。
  // 只剩两行时也省略 effort；只有装饰性标题可以被裁剪。
  const listRows = Math.max(
    1,
    availableRows -
      (showHeaderHints
        ? frameRows + shortcutRows.length + (compact ? 0 : gaps) + (showDescription ? 1 : 0)
        : frameRows - (showEfforts ? 0 : 1)),
  );
  const showModelDescriptions = listRows >= 2;
  const modelHeights = models.map((model) => (showModelDescriptions && model.description ? 2 : 1));
  const { start, end } = listWindow(modelHeights, focusIndex, listRows);
  const providerFocus = groups.findIndex((group) => group.provider === provider);
  const effortFocus = efforts.findIndex((effort) => effort.id === effortId);
  const showEffortTabs = showEfforts && !effortsLoading && !effortError && efforts.length > 0;
  // 没有 header 提示时，覆盖层会从顶部裁剪。已挂载的 provider
  // 仅当模型列表、努力级别行和页脚留出空间时，条带才可见。
  const rowsBelowProviders =
    Math.max(
      1,
      modelHeights.slice(start, end).reduce((sum, rows) => sum + rows, 0),
    ) +
    (showEfforts ? 1 : 0) +
    1;
  const providerVisible = showHeaderHints || availableRows > rowsBelowProviders;
  // 光标跟随最后触碰的区域，但仅当该区域
  // 渲染有聚焦单元格时；否则它停在模型列表上，以便它
  // 绝不能停在任何地方之外（那会读作光标消失）。
  const caretZone: ModelCursorZone =
    cursorZone === 'provider' && showProviders && providerVisible && providerFocus >= 0
      ? 'provider'
      : cursorZone === 'effort' && showEffortTabs && effortFocus >= 0
        ? 'effort'
        : 'model';
  const shortcutBar = (
    <Box flexDirection="column">
      {(showHeaderHints ? shortcutRows : [shortcuts.slice(-2)]).map((row, rowIndex) => (
        <Box key={rowIndex} height={1} flexShrink={0} overflow="hidden" gap={1}>
          {row.map((shortcut, index) => (
            <React.Fragment key={shortcut.text}>
              {index > 0 ? <Text dimColor>|</Text> : null}
              <Box
                flexShrink={0}
                maxWidth={width}
                onClick={
                  shortcut.onPick
                    ? (event) => {
                        event.stopImmediatePropagation();
                        shortcut.onPick!();
                      }
                    : undefined
                }
              >
                <Text dimColor wrap="truncate">
                  <HintLine text={shortcut.text} />
                </Text>
              </Box>
            </React.Fragment>
          ))}
        </Box>
      ))}
    </Box>
  );
  return (
    <Box flexDirection="column">
      <Pane color="permission">
        <Text color="remember" bold wrap="truncate">
          {t('picker-title-model')}
        </Text>
        {showHeaderHints ? shortcutBar : null}
        {showProviders ? (
          <Box marginTop={compact ? 0 : 1} marginBottom={compact ? 0 : 1}>
            <PickerTabs
              labels={groups.map((group) =>
                group.provider === RECENTS_GROUP_PROVIDER ? t('picker-group-recent') : group.label,
              )}
              focusIndex={providerFocus}
              width={width}
              cursor={caretZone === 'provider'}
              onPick={(index) => onProvider(groups[index]!.provider)}
            />
          </Box>
        ) : null}
        <Box
          flexDirection="column"
          marginTop={!showProviders && !compact ? 1 : 0}
          onWheel={(event) => {
            event.stopImmediatePropagation();
            if (event.deltaY !== 0) onMove(event.deltaY < 0 ? -1 : 1);
          }}
        >
          {models.length === 0 ? (
            <Text dimColor wrap="truncate">
              {t(
                loading
                  ? 'model-loading'
                  : provider === RECENTS_GROUP_PROVIDER
                    ? 'picker-recents-empty'
                    : 'picker-models-empty',
              )}
            </Text>
          ) : (
            models.slice(start, end).map((model, index) => {
              const absoluteIndex = start + index;
              return (
                <ListItem
                  key={`${model.provider}/${model.id}`}
                  isFocused={absoluteIndex === focusIndex}
                  isSelected={`${model.provider}/${model.id}` === currentModel}
                  description={showModelDescriptions ? model.description : undefined}
                  showScrollUp={absoluteIndex === start && start > 0}
                  showScrollDown={absoluteIndex === end - 1 && end < models.length}
                  declareCursor={caretZone === 'model'}
                  nativeCursor
                  onClick={(event) => {
                    event.stopImmediatePropagation();
                    onFocus(absoluteIndex);
                  }}
                >
                  {provider === RECENTS_GROUP_PROVIDER
                    ? `${model.provider} / ${model.name}`
                    : model.name}
                </ListItem>
              );
            })
          )}
        </Box>
        {showEfforts ? (
          <Box marginTop={compact ? 0 : 1} flexDirection={showHeaderHints ? 'column' : 'row'}>
            <Box height={1} flexShrink={0} overflow="hidden">
              <Text color="remember" bold>
                {t('picker-title-effort')}
                {showHeaderHints ? '' : '  '}
              </Text>
              {showHeaderHints && !effortsLoading && !effortError && efforts.length > 1 ? (
                <Text dimColor>
                  {'  '}
                  <HintLine text={t('hint-model-effort')} />
                </Text>
              ) : null}
            </Box>
            <Box height={1} flexShrink={0} overflow="hidden">
              {effortsLoading || effortError || efforts.length === 0 ? (
                <Text dimColor wrap="truncate">
                  {models.length === 0
                    ? '-'
                    : t(
                        effortsLoading
                          ? 'picker-effort-loading'
                          : effortError
                            ? 'picker-effort-error'
                            : 'picker-effort-unavailable',
                      )}
                </Text>
              ) : (
                <>
                  {effortId === undefined ? (
                    <Text color="text">
                      {t('picker-effort-default')}
                      {'  '}
                    </Text>
                  ) : null}
                  <PickerTabs
                    labels={efforts.map((effort) => effort.name)}
                    focusIndex={effortFocus}
                    width={Math.max(
                      1,
                      width -
                        (showHeaderHints ? 0 : stringWidth(t('picker-title-effort')) + 2) -
                        (effortId === undefined ? stringWidth(t('picker-effort-default')) + 2 : 0),
                    )}
                    muted={false}
                    cursor={caretZone === 'effort'}
                    onPick={onEffort}
                    onConfirm={onConfirm}
                  />
                </>
              )}
            </Box>
          </Box>
        ) : null}
        {showDescription ? (
          <Text dimColor wrap="truncate">
            {description!.replace(/[\r\n]+/g, ' ')}
          </Text>
        ) : null}
        {!showHeaderHints ? shortcutBar : null}
      </Pane>
    </Box>
  );
}

/** 当 provider 或 effort 条超出其宽度时，保持活动单元格可见。 */
function PickerTabs({
  labels,
  focusIndex,
  width,
  muted = true,
  cursor = false,
  onPick,
  onConfirm,
}: {
  labels: readonly string[];
  focusIndex: number;
  width: number;
  muted?: boolean;
  /** 该条带持有原生光标——其区域是最后使用的区域。 */
  cursor?: boolean;
  onPick(index: number): void;
  /** 确认被点击的标签；溢出箭头仅用于导航。 */
  onConfirm?(): void;
}): React.ReactNode {
  const singleLines = labels.map((label) => label.replace(/[\r\n]+/g, ' '));
  const allFit =
    singleLines.reduce((sum, label) => sum + stringWidth(label) + 2, 0) +
      Math.max(0, labels.length - 1) <=
    width;
  const cells = allFit
    ? singleLines
    : singleLines.map((singleLine) => {
        const limit = Math.max(1, width - 6);
        return stringWidth(singleLine) > limit
          ? `${truncateToWidth(singleLine, limit - 3)}...`
          : singleLine;
      });
  const { start, end } = allFit
    ? { start: 0, end: cells.length }
    : listWindow(
        cells.map((label) => stringWidth(label) + 2),
        Math.max(0, focusIndex),
        Math.max(1, width - 4),
        1,
      );
  return (
    <Box height={1} flexShrink={0} overflow="hidden" gap={1}>
      {start > 0 ? (
        <Box
          onClick={(event) => {
            event.stopImmediatePropagation();
            onPick(start - 1);
          }}
        >
          <Text dimColor>{'<'}</Text>
        </Box>
      ) : null}
      {cells.slice(start, end).map((label, index) => (
        <PickerTab
          key={start + index}
          label={label}
          isFocused={start + index === focusIndex}
          muted={muted}
          cursor={cursor}
          onPick={() => {
            onPick(start + index);
            onConfirm?.();
          }}
        />
      ))}
      {end < cells.length ? (
        <Box
          onClick={(event) => {
            event.stopImmediatePropagation();
            onPick(end);
          }}
        >
          <Text dimColor>{'>'}</Text>
        </Box>
      ) : null}
    </Box>
  );
}

/**
 * 一个标签单元格。当焦点标签的条带拥有原生光标时，
 * 由它声明光标（终端会在提供方/级别之间为光标做动画）；条带属于
 * 结构性焦点，因此其原生光标静止 500 ms 后隐藏。
 * 无论哪种情况，反色块都保持绘制，使静态渲染仍保留
 * 焦点标记。
 */
function PickerTab({
  label,
  isFocused,
  muted,
  cursor,
  onPick,
}: {
  label: string;
  isFocused: boolean;
  muted: boolean;
  cursor: boolean;
  onPick(): void;
}): React.ReactNode {
  const nativeCursor = useNativeCursor();
  const cursorRef = useDeclaredCursor({
    line: 0,
    column: 0,
    active: isFocused && cursor,
    visible: nativeCursor,
    hideOnIdle: true,
  });
  return (
    <Box
      ref={cursorRef}
      flexShrink={0}
      onClick={(event) => {
        event.stopImmediatePropagation();
        onPick();
      }}
    >
      <Text
        color={isFocused ? 'remember' : muted ? undefined : 'text'}
        inverse={isFocused}
        bold={isFocused}
        dimColor={muted && !isFocused}
      >
        {` ${label} `}
      </Text>
    </Box>
  );
}
