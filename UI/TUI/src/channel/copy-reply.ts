// UI/TUI/src/channel/copy-reply.ts
/**
 * `/copy [N]`：从投影后的转录中选取一条助手回复，并将其源文本交给剪贴板。
 *
 * “回复”是一个回合，而不是一条投影出的 `assistant` 行：调用工具的回合会
 * 产生多条助手行（调用前的叙述、调用后的最终答案），而用户所说的“答案”指
 * 最后那条。因此提取器按回合保留最后一条非空 `assistant` 行，并在 `user`
 * 或 `turn-summary` 边界开始新回合。推理、工具卡片、通知、本地报告和回合
 * 摘要绝不会成为复制来源。
 *
 * `[N]` 是倒数第 N 条回复（1 = 最新），与其他编码代理既有的 `/copy` 语义
 * 一致。文本是模型产生的原始 Markdown，去掉屏幕上不可见的前导 `⏵` 自述行
 * （`stripNarration`，与 `MessageList` 一致）。
 *
 * 当回合正在运行（`working: true`）时，末尾回合在所有阶段（思考、工具调用、
 * 仅空白增量或工具前叙述）都标记为 `streaming`，因此 `/copy` 会一致地拒绝
 * 它，而 `/copy 2+` 仍可指向已落定的更早回合。
 *
 * 超出转录窗口的行会被折叠成短预览。复制路径绝不能把该预览当作答案粘贴，
 * 因此调用方传入 `restore` 回调，从持久记录中取回完整文本并返回新的 `rows`
 * 快照（`TuiRuntime.rows` 返回分离的冻结副本，因此重新扫描恢复前的数组永远
 * 看不到恢复出的文本）。只有仍无法恢复的回复才被拒绝。
 */
import type { ChatRow } from '../view/contracts/channel-view';
import { stripNarration } from '../lib/narration';

/** 一条可复制的助手回复，按时间顺序排列。 */
interface AssistantReply {
  /** 该轮次最终非空助手文本的原始 Markdown 源。 */
  readonly text: string;
  /** 该行当前持有折叠预览，而不是完整文本。 */
  readonly folded: boolean;
  /** 该轮次或行仍在活跃生成中。 */
  readonly streaming: boolean;
}

/** 提取回复时描述实时轮次状态的选项。 */
interface AssistantReplyOptions {
  /** 当所绑定通道有进行中的回合时为 true（`channel.working`）。 */
  readonly working?: boolean;
}

/** 解析一个 `/copy [N]` 请求的结果。 */
export type CopyReplyResult =
  | { readonly kind: 'ready'; readonly text: string }
  | { readonly kind: 'empty' }
  | { readonly kind: 'out-of-range'; readonly count: number }
  | { readonly kind: 'streaming' }
  | { readonly kind: 'folded' };

/**
 * 解析可选的 `/copy` 参数。参数缺失表示最近
 * 一条回复；任何不是正十进制整数的内容都是用法
 * 错误（返回 `undefined`，绝不强制转换）。
 * @param raw - 命令名之后的所有内容。
 * @returns 从 1 起的回复索引，输入无效时为 undefined。
 */
export function parseCopyCount(raw: string): number | undefined {
  const trimmed = raw.trim();
  if (trimmed === '') return 1;
  if (!/^[0-9]+$/u.test(trimmed)) return undefined;
  const count = Number(trimmed);
  return Number.isSafeInteger(count) && count >= 1 ? count : undefined;
}

/**
 * 从投影后的转录中收集可复制的回复，最早的在前。
 *
 * `user` 或 `turn-summary` 行会结束它之前的回合；一个回合内
 * 只有最后一个非空 `assistant` 行会保留，因此 assistant 叙述
 * 之后跟工具调用和最终回答时，只产出那个回答。首个 user 行
 * 之前的行（恢复的窗口）自成一个回合。
 *
 * 未折叠的已定稿行会剥离不可见的行首 `⏵` 自述行
 * （与 `MessageList` 一致）；折叠行保留其扁平化预览，
 * 直到 `restore()` 带回完整的多行文本。
 * @param rows - channel 当前的转录行，按显示顺序。
 * @param options - 可选的实时回合状态（`working`）。
 * @returns 每个产出了 assistant 文本的回合一条（当 `working` 为 true 时
 *   加上活跃的尾部回合）。
 */
