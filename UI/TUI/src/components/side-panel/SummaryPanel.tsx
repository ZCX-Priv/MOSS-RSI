// UI/TUI/src/components/side-panel/SummaryPanel.tsx
// 侧栏「任务摘要」面板（对齐 WebUI 右侧栏 summary 标签）：
// 上下文占用 / 缓存命中 / 上下文文件列表 / 最近压缩摘要。
import React from 'react';

import { t } from '../../i18n';
import type { WheelEvent } from '../../ink/events/wheel-event';
import { truncateWidth, wrapWidth } from '../../sessions/format';
import { formatTokens } from '../../terminal-utils/format';
import { Box, Text } from '../../ui';
import { ContextBarView } from '../ContextBarView';
import { Divider } from '../design-system/Divider';
import { requestFilePreview } from './files-request';
import { useSidePanelChannel, useSidePanelOpenPanel } from './SidePanelRuntimeContext';
import type { PanelProps } from './types';
import { usePanelInput } from './usePanelInput';

/** 上下文文件的原因缩写（read/edit/write/… 首字母大写）。 */
function reasonMark(reason: string | undefined): string {
  if (reason === undefined || reason === '') return ' ';
  return reason.slice(0, 1).toUpperCase();
}

export function SummaryPanel({ width, height, focused, visible }: PanelProps): React.ReactNode {
  const channel = useSidePanelChannel();
  const openPanel = useSidePanelOpenPanel();
  const panelData = channel.panelData;
  const [selected, setSelected] = React.useState(0);
  const [summaryScroll, setSummaryScroll] = React.useState(0);
  const [refreshing, setRefreshing] = React.useState(false);

  React.useEffect(() => {
    if (!visible || panelData === undefined) return;
    let alive = true;
    setRefreshing(true);
    void panelData.refreshContext().finally(() => {
      if (alive) setRefreshing(false);
    });
    return () => {
      alive = false;
    };
  }, [visible, panelData, channel.sessionId]);

  const stats = panelData?.contextStats;
  const filesView = panelData?.contextFiles;
  const files = filesView?.files ?? [];
  const contentWidth = Math.max(10, width - 2);
  const innerHeight = Math.max(1, height - 1);
  const safeSelected = files.length === 0 ? 0 : Math.min(selected, files.length - 1);

  // 摘要文本按内容宽折行（只做一次，避免渲染期重复折行）。
  const summaryLines = React.useMemo(() => {
    const raw = stats?.summary;
    if (raw === undefined || raw.trim() === '') return [];
    return raw.split('\n').flatMap((line) => (line === '' ? [''] : wrapWidth(line, contentWidth)));
  }, [stats?.summary, contentWidth]);
  const maxSummaryScroll = Math.max(0, summaryLines.length - 1);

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
        if (file !== undefined && file.path !== '' && openPanel !== undefined) {
          requestFilePreview(file.path);
          openPanel('files');
        }
        return true;
      }
      if (key.pageUp === true) {
        setSummaryScroll((current) => Math.max(0, current - Math.max(1, innerHeight - 8)));
        return true;
      }
      if (key.pageDown === true) {
        setSummaryScroll((current) =>
          Math.min(maxSummaryScroll, current + Math.max(1, innerHeight - 8)),
        );
        return true;
      }
      if (input === 'r' && !key.ctrl && !key.meta) {
        void panelData?.refreshContext();
        return true;
      }
      if (input === 'c' && !key.ctrl && !key.meta) {
        channel.compact();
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

  // ── 顶部：上下文占用 / 进度条 / 缓存命中 ──────────────────────────────
  const used = stats?.usedTokens;
  const windowTokens = stats?.windowTokens;
  const pct =
    used !== undefined && windowTokens !== undefined && windowTokens > 0
      ? Math.min(100, Math.round((used / windowTokens) * 100))
      : undefined;
  const usageText =
    used === undefined
      ? '--'
      : windowTokens !== undefined && windowTokens > 0
        ? `${formatTokens(used)} / ${formatTokens(windowTokens)}${pct === undefined ? '' : ` (${pct}%)`}`
        : formatTokens(used);
  const cacheText =
    stats?.cacheHitRate === undefined ? '--' : `${Math.round(stats.cacheHitRate * 100)}%`;
  const showBar = used !== undefined && windowTokens !== undefined && windowTokens > 0;
  const topRows = 3 + (showBar ? 1 : 0);

  // ── 文件列表：最多占一半高度，剩余给摘要 ──────────────────────────────
  const remaining = Math.max(1, innerHeight - topRows - 2); // 扣掉两个 Divider
  const filesBudget = Math.max(
    1,
    Math.min(Math.max(1, files.length), Math.max(1, Math.floor(remaining / 2))),
  );
  const fileRows = files.slice(0, filesBudget);
  const summaryBudget = Math.max(1, remaining - (files.length === 0 ? 1 : fileRows.length) - 1);
  const clampedSummaryScroll = Math.min(
    summaryScroll,
    Math.max(0, summaryLines.length - summaryBudget),
  );

  return (
    <Box flexDirection="column" paddingX={1} width={width} height={height} overflow="hidden">
      {/* 顶部固定信息区 */}
      <Box height={1} flexShrink={0} overflow="hidden">
        <Text wrap="truncate-end">
          <Text color="inactive">{truncateWidth(t('summary-context-usage'), 10)} </Text>
          <Text color="accent">{truncateWidth(usageText, Math.max(1, contentWidth - 11))}</Text>
        </Text>
      </Box>
      {showBar ? (
        <Box height={1} flexShrink={0} overflow="hidden">
          <ContextBarView
            segments={channel.contextSegments}
            breakdown={channel.contextBreakdown}
            usedTokens={used ?? 0}
            contextWindow={windowTokens ?? 0}
            width={contentWidth}
          />
        </Box>
      ) : null}
      <Box height={1} flexShrink={0} overflow="hidden">
        <Text wrap="truncate-end">
          <Text color="inactive">{truncateWidth(t('summary-cache-hit'), 10)} </Text>
          <Text color="inactiveShimmer">
            {truncateWidth(cacheText, Math.max(1, contentWidth - 11))}
          </Text>
          {refreshing ? <Text dimColor> ...</Text> : null}
        </Text>
      </Box>

      {/* 上下文文件 */}
      <Box flexShrink={0}>
        <Divider title={t('summary-files-title', { n: files.length })} width={contentWidth} />
      </Box>
      {files.length === 0 ? (
        <Box height={1} flexShrink={0} overflow="hidden">
          <Text dimColor wrap="truncate-end">
            {filesView === undefined ? t('summary-loading') : t('summary-files-empty')}
          </Text>
        </Box>
      ) : (
        fileRows.map((file, index) => {
          const isSelected = index === safeSelected;
          const missing = file.missing === true || file.reason === 'delete';
          const tokens = file.tokens === undefined ? '' : formatTokens(file.tokens);
          const pathText = truncateWidth(file.path, Math.max(1, contentWidth - 8 - tokens.length));
          return (
            <Box
              key={`${file.path}-${index}`}
              height={1}
              flexShrink={0}
              overflow="hidden"
              onClick={(): void => setSelected(index)}
            >
              <Text wrap="truncate-end">
                <Text color={isSelected ? 'accent' : 'inactive'}>{isSelected ? '> ' : '  '}</Text>
                <Text color={isSelected ? 'accent' : 'inactive'}>{reasonMark(file.reason)} </Text>
                <Text
                  color={isSelected ? 'text' : missing ? 'inactive' : undefined}
                  bold={isSelected}
                >
                  {pathText}
                </Text>
                {missing ? <Text color="warning">{` ${t('summary-missing')}`}</Text> : null}
                {tokens !== '' ? <Text dimColor>{`  ${tokens}`}</Text> : null}
              </Text>
            </Box>
          );
        })
      )}

      {/* 最近压缩摘要 */}
      <Box flexShrink={0} marginTop={1}>
        <Divider title={t('summary-compaction-title')} width={contentWidth} />
      </Box>
      {summaryLines.length === 0 ? (
        <Box height={1} flexShrink={0} overflow="hidden">
          <Text dimColor wrap="truncate-end">
            {t('summary-compaction-empty')}
          </Text>
        </Box>
      ) : (
        <Box
          flexDirection="column"
          flexGrow={1}
          flexShrink={1}
          overflow="hidden"
          onWheel={(event: WheelEvent): void => {
            setSummaryScroll((current) =>
              Math.max(
                0,
                Math.min(
                  maxSummaryScroll,
                  current + (event.deltaY > 0 ? 1 : event.deltaY < 0 ? -1 : 0),
                ),
              ),
            );
          }}
        >
          {summaryLines
            .slice(clampedSummaryScroll, clampedSummaryScroll + summaryBudget)
            .map((line, index) => (
              <Box
                key={`${clampedSummaryScroll + index}`}
                height={1}
                flexShrink={0}
                overflow="hidden"
              >
                <Text dimColor wrap="truncate-end">
                  {line === '' ? ' ' : line}
                </Text>
              </Box>
            ))}
        </Box>
      )}

      {/* 底部提示 */}
      <Box height={1} flexShrink={0} overflow="hidden">
        <Text dimColor italic wrap="truncate-end">
          {truncateWidth(t('summary-hint'), contentWidth)}
        </Text>
      </Box>
    </Box>
  );
}
