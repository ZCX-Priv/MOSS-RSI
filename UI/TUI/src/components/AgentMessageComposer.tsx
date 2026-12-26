// UI/TUI/src/components/AgentMessageComposer.tsx
import React from 'react';

import { t } from '../i18n';
import { isPlainReturnInput } from '../lib/modifiers';
import { Box, InputCaret, Text, useInput } from '../ui';
import type {
  AgentComposeTarget,
  AgentMessageControl,
  AgentMessageState,
  AgentMessageSubmitResult,
  AgentMessageView,
} from './messages/agent-team';
import {
  agentMessageStateColor,
  agentMessageStateText,
  agentMessageViaText,
} from './messages/TranscriptLeaves';

/** 此 composer 可显示的通知（控件的失败原因，
 *  已本地化）。 */
type ComposerNoticeKey =
  | 'agent-message-unavailable'
  | 'agent-message-target-ambiguous'
  | 'agent-message-target-not-resumable'
  | 'agent-message-parent-unavailable'
  | 'agent-message-unauthorized'
  | 'agent-message-delivery-unavailable'
  | 'agent-message-dispatch-failed'
  | 'agent-message-parent-interrupted';

/** 控件的稳定失败原因 → 通知词。 */
const NOTICE_OF_REASON: Readonly<
  Record<Extract<AgentMessageSubmitResult, { ok: false }>['reason'], ComposerNoticeKey>
> = {
  unavailable: 'agent-message-unavailable',
  'target-ambiguous': 'agent-message-target-ambiguous',
  'not-resumable': 'agent-message-target-not-resumable',
  'parent-unavailable': 'agent-message-parent-unavailable',
  unauthorized: 'agent-message-unauthorized',
  'delivery-unavailable': 'agent-message-delivery-unavailable',
  cancelled: 'agent-message-parent-interrupted',
  failed: 'agent-message-dispatch-failed',
};

/** 此编辑器发送了什么以及通道回答了什么。消息流
 *  （`messages`）之后可能推进同一意图；状态行显示
 *  最新的通道事实，绝不自行升级状态。 */
interface SentIntent {
  readonly intentId: string;
  readonly text: string;
  state: AgentMessageState;
}

interface AgentMessageComposerProps {
  /** 解析后的目标：唯一名称，或歧义时的稳定 id。 */
  readonly target: AgentComposeTarget;
  /** channel 的消息控制（`subagentControl.message`）；接线
   *  已证明该成员存在。 */
  readonly control: AgentMessageControl;
  /** 该子项的持久化馈送——关于我们意图的后续事实。 */
  readonly messages: readonly AgentMessageView[];
  /** 键盘焦点；为 true 时场景在此让出普通输入。 */
  readonly focused: boolean;
  onFocusChange(focused: boolean): void;
  /** 侧边面板表单：面板自身的按键处理程序通过
   *  此 ref 转发按键，而不是让输入框用 useInput 监听。面板
   *  宿主会在后挂载的监听器看到之前吞掉每个普通按键，
   *  因此直接监听器永远收不到输入；而焦点移回聊天后仍保持
   *  活跃的监听器会拾取聊天的击键。 */
  readonly keyHandlerRef?: React.MutableRefObject<ComposerKeyHandler | null>;
}

/** composer 读取的 Ink 按键标志（面板调度器传递
 *  同一运行时对象，并添加 `return_`）。 */
type ComposerKey = {
  readonly escape?: boolean;
  readonly return?: boolean;
  readonly return_?: boolean;
  readonly ctrl?: boolean;
  readonly meta?: boolean;
  readonly shift?: boolean;
  readonly backspace?: boolean;
  readonly delete?: boolean;
  readonly leftArrow?: boolean;
  readonly rightArrow?: boolean;
  readonly home?: boolean;
  readonly end?: boolean;
};

/** true = 输入组件已消费该按键。 */
export type ComposerKeyHandler = (input: string, key: ComposerKey) => boolean;

