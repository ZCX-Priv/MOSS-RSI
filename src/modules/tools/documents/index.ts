// src/modules/tools/documents/index.ts
// documents 工具：检索与维护 agent/documents 能力最佳实践文档库
// （list/search/read 读；write/patch/append/delete 写）。
// 文档根优先 ~/.moss/agent/documents（用户可增改），缺失时回退包内 agent/documents。
// 写入根只允许用户数据目录/工作台文档目录，永不写包内只读目录。
// 直接读数据目录，不受工作目录 roots 限制；所有路径限制在文档根内。

import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';

import { t } from '../../../core/i18n';
import type { Environment } from '../../../core/types';
import type { ToolContext, ToolResult } from '../types';

interface DocumentsParams {
  action?: string;
  topic?: string;
  query?: string;
  path?: string;
  content?: string;
  oldText?: string;
  newText?: string;
  replaceAll?: boolean;
}

/** 单次 search 的命中/文件上限与 read 字符上限（默认值，可被工具配置覆盖） */
const DEFAULT_MAX_SEARCH_MATCHES = 40;
const DEFAULT_MAX_SEARCH_FILES = 20;
const DEFAULT_MAX_READ_CHARS = 200_000;
const DEFAULT_LINE_PREVIEW_CHARS = 300;

/** 全部合法 action；写 action 使用可写根（永不写包内目录） */
const ACTION_SET = new Set(['list', 'search', 'read', 'write', 'patch', 'append', 'delete']);
const WRITE_ACTIONS = new Set(['write', 'patch', 'append', 'delete']);

function readLimit(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

function textResult(text: string, metadata?: Record<string, unknown>): ToolResult {
  return {
    content: [{ type: 'text', text }],
    ...(metadata ? { metadata } : {}),
  };
}

function errorResult(text: string): ToolResult {
  return { content: [{ type: 'text', text }], isError: true };
}

/** 剥离 UTF-8 BOM */
function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/** 文档根：工作台专属目录优先，其次用户数据目录，包内目录兜底 */
function resolveDocumentsRoot(env: Environment, workspaceId?: string): string | null {
  const workspaceDocs =
    workspaceId && /^[a-z0-9][a-z0-9-]*$/.test(workspaceId)
      ? join(env.dataDir, 'agent', 'workspace', workspaceId, 'documents')
      : null;
  const candidates = [
    ...(workspaceDocs ? [workspaceDocs] : []),
    join(env.dataDir, 'agent', 'documents'),
    ...(typeof env.packageRoot === 'string' && env.packageRoot !== ''
      ? [join(env.packageRoot, 'agent', 'documents')]
      : []),
  ];
  for (const candidate of candidates) {
    try {
      if (existsSync(candidate) && statSync(candidate).isDirectory()) return candidate;
    } catch {
      // 继续尝试下一个候选
    }
  }
  return null;
}

/**
 * 可写文档根：当前工作台已有 documents 目录时写工作台，否则写用户数据目录的全局文档库。
 * 不允许写安装包内目录（只读种子）；全局目录不存在时自动创建。
 */
function resolveWritableDocumentsRoot(env: Environment, workspaceId?: string): string | null {
  const workspaceDocs =
    workspaceId && /^[a-z0-9][a-z0-9-]*$/.test(workspaceId)
      ? join(env.dataDir, 'agent', 'workspace', workspaceId, 'documents')
      : null;
  if (workspaceDocs) {
    try {
      if (existsSync(workspaceDocs) && statSync(workspaceDocs).isDirectory()) return workspaceDocs;
    } catch {
      // 继续回退全局文档库
    }
  }
  const globalRoot = join(env.dataDir, 'agent', 'documents');
  try {
    mkdirSync(globalRoot, { recursive: true });
    return globalRoot;
  } catch {
    return null;
  }
}

/** 归一化相对路径：拒绝绝对路径、空段与 ../ 越界 */
function normalizeRelative(raw: string): string | null {
  if (isAbsolute(raw)) return null;
  const normalized = raw.replace(/\\/g, '/').trim();
  const segments = normalized.split('/').filter(Boolean);
  if (segments.length === 0) return null;
  if (segments.some((segment) => segment === '.' || segment === '..')) return null;
  return segments.join('/');
}

/** 写入路径解析：只接受文档根内的 .md 相对路径 */
function resolveWritableDocFile(
  root: string,
  rawPath: unknown,
): { rel: string; abs: string } | null {
  const raw = typeof rawPath === 'string' ? rawPath.trim() : '';
  if (!raw) return null;
  const rel = normalizeRelative(raw);
  if (!rel || !rel.toLowerCase().endsWith('.md')) return null;
  const abs = resolve(root, ...rel.split('/'));
  const relCheck = relative(root, abs).replace(/\\/g, '/');
  if (!relCheck || relCheck.startsWith('..') || isAbsolute(relCheck)) return null;
  return { rel, abs };
}

/** 递归收集 .md 文件（跳过隐藏项）；topic 为空时扫描整个文档根 */
function listMarkdownFiles(root: string, topic?: string): string[] {
  const base = topic ? resolve(root, ...topic.split('/')) : root;
  const relBase = relative(root, base).replace(/\\/g, '/');
  if (relBase.startsWith('..') || isAbsolute(relBase)) return [];

  const out: string[] = [];
  const walk = (dir: string): void => {
    let entries: string[] = [];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of entries) {
      if (name.startsWith('.')) continue;
      const full = join(dir, name);
      try {
        const st = statSync(full);
        if (st.isDirectory()) walk(full);
        else if (st.isFile() && name.toLowerCase().endsWith('.md')) out.push(full);
      } catch {
        // 单文件失败忽略
      }
    }
  };
  walk(base);
  return out.sort();
}

