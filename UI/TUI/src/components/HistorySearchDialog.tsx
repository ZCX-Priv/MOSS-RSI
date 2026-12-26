// UI/TUI/src/components/HistorySearchDialog.tsx
import React from 'react';

import { type HistoryEntry, historyEntryId } from '../history';
import { t } from '../i18n';
import { useTerminalFocus } from '../ink/hooks/useTerminalFocus';
import { Box, Text } from '../ui';
import { HintLine } from './design-system/HintLine';
import { ListItem } from './design-system/ListItem';
import { Pane } from './design-system/Pane';
import { listWindow } from './list-window';
import { useOverlayListRows } from './OverlayAbove';
import { SearchBox } from './SearchBox';

/**
 * ctrl+r 历史搜索对话框：permission 配色的 Pane，带粗体标题、
 * ⌕ SearchBox、以 ListItem 行呈现的过滤后历史（最新在前），
 * 以及 ↑/↓ · Enter · Esc 提示行。键盘处理位于调用方（Chat）中。
 */
export function HistorySearchDialog({
  query,
  cursorOffset,
  matches,
  focusIndex,
  onPick,
}: {
  query: string;
  cursorOffset: number;
  matches: readonly HistoryEntry[];
  focusIndex: number;
  /** 鼠标点击行（fullscreen）：上报绝对索引——Chat 用与 Enter 相同的
   *  填入/提交路径处理。 */
  onPick?: (index: number) => void;
}): React.ReactNode {
  const isTerminalFocused = useTerminalFocus();
  // 焦点窗口化按行预算：每项恒 2 行（命令 + age 描述，ListItem 保证单行
  // 截断），容器 gap={1} 项间再空 1 行。只数项数会把焦点裁出浮层（二次
  // 审查实证）。
  // 预算来自最近一层 OverlayAbove 的有效高度，减去框架行（按实际渲染数）：
  // 挂载包裹 marginTop 1 + Pane 2 + 标题 1 + gap 1 + SearchBox 3（圆角边框）
  // + gap 1 + gap 1 + 页脚 1 = 11。
  const listRows = useOverlayListRows(11);
  const { start, end } = listWindow(
    matches.map(() => 2),
    focusIndex,
    listRows,
    1,
  );
  return (
    <Pane color="permission">
      <Box flexDirection="column" gap={1}>
        <Text bold color="permission">
          {t('history-search-title')}
        </Text>
        <SearchBox
          query={query}
          cursorOffset={cursorOffset}
          isFocused
          isTerminalFocused={isTerminalFocused}
          placeholder={t('history-search-placeholder')}
        />
        {matches.length === 0 ? (
          <Text dimColor>{t('history-search-empty')}</Text>
        ) : (
          matches.slice(start, end).map((entry, index) => {
            const absoluteIndex = start + index;
            return (
              <ListItem
                key={historyEntryId(entry, absoluteIndex)}
                isFocused={absoluteIndex === focusIndex}
                // SearchBox 拥有原生光标声明，而此
                // 对话框已打开 —— 结果行不得将光标停驻在
                // 自身，或 IME 预编辑落在列表行上。
                declareCursor={false}
                description={formatRelativeAge(entry.ts)}
                showScrollUp={absoluteIndex === start && start > 0}
                showScrollDown={absoluteIndex === end - 1 && end < matches.length}
                onClick={onPick ? () => onPick(absoluteIndex) : undefined}
              >
                {entry.text}
              </ListItem>
            );
          })
        )}
        <Text dimColor italic>
          <HintLine text={t('hint-history-search')} />
        </Text>
      </Box>
    </Pane>
  );
}

/** 本地化的相对时间标签，如 "now" 和 "5m ago"。 */
function formatRelativeAge(ts: number): string {
  const elapsed = Date.now() - ts;
  if (elapsed < 60_000) return t('time-now');
  if (elapsed < 3_600_000) return t('time-minutes-ago', { n: Math.floor(elapsed / 60_000) });
  if (elapsed < 86_400_000) return t('time-hours-ago', { n: Math.floor(elapsed / 3_600_000) });
  return t('time-days-ago', { n: Math.floor(elapsed / 86_400_000) });
}
