// UI/TUI/src/components/LoadedContextPanel.tsx
import React from 'react';

import { t } from '../i18n';
import { summarizeLoadedContext, truncateContextText } from '../lib/loaded-context';
import type { LoadedContext, LoadedContextEntry } from '../view/runtime';
import { Box, Text } from '../ui';

/** 一个具名条目（节或动态上下文）及其完整文本。 */
function Entry({ entry }: { entry: LoadedContextEntry }): React.ReactNode {
  return (
    <Box flexDirection="column">
      <Text bold dimColor>
        {entry.name}
      </Text>
      <Text dimColor wrap="wrap">
        {truncateContextText(entry.text)}
      </Text>
    </Box>
  );
}

/** 展开面板内带标题的一组行。 */
function Group({ title, children }: { title: string; children: React.ReactNode }): React.ReactNode {
  return (
    <Box flexDirection="column" marginTop={1}>
      <Text bold color="subtle">
        {title}
      </Text>
      <Box flexDirection="column" paddingLeft={2}>
        {children}
      </Box>
    </Box>
  );
}

/**
 * 启动上下文面板：折叠为一行摘要，展示新对话将为当前 agent
 * 加载的内容（系统提示词分段、工作区指令文件、动态上下文、
 * 技能目录、工具），可用 Ctrl+P 展开为分组详情。
 * `/context` 本地命令仍会以对话记录报告的形式打印相同详情。
 * 该面板仅在对话记录仍为空时渲染——第一条消息的行
 * 出现后接管。快照为空时不渲染任何内容。
 * @param context - 通道的已加载上下文快照。
 * @param open - 是否显示分组详情。
 * @param onToggle - 翻转 `open`；由 Ctrl+P 键绑定触发。
 */
export function LoadedContextPanel({
  context,
  open,
  onToggle,
}: {
  context: LoadedContext;
  open: boolean;
  onToggle: () => void;
}): React.ReactNode {
  const summary = summarizeLoadedContext(context);
  const [hovered, setHovered] = React.useState(false);
  if (summary === '') return null;
  return (
    <Box flexDirection="column" marginTop={1} marginBottom={1}>
      <Box
        paddingX={1}
        backgroundColor={open || hovered ? 'userMessageBackgroundHover' : undefined}
        onClick={onToggle}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
      >
        <Text bold={open} wrap="truncate">
          {open ? 'v' : '>'}{' '}
          <Text dimColor>
            （Ctrl+P{open ? t('context-panel-collapse') : t('context-panel-expand')}）
          </Text>{' '}
          {t('context-loaded')} | {summary}
        </Text>
      </Box>
      {open && (
        <Box flexDirection="column" paddingX={1} paddingTop={1}>
          {context.sections.length > 0 && (
            <Group title={t('context-panel-sections', { n: context.sections.length })}>
              {context.sections.map((section) => (
                <Entry key={section.name} entry={section} />
              ))}
            </Group>
          )}
          {context.files.length > 0 && (
            <Group title={t('context-panel-files', { n: context.files.length })}>
              {context.files.map((file) => (
                <Text key={file.displayPath} dimColor>
                  {file.displayPath}
                </Text>
              ))}
            </Group>
          )}
          {context.contexts.length > 0 && (
            <Group title={t('context-panel-runtime', { n: context.contexts.length })}>
              {context.contexts.map((entry) => (
                <Entry key={entry.name} entry={entry} />
              ))}
            </Group>
          )}
          {context.skills.length > 0 && (
            <Group title={t('context-panel-skills', { n: context.skills.length })}>
              {context.skills.map((skill) => (
                <Box key={skill.name} flexDirection="column">
                  <Text bold dimColor>
                    {skill.name}
                  </Text>
                  <Text dimColor wrap="wrap">
                    {skill.description}
                  </Text>
                </Box>
              ))}
            </Group>
          )}
          {context.tools.length > 0 && (
            <Group title={t('context-panel-tools', { n: context.tools.length })}>
              {context.tools.map((tool) => (
                <Box key={tool.name} flexDirection="column">
                  <Text bold dimColor>
                    {tool.name}
                  </Text>
                  <Text dimColor wrap="wrap">
                    {truncateContextText(tool.description, 160)}
                  </Text>
                </Box>
              ))}
            </Group>
          )}
          <Text dimColor>| /context</Text>
        </Box>
      )}
    </Box>
  );
}
