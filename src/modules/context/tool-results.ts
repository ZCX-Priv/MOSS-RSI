// src/modules/context/tool-results.ts
// 工具结果进入上下文的字节硬上限（默认 200KB）：
// - 超出时由调用方先把完整结果落盘，再用 buildClampedToolResult 生成头尾占位文本；
// - 截断按 UTF-8 字节边界（Buffer），避免切坏多字节字符；
// - 原文仍可通过文件路径 read，journal 也保留完整内容（agent 负责）。
// 本次事故的单条 run_code 结果 1,672,347 字符（约 120 万 token）就是缺失这一层的直接后果。

/** 默认单条工具结果上限（字节；与 billion-context toolOutputMaxBytes 对齐） */
export const DEFAULT_TOOL_RESULT_MAX_BYTES = 200 * 1024;

export interface ClampedToolResult {
  /** 替换后的上下文文本（头 + 中段省略说明 + 尾） */
  text: string;
  /** 是否发生截断 */
  clamped: boolean;
  /** 原始字节数 */
  originalBytes: number;
  /** 原始字符数 */
  originalChars: number;
}

/** 安全截取 UTF-8 文本的前 N 字节（不切坏多字节字符） */
export function sliceUtf8Head(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return '';
  const buf = Buffer.from(text, 'utf8');
  if (buf.length <= maxBytes) return text;
  let end = maxBytes;
  // 回退到字符边界：UTF-8 续字节形如 10xxxxxx
  while (end > 0 && (buf[end] & 0xc0) === 0x80) end--;
  return buf.subarray(0, end).toString('utf8');
}

/** 安全截取 UTF-8 文本的后 N 字节（不切坏多字节字符） */
export function sliceUtf8Tail(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return '';
  const buf = Buffer.from(text, 'utf8');
  if (buf.length <= maxBytes) return text;
  let start = buf.length - maxBytes;
  // 前进到字符边界
  while (start < buf.length && (buf[start] & 0xc0) === 0x80) start++;
  return buf.subarray(start).toString('utf8');
}

/**
 * 构造上下文用的截断文本。
 * @param text 完整工具结果
 * @param maxBytes 上限（默认 200KB）
 * @param filePath 完整内容落盘路径（追加在占位提示里）
 */
export function buildClampedToolResult(
  text: string,
  maxBytes: number = DEFAULT_TOOL_RESULT_MAX_BYTES,
  filePath?: string,
): ClampedToolResult {
  const originalBytes = Buffer.byteLength(text, 'utf8');
  const originalChars = text.length;
  if (maxBytes <= 0 || originalBytes <= maxBytes) {
    return { text, clamped: false, originalBytes, originalChars };
  }
  // 头 60% + 尾 20%，剩余 20% 留给说明与路径
  const headBudget = Math.floor(maxBytes * 0.6);
  const tailBudget = Math.floor(maxBytes * 0.2);
  const head = sliceUtf8Head(text, headBudget);
  const tail = sliceUtf8Tail(text, tailBudget);
  const location = filePath ? `完整内容已落盘：${filePath}\n` : '';
  const notice =
    `\n\n…（工具结果过大，视图内中段省略约 ${Math.max(0, originalChars - head.length - tail.length)} 字符；` +
    `原始 ${originalChars} 字符 / ${originalBytes} 字节）…\n` +
    `${location}` +
    `需要完整内容时用 read 工具读取上述路径（可分页），或重新执行命令并缩小输出范围。\n\n`;
  return {
    text: `${head}${notice}${tail}`,
    clamped: true,
    originalBytes,
    originalChars,
  };
}
