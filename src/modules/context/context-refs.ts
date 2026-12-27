// src/modules/context/context-refs.ts
// 稳定消息引用（refs）：每条会话消息一个永不改变、永不复用的短地址（m00001…）。
// 用途：模型用 refs 指定压缩范围/引用历史；压缩、重启、重试、撤回都不会让引用错位。
// 旧会话惰性补齐；ref 持久化在消息上（AgentMessage.ref），contextRefSeq 单调递增。

import type { ContextSessionLike } from './types';

/** ref 前缀 */
const REF_PREFIX = 'm';
/** ref 正则（仅接受 m + 数字；防注入） */
const REF_RE = /^m(\d{1,7})$/;
/** ref 位数（m00001） */
const REF_PAD = 5;

/** 序号 → ref 文本 */
export function formatRef(seq: number): string {
  const n = Math.max(0, Math.floor(seq));
  return `${REF_PREFIX}${String(n).padStart(REF_PAD, '0')}`;
}

/** ref 文本 → 序号（非法返回 null） */
export function parseRef(ref: string): number | null {
  const m = REF_RE.exec(ref.trim());
  if (!m) return null;
  const n = Number.parseInt(m[1], 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** 是否为合法 ref 文本 */
export function isRef(value: unknown): value is string {
  return typeof value === 'string' && REF_RE.test(value.trim());
}

/** 解析 ref 区间（"m00012-m00040" / "m00012~m00040" / 单 ref） */
export function parseRefRange(input: string): { start: string; end: string } | null {
  const text = input.trim();
  if (text === '') return null;
  const parts = text.split(/\s*(?:-|~|\.\.)\s*/);
  if (parts.length === 1) {
    if (!isRef(parts[0])) return null;
    return { start: parts[0], end: parts[0] };
  }
  if (parts.length !== 2) return null;
  if (!isRef(parts[0]) || !isRef(parts[1])) return null;
  const a = parseRef(parts[0]);
  const b = parseRef(parts[1]);
  if (a === null || b === null) return null;
  return a <= b ? { start: parts[0], end: parts[1] } : { start: parts[1], end: parts[0] };
}

/**
 * 惰性补齐缺失 ref（旧会话/新消息）。
 * 分配基于 contextRefSeq 单调递增；已存在 ref 不改动。
 * @returns 是否发生变更（调用方据此持久化 session）
 */
export function ensureMessageRefs(session: ContextSessionLike): boolean {
  let changed = false;
  // 序号从「已有最大 ref」与 contextRefSeq 的较大者开始，避免旧数据冲突
  let seq =
    typeof session.contextRefSeq === 'number' && Number.isFinite(session.contextRefSeq)
      ? Math.max(0, Math.floor(session.contextRefSeq))
      : 0;
  for (const m of session.messages) {
    if (isRef(m.ref)) {
      const n = parseRef(m.ref);
      if (n !== null && n > seq) seq = n;
    }
  }
  for (const m of session.messages) {
    if (isRef(m.ref)) continue;
    seq += 1;
    m.ref = formatRef(seq);
    changed = true;
  }
  if (session.contextRefSeq !== seq) {
    session.contextRefSeq = seq;
    changed = true;
  }
  return changed;
}

/** ref → 当前 messages 下标（不存在返回 -1） */
function refToIndex(session: ContextSessionLike, ref: string): number {
  if (!isRef(ref)) return -1;
  return session.messages.findIndex((m) => m.ref === ref);
}

/** 会话当前最新 ref（无消息返回 null） */
export function latestRef(session: ContextSessionLike): string | null {
  for (let i = session.messages.length - 1; i >= 0; i--) {
    const ref = session.messages[i].ref;
    if (isRef(ref)) return ref;
  }
  return null;
}

/**
 * 把 ref 区间解析成消息下标闭区间（start <= end）。
 * 任一端不存在或顺序颠倒 → null。
 */
export function resolveRefRange(
  session: ContextSessionLike,
  startRef: string,
  endRef: string,
): { startIndex: number; endIndex: number; refs: string[] } | null {
  const startIndex = refToIndex(session, startRef);
  const endIndex = refToIndex(session, endRef);
  if (startIndex < 0 || endIndex < 0) return null;
  const lo = Math.min(startIndex, endIndex);
  const hi = Math.max(startIndex, endIndex);
  const refs: string[] = [];
  for (let i = lo; i <= hi; i++) {
    const ref = session.messages[i].ref;
    if (isRef(ref)) refs.push(ref);
  }
  return { startIndex: lo, endIndex: hi, refs };
}

/** ref 数组排序（按序号） */
export function sortRefs(refs: readonly string[]): string[] {
  return [...refs].sort((a, b) => (parseRef(a) ?? 0) - (parseRef(b) ?? 0));
}

/**
 * ref 标签（模型可能模仿输出的 `[m00001]` 前缀）。
 * 与 REF_RE 同口径（m + 1~7 位数字），并排除后跟 `(`/`[` 的 markdown 链接文本。
 */
const REF_TAG_GLOBAL_RE = /\[m\d{1,7}\](?![(\[])[ \t]*/g;

/** 剥离文本中的全部 ref 标签（及其后的水平空白）；热路径无标签时零成本返回原串 */
export function stripRefTags(text: string): string {
  if (!text || !text.includes('[m')) return text;
  return text.replace(REF_TAG_GLOBAL_RE, '');
}

/** 尾部「可能是未完成 ref 标签」的起点下标；无则返回 -1 */
function findPartialRefTagStart(text: string): number {
  const lastOpen = text.lastIndexOf('[');
  if (lastOpen < 0) return -1;
  const tail = text.slice(lastOpen);
  if (tail === '[') return lastOpen;
  // "[m" 或 "[m" + 1~7 位数字：等待后续分片补全（超过 7 位数字则不可能是合法 ref）
  if (!/^\[m\d*$/.test(tail)) return -1;
  return tail.length - 2 <= 7 ? lastOpen : -1;
}

/**
 * 流式 ref 标签剥离器（跨分片安全）：
 * - push(chunk) 返回可立即安全输出的文本（尾部可能是标签前缀的部分先暂存）；
 * - flush() 返回结束时仍暂存的残余（未构成标签则原样放行，避免吞字）。
 */
export function createRefTagStripper(): { push: (chunk: string) => string; flush: () => string } {
  let buffer = '';
  return {
    push(chunk: string): string {
      if (!chunk) return '';
      buffer += chunk;
      const out = buffer.replace(REF_TAG_GLOBAL_RE, '');
      const holdStart = findPartialRefTagStart(out);
      if (holdStart >= 0) {
        buffer = out.slice(holdStart);
        return out.slice(0, holdStart);
      }
      buffer = '';
      return out;
    },
    flush(): string {
      const rest = buffer;
      buffer = '';
      return stripRefTags(rest);
    },
  };
}
