// UI/TUI/src/components/PluginStatusViewBoundary.tsx
/**
 * 富 `tuiStatus` 视图的错误边界。这些组件是受信任的
 * 进程内插件代码，但一次渲染损坏必须只折叠其自身的
 * 紧凑视图，而不是触达 Ink 的应用级边界并拖垮
 * 对话。
 *
 * 与插件场景一样，异步回调/effect 失败仍由插件
 * 负责；React 边界覆盖渲染和生命周期失败。
 */
import React from 'react';

type PluginStatusViewBoundaryProps = {
  readonly viewKey: string;
  readonly onError: (key: string, error: Error) => void;
  readonly children: React.ReactNode;
};

type PluginStatusViewBoundaryState = {
  readonly crashed: boolean;
};

export class PluginStatusViewBoundary extends React.Component<
  PluginStatusViewBoundaryProps,
  PluginStatusViewBoundaryState
> {
  override state: PluginStatusViewBoundaryState = { crashed: false };

  static getDerivedStateFromError(): PluginStatusViewBoundaryState {
    return { crashed: true };
  }

  override componentDidCatch(error: Error): void {
    this.props.onError(this.props.viewKey, error);
  }

  override render(): React.ReactNode {
    return this.state.crashed ? null : this.props.children;
  }
}
