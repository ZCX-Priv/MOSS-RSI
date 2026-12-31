// src/modules/tools/grep/index.ts
// grep 工具 execute 逻辑：按正则表达式搜索文件内容。
// 三种输出模式（content / files_with_matches / count）+ 上下文行 + smartCase +
// fixedStrings + multiline + type/glob 过滤 + offset 分页。
// 引擎：shared/search-core 异步 walker（gitignore 剪枝 / 8KB 头二进制检测 / AbortSignal）。
// 元数据见同目录 tool.json。

import { readFile, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import { Glob } from 'bun';

import { t } from '../../../core/i18n';
import { ServiceNames } from '../../../core/types';
import { mapWithConcurrency } from '../../../utils/concurrency';
import { stripBom } from '../../../utils/encoding';
import { resolveWorkerEntry, WorkerPool } from '../../../utils/worker-pool';
import type { FilesysService } from '../../contracts';
import { SYSTEM_SCOPE, systemRoot } from '../../filesys/roots';
import { ScanCache } from '../shared/scan-cache';
import {
  isBinaryBufferHead,
  readFileHead,
  SUPPORTED_TYPES,
  toDisplayPath,
  typeToGlobs,
  walkFiles,
} from '../shared/search-core';
import type { ToolContext, ToolResult } from '../types';

/** grep 专属文件列表缓存（独立实例；glob 不共享） */
const grepScanCache = new ScanCache({ ttlMs: 30_000, maxRoots: 2 });

const MAX_FILE_SIZE = 10 * 1024 * 1024;
/** multiline 模式单文件上限（整文件 exec，收紧防大文件回溯开销） */
const MAX_MULTILINE_FILE_SIZE = 1024 * 1024;
const MAX_LINE_DISPLAY = 500;
/** 正则长度上限，防止 LLM 注入超长模式 */
const MAX_PATTERN_LENGTH = 500;
/** files_with_matches 模式超出分页窗口后的额外缓冲（用于 mtime 排序近似） */
const FILES_BUFFER = 500;
/** grep worker 触发阈值：候选文件数 ≥64 时启用受控 worker 池（小搜索不付启动成本） */
const GREP_WORKER_MIN_FILES = 64;
const GREP_WORKER_BATCH = 16;
let grepWorkerPool: WorkerPool | null = null;
let grepWorkerUnavailable = false;

function getGrepWorkerPool(): WorkerPool | null {
  if (grepWorkerUnavailable) return null;
  if (grepWorkerPool) return grepWorkerPool;
  try {
    const entry = resolveWorkerEntry(
      'grep-worker.js',
      fileURLToPath(new URL('./worker.ts', import.meta.url)),
    );
    grepWorkerPool = new WorkerPool(entry, { taskTimeoutMs: 120_000 });
    return grepWorkerPool;
  } catch {
    grepWorkerUnavailable = true;
    return null;
  }
}

/** 预检正则是否可能灾难性回溯（嵌套量词如 (a+)+ / (a*)* 等），是则拒绝 */
function isRiskyRegex(pattern: string): boolean {
  return /\([^()]*[+*{][^()]*\)[+*?{]/.test(pattern);
}

/** 转义正则元字符（fixedStrings 字面量搜索用） */
function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 统计 [0, end) 内换行数（multiline 行号计算） */
function countNewlinesBefore(content: string, end: number): number {
  let count = 0;
  let pos = 0;
  while ((pos = content.indexOf('\n', pos)) !== -1 && pos < end) {
    count++;
    pos++;
  }
  return count;
}

function truncateLine(line: string): string {
  if (line.length <= MAX_LINE_DISPLAY) return line;
  return line.slice(0, MAX_LINE_DISPLAY) + '...(truncated)';
}

export interface FileScanOptions {
  pattern: string;
  ignoreCase: boolean;
  multiline: boolean;
  outputMode: 'content' | 'files_with_matches' | 'count';
  contextBefore: number;
  contextAfter: number;
  collectLimit: number;
  displayBase: string;
}

export interface FileScanResult {
  skippedLarge: boolean;
  matched: { rel: string; abs: string } | null;
  filesWithMatches: boolean;
  matchCount: number;
  lines: string[];
}

/** 单文件扫描（无共享可变状态，主线程并行 / worker 共用） */
export async function scanFileForGrep(
  rel: string,
  abs: string,
  opts: FileScanOptions,
): Promise<FileScanResult> {
  const empty: FileScanResult = {
    skippedLarge: false,
    matched: null,
    filesWithMatches: false,
    matchCount: 0,
    lines: [],
  };
  let size: number;
  try {
    size = (await stat(abs)).size;
  } catch {
    return empty;
  }
  const sizeLimit = opts.multiline ? MAX_MULTILINE_FILE_SIZE : MAX_FILE_SIZE;
  if (size > sizeLimit) {
    return { ...empty, skippedLarge: opts.multiline };
  }
  try {
    const head = await readFileHead(abs, 8192);
    if (isBinaryBufferHead(head)) return empty;
  } catch {
    return empty;
  }
  let content: string;
  try {
    content = stripBom(await readFile(abs, 'utf8'));
  } catch {
    return empty;
  }
  const filePath = toDisplayPath(abs, opts.displayBase);

  if (opts.multiline) {
    const regex = new RegExp(opts.pattern, (opts.ignoreCase ? 'gi' : 'g') + 's');
    const lines: string[] = [];
    let matchCount = 0;
    let mm: RegExpExecArray | null;
    while ((mm = regex.exec(content)) !== null) {
      matchCount++;
      const lineNum = countNewlinesBefore(content, mm.index) + 1;
      const firstLine = mm[0].split('\n')[0] ?? '';
      lines.push(`${filePath}:${lineNum}:${truncateLine(firstLine)}`);
      if (regex.lastIndex === mm.index) regex.lastIndex++;
      if (lines.length >= opts.collectLimit) break;
    }
    return {
      skippedLarge: false,
      matched: null,
      filesWithMatches: matchCount > 0,
      matchCount,
      lines,
    };
  }

  const fileLines = content.split('\n');
  const lineRegex = new RegExp(opts.pattern, opts.ignoreCase ? 'i' : '');

  if (opts.outputMode === 'files_with_matches') {
    for (let i = 0; i < fileLines.length; i++) {
      if (lineRegex.test(fileLines[i])) {
        return {
          skippedLarge: false,
          matched: { rel, abs },
          filesWithMatches: true,
          matchCount: 1,
          lines: [],
        };
      }
    }
    return empty;
  }

  if (opts.outputMode === 'count') {
    let count = 0;
    for (let i = 0; i < fileLines.length; i++) {
      if (lineRegex.test(fileLines[i])) count++;
    }
    if (count === 0) return empty;
    return {
      skippedLarge: false,
      matched: null,
      filesWithMatches: true,
      matchCount: count,
      lines: [`${filePath}:${count}`],
    };
  }

  // content 模式
  const useContext = opts.contextBefore > 0 || opts.contextAfter > 0;
  const lines: string[] = [];
  let lastEmitted = -1;
  let emittedAny = false;
  let matchCount = 0;
  for (let i = 0; i < fileLines.length; i++) {
    if (!lineRegex.test(fileLines[i])) continue;
    if (!emittedAny) {
      emittedAny = true;
      lastEmitted = -1;
    }
    const from = Math.max(0, i - opts.contextBefore);
    const to = Math.min(fileLines.length - 1, i + opts.contextAfter);
    const start = Math.max(from, lastEmitted + 1);
    if (useContext && lastEmitted >= 0 && start > lastEmitted + 1) lines.push('--');
    for (let j = start; j <= to; j++) {
      const sep = j === i ? ':' : '-';
      lines.push(`${filePath}${sep}${j + 1}${sep}${truncateLine(fileLines[j])}`);
    }
    lastEmitted = to;
    matchCount++;
    if (lines.length >= opts.collectLimit) break;
  }
  return {
    skippedLarge: false,
    matched: null,
    filesWithMatches: emittedAny,
    matchCount,
    lines,
  };
}

interface GrepParams {
  pattern?: string;
  path?: string;
  glob?: string;
  type?: string;
  outputMode?: 'content' | 'files_with_matches' | 'count';
  caseInsensitive?: boolean;
  smartCase?: boolean;
  fixedStrings?: boolean;
  contextBefore?: number;
  contextAfter?: number;
  multiline?: boolean;
  maxResults?: number;
  offset?: number;
  noIgnore?: boolean;
  dot?: boolean;
}

export default {
  async execute(params: unknown, ctx: ToolContext): Promise<ToolResult> {
    const p = (params ?? {}) as GrepParams;
    const startedAt = Date.now();

    // ---- pattern 校验与归一 ----
    if (!p.pattern || typeof p.pattern !== 'string') {
      return {
        content: [{ type: 'text', text: `Error: ${t('tools.grepPatternRequired')}` }],
        isError: true,
      };
    }
    if (p.pattern.length > MAX_PATTERN_LENGTH) {
      return {
        content: [
          {
            type: 'text',
            text: `Error: ${t('tools.grepPatternTooLong', { max: MAX_PATTERN_LENGTH })}`,
          },
        ],
        isError: true,
      };
    }

    const fixedStrings = p.fixedStrings === true;
    const effectivePattern = fixedStrings ? escapeRegex(p.pattern) : p.pattern;
    if (!fixedStrings && isRiskyRegex(effectivePattern)) {
      return {
        content: [{ type: 'text', text: `Error: ${t('tools.grepPatternRejected')}` }],
        isError: true,
      };
    }

    // ---- 大小写策略：caseInsensitive 优先；smartCase 下纯小写自动忽略大小写 ----
    const smartCaseActive =
      p.smartCase === true && p.caseInsensitive !== true && !/[A-Z]/.test(p.pattern);
    const ignoreCase = p.caseInsensitive === true || smartCaseActive;

    // ---- 编译正则 ----
    const multiline = p.multiline === true;
    const outputMode: 'content' | 'files_with_matches' | 'count' =
      p.outputMode === 'files_with_matches' || p.outputMode === 'count' ? p.outputMode : 'content';

    try {
      // 仅校验正则合法性（实际扫描由 scanFileForGrep 按文件创建独立正则，避免并发 lastIndex 竞争）
      if (multiline) {
        new RegExp(effectivePattern, (ignoreCase ? 'gi' : 'g') + 's');
      } else {
        new RegExp(effectivePattern, ignoreCase ? 'i' : '');
      }
    } catch (err) {
      return {
        content: [
          {
            type: 'text',
            text: `Error: ${t('tools.grepInvalidRegex', { pattern: p.pattern, reason: err instanceof Error ? err.message : String(err) })}`,
          },
        ],
        isError: true,
      };
    }

    // ---- glob / type 文件过滤 ----
    let filterGlob: Glob | null = null;
    let filterGlobPattern: string | null = null;
    if (p.glob) {
      const normalized = p.glob.split('\\').join('/');
      try {
        filterGlob = new Glob(normalized);
        filterGlobPattern = normalized;
      } catch (err) {
        return {
          content: [
            {
              type: 'text',
              text: `Error: ${t('tools.searchInvalidGlob', { pattern: p.glob, reason: err instanceof Error ? err.message : String(err) })}`,
            },
          ],
          isError: true,
        };
      }
    }

    let typeGlobs: Glob[] | null = null;
    if (p.type) {
      const globs = typeToGlobs(p.type);
      if (!globs) {
        return {
          content: [
            {
              type: 'text',
              text: `Error: ${t('tools.searchInvalidType', { type: p.type, types: SUPPORTED_TYPES.join(', ') })}`,
            },
          ],
          isError: true,
        };
      }
      typeGlobs = globs.map((g) => new Glob(g));
    }

    // ---- 路径解析与隔离（filesys roots 机制）----
    const filesys = ctx.services.tryResolve<FilesysService>(ServiceNames.FILESYS);
    if (!filesys) {
      return {
        content: [{ type: 'text', text: `Error: ${t('filesys.serviceUnavailable')}` }],
        isError: true,
      };
    }
    let searchPath: string;
    if (p.path) {
      const confined = filesys.resolve(p.path, ctx.cwd);
      if (!confined) {
        return {
          content: [
            {
              type: 'text',
              text: `Error: ${t('fs.pathOutsideRoots', { path: p.path, roots: '' })}`,
            },
          ],
          isError: true,
        };
      }
      searchPath = confined;
    } else {
      // 未传 path：由 filesys 解析「.」；System 作用域会得到系统盘根（而不是字面量 __system__）
      searchPath = filesys.resolve('.', ctx.cwd) ?? process.cwd();
    }

    let pathIsFile = false;
    try {
      pathIsFile = (await stat(searchPath)).isFile();
    } catch {
      return {
        content: [
          { type: 'text', text: `Error: ${t('tools.grepPathNotFound', { path: searchPath })}` },
        ],
        isError: true,
      };
    }

    // ---- 配置与分页参数 ----
    const cfg = (ctx.toolConfig ?? {}) as {
      respectGitignore?: boolean;
      maxResults?: number;
      maxContextLines?: number;
    };
    const noIgnore = p.noIgnore === true || cfg.respectGitignore === false;
    const maxResults = Math.min(Math.max(p.maxResults ?? cfg.maxResults ?? 100, 1), 500);
    const offset = Math.max(p.offset ?? 0, 0);
    const cfgMaxCtx = Math.max(cfg.maxContextLines ?? 10, 0);
    const clampCtx = (v: number | undefined): number =>
      Math.min(Math.max(v ?? 0, 0), Math.min(10, cfgMaxCtx));
    const contextBefore = outputMode === 'content' ? clampCtx(p.contextBefore) : 0;
    const contextAfter = outputMode === 'content' ? clampCtx(p.contextAfter) : 0;

    // ---- 收集循环 ----
    const lines: string[] = []; // content / count 输出行
    const matchedFiles: Array<{ rel: string; abs: string }> = []; // files_with_matches
    let filesScanned = 0;
    let filesWithMatches = 0;
    let totalMatches = 0; // content: 匹配行数; count: 匹配行数合计; files_with_matches: 文件数
    let skippedLarge = 0;
    let cancelled = false;
    /** 达到收集窗口后提前终止（truncated 保守标记用） */
    let stoppedEarly = false;

    const displayBase = !ctx.cwd || ctx.cwd === SYSTEM_SCOPE ? systemRoot() : ctx.cwd;
    const collectLimit = offset + maxResults;

    const scanOpts: FileScanOptions = {
      pattern: effectivePattern,
      ignoreCase,
      multiline,
      outputMode,
      contextBefore,
      contextAfter,
      collectLimit,
      displayBase,
    };
    const useContext = contextBefore > 0 || contextAfter > 0;

    /** 合并一批扫描结果（保持顺序）；返回 false 表示达到收集窗口应停止 */
    const applyResults = (results: FileScanResult[]): boolean => {
      for (const result of results) {
        filesScanned++;
        if (result.skippedLarge) skippedLarge++;
        if (outputMode === 'files_with_matches') {
          if (result.matched) {
            filesWithMatches++;
            totalMatches++;
            matchedFiles.push(result.matched);
          }
        } else if (outputMode === 'count') {
          if (result.filesWithMatches) filesWithMatches++;
          totalMatches += result.matchCount;
          if (result.lines.length > 0) lines.push(...result.lines);
        } else {
          if (result.filesWithMatches) filesWithMatches++;
          totalMatches += result.matchCount;
          if (result.lines.length > 0) {
            if (useContext && lines.length > 0) lines.push('--'); // 文件间分隔
            lines.push(...result.lines);
          }
        }
        if (lines.length >= collectLimit) {
          lines.length = collectLimit;
          stoppedEarly = true;
          return false;
        }
        if (
          outputMode === 'files_with_matches' &&
          matchedFiles.length >= collectLimit + FILES_BUFFER
        ) {
          stoppedEarly = true;
          return false;
        }
      }
      return true;
    };

    /** 主线程并行扫描一批文件并按输入顺序合并 */
    const runBatch = async (batch: Array<{ rel: string; abs: string }>): Promise<boolean> => {
      const results = await mapWithConcurrency(batch, 8, (entry) =>
        scanFileForGrep(entry.rel, entry.abs, scanOpts),
      );
      return applyResults(results);
    };

    /** glob 文件过滤（ripgrep -g 语义：无 '/' 的模式额外匹配 basename） */
    const filePassesFilters = (rel: string): boolean => {
      if (filterGlob) {
        const hit =
          filterGlob.match(rel) ||
          (!filterGlobPattern!.includes('/') && filterGlob.match(rel.split('/').pop()!));
        if (!hit) return false;
      }
      if (typeGlobs && !typeGlobs.some((g) => g.match(rel))) return false;
      return true;
    };

    if (pathIsFile) {
      await runBatch([{ rel: '', abs: searchPath }]);
    } else {
      // ---- 缓存枚举（grep 专属文件列表缓存；跳过重复目录遍历）----
      let cachedFiles: Array<{ rel: string; abs: string }> | null = null;
      if (!p.path && !noIgnore && p.dot !== true) {
        try {
          const entries = await grepScanCache.list(searchPath, {
            noIgnore: false,
            dot: false,
            includeDirs: false,
          });
          cachedFiles = entries.filter((e) => !e.isDir).map((e) => ({ rel: e.rel, abs: e.abs }));
        } catch {
          cachedFiles = null; // 缓存枚举异常 → 回退遍历
        }
      }

      try {
        if (cachedFiles) {
          // 缓存枚举路径：过滤后按批扫描；大搜索走受控 worker 池，小搜索/失败回退主线程并行
          const filtered = cachedFiles.filter((entry) => filePassesFilters(entry.rel));
          let index = 0;
          let workerFailed = false;
          const pool = filtered.length >= GREP_WORKER_MIN_FILES ? getGrepWorkerPool() : null;
          if (pool) {
            for (; index < filtered.length; index += GREP_WORKER_BATCH) {
              if (ctx.signal?.aborted) break;
              const chunk = filtered.slice(index, index + GREP_WORKER_BATCH);
              try {
                const results = await pool.run<
                  { files: Array<{ rel: string; abs: string }>; opts: FileScanOptions },
                  FileScanResult[]
                >({ files: chunk, opts: scanOpts });
                if (!applyResults(results)) break;
              } catch {
                workerFailed = true;
                break;
              }
            }
          }
          if (!stoppedEarly && !ctx.signal?.aborted && (workerFailed || !pool)) {
            for (; index < filtered.length; index += 8) {
              if (ctx.signal?.aborted) break;
              const keepGoing = await runBatch(filtered.slice(index, index + 8));
              if (!keepGoing) break;
            }
          }
        } else {
          // 流式遍历：攒满 8 个候选并行扫描，保持结果顺序
          let batch: Array<{ rel: string; abs: string }> = [];
          for await (const entry of walkFiles(searchPath, {
            signal: ctx.signal,
            noIgnore,
            dot: p.dot === true,
          })) {
            if (ctx.signal?.aborted) break;
            if (!filePassesFilters(entry.rel)) continue;
            batch.push({ rel: entry.rel, abs: entry.abs });
            if (batch.length >= 8) {
              const keepGoing = await runBatch(batch);
              batch = [];
              if (!keepGoing) break;
            }
          }
          if (batch.length > 0 && !stoppedEarly && !ctx.signal?.aborted) {
            await runBatch(batch);
          }
        }
      } catch (err) {
        return {
          content: [
            { type: 'text', text: `Error: ${err instanceof Error ? err.message : String(err)}` },
          ],
          isError: true,
        };
      }
    }
    if (ctx.signal?.aborted) cancelled = true;

    // ---- files_with_matches：mtime 降序排序（最近修改优先） ----
    if (outputMode === 'files_with_matches') {
      const mtimeCache = new Map<string, number>();
      await mapWithConcurrency(matchedFiles, 32, async (f) => {
        try {
          mtimeCache.set(f.abs, (await stat(f.abs)).mtimeMs);
        } catch {
          mtimeCache.set(f.abs, 0);
        }
      });
      matchedFiles.sort((a, b) => (mtimeCache.get(b.abs) ?? 0) - (mtimeCache.get(a.abs) ?? 0));
    }

    // ---- 分页与输出 ----
    const allLines =
      outputMode === 'files_with_matches'
        ? matchedFiles.map((f) => toDisplayPath(f.abs, displayBase))
        : lines;
    // total：content=匹配行数；files_with_matches=命中文件数；count=已计数文件数（提前终止时为部分和）
    const total =
      outputMode === 'content'
        ? totalMatches
        : outputMode === 'files_with_matches'
          ? matchedFiles.length
          : lines.length;
    // truncated：显示窗口外仍有结果，或因窗口提前终止（保守提示）
    const truncated = !cancelled && (allLines.length > collectLimit || stoppedEarly);
    const page = allLines.slice(offset, offset + maxResults);

    const modeDesc =
      outputMode === 'content' ? t('tools.grepModeMatches') : t('tools.grepModeFilesWithMatches');
    const header =
      t('tools.grepFoundHeader', {
        total,
        mode: modeDesc,
        files: filesWithMatches,
        fileUnit: t(filesWithMatches === 1 ? 'tools.grepFileUnitOne' : 'tools.grepFileUnitMany'),
        scanned: filesScanned,
        elapsed: Date.now() - startedAt,
      }) +
      (truncated
        ? t('tools.grepShowingRange', { from: offset + 1, to: offset + page.length })
        : '') +
      '\n';
    const hints: string[] = [];
    if (truncated) hints.push(t('tools.searchTruncatedHint'));
    if (skippedLarge > 0)
      hints.push(t('tools.searchMultilineSkipped', { count: skippedLarge, max: 1 }));
    if (cancelled) hints.push(t('tools.searchCancelled'));
    const body = page.length > 0 ? page.join('\n') : t('tools.searchNoResults');

    return {
      content: [
        { type: 'text', text: header + body + (hints.length > 0 ? `\n${hints.join('\n')}` : '') },
      ],
      metadata: {
        pattern: p.pattern,
        outputMode,
        caseInsensitive: ignoreCase,
        smartCaseApplied: smartCaseActive,
        fixedStrings,
        multiline,
        glob: p.glob ?? null,
        type: p.type ?? null,
        root: searchPath,
        filesScanned,
        filesWithMatches,
        totalMatches: total,
        returned: page.length,
        truncated,
        maxResults,
        offset,
        contextBefore,
        contextAfter,
        noIgnore,
        dot: p.dot ?? false,
        skippedLarge,
        cancelled,
        elapsedMs: Date.now() - startedAt,
      },
    };
  },
};
