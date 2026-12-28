// UI/TUI/src/screens/chat-overlay.ts
/**
 * 聊天屏幕的瞬态对话框层（在 `<OverlayAbove>` 中悬浮于提示词之上的选择器、
 * 对话框和面板，外加 /tips），作为一个显式状态机。
 *
 * 此前这一层散落在 Chat.tsx 中约 28 个并列的 `useState` 布尔值+索引里，
 * 互斥性来自“打开的选择器会让提示词失活，因此无法键入第二条打开命令”，
 * 还有两个手工维护的 OR 聚合（`promptSelectionActive`、`dialogOverlayOpen`），
 * 其注释警告它们必须与各面板的渲染条件精确同步。单个可辨识联合让互斥成为
 * 结构性的——一个变量只能持有一种变体——并把两个聚合变成不会漂移的派生值。
 *
 * 设计约束，按顺序：
 *   1. 保持行为：每条键盘路径、每个开/关副作用和异步回调落点都保持其可观察
 *      行为。唯一刻意的改动：当另一个叠加层已打开时异步 OPEN 落定（例如用户
 *      打开 `/model` 后 `/effort` 的 listEfforts 才解析完成）现在会替换它，
 *      而不是叠两个面板——叠放渲染是键盘不可达的竞态，而非特性。
 *   2. 纯粹且完备：reducer 是纯函数，由 scripts/verify-chat-overlay.ts 在无
 *      渲染器下做单元测试。不再适用的动作（叠加层变化后才落定的异步结果）
 *      会被忽略，而不是写入孤立状态。
 *   3. 异步数据缓存（模型列表、预设花名册……）留在 Chat.tsx 的联合之外：
 *      它们跨开/关持久存在，使重新打开的选择器可以在加载新列表时先绘制旧
 *      列表，与之前完全一样。
 */
import type { TuiRewindMode } from '../view/extension-events';
import type { BackendModeOption, ChatRow, PermissionPresetSnapshot } from '../view/runtime';
import type { TranscriptImage } from '../view/transcript-images';
import type { TuiWorkspaceCommandResult } from '../workspaces';

/** 工作区命令可以返回的 `kind: 'choices'` 结果。 */
type WorkspaceFlowChoices = Extract<TuiWorkspaceCommandResult, { kind: 'choices' }>;

/** 工作区流程的文本输入子状态（Tab 进入选项的输入框）。 */
export type WorkspaceFlowInput = {
  choiceId: string;
  value: string;
  cursor: number;
  placeholder?: string;
};

