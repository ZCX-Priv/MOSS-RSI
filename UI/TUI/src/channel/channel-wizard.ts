// UI/TUI/src/channel/channel-wizard.ts
import { t } from '../i18n';
import type { BackendChannelsHost } from '../view/contracts/channel-ui';
import { channelProfileSlug } from './channel-slug';
import {
  isQuestionInterruption,
  type QuestionAnswer,
  type QuestionItem,
  type QuestionRequest,
} from './questions';

/**
 * `/channel` 管理向导：与 providerWizard.ts 一样由一串 QuestionStore ask 驱动
 * （模型 ask_user_question 用的同一个面板），自身不持有 UI 状态，所有副作用
 * 都经 deps 上的通道动作。token 以 redact 方式询问，直接交给凭据库。
 *
 * 不依赖 React，scripts/verify-MOSS-channels.ts 用脚本化答案无头驱动。
 */

interface ChannelWizardDeps {
  readonly ask: (
    request: QuestionRequest,
    options?: { redact?: boolean },
  ) => Promise<QuestionAnswer>;
  readonly notify: (
    text: string,
    options?: { color?: 'error' | 'warning' | 'success'; timeoutMs?: number },
  ) => void;
  readonly pushLocal: (title: string, lines: readonly string[]) => void;
  readonly host: BackendChannelsHost;
}

/** 向导执行的操作（调用方据此刷新名册）。`restart` 表示
 * 活动连接已变更且运行中的会话无法就地采用它，
 * 因此调用方会走新会话通道。 */
interface ChannelWizardOutcome {
  readonly kind: 'saved' | 'switched' | 'deleted' | 'cancelled' | 'failed';
  readonly restart: boolean;
}

const MAX_RETRY = 3;
/** 编辑字段的清除哨兵：精确输入此内容即移除该值。 */
const CLEAR = '-';

function answerText(answer: QuestionAnswer, id: string): string {
  return answer.answers.find((item) => item.id === id)?.custom?.trim() ?? '';
}

function answerSelected(answer: QuestionAnswer, id: string): readonly string[] {
  return answer.answers.find((item) => item.id === id)?.selected ?? [];
}

function optionQuestion(
  id: string,
  question: string,
  options: readonly { label: string; description?: string }[],
  extra?: { detail?: string; hideCustomInput?: boolean },
): QuestionItem {
  return {
    id,
    question,
    header: '/channel',
    options: options.map((option) => ({ ...option })),
    ...(extra?.detail !== undefined ? { detail: extra.detail } : {}),
    ...(extra?.hideCustomInput ? { hideCustomInput: true } : {}),
  };
}

function textQuestion(id: string, question: string, detail?: string): QuestionItem {
  return {
    id,
    question,
    header: '/channel',
    ...(detail !== undefined ? { detail } : {}),
  };
}

/** 运行 /channel 管理向导（选择器的添加/管理行）。 */
export async function runChannelWizard(deps: ChannelWizardDeps): Promise<ChannelWizardOutcome> {
  const { ask, notify } = deps;
  let managing = false;
  try {
    const actionAnswer = await ask({
      questions: [
        optionQuestion(
          'action',
          t('channel-wiz-q-action'),
          [
            { label: t('channel-wiz-opt-add'), description: t('channel-wiz-opt-add-desc') },
            { label: t('channel-wiz-opt-manage'), description: t('channel-wiz-opt-manage-desc') },
          ],
          { hideCustomInput: true },
        ),
      ],
    });
    managing = answerSelected(actionAnswer, 'action')[0] === t('channel-wiz-opt-manage');
    return await (managing ? runManageFlow(deps) : runAddFlow(deps));
  } catch (error) {
    if (isQuestionInterruption(error)) {
      notify(t('channel-wiz-cancelled'));
      return { kind: 'cancelled', restart: false };
    }
    const err = error instanceof Error ? error.message : String(error);
    notify(t('capability-failed', { name: 'channel', err }), { color: 'error', timeoutMs: 8000 });
    return { kind: 'failed', restart: false };
  }
}

/** 添加流程：名称 → base URL → token（脱敏）→ 层级来源 → 切换。
 * 任意位置按 Esc 取消且不写入任何内容。 */