/** 光标按完整码点步进，因此 emoji 永远不会被拆分。 */
export function previousCodePoint(text: string, caret: number): number {
  if (caret <= 0) return 0;
  const low = text.charCodeAt(caret - 1);
  const high = caret >= 2 ? text.charCodeAt(caret - 2) : 0;
  return low >= 0xdc00 && low <= 0xdfff && high >= 0xd800 && high <= 0xdbff ? caret - 2 : caret - 1;
}

export function nextCodePoint(text: string, caret: number): number {
  if (caret >= text.length) return text.length;
  return (text.codePointAt(caret) ?? 0) > 0xffff ? caret + 2 : caret + 1;
}

/**
 * 用户→子级的发送框。它拥有自己的草稿（绝不使用父级的
 * PromptInput、停靠区或队列），仅通过通道的
 * AgentMessageControl 提交（MOSS：由父级中继；MOSS：直接向
 * 可续传子级发送提示）。失败时保留草稿并说明原因。
 */
export function AgentMessageComposer({
  target,
  control,
  messages,
  focused,
  onFocusChange,
  keyHandlerRef,
}: AgentMessageComposerProps): React.ReactNode {
  // 草稿同时存在于 ref 和 state 中：按键到达速度可能快于
  // 快于 React 重新渲染，而读取渲染期副本的处理器会
  // 覆盖上一次按键（或在双击 Enter 时提交两次）。
  const draftRef = React.useRef({ text: '', caret: 0 });
  const [draft, setDraftState] = React.useState(draftRef.current);
  const setDraft = (next: { text: string; caret: number }): void => {
    draftRef.current = next;
    setDraftState(next);
  };
  const { text, caret } = draft;
  const sendingRef = React.useRef(false);
  const [sending, setSending] = React.useState(false);
  const [sent, setSent] = React.useState<SentIntent | null>(null);
  const [notice, setNotice] = React.useState<{ key: ComposerNoticeKey; failure?: boolean } | null>(
    null,
  );

  // 显示名称：唯一名称；有歧义时用稳定 id，否则用
  // 当后端完全未报告名称时使用短 id。
  const shownName =
    target.ambiguous === true
      ? target.agentId.slice(0, 8)
      : (target.name ?? target.agentId.slice(0, 8));
  const canSubmit = target.name !== undefined && !sending;

  // 关于最新意图的后续通道事实会推进状态行。
  const latestIntentState = React.useMemo<AgentMessageState | undefined>(() => {
    if (sent === null) return undefined;
    const advance = [...messages].reverse().find((message) => message.intentId === sent.intentId);
    return advance?.state ?? sent.state;
  }, [messages, sent]);

  const submit = (delivery: 'queue' | 'steer'): void => {
    const submitted = draftRef.current.text;
    if (target.name === undefined || sendingRef.current || submitted.trim() === '') return;
    sendingRef.current = true;
    setSending(true);
    setNotice(null);
    const settle = (): void => {
      sendingRef.current = false;
      setSending(false);
    };
    control
      .submit({
        targetId: target.agentId,
        targetName: target.name,
        text: submitted,
        delivery,
      })
      .then(
        (outcome) => {
          settle();
          if (outcome.ok) {
            // 通道铸造意图 id；回执状态是一个……的事实
            // 传输层所述（已接受的收件箱为 'queued'，仅此而已）。
            // 提交进行期间输入的文本会留在框中。
            if (draftRef.current.text === submitted) setDraft({ text: '', caret: 0 });
            setSent({ intentId: outcome.intentId, text: submitted, state: outcome.state });
            return;
          }
          // 失败会原样保留草稿；通知会指出稳定的
          // 原因，绝不是原始提供方错误。
          setNotice({ key: NOTICE_OF_REASON[outcome.reason], failure: true });
        },
        () => {
          settle();
          setNotice({ key: 'agent-message-dispatch-failed', failure: true });
        },
      );
  };

  const handleKey: ComposerKeyHandler = (input, key) => {
    // Esc：编辑器层先消费它——将焦点交回场景
    // 并保留草稿（下一次 Esc 离开 Agent 视图）。
    if (key.escape === true) {
      onFocusChange(false);
      return true;
    }
    const returnKey = key.return === true || key.return_ === true;
    if (isPlainReturnInput(input, { ...key, return: returnKey })) {
      submit('queue');
      return true;
    }
    // Ctrl+Enter 仅在显式能力下才会 steer；MOSS 中介
    // 保持后续放置（绝不使用 interruptAndDeliver）。
    if (returnKey && key.ctrl === true) {
      submit(control.steer === true ? 'steer' : 'queue');
      return true;
    }
    const current = draftRef.current;
    if (key.backspace === true || key.delete === true) {
      if (current.caret > 0) {
        const at = previousCodePoint(current.text, current.caret);
        setDraft({
          text: current.text.slice(0, at) + current.text.slice(current.caret),
          caret: at,
        });
      }
      return true;
    }
    if (key.leftArrow === true) {
      setDraft({ ...current, caret: previousCodePoint(current.text, current.caret) });
      return true;
    }
    if (key.rightArrow === true) {
      setDraft({ ...current, caret: nextCodePoint(current.text, current.caret) });
      return true;
    }
    if (key.home === true || (key.ctrl === true && input === 'a')) {
      setDraft({ ...current, caret: 0 });
      return true;
    }
    if (key.end === true || (key.ctrl === true && input === 'e')) {
      setDraft({ ...current, caret: current.text.length });
      return true;
    }
    if (input !== '' && key.ctrl !== true && key.meta !== true) {
      setDraft({
        text: current.text.slice(0, current.caret) + input + current.text.slice(current.caret),
        caret: current.caret + input.length,
      });
      setNotice(null);
      return true;
    }
    return false;
  };
  if (keyHandlerRef !== undefined) keyHandlerRef.current = focused ? handleKey : null;
  useInput(
    (input, key, event) => {
      if (handleKey(input, key)) event.stopImmediatePropagation();
    },
    { isActive: focused && keyHandlerRef === undefined },
  );

  const viaLabel = agentMessageViaText(control.via);
  const afterCaret = nextCodePoint(text, caret);
  return (
    <Box flexDirection="column">
      <Box flexDirection="row">
        <Text color="accent">{'> '}</Text>
        <Text bold>{t('agent-message-compose-title', { name: shownName })}</Text>
        <Text dimColor>{` | ${viaLabel}`}</Text>
      </Box>
      {target.ambiguous === true && (
        <Text dimColor>
          {t('agent-message-target-ambiguous', { id: target.agentId.slice(0, 8) })}
        </Text>
      )}
      {target.name === undefined && (
        <Text color="warning">{t('agent-message-target-nameless')}</Text>
      )}
      <Box flexDirection="row">
        <Text>{text.slice(0, caret)}</Text>
        <InputCaret active={focused}>{text.slice(caret, afterCaret) || ' '}</InputCaret>
        <Text>{text.slice(afterCaret)}</Text>
      </Box>
      {notice !== null && (
        <Text
          color={notice.failure === true ? 'error' : undefined}
        >{`${t(notice.key)}${notice.failure === true ? ` | ${t('agent-message-draft-retained')}` : ''}`}</Text>
      )}
      {latestIntentState !== undefined && sent !== null && (
        <Box flexDirection="row" gap={1}>
          <Text dimColor>{`${t('agent-message-submitted')}: `}</Text>
          <Text color={agentMessageStateColor(latestIntentState)}>
            {agentMessageStateText(latestIntentState)}
          </Text>
          <Text dimColor>{` | ${t('agent-message-inbox-note')}`}</Text>
        </Box>
      )}
      <Text dimColor>
        {canSubmit
          ? control.steer === true
            ? t('agent-message-hint-queue-steer')
            : t('agent-message-hint-queue')
          : t('agent-message-hint-nameless')}
      </Text>
    </Box>
  );
}