export type ChatOverlay =
  | { kind: 'none' }
  | { kind: 'thinking'; focus: number }
  | { kind: 'workspace-picker'; index: number }
  | { kind: 'workspace-menu'; index: number }
  | {
      kind: 'workspace-flow';
      flow: WorkspaceFlowChoices;
      index: number;
      busy: boolean;
      input: WorkspaceFlowInput | null;
    }
  | { kind: 'model' }
  | { kind: 'skills'; index: number }
  | { kind: 'migrate'; index: number }
  | { kind: 'migrate-confirm' }
  | { kind: 'activity'; index: number }
  | { kind: 'color'; index: number }
  | { kind: 'effort'; index: number }
  | { kind: 'preset'; index: number }
  | { kind: 'theme'; index: number }
  /** `confirm`：`auto` 风险确认会替换列表。 */
  | { kind: 'permission'; index: number; snapshot: PermissionPresetSnapshot; confirm?: boolean }
  /** 基于后端原生权限模式的 /permission（类型化的 modes 能力；MOSS 会话
   * 不响应任何模式，保持上面的预设变体）。由于能力读取是同步的，
   * 冻结的模式列表与实时当前 id 随打开一起传入。 */
  | {
      kind: 'mode';
      index: number;
      modes: readonly BackendModeOption[];
      currentId: string | undefined;
    }
  /** `/plugin install <spec>` 的装前决策（C-4）：装前提醒、信任确认、以及
   *  两个「再决定」步骤（构建脚本批准 / 版本豁免）。
   *
   *  不冻任何东西：要装什么、服务怎么答、pnpm 进度到哪，全在流程自己的步骤态
   *  与转录里（同样按头注释第 3 条留在 Chat.tsx）。本 variant 只表示「有一个
   *  安装浮层开着」，因此键分派与渲染都不需要额外字段。 */
  | { kind: 'plugin-install' }
  /** `/plugin remove | enable | disable` 的生命周期确认（C-5）：与装链路同一个
   *  写入骨架（`usePluginWriteFlow`），同样不冻任何东西——目标是什么、要问什么、
   *  服务怎么答，全在流程的步骤态与转录里。 */
  | { kind: 'plugin-manage' }
  | { kind: 'plan'; index: number }
  | { kind: 'lang'; index: number }
  /** `/panel` 无参的选择器：列出「已启用 ∩ 已注册」的面板（含插件）。 */
  | { kind: 'panel'; index: number }
  /** `/channel` 渠道档案选择器（仅 channels 能力的后端，即 MOSS）：只带
   *  焦点下标——名册由后端渠道宿主派生，
   *  切换/导入后选择器自己就刷新成新状态，不需要把名册冻进 overlay。 */
  | { kind: 'channel'; index: number }
  | { kind: 'history'; query: string; cursor: number; focus: number }
  | {
      kind: 'rewind';
      index: number;
      confirm: ChatRow | null;
      modes: readonly TuiRewindMode[] | null;
      modeIndex: number;
      busy: boolean;
    }
  // `/` transcript 搜索：此处只保存打开/关闭模式。查询、
  // 光标和匹配计数器留在 Chat.tsx——它们在栏
  // 关闭，以便 n/N 继续遍历匹配项。
  | { kind: 'search' }
  | { kind: 'tips' }
  /**
   * 帮助菜单：HelpMenu 经 Chat 的 pickerPanels 挂进 OverlayAbove，
   * Esc / 点空白 / 再点帮助入口收回。
   */
  | { kind: 'help' }
  /**
   * 点击即操作文件菜单：通过点击转录中的文件路径打开
   * （工具卡片、markdown 代码段/纯文本、file://
   * 链接）。`index` 是聚焦的操作行（0 = 打开，1 = 在
   * 文件管理器中显示，2 = 复制绝对路径）。`isDir` 告知面板
   * 目标是目录（第一行显示 "open folder"）。
   */
  | { kind: 'file-actions'; path: string; index: number; isDir: boolean }
  /**
   * 模态图像预览：通过点击转录中的缩略图打开。
   * 渲染为独立的居中图层（不在 `<OverlayAbove>` 内）；
   * 按 Esc 或点击外部关闭。输入框的光标驱动预览
   * （光标位于暂存的 `[Image #N]` 上）不是覆盖层：
   * 它是 Chat 中的派生状态，仅当此联合类型为 `none` 时显示，
   * 并且把键盘留给提示输入框。
   */
  | {
      kind: 'image-preview';
      image: TranscriptImage;
      title?: string;
      gallery?: readonly { image: TranscriptImage; title?: string }[];
      index?: number;
    };

export const NO_OVERLAY: ChatOverlay = { kind: 'none' };

