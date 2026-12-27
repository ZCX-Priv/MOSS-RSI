// UI/WebUI/src/lib/heal-rejected.ts
// 判定工具结果是否为「healer 参数校验拒绝」（工具从未执行）：
// 新数据带 metadata.healRejected；旧历史数据以 healer 错误模板的固定首行前缀兜底。

/** 与 agent/prompt/heal/tool-error.md 模板的首行前缀一致 */
const HEAL_REJECTED_PREFIX = '[工具调用失败]';

export function isHealRejectedToolResult(
  result?: {
    isError?: boolean;
    metadata?: { healRejected?: boolean };
    content?: ReadonlyArray<{ type: string; text?: string }>;
  } | null,
): boolean {
  if (!result) return false;
  if (result.metadata?.healRejected === true) return true;
  if (result.isError !== true) return false;
  const text = result.content?.find((c) => c.type === 'text')?.text;
  return typeof text === 'string' && text.startsWith(HEAL_REJECTED_PREFIX);
}
