// UI/TUI/src/view/dialogs.ts
// 插件对话框：MOSS 首版没有插件拨号面板，保留空容器让扩展入口自动隐藏。

/** 对话框快照（选择/确认/输入，均带稳定 key）。 */
type TuiDialogSnapshot =
  | {
      readonly key: string;
      readonly kind: 'select';
      readonly title: string;
      readonly options: readonly string[];
      readonly index: number;
    }
  | {
      readonly key: string;
      readonly kind: 'confirm';
      readonly title: string;
      readonly message?: string;
    }
  | {
      readonly key: string;
      readonly kind: 'input';
      readonly title: string;
      readonly placeholder?: string;
      readonly value: string;
    };

/** 空对话框容器：永远没有待答对话框（`null` 表示输入槽仍归输入框）。 */
export class TuiDialogStore {
  private readonly listeners = new Set<() => void>();

  /**
   * 没有对话框时返回 `null`。Chat 用 `dialogSnapshot !== null` 判断
   * 「对话框接管输入槽」并让 PromptInput 进入 suspended（返回 null）；
   * 这里若返回一个 idle 快照，输入框会永久消失、键盘也无处可去。
   * @returns 恒为 null（MOSS 首版没有插件对话框）。
   */
  getSnapshot(): TuiDialogSnapshot | null {
    return null;
  }

  /** 提交答案（空操作：没有待答对话框）。 */
  decide(..._args: unknown[]): void {}

  /** 取消（空操作）。 */
  cancel(..._args: unknown[]): void {}

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}
