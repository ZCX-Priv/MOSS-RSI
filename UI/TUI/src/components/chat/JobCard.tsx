// UI/TUI/src/components/chat/JobCard.tsx
import React from 'react';

import type { BackgroundJobOutputLine } from '../../view/contracts/channel-view';
import { t } from '../../i18n';
import { wrapTextLines } from '../../ink/wrap-text';
import { isMinimalUiMode } from '../../minimal-ui-mode';
import type { JobRow } from '../../view/runtime';
import { type BackgroundJobStatus, formatJobDuration } from '../../view/jobs';
import { BLACK_CIRCLE, MULTIPLICATION_X, POINTER, TICK } from '../../terminal-utils/figures';
import type { Theme } from '../../theme';
import { Box, Text, useAnimationFrame, useTerminalSize } from '../../ui';
import { ProgressBar } from '../design-system/ProgressBar';

/** 瀑布窗口镜像子代理卡片：恒定高度区域。 */
const WATERFALL_ROWS = 2;
const COMMAND_MARK = POINTER;

/** 静态状态标记——有意不使用动画活动指示器
 *  预设：后台任务是停驻的工作，为每张卡片复用主旋转
 *  指示器的视觉语言会显得杂乱。● = 活跃的后台工作
 *  （与状态栏标签呼应），✓/✗ 表示终止状态。注意：不要用 ⚙——
 *  U+2699 是东亚宽度歧义字符：ink 按 1 个单元测量，而 CJK
 *  终端字体会绘制成 2 个单元，导致后续文本与字形重叠。 */
function statusInfo(status: BackgroundJobStatus): {
  glyph: string;
  label: string;
  color: keyof Theme | undefined;
} {
  const minimalUi = isMinimalUiMode();
  switch (status) {
    case 'completed':
      return {
        glyph: TICK,
        label: t('jobs-status-completed'),
        color: minimalUi ? undefined : 'success',
      };
    case 'failed':
      return {
        glyph: MULTIPLICATION_X,
        label: t('jobs-status-failed'),
        color: minimalUi ? undefined : 'error',
      };
    case 'killed':
      return {
        glyph: MULTIPLICATION_X,
        label: t('jobs-status-killed'),
        color: minimalUi ? undefined : 'error',
      };
    case 'stopping':
      return {
        glyph: BLACK_CIRCLE,
        label: t('jobs-status-stopping'),
        color: minimalUi ? undefined : 'warning',
      };
    default:
      return {
        glyph: BLACK_CIRCLE,
        label: t('jobs-status-running'),
        color: minimalUi ? undefined : 'warning',
      };
  }
}

/**
 * 以设计系统的进度条呈现生产者进度：`n/m` 形式绘制一个 5 格、
 * 子格精度准确的 `ProgressBar`（与 TUI 其余部分使用同一原语），
 * 并附原始计数；其他任何形式原样透传。导出供 /jobs 面板使用，
 * 使两处界面读法一致。
 */
export function JobProgress({ progress }: { progress: string }): React.ReactNode {
  const match = /^(\d+)\s*\/\s*(\d+)$/.exec(progress.trim());
  const current = match === null ? Number.NaN : Number(match[1]);
  const total = match === null ? Number.NaN : Number(match[2]);
  if (!Number.isFinite(current) || !Number.isFinite(total) || total <= 0) {
    return (
      <Text color="accent" wrap="truncate-end">
        {progress}
      </Text>
    );
  }
  return (
    <Box flexDirection="row" gap={1}>
      <ProgressBar
        ratio={Math.min(current, total) / total}
        width={5}
        fillColor="accent"
        emptyColor="inactive"
      />
      <Text color="accent">{progress.trim()}</Text>
    </Box>
  );
}

/** 一个已渲染的瀑布行：输出行的换行片段，或独占一行的
 *  间隙横幅。 */
interface WaterfallRow {
  key: string;
  text: string;
  gap?: true;
}

/**
 * 瀑布流窗口：每个条目先按卡片宽度换行，然后
 * 保留最后 `budget` 个可视行。因此一条 400 单元格的 JSON 行
 * 会展示其折行后的末尾，而不是被截断的开头 ——
 * 同时该窗口仍只占用恒定行数，这正是
 * 转录本虚拟化所度量的。
 */
