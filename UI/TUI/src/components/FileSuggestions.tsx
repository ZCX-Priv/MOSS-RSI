// UI/TUI/src/components/FileSuggestions.tsx
import React from 'react';

import { t } from '../i18n';
import { stringWidth } from '../ink/string-width';
import type { Color } from '../ink/styles';
import { truncateToWidth } from '../ink/truncate-to-width';
import type { FileCandidate, MentionCandidate } from '../lib/file-suggestions';
import { POINTER } from '../terminal-utils/figures';
import type { Theme } from '../theme';
import { Box, Text } from '../ui';
import { cardContentWidth, splitQueryMatch, SuggestionCard } from './SuggestionCard';
import { useTooltip } from './Tooltip';

/**
 * The `@` file-completion overlay, wrapped in the
 * shared rounded `SuggestionCard` (与 `/` 命令菜单同一视觉语言):
 *
 *   ╭─ 文件 · 共 12 项 ──────────────────────╮
 *   │ ❯ ▸ src/components/     directory     │
 *   │   + README.md           file          │
 *   ╰─────────────────────────────────────────╯
 *
 * Full relative path (directory suffix stripped) + a `file`/`directory`
 * description; the selected row renders `❯` + bold in the theme's
 * `suggestion` color, others dim with the query-matched prefix of the name
 * highlighted (non-dim). The name column is padded to a fixed display width
 * so the description column keeps its contract at narrow terminals (pinned
 * by verify-cjk-truncate.tsx); every pad/truncate uses display width, so CJK
 * names never split a glyph.
 *
 * Plugin provider rows (tuiMentions) share the card: `@` icon, the item's
 * label in the name column, and `<provider title> · <detail>` as the
 * description. Once any provider row is present the title reads 提及/mentions.
 */
const NAME_COLUMN = 20;

/** 显示名称：目录显示时不带尾随斜杠。 */
function nameOf(file: FileCandidate): string {
  return file.kind === 'directory' && file.path.endsWith('/') ? file.path.slice(0, -1) : file.path;
}

/** 该行的名称列、图标、描述和悬停文本。 */
function rowParts(candidate: MentionCandidate): {
  name: string;
  icon: string;
  description: string;
  full: string;
} {
  if (candidate.kind === 'provided') {
    return {
      name: candidate.label,
      icon: '@ ',
      description:
        candidate.detail === undefined
          ? candidate.section
          : `${candidate.section} | ${candidate.detail}`,
      full: candidate.label,
    };
  }
  if (candidate.kind === 'workspace') {
    return {
      name: candidate.name,
      icon: '@ ',
      description:
        candidate.description === undefined || candidate.description === ''
          ? 'workspace'
          : candidate.description,
      full: candidate.name,
    };
  }
  return {
    name: nameOf(candidate),
    icon: candidate.kind === 'directory' ? '> ' : '+ ',
    description: candidate.kind === 'directory' ? 'directory' : 'file',
    full: candidate.path,
  };
}

/**
 * 一个候选行：固定宽度名称列 + 类型描述。当
 * 名称超出行的文本预算（`wrap="truncate"` 截断尾部）时，
 * 悬停会弹出完整路径及其类型——20 单元格名称列
 * 和尾随描述在窄终端上都可能被隐藏，而
 * 路径正是决定选择哪个候选的关键。
 */
function FileSuggestionRow({
  file,
  isSelected,
  query,
  usable,
  descriptionWidth,
}: {
  file: MentionCandidate;
  isSelected: boolean;
  query: string;
  /** cardContentWidth：截断前该行的完整文本预算。 */
  usable: number;
  descriptionWidth: number;
}): React.ReactNode {
  const { name, icon, description, full } = rowParts(file);
  const renderedDescription =
    stringWidth(description) > descriptionWidth
      ? truncateToWidth(description, Math.max(0, descriptionWidth - 3)) + '...'
      : description;
  // 行前缀 = 前导空格 + 指针/边栏 + 图标 = 5 个单元格。名称
  // 恰好在超出剩余预算时隐藏；否则该
  // 完整路径已在屏幕上，浮层只会重复它。
  const tooltip = useTooltip(() =>
    5 + stringWidth(name) > usable ? `${full}\n${description}` : '',
  );
  const padded = name + ' '.repeat(Math.max(1, NAME_COLUMN - stringWidth(name)));
  const parts = splitQueryMatch(name, query);
  const pad = ' '.repeat(Math.max(1, NAME_COLUMN - stringWidth(name)));
  return (
    <Box {...tooltip}>
      <Text wrap="truncate">
        {' '}
        {isSelected ? (
          <Text color="suggestion" bold>{`${POINTER} ${icon}${padded}`}</Text>
        ) : parts ? (
          // 平铺兄弟 span：嵌套 Text 继承父级 dim，高亮段会被 dim 吞掉。
          <>
            <Text dimColor>{`  ${icon}${parts.before}`}</Text>
            <Text>{parts.match}</Text>
            <Text dimColor>{`${parts.after}${pad}`}</Text>
          </>
        ) : (
          <Text dimColor>{`  ${icon}${padded}`}</Text>
        )}
        <Text color={isSelected ? 'suggestion' : undefined} dimColor={!isSelected}>
          {renderedDescription}
        </Text>
      </Text>
    </Box>
  );
}

export function FileSuggestions({
  files,
  selectedIndex,
  columns,
  query = '',
  accent,
  onPick,
  onWheelStep,
}: {
  files: readonly MentionCandidate[];
  selectedIndex: number;
  columns: number;
  /** `@` 触发 token 里已输入的查询（`mention.query`），用于名字前缀高亮。 */
  query?: string;
  accent?: keyof Theme | Color;
  /** 鼠标点击行（fullscreen）：上报过滤后列表的绝对索引（与键盘
   *  selectedIndex 同一索引空间），接受路径由 PromptInput 复用。 */
  onPick?: (index: number) => void;
  /** 滚轮步进（fullscreen）：±1 移动选中行。 */
  onWheelStep?: (step: 1 | -1) => void;
}): React.ReactNode {
  if (files.length === 0) return null;

  const usable = cardContentWidth(columns);
  const maxVisible = 6;
  const safeIndex = Math.min(Math.max(0, selectedIndex), files.length - 1);
  const startIndex = Math.max(
    0,
    Math.min(safeIndex - Math.floor(maxVisible / 2), Math.max(0, files.length - maxVisible)),
  );
  const visible = files.slice(startIndex, startIndex + maxVisible);

  // 行预算：内容宽 − 前导空格 1 − 指针列 2 − 图标列 2。
  const descriptionWidth = Math.max(0, usable - 25);

  const heading = files.some((file) => file.kind === 'workspace')
    ? t('sugg-workspaces-title')
    : files.some((file) => file.kind === 'provided')
      ? t('sugg-mentions-title')
      : t('sugg-files-title');
  const title = `${heading} | ${t('sugg-count', { n: files.length })}`;

  return (
    <SuggestionCard
      title={title}
      columns={columns}
      accent={accent}
      onRowPick={onPick ? (index) => onPick(startIndex + index) : undefined}
      onWheelStep={onWheelStep}
      rows={visible.map((file) => (
        <FileSuggestionRow
          key={file.id}
          file={file}
          isSelected={file.id === files[safeIndex]?.id}
          query={query}
          usable={usable}
          descriptionWidth={descriptionWidth}
        />
      ))}
    />
  );
}
