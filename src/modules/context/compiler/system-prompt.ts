// src/modules/context/compiler/system-prompt.ts
// 静态系统提示组装（缓存对齐布局核心）：
// - 从 ~/.moss/agent/prompt/main/ 加载基本设定并按序拼接（soul → identity → 其他）
//   （rules 解析段已移除：rules.md 内容已并入 system.md，见 agent/prompt/main/）
// - 零动态变量替换：全部环境信息（平台/CWD/设备/编码/模型/解释器/工具链/时间）
//   统一由 env-context 消息承载 → system prompt 纯文本拼接，字节级稳定（前缀缓存锚点）
// - always 用户规则段（rules 引擎注入）插在末尾；规则集内容指纹纳入缓存键
// - mtime 缓存：文件未变不重复读盘；变更即进入新缓存周期
// 迁移自 agent/context.ts（loadBasePrompt/buildSystemPrompt），并输出分段结构
//（供 WebUI「系统」标签页折叠栏展示）。

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

import type { Environment } from '../../../core/types';
import { estimateTextTokens } from '../budgeter/estimator';
import type { SystemSection } from '../types';

/** always 用户规则段（rules 引擎注入；规则集变更 = 新缓存周期，与 skill 切换同级） */
export interface RulesSectionInput {
  /** 规则集内容指纹（缓存键组成部分） */
  fingerprint: string;
  /** 段文本（无 always 规则时 null） */
  text: string | null;
}

/**
 * 动态附加段（PTC SDK 等）。
 * 不进入 mtime 缓存，由调用方保证字节稳定（工具/配置不变 → 每次请求完全一致）。
 */
export interface PromptExtraSection {
  id: string;
  title: string;
  content: string;
}

/** 基本设定候选文件名（不含 .md），按拼接优先级排序；每个位置取第一个存在的文件 */
const BASE_PROMPT_CANDIDATES: ReadonlyArray<ReadonlyArray<string>> = [
  ['system', 'soul'],
  ['base', 'identity'],
];

const CANDIDATE_NAMES: ReadonlySet<string> = new Set<string>(BASE_PROMPT_CANDIDATES.flat());

/** 段落标题（WebUI 系统标签页折叠栏展示用） */
const SEGMENT_TITLES: Record<string, string> = {
  system: '系统设定',
  soul: '工作哲学（soul）',
  identity: '身份认知',
  'user-rules': '用户规则（user rules）',
};

/** 段落缓存条目：mtime + 规则指纹未变时免读盘 */
interface PromptCacheEntry {
  key: string;
  mtimeMs: number;
  rulesFingerprint: string;
  /** 上下文管理 doctrine 文件指纹（内容变更需重建缓存） */
  doctrineFingerprint: string;
  segments: SystemSection[];
  joined: string;
  /** 上次实际 stat/read 校验时间：短 TTL 内直接命中，避免每轮多次同步 stat/read */
  checkedAt: number;
}

let promptCache: PromptCacheEntry | null = null;
/** 提示词缓存校验间隔：保留热重载语义（≤500ms 生效），同时避免每轮多次同步 IO */
const PROMPT_CACHE_TTL_MS = 500;

/**
 * 读取上下文管理 doctrine（agent/prompt/context/doctrine.md）。
 * 用户目录优先，回退包内种子；返回文本与 mtime/size 指纹（缓存失效依据）。
 */
function readContextDoctrine(env: Environment): { text: string; fingerprint: string } {
  const candidates = [
    join(env.dataDir, 'agent', 'prompt', 'context', 'doctrine.md'),
    typeof env.packageRoot === 'string' && env.packageRoot !== ''
      ? join(env.packageRoot, 'agent', 'prompt', 'context', 'doctrine.md')
      : '',
  ].filter((p) => p !== '');
  for (const file of candidates) {
    try {
      if (!existsSync(file)) continue;
      const text = readFileNoBom(file).trim();
      if (text === '') continue;
      const st = statSync(file);
      return { text, fingerprint: `${st.mtimeMs}:${st.size}` };
    } catch {
      // 继续下一个候选
    }
  }
  return { text: '', fingerprint: '' };
}

function readFileNoBom(path: string): string {
  const raw = readFileSync(path, 'utf8');
  return raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
}

function fileExists(path: string): boolean {
  try {
    return existsSync(path);
  } catch {
    return false;
  }
}

/** 主提示词目录的 mtime 指纹（目录 + 候选文件；变更即缓存失效） */
function promptDirMtime(userDir: string): number {
  let max = 0;
  try {
    max = Math.max(max, statSync(userDir).mtimeMs);
  } catch {
    return -1;
  }
  for (const name of readdirSync(userDir)) {
    if (!name.endsWith('.md')) continue;
    try {
      max = Math.max(max, statSync(join(userDir, name)).mtimeMs);
    } catch {
      // 单文件失败忽略
    }
  }
  return max;
}

/**
 * 加载系统提示词分段（带 mtime + 规则指纹缓存）。
 * 顺序：system/soul → identity → 其他 *.md（字母序）→ 用户规则。
 * @param rulesSection rules 引擎注入的 always 规则段（可选）
 */
