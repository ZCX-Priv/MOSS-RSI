// src/modules/tools/run_code/index.ts
// PTC（工具调用程序 + Intelligent UI）唯一入口工具。
//
// wire 始终为混合模式：原生工具 + run_code；提示词主推并行/多步任务使用 PTC。
//
// 本工具负责：
//   1. 参数/长度/命名空间预检（早失败，不启动子进程）；
//   2. 生成可见工具 allowlist 与并发安全表；
//   3. 调用 runtime/host.ts（Bun 子进程 + JSON-RPC + 超时/中止/限额）；
//   4. 净化 UISpec、组装 ToolResult 与 metadata.codeRun（供 RunCodeCard/历史回放）。
//
// 硬限制：程序内禁止调用 ask / agent / todo；这三项不会注入子进程 tools，访问即报错。

import { existsSync, readFileSync, statSync } from 'node:fs';

import { type ConfigService, ServiceNames } from '../../../core/types';
import type { MCPManager, ToolRegistry } from '../../contracts';
import type { ToolContext, ToolResult, ToolResultContent } from '../types';
import { isPtcForbiddenTool } from './forbidden';
import { type CodeRunCallRecord, runCodeProgram } from './runtime/host';
import type { CodeFailureKind, CodeValue } from './runtime/protocol';
import { validateToolArguments } from './runtime/schema';
import type { UIDiagnostic, UINode, UISpec } from './ui/spec';
import { validateUISpec } from './ui/validate';

interface RunCodeParams {
  code?: unknown;
  page?: unknown;
  description?: unknown;
  timeoutMs?: unknown;
}

/** 内嵌页面（Intelligent UI）：html 流式渲染；tsx 生成完成后编译渲染 */
interface CodeRunPage {
  mode: 'html' | 'tsx';
  source: string;
  title?: string;
  height?: number;
}

interface CodeRunMetadata {
  version: 1;
  /** 输出类型：纯文本 / 纯页面 / 规格界面 / 界面+工具混合 */
  kind: 'text' | 'page' | 'ui' | 'hybrid';
  description: string;
  logs: string[];
  calls: CodeRunCallRecord[];
  callsTruncated?: boolean;
  uiSpec?: UISpec;
  uiDiagnostics?: UIDiagnostic[];
  /** 界面因诊断未渲染（严格模式：任意诊断都视为构建失败） */
  uiFailed?: boolean;
  /** 是否含内嵌页面（源码以 toolCall.arguments 为渲染真相，metadata 不重复存储） */
  hasPage?: boolean;
  /** 智能界面 Embed 的 TSX 编译产物（按节点 __embedId 索引） */
  uiEmbedScripts?: Record<string, string>;
  /** tsx 页面的编译产物（CJS 文本；html 模式没有） */
  pageScript?: string;
  /** 完整返回值文本（供结果区展示，不再按长度裁剪） */
  valuePreview?: string;
  /** 嵌套工具回传的截图路径（最多 2 张） */
  images?: Array<{ path: string; mimeType: string }>;
  durationMs: number;
  truncated?: boolean;
}

/** 单张回传截图上限：超过只保留路径，避免请求体膨胀 */
const MAX_NESTED_IMAGE_BYTES = 1.5 * 1024 * 1024;
/** 单页源码上限（字符）：防止生成阶段把会话 JSON 撑爆 */
const MAX_PAGE_SOURCE_CHARS = 300_000;

