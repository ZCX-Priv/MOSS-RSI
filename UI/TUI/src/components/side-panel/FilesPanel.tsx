// UI/TUI/src/components/side-panel/FilesPanel.tsx
// 侧栏「文件」面板（对齐 WebUI 右侧栏 files 标签）：
// 以当前工作目录为根浏览目录、内置只读文本预览；文件变更事件触发防抖刷新。
import React from 'react';

import type {
  PanelDirectoryEntry,
  PanelDirectoryListing,
} from '../../view/contracts/channel-panels';
import { t } from '../../i18n';
import type { WheelEvent } from '../../ink/events/wheel-event';
import { formatBytes, truncateWidth } from '../../sessions/format';
import { Box, Text } from '../../ui';
import { consumeFilePreview, subscribeFilePreview } from './files-request';
import { useSidePanelChannel } from './SidePanelRuntimeContext';
import type { PanelProps } from './types';
import { usePanelInput } from './usePanelInput';

/** 预览最大字符数（与 WebUI /api/filesystem/text 默认上限一致）。 */
const PREVIEW_MAX_CHARS = 200000;
/** 预览最多行数（防超大文件拖垮渲染）。 */
const PREVIEW_MAX_LINES = 5000;

/** 把绝对路径缩成相对根目录的显示形式（根外路径原样返回）。 */
function relativeToRoot(path: string, root: string, sep: string): string {
  const normalize = (value: string): string => value.replace(/\\/g, '/').replace(/\/+$/, '');
  const target = normalize(path);
  const base = normalize(root);
  if (target.toLowerCase() === base.toLowerCase()) return '.';
  if (target.toLowerCase().startsWith(`${base.toLowerCase()}/`)) {
    return `.${sep}${path.replace(/\\/g, '/').slice(base.length + 1)}`;
  }
  return path;
}

interface PreviewState {
  readonly path: string;
  readonly text: string;
  readonly truncated: boolean;
  readonly error?: string;
  readonly loading: boolean;
}

