// UI/TUI/src/ink/cursor.ts
/**
 * 帧内的光标位置。原模块位于已发布的 ink 树之外；
 * 只消费下面的形状（log-update.ts 在 diff 帧时
 * 遍历 cursor.x/y/visible）。
 */
export interface Cursor {
  x: number;
  y: number;
  visible: boolean;
}
