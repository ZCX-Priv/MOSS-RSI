// UI/TUI/src/lib/sharp.ts
// 图片解码能力探测：MOSS 首版不捆绑 sharp，恒为不可用（相关 UI 自动降级）。
// 类型按调用面声明（metadata/resize/flatten/ensureAlpha/toColourspace/toBuffer），
// 以便图片相关模块在「无 sharp」时仍能编译并走降级分支。

/** sharp 实例的最小结构（只声明 UI 实际用到的部分）。 */
interface SharpInstance {
  metadata(options?: unknown): Promise<{
    width?: number;
    height?: number;
    format?: string;
    autoOrient?: { width: number; height: number };
  }>;
  autoOrient(...args: unknown[]): SharpInstance;
  resize(...args: unknown[]): SharpInstance;
  extract(...args: unknown[]): SharpInstance;
  flatten(...args: unknown[]): SharpInstance;
  ensureAlpha(...args: unknown[]): SharpInstance;
  toColourspace(...args: unknown[]): SharpInstance;
  raw(...args: unknown[]): SharpInstance;
  png(...args: unknown[]): SharpInstance;
  toBuffer(options: {
    resolveWithObject: true;
  }): Promise<{ data: Buffer; info: { width: number; height: number; channels: number } }>;
  toBuffer(options?: unknown): Promise<Buffer>;
}

/** sharp 模块的最小结构。 */
interface SharpLike {
  (input?: unknown, options?: unknown): SharpInstance;
}

/** 惰性加载 sharp；未安装时返回 undefined（永不抛错）。 */
export async function loadSharp(): Promise<SharpLike | undefined> {
  return undefined;
}
