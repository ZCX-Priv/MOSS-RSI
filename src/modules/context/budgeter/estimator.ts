// src/modules/context/budgeter/estimator.ts
// token 估算：按字符类别自适应（CJK ~0.6 token/rune，ASCII ~0.3 token/char，其他 ~0.5），
// 消息级估算含 chat framing 与 tool_call 结构开销。
// 旧实现「CJK 1 token/rune + bytes/4 英文」在代码/JSON/中文混合场景偏差可达 2~3 倍，
// 是「30% 却触发 80% 压缩」与压缩后超窗 400 的成因之一；此处改为分类计数 + 真实 usage 校准兜底。

import type { ContextMessage } from '../types';

/** 单条消息的 chat framing 开销（role/name 等结构字段） */
const MSG_FRAMING_TOKENS = 4;
/** 单个 tool_call 的结构开销（id/type 包裹） */
const TOOLCALL_FRAMING_TOKENS = 8;
/** 纯 ASCII 文本的 token 比率（代码/英文经验值 ~3.3 chars/token） */
const ASCII_TOKENS_PER_CHAR = 0.3;
/** CJK 文本的 token 比率（DeepSeek/主流 tokenizer 中文 ~0.6 token/字） */
const CJK_TOKENS_PER_RUNE = 0.6;
/** 其他符号（标点/emoji/空白）的 token 比率 */
const OTHER_TOKENS_PER_RUNE = 0.5;
/** 单张图片的保守 token 估算（多模态模型；文本模型不产生图片 token） */
const IMAGE_TOKENS = 1200;

/** 纯 ASCII 快速判定（代码/英文消息走常数时间比率，避免逐字符扫描） */
const ASCII_ONLY_RE = /^[\x00-\x7F]*$/;

/** 是否 CJK 字符（中日韩统一表意文字、假名、韩文音节） */
function isCjkCodePoint(cp: number): boolean {
  return (
    (cp >= 0x3040 && cp <= 0x30ff) || // 平假名/片假名
    (cp >= 0x3400 && cp <= 0x4dbf) || // CJK 扩展 A
    (cp >= 0x4e00 && cp <= 0x9fff) || // CJK 基本区
    (cp >= 0xf900 && cp <= 0xfaff) || // CJK 兼容表意
    (cp >= 0xac00 && cp <= 0xd7af) // 韩文音节
  );
}

/**
 * 跨语言 token 估算（分类计数）：
 * - 纯 ASCII（代码/英文）：0.3 token/char；
 * - 含 CJK：CJK 0.6 token/rune + ASCII 0.3 token/char + 其他 0.5 token/rune。
 * 真实 provider tokenizer 的比例由 TokenCalibrator 用 usage 反馈校准。
 */
export function estimateTextTokens(text: string): number {
  if (text.length === 0) return 0;
  if (ASCII_ONLY_RE.test(text)) {
    return Math.ceil(text.length * ASCII_TOKENS_PER_CHAR);
  }
  let cjk = 0;
  let ascii = 0;
  let other = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    if (isCjkCodePoint(cp)) cjk++;
    else if (cp < 0x80) ascii++;
    else other++;
  }
  return Math.ceil(
    cjk * CJK_TOKENS_PER_RUNE + ascii * ASCII_TOKENS_PER_CHAR + other * OTHER_TOKENS_PER_RUNE,
  );
}

/** 图片 token 估算（多模态；按张数保守计价） */
export function estimateImageTokens(count: number): number {
  if (!Number.isFinite(count) || count <= 0) return 0;
  return Math.ceil(count) * IMAGE_TOKENS;
}

/**
 * 单条消息 token 估算。
 * @param includeThinking 是否计入 thinking。默认 false：OpenAI 兼容 provider 默认不回传
 *   reasoning_content，若把历史 thinking 计入会让长程会话估算虚高数倍（实测 54% vs 真实 24%）。
 */
