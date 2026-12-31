// src/modules/agent/usage-extract.ts
// 会话 → 用量聚合条目（tokens / 工具 / 命令 / 技能 / 活跃日）。
// 从 server/routes/usage.ts 抽出，供 SessionStore 在轮次边界增量写 SQLite，
// 也供 usage 路由做历史迁移/回退扫描，避免路由层与 agent 模块循环依赖。

import { readdirSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { basename, join } from 'node:path';

import type { Environment } from '../../core/types';

export interface UsageEntry {
  id: string;
  dir: string;
  cwd: string;
  createdAt: string;
  updatedAt: string;
  usage: { prompt: number; cached: number; completion: number; requests: number };
  turns: number;
  toolCalls: Record<string, number>;
  commands: Record<string, number>;
  skills: Record<string, number>;
  toolLastAt: Record<string, string>;
  cmdLastAt: Record<string, string>;
  skillLastAt: Record<string, string>;
  dayTokens: Record<string, number>;
  dayPrompt: Record<string, number>;
  dayCached: Record<string, number>;
  dayCompletion: Record<string, number>;
  dayRequests: Record<string, number>;
  dayActive: string[];
  dayToolCalls: Record<string, number>;
  lastUser: string;
  llmMs: number;
  toolMs: number;
  decodeMs: number;
  outputTokens: number;
}

const LAST_USER_MAX = 120;

export function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

export function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

export function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/** ISO 时间 → 本地自然日键 YYYY-MM-DD；非法返回 null */
export function dayKeyOf(iso: string | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function dayKeyOfDate(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

const SHELL_BUILTINS = new Set([
  'cd',
  'set',
  'export',
  'pwd',
  'echo',
  'pushd',
  'popd',
  'if',
  'for',
  'while',
  'foreach',
  'rem',
  'cls',
  'clear',
  'source',
]);

/** 命令主程序名：按 ; && || | 换行 分段，取第一个非 shell 内建/非变量赋值的 token */
export function programOf(command: string): string | null {
  for (const segment of command.split(/[\r\n;]+|&&|\|\||\|/)) {
    const head = segment
      .trim()
      .split(/\s+/)
      .find((token) => token !== '');
    if (!head) continue;
    let name = head.replace(/^["']+|["']+$/g, '');
    name = basename(name.replace(/\\/g, '/'));
    name = name.replace(/\.(exe|cmd|bat|ps1|com)$/i, '');
    if (name === '' || name.startsWith('$') || name.startsWith('@') || name === '&' || name === '.')
      continue;
    if (SHELL_BUILTINS.has(name.toLowerCase())) continue;
    return name;
  }
  return null;
}

/** 技能名：metadata.skillName → '# Active Skill: x'（历史数据兼容） */
export function skillNameOf(msg: Record<string, unknown>): string {
  const meta = asRecord(msg.metadata);
  const fromMeta = asString(meta?.skillName);
  if (fromMeta) return fromMeta;
  const content = asString(msg.content) ?? '';
  const matched = /^# Active Skill: (.+)$/m.exec(content)?.[1]?.trim();
  if (matched) return matched;
  return 'unknown';
}

/** 用户消息（排除锚定/系统类消息） */
export function isUserMessage(msg: Record<string, unknown>): boolean {
  if (msg.role !== 'user') return false;
  const name = asString(msg.name);
  return name === undefined;
}

/** 用户可见正文：剥离尾部命令/技能注入块 */
export function visibleUserContent(content: string): string {
  const marker = '\n\n<<<MOSS-INJECT>>>';
  const idx = content.lastIndexOf(marker);
  if (idx >= 0) return content.slice(0, idx);
  if (content.startsWith('<<<MOSS-INJECT>>>')) return '';
  return content;
}

const SKILL_NAME_RE = /^[a-z][a-z0-9-]*$/;
const SKILL_TOKEN_RE = /(?:^|\s)\/([a-z][a-z0-9-]*)(?![a-z0-9-])/g;

export function skillTokensOf(text: string, skillNames: ReadonlySet<string>): string[] {
  const out: string[] = [];
  SKILL_TOKEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null = SKILL_TOKEN_RE.exec(text);
  while (match !== null) {
    const name = match[1];
    if (skillNames.has(name)) out.push(name);
    match = SKILL_TOKEN_RE.exec(text);
  }
  return out;
}

/** 已安装技能名集合（~/.moss/skills 下的目录名与单文件 .md 名） */
export async function loadSkillNames(env: Environment): Promise<Set<string>> {
  const names = new Set<string>();
  const entries = await readdir(join(env.dataDir, 'skills'), { withFileTypes: true }).catch(
    () => null,
  );
  for (const entry of entries ?? []) {
    const name = entry.isDirectory()
      ? entry.name
      : entry.isFile() && entry.name.endsWith('.md')
        ? entry.name.slice(0, -'.md'.length)
        : '';
    if (name !== '' && SKILL_NAME_RE.test(name)) names.add(name);
  }
  return names;
}

/** 同步版：SessionStore 在轮次边界持久化时计算用量（技能目录很小，一次 readdir） */
export function loadSkillNamesSync(env: Environment): Set<string> {
  const names = new Set<string>();
  try {
    const entries = readdirSync(join(env.dataDir, 'skills'), { withFileTypes: true });
    for (const entry of entries) {
      const name = entry.isDirectory()
        ? entry.name
        : entry.isFile() && entry.name.endsWith('.md')
          ? entry.name.slice(0, -'.md'.length)
          : '';
      if (name !== '' && SKILL_NAME_RE.test(name)) names.add(name);
    }
  } catch {
    // 目录不存在：空集合
  }
  return names;
}

/** 会话对象/JSON → UsageEntry（与历史 usage-index 完全同口径） */
export function extractUsageEntry(
  raw: unknown,
  dir: string,
  fallbackUpdatedAt: string,
  skillNames: ReadonlySet<string>,
): UsageEntry | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  const id = asString(rec.id);
  if (!id) return null;
  const createdAt = asString(rec.createdAt) ?? fallbackUpdatedAt;
  const updatedAt = asString(rec.updatedAt) ?? fallbackUpdatedAt;
  const telemetry = asRecord(rec.contextTelemetry);
  const totals = asRecord(telemetry?.usageTotals);
  const lastUsage = asRecord(telemetry?.lastUsage);
  const lastRun = asRecord(rec.lastRunStats);

  let prompt = 0;
  let cached = 0;
  let completion = 0;
  let requests = 0;
  if (totals) {
    prompt = asNumber(totals.promptTokens) ?? 0;
    cached = asNumber(totals.cachedTokens) ?? 0;
    completion = asNumber(totals.completionTokens) ?? 0;
    requests = asNumber(totals.requests) ?? 0;
  } else if (lastRun) {
    prompt = asNumber(lastRun.inputTokens) ?? 0;
    cached = asNumber(lastRun.cachedTokens) ?? 0;
    completion = asNumber(lastRun.outputTokens) ?? 0;
    requests = asNumber(lastRun.turns) ?? 0;
  } else if (lastUsage) {
    prompt = asNumber(lastUsage.promptTokens) ?? 0;
    cached = asNumber(lastUsage.cachedTokens) ?? 0;
    completion = asNumber(lastUsage.completionTokens) ?? 0;
    requests = 1;
  }

  const entry: UsageEntry = {
    id,
    dir,
    cwd: asString(rec.lastCwd) ?? '',
    createdAt,
    updatedAt,
    usage: {
      prompt: Math.max(0, prompt),
      cached: Math.max(0, Math.min(cached, Math.max(0, prompt))),
      completion: Math.max(0, completion),
      requests: Math.max(0, requests),
    },
    turns: 0,
    toolCalls: {},
    commands: {},
    skills: {},
    toolLastAt: {},
    cmdLastAt: {},
    skillLastAt: {},
    dayTokens: {},
    dayPrompt: {},
    dayCached: {},
    dayCompletion: {},
    dayRequests: {},
    dayActive: [],
    dayToolCalls: {},
    lastUser: '',
    llmMs: Math.max(0, asNumber(lastRun?.llmMs) ?? 0),
    toolMs: Math.max(0, asNumber(lastRun?.toolMs) ?? 0),
    decodeMs: Math.max(0, asNumber(lastRun?.decodeMs) ?? 0),
    outputTokens: Math.max(0, asNumber(lastRun?.outputTokens) ?? 0),
  };

  const activeDays = new Set<string>();
  const bump = (map: Record<string, number>, key: string, delta = 1): void => {
    map[key] = (map[key] ?? 0) + delta;
  };
  const touch = (map: Record<string, string>, key: string, at: string): void => {
    const prev = map[key];
    if (!prev || at > prev) map[key] = at;
  };

  for (const item of asArray(rec.messages)) {
    const msg = asRecord(item);
    if (!msg) continue;
    if (asString(msg.deletedAt) !== undefined) continue;
    if (msg.compacted === true) continue;
    const at = asString(msg.timestamp) ?? updatedAt;
    const day = dayKeyOf(at);
    if (day) activeDays.add(day);
    if (isUserMessage(msg)) {
      entry.turns += 1;
      const content = asString(msg.content) ?? '';
      const text = content.replace(/\s+/g, ' ').trim();
      if (text !== '') entry.lastUser = text.slice(0, LAST_USER_MAX);
      for (const skillName of skillTokensOf(visibleUserContent(content), skillNames)) {
        bump(entry.skills, skillName);
        touch(entry.skillLastAt, skillName, at);
      }
    }
    if (msg.role === 'system' && msg.name === 'skill-inject') {
      const name = skillNameOf(msg);
      bump(entry.skills, name);
      touch(entry.skillLastAt, name, at);
    }
    const calls = asArray(msg.toolCalls);
    if (calls.length > 0 && day) {
      entry.dayToolCalls[day] = (entry.dayToolCalls[day] ?? 0) + calls.length;
    }
    for (const callItem of calls) {
      const call = asRecord(callItem);
      const name = asString(call?.name);
      if (!name) continue;
      bump(entry.toolCalls, name);
      touch(entry.toolLastAt, name, at);
      if (name === 'skill') {
        const argsRaw = asString(call?.arguments);
        if (argsRaw) {
          try {
            const parsed = asRecord(JSON.parse(argsRaw));
            if (parsed?.action === 'use') {
              const target = asString(parsed.skill);
              if (target) {
                bump(entry.skills, target);
                touch(entry.skillLastAt, target, at);
              }
            }
          } catch {
            // 参数非合法 JSON：忽略
          }
        }
      }
      if (name === 'terminal') {
        const argsRaw = asString(call?.arguments);
        let command = '';
        if (argsRaw) {
          try {
            command = asString(asRecord(JSON.parse(argsRaw))?.command) ?? '';
          } catch {
            command = '';
          }
        }
        if (command !== '') {
          const program = programOf(command);
          if (program !== null) {
            bump(entry.commands, program);
            touch(entry.cmdLastAt, program, at);
          }
        }
      }
    }
  }

  entry.dayActive = [...activeDays];

  const dailyRecord = asRecord(telemetry?.usageDaily);
  if (dailyRecord) {
    for (const [day, value] of Object.entries(dailyRecord)) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
      const recDay = asRecord(value);
      if (!recDay) continue;
      bump(entry.dayPrompt, day, Math.max(0, asNumber(recDay.promptTokens) ?? 0));
      bump(entry.dayCached, day, Math.max(0, asNumber(recDay.cachedTokens) ?? 0));
      bump(entry.dayCompletion, day, Math.max(0, asNumber(recDay.completionTokens) ?? 0));
      bump(entry.dayRequests, day, Math.max(0, asNumber(recDay.requests) ?? 0));
    }
  } else {
    for (const sampleItem of asArray(telemetry?.cacheHits)) {
      const sample = asRecord(sampleItem);
      const day = dayKeyOf(asString(sample?.at));
      if (!day) continue;
      const p = Math.max(0, asNumber(sample?.promptTokens) ?? 0);
      const c = Math.max(0, Math.min(asNumber(sample?.cachedTokens) ?? 0, p));
      bump(entry.dayPrompt, day, p);
      bump(entry.dayCached, day, c);
      bump(entry.dayRequests, day, 1);
    }
  }

  const sumOf = (map: Record<string, number>): number =>
    Object.values(map).reduce((sum, value) => sum + value, 0);
  const restPrompt = Math.max(0, entry.usage.prompt - sumOf(entry.dayPrompt));
  const restCached = Math.max(0, Math.min(restPrompt, entry.usage.cached - sumOf(entry.dayCached)));
  const restCompletion = Math.max(0, entry.usage.completion - sumOf(entry.dayCompletion));
  const restRequests = Math.max(0, entry.usage.requests - sumOf(entry.dayRequests));
  const restDay = dayKeyOf(updatedAt);
  if (restDay !== null) {
    if (restPrompt > 0) bump(entry.dayPrompt, restDay, restPrompt);
    if (restCached > 0) bump(entry.dayCached, restDay, restCached);
    if (restCompletion > 0) bump(entry.dayCompletion, restDay, restCompletion);
    if (restRequests > 0) bump(entry.dayRequests, restDay, restRequests);
  }

  const tokenDays = new Set([...Object.keys(entry.dayPrompt), ...Object.keys(entry.dayCompletion)]);
  for (const day of tokenDays) {
    entry.dayTokens[day] = (entry.dayPrompt[day] ?? 0) + (entry.dayCompletion[day] ?? 0);
  }

  return entry;
}
