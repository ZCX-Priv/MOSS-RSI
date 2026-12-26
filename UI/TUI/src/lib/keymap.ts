// UI/TUI/src/lib/keymap.ts
/**
 * 内置键盘快捷键 keymap：共享的组合键语法、动作注册表，以及
 * `/settings` 定制背后的实时覆盖缓存。
 *
 * 输入栈中的职责划分：
 * - `view/shortcuts.ts` 拥有*插件*注册表（`ctx.tuiShortcuts`），
 *   并从本模块重新导出语法，使两侧解析完全一致。
 * - 本模块拥有 TUI 自身绑定的内容：一组固定的命名动作
 *   （paste、history、editor、……），其组合键按
 *   settings.yaml 用户层 > 配置文件 `shortcuts` > 注册表默认值解析。
 * `Chat.tsx` / `PromptInput.tsx` 通过 {@link actionMatches} 将按键与
 * *生效*组合键匹配——绝不与硬编码字符串匹配。
 *
 * macOS 修饰键别名与 `isMod` 一致：用 `ctrl` 拼写的组合键在 mac 上也匹配
 * Cmd（`super`），因此 `ctrl+v` 在各处都保持“使用平台主修饰键粘贴”的含义。
 * `alt` 始终表示 ink 的 `meta` 标志。Shift 必须精确匹配（ctrl+shift+v 是
 * 终端的原生粘贴，绝不是应用的剪贴板读取）。
 */

import { isMac } from './modifiers';

/** 匹配器读取的 ink Key 标志的最小结构形状。 */
export interface ComboKeyFlags {
  ctrl?: boolean;
  meta?: boolean;
  super?: boolean;
  shift?: boolean;
  return?: boolean;
  escape?: boolean;
  tab?: boolean;
  backspace?: boolean;
  delete?: boolean;
  upArrow?: boolean;
  downArrow?: boolean;
  leftArrow?: boolean;
  rightArrow?: boolean;
  home?: boolean;
  end?: boolean;
  pageUp?: boolean;
  pageDown?: boolean;
}

/** 解析后的 `ctrl+shift+p` 风格组合键。 */
interface ParsedCombo {
  readonly raw: string;
  readonly ctrl: boolean;
  readonly meta: boolean;
  readonly shift: boolean;
  /** Key 对象上的命名键标志；字符键则为 undefined。 */
  readonly named?: keyof ComboKeyFlags;
  /** 与 ink `input` 字符串匹配的字符（已小写化）。 */
  readonly char?: string;
}

const NAMED_KEYS: Record<string, keyof ComboKeyFlags> = {
  enter: 'return',
  return: 'return',
  esc: 'escape',
  escape: 'escape',
  tab: 'tab',
  backspace: 'backspace',
  delete: 'delete',
  up: 'upArrow',
  down: 'downArrow',
  left: 'leftArrow',
  right: 'rightArrow',
  home: 'home',
  end: 'end',
  pageup: 'pageUp',
  pagedown: 'pageDown',
};

/**
 * 解析 `ctrl+shift+p` 风格的组合键。任何格式错误或
 * 不允许的内容返回 undefined（无 ctrl/alt 修饰键、未知键名、escape
 * 组合键——与插件快捷键注册表执行的语法相同）。
 */
function parseCombo(raw: string): ParsedCombo | undefined {
  const parts = String(raw ?? '')
    .toLowerCase()
    .split('+')
    .map((part) => part.trim())
    .filter((part) => part !== '');
  if (parts.length === 0) return undefined;
  let ctrl = false;
  let meta = false;
  let shift = false;
  let named: keyof ComboKeyFlags | undefined;
  let char: string | undefined;
  for (const part of parts) {
    if (part === 'ctrl' || part === 'control') {
      if (ctrl) return undefined;
      ctrl = true;
    } else if (part === 'alt' || part === 'meta' || part === 'option') {
      if (meta) return undefined;
      meta = true;
    } else if (part === 'shift') {
      if (shift) return undefined;
      shift = true;
    } else if (part === 'space') {
      if (char !== undefined || named !== undefined) return undefined;
      char = ' ';
    } else if (part in NAMED_KEYS) {
      if (char !== undefined || named !== undefined) return undefined;
      named = NAMED_KEYS[part];
    } else if ([...part].length === 1) {
      if (char !== undefined || named !== undefined) return undefined;
      char = part;
    } else {
      return undefined;
    }
  }
  if (char === undefined && named === undefined) return undefined;
  // 裸键用于输入/导航；修饰键才构成快捷键。
  if (!ctrl && !meta) return undefined;
  // Escape 完全由 TUI 拥有（每个 Escape 到达时都设置了 meta
  // 输入层），因此 escape 组合永远不可能无歧义。
  if (named === 'escape') return undefined;
  return {
    raw: parts.join('+'),
    ctrl,
    meta,
    shift,
    ...(named === undefined ? {} : { named }),
    ...(char === undefined ? {} : { char }),
  };
}