export default {
  async execute(params: unknown, ctx: ToolContext): Promise<ToolResult> {
    const p = (params ?? {}) as RunCodeParams;
    const config = ctx.services.tryResolve<ConfigService>(ServiceNames.CONFIG_SERVICE);
    if (!config) return err('run_code 不可用：配置服务未注册');
    const ptc = config.getAppConfig().agent.ptc;
    if (!ptc.enabled) {
      return err('PTC 未启用（config.agent.ptc.enabled=false）。请在设置 → 工具 → PTC 中开启。');
    }
    const fullAccess = ptc.fullAccess === true;
    const maxNestedDepth = ptc.maxNestedDepth ?? 2;
    const maxConcurrentPrograms = ptc.maxConcurrentPrograms ?? 4;

    const code = typeof p.code === 'string' ? p.code : '';
    const pageParsed = normalizePage(p.page);
    if (pageParsed.error) return err(pageParsed.error);
    const page = pageParsed.page;
    if (!page && code.trim() === '') return err('参数 code 与 page 至少提供一个');
    if (code.length > ptc.maxCodeChars) {
      return err(
        `程序源码长度 ${code.length} 超过上限 ${ptc.maxCodeChars}（config.agent.ptc.maxCodeChars）`,
      );
    }
    if (page && !ptc.uiEnabled) {
      return err(
        '内嵌页面已关闭（config.agent.ptc.uiEnabled=false）。请在设置 → 工具 → 启用智能界面中开启。',
      );
    }

    // ---- 嵌套深度：顶层算第 1 层；0 = 不限制 ----
    const codeDepth = (ctx.codeDepth ?? 0) + 1;
    if (exceedsNestedDepth(codeDepth, maxNestedDepth)) {
      return err(
        `PTC 嵌套深度超限（当前第 ${codeDepth} 层，上限 ${maxNestedDepth} 层）。` +
          '请减少嵌套，或在 设置 → 工具 → PTC 中调整「最大嵌套层数」（0 = 不限制）。',
      );
    }
    const description =
      typeof p.description === 'string' && p.description.trim() !== ''
        ? p.description.trim().slice(0, 200)
        : page
          ? '交互页面'
          : '代码程序';

    // ---- 命名空间预检（advisory：早失败，避免无意义子进程启动） ----
    if (referencesNamespace(code, 'team')) {
      return err(
        '程序引用了 team 命名空间，但 Agent Teams 编排尚未实现。请改用 tools.*；子代理请在主流程直接调用原生 agent 工具。',
      );
    }
    const usesUi = referencesNamespace(code, 'ui');
    if (usesUi && !ptc.uiEnabled) {
      return err('程序引用了 ui 命名空间，但智能界面已关闭（config.agent.ptc.uiEnabled=false）。');
    }

    // ---- tsx 页面：服务端编译 ----
    // 前端只负责渲染编译产物，避免浏览器运行时动态加载编译器导致的 dev 整页刷新。
    let pageScript: string | undefined;
    if (page && page.mode === 'tsx') {
      const compiled = await compileTsxPage(page.source);
      if (!compiled.ok)
        return err(`TSX 编译失败：${compiled.error}。请修复 TSX 源码后重新调用 run_code。`);
      pageScript = compiled.js;
      if (!ptc.allowCdn) {
        const externals = findExternalPageImports(pageScript);
        if (externals.length > 0) {
          return err(
            `CDN 资源已禁用：page.mode="tsx" 不能 import ${externals.join('、')}。` +
              '请在设置 → 工具 → PTC 中开启“允许 CDN 资源”，或改用内置 React 实现。',
          );
        }
      }
    }

    // ---- 纯页面调用：页面源码即全部内容，不启动子进程 ----
    if (code.trim() === '' && page) {
      const pageMeta: CodeRunMetadata = {
        version: 1,
        kind: 'page',
        description,
        logs: [],
        calls: [],
        hasPage: true,
        ...(pageScript ? { pageScript } : {}),
        durationMs: 0,
      };
      return {
        content: [{ type: 'text', text: `已渲染交互页面：${description}` }],
        metadata: { codeRun: pageMeta },
      };
    }

    // ---- 可见工具与并发安全表 ----
    const registry = ctx.services.tryResolve<ToolRegistry>(ServiceNames.TOOL_REGISTRY);
    if (!registry) return err('run_code 不可用：工具注册表未注册');
    const mcpManager = ctx.services.tryResolve<MCPManager>(ServiceNames.MCP_MANAGER);

    const builtinTools = registry
      .listSchemas()
      .filter((t) => !isPtcForbiddenTool(t.name))
      .filter((t) => !ctx.toolAllowlist || ctx.toolAllowlist.includes(t.name));
    let mcpTools: Array<{
      name: string;
      description: string;
      inputSchema: unknown;
      annotations: Record<string, unknown> | undefined;
    }> = [];
    try {
      // 受限白名单场景（模型建档等）：不暴露任何 MCP 工具
      mcpTools = ctx.toolAllowlist
        ? []
        : (mcpManager?.listTools() ?? []).map((t) => ({
            name: `mcp__${t.server}__${t.name}`,
            description: `[MCP:${t.server}] ${t.description ?? t.name}`,
            inputSchema: t.inputSchema,
            annotations: t.annotations as Record<string, unknown> | undefined,
          }));
    } catch (error) {
      ctx.logger.warn('run_code: list MCP tools failed', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
    const bindings = [...builtinTools.map((t) => t.name), ...mcpTools.map((t) => t.name)];

    // 参数 Schema 表：宿主分发前校验（缺必填/类型错/字符串化 JSON 在程序内可 catch）
    const schemaByName = new Map<string, unknown>();
    for (const t of builtinTools) schemaByName.set(t.name, t.inputSchema);
    for (const t of mcpTools) schemaByName.set(t.name, t.inputSchema);

    const safe = new Map<string, boolean>();
    for (const t of builtinTools) {
      safe.set(
        t.name,
        t.annotations?.readOnlyHint === true && t.annotations?.destructiveHint !== true,
      );
    }
    for (const t of mcpTools) {
      safe.set(
        t.name,
        t.annotations?.readOnlyHint === true && t.annotations?.destructiveHint !== true,
      );
    }

    const invokeTool = ctx.invokeTool;
    if (!invokeTool) {
      return err('run_code 必须在 Agent 会话中执行（缺少嵌套工具调用通道 invokeTool）');
    }
    // 嵌套 run_code 需要知道父程序深度；宿主只负责透传，深度判断在本工具入口完成。
    const invokeWithDepth = (
      name: string,
      args: unknown,
      opts: { callId: string; signal: AbortSignal },
    ): Promise<ToolResult> => invokeTool(name, args, { ...opts, codeDepth });

    // ---- 执行预算 ----
    const configTimeout =
      typeof ctx.toolConfig?.defaultTimeoutMs === 'number' &&
      Number.isFinite(ctx.toolConfig.defaultTimeoutMs) &&
      ctx.toolConfig.defaultTimeoutMs > 0
        ? ctx.toolConfig.defaultTimeoutMs
        : ptc.timeoutMs;
    const requested =
      typeof p.timeoutMs === 'number' && Number.isFinite(p.timeoutMs) ? p.timeoutMs : configTimeout;
    const timeoutMs = Math.max(1_000, Math.min(600_000, Math.round(requested)));

    const hostResult = await runCodeProgram({
      program: code,
      bindings,
      cwd: ctx.cwd,
      limits: {
        timeoutMs,
        maxCodeChars: ptc.maxCodeChars,
        maxParallelSubCalls: ptc.maxParallelSubCalls,
        maxConcurrentPrograms,
      },
      uiEnabled: ptc.uiEnabled,
      fullAccess,
      signal: ctx.signal,
      invokeTool: invokeWithDepth,
      isConcurrencySafe: (name) => safe.get(name) === true,
      validateCall: (name, args) => validateToolArguments(name, args, schemaByName.get(name)),
      onProgress: ctx.onRunCodeProgress,
      logger: ctx.logger,
    });

    // ---- UI 净化 ----
    const builderDiagnostics = normalizeDiagnostics(hostResult.uiDiagnostics);
    const validation =
      hostResult.ui !== undefined
        ? validateUISpec(hostResult.ui)
        : { diagnostics: [], fatal: false };
    const uiDiagnostics = [...builderDiagnostics, ...validation.diagnostics];
    // 严格模式：任意诊断（含 warning）都视为界面构建失败——不渲染 UI，按标准工具错误回传，
    // 由模型根据诊断修正后重新调用。只有零诊断的规格才允许进入前端。
    const uiFailed = validation.fatal || uiDiagnostics.length > 0;
    const uiSpec = uiFailed ? undefined : validation.spec;

    // ---- 智能界面 Embed：TSX 服务端编译（HTML 直接渲染） ----
    let uiEmbedScripts: Record<string, string> | undefined;
    if (uiSpec) {
      const embeds = await compileUiEmbeds(uiSpec, ptc.allowCdn);
      if (!embeds.ok) return err(embeds.error);
      uiEmbedScripts = embeds.scripts;
    }

    const hostFailed = !!hostResult.error;
    const kind: CodeRunMetadata['kind'] = hostFailed
      ? 'text'
      : uiSpec
        ? hostResult.nestedCalls > 0
          ? 'hybrid'
          : 'ui'
        : page
          ? hostResult.nestedCalls > 0
            ? 'hybrid'
            : 'page'
          : 'text';

    // ---- 文本结果 ----
    const maxLogChars =
      typeof ctx.toolConfig?.maxOutputChars === 'number' &&
      Number.isFinite(ctx.toolConfig.maxOutputChars) &&
      ctx.toolConfig.maxOutputChars >= 1000
        ? Math.min(200_000, Math.trunc(ctx.toolConfig.maxOutputChars))
        : 32 * 1024;
    const text = formatResultText({
      kind,
      hostFailed,
      error: hostResult.error,
      value: hostResult.value,
      valueWarnings: hostResult.valueWarnings,
      logs: hostResult.logs,
      uiDiagnostics,
      uiFailed,
      durationMs: hostResult.durationMs,
      description,
      maxLogChars,
    });

    // ---- metadata（预览完全放开，不做任何长度裁剪） ----
    const valuePreview =
      !hostFailed && hostResult.value !== undefined ? formatValue(hostResult.value) : undefined;
    const metadata: CodeRunMetadata = {
      version: 1,
      kind,
      description,
      logs: hostResult.logs,
      calls: hostResult.calls,
      ...(hostResult.callsTruncated ? { callsTruncated: true } : {}),
      ...(uiSpec ? { uiSpec } : {}),
      ...(uiFailed ? { uiFailed: true } : {}),
      ...(uiEmbedScripts ? { uiEmbedScripts } : {}),
      ...(page ? { hasPage: true } : {}),
      ...(pageScript ? { pageScript } : {}),
      ...(uiDiagnostics.length > 0 ? { uiDiagnostics } : {}),
      ...(valuePreview ? { valuePreview } : {}),
      ...(hostResult.images && hostResult.images.length > 0 ? { images: hostResult.images } : {}),
      durationMs: hostResult.durationMs,
      ...(hostResult.truncated ? { truncated: true } : {}),
    };

    // 嵌套截图回传：让模型在 run_code 结果里直接看到最后一帧
    const content: ToolResultContent[] = [{ type: 'text', text }];
    let attached = 0;
    for (const image of hostResult.images ?? []) {
      try {
        if (!existsSync(image.path)) continue;
        const st = statSync(image.path);
        if (!st.isFile() || st.size <= 0 || st.size > MAX_NESTED_IMAGE_BYTES) continue;
        content.push({
          type: 'image',
          source: { data: readFileSync(image.path).toString('base64'), mimeType: image.mimeType },
          path: image.path,
        });
        attached += 1;
      } catch {
        // 单张图片读取失败不影响程序结果
      }
    }
    if (attached > 0) {
      content[0] = { type: 'text', text: `${text}\n（附带回传截图 ${attached} 张）` };
    }

    return {
      content,
      isError: hostFailed || uiFailed,
      metadata: { codeRun: metadata },
    };
  },
};

function err(message: string): ToolResult {
  return { content: [{ type: 'text', text: `Error: ${message}` }], isError: true };
}

/** 深度口径：顶层算第 1 层；maxNestedDepth=0 表示不限制。 */
export function exceedsNestedDepth(depth: number, maxNestedDepth: number): boolean {
  return maxNestedDepth > 0 && depth > maxNestedDepth;
}

/**
 * 轻量命名空间引用扫描：只做「早失败提示」，不是语义分析。
 * 先剥离注释、字符串与模板字面量，避免文本内容误触发；再用负向断言排除 `obj.ui.x` 这类成员访问。
 */
export function referencesNamespace(code: string, name: string): boolean {
  const cleaned = stripNonCode(code);
  return new RegExp(`(?<![.\\w$])${name}\\s*(?:\\.|\\[)`).test(cleaned);
}

/** 剥离注释/字符串/模板字面量（保留换行与空白，便于正则近似匹配） */
function stripNonCode(code: string): string {
  let out = '';
  let i = 0;
  const n = code.length;
  while (i < n) {
    const ch = code[i];
    const next = code[i + 1];
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < n && code[i] !== '\n') i += 1;
      out += '\n';
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < n && !(code[i] === '*' && code[i + 1] === '/')) i += 1;
      i += 2;
      out += ' ';
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      const quote = ch;
      i += 1;
      while (i < n) {
        if (code[i] === '\\') {
          i += 2;
          continue;
        }
        if (code[i] === quote) {
          i += 1;
          break;
        }
        i += 1;
      }
      out += ' ';
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

/** react 家族由内置运行时提供，不算 CDN 依赖 */
const BUILTIN_PAGE_MODULES = new Set([
  'react',
  'react-dom',
  'react-dom/client',
  'react/jsx-runtime',
  'react/jsx-dev-runtime',
]);

/** 从编译后的 CJS 中提取外部 import（sucrase 静态 import 会变成 require("…")） */
function findExternalPageImports(js: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const re of [
    /\brequire\(\s*(["'])([^"']+)\1\s*\)/g,
    /\bimport\(\s*(["'])([^"']+)\1\s*\)/g,
  ]) {
    let match: RegExpExecArray | null;
    while ((match = re.exec(js)) !== null) {
      const spec = match[2];
      if (!spec || BUILTIN_PAGE_MODULES.has(spec) || seen.has(spec)) continue;
      seen.add(spec);
      out.push(spec);
    }
  }
  return out;
}

/** TSX → CJS（仅 tsx 页面使用；sucrase 动态加载，不影响后端启动） */
async function compileTsxPage(
  source: string,
): Promise<{ ok: true; js: string } | { ok: false; error: string }> {
  try {
    const { transform } = await import('sucrase');
    const result = transform(source, {
      transforms: ['typescript', 'jsx', 'imports'],
      jsxRuntime: 'classic',
      jsxPragma: 'React.createElement',
      jsxFragmentPragma: 'React.Fragment',
      production: true,
    });
    return { ok: true, js: result.code };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * 为 uiSpec 里的 Embed 节点编译 TSX（HTML 无需编译），并注入稳定的 __embedId。
 * mode/source 必须是字面量；绑定无法在服务端编译，直接返回工具错误。
 */
async function compileUiEmbeds(
  spec: UISpec,
  allowCdn: boolean,
): Promise<{ ok: true; scripts?: Record<string, string> } | { ok: false; error: string }> {
  const scripts: Record<string, string> = {};
  let seq = 0;
  let failed: string | undefined;

  const walk = async (node: UINode, path: string): Promise<void> => {
    if (failed) return;
    if (node.type === 'Embed') {
      const mode = node.props?.mode;
      const source = node.props?.source;
      if (mode !== 'html' && mode !== 'tsx') {
        failed = `Embed.mode 必须是 "html" 或 "tsx"（${path}）`;
        return;
      }
      if (typeof source !== 'string') {
        failed = `Embed.source 必须是字符串字面量（${path}）；不支持 $state/$expr 绑定`;
        return;
      }
      if (mode === 'tsx') {
        const compiled = await compileTsxPage(source);
        if (!compiled.ok) {
          failed = `Embed TSX 编译失败 @ ${path}：${compiled.error}。请修复后重新调用 run_code。`;
          return;
        }
        if (!allowCdn) {
          const externals = findExternalPageImports(compiled.js);
          if (externals.length > 0) {
            failed =
              `CDN 资源已禁用：Embed 不能 import ${externals.join('、')}（${path}）。` +
              '请开启“允许 CDN 资源”，或改用内置 React 实现。';
            return;
          }
        }
        const id = `e${seq++}`;
        node.props = { ...(node.props ?? {}), __embedId: id };
        scripts[id] = compiled.js;
      }
    }
    const children = node.children ?? [];
    for (let i = 0; i < children.length; i += 1) {
      const child = children[i];
      if (
        child &&
        typeof child === 'object' &&
        !Array.isArray(child) &&
        'type' in child &&
        typeof child.type === 'string'
      ) {
        await walk(child as UINode, `${path}.children[${i}]`);
      }
    }
  };

  await walk(spec.root, 'root');
  if (failed) return { ok: false, error: failed };
  return { ok: true, ...(seq > 0 ? { scripts } : {}) };
}

/** 内嵌页面参数净化：模式/源码/高度/标题 */
function normalizePage(raw: unknown): { page?: CodeRunPage; error?: string } {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) return { error: '参数 page 必须是对象' };
  const obj = raw as Record<string, unknown>;
  const mode = obj.mode;
  if (mode !== 'html' && mode !== 'tsx') return { error: "page.mode 必须是 'html' 或 'tsx'" };
  const source = typeof obj.source === 'string' ? obj.source : '';
  if (source.trim() === '') return { error: 'page.source 不能为空' };
  if (source.length > MAX_PAGE_SOURCE_CHARS) {
    return { error: `page.source 长度 ${source.length} 超过上限 ${MAX_PAGE_SOURCE_CHARS}` };
  }
  const heightRaw =
    typeof obj.height === 'number' && Number.isFinite(obj.height)
      ? Math.round(obj.height)
      : undefined;
  const height = heightRaw === undefined ? undefined : Math.max(240, Math.min(1200, heightRaw));
  const title =
    typeof obj.title === 'string' && obj.title.trim() !== ''
      ? obj.title.trim().slice(0, 200)
      : undefined;
  return {
    page: {
      mode,
      source,
      ...(title ? { title } : {}),
      ...(height !== undefined ? { height } : {}),
    },
  };
}

function normalizeDiagnostics(value: unknown): UIDiagnostic[] {
  if (!Array.isArray(value)) return [];
  const out: UIDiagnostic[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const d = item as Record<string, unknown>;
    if (typeof d.code !== 'string' || typeof d.path !== 'string') continue;
    out.push({
      code: d.code,
      path: d.path,
      ...(typeof d.detail === 'string' ? { detail: d.detail } : {}),
      severity: d.severity === 'error' ? 'error' : 'warning',
    });
    if (out.length >= 100) break;
  }
  return out;
}

interface FormatInput {
  kind: CodeRunMetadata['kind'];
  hostFailed: boolean;
  error?: { kind: CodeFailureKind; message: string };
  value?: CodeValue;
  valueWarnings?: Array<{ path: string; reason: string }>;
  logs: string[];
  uiDiagnostics: UIDiagnostic[];
  uiFailed: boolean;
  durationMs: number;
  description: string;
  maxLogChars: number;
}

/** 耗时人类可读化：<1s 用 ms，<60s 用 s，其余用 min（避免几十万毫秒不可读） */
function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '0ms';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)}s`;
  return `${(ms / 60_000).toFixed(ms < 600_000 ? 1 : 0)}min`;
}

function formatResultText(input: FormatInput): string {
  const parts: string[] = [];
  const duration = formatDuration(input.durationMs);

  if (input.hostFailed) {
    const e = input.error;
    parts.push(`[run_code] 执行失败（${e?.kind ?? 'exception'}，${duration}）`);
    parts.push(e?.message ?? 'unknown error');
    if (e?.kind === 'timeout') {
      parts.push(
        '程序已超过执行预算，子进程已被终止。可以拆分任务、减少嵌套调用或显式增大 timeoutMs。',
      );
    }
    if (e?.kind === 'abort') {
      parts.push('程序被用户/父 run 中止。');
    }
    if (e?.kind === 'capacity') {
      parts.push(
        '当前并发程序已满；可稍后重试，或在 设置 → 工具 → PTC 中调大「最大并发程序」（0 = 不限制）。',
      );
    }
    if (e?.kind === 'syntax') {
      parts.push('这是代码结构/语法问题：按上面的行号只修改对应语句，不要在未定位前整段重写。');
    }
    if (e?.kind === 'output-limit') {
      parts.push(
        '返回值超过协议帧硬上限（64MB，仅崩溃保护，不是输出预算）。请只返回必要字段，或先在程序内聚合/裁剪。',
      );
    }
  } else {
    if (input.uiFailed) {
      parts.push(`[run_code] 交互界面构建失败（未渲染，${duration}）`);
    } else if (input.kind === 'ui') {
      parts.push(`已渲染交互界面：${input.description}`);
    } else if (input.kind === 'page') {
      parts.push(`已渲染交互页面：${input.description}`);
    } else if (input.kind === 'hybrid') {
      parts.push(`程序完成（${duration}），已渲染交互界面：${input.description}`);
    } else {
      parts.push(`程序完成（${duration}）`);
    }
    if (input.value !== undefined) {
      parts.push(`返回值：\n${formatValue(input.value)}`);
    }
    if (
      !input.uiFailed &&
      input.kind === 'text' &&
      input.value === undefined &&
      input.logs.length === 0
    ) {
      parts.push('（无返回值、无日志）');
    }
  }

  if (input.uiFailed && input.uiDiagnostics.length === 0) {
    parts.push('界面规格未通过校验，已回退为文本结果。');
  }
  if (input.uiDiagnostics.length > 0) {
    const shown = input.uiDiagnostics
      .slice(0, 8)
      .map((d) => `${d.code} @ ${d.path}${d.detail ? `: ${d.detail}` : ''}`);
    parts.push(
      `[UI 诊断]\n${shown.join('\n')}${input.uiDiagnostics.length > 8 ? `\n… 共 ${input.uiDiagnostics.length} 条` : ''}`,
    );
  }
  if (input.hostFailed || input.uiFailed) {
    parts.push('请根据上述错误修复后重新调用 run_code，不要直接结束本轮。');
  }
  if (input.valueWarnings && input.valueWarnings.length > 0) {
    const shown = input.valueWarnings
      .slice(0, 8)
      .map((warning) => `${warning.path}: ${warning.reason}`);
    parts.push(
      `[返回值净化]\n${shown.join('\n')}${
        input.valueWarnings.length > 8 ? `\n… 共 ${input.valueWarnings.length} 条` : ''
      }`,
    );
  }
  if (input.logs.length > 0) {
    const text = input.logs.join('\n');
    const maxChars = input.maxLogChars;
    parts.push(
      text.length <= maxChars
        ? `--- 日志 ---\n${text}`
        : `--- 日志（仅末尾 ${maxChars} 字符）---\n…（前部日志已省略）\n${text.slice(-maxChars)}`,
    );
  }
  return parts.join('\n\n');
}

function formatValue(value: CodeValue): string {
  if (typeof value === 'string') return value;
  try {
    const pretty = JSON.stringify(value, null, 2);
    if (pretty.length <= 65_536) return pretty;
    // 大结果用紧凑 JSON：避免 pretty-print 的空白把上下文再撑大一圈
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}
