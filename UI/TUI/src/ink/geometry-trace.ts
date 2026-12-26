// UI/TUI/src/ink/geometry-trace.ts
/**
 * 几何取证——逐帧滚动几何追踪（issues #421/#433）。
 *
 * `MOSS_TUI_GEOMETRY_TRACE=<file>` 为每个绘制的帧追加一行 JSON：
 * 该帧的触发原因、每个 ScrollBox 解析后的几何信息（scrollTop
 * 在 follow + drain + virtual clamp 前后的值，scrollHeight/maxScroll
 * 的 prev/cur，sticky/shrunk/grew 标志，clamp 边界）、MessageList
 * 的虚拟化窗口，以及辅助计数器（例如 PromptInput 的内容行数）。
 *
 * 环境变量未设置时零开销：每个入口都在一个模块级 const 布尔值上提前返回，
 * 因此禁用路径只是一个可预测的分支。
 *
 * 顺序约定：原因和 React 侧记录（列表几何、辅助信息）落在
 * 帧与帧之间——在事件/提交时，先于节流后的绘制。渲染器在绘制期间
 * 补充滚动几何；endGeometryFrame 负责刷新并重置。最先记录的原因生效
 * （帧链的源头）；绘制时没有任何记录则意味着一次普通的 reconciler 提交。
 */
import { appendFileSync } from 'node:fs';

type FrameCause =
  | 'react-commit'
  | 'animation'
  | 'scroll'
  | 'scroll-drain'
  | 'overlay-shrink'
  | 'measure'
  | 'resize'
  | 'reanchor'
  | 'immediate';

export const GEOMETRY_TRACE_ENABLED =
  process.env.MOSS_TUI_GEOMETRY_TRACE !== undefined && process.env.MOSS_TUI_GEOMETRY_TRACE !== '';

const TRACE_PATH = process.env.MOSS_TUI_GEOMETRY_TRACE ?? '';

type ScrollGeometryNote = {
  sticky: boolean;
  shrunk: boolean;
  grew: boolean;
  atBottom: boolean;
  /** 在底部跟随之前捕获的 scrollTop（用户的逻辑视图）。 */
  scrollTopBeforeFollow: number;
  /** 排空 pendingScrollDelta 后、钳制前的 scrollTop。 */
  cur: number;
  /** 写回 DOM 节点的 scrollTop（跟随/排空之后，虚拟钳制之前）。 */
  scrollTop: number;
  /** 本帧实际绘制的内容（经 cMin/cMax 虚拟钳制之后）。 */
  renderScrollTop: number;
  scrollHeight: number;
  prevScrollHeight: number;
  innerHeight: number;
  maxScroll: number;
  prevMaxScroll: number;
  clampMin: number | null;
  clampMax: number | null;
};

type ListGeometryNote = {
  start: number;
  end: number;
  topPad: number;
  bottomPad: number;
  /** 根据缓存行高估算的总内容高度。 */
  total: number;
  base: number;
  sticky: boolean;
  pending: number;
  viewport: number;
  termRows: number;
  columns: number;
  rowCount: number;
};

interface TraceState {
  frame: number;
  cause: FrameCause | null;
  scroll: ScrollGeometryNote[];
  list: ListGeometryNote | null;
  aux: Record<string, number>;
}

let state: TraceState = {
  frame: -1,
  cause: null,
  scroll: [],
  list: null,
  aux: {},
};

/** 标记下一绘制帧的来源。窗口内第一条记录生效。 */
export function noteFrameCause(cause: FrameCause): void {
  if (!GEOMETRY_TRACE_ENABLED) return;
  if (state.cause === null) state.cause = cause;
}

/** 渲染器侧的记录，绘制期间每个遇到的 ScrollBox 一条。 */
export function noteScrollGeometry(note: ScrollGeometryNote): void {
  if (!GEOMETRY_TRACE_ENABLED) return;
  state.scroll.push(note);
}

/** 来自 MessageList 虚拟化过程的 React 侧记录（最新者生效）。 */
export function noteListGeometry(note: ListGeometryNote): void {
  if (!GEOMETRY_TRACE_ENABLED) return;
  state.list = note;
}

/** 标量取证（PromptInput 内容行等）。最新值优先。 */
export function noteAuxNumber(key: string, value: number): void {
  if (!GEOMETRY_TRACE_ENABLED) return;
  state.aux[key] = value;
}

/** 绘制开始：仅标记帧 id——帧间记录都属于它。 */
export function beginGeometryFrame(frame: number): void {
  if (!GEOMETRY_TRACE_ENABLED) return;
  state.frame = frame;
}

/** 绘制结束：刷出一行 JSON 并重置帧间窗口。 */
export function endGeometryFrame(durationMs: number): void {
  if (!GEOMETRY_TRACE_ENABLED) return;
  if (state.frame >= 0) {
    const line = JSON.stringify({
      t: new Date().toISOString(),
      frame: state.frame,
      cause: state.cause ?? 'react-commit',
      ms: Math.round(durationMs * 10) / 10,
      scroll: state.scroll,
      list: state.list,
      aux: state.aux,
    });
    try {
      appendFileSync(TRACE_PATH, line + '\n');
    } catch {
      // Unwritable path etc. — forensics must never break rendering.
    }
  }
  state = { frame: -1, cause: null, scroll: [], list: null, aux: {} };
}