/** 去重/保留检查的规范形式：修饰键排序，键名最后。 */
function canonicalCombo(combo: ParsedCombo): string {
  const mods = [combo.ctrl ? 'ctrl' : '', combo.meta ? 'alt' : '', combo.shift ? 'shift' : '']
    .filter((part) => part !== '')
    .sort();
  return [...mods, combo.named === undefined ? (combo.char ?? '') : String(combo.named)].join('+');
}

/** 规范化用户书写的组合键字符串（`ctrl+c`）；无法解析的输入
 *  按原样小写返回，使保留集合仍能携带语法
 *  本身拒绝的条目（裸 escape、tab 等）。 */
function canonicalComboString(raw: string): string {
  const combo = parseCombo(raw);
  return combo === undefined ? String(raw ?? '').toLowerCase() : canonicalCombo(combo);
}

/**
 * 内置匹配器，带平台主修饰键别名：在 macOS 上 `ctrl` 组合键同时接受 Cmd（`super`）
 * （isMod 语义），`alt` 映射到 ink 的 `meta` 标志。Shift 保持精确匹配——ctrl+shift+v
 * 必须始终表示终端原生粘贴，绝不能表示应用的剪贴板读取。
 *
 * `exactPrimary` 动作选择退出 ctrl↔Cmd 别名：词级草稿撤销不得在 Cmd+Z 上触发，
 * macOS 将该组合留给自身惯例。`platformAlias` 可注入，以便 Linux CI 能断言
 * 两种极性（`super+v` 仍然粘贴，`super+z` 永不撤销）。
 */
function comboMatchesBuiltin(
  combo: ParsedCombo,
  input: string,
  key: ComboKeyFlags,
  exactPrimary = false,
  platformAlias: boolean = isMac,
): boolean {
  const alias = platformAlias && !exactPrimary;
  const primary = key.ctrl === true || (alias && key.super === true);
  if (combo.ctrl !== primary) return false;
  if (Boolean(key.meta) !== combo.meta) return false;
  if (Boolean(key.shift) !== combo.shift) return false;
  if (combo.named !== undefined) {
    return key[combo.named] === true;
  }
  if (combo.char === undefined) return false;
  return input.toLowerCase() === combo.char;
}

/** 每个可自定义内置操作的标识符。 */
export type ShortcutActionId =
  | 'paste'
  | 'history'
  | 'editor'
  | 'transcript'
  | 'trajectory'
  | 'dashboard'
  | 'contextPanel'
  | 'showAll'
  | 'questionFold'
  | 'questionDetailUp'
  | 'questionDetailDown'
  | 'redraw'
  | 'todoFold'
  | 'expandEditor'
  | 'undo'
  | 'sidePanel'
  | 'sidePanelZoom';

interface ShortcutActionSpec {
  readonly id: ShortcutActionId;
  /** 默认组合；第一个条目是规范显示形式。 */
  readonly defaults: readonly string[];
  /**
   * 为此操作退出 macOS ctrl↔Cmd 别名：此时组合键需要
   * 真正的 ctrl 标志。草稿撤销使用它，使 Cmd+Z 保持
   * macOS 其余部分赋予它的含义。
   */
  readonly exactPrimary?: boolean;
}

/**
 * 注册表。默认值编码了当前硬编码的绑定——`paste` 还带有 `alt+v` 别名，
 * 用于那些在应用看到字节之前就拦截 Ctrl+V 的终端（某些终端/输入法
 * 将 Ctrl+V 保留给自身粘贴，在原始模式下从不转发）。
 */
export const SHORTCUT_ACTIONS: readonly ShortcutActionSpec[] = [
  { id: 'paste', defaults: ['ctrl+v', 'alt+v'] },
  { id: 'history', defaults: ['ctrl+r'] },
  { id: 'editor', defaults: ['ctrl+g'] },
  { id: 'transcript', defaults: ['ctrl+o'] },
  { id: 'trajectory', defaults: ['ctrl+t'] },
  { id: 'dashboard', defaults: ['ctrl+a'] },
  { id: 'contextPanel', defaults: ['ctrl+p'] },
  { id: 'showAll', defaults: ['ctrl+e'] },
  { id: 'redraw', defaults: ['ctrl+l'] },
  { id: 'todoFold', defaults: ['ctrl+q'] },
  { id: 'questionFold', defaults: ['ctrl+k'] },
  { id: 'questionDetailUp', defaults: ['alt+up'] },
  { id: 'questionDetailDown', defaults: ['alt+down'] },
  { id: 'expandEditor', defaults: ['ctrl+shift+e'] },
  // 提示草稿的词级撤销。`exactPrimary` 让 Cmd+Z 不
  // 它在 macOS 上；该组合键仍可像其他键一样通过 /settings 重新映射。
  { id: 'undo', defaults: ['ctrl+z'], exactPrimary: true },
  // 侧栏三态开关：关闭 → 打开并聚焦右栏 → 焦点回 Chat → 关闭（VS Code 同
  // 键位；tmux 用户的前缀会吞掉 Ctrl+B，可在 /settings → Shortcuts 重映射）。
  { id: 'sidePanel', defaults: ['ctrl+b'] },
  { id: 'sidePanelZoom', defaults: ['alt+z'] },
];