export type ChatOverlayAction =
  /** 打开一个变体，替换当前显示的任何内容（包括 `none`）。 */
  | { type: 'open'; overlay: ChatOverlay }
  /** 无条件关闭（仅由已打开遮罩层自身的按键派发）。 */
  | { type: 'close' }
  /** 在冻结的画廊中导航，不循环，也不改变其他模态。 */
  | { type: 'image-step'; delta: 1 | -1 }
  /** 仅当给定类型仍处于打开状态时才关闭——异步
   *  回调的安全形式（用户已离开后加载器才失败）。 */
  | { type: 'close-if'; kind: ChatOverlay['kind'] }
  /**
   * 仅当当前 kind 是 `when` 之一时打开——这是用于
   * 来自异步回调的 OPEN 的安全形式（`/effort` 的层级列表、
   * 工作区目标列表、工作区命令的选项）。在往返期间打开了
   * 其他内容的用户保留其打开的内容；过期的
   * open 会被丢弃。同步打开继续使用普通 `open`。
   */
  | { type: 'open-if'; overlay: ChatOverlay; when: readonly ChatOverlay['kind'][] }
  /**
   * 在 `count` 个条目的列表上以回绕方式将焦点行移动一位。
   * 在 `rewind` 上，目标是子状态所聚焦的任一光标
   * （插件提供模式时为模式列表，否则为候选列表）。
   * `count <= 0` 的移动为空操作（空列表没有焦点可移动）。
   */
  | { type: 'move'; delta: 1 | -1; count: number }
  /** 将焦点行设置为绝对索引——异步加载器带回权威焦点（预设名册），
   *  或鼠标点击保持打开的面板中的某一行（effort 滑块、工作区流程）。
   *  仅当该面板仍处于打开状态时才生效。 */
  | {
      type: 'set-index';
      kind:
        | 'preset'
        | 'effort'
        | 'permission'
        | 'mode'
        | 'kernel'
        | 'workspace-flow'
        | 'rewind'
        | 'file-actions'
        | 'panel'
        | 'channel';
      index: number;
    }
  /** 编辑历史搜索草稿（查询文本、光标、当前匹配项）。 */
  | { type: 'history-edit'; query?: string; cursor?: number; focus?: number }
  /** 工作区流程：某个操作正在运行（除 Esc 外的按键被吞掉）。 */
  | { type: 'flow-busy'; busy: boolean }
  /** 工作区流程：进入（对象）或离开（null）文本输入状态。 */
  | { type: 'flow-input'; input: WorkspaceFlowInput | null }
  /** 工作区流程：就地编辑文本输入草稿。 */
  | { type: 'flow-input-edit'; value: string; cursor: number }
  /** 回退：插件决策往返已开始 / 被放弃。 */
  | { type: 'rewind-busy'; busy: boolean }
  /** Rewind：插件决定已落地——显示确认面板（modes 会
   *  将其变为选择列表）。过期的决定在派发前由调用方的
   *  请求令牌丢弃；浮层变化时在此丢弃它们。 */
  | { type: 'rewind-decision'; confirm: ChatRow; modes: readonly TuiRewindMode[] | null }
  /** 回退：Esc 从确认/模式面板返回候选列表。 */
  | { type: 'rewind-back' };

/**
 * 单步循环光标移动——每个列表浮层所用的循环规则的唯一来源
 * （Chat.tsx 的 effort 滑块也会读取它，以便在派发移动的同一次按键中
 * 应用新聚焦的级别）。
 */
export function wrapIndex(index: number, delta: 1 | -1, count: number): number {
  return delta === -1 ? (index <= 0 ? count - 1 : index - 1) : index >= count - 1 ? 0 : index + 1;
}

