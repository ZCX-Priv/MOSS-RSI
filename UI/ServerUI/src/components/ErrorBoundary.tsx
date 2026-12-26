// UI/ServerUI/src/components/ErrorBoundary.tsx
import { Component, type ErrorInfo, type ReactNode } from 'react';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false, message: '' };

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return {
      hasError: true,
      message: error instanceof Error ? error.message : String(error),
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[moss-serverui] render error:', error, info);
  }

  render(): ReactNode {
    if (!this.state.hasError) return this.props.children;
    return (
      <div className="error-boundary">
        <h1 style={{ margin: 0, fontSize: 20 }}>ServerUI 出现异常</h1>
        <p className="muted" style={{ margin: 0 }}>
          {this.state.message || '渲染过程中发生未知错误'}
        </p>
        <button type="button" className="btn btn-primary" onClick={() => window.location.reload()}>
          重新加载面板
        </button>
      </div>
    );
  }
}
