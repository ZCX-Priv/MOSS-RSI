// UI/TUI/src/components/side-panel/FileChangesPanel.tsx
// 侧栏「文件变更」面板（对齐 WebUI 右侧栏 changes 标签 = FileChangesPanel）：
// 展示本会话的净文件变更与内联 diff；文件变更事件触发防抖刷新。
import React from 'react';

import { t } from '../../i18n';
import type { WheelEvent } from '../../ink/events/wheel-event';
import { truncateWidth } from '../../sessions/format';
import { Box, Text } from '../../ui';
import type { PanelFileChange } from '../../view/contracts/channel-panels';
import { useSidePanelChannel } from './SidePanelRuntimeContext';
import type { PanelProps } from './types';
import { usePanelInput } from './usePanelInput';

/** 单个文件最多展示的 diff 行数（防超大 diff 拖垮渲染）。 */
const MAX_DIFF_LINES = 400;

/** 把绝对路径缩成相对工作目录的显示形式。 */
function relativePath(path: string, root: string): string {
  const normalize = (value: string): string => value.replace(/\\/g, '/').replace(/\/+$/, '');
  const target = normalize(path);
  const base = normalize(root);
  if (base === '') return path;
  if (target.toLowerCase().startsWith(`${base.toLowerCase()}/`)) {
    return path.replace(/\\/g, '/').slice(base.length + 1);
  }
  return path;
}

/** 操作符与颜色。 */
function operationMark(operation: PanelFileChange['operation']): {
  readonly glyph: string;
  readonly color: 'success' | 'warning' | 'error' | 'professionalBlue';
} {
  if (operation === 'create') return { glyph: '+', color: 'success' };
  if (operation === 'delete') return { glyph: '-', color: 'error' };
  if (operation === 'move') return { glyph: '>', color: 'professionalBlue' };
  return { glyph: '~', color: 'warning' };
}

/** diff 行着色。 */
function diffColor(line: string): 'success' | 'error' | 'accent' | 'inactive' | undefined {
  if (line.startsWith('@@')) return 'accent';
  if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff '))
    return 'inactive';
  if (line.startsWith('+')) return 'success';
  if (line.startsWith('-')) return 'error';
  return undefined;
}

type DisplayRow =
  | { readonly kind: 'file'; readonly file: PanelFileChange; readonly index: number }
  | { readonly kind: 'diff'; readonly line: string; readonly color: ReturnType<typeof diffColor> };

