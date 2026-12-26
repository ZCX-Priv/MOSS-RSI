// UI/TUI/src/view/inject-channel.ts
// 注入通道：MOSS 没有 MOSS 的本地注入 socket，保留控制器类型（append 空操作）。
export interface InjectController {
  append(text: string): void;
  submit(): void;
  dispose?(): void;
}
