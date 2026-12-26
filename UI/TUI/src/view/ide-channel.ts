// UI/TUI/src/view/ide-channel.ts
// IDE 选区通道：MOSS 首版没有 VS Code 选区桥，保留类型与路径归一化工具，
// 让消息行/输入框在无选区时自然不显示指示器。

/** 一次编辑器选区快照。 */
export type SelectionSnapshot = {
  path: string;
  startLine: number;
  endLine: number;
  isEmpty: boolean;
  /** 协议 2：编辑器缓冲区自身的选区文本。 */
  text?: string;
};

/** 归一化路径：统一分隔符并去掉尾部分隔符。 */
export function normalizeIdePath(path: string, caseInsensitive: boolean): string {
  const normalized = path === '/' ? '/' : path.replace(/\\/g, '/').replace(/\/+$/, '');
  return caseInsensitive ? normalized.toLowerCase() : normalized;
}
