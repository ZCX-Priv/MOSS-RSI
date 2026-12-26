// UI/TUI/src/hooks/useLazyComponent.ts
import React from 'react';

/**
 * 用于非初始 UI 表面（浮层、选择器、全屏场景）的轻量级
 * 本地懒加载原语。
 *
 * 有意避免 `<Suspense>`：在终端渲染器内挂起会
 * 卸载兄弟子树、丢失焦点/滚动状态，并闪现回退帧。
 * 取而代之，每个懒加载表面在 `active` 变为 true 之前保持 `null`，
 * 只触发一次动态 `import()`（单飞），在模块作用域缓存
 * 解析后的组件，使后续打开在第 0 帧同步渲染，
 * 并仅在 Default lane 重新渲染其本地订阅者（避免
 * SyncLane 嵌套更新压力）。
 */
interface LazyComponentHandle<P> {
  /** 同步读取已解析的组件，加载前为 `null`。 */
  readonly get: () => React.ComponentType<P> | null;
  /** 触发（或加入）单飞动态导入。可安全重复调用。 */
  readonly preload: () => Promise<React.ComponentType<P> | null>;
  /** 订阅解析结果；组件首次落地时触发一次。 */
  readonly subscribe: (listener: () => void) => () => void;
}

function createLazyComponent<P>(
  loader: () => Promise<React.ComponentType<P>>,
): LazyComponentHandle<P> {
  let loaded: React.ComponentType<P> | null = null;
  let pending: Promise<React.ComponentType<P> | null> | null = null;
  const listeners = new Set<() => void>();

  const preload = (): Promise<React.ComponentType<P> | null> => {
    if (loaded !== null) return Promise.resolve(loaded);
    if (pending !== null) return pending;
    pending = loader().then(
      (component) => {
        loaded = component;
        pending = null;
        if (listeners.size > 0) {
          const snapshot = [...listeners];
          listeners.clear();
          for (const listener of snapshot) listener();
        }
        return component;
      },
      () => {
        // 失败时清除进行中的状态，使后续尝试可以干净地重试。
        pending = null;
        return null;
      },
    );
    return pending;
  };

  return {
    get: () => loaded,
    preload,
    subscribe: (listener: () => void) => {
      if (loaded !== null) return () => {};
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/**
 * 仅在 `active` 为 true 时加载惰性组件，不使用 `<Suspense>`。
 * 在未激活或首次异步导入期间返回 `null`，之后每次
 * 激活时同步返回缓存的组件。
 */
function useLazyComponent<P>(
  handle: LazyComponentHandle<P>,
  active: boolean,
): React.ComponentType<P> | null {
  const loaded = handle.get();
  const [, setTick] = React.useState(0);
  React.useEffect(() => {
    if (!active || handle.get() !== null) return;
    let alive = true;
    const unsubscribe = handle.subscribe(() => {
      if (alive) setTick((tick) => tick + 1);
    });
    void handle.preload();
    if (handle.get() !== null && alive) {
      setTick((tick) => tick + 1);
    }
    return () => {
      alive = false;
      unsubscribe();
    };
  }, [handle, active, loaded]);
  return active ? loaded : null;
}

/**
 * 创建一个由 `LazyComponentHandle` 支持的零开销条件槽组件。
 * 在条件分支内挂载 `<Slot {...props} />` 使非活动表面
 * 完全脱离父级的 hook 表（关闭时每帧零 hook），
 * 并将导入后的重新渲染范围限定在槽自身，
 * 而非整个宿主屏幕。
 */
export function createLazyView<P extends object>(
  loader: () => Promise<React.ComponentType<P>>,
): React.ComponentType<P> & { readonly handle: LazyComponentHandle<P> } {
  const handle = createLazyComponent(loader);
  function LazyView(props: P): React.ReactNode {
    const Component = useLazyComponent(handle, true);
    if (Component === null) return null;
    return React.createElement(Component, props);
  }
  LazyView.handle = handle;
  return LazyView;
}
