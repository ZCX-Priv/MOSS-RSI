// UI/TUI/src/view/status.ts
// 状态贡献：MOSS 首版没有插件状态字段，保留类型与空容器，
// 状态栏只渲染内置字段（模型/上下文/用量/任务）。
import type React from 'react';

/** 一条状态文本贡献。 */
interface TuiStatusEntry {
  readonly key: string;
  readonly text: string;
}

/** 富状态视图最大高度。 */
type TuiStatusViewMaxRows = 1 | 2 | 3;

/** 状态字段槽位。 */
export type TuiStatusFieldSlot = 'left-tail' | 'right-head' | 'right-tail';

/** 状态字段色调。 */
export type TuiStatusFieldTone = 'dim' | 'accent' | 'success' | 'warning' | 'error';

/** 字段注册选项（全部可选，更新时缺省保持原值）。 */
interface TuiStatusFieldOptions {
  readonly slot?: TuiStatusFieldSlot;
  readonly tone?: TuiStatusFieldTone;
  readonly maxCells?: number;
  readonly minColumns?: number;
  readonly detail?: string;
  readonly onClick?: () => void;
}

/** 宿主侧归一化字段（渲染层消费）。 */
export interface TuiStatusFieldEntry {
  readonly key: string;
  readonly text: string;
  readonly slot: TuiStatusFieldSlot;
  readonly tone: TuiStatusFieldTone;
  readonly maxCells: number;
  readonly minColumns: number;
  readonly detail?: string;
  readonly onClick?: () => void;
}

/** 富状态视图禁止的 Box 交互 props（指针-only 面）。 */
type StatusViewForbiddenBoxProps =
  | 'ref'
  | 'tabIndex'
  | 'autoFocus'
  | 'onContextMenu'
  | 'onFocus'
  | 'onFocusCapture'
  | 'onBlur'
  | 'onBlurCapture'
  | 'onKeyDown'
  | 'onKeyDownCapture'
  | 'onWheel';

type StatusViewBoxProps = Omit<
  React.ComponentProps<typeof import('../ui').Box>,
  StatusViewForbiddenBoxProps
>;
type StatusViewTextProps = Omit<React.ComponentProps<typeof import('../ui').Text>, 'ref'>;
type StatusViewImageProps = React.ComponentProps<typeof import('../ui').Image>;

/** 富状态视图可用的宿主 UI 组件（与 MOSS 的宿主 kit 同形）。 */
export interface TuiStatusViewUi {
  readonly Box: React.ComponentType<StatusViewBoxProps>;
  readonly Image: React.ComponentType<StatusViewImageProps>;
  readonly Text: React.ComponentType<StatusViewTextProps>;
  readonly useTerminalSize: typeof import('../ui').useTerminalSize;
}

/** 富状态视图组件注册。 */
interface TuiStatusViewEntry {
  readonly key: string;
  readonly maxRows: TuiStatusViewMaxRows;
  readonly component: React.ComponentType<Record<string, unknown>>;
  readonly registrationId: number;
}

/** 状态贡献容器：键值覆盖式写入，订阅式读取（快照引用稳定）。 */
export class TuiStatusStore {
  private readonly listeners = new Set<() => void>();
  private readonly entries = new Map<string, TuiStatusEntry>();
  private readonly fields = new Map<string, TuiStatusFieldEntry>();
  private textSnapshot: readonly TuiStatusEntry[] = [];
  private fieldSnapshot: readonly TuiStatusFieldEntry[] = [];
  private viewSnapshot: readonly TuiStatusViewEntry[] = [];

  set(key: string, text: string | undefined): void {
    if (text === undefined || text === '') {
      if (!this.entries.delete(key)) return;
    } else {
      if (this.entries.get(key)?.text === text) return;
      this.entries.set(key, { key, text });
    }
    this.textSnapshot = [...this.entries.values()];
    this.emit();
  }

  setField(key: string, text: string | undefined, options: TuiStatusFieldOptions = {}): void {
    if (text === undefined || text === '') {
      if (!this.fields.delete(key)) return;
    } else {
      this.fields.set(key, {
        key,
        text,
        slot: options.slot ?? 'left-tail',
        tone: options.tone ?? 'dim',
        maxCells: options.maxCells ?? 16,
        minColumns: options.minColumns ?? 0,
        ...(options.detail !== undefined ? { detail: options.detail } : {}),
        ...(options.onClick !== undefined ? { onClick: options.onClick } : {}),
      });
    }
    this.fieldSnapshot = [...this.fields.values()];
    this.emit();
  }

  delete(key: string): void {
    const removedEntry = this.entries.delete(key);
    const removedField = this.fields.delete(key);
    if (!removedEntry && !removedField) return;
    this.textSnapshot = [...this.entries.values()];
    this.fieldSnapshot = [...this.fields.values()];
    this.emit();
  }

  getSnapshot(): readonly TuiStatusEntry[] {
    return this.textSnapshot;
  }

  getFieldSnapshot(): readonly TuiStatusFieldEntry[] {
    return this.fieldSnapshot;
  }

  getViewSnapshot(): readonly TuiStatusViewEntry[] {
    return this.viewSnapshot;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** 字段错误处理器（MOSS 无插件字段，保留空实现）。 */
  setFieldErrorHandler(_handler: ((key: string, error: Error) => void) | undefined): void {}

  /** 文本错误处理器（同上）。 */
  setErrorHandler(_handler: ((key: string, error: Error) => void) | undefined): void {}

  /** 上报富视图渲染错误（空操作）。 */
  reportViewError(_key: string, _error: Error): void {}

  private emit(): void {
    for (const listener of this.listeners) listener();
  }
}
