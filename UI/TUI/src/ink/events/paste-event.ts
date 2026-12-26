// UI/TUI/src/ink/events/paste-event.ts
import { Event } from './event';

/**
 * 终端粘贴事件（bracketed-paste 协议）。渲染器核心
 * 尚未分发它；为事件处理 props 表面而声明。
 */
export class PasteEvent extends Event {
  /** 粘贴的文本内容。 */
  readonly data: string;
  constructor(data: string) {
    super();
    this.data = data;
  }
}
