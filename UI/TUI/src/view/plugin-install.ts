// UI/TUI/src/view/plugin-install.ts
// 插件安装流程：MOSS 首版没有 MOSS 插件包，保留 Chat 引用到的步骤/流程形状。
// 流程对象不会被创建（onPluginInstall 恒为 undefined），这里只保证类型成立。

/** 一次安装的步骤态。 */
export type PluginInstallStep =
  | { readonly kind: 'confirm'; readonly text?: string }
  | { readonly kind: 'grant'; readonly text?: string }
  | { readonly kind: 'build-blocked'; readonly builds: readonly unknown[]; readonly text?: string }
  | { readonly kind: 'incompatible'; readonly text?: string }
  | { readonly kind: 'stage'; readonly text: string }
  | { readonly kind: 'progress'; readonly text: string; readonly percent?: number }
  | { readonly kind: 'done'; readonly text?: string }
  | { readonly kind: 'error'; readonly text: string };

/** 过程回调集合（MOSS 不使用）。 */
export interface PluginInstallSink {
  readonly binding?: () => number;
  readonly busy?: () => boolean;
  readonly onLines?: (lines: readonly string[]) => void;
  [key: string]: unknown;
}

/** 安装流程门面。 */
export interface PluginInstallFlow {
  dispose(): void;
  begin(): Promise<PluginInstallStep>;
  confirm(): Promise<PluginInstallStep>;
  grant(): Promise<PluginInstallStep>;
  approve(builds: readonly unknown[]): Promise<PluginInstallStep>;
  acceptRisk(): Promise<PluginInstallStep>;
  cancel(): Promise<PluginInstallStep>;
}
