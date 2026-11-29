// src/modules/context/compiler/location.ts
// 环境位置探测：城市级 IP 定位（ipapi.co / ipinfo.io），失败回退时区。
// - 结果缓存到 ~/.moss/cache/geolocation.json（原子写），默认 24h；
// - 同一进程内 memory 缓存；探测失败不阻断会话；
// - 只返回城市级文本，不保存经纬度或 IP。

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Environment } from '../../../core/types';
import type { LocationConfig, LocationResult } from '../types';

const CACHE_FILE = 'geolocation.json';

let memory: LocationResult | null = null;
let probing: Promise<void> | null = null;

/** 本地 UTC 偏移（UTC+08:00 / UTC-05:00） */
export function utcOffsetText(date: Date): string {
  const offset = -date.getTimezoneOffset();
  const sign = offset >= 0 ? '+' : '-';
  const abs = Math.abs(offset);
  const hh = String(Math.floor(abs / 60)).padStart(2, '0');
  const mm = String(abs % 60).padStart(2, '0');
  return `UTC${sign}${hh}:${mm}`;
}

/** 时区回退文本（无 IP 位置时使用） */
export function timezoneLocationText(date = new Date()): string {
  let tz = 'UTC';
  try {
    tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    // 保持 UTC
  }
  return `时区 ${tz}（${utcOffsetText(date)}）`;
}

/** 测试用：清空进程内位置缓存（不删除磁盘缓存） */
export function resetLocationCacheForTests(): void {
  memory = null;
  probing = null;
}

/** 当前进程内的位置结果（未探测/已过期返回 null） */
export function getLocationResult(cfg?: LocationConfig): LocationResult | null {
  if (!memory) return null;
  if (cfg && !isFresh(memory, cfg)) return null;
  return memory;
}

/** 当前位置文本（仅用于展示；未探测返回 null） */
export function getLocationText(): string | null {
  return memory?.text ?? null;
}

/** 位置展示后缀：`位置: 中国·上海（IP 定位）` / `位置: 时区 ...（IP 定位不可用）` */
export function locationSuffix(cfg?: LocationConfig): string {
  const result = getLocationResult(cfg);
  if (result?.source === 'ip') return `位置: ${result.text}（IP 定位）`;
  if (result?.source === 'timezone') return `位置: ${result.text}（IP 定位不可用）`;
  return `位置: ${timezoneLocationText()}（IP 定位不可用）`;
}

/**
 * 预热位置（幂等）：
 * - 命中未过期缓存 → 直接使用；
 * - 否则按 endpoints 顺序请求；全部失败 → 缓存时区回退结果（同样 24h，避免频繁重试）；
 * - 同一进程内并发调用共享同一个 Promise。
 */
export async function ensureLocationProbed(
  env: Environment,
  cfg: LocationConfig,
): Promise<void> {
  if (!cfg.enabled) return;
  if (memory && isFresh(memory, cfg)) return;
  if (probing) return probing;

  const cached = readCache(env, cfg);
  if (cached) {
    memory = cached;
    return;
  }

  probing = (async () => {
    for (const endpoint of cfg.endpoints) {
      const text = await fetchLocation(endpoint, cfg.timeoutMs);
      if (!text) continue;
      const result: LocationResult = { text, source: 'ip', at: Date.now() };
      memory = result;
      writeCache(env, result);
      return;
    }
    const fallback: LocationResult = {
      text: timezoneLocationText(),
      source: 'timezone',
      at: Date.now(),
    };
    memory = fallback;
    writeCache(env, fallback);
  })().finally(() => {
    probing = null;
  });

  return probing;
}

// ============================================================================
// 内部
// ============================================================================

function isFresh(result: LocationResult, cfg: LocationConfig): boolean {
  const ttl = Math.max(1, cfg.cacheTtlHours) * 3600_000;
  return Date.now() - result.at < ttl;
}

function cachePath(env: Environment): string {
  return join(env.dataDir, 'cache', CACHE_FILE);
}

function readCache(env: Environment, cfg: LocationConfig): LocationResult | null {
  try {
    const raw = JSON.parse(readFileSync(cachePath(env), 'utf8')) as Partial<LocationResult>;
    if (
      typeof raw.text === 'string' &&
      raw.text.trim() !== '' &&
      (raw.source === 'ip' || raw.source === 'timezone') &&
      typeof raw.at === 'number'
    ) {
      const result: LocationResult = { text: raw.text, source: raw.source, at: raw.at };
      return isFresh(result, cfg) ? result : null;
    }
  } catch {
    // 缺失/损坏：重新探测
  }
  return null;
}

function writeCache(env: Environment, result: LocationResult): void {
  try {
    const path = cachePath(env);
    mkdirSync(dirname(path), { recursive: true });
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(result), 'utf8');
    renameSync(tmp, path);
  } catch {
    // 缓存写失败不影响本次结果
  }
}

async function fetchLocation(endpoint: string, timeoutMs: number): Promise<string | null> {
  try {
    const resp = await fetch(endpoint, {
      method: 'GET',
      headers: { accept: 'application/json', 'user-agent': 'MOSS/1.2' },
      signal: AbortSignal.timeout(Math.max(200, timeoutMs)),
    });
    if (!resp.ok) return null;
    const data = (await resp.json()) as Record<string, unknown>;
    return formatIpLocation(data);
  } catch {
    return null;
  }
}

function formatIpLocation(data: Record<string, unknown>): string | null {
  const countryRaw = pickString(data.country_name, data.country);
  const country = countryRaw ? countryDisplayName(countryRaw) : '';
  const region = pickString(data.region, data.region_name, data.province);
  const city = pickString(data.city);
  const parts: string[] = [];
  for (const part of [country, region, city]) {
    if (part && !parts.includes(part)) parts.push(part);
  }
  return parts.length > 0 ? parts.join('·') : null;
}

function pickString(...values: unknown[]): string | null {
  for (const value of values) {
    if (typeof value === 'string' && value.trim() !== '') return value.trim();
  }
  return null;
}

/** 2 位国家码 → 本地化国家名；失败保留原值 */
function countryDisplayName(value: string): string {
  if (value.length !== 2) return value;
  try {
    return new Intl.DisplayNames(['zh-CN'], { type: 'region' }).of(value.toUpperCase()) ?? value;
  } catch {
    return value;
  }
}
