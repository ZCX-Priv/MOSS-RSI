// UI/TUI/src/components/questions/AskUserQuestionPanel.tsx
/**
 * 问卷面板——面向 MOSS 用户交互接缝的 ask-user-question UI。每个面板一个
 * 问题（进度头、头部标签、换行的问题文本、可选详情、带焦点指针和多选复选
 * 标记的选项列表），采用 MOSS 雾蓝设计语言。
 *
 * 列表的最后一行就是自由文本输入（issue #9）：没有 Tab，没有模式切换——
 * 视图从不改变。焦点在真实选项上时输入会追加到该输入行（单选还会附上选项
 * 标签，使答案可同时携带 `selected` 和 `custom`）；聚焦输入行本身再输入则
 * 得到纯自定义答案。本地 /provider 模型列表额外提供 Tab 能力编辑器；普通
 * 问卷保留内联作答行为。
 *
 * 粘贴在输入行上像编辑器一样工作：Ctrl+V/Alt+V（键位映射 `paste` 绑定，
 * 可在 /settings 中重映射）读取系统剪贴板，终端括号粘贴（Ctrl+Shift+V /
 * 右键 / 拦截 Ctrl+V 的终端）插入其分块——换行和控制字符展平为空格，粘贴
 * 内容绝不提交面板。编辑状态（值 + 光标）放在按事件同步变更的 ref 中：终端
 * 把一次 stdin 分块作为多个按键事件在单个 React 批次内投递，而剪贴板读取
 * 是异步解析的——一个事件排入的状态对下一个事件不可见，而粘贴必须落在
 * 用户实际看到的光标处。光标按码点计数（`[...s]` 迭代，与插件 InputDialog
 * 相同的契约），使 emoji 绝不会被 ←/→/⌫/Del 或粘贴边界拆成孤立代理项。
 */

import React from 'react';

import type { QuestionDraft, QuestionIntentView, QuestionSelection } from '../../channel/questions';
import { t } from '../../i18n';
import { useDeclaredCursor, useNativeCursor } from '../../ink/hooks/useDeclaredCursor';
import { wrapText } from '../../ink/wrap-text';
import { type ClipboardRead, readClipboard } from '../../lib/clipboard';
import {
  actionMatches,
  comboDisplay,
  effectiveComboDisplay,
  primaryComboString,
} from '../../lib/keymap';
import { isPlainReturnInput } from '../../lib/modifiers';
import { POINTER } from '../../terminal-utils/figures';
import { createHyperlink } from '../../terminal-utils/hyperlink';
import { Box, ScrollBox, type ScrollBoxHandle, Text, useInput, useTerminalSize } from '../../ui';
import type { ProviderModelEditor as ModelEditor } from '../../view/contracts/channel-settings';
import { flattenPasteInline } from '../../view/sanitize';
import { Divider } from '../design-system/Divider';
import { listWindow } from '../list-window';
import { clipPreviewRows, pagePreview } from '../preview-rows';
import { PlanReviewPanel } from './PlanReviewPanel';
import { ProviderModelEditor } from './ProviderModelEditor';
import { QuestionMinimizedBar } from './QuestionMinimizedBar';

/** 未修饰的方向键切换问题；Ctrl/Alt/Super/Shift 仍为插入符移动。 */
function isPlainArrow(key: {
  ctrl?: boolean;
  meta?: boolean;
  super?: boolean;
  shift?: boolean;
}): boolean {
  return key.ctrl !== true && key.meta !== true && key.super !== true && key.shift !== true;
}

const CHECKED = 'o';
const UNCHECKED = 'o';
const PENCIL = '*';
/** 秘密答案的一个掩码码点（`question.secret`）。 */
const SECRET_MASK = '*';

/**
 * 单个答案字段的粘贴上限，以码点计。键入自然有界（人类无法无界输入），
 * 协议对 `custom` 也没有限制，但意外 Ctrl+V 一个文件/日志不得将面板膨胀为
 * 数百个换行行（之后每次按键都会重新排布它们）或送出兆字节答案。
 * 特意设得宽裕——超过它的都是意外，内联错误正是这么说的。
 * PlanReviewPanel 中有孪生常量（两个面板共享同一输入契约）。
 */
const ANSWER_PASTE_MAX_POINTS = 8000;

/**
 * 预览上限（#1664）：每个字段最多向共享的主体视口贡献这些行，
 * 使选项列表和按键提示保持在屏幕上。较矮的终端
 * 会通过 QUESTION_CHROME_ROWS 进一步缩减它们 ——
 * 即界面装饰和面板脚手架在任何预览文本之前所需占用的行数。
 */
const QUESTION_PREVIEW_MAX_ROWS = 6;
const QUESTION_CHROME_ROWS = 20;