/** 读取首个一级标题作为文档说明 */
function firstHeading(text: string): string | null {
  for (const line of text.split(/\r?\n/)) {
    const match = /^#\s+(.+)$/.exec(line.trim());
    if (match) return match[1].trim();
  }
  return null;
}

/** 相对文档根的 posix 路径 */
function toRelative(root: string, file: string): string {
  return relative(root, file).replace(/\\/g, '/');
}

function runList(root: string, p: DocumentsParams): ToolResult {
  let topic: string | undefined;
  if (p.topic !== undefined && String(p.topic).trim() !== '') {
    const normalized = normalizeRelative(String(p.topic));
    if (!normalized) return errorResult(t('tools.documentsPathInvalid', { path: String(p.topic) }));
    topic = normalized;
  }

  const files = listMarkdownFiles(root, topic);
  if (files.length === 0) return errorResult(t('tools.documentsEmpty'));

  const lines = files.map((file) => {
    const rel = toRelative(root, file);
    let title: string | null = null;
    try {
      title = firstHeading(stripBom(readFileSync(file, 'utf8')));
    } catch {
      // 标题读取失败只显示路径
    }
    return `- ${rel}${title ? ` — ${title}` : ''}`;
  });

  return textResult(
    `${t('tools.documentsListHeader', { count: files.length })}:\n${lines.join('\n')}`,
    { action: 'list', count: files.length, ...(topic ? { topic } : {}) },
  );
}

function runSearch(
  root: string,
  p: DocumentsParams,
  limits: { maxMatches: number; maxFiles: number; linePreview: number },
): ToolResult {
  const query = typeof p.query === 'string' ? p.query.trim() : '';
  if (!query) return errorResult(t('tools.documentsQueryRequired'));

  const needle = query.toLowerCase();
  const files = listMarkdownFiles(root);
  const matches: string[] = [];
  let matchedFiles = 0;
  let truncated = false;

  outer: for (const file of files) {
    let text: string;
    try {
      text = stripBom(readFileSync(file, 'utf8'));
    } catch {
      continue;
    }
    const lines = text.split(/\r?\n/);
    let fileMatched = false;
    for (let index = 0; index < lines.length; index++) {
      if (!lines[index].toLowerCase().includes(needle)) continue;
      if (!fileMatched) {
        if (matchedFiles >= limits.maxFiles) {
          truncated = true;
          break outer;
        }
        matchedFiles += 1;
        fileMatched = true;
      }
      const trimmed = lines[index].trim();
      matches.push(
        `${toRelative(root, file)}:${index + 1}: ${trimmed.length > limits.linePreview ? `${trimmed.slice(0, limits.linePreview)}…` : trimmed}`,
      );
      if (matches.length >= limits.maxMatches) {
        truncated = true;
        break outer;
      }
    }
  }

  if (matches.length === 0) {
    return errorResult(t('tools.documentsNoMatches', { query }));
  }

  const suffix = truncated ? `\n\n${t('tools.documentsSearchTruncated')}` : '';
  return textResult(
    `${t('tools.documentsSearchHeader', { query, count: matches.length, files: matchedFiles })}:\n${matches.join('\n')}${suffix}`,
    { action: 'search', query, count: matches.length, files: matchedFiles, truncated },
  );
}