export function jobOutputRows(
  entries: readonly BackgroundJobOutputLine[],
  width: number,
  budget: number,
): WaterfallRow[] {
  const rows: WaterfallRow[] = [];
  // 一格余量：恰好落在边界上的行会被重新换行
  // 由 ink 自身渲染器处理，否则会悄悄使该行高度翻倍。
  const textWidth = Math.max(1, width - 1);
  for (let index = entries.length - 1; index >= 0 && rows.length < budget; index--) {
    const entry = entries[index]!;
    const wrapped = wrapTextLines(entry.text, textWidth).map((line) => line.text);
    for (let row = wrapped.length - 1; row >= 0 && rows.length < budget; row--) {
      rows.unshift({
        key: `${index}-${row}`,
        text: wrapped[row] ?? '',
      });
    }
    if (entry.gapBefore === true && rows.length < budget)
      rows.unshift({ key: `gap-${index}`, text: '', gap: true });
  }
  return rows;
}
/** 命令内容与完整任务面板共享规范化和换行。 */
export function jobCommandRows(text: string, width: number, expanded: boolean): string[] {
  const command = text.trim();
  const script = command.replace(
    /^(?:pwsh|powershell)(?:\.exe)?\s+(?:(?:-(?:NoProfile|NoLogo|NonInteractive)|-ExecutionPolicy\s+\S+)\s+)*-Command\s+/i,
    '',
  );
  const body = (script === command ? script : script.replace(/^(['"])([\s\S]*)\1$/, '$2'))
    .replace(/\r\n?/g, '\n')
    .trim();
  const source = body
    .split('\n')
    .filter(
      (line, index, lines) => line.trim() !== '' || index === 0 || lines[index - 1]?.trim() !== '',
    )
    .join('\n');
  const shown = expanded ? source : source.split('\n')[0]!;
  const rows = wrapTextLines(COMMAND_MARK + ' ' + shown, Math.max(1, width)).map(
    (line) => line.text,
  );
  return expanded ? rows : rows.slice(0, 1);
}

/** 渲染器在所有内容行上绘制连续的区段边缘。 */
export function JobSection({
  rows,
  color,
  onToggle,
  children,
}: {
  rows: readonly string[];
  color: 'accent' | 'success';
  onToggle?: () => void;
  children?: React.ReactNode;
}): React.ReactNode {
  if (rows.length === 0 && children === undefined) return null;
  return (
    <Box
      flexDirection="column"
      borderStyle="single"
      borderTop={false}
      borderBottom={false}
      borderRight={false}
      borderLeft
      borderColor={color}
      paddingLeft={1}
      onClick={
        onToggle === undefined
          ? undefined
          : (event) => {
              event.stopImmediatePropagation();
              onToggle();
            }
      }
    >
      {children === undefined
        ? rows.map((line, index) => (
            <Text key={index} dimColor wrap="truncate-end">
              {line === '' ? ' ' : line}
            </Text>
          ))
        : children}
    </Box>
  );
}
/** 记录任务卡片：命令折叠独立于固定的输出尾部。 */
export function JobCard({
  job,
  marginTopOnTurn,
  onClick,
  onWatchOutput,
  expanded = false,
  onToggle,
}: {
  job: JobRow;
  marginTopOnTurn: boolean;
  onClick?(): void;
  expanded?: boolean;
  onToggle?: () => void;
  onWatchOutput?: (id: string) => () => void;
}): React.ReactNode {
  const settled = job.status === 'completed' || job.status === 'failed' || job.status === 'killed';
  React.useEffect(
    () => (settled || onWatchOutput === undefined ? undefined : onWatchOutput(job.id)),
    [settled, onWatchOutput, job.id],
  );
  const [viewportRef] = useAnimationFrame(settled ? null : 1000);
  const { columns } = useTerminalSize();
  const info = statusInfo(job.status);
  const [hovered, setHovered] = React.useState(false);
  const contentWidth = Math.max(1, columns - 2);
  const commandRows = jobCommandRows(job.label, contentWidth, expanded);
  const output = jobOutputRows(job.outputLines, Math.max(1, contentWidth - 1), WATERFALL_ROWS);
  const outputRows = output.map(
    (entry, index) =>
      (index === 0 ? '= ' : '') + (entry.gap === true ? t('jobs-output-gap') : entry.text),
  );
  const headerDetail = job.detail !== undefined && job.detail !== '' ? job.detail : undefined;
  const headerName = `${t('jobs-card-prefix')}${job.id}`;
  const duration = formatJobDuration(job);
  const liveProgress =
    settled || job.progress === undefined || job.progress === '' ? undefined : job.progress;
  return (
    <Box
      flexDirection="column"
      marginTop={marginTopOnTurn ? 1 : 0}
      ref={viewportRef}
      onClick={
        onToggle === undefined
          ? undefined
          : (event) => {
              event.stopImmediatePropagation();
              onToggle();
            }
      }
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <Box
        flexDirection="row"
        gap={1}
        height={1}
        overflow="hidden"
        onClick={
          onClick === undefined
            ? undefined
            : (event) => {
                event.stopImmediatePropagation();
                onClick();
              }
        }
      >
        <Box flexShrink={0}>
          <Text color={hovered ? 'accent' : info.color}>{info.glyph}</Text>
        </Box>
        <Box flexShrink={0}>
          <Text bold color={hovered ? 'accent' : undefined}>
            {headerName}
          </Text>
        </Box>
        <Box flexShrink={0}>
          <Text dimColor>{job.kind}</Text>
        </Box>
        {liveProgress !== undefined && (
          <Box width={12} flexShrink={0}>
            <JobProgress progress={liveProgress} />
          </Box>
        )}
        <Box flexShrink={0}>
          <Text dimColor>{duration}</Text>
        </Box>
        {headerDetail !== undefined && (
          <Box flexShrink={0}>
            <Text dimColor wrap="truncate-end">
              {headerDetail}
            </Text>
          </Box>
        )}
        <Box flexShrink={0}>
          <Text color={info.color}>{info.label}</Text>
        </Box>
      </Box>
      <JobSection rows={commandRows} color="accent" />
      <JobSection rows={outputRows} color="success" />
    </Box>
  );
}