export function FilesPanel({ width, height, focused, visible }: PanelProps): React.ReactNode {
  const channel = useSidePanelChannel();
  const panelData = channel.panelData;
  const [listing, setListing] = React.useState<PanelDirectoryListing | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [selected, setSelected] = React.useState(0);
  const [preview, setPreview] = React.useState<PreviewState | null>(null);
  const [previewScroll, setPreviewScroll] = React.useState(0);
  const requestRef = React.useRef(0);

  const contentWidth = Math.max(10, width - 2);
  const listHeight = Math.max(1, height - 3); // 路径行 + 提示行
  const previewHeight = Math.max(1, height - 3); // 标题行 + 提示行

  const loadDirectory = React.useCallback(
    (path: string): void => {
      if (panelData === undefined) return;
      const request = ++requestRef.current;
      setLoading(true);
      setError(null);
      void panelData.listDirectory(path).then(
        (next) => {
          if (request !== requestRef.current) return;
          setListing(next);
          setSelected(0);
          setLoading(false);
        },
        (reason: unknown) => {
          if (request !== requestRef.current) return;
          setError(reason instanceof Error ? reason.message : String(reason));
          setLoading(false);
        },
      );
    },
    [panelData],
  );

  const openPreview = React.useCallback(
    (path: string): void => {
      if (panelData === undefined) return;
      const request = ++requestRef.current;
      setPreview({ path, text: '', truncated: false, loading: true });
      setPreviewScroll(0);
      void panelData.readFileText(path, PREVIEW_MAX_CHARS).then(
        (result) => {
          if (request !== requestRef.current) return;
          setPreview({ path, text: result.text, truncated: result.truncated, loading: false });
        },
        (reason: unknown) => {
          if (request !== requestRef.current) return;
          setPreview({
            path,
            text: '',
            truncated: false,
            error: reason instanceof Error ? reason.message : String(reason),
            loading: false,
          });
        },
      );
    },
    [panelData],
  );

  // 首次可见 / 会话或工作目录切换：从工作目录重新开始（同一会话内保留浏览位置）。
  const rootKeyRef = React.useRef('');
  React.useEffect(() => {
    if (!visible || panelData === undefined) return;
    const key = `${channel.sessionId}|${channel.cwd}`;
    if (listing === null || rootKeyRef.current !== key) {
      rootKeyRef.current = key;
      loadDirectory('');
    }
  }, [visible, panelData, listing, loadDirectory, channel.sessionId, channel.cwd]);

  // 跨面板请求：摘要面板点上下文文件 → 直接打开预览。
  React.useEffect(() => {
    if (!visible || panelData === undefined) return;
    const consume = (): void => {
      const path = consumeFilePreview();
      if (path !== null) openPreview(path);
    };
    consume();
    return subscribeFilePreview(consume);
  }, [visible, panelData, openPreview]);

  // 文件变更事件（防抖 250ms）刷新当前目录。
  const changeTick = panelData?.fileChangeTick ?? 0;
  React.useEffect(() => {
    if (!visible || panelData === undefined || changeTick === 0) return;
    const timer = setTimeout(() => {
      if (preview === null && listing !== null) loadDirectory(listing.path);
    }, 250);
    return () => clearTimeout(timer);
    // 只在 tick 变化时刷新，读当前 listing/preview 快照
  }, [changeTick, visible, panelData]);

  const entries = listing?.entries ?? [];
  const safeSelected = entries.length === 0 ? 0 : Math.min(selected, entries.length - 1);

  // 预览行：去制表符、按宽截断（不折行，保持行号/滚动简单）。
  const previewLines = React.useMemo(() => {
    if (preview === null || preview.loading || preview.error !== undefined) return [];
    const raw = preview.text.split(/\r?\n/);
    const lines = raw
      .slice(0, PREVIEW_MAX_LINES)
      .map((line) => truncateWidth(line.replace(/\t/g, '  '), contentWidth));
    return lines.length === 0 ? [''] : lines;
  }, [preview, contentWidth]);
  const maxPreviewScroll = Math.max(0, previewLines.length - previewHeight);

  usePanelInput(
    (input, key) => {
      if (preview !== null) {
        if (key.escape === true || key.backspace === true) {
          setPreview(null);
          return true;
        }
        if (key.upArrow === true) {
          setPreviewScroll((current) => Math.max(0, current - 1));
          return true;
        }
        if (key.downArrow === true) {
          setPreviewScroll((current) => Math.min(maxPreviewScroll, current + 1));
          return true;
        }
        if (key.pageUp === true) {
          setPreviewScroll((current) => Math.max(0, current - Math.max(1, previewHeight - 1)));
          return true;
        }
        if (key.pageDown === true) {
          setPreviewScroll((current) =>
            Math.min(maxPreviewScroll, current + Math.max(1, previewHeight - 1)),
          );
          return true;
        }
        if (input === 'r' && !key.ctrl && !key.meta) {
          openPreview(preview.path);
          return true;
        }
        return false;
      }
      if (key.escape === true) return false;
      if (key.upArrow === true) {
        setSelected((index) => Math.max(0, Math.min(index, entries.length - 1) - 1));
        return true;
      }
      if (key.downArrow === true) {
        setSelected((index) => Math.max(0, Math.min(index + 1, Math.max(0, entries.length - 1))));
        return true;
      }
      if (key.return_ === true) {
        const entry: PanelDirectoryEntry | undefined = entries[safeSelected];
        if (entry !== undefined) {
          if (entry.kind === 'directory') loadDirectory(entry.path);
          else openPreview(entry.path);
        }
        return true;
      }
      if (key.backspace === true || (input === 'h' && !key.ctrl && !key.meta)) {
        if (listing !== null && listing.parent !== null) loadDirectory(listing.parent);
        return true;
      }
      if (input === 'r' && !key.ctrl && !key.meta) {
        if (listing !== null) loadDirectory(listing.path);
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

  // ── 预览视图 ──────────────────────────────────────────────────────────
  if (preview !== null) {
    const name = preview.path.split(/[\\/]/).pop() ?? preview.path;
    return (
      <Box flexDirection="column" paddingX={1} width={width} height={height} overflow="hidden">
        <Box height={1} flexShrink={0} overflow="hidden">
          <Text wrap="truncate-end">
            <Text color="accent" bold>
              {truncateWidth(name, Math.max(1, contentWidth - 10))}
            </Text>
            {preview.truncated ? (
              <Text color="warning">{` ${t('files-preview-truncated')}`}</Text>
            ) : null}
          </Text>
        </Box>
        <Box
          flexDirection="column"
          flexGrow={1}
          flexShrink={1}
          overflow="hidden"
          onWheel={(event: WheelEvent): void => {
            setPreviewScroll((current) =>
              Math.max(
                0,
                Math.min(
                  maxPreviewScroll,
                  current + (event.deltaY > 0 ? 1 : event.deltaY < 0 ? -1 : 0),
                ),
              ),
            );
          }}
        >
          {preview.loading ? (
            <Box height={1} flexShrink={0}>
              <Text dimColor>{t('files-loading')}</Text>
            </Box>
          ) : preview.error !== undefined ? (
            <Box height={1} flexShrink={0} overflow="hidden">
              <Text color="error" wrap="truncate-end">
                {truncateWidth(t('files-error', { err: preview.error }), contentWidth)}
              </Text>
            </Box>
          ) : (
            previewLines.slice(previewScroll, previewScroll + previewHeight).map((line, index) => (
              <Box key={`${previewScroll + index}`} height={1} flexShrink={0} overflow="hidden">
                <Text wrap="truncate-end">{line === '' ? ' ' : line}</Text>
              </Box>
            ))
          )}
        </Box>
        <Box height={1} flexShrink={0} overflow="hidden">
          <Text dimColor italic wrap="truncate-end">
            {truncateWidth(t('files-preview-hint'), contentWidth)}
          </Text>
        </Box>
      </Box>
    );
  }

  // ── 列表视图 ──────────────────────────────────────────────────────────
  const sep = listing?.sep ?? '/';
  const displayPath =
    listing === null ? channel.cwd : relativeToRoot(listing.path, listing.root, sep);
  const windowStart = Math.max(
    0,
    Math.min(safeSelected - Math.floor(listHeight / 2), Math.max(0, entries.length - listHeight)),
  );
  const visibleEntries = entries.slice(windowStart, windowStart + listHeight);

  return (
    <Box flexDirection="column" paddingX={1} width={width} height={height} overflow="hidden">
      <Box height={1} flexShrink={0} overflow="hidden">
        <Text wrap="truncate-end">
          <Text color="accent">{'> '}</Text>
          <Text color="inactive">{truncateWidth(displayPath, Math.max(1, contentWidth - 2))}</Text>
          {loading ? <Text dimColor> ...</Text> : null}
        </Text>
      </Box>
      <Box
        flexDirection="column"
        flexGrow={1}
        flexShrink={1}
        overflow="hidden"
        onWheel={(event: WheelEvent): void => {
          setSelected((index) =>
            Math.max(
              0,
              Math.min(
                Math.max(0, entries.length - 1),
                index + (event.deltaY > 0 ? 1 : event.deltaY < 0 ? -1 : 0),
              ),
            ),
          );
        }}
      >
        {error !== null ? (
          <Box height={1} flexShrink={0} overflow="hidden">
            <Text color="error" wrap="truncate-end">
              {truncateWidth(t('files-error', { err: error }), contentWidth)}
            </Text>
          </Box>
        ) : listing === null ? (
          <Box height={1} flexShrink={0}>
            <Text dimColor>{t('files-loading')}</Text>
          </Box>
        ) : entries.length === 0 ? (
          <Box height={1} flexShrink={0}>
            <Text dimColor>{t('files-empty')}</Text>
          </Box>
        ) : (
          visibleEntries.map((entry, offset) => {
            const index = windowStart + offset;
            const isSelected = index === safeSelected;
            const isDir = entry.kind === 'directory';
            const rightText = isDir ? '' : (formatBytes(entry.size) ?? '');
            const nameText = truncateWidth(
              `${entry.name}${isDir ? '/' : ''}`,
              Math.max(1, contentWidth - 6 - rightText.length),
            );
            return (
              <Box
                key={`${entry.path}-${index}`}
                height={1}
                flexShrink={0}
                overflow="hidden"
                onClick={(): void => setSelected(index)}
              >
                <Text wrap="truncate-end">
                  <Text color={isSelected ? 'accent' : 'inactive'}>{isSelected ? '> ' : '  '}</Text>
                  <Text color={isDir ? 'professionalBlue' : 'inactive'}>{isDir ? '> ' : '+ '}</Text>
                  <Text color={isSelected ? 'accent' : undefined} bold={isSelected}>
                    {nameText}
                  </Text>
                  {rightText !== '' ? <Text dimColor>{`  ${rightText}`}</Text> : null}
                </Text>
              </Box>
            );
          })
        )}
      </Box>
      <Box height={1} flexShrink={0} overflow="hidden">
        <Text dimColor italic wrap="truncate-end">
          {truncateWidth(t('files-hint'), contentWidth)}
        </Text>
      </Box>
    </Box>
  );
}
