// UI/TUI/src/components/RewindPicker.tsx
import React from 'react';

import { t } from '../i18n';
import { Box, Text } from '../ui';
import type { TuiRewindMode } from '../view/extension-events';
import type { ChatRow } from '../view/runtime';
import { HintLine } from './design-system/HintLine';
import { ListItem } from './design-system/ListItem';
import { Pane } from './design-system/Pane';
import { listWindow } from './list-window';
import { useOverlayListRows } from './OverlayAbove';

/**
 * 双击 Esc 回退选择器（连按两次 Esc 将所选消息和/或
 * 对话回退到之前的时间点：按最新优先列出用户过去的消息；
 * 选中一条并确认后，将对话回退到该时间点
 * （该消息回到输入框中供重新编辑）。
 *
 * 确认面板有两种形态：普通形态（Enter 回退），以及——
 * 当插件为 tui/rewind-prompt 决策提供了额外模式时——
 * 一个选项列表，其第 0 项始终是内置的仅回退对话，
 * 之后是插件的模式（例如 "also restore files"）。
 */
export function RewindPicker({
  rows,
  focusIndex,
  confirmRow,
  modes = null,
  modeIndex = 0,
  busy = false,
  onPickRow,
  onConfirm,
  onPickMode,
}: {
  rows: readonly ChatRow[];
  focusIndex: number;
  confirmRow: ChatRow | null;
  /** 插件提供的回退模式（tui/rewind-prompt）；null = 普通确认。 */
  modes?: readonly TuiRewindMode[] | null;
  /** 模式列表中聚焦的选项（0 = 仅对话）。 */
  modeIndex?: number;
  /** 插件决策进行中时为 true。 */
  busy?: boolean;
  /**
   * 在列表行上鼠标选择（全屏）：仅设置焦点——回退是
   * 高风险的不可见确认操作，因此进入确认状态
   * 仍需显式键盘 Enter。
   */
  onPickRow?: (index: number) => void;
  /** 鼠标点击普通确认行：直接执行回退——
   *  确认面板本身就是显式确认层。 */
  onConfirm?: () => void;
  /** 在模式列表选项上的鼠标选择：直接执行该模式。 */
  onPickMode?: (index: number) => void;
}): React.ReactNode {
  // 两个列表的行预算都来自最近一层 OverlayAbove 的有效高度（已钳到输入簇
  // 上方的真实空间，#493/#698）。hook 不进条件分支：无论当前画的是模式列
  // 表、纯确认页还是消息列表，调用顺序都一致。框架行按实际渲染数：
  // 模式列表：挂载包裹 marginTop 1 + Pane 2 + 标题/预览同一行 1 + marginBottom 1
  //   + 页脚 1 = 6（rowCosts 只算选项行，首项是带描述的"仅对话"选项）；
  // 消息列表：挂载包裹 marginTop 1 + Pane 2 + 标题+副标题 2 + marginBottom 1
  //   + 页脚 1 = 7，插件决策在途时再多一行「等待插件」状态行（busy）。
  const modeListRows = useOverlayListRows(6);
  const listRows = useOverlayListRows(confirmRow === null && busy ? 8 : 7);
  if (confirmRow !== null) {
    if (modes !== null) {
      // 插件模式：带描述的选择列表（每个额外一行
      // 描述），像下方的消息列表一样窗口化。
      const rowCosts = [2, ...modes.map((mode) => (mode.description === undefined ? 1 : 2))];
      const { start, end } = listWindow(rowCosts, modeIndex, modeListRows);
      const options: readonly { key: string; label: string; description?: string }[] = [
        {
          key: 'conversation',
          label: t('rewind-mode-default'),
          description: t('rewind-confirm-desc'),
        },
        ...modes.map((mode) => ({
          key: mode.id,
          label: mode.label,
          ...(mode.description === undefined ? {} : { description: mode.description }),
        })),
      ];
      return (
        <Pane color="permission">
          <Box flexDirection="column">
            <Box marginBottom={1}>
              <Text color="remember" bold>
                {t('rewind-confirm-title')}
              </Text>
              <Text dimColor>{preview(confirmRow.text)}</Text>
            </Box>
            {options.slice(start, end).map((option, index) => {
              const absoluteIndex = start + index;
              return (
                <ListItem
                  key={option.key}
                  isFocused={absoluteIndex === modeIndex}
                  description={option.description}
                  showScrollUp={absoluteIndex === start && start > 0}
                  showScrollDown={absoluteIndex === end - 1 && end < options.length}
                  onClick={onPickMode === undefined ? undefined : () => onPickMode(absoluteIndex)}
                >
                  {option.label}
                </ListItem>
              );
            })}
          </Box>
          <Text dimColor italic>
            <HintLine text={t('hint-select-exit')} />
          </Text>
        </Pane>
      );
    }
    return (
      <Pane color="permission">
        <Box flexDirection="column">
          <Box marginBottom={1}>
            <Text color="remember" bold>
              {t('rewind-confirm-title')}
            </Text>
          </Box>
          <ListItem isFocused={false} description={t('rewind-confirm-desc')} onClick={onConfirm}>
            {preview(confirmRow.text)}
          </ListItem>
          <Text dimColor italic>
            <HintLine text={t('hint-rewind-back')} />
          </Text>
        </Box>
      </Pane>
    );
  }

  // 焦点窗口化按行预算：首项带 'last message' 描述占 2 行、其余 1 行
  //（ListItem 保证单行截断）。rewind 是不可见确认的高危操作，焦点必须
  // 始终在屏。
  const { start, end } = listWindow(
    rows.map((_, i) => (i === 0 ? 2 : 1)),
    focusIndex,
    listRows,
  );
  return (
    <Pane color="permission">
      <Box flexDirection="column">
        <Box marginBottom={1} flexDirection="column">
          <Text color="remember" bold>
            {t('rewind-title')}
          </Text>
          <Text dimColor>{t('rewind-subtitle')}</Text>
        </Box>
        {rows.length === 0 ? (
          <ListItem isFocused={false}>{t('rewind-empty')}</ListItem>
        ) : (
          rows.slice(start, end).map((row, index) => {
            const absoluteIndex = start + index;
            return (
              <ListItem
                key={row.id}
                isFocused={absoluteIndex === focusIndex}
                description={absoluteIndex === 0 ? t('rewind-last-message') : undefined}
                showScrollUp={absoluteIndex === start && start > 0}
                showScrollDown={absoluteIndex === end - 1 && end < rows.length}
                onClick={
                  onPickRow !== undefined && !busy ? () => onPickRow(absoluteIndex) : undefined
                }
              >
                {preview(row.text)}
              </ListItem>
            );
          })
        )}
        {busy && <Text dimColor>{t('rewind-waiting-plugins')}</Text>}
      </Box>
      <Text dimColor italic>
        <HintLine text={t('hint-select-exit')} />
      </Text>
    </Pane>
  );
}

/** 消息的单行预览（换行压平并限制长度）。 */
function preview(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length <= 80 ? flat : `${flat.slice(0, 80)}...`;
}
