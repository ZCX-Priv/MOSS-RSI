// UI/TUI/src/view/shortcuts.ts
// 快捷键宿主门面：MOSS 首版使用内置键位表，没有插件快捷键注册。

/** 一条快捷键绑定（key 为规范化组合串，如 `ctrl+b`）。 */
export interface TuiShortcutHost {
  bind(key: string, handler: () => void): () => void;
  list(): readonly { readonly key: string; readonly description: string }[];
  /** 错误处理器；返回解绑函数（MOSS 无插件快捷键，保留空实现）。 */
  setErrorHandler(handler: ((combo: string) => void) | undefined): () => void;
  /** 分发一次按键（无插件绑定 → false）。 */
  dispatch(input: string, key: unknown): boolean;
}
