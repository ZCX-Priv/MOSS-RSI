// UI/TUI/src/screens/chat/useBackendChannels.ts
import React from 'react';

import type { BackendChannelsHost, TuiRuntime } from '../../view/contracts/channel-ui';
import { runChannelWizard } from '../../channel/channel-wizard';
import type { QuestionStore } from '../../channel/questions';
import { WORKING_GATE_NOTICES } from '../../commands';
import type { ChannelPickerRow } from '../../components/ChannelPicker';
import { t } from '../../i18n';
import type { ChatOverlayAction } from '../chat-overlay';
import { channelMapLines } from './backend-commands';

export function useBackendChannels({
  channel,
  host,
  questionStore,
  dispatchOverlay,
  onRestartFreshSession,
  runOAuthLogin,
}: {
  channel: TuiRuntime;
  host: BackendChannelsHost | undefined;
  questionStore: QuestionStore;
  dispatchOverlay: React.Dispatch<ChatOverlayAction>;
  onRestartFreshSession: ((notice: string) => void) | undefined;
  runOAuthLogin: typeof import('../../view/provider-wizard').runOAuthLogin;
}) {
  const [rosterTick, refreshRoster] = React.useReducer((tick) => tick + 1, 0);
  const snapshot = React.useMemo(
    () => host?.snapshot() ?? { channels: [], activeId: undefined },
    [channel, channel.agentBindingGeneration, rosterTick],
  );
  const rows: readonly ChannelPickerRow[] = [
    ...snapshot.channels.map((option): ChannelPickerRow => ({
      kind: 'channel',
      option,
      active: option.id === snapshot.activeId,
    })),
    { kind: 'import' },
    { kind: 'add' },
    { kind: 'manage' },
    { kind: 'view' },
  ];
  const open = (): void => {
    if (host === undefined) return;
    refreshRoster();
    const fresh = host.snapshot();
    dispatchOverlay({
      type: 'open',
      overlay: {
        kind: 'channel',
        index: Math.max(
          0,
          fresh.channels.findIndex((option) => option.id === fresh.activeId),
        ),
      },
    });
  };
  const restart = (name: string): void => {
    if (onRestartFreshSession !== undefined) {
      dispatchOverlay({ type: 'close' });
      onRestartFreshSession(t('channel-switch-restart', { name }));
    } else {
      channel.notify(t('channel-switch-restart-unavailable', { name }), { color: 'warning' });
    }
  };
  const pick = (index: number): void => {
    if (host === undefined) return;
    const row = rows[index];
    if (row === undefined) return;
    if (row.kind === 'channel') {
      if (row.active) {
        channel.notify(t('channel-already-active'));
        return;
      }
      const result = host.activate(row.option.id);
      if (result.ok) {
        refreshRoster();
        if (result.restart) restart(row.option.name);
        else channel.notify(t('channel-switched', { name: row.option.name }), { color: 'success' });
      }
      return;
    }
    if (row.kind === 'import') {
      if (channel.working) {
        channel.notify(t(WORKING_GATE_NOTICES.channel), { color: 'warning' });
        return;
      }
      const imported = host.importFromSettings();
      refreshRoster();
      channel.notify(
        imported === undefined
          ? t('channel-import-none')
          : t('channel-import-done', { name: imported.option.name }),
        { color: imported === undefined ? 'warning' : 'success' },
      );
      if (imported?.restart) restart(imported.option.name);
      return;
    }
    if (row.kind === 'add' || row.kind === 'manage') {
      if (channel.working) {
        channel.notify(t(WORKING_GATE_NOTICES.channel), { color: 'warning' });
        return;
      }
      dispatchOverlay({ type: 'close' });
      void runChannelWizard({
        host,
        ask: (request, options) => questionStore.ask(request, options),
        notify: (text, options) => channel.notify(text, options),
        pushLocal: (title, lines) => channel.pushLocal(title, lines),
      })
        .then((outcome) => {
          refreshRoster();
          if (!outcome.restart) return;
          const name = t('channel-wiz-active-channel');
          // 向导打开时，后台唤醒可以启动一个轮次。
          if (channel.working)
            channel.notify(t('channel-switch-restart-unavailable', { name }), { color: 'warning' });
          else restart(name);
        })
        .catch(() => {});
      return;
    }
    dispatchOverlay({ type: 'close' });
    channel.pushLocal('/channel', channelMapLines(snapshot));
  };
  const setMode = (id: string, name: string): Promise<boolean> => {
    const modes = channel.backendModes?.();
    if (modes === undefined) return Promise.resolve(false);
    const originBinding = channel.agentBindingGeneration;
    return modes.set(id).then((ok) => {
      if (channel.agentBindingGeneration !== originBinding) return false;
      if (ok) channel.notify(t('mode-switched', { name }), { color: 'success' });
      return ok;
    });
  };
  const login = (): boolean => {
    const auth = channel.backendAuth?.();
    if (auth === undefined) return false;
    void auth
      .login((oauth, provider) =>
        runOAuthLogin(
          {
            ask: (
              request: Parameters<QuestionStore['ask']>[0],
              options?: Parameters<QuestionStore['ask']>[1],
            ) => questionStore.ask(request, options),
            notify: (text: string, options?: Parameters<TuiRuntime['notify']>[1]) =>
              channel.notify(text, options),
            pushLocal: (
              title: string,
              lines: readonly string[],
              options?: Parameters<TuiRuntime['pushLocal']>[2],
            ) => channel.pushLocal(title, lines, options),
          },
          oauth,
          provider,
        ),
      )
      .catch(() => {});
    return true;
  };
  return { rows, open, pick, setMode, login };
}