export function FileChangesPanel({ width, height, focused, visible }: PanelProps): React.ReactNode {
  const channel = useSidePanelChannel();
  const panelData = channel.panelData;
  const [selected, setSelected] = React.useState(0);
  const [expanded, setExpanded] = React.useState<ReadonlySet<string>>(() => new Set());
  const [scrollTop, setScrollTop] = React.useState(0);

  React.useEffect(() => {
    if (!visible || panelData === undefined) return;
    void panelData.refreshFileHistory();
  }, [visible, panelData, channel.sessionId]);

  const changeTick = panelData?.fileChangeTick ?? 0;
  React.useEffect(() => {
    if (!visible || panelData === undefined || changeTick === 0) return;
    const timer = setTimeout(() => {
      void panelData.refreshFileHistory();
    }, 250);
    return () => clearTimeout(timer);
  }, [changeTick, visible, panelData]);

  const files = panelData?.fileHistory.files ?? [];
  const safeSelected = files.length === 0 ? 0 : Math.min(selected, files.length - 1);
  const contentWidth = Math.max(10, width - 2);
  const bodyHeight = Math.max(1, height - 2); // 顶部汇总行 + 底部提示行

  const rows = React.useMemo<readonly DisplayRow[]>(() => {
    const out: DisplayRow[] = [];
    files.forEach((file, index) => {
      out.push({ kind: 'file', file, index });
      if (!expanded.has(file.absPath)) return;
      if (file.diff === undefined || file.diff === '') {
        out.push({
          kind: 'diff',
          line: t('changes-no-diff', { reason: file.reason ?? 'n/a' }),
          color: 'inactive',
        });
        return;
      }
      const lines = file.diff.split(/\r?\n/).slice(0, MAX_DIFF_LINES);
      for (const line of lines) out.push({ kind: 'diff', line, color: diffColor(line) });
    });
    return out;
  }, [files, expanded]);

  const fileRowIndex = React.useMemo(() => {
    const map = new Map<number, number>();
    rows.forEach((row, index) => {
      if (row.kind === 'file') map.set(row.index, index);
    });
    return map;
  }, [rows]);

  const maxScroll = Math.max(0, rows.length - bodyHeight);
  const clampedScroll = Math.min(scrollTop, maxScroll);

  // 选中文件变化 / 展开收起后，保证选中的文件头在视口内。
  React.useEffect(() => {
    const rowIndex = fileRowIndex.get(safeSelected);
    if (rowIndex === undefined) return;
    setScrollTop((current) => {
      const base = Math.min(current, maxScroll);
      if (rowIndex < base) return rowIndex;
      if (rowIndex >= base + bodyHeight) return Math.max(0, rowIndex - bodyHeight + 1);
      return base;
    });
  }, [safeSelected, fileRowIndex, bodyHeight, maxScroll]);

  usePanelInput(
    (input, key) => {
      if (key.escape === true) return false;
      if (key.upArrow === true) {
        setSelected((index) => Math.max(0, Math.min(index, files.length - 1) - 1));
        return true;
      }
      if (key.downArrow === true) {
        setSelected((index) => Math.max(0, Math.min(index + 1, Math.max(0, files.length - 1))));
        return true;
      }
      if (key.return_ === true) {
        const file = files[safeSelected];
        if (file !== undefined) {
          setExpanded((current) => {
            const next = new Set(current);
            if (next.has(file.absPath)) next.delete(file.absPath);
            else next.add(file.absPath);
            return next;
          });
        }
        return true;
      }
      if (key.pageUp === true) {
        setScrollTop((current) =>
          Math.max(0, Math.min(current, maxScroll) - Math.max(1, bodyHeight - 1)),
        );
        return true;
      }
      if (key.pageDown === true) {
        setScrollTop((current) =>
          Math.min(maxScroll, Math.min(current, maxScroll) + Math.max(1, bodyHeight - 1)),
        );
        return true;
      }
      if (input === 'r' && !key.ctrl && !key.meta) {
        void panelData?.refreshFileHistory();
        return true;
      }
      return false;
    },
    { active: focused && visible },
  );

  if (panelData === undefined) {
    return (
      <Box paddingX={1} width={width} height={height}>
        <Text dimColor wrap="truncate-end">
          {t('panel-unsupported')}
        </Text>
      </Box>
    );
  }

  const totalAdded = files.reduce((sum, file) => sum + file.added, 0);
  const totalRemoved = files.reduce((sum, file) => sum + file.removed, 0);
  const cwdName = channel.cwd.split(/[\\/]/).filter(Boolean).pop() ?? channel.cwd;

  return (
    <Box flexDirection="column" paddingX={1} width={width} height={height} overflow="hidden">
      <Box height={1} flexShrink={0} overflow="hidden">
        <Text wrap="truncate-end">
          <Text color="accent">{truncateWidth(cwdName, Math.max(4, contentWidth - 20))}</Text>
          <Text dimColor>
            {'  '}
            {t('changes-summary', { n: files.length, added: totalAdded, removed: totalRemoved })}
          </Text>
        </Text>
      </Box>
      <Box
        flexDirection="column"
        flexGrow={1}
        flexShrink={1}
        overflow="hidden"
        onWheel={(event: WheelEvent): void => {
          setScrollTop((current) =>
            Math.max(
              0,
              Math.min(
                maxScroll,
                Math.min(current, maxScroll) + (event.deltaY > 0 ? 1 : event.deltaY < 0 ? -1 : 0),
              ),
            ),
          );
        }}
      >
        {files.length === 0 ? (
          <Box height={1} flexShrink={0}>
            <Text dimColor>{t('changes-empty')}</Text>
          </Box>
        ) : (
          rows.slice(clampedScroll, clampedScroll + bodyHeight).map((row, offset) => {
            const rowIndex = clampedScroll + offset;
            if (row.kind === 'file') {
              const isSelected = row.index === safeSelected;
              const mark = operationMark(row.file.operation);
              const isExpanded = expanded.has(row.file.absPath);
              const pathText = relativePath(row.file.absPath, channel.cwd);
              const statText = `+${row.file.added} -${row.file.removed}`;
              const pathBudget = Math.max(4, contentWidth - 8 - statText.length);
              return (
                <Box
                  key={`file-${row.file.absPath}-${rowIndex}`}
                  height={1}
                  flexShrink={0}
                  overflow="hidden"
                  onClick={(): void => setSelected(row.index)}
                >
                  <Text wrap="truncate-end">
                    <Text color={isSelected ? 'accent' : 'inactive'}>
                      {isSelected ? '> ' : '  '}
                    </Text>
                    <Text color={isSelected ? 'accent' : 'inactive'}>
                      {isExpanded ? 'v ' : '> '}
                    </Text>
                    <Text color={mark.color}>{mark.glyph} </Text>
                    <Text color={isSelected ? 'accent' : undefined} bold={isSelected}>
                      {truncateWidth(pathText, pathBudget)}
                    </Text>
                    <Text dimColor>{`  ${statText}`}</Text>
                  </Text>
                </Box>
              );
            }
            return (
              <Box key={`diff-${rowIndex}`} height={1} flexShrink={0} overflow="hidden">
                <Text color={row.color} wrap="truncate-end">
                  {truncateWidth(`  ${row.line === '' ? ' ' : row.line}`, contentWidth)}
                </Text>
              </Box>
            );
          })
        )}
      </Box>
      <Box height={1} flexShrink={0} overflow="hidden">
        <Text dimColor italic wrap="truncate-end">
          {truncateWidth(t('changes-hint'), contentWidth)}
        </Text>
      </Box>
    </Box>
  );
}
