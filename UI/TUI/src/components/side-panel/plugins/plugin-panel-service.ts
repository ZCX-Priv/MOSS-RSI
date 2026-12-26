// UI/TUI/src/components/side-panel/plugins/plugin-panel-service.ts
/**
 * 可选 profile 插件服务的运行时探测。
 *
 * `TuiRuntime` 声明了两种能力，但部分通道夹具和
 * 较旧的嵌入器可能省略它们。存在时 `pluginPanelAvailable()` 是权威依据；
 * 没有它时，数据方法是唯一可用的能力——
 * 其缺失必须解读为“服务不可用”，而不是被调用并
 * 触发 PanelErrorBoundary。
 */
interface PluginPanelServiceChannel {
  readonly pluginPanelAvailable?: () => boolean;
  readonly pluginPanelBundles?: () => Promise<unknown>;
}

export function pluginPanelServiceAvailable(channel: PluginPanelServiceChannel): boolean {
  if (typeof channel.pluginPanelAvailable === 'function') return channel.pluginPanelAvailable();
  return typeof channel.pluginPanelBundles === 'function';
}
