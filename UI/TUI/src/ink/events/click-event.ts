// UI/TUI/src/ink/events/click-event.ts
import { PointerEvent, type PointerEventInit } from './pointer-event';

/**
 * 鼠标点击事件。在无拖动的左键释放时触发，仅在启用鼠标跟踪时
 * （即位于 <AlternateScreen> 内）。
 *
 * 从最深命中节点沿 parentNode 向上冒泡。调用 stopImmediatePropagation()
 * 可阻止祖先的 onClick 触发。
 *
 * 继承 PointerEvent：`shift`/`alt`/`ctrl` 暴露终端在释放时报告的修饰键，
 * `localCol`/`localRow` 按处理程序重新计算，使容器看到相对自身的坐标。
 */
export class ClickEvent extends PointerEvent {
  /**
   * 若被点击的单元格没有可见内容（在屏幕缓冲区中未写入——两个打包字均为 0）
   * 则为 true。处理器可检查此值来忽略文本右侧空白处的点击，
   * 避免误点终端空白区域切换状态。
   */
  readonly cellIsBlank: boolean;

  constructor(col: number, row: number, cellIsBlank: boolean, init?: PointerEventInit) {
    // 点击按定义是未拖拽的左键释放。规范化
    // 将低位按钮位设为 0（左键），同时保留修饰键位
    // 从释放字节中解析（0x04 shift / 0x08 alt / 0x10 ctrl）。
    const button = init?.button ?? 0;
    super('click', col, row, {
      ...init,
      action: 'release',
      button: button & ~0x03,
    });
    this.cellIsBlank = cellIsBlank;
  }
}
