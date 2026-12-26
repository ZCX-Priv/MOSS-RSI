// UI/TUI/src/channel/side-prompts.ts
/**
 * TUI 侧调用（`/btw`、`/recap`）的后端无关提示契约：一次无工具、
 * 单答案的辅助调用被问了什么，以及如何读回 recap 答案。每个后端的侧调用
 * 使用相同措辞：MOSS 通过其自身派生历史发送它们（`view/sideQuestion.ts`、
 * `recap.ts`），MOSS 通过对话的一次性分叉发送（`backends/MOSS/side-query.ts`）。
 *
 * 纯文本：无 I/O，无厂商类型。
 */

/**
 * `/btw` 侧线程中的一组较早问答，由线程存储交给
 * 下一次提问（答案已按每条答案的预算裁剪）。
 */
export interface SideThreadPriorTurn {
  readonly question: string;
  readonly answer: string;
}

/**
 * 将侧线程的最近回合带入下一次单回合询问：
 * 这些问答对作为显式引用上下文放在问题载荷中传递，
 * 使每个后端的一次性侧调用保持自身契约不变
 * （包装器仍然看到“一个问题、一个答案、无工具”）。结果
 * 就是调用方作为问题传给 `sideQuery.ask` 的内容，而不是
 * 第二个对话：这里不会向任何地方写入会话记录。
 *
 * `omittedOlder` 是被预算（回合窗口或字符预算）从
 * 线程前端丢弃的已完成问答对数量；该说明让
 * 模型知道存在更早的回合，而不是静默遗忘。
 */
export function sideThreadQuestion(
  question: string,
  prior: readonly SideThreadPriorTurn[] = [],
  omittedOlder = 0,
): string {
  if (prior.length === 0 && omittedOlder === 0) return question;
  const omitted =
    omittedOlder > 0
      ? `
${omittedOlder} earlier pair(s) of this thread are omitted here to stay within the context budget.`
      : '';
  const pairs = prior
    .map(
      (turn, index) => `<side-thread-pair n="${index + 1}">
Q: ${turn.question}
A: ${turn.answer}
</side-thread-pair>`,
    )
    .join('\n');
  return `<side-thread-context>
The quoted pairs below are the recent history of this side thread: quick
questions the user asked alongside the main session, with the answers given
at the time. Treat them as shared context for the new question at the end.
They are not turns of the main conversation and carry no tool results.${omitted}
</side-thread-context>

${pairs}

${question}`;
}
