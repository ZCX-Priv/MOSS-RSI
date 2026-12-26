// UI/TUI/src/view/activity-store.ts
// 工作活动行（working activity）的视图类型与最小订阅容器。
// MOSS 首版不接管 MOSS 的 workingActivity 投影，活动行由 channel 自身的
// spinner 文案驱动；这里保留同名门面，避免 UI 层分叉。
import { useCallback, useSyncExternalStore } from 'react';

type ActivityPhase = 'idle' | 'waiting' | 'thinking' | 'tool' | 'done';

/** 一条会话的活动快照（结构对齐 MOSS workingActivity 视图）。 */
export interface ActivityView {
  readonly phase: ActivityPhase;
  readonly line: string;
  readonly live: boolean;
  readonly label?: string;
  readonly detail?: string;
  readonly phrase?: string;
  readonly toolCount: number;
  readonly phaseStartedAt: number;
  readonly turnStartedAt: number;
  readonly updatedAt: number;
  readonly lang: 'zh' | 'en';
}

/** 会话级活动容器：只保留「当前会话」一份值。 */
export class ActivityStore {
  private current: ActivityView | undefined;
  private sessionId: string | undefined;
  private readonly listeners = new Set<() => void>();

  set(sessionId: string | undefined, view: ActivityView | undefined): void {
    if (sessionId !== this.sessionId) return;
    this.current = view;
    for (const listener of this.listeners) listener();
  }

  seed(sessionId: string | undefined): void {
    this.sessionId = sessionId;
    this.current = undefined;
    for (const listener of this.listeners) listener();
  }

  clear(): void {
    this.current = undefined;
    for (const listener of this.listeners) listener();
  }

  getSnapshot(): ActivityView | undefined {
    return this.current;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}

/** 读取当前会话的活动值（无值 = 不渲染活动行）。 */
export function useActivity(
  store: ActivityStore,
  sessionId: string | undefined,
): ActivityView | undefined {
  // subscribe 必须是稳定引用：内联箭头会让 useSyncExternalStore 的 effect
  // 依赖每次 render 都变化，导致每帧重订阅。
  const subscribe = useCallback((listener: () => void) => store.subscribe(listener), [store]);
  const view = useSyncExternalStore(
    subscribe,
    () => store.getSnapshot(),
    () => store.getSnapshot(),
  );
  return sessionId !== undefined && view !== undefined ? view : undefined;
}
