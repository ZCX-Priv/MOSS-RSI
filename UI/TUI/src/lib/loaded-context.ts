// UI/TUI/src/lib/loaded-context.ts
import { t } from '../i18n';
import type { LoadedContext } from '../view/runtime';

/** 每个条目的显示上限：`/context` 显示长文本的开头。 */
const CONTEXT_ENTRY_MAX_CHARS = 800;

/**
 * 为面板主体截断单个条目的文本。模型可见文本是
 * 事实来源；本地报告只约束自身的渲染。
 * @param text - 插值后的模型可见文本。
 * @param max - 字符上限，默认为 {@link CONTEXT_ENTRY_MAX_CHARS}。
 * @returns 该文本，或它的开头加上截断标记。
 */
export function truncateContextText(text: string, max = CONTEXT_ENTRY_MAX_CHARS): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max)}${t('context-truncated')}`;
}

/**
 * 已加载上下文快照的单行折叠摘要，仅列出
 * 非空分组（`${t('context-sections', { n: context.sections.length })} · ${t('context-files', { n: context.files.length })} · ${t('context-skills', { n: context.skills.length })} · ${t('context-tools', { n: context.tools.length })}`）。
 * @param context - 已加载的上下文快照。
 * @returns 摘要；当所有分组都为空时返回 `''`。
 */
export function summarizeLoadedContext(context: LoadedContext): string {
  const parts: string[] = [];
  if (context.sections.length > 0)
    parts.push(t('context-sections', { n: context.sections.length }));
  if (context.files.length > 0) parts.push(t('context-files', { n: context.files.length }));
  if (context.contexts.length > 0) parts.push(t('context-runtime', { n: context.contexts.length }));
  if (context.skills.length > 0) parts.push(t('context-skills', { n: context.skills.length }));
  if (context.tools.length > 0) parts.push(t('context-tools', { n: context.tools.length }));
  return parts.join(' | ');
}

/**
 * 为本地 `/context` 报告格式化已加载上下文快照。
 * 该报告保留原启动面板的分组和截断方式，
 * 而无需在转录头部保留第二个可展开界面。
 */
export function formatLoadedContextReport(context: LoadedContext): string[] {
  const lines: string[] = [];
  const appendEntry = (name: string, text: string, max = CONTEXT_ENTRY_MAX_CHARS): void => {
    lines.push(`  ${name}`);
    lines.push(
      ...truncateContextText(text, max)
        .split('\n')
        .map((line) => `    ${line}`),
    );
  };

  if (context.sections.length > 0) {
    lines.push(t('context-panel-sections', { n: context.sections.length }));
    for (const section of context.sections) appendEntry(section.name, section.text);
  }
  if (context.files.length > 0) {
    lines.push(t('context-panel-files', { n: context.files.length }));
    lines.push(...context.files.map((file) => `  ${file.displayPath}`));
  }
  if (context.contexts.length > 0) {
    lines.push(t('context-panel-runtime', { n: context.contexts.length }));
    for (const entry of context.contexts) appendEntry(entry.name, entry.text);
  }
  if (context.skills.length > 0) {
    lines.push(t('context-panel-skills', { n: context.skills.length }));
    for (const skill of context.skills) appendEntry(skill.name, skill.description);
  }
  if (context.tools.length > 0) {
    lines.push(t('context-panel-tools', { n: context.tools.length }));
    for (const tool of context.tools) appendEntry(tool.name, tool.description, 160);
  }

  return lines;
}