type AskUserQuestionPanelProps = {
  /** 要渲染的问题（来自 QuestionStore 快照）。 */
  readonly question: {
    readonly question: string;
    readonly header?: string;
    readonly detail?: string;
    readonly options?: ReadonlyArray<{ readonly label: string; readonly description?: string }>;
    readonly multiSelect?: boolean;
    /** 为纯选项问题隐藏末尾的自由文本输入行
     *  （本地向导，例如 /provider）。没有选项时忽略——
     *  否则纯文本问题将无法回答。 */
    readonly hideCustomInput?: boolean;
    /** 首次显示时预勾选的选项标签（多选）/ 默认聚焦的选项
     *  （单选），优先于任何已保存草稿——例如正在编辑的
     *  提供商上已启用的模型。 */
    readonly defaultSelected?: readonly string[];
    /** 问题所涉及的 URL（MCP 服务器的登录页）：详情下方一行，
     *  终端支持时渲染为 OSC 8 超链接（否则为纯文本；非 http(s)/file/mailto
     *  的协议不显示任何内容——通知行仍会写出它）。 */
    readonly link?: string;
    /** 秘密回答（令牌、密码）：输入行每个已输入码点显示一个 `•`；
     *  提交的回答是真实文本。 */
    readonly secret?: boolean;
    /** 本地 /provider 草稿编辑器。面向模型的普通询问不携带此编辑器。 */
    readonly modelEditor?: ModelEditor;
    /** 展示意图标签（rc.6）：'plan-review' 切换到决策卡布局，
     *  'approval' 保持通用问卷（其选项标签承载决策）；意图绝不改变协议。 */
    readonly intent?: QuestionIntentView;
  };
  /** 批内从 1 开始的位置（进度标题）。 */
  readonly position: number;
  /** 批中的问题总数（进度标题）。 */
  readonly total: number;
  /** 当前问题之前已回答的问题。 */
  readonly answered: number;
  /** 之前保存的答案或草稿，返回此条目时恢复。 */
  readonly initialDraft?: QuestionDraft;
  readonly onAnswer: (selection: QuestionSelection) => void;
  /** 在第一个问题上按 Esc / Ctrl+C——中止整个询问。 */
  readonly onCancel: () => void;
  /**
   * Esc，当宿主希望根据实时存储决定是返回还是取消时调用。
   * 同一批次内先 → 再 Esc 时，仍运行在为问题 1 挂载的面板上，
   * 其 `onBack` 缺失；此回调能看到 → 已经推进。
   */
  readonly onEscape?: (draft: QuestionDraft) => void;
  /** 在后续问题上按 Esc / ←——导航到上一个问题。 */
  readonly onBack?: (draft: QuestionDraft) => void;
  /**
   * → —— 导航到下一个问题而不提交。在自由文本
   * 行中，仅当光标已位于末尾时才触发，因此 ←/→ 仍用于
   * 编辑答案。
   */
  readonly onForward?: (draft: QuestionDraft) => void;
  /**
   * 测试接缝：Ctrl+V 粘贴分支的剪贴板读取器。默认为
   * 真实的跨平台读取器（PowerShell/pbpaste/wl-paste…）；无头
   * 验证注入假实现，使粘贴结果确定。
   */
  readonly readClipboardOverride?: () => Promise<ClipboardRead>;
  /**
   * 手动折叠（问题面板折叠，默认 Ctrl+K）：折叠时
   * 面板 STAYS MOUNTED——草稿引用保留，折叠
   * 分支位于每个 hook 之后——并改为渲染两行最小化
   * 条，编辑/光标层被门控关闭。其自身的输入
   * 处理程序在折叠时将 Esc/Ctrl+C 保持为 "expand"，绝不取消。
   */
  readonly collapsed?: boolean;
  /** 从最小化栏展开（折叠键 / Esc / 鼠标点击）。 */
  readonly onExpand?: () => void;
  /** 从展开面板折叠（折叠键 / 点击标题行）。 */
  readonly onToggleFold?: () => void;
  /** 鼠标跟踪开启时为 true：仅鼠标可用的交互（
   *  多选提交行）只在那时渲染——内联宿主没有
   *  指针，不可点击的行只会白白占用一行。 */
  readonly fullscreen?: boolean;
};

