// UI/TUI/src/view/contracts/refs.ts
/**
 * 稳定的会话标识。
 * 裸 session id 只在一个后端的目录内唯一，因此每个
 * 引用都携带其后端 id。
 */

/** 某个后端的一个会话。 */
export interface AgentSessionRef {
  /**
   * 后端 id（`moss`）。故意使用普通字符串：ref 和
   * `~/.moss/tui/backends/<id>/` 路径需要的是 **id 语法** 关卡，而它
   * 应用于所有不可信值进入的位置。
   */
  readonly backendId: string;
  /** 后端自己的会话 id。 */
  readonly sessionId: string;
}