async function runAddFlow(deps: ChannelWizardDeps): Promise<ChannelWizardOutcome> {
  const { ask, notify, pushLocal } = deps;
  let name = '';
  for (let attempt = 0; attempt < MAX_RETRY && name === ''; attempt += 1) {
    const nameAnswer = await ask({
      questions: [textQuestion('name', t('channel-wiz-q-name'), t('channel-wiz-q-name-detail'))],
    });
    name = answerText(nameAnswer, 'name');
    if (name === '') notify(t('channel-wiz-name-required'), { color: 'warning' });
  }
  if (name === '') return { kind: 'cancelled', restart: false };
  // 以自身名称重新添加通道是编辑路径（
  // name-detail 如此说明）：它保留该行的 id，无论它由哪条规则产生。
  const sameName = deps.host.snapshot().channels.find((option) => option.name === name);
  const id = sameName?.id ?? channelProfileSlug(name);
  // （"Open BigModel" / "open.bigmodel"）；落到另一行会
  // 覆盖其连接和存储的 token，因此那需要显式的
  // 确认；拒绝则不写入任何内容。
  const clash = deps.host
    .snapshot()
    .channels.find((option) => option.id === id && option.name !== name);
  if (clash !== undefined) {
    const clashAnswer = await ask({
      questions: [
        optionQuestion(
          'clash',
          t('channel-wiz-q-clash', { name: clash.name, id }),
          [
            {
              label: t('channel-wiz-opt-clash-overwrite'),
              description: t('channel-wiz-opt-clash-overwrite-desc'),
            },
            {
              label: t('channel-wiz-opt-clash-cancel'),
              description: t('channel-wiz-opt-clash-cancel-desc'),
            },
          ],
          { hideCustomInput: true },
        ),
      ],
    });
    if (answerSelected(clashAnswer, 'clash')[0] !== t('channel-wiz-opt-clash-overwrite')) {
      notify(t('channel-wiz-cancelled'));
      return { kind: 'cancelled', restart: false };
    }
  }
  const settings = deps.host.peekImport();
  const urlAnswer = await ask({
    questions: [
      textQuestion(
        'baseurl',
        t('channel-wiz-q-baseurl'),
        t('channel-wiz-q-baseurl-detail', { current: settings?.baseUrl ?? '' }),
      ),
    ],
  });
  const baseUrl = answerText(urlAnswer, 'baseurl');
  const tokenAnswer = await ask(
    {
      questions: [textQuestion('token', t('channel-wiz-q-token'), t('channel-wiz-q-token-detail'))],
    },
    { redact: true },
  );
  const token = answerText(tokenAnswer, 'token');
  let tiers: Readonly<Record<string, string>> | undefined;
  const absorbable = settings !== undefined && Object.keys(settings.tiers).length > 0;
  if (absorbable) {
    const tierAnswer = await ask({
      questions: [
        optionQuestion(
          'tiers',
          t('channel-wiz-q-tiers'),
          [
            {
              label: t('channel-wiz-opt-tiers-absorb'),
              description: t('channel-wiz-opt-tiers-absorb-desc', {
                n: String(Object.keys(settings.tiers).length),
              }),
            },
            {
              label: t('channel-wiz-opt-tiers-skip'),
              description: t('channel-wiz-opt-tiers-skip-desc'),
            },
          ],
          { hideCustomInput: true },
        ),
      ],
    });
    if (answerSelected(tierAnswer, 'tiers')[0] === t('channel-wiz-opt-tiers-absorb'))
      tiers = settings.tiers;
  }
  pushLocal('/channel', buildSummary(name, baseUrl !== '', token !== '', tiers));
  const before = deps.host.snapshot();
  const saved = deps.host.save({
    id,
    name,
    ...(baseUrl === '' ? {} : { baseUrl }),
    ...(token === '' ? {} : { token }),
    ...(tiers === undefined ? {} : { tiers }),
  });
  if (saved === undefined) {
    notify(t('channel-wiz-save-failed'), { color: 'error', timeoutMs: 8000 });
    return { kind: 'failed', restart: false };
  }
  notify(t('channel-wiz-saved', { name }), { color: 'success' });
  const switchAnswer = await ask({
    questions: [
      optionQuestion(
        'switch',
        t('channel-wiz-q-switch', { name }),
        [{ label: t('channel-wiz-opt-switch-yes') }, { label: t('channel-wiz-opt-switch-no') }],
        { hideCustomInput: true },
      ),
    ],
  });
  // 在活动 id 下保存会更改其连接，即使用户
  // 拒绝切换。宿主会与其保存前的指纹比较。
  if (answerSelected(switchAnswer, 'switch')[0] !== t('channel-wiz-opt-switch-yes')) {
    return {
      kind: 'saved',
      restart: before.activeId === saved.id && deps.host.activate(saved.id).restart,
    };
  }
  const { ok, restart } = deps.host.activate(id);
  return { kind: ok ? 'switched' : 'failed', restart };
}

/** 管理流程：选择 channel，然后做一次定向编辑（立即
 * 应用，类似 providerWizard 的编辑菜单）或删除。 */
