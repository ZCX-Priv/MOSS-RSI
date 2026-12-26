// UI/TUI/src/view/team-mode.ts
// Agent Teams：MOSS 用子代理与 Agent Bus 表达协作，没有 MOSS 的 team 开关。
// 保留 Chat 引用的类型，命令入口在 channel 侧返回不可用。
export interface TeamCommandSink {
  members?: () => { readonly total: number; readonly active: number; readonly unseen: number };
  notify?: (text: string) => void;
  refresh?: () => void;
}