export function loadSystemPromptSegments(
  env: Environment,
  rulesSection?: RulesSectionInput | null,
): SystemSection[] {
  // 提示词读取走「用户目录 → 包内种子回退」，不在此处触发全量播种：
  // 同步播种会递归 stat/hash 整个 agent/，首次调用（首条消息/面板）可阻塞主线程。
  const userDir = join(env.dataDir, 'agent', 'prompt', 'main');
  const cacheKey = userDir;
  const rulesFingerprint = rulesSection?.fingerprint ?? '';
  // 短 TTL 快路径：同一请求/连续轮次内不再同步 stat/readdir/read doctrine
  if (
    promptCache &&
    promptCache.key === cacheKey &&
    promptCache.rulesFingerprint === rulesFingerprint &&
    Date.now() - promptCache.checkedAt < PROMPT_CACHE_TTL_MS
  ) {
    return promptCache.segments;
  }
  const mtime = promptDirMtime(userDir);
  const doctrine = readContextDoctrine(env);
  if (
    promptCache &&
    promptCache.key === cacheKey &&
    promptCache.mtimeMs === mtime &&
    promptCache.rulesFingerprint === rulesFingerprint &&
    promptCache.doctrineFingerprint === doctrine.fingerprint
  ) {
    return promptCache.segments;
  }

  const segments: SystemSection[] = [];

  // 1. 候选位置
  for (const candidates of BASE_PROMPT_CANDIDATES) {
    for (const name of candidates) {
      const file = join(userDir, `${name}.md`);
      if (fileExists(file)) {
        segments.push({
          id: name,
          title: SEGMENT_TITLES[name] ?? name,
          tokens: 0,
          content: readFileNoBom(file).trim(),
        });
        break;
      }
    }
  }

  // 2. 其他 *.md（字母序）
  let others: string[] = [];
  try {
    others = readdirSync(userDir)
      .filter((e) => e.endsWith('.md'))
      .map((e) => e.replace(/\.md$/i, ''))
      .filter((baseName) => !CANDIDATE_NAMES.has(baseName))
      .sort((a, b) => a.localeCompare(b));
  } catch {
    others = [];
  }
  for (const baseName of others) {
    const file = join(userDir, `${baseName}.md`);
    if (fileExists(file)) {
      segments.push({
        id: baseName,
        title: baseName,
        tokens: 0,
        content: readFileNoBom(file).trim(),
      });
    }
  }

  // 3. 上下文管理 doctrine（refs/压缩/检索规则；静态段，缓存友好）
  if (doctrine.text) {
    segments.push({
      id: 'context-doctrine',
      title: '上下文管理',
      tokens: 0,
      content: doctrine.text,
      defaultOpen: false,
    });
  }

  // 4. always 用户规则段（rules 引擎注入；恒在末尾）
  if (rulesSection?.text) {
    segments.push({
      id: 'user-rules',
      title: SEGMENT_TITLES['user-rules'],
      tokens: 0,
      content: rulesSection.text,
      defaultOpen: false,
    });
  }

  promptCache = {
    key: cacheKey,
    mtimeMs: mtime,
    rulesFingerprint,
    doctrineFingerprint: doctrine.fingerprint,
    segments,
    joined: segments.map((s) => s.content).join('\n\n---\n\n'),
    checkedAt: Date.now(),
  };
  return segments;
}

/**
 * 构建静态系统提示词（纯文本拼接，零变量替换）。
 * 环境信息全部由 env-context 消息承载 → 同一份文件跨会话/跨重启字节级一致（前缀缓存锚点）。
 * @param rulesSection rules 引擎注入的 always 规则段（规则集变更=新缓存周期，低频可接受）
 * @param extras 动态附加段（PTC SDK、子代理角色等）
 */
export function buildStaticSystemPrompt(
  env: Environment,
  rulesSection?: RulesSectionInput | null,
  extras?: PromptExtraSection[] | null,
): string {
  // 复用 loadSystemPromptSegments 的 TTL/mtime/规则指纹缓存，避免每轮重复 stat/read
  loadSystemPromptSegments(env, rulesSection);
  const parts = [promptCache?.joined ?? ''];
  if (extras) {
    for (const extra of extras) {
      if (extra && typeof extra.content === 'string' && extra.content.trim() !== '') {
        parts.push(extra.content);
      }
    }
  }
  return parts.filter((part) => part.trim() !== '').join('\n\n---\n\n');
}

/**
 * 获取系统提示词分段（含 tokens 估算，WebUI 系统标签页数据源）。
 * @param rulesSection rules 引擎注入的 always 规则段
 * @param extras 动态附加段（PTC SDK、子代理角色等）
 */
export function getSystemSections(
  env: Environment,
  rulesSection?: RulesSectionInput | null,
  extras?: PromptExtraSection[] | null,
): SystemSection[] {
  // 必须复制缓存数组：loadSystemPromptSegments 返回的是 mtime 缓存的同一个数组引用，
  // 旧实现直接 push 附加段，导致每轮请求/每次面板刷新都往缓存里追加一份。
  const segments = loadSystemPromptSegments(env, rulesSection).map((section) => ({ ...section }));
  if (extras) {
    for (const extra of extras) {
      if (!extra || typeof extra.content !== 'string' || extra.content.trim() === '') continue;
      segments.push({
        id: extra.id,
        title: extra.title,
        tokens: 0,
        content: extra.content,
        defaultOpen: false,
      });
    }
  }
  return segments.map((s) => ({ ...s, tokens: estimateTextTokens(s.content) }));
}

/** 使提示词缓存失效（测试/提示词文件被路由写回时调用） */
export function invalidateSystemPromptCache(): void {
  promptCache = null;
}
