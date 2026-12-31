// UI/TUI/src/components/side-panel/subagent-failure-read.ts
import React from 'react';

import type { SubagentState } from '../../view/contracts/channel-view';
import type { TuiRuntime } from '../../view/contracts/ui-policy';

type Failure = Pick<
  SubagentState,
  'agentId' | 'runId' | 'startedAt' | 'completedAt' | 'endedAt' | 'status' | 'error' | 'stopReason'
>;

/** 仅为 UI 确认；失败的任务在转录中仍保持失败状态。 */
const failureKey = (agent: Failure): string =>
  JSON.stringify([
    agent.runId,
    agent.startedAt,
    agent.completedAt ?? agent.endedAt,
    agent.error,
    agent.stopReason,
  ]);

export function subagentFailureScope(
  channel: Pick<TuiRuntime, 'sessionRef' | 'sessionId'>,
): string {
  return JSON.stringify([
    channel.sessionRef?.backendId ?? 'moss',
    channel.sessionRef?.sessionId ?? channel.sessionId,
  ]);
}

function createSubagentFailureReadStore() {
  const read = new Map<string, Map<string, string>>();
  const listeners = new Set<() => void>();
  let version = 0;
  const emit = (): void => {
    version += 1;
    for (const listener of [...listeners]) listener();
  };
  return {
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: (): number => version,
    unread(scope: string, agents: readonly Failure[]): ReadonlySet<string> {
      const seen = read.get(scope);
      return new Set(
        agents
          .filter(
            (agent) => agent.status === 'failed' && seen?.get(agent.agentId) !== failureKey(agent),
          )
          .map((agent) => agent.agentId),
      );
    },
    acknowledge(scope: string, agent: Failure): void {
      if (agent.status !== 'failed') return;
      const key = failureKey(agent);
      const seen = read.get(scope) ?? new Map<string, string>();
      if (seen.get(agent.agentId) === key) return;
      seen.set(agent.agentId, key);
      read.set(scope, seen);
      emit();
    },
    forgetRecovered(scope: string, agents: readonly Failure[]): void {
      const seen = read.get(scope);
      if (seen === undefined) return;
      let changed = false;
      for (const agent of agents) {
        if (agent.status !== 'failed' && seen.delete(agent.agentId)) changed = true;
      }
      if (seen.size === 0) read.delete(scope);
      if (changed) emit();
    },
  };
}

// 在面板/场景卸载后仍保留。冷启动进程有意从“未读”开始。
export const subagentFailureRead = createSubagentFailureReadStore();

export function useUnreadSubagentFailures(channel: TuiRuntime): ReadonlySet<string> {
  React.useSyncExternalStore(subagentFailureRead.subscribe, subagentFailureRead.getSnapshot);
  const scope = subagentFailureScope(channel);
  const subagents = channel.subagents ?? [];
  React.useEffect(() => {
    subagentFailureRead.forgetRecovered(scope, subagents);
  }, [scope, subagents, channel.version]);
  return subagentFailureRead.unread(scope, subagents);
}
