// UI/TUI/src/components/PluginSceneBoundary.tsx
/**
 * Error boundary for plugin scenes (moss-tui-scenes). A scene component is
 * third-party code rendered inside Chat's tree: without a boundary a render
 * error propagates to ink's app-level boundary (src/ink/components/App.tsx)
 * and takes the whole TUI down with it. Catching here collapses the blast
 * radius to the scene itself — the host reports the error to the transcript
 * and closes the scene, landing the user back on the conversation.
 *
 * Boundaries catch render/lifecycle errors only; errors thrown from async
 * handlers and effects remain the scene's own responsibility (see the
 * 场景红线 section in tui-profile 的插件准入与开发指南).
 */
import React from 'react';

type PluginSceneBoundaryProps = {
  /** 场景 id，会回显到错误报告中。 */
  readonly id: string;
  /** 每个捕获的错误调用一次；宿主报告该错误并关闭场景。 */
  readonly onError: (id: string, error: Error) => void;
  readonly children: React.ReactNode;
};

type PluginSceneBoundaryState = {
  readonly crashed: boolean;
};

export class PluginSceneBoundary extends React.Component<
  PluginSceneBoundaryProps,
  PluginSceneBoundaryState
> {
  override state: PluginSceneBoundaryState = { crashed: false };

  static getDerivedStateFromError(): PluginSceneBoundaryState {
    // 抑制场景的下一次渲染。宿主的 onError 会关闭该场景
    // 在同一 commit 回合中，因此这个 null 回退通常永远不会绘制；
    // 它存在只是为了防止 closed-nowhere 崩溃重新挂载
    // 循环中抛出异常的组件。
    return { crashed: true };
  }

  override componentDidCatch(error: Error): void {
    this.props.onError(this.props.id, error);
  }

  override render(): React.ReactNode {
    return this.state.crashed ? null : this.props.children;
  }
}
