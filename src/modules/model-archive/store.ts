// src/modules/model-archive/store.ts
// 模型档案文件存储：~/.moss/config/model-archieves/<modelId>.md。
// 档案是纯 Markdown 正文（无 front-matter）；自动选模由 AI 直接阅读正文。
// 兼容旧数据：旧 .md 若含 --- JSON front-matter --- 会剥离后保留正文；旧 .json 转默认正文。
// 懒加载（首次访问扫描目录），单档案原子写；损坏文件跳过并告警。

import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { atomicWriteFile } from '../../utils/fs-atomic';
import type { Environment, Logger } from '../../core/types';
import type { ModelArchive, ModelArchiveSummary } from './types';

/** 档案目录名（保持用户给定拼写） */
export const ARCHIVE_DIR_NAME = 'model-archieves';

/** 旧版 front-matter（仅用于兼容剥离） */
const LEGACY_FRONT_MATTER_RE = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n)?([\s\S]*)$/;

/** 档案文件名安全化：仅保留字母数字 _ -（模型 id 由系统生成，正常直接通过） */
function safeFileId(id: string): string | null {
  const clean = id.trim().replace(/[^a-zA-Z0-9_-]/g, '');
  return clean ? clean : null;
}

/** 转为数字或 null（兼容旧 JSON/AI 输出） */
function numOrNull(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/** 字符串数组归一化 */
function strArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((v): v is string => typeof v === 'string').map((v) => v.trim()).filter(Boolean);
}

/** 剥离旧版 front-matter，只保留正文（新档案不含 front-matter，原样返回） */
export function stripLegacyFrontMatter(text: string): string {
  const normalized = text.replace(/\r\n/g, '\n').trim();
  const match = LEGACY_FRONT_MATTER_RE.exec(normalized);
  return (match ? (match[1] ?? '') : normalized).trim();
}

/** 旧 JSON 结构 → 默认 Markdown 正文（不含 front-matter） */
function legacyJsonToMarkdown(raw: Record<string, unknown>, modelId: string): string {
  const modelName =
    typeof raw.modelName === 'string' && raw.modelName.trim()
      ? raw.modelName.trim()
      : typeof raw.apiModel === 'string' && raw.apiModel.trim()
        ? raw.apiModel.trim()
        : modelId;
  const summary = typeof raw.summary === 'string' ? raw.summary.trim() : '';
  const bestFor = strArray(raw.bestFor);
  const notFor = strArray(raw.notFor);
  const strengths = strArray(raw.strengths);
  const weaknesses = strArray(raw.weaknesses);
  const sources = strArray(raw.sources);
  const aa = (raw.aa && typeof raw.aa === 'object' ? raw.aa : {}) as Record<string, unknown>;
  const lines: string[] = [`# ${modelName}`, '', '## 简介', summary || '（暂无介绍）'];
  if (bestFor.length > 0) {
    lines.push('', '## 适用任务', ...bestFor.map((t) => `- ${t}`));
  }
  if (notFor.length > 0) {
    lines.push('', '## 不适用任务', ...notFor.map((t) => `- ${t}`));
  }
  if (strengths.length > 0) {
    lines.push('', '## 优势', ...strengths.map((s) => `- ${s}`));
  }
  if (weaknesses.length > 0) {
    lines.push('', '## 限制', ...weaknesses.map((s) => `- ${s}`));
  }
  lines.push(
    '',
    '## Artificial Analysis 数据',
    '| 指标 | 值 |',
    '| --- | --- |',
    `| 综合指数 | ${numOrNull(aa.intelligenceIndex) ?? '未收录'} |`,
    `| Coding | ${numOrNull(aa.codingIndex) ?? '未收录'} |`,
    `| Agentic | ${numOrNull(aa.agenticIndex) ?? '未收录'} |`,
    `| 每任务成本（USD） | ${numOrNull(aa.costPerTaskUsd) ?? '未收录'} |`,
    `| 每任务耗时（分钟） | ${numOrNull(aa.timePerTaskMinutes) ?? '未收录'} |`,
  );
  if (sources.length > 0) {
    lines.push('', '## 来源', ...sources.map((s) => `- ${s}`));
  }
  return lines.join('\n').trim();
}

/** 旧 JSON 档案 → 纯 Markdown 档案（仅兼容读取） */
export function normalizeArchive(raw: unknown, fallbackId?: string): ModelArchive | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const modelId =
    typeof r.modelId === 'string' && r.modelId.trim() ? r.modelId.trim() : (fallbackId ?? '');
  if (!modelId) return null;
  const now = new Date().toISOString();
  const source = r.source === 'manual' || r.source === 'agent' ? r.source : 'ai';
  // 兼容旧版 markdown 字段：剥离 front-matter 后作为正文
  const existingMarkdown =
    typeof r.markdown === 'string' && r.markdown.trim()
      ? stripLegacyFrontMatter(r.markdown)
      : '';
  const markdown = existingMarkdown || legacyJsonToMarkdown(r, modelId);
  if (!markdown) return null;
  return {
    version: 2,
    modelId,
    providerId: typeof r.providerId === 'string' ? r.providerId : '',
    apiModel: typeof r.apiModel === 'string' ? r.apiModel : '',
    modelName:
      typeof r.modelName === 'string' && r.modelName.trim()
        ? r.modelName.trim()
        : typeof r.apiModel === 'string'
          ? r.apiModel
          : modelId,
    markdown,
    generatedAt: typeof r.generatedAt === 'string' ? r.generatedAt : now,
    updatedAt: typeof r.updatedAt === 'string' ? r.updatedAt : now,
    source,
  };
}

