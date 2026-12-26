// src/modules/tools/run_code/sdk.ts
// PTC 的系统提示附加段：静态指令从 agent/prompt/ptc/ 加载，运行时只拼接工具签名与条件片段。
// 输出必须字节稳定（工具按名字排序、固定格式），否则会破坏前缀缓存。

import type { Environment } from '../../../core/types';
import { loadPromptFileOrNull, renderTemplate } from '../../context/prompt-loader';
import { isPtcForbiddenTool, PTC_FORBIDDEN_TOOL_LABEL } from './forbidden';
import { buildToolSignature } from './runtime/schema';
import { buildUiDeclarations } from './ui/catalog';

interface PtcToolSchema {
  name: string;
  description: string;
  inputSchema?: unknown;
  annotations?: Record<string, unknown>;
}

/** 与 context/compiler 的 PromptExtraSection 结构兼容（避免 tools → context 的运行时依赖） */
interface PtcPromptSection {
  id: string;
  title: string;
  content: string;
}

interface BuildPtcPromptInput {
  env: Environment;
  uiEnabled: boolean;
  /** 是否允许内嵌页面引用外部 CDN 资源（决定提示词与运行时拦截口径） */
  allowCdn: boolean;
  /** 超级PTC：决定运行时规则与完全体用法段 */
  fullAccess: boolean;
  tools: PtcToolSchema[];
}

/** 生成系统提示附加段；提示词文件缺失或不该出现 PTC 时返回 null。 */
export function buildPtcPromptExtras(input: BuildPtcPromptInput): PtcPromptSection | null {
  const template = loadPromptFileOrNull(input.env, 'ptc/main.md');
  if (!template) return null;

  const tools = input.tools
    .filter((tool) => !isPtcForbiddenTool(tool.name))
    .slice()
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  const signatures =
    tools.length > 0
      ? tools.map((tool) => `- \`${buildToolSignature(tool.name, tool.inputSchema)}\``).join('\n')
      : '（当前没有可用工具）';

  const inlinePage = input.uiEnabled
    ? (
        loadPromptFileOrNull(
          input.env,
          input.allowCdn ? 'ptc/inline-page-cdn.md' : 'ptc/inline-page-local.md',
        ) ?? ''
      ).trim()
    : '';

  const hasWeb = tools.some((tool) => tool.name === 'web');
  const hasTerminal = tools.some((tool) => tool.name === 'terminal');
  let toolReturnShape = '';
  if (hasWeb || hasTerminal) {
    const parts = [loadPromptFileOrNull(input.env, 'ptc/tool-returns-header.md') ?? ''];
    if (hasWeb) parts.push(loadPromptFileOrNull(input.env, 'ptc/tool-returns-web.md') ?? '');
    if (hasTerminal)
      parts.push(loadPromptFileOrNull(input.env, 'ptc/tool-returns-terminal.md') ?? '');
    parts.push(loadPromptFileOrNull(input.env, 'ptc/tool-returns-tail.md') ?? '');
    toolReturnShape = parts
      .filter((part) => part.trim() !== '')
      .join('\n')
      .trimEnd();
  }

  let uiSection = '';
  if (input.uiEnabled) {
    const uiTemplate = loadPromptFileOrNull(input.env, 'ptc/ui-sdk.md');
    if (uiTemplate) {
      uiSection = renderTemplate(uiTemplate, { UI_DECLARATIONS: buildUiDeclarations() }).trimEnd();
      const footer = loadPromptFileOrNull(input.env, 'ptc/ui-footer.md');
      if (footer) uiSection += `\n\n${footer.trim()}`;
    }
  } else {
    uiSection = loadPromptFileOrNull(input.env, 'ptc/ui-disabled.md')?.trim() ?? '';
  }

  const runtimeRules = input.fullAccess
    ? (loadPromptFileOrNull(input.env, 'ptc/runtime-full.md') ?? '').trim()
    : (loadPromptFileOrNull(input.env, 'ptc/runtime-sandbox.md') ?? '').trim();

  let content = renderTemplate(template, {
    TOOL_SIGNATURES: signatures,
    INLINE_PAGE: inlinePage,
    PTC_FORBIDDEN_LABEL: PTC_FORBIDDEN_TOOL_LABEL,
    TOOL_RETURN_SHAPE: toolReturnShape,
    UI_SECTION: uiSection,
    RUNTIME_RULES: runtimeRules,
  }).trimEnd();

  if (input.fullAccess) {
    const superPtc = loadPromptFileOrNull(input.env, 'ptc/super.md');
    if (superPtc && superPtc.trim() !== '') content += `\n\n${superPtc.trim()}`;
    const recipes = loadPromptFileOrNull(input.env, 'ptc/ai-recipes.md');
    if (recipes && recipes.trim() !== '') content += `\n\n${recipes.trim()}`;
  }

  return {
    id: 'ptc-sdk',
    title: 'PTC',
    content,
  };
}
