// UI/TUI/src/channel/question-record.ts
/**
 * 已作答问卷的对话记录：对持久化会话日志的纯折叠
 * （issue #1009）。
 *
 * `ask_user_question` 渲染为交互面板而非工具卡片，
 * 因此其 `tool/result` 没有可落入的卡片。该记录派生自
 * 其他所有对话行来源的同一份日志，因此 `/resume`、rewind、
 * `loadOlder` 和回放都会重建它，包括面板从未被看到关闭的
 * 询问：`tool/call` 参数携带问题，
 * `tool/result` 载荷携带答案。两者都在此处的调用方
 * 边缘解析，因此本模块保持纯净（不依赖 store、不依赖 i18n 状态、
 * 不导入 projection），并且可直接测试。
 */

import { t } from '../i18n';

/**
 * 此折叠所需的问题部分。与 MOSS 的
 * `AskUserQuestionItem` 结构兼容，因此 `src/view/` 调用方
 * 可直接传入官方类型，而本模块保持自己的形状。
 */
interface QuestionRecordQuestion {
  readonly question: string;
  /** 秘密问题（`QuestionItemView.secret`）：其答案被遮蔽。 */
  readonly secret?: boolean;
}

/**
 * MOSS 持久化的单个回答（`AskUserQuestionAnswerItem`
 * 的子集：折叠按顺序将回答匹配到问题，
 * 对应面板为每个问题收集一个回答的方式）。
 */
interface QuestionRecordAnswer {
  readonly selected: readonly string[];
  readonly custom?: string;
}

/** 转录所渲染的一份已作答问卷。 */
interface QuestionRecord {
  /** 本地行标题（字典文本，绝不在此手写）。 */
  readonly title: string;
  /** 每个已回答问题对应一行 `· question → answer`。 */
  readonly lines: readonly string[];
}

/** 秘密问题回答的记录（`QuestionRecordQuestion.secret`）。 */
const SECRET_ANSWER = '****';

/** 为转录摘要截断过长的答案行。 */
function clip(text: string, max = 140): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max)}...`;
}

/**
 * 将一份已作答的问卷折叠为其转录记录。
 *
 * 契约上宽容：投影会在它无法控制的持久回放数据上调用它
 * （截断的日志、旧宿主、向导形态的调用方），而
 * `renderEvent` 内部抛错会中止整个转录折叠。因此
 * 缺失或乱码的问题列表、答案项会退化为更短的行，
 * 而不是抛出异常。
 *
 * @param questions - 该次询问的问题，按作答顺序。
 * @param answers - 日志为同一次询问记录的答案。
 * @param options - `redact` 会遮蔽答案文本（收集
 *   API key 等密钥的本地向导绝不能泄漏到转录或
 *   `/export` 导出中）；模型侧的询问从不设置它。
 * @returns 标题行加上其 `· question → choice` 正文行。
 */
export function buildQuestionRecord(
  questions: readonly (QuestionRecordQuestion | undefined)[] | undefined,
  answers: readonly (QuestionRecordAnswer | undefined)[] | undefined,
  options?: { redact?: boolean },
): QuestionRecord {
  const list = questions ?? [];
  const lines = list.flatMap((question, index) => {
    const answer = answers?.[index];
    if (question === undefined || question === null || answer === undefined || answer === null)
      return [];
    // 问题文本也来自持久化参数——乱码条目必须
    // 不会在 transcript 中变成字符串 "undefined"。
    const prompt = typeof question.question === 'string' ? question.question : '';
    const selected = Array.isArray(answer.selected) ? answer.selected : [];
    if (prompt === '' && selected.length === 0 && (answer.custom ?? '') === '') return [];
    // 机密问题的答案绝不会到达 transcript（也不会
    // `/export` 转储），无论它是什么：选项标签或键入文本。
    const text =
      options?.redact === true
        ? '******'
        : question.secret === true
          ? SECRET_ANSWER
          : (() => {
              const labels = selected.join('、');
              const custom = answer.custom ?? '';
              return custom !== '' ? (labels === '' ? custom : `${labels}：${custom}`) : labels;
            })();
    return `| ${prompt} > ${clip(text)}`;
  });
  return {
    title: t('questionnaire-answered', { total: list.length }),
    lines,
  };
}

/**
 * 从持久化的 `ask_user_question` `tool/call` 参数字符串中解析问题。
 * 当载荷不是该工具声明的 `{ questions: [...] }` 对象时返回 `undefined`，
 * 以便调用方回退到仅含标题的记录。
 */
export function parseQuestionRecordQuestions(
  rawArguments: string | undefined,
): QuestionRecordQuestion[] | undefined {
  try {
    const parsed: unknown = JSON.parse(rawArguments ?? '');
    if (typeof parsed !== 'object' || parsed === null) return undefined;
    const questions = (parsed as { questions?: unknown }).questions;
    return Array.isArray(questions) ? (questions as QuestionRecordQuestion[]) : undefined;
  } catch {
    // 不可解析的参数是历史/外来数据，不是程序缺陷：
    // 降级为仅标题记录，而不是中止转录折叠。
    return undefined;
  }
}

/**
 * 从 `tool/result` 文本载荷中解析答案。`moss-tool-ask-user`
 * 将其输出渲染为一个 JSON 文本块——与模型读回的字节
 * 相同——因此持久日志是足够的来源。失败的询问（或任何
 * 非 JSON 正文）产生 `undefined`：调用方随后渲染日志自身的
 * 错误文本，而不是编造答案。
 */
export function parseQuestionRecordAnswers(rawResult: string): QuestionRecordAnswer[] | undefined {
  try {
    const parsed: unknown = JSON.parse(rawResult);
    if (typeof parsed !== 'object' || parsed === null) return undefined;
    const answers = (parsed as { answers?: unknown }).answers;
    return Array.isArray(answers) ? (answers as QuestionRecordAnswer[]) : undefined;
  } catch {
    return undefined;
  }
}