function runRead(root: string, p: DocumentsParams, maxReadChars: number): ToolResult {
  const rawPath = typeof p.path === 'string' ? p.path.trim() : '';
  if (!rawPath) return errorResult(t('tools.documentsPathRequired'));

  const rel = normalizeRelative(rawPath);
  if (!rel || !rel.toLowerCase().endsWith('.md')) {
    return errorResult(t('tools.documentsPathInvalid', { path: rawPath }));
  }

  const abs = resolve(root, ...rel.split('/'));
  const relCheck = relative(root, abs).replace(/\\/g, '/');
  if (!relCheck || relCheck.startsWith('..') || isAbsolute(relCheck)) {
    return errorResult(t('tools.documentsPathInvalid', { path: rawPath }));
  }
  if (!existsSync(abs)) {
    return errorResult(t('tools.documentsNotFound', { path: rel }));
  }

  let text: string;
  try {
    text = stripBom(readFileSync(abs, 'utf8'));
  } catch {
    return errorResult(t('tools.documentsNotFound', { path: rel }));
  }

  let truncated = false;
  if (text.length > maxReadChars) {
    text = `${text.slice(0, maxReadChars)}\n\n${t('tools.documentsReadTruncated', { max: String(maxReadChars) })}`;
    truncated = true;
  }

  return textResult(text, { action: 'read', path: rel, chars: text.length, truncated });
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** write：新建或整篇覆盖 */
function runWrite(root: string, p: DocumentsParams): ToolResult {
  if (typeof p.content !== 'string') return errorResult(t('tools.documentsContentString'));
  const target = resolveWritableDocFile(root, p.path);
  if (!target) {
    return errorResult(t('tools.documentsPathInvalid', { path: String(p.path ?? '') }));
  }
  try {
    const existed = existsSync(target.abs);
    if (existed && !statSync(target.abs).isFile()) {
      return errorResult(t('tools.documentsPathInvalid', { path: target.rel }));
    }
    mkdirSync(dirname(target.abs), { recursive: true });
    writeFileSync(target.abs, p.content, 'utf8');
    const bytes = Buffer.byteLength(p.content, 'utf8');
    return textResult(
      t(existed ? 'tools.documentsWriteOverwrote' : 'tools.documentsWriteCreated', {
        path: target.rel,
        bytes: String(bytes),
      }),
      { action: 'write', path: target.rel, bytes, created: !existed },
    );
  } catch (error) {
    return errorResult(t('tools.documentsWriteFailed', { message: errorMessage(error) }));
  }
}

/** append：追加到文末；文件不存在时创建 */
function runAppend(root: string, p: DocumentsParams): ToolResult {
  if (typeof p.content !== 'string') return errorResult(t('tools.documentsContentString'));
  const target = resolveWritableDocFile(root, p.path);
  if (!target) {
    return errorResult(t('tools.documentsPathInvalid', { path: String(p.path ?? '') }));
  }
  try {
    const existed = existsSync(target.abs);
    let existing = '';
    if (existed) {
      if (!statSync(target.abs).isFile()) {
        return errorResult(t('tools.documentsPathInvalid', { path: target.rel }));
      }
      existing = readFileSync(target.abs, 'utf8');
    }
    const separator = existing !== '' && !existing.endsWith('\n') ? '\n' : '';
    mkdirSync(dirname(target.abs), { recursive: true });
    writeFileSync(target.abs, `${existing}${separator}${p.content}`, 'utf8');
    const bytes = Buffer.byteLength(p.content, 'utf8');
    return textResult(t('tools.documentsAppended', { path: target.rel, bytes: String(bytes) }), {
      action: 'append',
      path: target.rel,
      bytes,
      created: !existed,
    });
  } catch (error) {
    return errorResult(t('tools.documentsWriteFailed', { message: errorMessage(error) }));
  }
}

/** patch：精确替换；默认要求 oldText 唯一命中 */
function runPatch(root: string, p: DocumentsParams): ToolResult {
  const oldText = typeof p.oldText === 'string' ? p.oldText : '';
  if (oldText === '') return errorResult(t('tools.documentsOldTextRequired'));
  if (typeof p.newText !== 'string') return errorResult(t('tools.documentsNewTextString'));
  const newText = p.newText;

  const target = resolveWritableDocFile(root, p.path);
  if (!target) {
    return errorResult(t('tools.documentsPathInvalid', { path: String(p.path ?? '') }));
  }
  if (!existsSync(target.abs)) {
    return errorResult(t('tools.documentsNotFound', { path: target.rel }));
  }

  try {
    if (!statSync(target.abs).isFile()) {
      return errorResult(t('tools.documentsPathInvalid', { path: target.rel }));
    }
    const text = readFileSync(target.abs, 'utf8');
    const count = text.split(oldText).length - 1;
    if (count === 0) {
      return errorResult(t('tools.documentsPatchNotFound', { path: target.rel }));
    }
    const replaceAll = p.replaceAll === true;
    if (count > 1 && !replaceAll) {
      return errorResult(
        t('tools.documentsPatchAmbiguous', { path: target.rel, count: String(count) }),
      );
    }
    const next = replaceAll
      ? text.split(oldText).join(newText)
      : text.replace(oldText, () => newText);
    writeFileSync(target.abs, next, 'utf8');
    const replaced = replaceAll ? count : 1;
    return textResult(t('tools.documentsPatched', { path: target.rel, count: String(replaced) }), {
      action: 'patch',
      path: target.rel,
      count: replaced,
    });
  } catch (error) {
    return errorResult(t('tools.documentsWriteFailed', { message: errorMessage(error) }));
  }
}

/** delete：送系统回收站；INDEX.md 是文档库入口，禁止删除 */
async function runDelete(root: string, p: DocumentsParams): Promise<ToolResult> {
  const target = resolveWritableDocFile(root, p.path);
  if (!target) {
    return errorResult(t('tools.documentsPathInvalid', { path: String(p.path ?? '') }));
  }
  if (target.rel.toLowerCase() === 'index.md') {
    return errorResult(t('tools.documentsDeleteIndexForbidden'));
  }
  if (!existsSync(target.abs)) {
    return errorResult(t('tools.documentsNotFound', { path: target.rel }));
  }
  try {
    if (!statSync(target.abs).isFile()) {
      return errorResult(t('tools.documentsDeleteDirectory', { path: target.rel }));
    }
    const { default: sendToTrash } = await import('trash');
    await sendToTrash([target.abs]);
    return textResult(t('tools.documentsDeleted', { path: target.rel }), {
      action: 'delete',
      path: target.rel,
    });
  } catch (error) {
    return errorResult(t('tools.documentsDeleteFailed', { message: errorMessage(error) }));
  }
}

export default function createExecute(env: Environment) {
  return {
    async execute(params: unknown, ctx: ToolContext): Promise<ToolResult> {
      const p = (params ?? {}) as DocumentsParams;
      const action = typeof p.action === 'string' ? p.action : '';
      if (!ACTION_SET.has(action)) {
        return errorResult(t('tools.documentsActionRequired'));
      }

      // 读 action 保留包内只读回退；写 action 只解析到用户可写目录。
      const writable = WRITE_ACTIONS.has(action);
      if (writable && (typeof p.path !== 'string' || p.path.trim() === '')) {
        return errorResult(t('tools.documentsPathRequired'));
      }
      const root = writable
        ? resolveWritableDocumentsRoot(env, ctx.workspaceId)
        : resolveDocumentsRoot(env, ctx.workspaceId);
      if (!root) return errorResult(t('tools.documentsRootUnavailable'));

      switch (action) {
        case 'list':
          return runList(root, p);
        case 'search':
          return runSearch(root, p, {
            maxMatches: readLimit(
              ctx.toolConfig?.maxSearchMatches,
              DEFAULT_MAX_SEARCH_MATCHES,
              1,
              200,
            ),
            maxFiles: readLimit(ctx.toolConfig?.maxSearchFiles, DEFAULT_MAX_SEARCH_FILES, 1, 100),
            linePreview: readLimit(
              ctx.toolConfig?.linePreviewChars,
              DEFAULT_LINE_PREVIEW_CHARS,
              50,
              1000,
            ),
          });
        case 'read':
          return runRead(
            root,
            p,
            readLimit(ctx.toolConfig?.maxReadChars, DEFAULT_MAX_READ_CHARS, 1000, 1_000_000),
          );
        case 'write':
          return runWrite(root, p);
        case 'append':
          return runAppend(root, p);
        case 'patch':
          return runPatch(root, p);
        case 'delete':
          return runDelete(root, p);
        default:
          return errorResult(t('tools.documentsActionRequired'));
      }
    },
  };
}
