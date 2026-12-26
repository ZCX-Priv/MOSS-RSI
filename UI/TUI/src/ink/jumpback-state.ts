// UI/TUI/src/ink/jumpback-state.ts
/** 已发布的跳回状态；仅当状态变化时对象标识才变化。 */
export interface JumpBackState {
  /** 用户选择启用跳回时为 true。消费者据此控制每个效果。 */
  readonly enabled: boolean;
  /** 命名此窗格的 16 个小写十六进制字符；在首次启用前为 null。 */
  readonly marker: string | null;
  /**
   * 启用代次。每次启用或禁用都会发布新值，因此在更早代次下启动的
   * 异步准备在到达注册表之前就能判断自己
   * 已被取代。
   */
  readonly generation: number;
}

let state: JumpBackState = { enabled: false, marker: null, generation: 0 };
const subscribers: Set<() => void> = new Set();

/**
 * 当前跳回状态，供 `useSyncExternalStore` 以及需要该标记的
 * 使用方使用。
 * @returns 已发布的状态；状态改变之前为同一对象。
 */
export function getJumpBackState(): JumpBackState {
  return state;
}

/**
 * 订阅跳回状态变化，供 `useSyncExternalStore` 使用。
 * @param cb - 每次发布变化后同步调用。
 * @returns 一个用于取消订阅该回调的函数。
 */
export function subscribeJumpBack(cb: () => void): () => void {
  subscribers.add(cb);
  return () => {
    subscribers.delete(cb);
  };
}