async function runManageFlow(deps: ChannelWizardDeps): Promise<ChannelWizardOutcome> {
  const { ask, notify } = deps;
  const roster = deps.host.snapshot();
  if (roster.channels.length === 0) {
    notify(t('channel-wiz-empty'), { color: 'warning' });
    return { kind: 'cancelled', restart: false };
  }
  const pickAnswer = await ask({
    questions: [
      optionQuestion(
        'pick',
        t('channel-wiz-q-pick'),
        roster.channels.map((option) => ({
          label: option.name,
          description: option.connection?.baseUrl ?? t('channel-wiz-row-mapping-only'),
        })),
        { hideCustomInput: true },
      ),
    ],
  });
  const pickedLabel = answerSelected(pickAnswer, 'pick')[0];
  const target = roster.channels.find((option) => option.name === pickedLabel);
  if (target === undefined) return { kind: 'cancelled', restart: false };
  const menuAnswer = await ask({
    questions: [
      optionQuestion(
        'edit',
        t('channel-wiz-q-edit', { name: target.name }),
        [
          {
            label: t('channel-wiz-opt-edit-baseurl'),
            description: target.connection?.baseUrl ?? t('channel-wiz-row-mapping-only'),
          },
          {
            label: t('channel-wiz-opt-edit-token'),
            description:
              target.connection?.hasToken === true
                ? t('channel-wiz-token-present')
                : t('channel-wiz-token-absent'),
          },
          {
            label: t('channel-wiz-opt-edit-tiers'),
            description: t('channel-wiz-opt-edit-tiers-desc', { n: String(target.tiers.length) }),
          },
          {
            label: t('channel-wiz-opt-edit-delete'),
            description: t('channel-wiz-opt-edit-delete-desc'),
          },
          { label: t('channel-wiz-opt-edit-done') },
        ],
        { hideCustomInput: true },
      ),
    ],
  });
  const pick = answerSelected(menuAnswer, 'edit')[0];
  const isActive = roster.activeId === target.id;
  if (pick === t('channel-wiz-opt-edit-delete')) {
    const confirmAnswer = await ask({
      questions: [
        optionQuestion(
          'confirm',
          t('channel-wiz-q-delete', { name: target.name }),
          [{ label: t('channel-wiz-opt-delete-yes') }, { label: t('channel-wiz-opt-delete-no') }],
          { hideCustomInput: true },
        ),
      ],
    });
    if (answerSelected(confirmAnswer, 'confirm')[0] !== t('channel-wiz-opt-delete-yes'))
      return { kind: 'cancelled', restart: false };
    if (!deps.host.remove(target.id)) {
      notify(t('channel-wiz-save-failed'), { color: 'error', timeoutMs: 8000 });
      return { kind: 'failed', restart: false };
    }
    notify(t('channel-wiz-deleted', { name: target.name }), { color: 'success' });
    // remove 只返回成功，因此删除时在这里保留移除前的连接测试。
    return { kind: 'deleted', restart: isActive && target.connection !== undefined };
  }
  if (pick === t('channel-wiz-opt-edit-baseurl')) {
    const answer = await ask({
      questions: [
        textQuestion('value', t('channel-wiz-q-baseurl'), t('channel-wiz-q-edit-value-hint')),
      ],
    });
    const value = answerText(answer, 'value');
    if (value === '') return { kind: 'cancelled', restart: false };
    const saved = deps.host.save({
      id: target.id,
      name: target.name,
      ...(value === CLEAR ? { baseUrl: '' } : { baseUrl: value }),
    });
    if (saved === undefined) return { kind: 'failed', restart: false };
    notify(t('channel-wiz-saved', { name: target.name }), { color: 'success' });
    return { kind: 'saved', restart: isActive && deps.host.activate(saved.id).restart };
  }
  if (pick === t('channel-wiz-opt-edit-token')) {
    const answer = await ask(
      {
        questions: [
          textQuestion('value', t('channel-wiz-q-token'), t('channel-wiz-q-edit-value-hint')),
        ],
      },
      { redact: true },
    );
    const value = answerText(answer, 'value');
    if (value === '') return { kind: 'cancelled', restart: false };
    const saved = deps.host.save({
      id: target.id,
      name: target.name,
      ...(value === CLEAR ? { token: '' } : { token: value }),
    });
    if (saved === undefined) return { kind: 'failed', restart: false };
    notify(t('channel-wiz-saved', { name: target.name }), { color: 'success' });
    return { kind: 'saved', restart: isActive && deps.host.activate(saved.id).restart };
  }
  if (pick === t('channel-wiz-opt-edit-tiers')) {
    const settings = deps.host.peekImport();
    if (settings === undefined || Object.keys(settings.tiers).length === 0) {
      notify(t('channel-import-none'), { color: 'warning' });
      return { kind: 'cancelled', restart: false };
    }
    const saved = deps.host.save({ id: target.id, name: target.name, tiers: settings.tiers });
    if (saved === undefined) return { kind: 'failed', restart: false };
    notify(t('channel-wiz-saved', { name: target.name }), { color: 'success' });
    return { kind: 'saved', restart: false };
  }
  return { kind: 'cancelled', restart: false };
}

function buildSummary(
  name: string,
  hasUrl: boolean,
  hasToken: boolean,
  tiers: Readonly<Record<string, string>> | undefined,
): readonly string[] {
  const lines = [t('channel-wiz-summary-heading', { name })];
  lines.push(hasUrl ? t('channel-wiz-summary-url-set') : t('channel-wiz-summary-url-skip'));
  lines.push(hasToken ? t('channel-wiz-summary-token-set') : t('channel-wiz-summary-token-skip'));
  lines.push(
    tiers !== undefined
      ? t('channel-wiz-summary-tiers', { n: String(Object.keys(tiers).length) })
      : t('channel-wiz-summary-tiers-none'),
  );
  lines.push(t('channel-wiz-summary-store'));
  return lines;
}
