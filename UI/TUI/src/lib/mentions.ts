// UI/TUI/src/lib/mentions.ts
/** 触发符种类：`/`、`、`、`／` = 命令/技能；`@` = 工作台；`#` = 文件引用。 */
export type MentionTriggerKind = 'command' | 'workspace' | 'file';

export type MentionTriggerChar = '/' | '、' | '／' | '@' | '#';

export interface MentionTrigger {
  /** 触发 token 在输入里的起止（含触发符本身，不含尾部空格）。 */
  readonly start: number;
  readonly end: number;
  /** 触发符之后、光标之前的查询文本。 */
  readonly query: string;
  readonly trigger: MentionTriggerChar;
  readonly kind: MentionTriggerKind;
}

/**
 * 与 WebUI `detectTrigger` 同口径：触发符必须位于输入开头或空白之后
 * （`(^|\s)([\/、／@#])([^\s\/、／@#]*)$` 作用于光标前的文本）。
 */
const TRIGGER_AT_CARET = /(^|\s)([\/、／@#])([^\s\/、／@#]*)$/u;

/** 判断某个触发符对应的菜单种类。 */
function kindOf(trigger: MentionTriggerChar): MentionTriggerKind {
  if (trigger === '@') return 'workspace';
  if (trigger === '#') return 'file';
  return 'command';
}

/**
 * 光标处正在编辑的提及 token（`/`、`、`、`／`、`@`、`#`）。
 *
 * - 触发符在行首或任意空白后都生效（不再只认行首 `/` 与 `@`）。
 * - `end` 向后扫到下一个空白，接受候选时整段替换（光标在 token 中间也能整体替换）。
 * - 已经成形的 `#<...>` 引用不再当触发（避免把路径当查询重新弹菜单）。
 * @param value - 输入框全文。
 * @param cursor - 光标偏移（UTF-16 code unit）。
 * @returns 命中的 token 信息；不在 token 上返回 undefined。
 */
export function detectMentionTrigger(value: string, cursor: number): MentionTrigger | undefined {
  const clamped = Math.max(0, Math.min(cursor, value.length));
  const before = value.slice(0, clamped);
  const match = TRIGGER_AT_CARET.exec(before);
  if (match === null) return undefined;
  const trigger = match[2] as MentionTriggerChar;
  const query = match[3] ?? '';
  const start = clamped - query.length - 1;
  if (start < 0) return undefined;
  let end = clamped;
  while (end < value.length && !/\s/u.test(value[end] ?? '')) end++;
  const kind = kindOf(trigger);
  if (kind === 'file' && query.startsWith('<') && query.includes('>')) return undefined;
  return { start, end, query, trigger, kind };
}