/** 拒绝 macOS ctrl↔Cmd 别名的动作（见 `exactPrimary`）。 */
const EXACT_PRIMARY_ACTIONS: ReadonlySet<ShortcutActionId> = new Set(
  SHORTCUT_ACTIONS.filter((action) => action.exactPrimary === true).map((action) => action.id),
);

const DEFAULT_COMBO_MAP: ReadonlyMap<ShortcutActionId, readonly ParsedCombo[]> = new Map(
  SHORTCUT_ACTIONS.map((action) => [
    action.id,
    action.defaults.map(parseCombo).filter((combo): combo is ParsedCombo => combo !== undefined),
  ]),
);

/** 实时覆盖（设置用户层 + 配置文件，由 plugin.ts 合并）。 */
let overrideMap: ReadonlyMap<ShortcutActionId, readonly ParsedCombo[]> = new Map();

/** 单个操作的有效组合（覆盖优先于默认）。 */
function effectiveCombos(action: ShortcutActionId): readonly ParsedCombo[] {
  return overrideMap.get(action) ?? DEFAULT_COMBO_MAP.get(action) ?? [];
}

/** 第一个生效的组合键，小写（'ctrl+o'）：内联提示形式，使
 *  提示跟随重新映射（#1028）。 */
export function primaryComboString(action: ShortcutActionId): string {
  return effectiveCombos(action)[0]?.raw ?? '';
}

/** 修饰键 token → 显示标签（'ctrl' → 'Ctrl'）。 */
const COMBO_MODIFIER_LABELS: Readonly<Record<string, string>> = {
  ctrl: 'Ctrl',
  shift: 'Shift',
  alt: 'Alt',
  meta: 'Meta',
  super: 'Super',
};

/** 显示大小写形式的一个组合键（'ctrl+k' → 'Ctrl+K'）。 */
export function comboDisplay(raw: string): string {
  return raw
    .split('+')
    .map((token) => {
      const lower = token.toLowerCase();
      const mod = COMBO_MODIFIER_LABELS[lower];
      if (mod !== undefined) return mod;
      return token.length === 1 ? token.toUpperCase() : token[0].toUpperCase() + token.slice(1);
    })
    .join('+');
}

/** 以显示字符串表示的有效组合键（'Ctrl+K, Alt+V'）。 */
export function effectiveComboDisplay(action: ShortcutActionId): string {
  return effectiveCombos(action)
    .map((combo) => comboDisplay(combo.raw))
    .join(', ');
}

/** 将按键与动作的有效组合键进行匹配（包含平台别名，
 *  减去通过 `exactPrimary` 选择退出的动作）。这是
 *  Chat/PromptInput 唯一需要的调用点。`platformAlias` 是测试
 *  接缝：Linux CI 传入 `true` 以断言 macOS 极性。 */
export function actionMatches(
  action: ShortcutActionId,
  input: string,
  key: ComboKeyFlags,
  platformAlias: boolean = isMac,
): boolean {
  const combos = effectiveCombos(action);
  const exactPrimary = EXACT_PRIMARY_ACTIONS.has(action);
  for (let index = 0; index < combos.length; index += 1) {
    if (comboMatchesBuiltin(combos[index]!, input, key, exactPrimary, platformAlias)) return true;
  }
  return false;
}

/**
 * TUI 绑定但用户不可重新映射的规范组合键——中断/退出、
 * readline 风格编辑键、换行变体，以及插件绝不能遮蔽的导航
 * 键。可自定义的动作组合键（参见
 * {@link SHORTCUT_ACTIONS}）会在同时查询两者的所有位置动态加入
 * 此集合。组合键语法本身拒绝的条目（裸 escape、tab、
 * shift+tab）会原样保留，供小写回退规范化使用。
 */
const FIXED_RESERVED_COMBOS: readonly string[] = [
  'ctrl+c', // 中断 / 清除
  'ctrl+d', // 空输入时退出
  'ctrl+e', // 编辑器行尾（也是 showAll 操作的默认值）
  'ctrl+a', // 编辑器行首（也是仪表盘操作的默认值）
  'ctrl+u', // 删除整行
  'ctrl+k', // 删除至末尾
  'ctrl+w', // 删除词
  'alt+backspace', // 删除词（Option 作为 Meta / 扩展按键报告）
  'ctrl+j', // 换行回退（旧式 LF / 扩展按键报告）
  'ctrl+left', // 词跳转
  'ctrl+right', // 词跳转
  'alt+left', // 词跳转
  'alt+right', // 词跳转
  'ctrl+return', // 换行（多行输入）
  'ctrl+shift+return', // shift+Enter 换行（CSI 13;6u）—— 相同的编辑器绑定
  'alt+return', // 不支持 shift 报告的终端上的换行回退
  'alt+up', // 将最后一条待处理消息拉回以编辑
  'escape', // 选择器 / 中断 / 回退双击
  'tab', // 命令补全
  'shift+tab', // session-mode cycle
];

const FIXED_RESERVED_CANONICAL = new Set(FIXED_RESERVED_COMBOS.map(canonicalComboString));