function assistantReplies(
  rows: readonly ChatRow[],
  options: AssistantReplyOptions = {},
): AssistantReply[] {
  const replies: AssistantReply[] = [];
  let current:
    { text: string; folded: boolean; streaming: boolean; narrationOnly: boolean } | undefined;
  const flush = (): void => {
    if (current !== undefined) {
      replies.push({
        text: current.text,
        folded: current.folded,
        streaming: current.streaming,
      });
    }
    current = undefined;
  };
  for (const row of rows) {
    if (row.kind === 'user' || row.kind === 'turn-summary') {
      flush();
      continue;
    }
    if (row.kind !== 'assistant') continue;
    if (row.streaming === true) {
      // 活动的流式步骤会取代此前任何已定格的叙述，在
      // 本轮中，即使其初始 delta 是空白或部分的 `⏵`
      // 行——流式传输期间绝不回退到中间步骤。
      current = { text: row.text, folded: false, streaming: true, narrationOnly: false };
      continue;
    }
    if (row.folded === true) {
      // 折叠预览会把换行压成空格（`preview(..., 200)`），因此
      // `stripNarration` 会抹掉以 `⏵` 为前缀的预览；等待恢复。
      if (row.text.trim() === '') continue;
      current = { text: row.text, folded: true, streaming: false, narrationOnly: false };
      continue;
    }
    const stripped = stripNarration(row.text);
    if (stripped.trim() !== '') {
      current = { text: stripped, folded: false, streaming: false, narrationOnly: false };
      continue;
    }
    // 保留已稳定的纯叙述文本回复（按……在屏幕上可见
    // MessageList 的 `assistantDisplayText`），当该轮次没有真实主体时，
    // 不让它覆盖同一轮次中较早的真实回答。
    if (
      (current === undefined || current.narrationOnly) &&
      (row.images?.length ?? 0) === 0 &&
      row.text.trim() !== ''
    ) {
      current = { text: row.text, folded: false, streaming: false, narrationOnly: true };
    }
  }
  if (options.working === true) {
    // 运行中的回合在步骤之间保持流式（工具调用、思考或
    // 在其首个文本 token 之前），保持 `/copy 1` 被拒绝而 `/copy 2+`
    // 固定到先前已稳定的轮次，而不出现轮次中索引跳变。
    current =
      current !== undefined
        ? { ...current, streaming: true }
        : { text: '', folded: false, streaming: true, narrationOnly: false };
  }
  flush();
  return replies;
}

/**
 * 处理一次 `/copy [N]` 请求，按需恢复折叠行。
 *
 * `restore` 执行持久记录恢复（channel 的“加载更早”路径），
 * 并返回刷新后的 `rows` 快照（`TuiRuntime.rows` 产出
 * 分离的冻结副本，因此重新扫描恢复前的 `rows` 仍会
 * 看到 `folded: true`）。仅当目标回复处于折叠状态时才调用它，
 * 因此普通复制绝不触碰转录。若恢复后的快照仍报告该行折叠，
 * 则拒绝该回复，而不是粘贴其预览。
 * @param rows - channel 当前的转录行。
 * @param index - 基于 1 的第 N 条最新回复。
 * @param restore - 拉回折叠行的完整文本并返回新的行。
 * @param options - 可选的实时回合状态（`working`）。
 * @returns 要复制的文本，或请求无法满足的原因。
 */
export function resolveCopyReply(
  rows: readonly ChatRow[],
  index: number,
  restore: () => readonly ChatRow[],
  options: AssistantReplyOptions = {},
): CopyReplyResult {
  const replies = assistantReplies(rows, options);
  if (replies.length === 0) return { kind: 'empty' };
  if (index > replies.length) return { kind: 'out-of-range', count: replies.length };
  const target = replies[replies.length - index]!;
  // 折叠行按定义已定型，但流式行仍可能
  // 通过 `/copy 2` 寻址；只有选中的回复才决定是否拒绝。
  if (target.streaming) return { kind: 'streaming' };
  if (!target.folded) return { kind: 'ready', text: target.text };

  const afterRestore = restore();
  const restored = assistantReplies(afterRestore, options);
  if (restored.length === 0) return { kind: 'empty' };
  if (index > restored.length) return { kind: 'out-of-range', count: restored.length };
  const next = restored[restored.length - index]!;
  if (next.folded) return { kind: 'folded' };
  if (next.streaming) return { kind: 'streaming' };
  return { kind: 'ready', text: next.text };
}
