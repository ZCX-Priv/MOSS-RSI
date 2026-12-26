// UI/TUI/src/view/plugin-manage.ts
// 插件管理流程：MOSS 首版没有 MOSS 插件包，保留 Chat 引用到的步骤/流程形状。

/** 一次管理动作的步骤态。 */
export type PluginManageStep =
  | { readonly kind: 'confirm'; readonly text?: string }
  | { readonly kind: 'stage'; readonly text: string }
  | { readonly kind: 'done'; readonly text?: string }
  | { readonly kind: 'error'; readonly text: string };

/** 过程回调集合（MOSS 不使用）。 */
export interface PluginManageSink {
  readonly binding?: () => number;
  readonly busy?: () => boolean;
  readonly onLines?: (lines: readonly string[]) => void;
  readonly teamActiveMembers?: () => {
    readonly total: number;
    readonly active: number;
    readonly unseen: number;
  };
  [key: string]: unknown;
}

/** 管理流程门面。 */
export interface PluginManageFlow {
  dispose(): void;
  begin(): Promise<PluginManageStep>;
  confirm(): Promise<PluginManageStep>;
  cancel(): Promise<PluginManageStep>;
}
