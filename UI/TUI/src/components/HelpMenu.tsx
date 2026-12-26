// UI/TUI/src/components/HelpMenu.tsx
import React from 'react';

import type { LocalCommand } from '../commands';
import { localizedDescription } from '../commands';
import { t } from '../i18n';
import { primaryComboString } from '../lib/keymap';
import { modLabel } from '../lib/modifiers';
import { Box, ScrollBox, type ScrollBoxHandle, Text } from '../ui';

/**
 * `?` 帮助菜单，三列快捷键布局，裁剪为 MOSS 实际绑定的键。
 * 命令列列出合并后的斜杠命令界面：内置命令加上来自 MOSS registry 的
 * 插件注册命令（plan/goal/…）。
 * 隐藏 Skill 条目（为 `/` 补全合并的用户可调用技能，issue #86）——
 * 一个技能目录可能包含数十个条目，而该菜单用于界面命令。修饰键标签始终读作 ctrl+
 * （见 modLabel）：Ctrl 在每个终端中都有效，⌘ 只是 macOS 的别名。
 */
export function HelpMenu({
  commands,
  viewportHeight,
  viewportWidth,
  scrollRef,
  onCommandPick,
}: {
  commands: readonly LocalCommand[];
  /** 提示浮层提供的固定视口；独立渲染时未设置。 */
  viewportHeight?: number;
  /** 必要时用于折叠三列布局的终端宽度。 */
  viewportWidth?: number;
  /** PromptInput 拥有键盘路由并驱动此滚动视口。 */
  scrollRef?: React.Ref<ScrollBoxHandle>;
  /**
   * 在命令行上鼠标选择（全屏）：将 `/<name> ` 填入
   * 输入框——相当于 Tab 补全的鼠标操作。独立
   * 渲染（i18n 验证器）时缺失：行渲染与之前完全相同。
   */
  onCommandPick?: (name: string) => void;
}): React.ReactNode {
  const chrome = commands.filter((command) => !command.skill);
  const primaryShortcuts = (
    <Box flexDirection="column" width={26} flexShrink={0}>
      <Box>
        <Text dimColor>{t('help-for-commands')}</Text>
      </Box>
      <Box>
        <Text dimColor>{t('help-this-help')}</Text>
      </Box>
      <Box>
        <Text dimColor>{t('help-verbose-output', { key: primaryComboString('transcript') })}</Text>
      </Box>
      <Box>
        <Text dimColor>{t('help-open-trajectory', { key: primaryComboString('trajectory') })}</Text>
      </Box>
      <Box>
        <Text dimColor>{t('help-search-history', { key: primaryComboString('history') })}</Text>
      </Box>
      <Box>
        <Text dimColor>{t('help-interrupt')}</Text>
      </Box>
      <Box>
        <Text dimColor>{t('help-exit')}</Text>
      </Box>
      <Box>
        <Text dimColor>{t('help-redraw', { key: primaryComboString('redraw') })}</Text>
      </Box>
    </Box>
  );
  const secondaryShortcuts = (
    <Box flexDirection="column" width={24} flexShrink={0}>
      <Box>
        <Text dimColor>{t('help-clear-input')}</Text>
      </Box>
      <Box>
        <Text dimColor>{t('help-history-nav')}</Text>
      </Box>
      <Box>
        <Text dimColor>{t('help-move-cursor')}</Text>
      </Box>
      <Box>
        <Text dimColor>{t('help-word-jumps', { mod: modLabel })}</Text>
      </Box>
      <Box>
        <Text dimColor>{t('help-complete-command')}</Text>
      </Box>
      <Box>
        <Text dimColor>{t('help-cycle-mode')}</Text>
      </Box>
      <Box>
        <Text dimColor>{t('help-open-editor', { key: primaryComboString('editor') })}</Text>
      </Box>
      <Box>
        <Text dimColor>{t('help-fold-todos', { key: primaryComboString('todoFold') })}</Text>
      </Box>
    </Box>
  );
  const commandRows = chrome.map((command) => (
    <HelpCommandRow key={command.name} command={command} onPick={onCommandPick} />
  ));
  const compactCommandRows = chrome.map((command) => (
    <HelpCommandRow key={command.name} command={command} onPick={onCommandPick} />
  ));
  const commandList = (
    <Box flexDirection="column" flexShrink={0}>
      <Text dimColor>{t('help-commands-title')}</Text>
      {commandRows}
    </Box>
  );
  // 面板底色：这是唯一一层"盖在转录上"的文本浮层。OverlayAbove 的
  // occlusionColor 只在背后有终端图片时才提升为背景色，纯文本面板因此是
  // 透明的——不开底色的话转录文字会从列缝里透出来，和菜单叠成一片乱码。
  // 带 backgroundColor 的 Box 会填满自身矩形（paintsOwnRect），关闭面板后由
  // log-update 的整区 diff 负责把被盖住的转录还原。
  const content = (
    <Box paddingX={2} flexDirection="row" gap={4} backgroundColor="toolCardBackground">
      {primaryShortcuts}
      {secondaryShortcuts}
      <Box flexDirection="column" flexShrink={1}>
        {commandList}
      </Box>
    </Box>
  );

  // 独立渲染（尤其是 i18n 验证器）保留历史的
  // 固有高度布局。真实的提示覆盖层会提供显式的
  // 高度，使增长的命令注册表无法逃出终端。
  if (viewportHeight === undefined) return content;

  const compact = viewportWidth !== undefined && viewportWidth < 72;

  return (
    <Box height={viewportHeight} flexDirection="column" backgroundColor="toolCardBackground">
      {compact ? (
        <ScrollBox ref={scrollRef} flexDirection="column" flexGrow={1} flexShrink={1} paddingX={2}>
          {/* Below 72 columns the two fixed shortcut columns would consume
              almost the whole screen. Stack every section into one reachable
              viewport instead of squeezing the command list to zero width. */}
          {primaryShortcuts}
          {secondaryShortcuts}
          <Text dimColor>{t('help-commands-title')}</Text>
          {compactCommandRows}
        </ScrollBox>
      ) : (
        <Box paddingX={2} flexDirection="row" gap={4} flexGrow={1}>
          {primaryShortcuts}
          {secondaryShortcuts}
          {/* Keep the shortcut reference stable while only the unbounded
              command registry moves. This avoids a mostly-empty left side
              after scrolling deep into the command list. */}
          <ScrollBox ref={scrollRef} flexDirection="column" flexGrow={1} flexShrink={1}>
            {commandList}
          </ScrollBox>
        </Box>
      )}
      <Box paddingX={2} flexShrink={0}>
        <Text dimColor wrap="truncate-end">
          {t('help-scroll-hint')}
        </Text>
      </Box>
    </Box>
  );
}

/** 一行 `/name — description`；当宿主接入选择处理器时可点击
 *  （悬停背景）——菜单本身就是控制面。 */
function HelpCommandRow({
  command,
  onPick,
}: {
  command: LocalCommand;
  onPick?: (name: string) => void;
}): React.ReactNode {
  const [hovered, setHovered] = React.useState(false);
  const clickable = onPick !== undefined;
  return (
    <Box
      flexShrink={0}
      onClick={clickable ? () => onPick(command.name) : undefined}
      onMouseEnter={clickable ? (): void => setHovered(true) : undefined}
      onMouseLeave={clickable ? (): void => setHovered(false) : undefined}
      backgroundColor={clickable && hovered ? 'userMessageBackgroundHover' : undefined}
    >
      <Text dimColor wrap="truncate-end">
        /{command.name} - {localizedDescription(command)}
      </Text>
    </Box>
  );
}
