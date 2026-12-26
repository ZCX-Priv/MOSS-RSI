// UI/TUI/src/lib/input-paste.ts
/**
 * 输入粘贴的**共享语义**。
 *
 * 只抽两条输入真正同源的东西：
 * 1. **粘贴管线**——载荷清洗（win32 输入记录残渣、终端控制字节、\r 规整、
 *    bracketed paste 标记字节）与单行插入；
 * 2. **组合键匹配**——`paste` 动作经 keymap 的生效组合键（可重映射），
 *    谁都不许再硬编码 `ctrl+v` 字符串。
 *
 * 异步落点守则由调用方各自落地：PromptInput 用 revision lease（与会话代次、
 * 图片租约耦合）。
 */

import stripAnsi from 'strip-ansi';

/**
 * 可编辑提示词文本必须具有一个稳定的源到屏幕几何映射。
 * 渲染器将 ANSI 解释为零宽样式，并相对于全局制表位
 * 展开制表符；在 `value` 中保留其中任何一个，都会让换行/点击映射
 * 计算不同的单元，并可能在选择期间拆分转义序列。
 * 在入口处剥离终端控制字符并展开制表符，同时保留换行符。
 */
const EDITABLE_CONTROL = /[\u0000-\u0009\u000b-\u001f\u007f]/u;

/**
 * 以文本形式到达可编辑缓冲区而非被翻译的原始 win32-input-mode 记录
 * （`CSI Vk;Sc;Uc;Kd;Cs;Rc _`）。`stripAnsi` 消费了记录头，却把其终止符 `_`
 * 留在草稿中——用户在多行粘贴后看到的游离下划线（issue #1090）。只有完整
 * 的记录语法（恰好五个 `;` 分隔符）才会匹配，因此真正的 `_` 和普通括号
 * 文本原样存活。
 *
 * 本规则是粘贴完整性契约的删除侧，与解析器的职责划分是刻意的（T-FIX-06）：
 * 解析器的记录解码器（`parse-keypress.ts` 的 `decodeWin32RecordText` /
 * `decodeLiteralRecordText`）会重写它能证明是记录的记录流——包括近似命中
 * 的拼写——而本规则随后删除任何剩余的完整记录。因此解码器拒绝的形态
 * （没有转换证据的孤立记录、无 ESC 的尾部）其字节在此处被删除，而非被拯救：
 * “解码器保留其字节”是关于重写的陈述，绝不是关于用户最终看到的文本。该
 * 残留由 `scripts/verify-paste-integrity.tsx` (m13-m15) 钉住。
 *
 * 形状来源：与 `parse-keypress.ts` 在 token 级解码（`WIN32_INPUT_RE`）并将
 * 泄漏载荷重写回字符（`WIN32_RECORD_TEXT_RE`）所用的同一语法；两个表达式
 * 必须保持同步。
 */
const WIN32_RECORD_RESIDUE = /\u001b\[\d*(?:;\d*){5}_/gu;

/**
 * 同一条记录缺少其 ESC 字节时的形态：一条被拆分到多次读取中的记录，
 * 在其 ESC 被当作按键事件消费后留下的内容。它是可打印的，因此能原样通过
 * `sanitizeEditableText` 的控制字符探测；键入的文本会保留它，
 * 因为只有粘贴载荷才可能携带不完整记录。
 *
 * 两个锚点防止剥离逻辑删除载荷数据（ADR-0008：删除需要证据表明该形状
 * 不可能是载荷字符）：
 *
 * - `(?<!\u001b)`——尾部绝不能咬入一条*完整*记录。没有此锚点，剥离逻辑
 *   会把 `ESC[13;28;13;1;0;1_ravo` 从中间切开，随后 `stripAnsi` 会把孤立的
 *   ESC 连同载荷 `r` 一起吃掉（实测：94 个可打印后继字符中有 50 个会被吃掉）。
 * - `(?<![\p{L}\p{N}])`——焊入载荷自身单词中的记录形状连续段
 *   （`…_x[13;28;13;1;0;1_y`）与载荷文本无法区分，必须保持可见
 *   （最小情况下为 16 个字符）。作为独立协议 token 的连续段仍属于 #1097
 *   残留；该残留记录在 T06-SUMMARY 中。
 *
 * 剥离也运行在 {@link WIN32_RECORD_RESIDUE} *之后*——参见
 * {@link sanitizePastedText} 了解为何该顺序是一项约定。
 */
const WIN32_RECORD_RESIDUE_TAIL = /(?<!\u001b)(?<![\p{L}\p{N}])\[\d*(?:;\d*){5}_/gu;

/**
 * 规范化可编辑文本，使状态中不残留终端控制字符。
 */
export function sanitizeEditableText(text: string): string {
  // 普通草稿和多行草稿的快速路径：换行符有意
  // 探测中不存在，因此大段干净文本无需……即可返回
  // stripAnsi/控制字符规范化处理。
  if (!EDITABLE_CONTROL.test(text)) return text;
  // 记录残留先处理：`stripAnsi` 会消费 CSI 头部并
  // 只留下结尾的 `_`。
  return stripAnsi(text.replace(WIN32_RECORD_RESIDUE, ''))
    .replace(/\r\n?/gu, '\n')
    .replace(/\t/gu, '        ')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu, '');
}

/**
 * 粘贴载荷入口：在规范化之前，先消费被拆分记录中不含 ESC 的尾部。
 * 该尾部是可打印字符，因此会原样通过
 * `sanitizeEditableText` 的控制字符探测；手输文本会保留它，
 * 因为只有粘贴载荷才可能携带不完整的记录。
 *
 * 五个分隔符只能证明其*形状*，不能证明记录被拆分：
 * 用户完全可能合法地粘贴字面量 `[13;28;13;1;0;1_`。因此尾部规则
 * 保留两项证据要求——载荷必须携带一条完整的含 ESC 记录，且该形状
 * 必须能独立成为自己的 token
 * （{@link WIN32_RECORD_RESIDUE_TAIL}）——不满足时，字节保持
 * 粘贴时的原样（ADR-0002 zero-harm / ADR-0008 "keep it visible"）。
 */
export function sanitizePastedText(text: string): string {
  // 用 String#match 探测：/g 检测正则携带 lastIndex 状态
  // 跨 `.test` 调用，因此先前的成功可能跳过后续匹配。
  const hasRecordStream = text.match(WIN32_RECORD_RESIDUE) !== null;
  if (!hasRecordStream) return sanitizeEditableText(text);
  // 顺序是一种契约（ADR-0002 决定 1，已更正）：COMPLETE 记录
  // 先行处理，因此尾部规则绝不会看到记录自身的主体——否则
  // 记录被切开，`stripAnsi` 会吃掉孤立的 ESC 及其
  // 其后的负载字符。`sanitizeEditableText` 随后会剥离任何
  // 记录剩余。
  return sanitizeEditableText(
    text.replace(WIN32_RECORD_RESIDUE, '').replace(WIN32_RECORD_RESIDUE_TAIL, ''),
  );
}