export function estimateMessageTokens(m: ContextMessage, includeThinking = false): number {
  let total = MSG_FRAMING_TOKENS;
  total += estimateTextTokens(m.content);
  if (includeThinking && m.thinking) total += estimateTextTokens(m.thinking);
  if (m.toolCallId) total += estimateTextTokens(m.toolCallId);
  if (m.name) total += estimateTextTokens(m.name);
  if (m.toolCalls) {
    for (const tc of m.toolCalls) {
      total += TOOLCALL_FRAMING_TOKENS;
      total += estimateTextTokens(tc.id);
      total += estimateTextTokens(tc.name);
      total += estimateTextTokens(tc.arguments);
    }
  }
  return total;
}

/** 文本 UTF-8 字节数（序列化请求体体积的准确口径） */
export function estimateTextBytes(text: string): number {
  if (text.length === 0) return 0;
  return Buffer.byteLength(text, 'utf8');
}

/**
 * 单条消息的「文本部分」字节数估算（content/name/toolCallId/toolCalls 的 UTF-8 字节）。
 * 不含图片字节——图片体积由调用方按文件真实大小核算（view-builder 的 imagePathBytes），
 * 因为图片以 base64 内联，与文本字节不是一个量级、且需要读盘/stat。
 */
export function estimateMessageBytes(m: ContextMessage, includeThinking = false): number {
  let total = estimateTextBytes(m.content);
  if (includeThinking && m.thinking) total += estimateTextBytes(m.thinking);
  if (m.toolCallId) total += estimateTextBytes(m.toolCallId);
  if (m.name) total += estimateTextBytes(m.name);
  if (m.toolCalls) {
    for (const tc of m.toolCalls) {
      total += estimateTextBytes(tc.id);
      total += estimateTextBytes(tc.name);
      total += estimateTextBytes(tc.arguments);
    }
  }
  // chat 结构字段（role/分隔符等）的保守开销
  total += 32;
  return total;
}

/** 消息列表 token 估算总和（默认不计 thinking，与发送视图口径一致） */
export function estimateMessagesTokens(
  msgs: readonly ContextMessage[],
  includeThinking = false,
): number {
  let total = 0;
  for (const m of msgs) total += estimateMessageTokens(m, includeThinking);
  return total;
}

/** 消息实际发送字符数（校准用：与 provider 计费的 prompt 对齐的内容口径） */
export function messageChars(m: ContextMessage, includeThinking = false): number {
  let n = m.content.length;
  if (includeThinking && m.thinking) n += m.thinking.length;
  if (m.name) n += m.name.length;
  if (m.toolCallId) n += m.toolCallId.length;
  if (m.toolCalls) {
    for (const tc of m.toolCalls) {
      n += tc.name.length + tc.arguments.length + tc.id.length;
    }
  }
  return n;
}

/** 消息列表总字符数（includeThinking 需与发送视图口径一致） */
export function messagesChars(
  msgs: readonly ContextMessage[],
  includeThinking = false,
): number {
  let n = 0;
  for (const m of msgs) n += messageChars(m, includeThinking);
  return n;
}

/**
 * 解析模型上下文窗口 token 数。
 * ModelConfig.contextWindow 形如 '200k' / '1m' / '128000'；缺失/非法回退 128000。
 */
export function parseContextWindow(contextWindow: string | undefined): number {
  if (!contextWindow) return 128000;
  const raw = contextWindow.trim().toLowerCase();
  const match = /^(\d+(?:\.\d+)?)([km]?)$/.exec(raw);
  if (!match) {
    const plain = Number.parseInt(raw, 10);
    return Number.isFinite(plain) && plain > 0 ? plain : 128000;
  }
  const value = Number.parseFloat(match[1]);
  const unit = match[2];
  const mult = unit === 'k' ? 1_000 : unit === 'm' ? 1_000_000 : 1;
  const tokens = Math.round(value * mult);
  return tokens > 0 ? tokens : 128000;
}