export function AskUserQuestionPanel({
  question,
  position,
  total,
  answered,
  initialDraft,
  onAnswer,
  onCancel,
  onEscape,
  onBack,
  onForward,
  readClipboardOverride,
  collapsed = false,
  onExpand,
  onToggleFold,
  fullscreen = false,
}: AskUserQuestionPanelProps): React.ReactNode {
  // Plan 模式的 exit_plan_mode 询问携带呈现意图：渲染
  // 计划决策卡片，而不是通用问卷。该
  // 分支位于所有 hook 之前，使 hook 顺序按重挂载键保持稳定。
  const intent = question.intent;
  if (intent?.kind === 'plan-review') {
    // 用收窄后的意图展开：决策卡片的约定是
    // plan-review 变体，而不是问卷接受的联合类型。
    return (
      <PlanReviewPanel
        question={{ ...question, intent }}
        onAnswer={onAnswer}
        onCancel={onCancel}
        readClipboardOverride={readClipboardOverride}
      />
    );
  }
  const options = question.options ?? [];
  const multiSelect = question.multiSelect === true;
  const hideCustomInput =
    intent?.kind === 'approval' || (question.hideCustomInput === true && options.length > 0);
  const modelEditor =
    typeof question.modelEditor?.read === 'function' &&
    typeof question.modelEditor.save === 'function' &&
    typeof question.modelEditor.edited === 'function'
      ? question.modelEditor
      : undefined;
  const [editingModel, setEditingModel] = React.useState<string | null>(null);
  // 打开 Tab 及后续按键可能共享一个 stdin 批次。停止列表
  // 同步地，在嵌套编辑器有机会挂载之前。
  const editingRef = React.useRef(false);
  const { columns: terminalColumns, rows: terminalRows } = useTerminalSize();
  /** 行：真实选项加上尾部的内联输入行。 */
  const rowCount = options.length + (hideCustomInput ? 0 : 1);
  // 已保存的草稿优先于向导的默认选择（返回到
  // 问题必须精确恢复用户最后拥有的内容，包括一个
  // 显式空答案）；默认值仅在首次显示时适用。
  const initialSelected =
    initialDraft !== undefined ? initialDraft.selected : (question.defaultSelected ?? []);
  const initialCustom = hideCustomInput ? '' : (initialDraft?.custom ?? '');
  const selectedIndices = options
    .map((option, index) => (initialSelected.includes(option.label) ? index : -1))
    .filter((index) => index >= 0);
  const initialFocus =
    initialCustom !== '' && selectedIndices.length === 0 && !hideCustomInput
      ? options.length
      : (selectedIndices[0] ?? 0);
  const [focusIndex, setFocusIndex] = React.useState(initialFocus);
  const [checked, setChecked] = React.useState<ReadonlySet<number>>(
    () => new Set(multiSelect ? selectedIndices : []),
  );
  // 相同的 stdin 批次，相同的闭包：Space / ↑ / ↓ 必须对……可见
  // 在 React 提交前的后续 →。Refs 是草稿源；state
  // 仅重绘。
  const focusRef = React.useRef(initialFocus);
  const checkedRef = React.useRef<ReadonlySet<number>>(new Set(multiSelect ? selectedIndices : []));
  const [customText, setCustomText] = React.useState(initialCustom);
  const [customCursor, setCustomCursor] = React.useState(() => [...initialCustom].length);
  // 处理器的同步真值源（见模块头部）：
  // 同一个 stdin 批次的按键共享一次 React 更新，而剪贴板
  // 读取异步解析——状态镜像仅用于重新渲染。
  const textRef = React.useRef(initialCustom);
  const cursorRef = React.useRef([...initialCustom].length);
  /** 每次文本/插入符变更的唯一入口：先更新 refs，再更新
   *  状态镜像，让渲染看到已提交的值。 */
  const applyText = (nextText: string, nextCursor: number): void => {
    textRef.current = nextText;
    cursorRef.current = nextCursor;
    setCustomText(nextText);
    setCustomCursor(nextCursor);
  };
  /** 组件已挂载期间为 true（异步剪贴板续延
   *  守卫：如果用户在读取完成前作答，面板可能
   *  已卸载）。 */
  const mountedRef = React.useRef(true);
  React.useEffect(
    () => () => {
      mountedRef.current = false;
    },
    [],
  );
  /** 剪贴板读取进行中时为 true（忽略重复的 Ctrl+V）。 */
  const pasteBusyRef = React.useRef(false);
  const clipboardReader = readClipboardOverride ?? readClipboard;
  /** 在聚焦选项上输入时捕获的单选标签——在输入行本身
   *  按 Enter 时与自定义文本一起提交。 */
  const [attached, setAttached] = React.useState<string | null>(() =>
    initialCustom !== '' && !multiSelect ? (initialSelected[0] ?? null) : null,
  );
  const attachedRef = React.useRef<string | null>(
    initialCustom !== '' && !multiSelect ? (initialSelected[0] ?? null) : null,
  );
  const placeFocus = (index: number): void => {
    focusRef.current = index;
    setFocusIndex(index);
  };
  const placeChecked = (next: ReadonlySet<number>): void => {
    checkedRef.current = next;
    setChecked(next);
  };
  const toggleCheckedAt = (index: number): void => {
    const next = new Set(checkedRef.current);
    if (next.has(index)) next.delete(index);
    else next.add(index);
    placeChecked(next);
  };
  const placeAttached = (value: string | null): void => {
    attachedRef.current = value;
    setAttached(value);
  };
  const onInputRow = (): boolean => !hideCustomInput && focusRef.current === options.length;
  const [error, setError] = React.useState<string | null>(null);
  const bodyScrollRef = React.useRef<ScrollBoxHandle | null>(null);

  const inputFocused = !hideCustomInput && focusIndex === options.length;
  // Chat 装饰 + 面板脚手架在选项之前消耗十二行
  // 列表：状态行、外部/分隔线/问题/列表/提示的间距与内容。
  // 可选的 header/detail/input/error 行会被显式计入。长
  // 然后列表使用固定的一/两行，以便 listWindow 的预算精确；
  // 简短问卷保留其现有的换行展示方式。
  const linkText =
    question.link === undefined || question.link === '' ? '' : createHyperlink(question.link);
  // 问题及其详情是选项列表上方的预览文本，而
  // `wrap` 会重排每个长行：只数源码行会低估
  // 它们实际占用的行数，并且两个文本都没有上限——一个长问题
  // 会把选项和提示挤出屏幕，留下无法作答的局面
  // （#1664）。按面板内容宽度预先换行，超过上限则折叠，并
  // 将实际行数计入下方的选项预算。
  const contentCells = Math.max(8, terminalColumns - 4);
  const previewMaxRows = Math.max(
    2,
    Math.min(QUESTION_PREVIEW_MAX_ROWS, terminalRows - QUESTION_CHROME_ROWS),
  );
  const questionView = clipPreviewRows(question.question, contentCells, previewMaxRows);
  const questionBlockRows = questionView.rows.length + (questionView.omitted > 0 ? 1 : 0);
  // 问题未使用的额度会流向详情——但只有
  // 终端在 chrome 下限之外释放出的行。在已经处于
  // 每个预览行的下限都受到争用，而上限则负责保持
  // 屏幕上的选项列表和提示；其上的一行问题不得
  // 按问题从不需要的预算折叠详情。
  const sparePreviewRows = Math.max(0, terminalRows - QUESTION_CHROME_ROWS - questionBlockRows);
  const detailMaxRows = Math.max(
    2,
    Math.min(QUESTION_PREVIEW_MAX_ROWS, previewMaxRows + sparePreviewRows),
  );
  const detailView =
    question.detail === undefined
      ? undefined
      : clipPreviewRows(question.detail, contentCells, detailMaxRows);
  const detailRows =
    detailView === undefined
      ? linkText === ''
        ? 0
        : 2
      : detailView.rows.length + (detailView.omitted > 0 ? 1 : 0) + 1 + (linkText === '' ? 0 : 1);
  // 一个视口让问题及其详情可各自独立到达：
  // 没有详情的提问也必须在其预览之外仍可读。
  const bodyRows =
    questionView.rows.length +
    questionView.omitted +
    (detailView === undefined ? 0 : detailView.rows.length + detailView.omitted) +
    (question.detail !== undefined || linkText !== '' ? 1 : 0) +
    (linkText === '' ? 0 : wrapText(linkText, contentCells, 'wrap').split('\n').length);
  const previewRows = questionBlockRows + detailRows;
  const bodyScrollRows = bodyRows > previewRows ? Math.max(1, previewRows - 1) : 0;
  const submitRows =
    multiSelect && fullscreen && (checked.size > 0 || textRef.current !== '') ? 2 : 0;
  const reservedRows =
    12 +
    (question.header === undefined ? 0 : 1) +
    (questionBlockRows - 1) +
    detailRows +
    (hideCustomInput ? 0 : 1) +
    (error === null ? 0 : 2) +
    submitRows;
  const optionBudget = Math.max(terminalRows - reservedRows, 2);
  const optionHeights = options.map((option) => (option.description === undefined ? 1 : 2));
  const optionLabels = options.map(
    (option) =>
      option.label + (modelEditor?.edited(option.label) ? ` ${t('provider-model-edited')}` : ''),
  );
  // 非窗口化的行按其实际文本宽度换行。减少预览
  // 绝不能仅仅因为多行描述被……就禁用窗口化
  // 计为一行。下方的窗口化行仍具有固定的 1/2 行高度。
  const optionCells = Math.max(1, contentCells - 3);
  const wrappedOptionRows = options.reduce(
    (sum, option, index) =>
      sum +
      wrapText(optionLabels[index]!, optionCells, 'wrap').split('\n').length +
      (option.description === undefined
        ? 0
        : wrapText(option.description, optionCells, 'wrap').split('\n').length),
    0,
  );
  const windowedOptions = wrappedOptionRows > optionBudget;
  const optionFocus = Math.min(focusIndex, Math.max(options.length - 1, 0));
  const optionWindow = windowedOptions
    ? listWindow(optionHeights, optionFocus, optionBudget)
    : { start: 0, end: options.length };

  // 将原生终端光标停驻在自定义答案的光标处：终端
  // 模拟器会在物理光标处渲染输入法预编辑（拼音），因此如果没有
  // 此声明 CJK 组合会出现在屏幕底行
  // 而不是内联在输入处（与 PromptInput 的 value 相同的机制
  // 框）。只要输入行可见就处于活动状态——在选项行上输入
  // 也会落在此输入中，因此即使……IME 锚点也必须跟随
  // 该行本身未聚焦。该 ref 依附在光标 Text 自身上（所有
  // 三种视觉变体）：其 nodeCache 矩形就是光标单元格，因此 (0, 0)
  // 在 CJK 宽度和换行下保持精确，无需任何
  // 影响布局的包装 Box。
  const nativeCursor = useNativeCursor();
  const caretRef = useDeclaredCursor({
    line: 0,
    column: 0,
    active: !hideCustomInput && !collapsed && editingModel === null,
    visible: nativeCursor && inputFocused,
  });

  const moveFocus = (delta: 1 | -1): void => {
    if (rowCount <= 1) return;
    placeFocus((focusRef.current + delta + rowCount) % rowCount);
    setError(null);
  };

  /** 在文本末尾追加（选项行输入没有可见光标）。 */
  const appendText = (text: string): void => {
    applyText(textRef.current + text, cursorRef.current + [...text].length);
    setError(null);
  };

  /** 删除光标前的字符；文本为空时移除附件。 */
  const backspaceText = (): void => {
    const points = [...textRef.current];
    const at = cursorRef.current;
    if (at <= 0) return;
    points.splice(at - 1, 1);
    const next = points.join('');
    if (next === '') placeAttached(null);
    applyText(next, at - 1);
  };

  /**
   * 两种传输方式（括号粘贴块和异步剪贴板读取）共用的粘贴路径入口。
   * 单行字段：换行和控制字符会扁平化为空格；没有任何可见内容
   * （只有空行或零散控制字符）的块不插入任何内容，
   * 超过上限的块会被拒绝（绝不截断——用户必须看到文本
   * 被丢弃）。文本落点与普通输入一致——输入行获得焦点时
   * 插入光标处，在选项行上输入会追加时则追加到尾部
   * （单选时并附加选项标签）。
   * @returns 'ok' | 'empty'（没有可插入的可见内容）| 'too-long'
   */
  const insertPastedText = (raw: string, atCaret: boolean): 'ok' | 'empty' | 'too-long' => {
    const text = flattenPasteInline(raw);
    if (text.trim() === '') return 'empty';
    if ([...text].length > ANSWER_PASTE_MAX_POINTS) return 'too-long';
    const points = [...textRef.current];
    const at = atCaret ? cursorRef.current : points.length;
    points.splice(at, 0, ...text);
    applyText(points.join(''), at + [...text].length);
    if (!atCaret && !multiSelect) placeAttached(options[focusRef.current]?.label ?? null);
    return 'ok';
  };

  /** 超限粘贴的内联错误（两种传输方式共用）。 */
  const pasteTooLongError = (): string =>
    t('question-paste-too-long', { n: ANSWER_PASTE_MAX_POINTS });

  /** Ctrl+V/Alt+V 触发：读取系统剪贴板并插入其文本。 */
  const pasteFromClipboard = (): void => {
    if (pasteBusyRef.current) return;
    pasteBusyRef.current = true;
    // 选项行输入在尾部追加；捕获……的语义
    // 所请求的按键——读取会稍后完成，届时用户可能已
    // 已移动焦点或已输入（ref 使两者都安全）。
    const atCaret = inputFocused;
    void clipboardReader()
      .then((content) => {
        if (!mountedRef.current) return;
        if (content === null || content.kind === 'unavailable') {
          setError(t(content === null ? 'input-clipboard-empty' : 'input-clipboard-unavailable'));
          return;
        }
        if (content.kind !== 'text') {
          // 文件/图像提供项在回答字段中没有文本形式。
          setError(t('question-paste-not-text'));
          return;
        }
        if (content.text === '') {
          setError(t('input-clipboard-empty'));
          return;
        }
        const result = insertPastedText(content.text, atCaret);
        setError(result === 'too-long' ? pasteTooLongError() : null);
      })
      .catch(() => {
        if (mountedRef.current) setError(t('input-clipboard-read-failed'));
      })
      .finally(() => {
        pasteBusyRef.current = false;
      });
  };

  const checkedLabels = (): string[] =>
    [...checkedRef.current]
      .sort((a, b) => a - b)
      .map((index) => options[index]?.label)
      .filter((label): label is string => label !== undefined);

  /** 在真实选项上按 Enter：选中选项加上输入行中的内容。 */
  const submitOptions = (): void => {
    const text = textRef.current.trim();
    if (multiSelect) {
      const selected = checkedLabels();
      if (selected.length === 0 && text === '') {
        setError(t('question-select-or-answer'));
        return;
      }
      onAnswer({ selected, ...(text !== '' ? { custom: text } : {}) });
      return;
    }
    const label = options[focusRef.current]?.label;
    if (label === undefined) {
      setError(t('question-select-or-answer'));
      return;
    }
    onAnswer({ selected: [label], ...(text !== '' ? { custom: text } : {}) });
  };

  /** 在输入行本身按 Enter：提交文本，若有附加标签（或多选时
   *  勾选的标签）则一并提交。 */
  const submitInput = (): void => {
    const text = textRef.current.trim();
    if (multiSelect) {
      const selected = checkedLabels();
      if (selected.length === 0 && text === '') {
        setError(t('question-answer-or-check'));
        return;
      }
      onAnswer({ selected, ...(text !== '' ? { custom: text } : {}) });
      return;
    }
    if (text === '') {
      setError(t('question-type-answer-first'));
      return;
    }
    onAnswer({ selected: attachedRef.current !== null ? [attachedRef.current] : [], custom: text });
  };

  /** 在导航离开之前捕获可见的答案状态。 */
  const currentDraft = (): QuestionDraft => {
    const selected = multiSelect
      ? checkedLabels()
      : onInputRow()
        ? attachedRef.current === null
          ? []
          : [attachedRef.current]
        : (() => {
            const label = options[focusRef.current]?.label;
            return label === undefined ? [] : [label];
          })();
    return {
      selected,
      ...(textRef.current !== '' ? { custom: textRef.current } : {}),
    };
  };

  const openModelEditor = (model: string, event: { stopImmediatePropagation(): void }): void => {
    editingRef.current = true;
    setEditingModel(model);
    event.stopImmediatePropagation();
  };
  const manualModelAtCaret = (): string => {
    const points = [...textRef.current];
    const isSeparator = (char: string | undefined): boolean =>
      char === undefined || /[,，\s]/u.test(char);
    let at = Math.min(cursorRef.current, points.length);
    if (at === points.length || isSeparator(points[at])) at -= 1;
    while (at >= 0 && isSeparator(points[at])) at -= 1;
    if (at < 0) return '';
    let start = at;
    let end = at + 1;
    while (start > 0 && !isSeparator(points[start - 1])) start -= 1;
    while (end < points.length && !isSeparator(points[end])) end += 1;
    return points.slice(start, end).join('');
  };

  useInput((input, key, event) => {
    if (editingRef.current) {
      event.stopImmediatePropagation();
      return;
    }
    // 已挂载的面板负责折叠，就像回答一样：隐藏的询问
    // 不能偷走审批/对话框按键，而一个打断的问卷
    // 当 Chat 让位于底层屏幕的打开标志时仍有效。
    if (onToggleFold !== undefined && actionMatches('questionFold', input, key)) {
      onToggleFold();
      event.stopImmediatePropagation();
      return;
    }
    if (collapsed) {
      if (key.escape || (key.ctrl && input === 'c')) {
        onExpand?.();
        event.stopImmediatePropagation();
      }
      return;
    }
    if (bodyScrollRows > 0) {
      const up = actionMatches('questionDetailUp', input, key);
      const down = actionMatches('questionDetailDown', input, key);
      if (up || down) {
        pagePreview(bodyScrollRef.current, up ? -1 : 1);
        event.stopImmediatePropagation();
        return;
      }
    }
    if (key.ctrl && input === 'c') {
      onCancel();
      return;
    }
    if (key.escape) {
      if (onEscape !== undefined) onEscape(currentDraft());
      else if (onBack !== undefined) onBack(currentDraft());
      else onCancel();
      return;
    }

    // ── 粘贴 ─────────────────────────────────────────────────────────
    // 括号粘贴（终端 Ctrl+Shift+V / 右键 / 终端
    // 会拦截 Ctrl+V）以标记为 isPasted 的单个块到达。当
    // 它落点的方式与普通输入一致：在选项行上它追加到
    // 尾部（并附加选项的标签，单选），在输入
    // 行它会插入到光标处。它从不提交——全由
    // 换行符组成的块是文本，而非 Enter 按键（isPlainReturnInput 拒绝
    // 粘贴；扁平化后的文本也可能为空 → 无需插入）。
    if (key.isPasted === true) {
      if (!hideCustomInput && input !== '') {
        const result = insertPastedText(input, inputFocused);
        setError(result === 'too-long' ? pasteTooLongError() : null);
      }
      return;
    }
    // 剪贴板粘贴（默认 Ctrl+V / Alt+V — 键位映射 `paste`
    // 绑定，可在 /settings 中重新映射）：raw 模式把按键交给
    // 应用，因此在此读取剪贴板（与 composer 的 arm 逻辑一致）。
    if (actionMatches('paste', input, key)) {
      if (!hideCustomInput) pasteFromClipboard();
      return;
    }

    if (onInputRow()) {
      if (key.tab && modelEditor !== undefined) {
        const manualModel = manualModelAtCaret();
        if (manualModel !== '') {
          openModelEditor(manualModel, event);
          return;
        }
        placeFocus(0);
        event.stopImmediatePropagation();
        return;
      }
      if (key.upArrow) {
        moveFocus(-1);
        return;
      }
      if (key.downArrow) {
        moveFocus(1);
        return;
      }
      if (isPlainReturnInput(input, key)) {
        submitInput();
        return;
      }
      if (key.backspace) {
        backspaceText();
        return;
      }
      if (key.delete) {
        const points = [...textRef.current];
        const at = cursorRef.current;
        if (at < points.length) {
          points.splice(at, 1);
          const next = points.join('');
          if (next === '') placeAttached(null);
          applyText(next, at);
        }
        return;
      }
      if (key.leftArrow) {
        // 答案开头处的普通 ← 会切换问题；其他位置
        // 其他（以及带修饰的箭头）保持为光标步进。
        if (isPlainArrow(key) && cursorRef.current === 0 && onBack !== undefined) {
          onBack(currentDraft());
          return;
        }
        applyText(textRef.current, Math.max(0, cursorRef.current - 1));
        return;
      }
      if (key.rightArrow) {
        const length = [...textRef.current].length;
        if (isPlainArrow(key) && cursorRef.current >= length && onForward !== undefined) {
          onForward(currentDraft());
          return;
        }
        applyText(textRef.current, Math.min(length, cursorRef.current + 1));
        return;
      }
      if (key.home) {
        applyText(textRef.current, 0);
        return;
      }
      if (key.end) {
        applyText(textRef.current, [...textRef.current].length);
        return;
      }
      if (!key.ctrl && !key.meta && !key.super && input) {
        // 在活动光标处的普通输入（一段文本可能携带多个
        // 一个事件中的多个字符——例如未加括号的终端粘贴）。
        const points = [...textRef.current];
        const at = cursorRef.current;
        points.splice(at, 0, ...input);
        applyText(points.join(''), at + [...input].length);
        setError(null);
      }
      return;
    }

    // 一个真正的选项行。
    if (key.upArrow) {
      moveFocus(-1);
      return;
    }
    if (key.downArrow) {
      moveFocus(1);
      return;
    }
    if (key.leftArrow && isPlainArrow(key)) {
      if (onBack !== undefined) onBack(currentDraft());
      return;
    }
    if (key.rightArrow && isPlainArrow(key)) {
      if (onForward !== undefined) onForward(currentDraft());
      return;
    }
    if (
      key.tab &&
      !key.shift &&
      !key.ctrl &&
      !key.meta &&
      !key.super &&
      modelEditor !== undefined
    ) {
      const model = options[focusRef.current]?.label;
      if (model !== undefined) {
        openModelEditor(model, event);
      }
      return;
    }
    if (key.tab && !hideCustomInput) {
      placeFocus(options.length);
      setError(null);
      return;
    }
    if (input === ' ' && multiSelect) {
      toggleCheckedAt(focusRef.current);
      return;
    }
    if (isPlainReturnInput(input, key)) {
      submitOptions();
      return;
    }
    if (key.backspace) {
      // 编辑输入行而不离开选项列表。
      if (!hideCustomInput && textRef.current !== '') backspaceText();
      return;
    }
    // 在选项上输入会追加到输入行；单选还会
    // 附加该选项的 label，使 Enter 携带 label + text（#9）。
    if (!hideCustomInput && !key.ctrl && !key.meta && !key.super && input) {
      appendText(input);
      if (!multiSelect) placeAttached(options[focusRef.current]?.label ?? null);
    }
  });

  const remaining = total - answered;
  /** 提示行的折叠快捷键标签（跟随 /settings 重映射）。 */
  const foldCombo = effectiveComboDisplay('questionFold');
  const headerTitle = ` ${t('question-header-progress', { position, total, remaining: remaining > 1 ? t('question-remaining-more', { n: remaining }) : '' })} `;
  /** 最小化栏所显示问题主体的第一行（空白按
   *  windowedOptions 展平标签的同样方式展平）。 */
  const questionText = question.question.split('\n')[0]?.replace(/\s+/gu, ' ').trim() ?? '';

  // 光标按码点计数（见模块头部），因此光标
  // 字符以及 point 数组中的可视拆分索引——绝不使用原始
  // UTF-16 偏移，可能落在代理对内部。一个秘密
  // 问题则改为每个码点绘制一个掩码：相同的光标计算，
  // 屏幕上没有任何已输入文本。
  const typedPoints = [...customText];
  const textPoints = question.secret === true ? typedPoints.map(() => SECRET_MASK) : typedPoints;
  const cursorChar = customCursor < textPoints.length ? textPoints[customCursor] : ' ';
  /** 鼠标：点击输入行使其获得焦点（同 Tab）。 */
  const focusInputRow = (): void => {
    if (hideCustomInput) return;
    placeFocus(options.length);
    setError(null);
  };
  /**
   * 鼠标：点击选项行。多选会切换勾选标记（与
   * 空格相同）；单选立即以该选项加上已键入的文本
   * 作答（与聚焦该行并按 Enter 相同）—— 一次点击 =
   * 一个答案，与 ApprovalPanel 的点击语义一致。
   */
  const clickOption = (index: number): void => {
    if (multiSelect) {
      toggleCheckedAt(index);
      return;
    }
    const label = options[index]?.label;
    if (label === undefined) return;
    const text = textRef.current.trim();
    onAnswer({ selected: [label], ...(text !== '' ? { custom: text } : {}) });
  };
  const [hoverIndex, setHoverIndex] = React.useState(-1);
  /** 标题行悬停——该行同时充当鼠标折叠/展开控件。 */
  const [headerHovered, setHeaderHovered] = React.useState(false);
  /** 鼠标悬停提交行（多选：点击提交已勾选集合）。 */
  const [submitHovered, setSubmitHovered] = React.useState(false);
  const renderInputRow = (): React.ReactNode => (
    <Box
      flexDirection="row"
      marginTop={inputFocused ? 1 : 0}
      onClick={focusInputRow}
      onMouseEnter={() => setHoverIndex(options.length)}
      onMouseLeave={() => setHoverIndex((current) => (current === options.length ? -1 : current))}
      backgroundColor={
        hoverIndex === options.length && !inputFocused ? 'userMessageBackgroundHover' : undefined
      }
    >
      <Box width={1} flexShrink={0}>
        <Text color={inputFocused ? 'accent' : undefined} bold={inputFocused}>
          {inputFocused ? POINTER : ' '}
        </Text>
      </Box>
      <Box width={1} flexShrink={0}>
        <Text color={inputFocused ? 'accent' : 'suggestion'}>{PENCIL}</Text>
      </Box>
      <Box flexDirection="row" marginLeft={1}>
        <Text bold={inputFocused} color={inputFocused ? 'accent' : 'suggestion'}>
          {t('question-custom-tab')}
        </Text>
        {attached !== null && (
          <Text color="suggestion">{t('question-attached-label', { label: attached })}</Text>
        )}
        <Text dimColor>：</Text>
        {customText === '' && !inputFocused ? (
          // IME 锚点必须位于样式与答案完全相同的单元格上
          // 用户即将提交的文本：终端会绘制预编辑
          // 在物理光标处使用该单元格的样式，因此位于……上的锚点
          // 暗淡占位符使拼音变暗，而位于建议
          // 彩色光标使其变蓝（来自真实会话的报告）。
          // 因此使用一个无样式的前导单元格作为锚点——没有 color prop，相同的
          // 输入段得到的"终端默认前景色" — 以及
          // 占位符晚一列开始。
          <>
            <Text ref={caretRef}> </Text>
            <Text dimColor>{t('question-direct-input')}</Text>
          </>
        ) : (
          <>
            <Text wrap="wrap">{textPoints.slice(0, customCursor).join('')}</Text>
            {/* Leave the native caret's glyph plain so the terminal can
                animate it and paint IME preedit with the input's style. */}
            {inputFocused ? (
              <Text ref={caretRef} inverse={!nativeCursor}>
                {cursorChar}
              </Text>
            ) : (
              <Text ref={caretRef}>▏</Text>
            )}
            <Text wrap="wrap">
              {textPoints.slice(inputFocused ? customCursor + 1 : customCursor).join('')}
            </Text>
          </>
        )}
      </Box>
    </Box>
  );

  const renderOptions = (): React.ReactNode => (
    <Box flexDirection="column" marginTop={1}>
      {options.slice(optionWindow.start, optionWindow.end).map((option, index) => {
        const absoluteIndex = optionWindow.start + index;
        const focused = absoluteIndex === focusIndex;
        const selected = multiSelect ? checked.has(absoluteIndex) : focused;
        const pointer = focused
          ? POINTER
          : absoluteIndex === optionWindow.start && optionWindow.start > 0
            ? '^'
            : absoluteIndex === optionWindow.end - 1 && optionWindow.end < options.length
              ? 'v'
              : ' ';
        const optionLabel = optionLabels[absoluteIndex]!;
        const label = windowedOptions ? optionLabel.replace(/\s+/gu, ' ').trim() : optionLabel;
        const description = windowedOptions
          ? option.description?.replace(/\s+/gu, ' ').trim()
          : option.description;
        return (
          <Box
            key={`${absoluteIndex}:${option.label}`}
            flexDirection="row"
            marginTop={!windowedOptions && focused ? 1 : 0}
            onClick={() => clickOption(absoluteIndex)}
            onMouseEnter={() => setHoverIndex(absoluteIndex)}
            onMouseLeave={() =>
              setHoverIndex((current) => (current === absoluteIndex ? -1 : current))
            }
            backgroundColor={
              hoverIndex === absoluteIndex && !focused ? 'userMessageBackgroundHover' : undefined
            }
          >
            <Box width={1} flexShrink={0}>
              <Text color={focused ? 'accent' : undefined} bold={focused}>
                {pointer}
              </Text>
            </Box>
            <Box width={1} flexShrink={0}>
              <Text color={focused ? 'accent' : undefined} bold={selected}>
                {selected ? (multiSelect ? CHECKED : '*') : UNCHECKED}
              </Text>
            </Box>
            <Box flexDirection="column" marginLeft={1}>
              <Text
                bold={focused || selected}
                color={focused ? 'accent' : undefined}
                wrap={windowedOptions ? 'truncate' : 'wrap'}
              >
                {label}
              </Text>
              {description !== undefined && (
                <Text dimColor wrap={windowedOptions ? 'truncate' : 'wrap'}>
                  {description}
                </Text>
              )}
            </Box>
          </Box>
        );
      })}
      {hideCustomInput ? null : renderInputRow()}
      {submitRows > 0 && (
        <Box
          flexDirection="row"
          height={1}
          marginTop={1}
          onClick={submitOptions}
          onMouseEnter={() => setSubmitHovered(true)}
          onMouseLeave={() => setSubmitHovered(false)}
          backgroundColor={submitHovered ? 'userMessageBackgroundHover' : undefined}
        >
          <Text color="accent">+ </Text>
          <Text dimColor>{t('question-submit-selection')}</Text>
        </Box>
      )}
    </Box>
  );

  const hintParts = inputFocused
    ? [
        t('question-hint-type'),
        ...(modelEditor === undefined ? [] : [t('provider-model-edit-hint')]),
        t('question-hint-paste', { key: comboDisplay(primaryComboString('paste')) }),
        t('question-hint-enter'),
        ...(options.length > 0 ? [t('question-hint-back')] : []),
        onBack === undefined ? t('question-hint-esc') : t('question-hint-previous'),
        ...(onBack !== undefined || onForward !== undefined
          ? [t('question-hint-switch-input')]
          : []),
        ...(onBack === undefined ? [] : [t('question-hint-cancel')]),
        ...(multiSelect && checked.size > 0
          ? [t('question-hint-selected', { n: checked.size })]
          : []),
        t('question-fold-hint', { combo: foldCombo }),
      ]
    : [
        t('question-hint-select'),
        ...(multiSelect ? [t('question-hint-multi')] : []),
        ...(modelEditor === undefined ? [] : [t('provider-model-edit-hint')]),
        ...(hideCustomInput
          ? []
          : [
              t('question-hint-paste', { key: comboDisplay(primaryComboString('paste')) }),
              t('question-hint-attach'),
            ]),
        t('question-hint-enter'),
        onBack === undefined ? t('question-hint-esc') : t('question-hint-previous'),
        ...(onBack !== undefined || onForward !== undefined ? [t('question-hint-switch')] : []),
        ...(onBack === undefined ? [] : [t('question-hint-cancel')]),
        ...(multiSelect && checked.size > 0
          ? [t('question-hint-selected', { n: checked.size })]
          : []),
        t('question-fold-hint', { combo: foldCombo }),
      ];

  // 折叠状态：仅渲染最小化条。此分支位于所有
  // hook 之后（且在意图提前返回之后），因此折叠永远不会重排
  // 上方的 hooks 和草稿 ref 在展开期间保持存活。
  if (collapsed) {
    return (
      <QuestionMinimizedBar
        progress={headerTitle}
        questionText={questionText}
        onExpand={onExpand ?? (() => {})}
      />
    );
  }

  if (editingModel !== null && modelEditor !== undefined) {
    return (
      <ProviderModelEditor
        model={editingModel}
        editor={modelEditor}
        onClose={() => {
          editingRef.current = false;
          setEditingModel(null);
        }}
        onAbort={onCancel}
        readClipboardOverride={readClipboardOverride}
      />
    );
  }

  const body = (
    <>
      <Text bold wrap="wrap">
        {question.question}
      </Text>
      {(question.detail !== undefined || linkText !== '') && (
        <Box flexDirection="column" marginTop={1}>
          {question.detail !== undefined && (
            <Text dimColor italic wrap="wrap">
              {question.detail}
            </Text>
          )}
          {linkText !== '' && <Text wrap="wrap">{linkText}</Text>}
        </Box>
      )}
    </>
  );

  return (
    <Box flexDirection="column" marginTop={1} paddingLeft={2} paddingRight={2} width="100%">
      <Box
        flexDirection="column"
        onClick={onToggleFold}
        onMouseEnter={() => setHeaderHovered(true)}
        onMouseLeave={() => setHeaderHovered(false)}
        backgroundColor={headerHovered ? 'userMessageBackgroundHover' : undefined}
      >
        <Divider color="permission" title={`v${headerTitle}`} />
      </Box>
      <Box flexDirection="column" marginTop={1}>
        {question.header !== undefined && (
          <Text color="suggestion" bold>
            o {question.header}
          </Text>
        )}
        {bodyScrollRows > 0 ? (
          <>
            <ScrollBox
              ref={bodyScrollRef}
              flexDirection="column"
              height={bodyScrollRows}
              flexShrink={0}
            >
              {body}
            </ScrollBox>
            <Text dimColor wrap="truncate-end">
              {t('question-detail-scroll', {
                count: bodyRows - bodyScrollRows,
                up: effectiveComboDisplay('questionDetailUp'),
                down: effectiveComboDisplay('questionDetailDown'),
              })}
            </Text>
          </>
        ) : (
          body
        )}
      </Box>
      {renderOptions()}
      {error !== null && (
        <Box marginTop={1}>
          <Text color="error">{error}</Text>
        </Box>
      )}
      <Box marginTop={1}>
        <Text dimColor>{hintParts.join(' | ')}</Text>
      </Box>
    </Box>
  );
}