export function chatOverlayReducer(state: ChatOverlay, action: ChatOverlayAction): ChatOverlay {
  switch (action.type) {
    case 'open':
      return action.overlay;
    case 'close':
      return NO_OVERLAY;
    case 'image-step': {
      if (state.kind !== 'image-preview' || !state.gallery?.length) return state;
      const index = Math.max(
        0,
        Math.min(state.gallery.length - 1, (state.index ?? 0) + action.delta),
      );
      if (index === state.index) return state;
      const entry = state.gallery[index]!;
      return {
        kind: 'image-preview',
        image: entry.image,
        title: entry.title,
        gallery: state.gallery,
        index,
      };
    }
    case 'close-if':
      return state.kind === action.kind ? NO_OVERLAY : state;
    case 'open-if':
      return action.when.includes(state.kind) ? action.overlay : state;
    case 'move': {
      if (action.count <= 0) return state;
      if (state.kind === 'rewind') {
        // 带插件模式的确认面板有自己的光标；普通的
        // 确认面板没有（仅 Enter/Esc——移动不得干扰
        // 其背后的列表索引）。
        if (state.confirm !== null) {
          return state.modes !== null
            ? { ...state, modeIndex: wrapIndex(state.modeIndex, action.delta, action.count) }
            : state;
        }
        return { ...state, index: wrapIndex(state.index, action.delta, action.count) };
      }
      if (state.kind === 'thinking') {
        return { ...state, focus: wrapIndex(state.focus, action.delta, action.count) };
      }
      if (
        state.kind === 'workspace-picker' ||
        state.kind === 'workspace-menu' ||
        state.kind === 'workspace-flow' ||
        state.kind === 'skills' ||
        state.kind === 'migrate' ||
        state.kind === 'activity' ||
        state.kind === 'color' ||
        state.kind === 'effort' ||
        state.kind === 'preset' ||
        state.kind === 'theme' ||
        state.kind === 'permission' ||
        state.kind === 'mode' ||
        state.kind === 'plan' ||
        state.kind === 'lang' ||
        state.kind === 'panel' ||
        state.kind === 'channel' ||
        state.kind === 'file-actions'
      ) {
        return { ...state, index: wrapIndex(state.index, action.delta, action.count) };
      }
      if (state.kind === 'history') {
        return { ...state, focus: wrapIndex(state.focus, action.delta, action.count) };
      }
      return state;
    }
    case 'set-index':
      return state.kind === action.kind ? { ...state, index: action.index } : state;
    case 'history-edit':
      return state.kind === 'history'
        ? {
            ...state,
            ...(action.query === undefined ? {} : { query: action.query }),
            ...(action.cursor === undefined ? {} : { cursor: action.cursor }),
            ...(action.focus === undefined ? {} : { focus: action.focus }),
          }
        : state;
    case 'flow-busy':
      return state.kind === 'workspace-flow' ? { ...state, busy: action.busy } : state;
    case 'flow-input':
      return state.kind === 'workspace-flow' ? { ...state, input: action.input } : state;
    case 'flow-input-edit':
      return state.kind === 'workspace-flow' && state.input !== null
        ? { ...state, input: { ...state.input, value: action.value, cursor: action.cursor } }
        : state;
    case 'rewind-busy':
      return state.kind === 'rewind' ? { ...state, busy: action.busy } : state;
    case 'rewind-decision':
      return state.kind === 'rewind'
        ? { ...state, busy: false, confirm: action.confirm, modes: action.modes, modeIndex: 0 }
        : state;
    case 'rewind-back':
      return state.kind === 'rewind' ? { ...state, confirm: null, modes: null } : state;
  }
}

/**
 * `<OverlayAbove>` 包装器是否挂载。挂载是全有或全无的：
 * 渲染器的“被移除绝对定位节点”blit 检测仅在
 * 被移除的子树本身是 `position: absolute` 时才触发（dom.ts
 * collectRemovedRects），因此最后一个面板关闭时整个浮层
 * 必须离开树——见 Chat.tsx 中挂载处的注释。
 *
 * 按类型的数据门禁逐字对应各面板的渲染条件：
 * 异步列表尚未到达（或返回的列表小到无关紧要）的选择器
 * 不绘制任何内容，因此包装器也不应为其挂载。`tips`
 * 返回 true，尽管该面板渲染在提示词槽位而非
 * 浮层内部——这是从布尔时代的聚合逻辑原样保留的
 * （空的绝对定位包装器尺寸为零，不绘制任何内容）。
 */
export function dialogOverlayVisible(
  overlay: ChatOverlay,
  gates: {
    workspaceTargetCount: number;
    effortOptionCount: number;
    presetOptionCount: number;
    panelCount?: number;
  },
): boolean {
  switch (overlay.kind) {
    case 'none':
      return false;
    // 预览绘制自己的绝对定位层；挂载空的
    // 它的 `<OverlayAbove>` 包装只会搅动提示区。
    case 'image-preview':
      return false;
    case 'workspace-picker':
      return gates.workspaceTargetCount > 0;
    case 'effort':
      return gates.effortOptionCount > 1;
    case 'preset':
      return gates.presetOptionCount > 0;
    case 'panel':
      return (gates.panelCount ?? 1) > 0;
    case 'permission':
      return overlay.snapshot.options.length > 0;
    case 'mode':
      return overlay.modes.length > 0;
    default:
      return true;
  }
}
