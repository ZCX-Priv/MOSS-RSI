// UI/TUI/src/view/contracts/presentation.ts
/**
 * 后端无关的工具卡片呈现。卡片形态是 UI 已经渲染的
 * 宿主平面视图类型（`ToolCallView` /
 * `ToolResultView`）；由后端转换器决定一次调用获得哪种形态，
 * 因此共享投影器和 UI 都绝不按工具名挑选卡片。
 */
import type { ToolCallView, ToolResultView, ToolViewMeta } from './channel-view';

export type { ToolCallView, ToolResultView };

/** 后端可附加到结构化卡片上的可选装饰（宿主侧
 *  `ToolViewMeta`：显示名键与颜色族）。 */
type ToolPresentationMeta = ToolViewMeta;

/**
 * 该调用通过另一表面渲染，绝不作为工具卡片：
 * `question` —— 交互式问卷面板（已作答记录从配对的
 * 结果投影而来）；`subagent` —— 实时 subagent 行；
 * `todo` —— 待办面板（后端为此发出 `todo.write`）。
 */
interface SuppressedToolPresentation {
  readonly card: 'question' | 'subagent' | 'todo';
}

/** 一次工具调用的渲染方式：结构化卡片形状，或抑制。 */
export type ToolCallPresentation =
  (ToolCallView & ToolPresentationMeta) | SuppressedToolPresentation;

/** 单个已定型工具结果的渲染方式（设置后优先于调用视图）。 */
export type ToolResultPresentation = ToolResultView & ToolPresentationMeta;

/** 调用呈现是否抑制工具卡片。 */
export function isSuppressedPresentation(
  presentation: ToolCallPresentation | undefined,
): presentation is SuppressedToolPresentation {
  return (
    presentation !== undefined &&
    (presentation.card === 'question' ||
      presentation.card === 'subagent' ||
      presentation.card === 'todo')
  );
}