/** 纯 Markdown 正文 → 档案（剥离旧 front-matter；正文为空返回 null） */
export function normalizeArchiveText(
  text: string,
  meta: {
    modelId: string;
    providerId?: string;
    apiModel?: string;
    modelName?: string;
    generatedAt?: string;
    updatedAt?: string;
    source?: ModelArchive['source'];
  },
): ModelArchive | null {
  const markdown = stripLegacyFrontMatter(text);
  if (!markdown) return null;
  const now = new Date().toISOString();
  return {
    version: 2,
    modelId: meta.modelId,
    providerId: meta.providerId ?? '',
    apiModel: meta.apiModel ?? '',
    modelName: meta.modelName ?? meta.apiModel ?? meta.modelId,
    markdown,
    generatedAt: meta.generatedAt ?? now,
    updatedAt: meta.updatedAt ?? now,
    source: meta.source ?? 'manual',
  };
}

export class ModelArchiveStore {
  private readonly dir: string;
  private readonly logger: Logger;
  private loaded = false;
  private readonly archives = new Map<string, ModelArchive>();

  constructor(env: Environment, logger: Logger) {
    this.dir = join(env.configDir, ARCHIVE_DIR_NAME);
    this.logger = logger;
  }

  /** 档案目录（供日志/测试） */
  get directory(): string {
    return this.dir;
  }

  private ensureLoaded(): void {
    if (this.loaded) return;
    this.loaded = true;
    if (!existsSync(this.dir)) return;
    let files: string[];
    try {
      files = readdirSync(this.dir);
    } catch (err) {
      this.logger.warn('model-archive: 读取档案目录失败', {
        dir: this.dir,
        error: err instanceof Error ? err.message : String(err),
      });
      return;
    }
    // 1) 先读 .md（当前格式；旧 front-matter 会剥离）
    const seen = new Set<string>();
    for (const file of files) {
      if (!file.toLowerCase().endsWith('.md')) continue;
      const fallbackId = file.slice(0, -3);
      try {
        const text = readFileSync(join(this.dir, file), 'utf8');
        const archive = normalizeArchiveText(text, { modelId: fallbackId, source: 'manual' });
        if (!archive) {
          this.logger.warn('model-archive: 跳过空 Markdown 档案', { file });
          continue;
        }
        this.archives.set(archive.modelId, archive);
        seen.add(archive.modelId);
      } catch (err) {
        this.logger.warn('model-archive: 跳过损坏 Markdown 档案', {
          file,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    // 2) 再读旧 .json（已存在同名 .md 时跳过）
    for (const file of files) {
      if (!file.toLowerCase().endsWith('.json')) continue;
      const fallbackId = file.slice(0, -5);
      if (seen.has(fallbackId)) continue;
      try {
        const raw = JSON.parse(readFileSync(join(this.dir, file), 'utf8')) as unknown;
        const archive = normalizeArchive(raw, fallbackId);
        if (!archive) {
          this.logger.warn('model-archive: 跳过非法旧档案', { file });
          continue;
        }
        this.archives.set(archive.modelId, archive);
      } catch (err) {
        this.logger.warn('model-archive: 跳过损坏旧档案', {
          file,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  list(): ModelArchive[] {
    this.ensureLoaded();
    return Array.from(this.archives.values());
  }

  listSummaries(): ModelArchiveSummary[] {
    return this.list().map((a) => ({
      modelId: a.modelId,
      modelName: a.modelName,
      apiModel: a.apiModel,
      providerId: a.providerId,
      built: a.markdown.trim().length > 0,
      updatedAt: a.updatedAt,
      source: a.source,
    }));
  }

  get(modelId: string): ModelArchive | null {
    this.ensureLoaded();
    return this.archives.get(modelId) ?? null;
  }

  /** 写入/覆盖档案：落盘纯 Markdown；同时清理旧 .json */
  upsert(archive: ModelArchive): void {
    this.ensureLoaded();
    const id = safeFileId(archive.modelId);
    if (!id) throw new Error(`非法模型 id：${archive.modelId}`);
    const markdown = stripLegacyFrontMatter(archive.markdown);
    if (!markdown) throw new Error('档案正文不能为空');
    mkdirSync(this.dir, { recursive: true });
    const now = new Date().toISOString();
    const next: ModelArchive = {
      ...archive,
      version: 2,
      markdown,
      updatedAt: now,
    };
    atomicWriteFile(join(this.dir, `${id}.md`), `${markdown}\n`, { fsync: true });
    try {
      unlinkSync(join(this.dir, `${id}.json`));
    } catch {
      // 旧文件不存在：正常
    }
    this.archives.set(next.modelId, next);
  }

  remove(modelId: string): boolean {
    this.ensureLoaded();
    const id = safeFileId(modelId);
    if (!id) return false;
    const existed = this.archives.delete(modelId);
    for (const ext of ['.md', '.json']) {
      try {
        unlinkSync(join(this.dir, `${id}${ext}`));
      } catch {
        // 文件不存在：仅内存记录存在时仍视为已删
      }
    }
    return existed;
  }
}
