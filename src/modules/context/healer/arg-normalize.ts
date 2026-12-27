// src/modules/context/healer/arg-normalize.ts
// 工具参数语义归一化（healer 的 schema 校验之前执行）：
// 模型参数常见「近义字段写错 / 枚举动作错位」的确定性修复。
// 只在目标字段缺失/非法时迁移，绝不覆盖已有合法值。

interface NormalizeResult {
  args: unknown;
  /** 已执行的归一化说明（进 healLog） */
  fixes: string[];
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** edit：newText/oldText → newString/oldString（顶层 / edits[] / files[].edits[]） */
function normalizeEdit(args: Record<string, unknown>): string[] {
  const fixes: string[] = [];
  const renameEdit = (edit: unknown, path: string): void => {
    if (!isRecord(edit)) return;
    const newTextPath = path ? `${path}.newText` : 'newText';
    const oldTextPath = path ? `${path}.oldText` : 'oldText';
    if (typeof edit.newString !== 'string' && typeof edit.newText === 'string') {
      edit.newString = edit.newText;
      delete edit.newText;
      fixes.push(`renamed "${newTextPath}" to "newString"`);
    }
    if (typeof edit.oldString !== 'string' && typeof edit.oldText === 'string') {
      edit.oldString = edit.oldText;
      delete edit.oldText;
      fixes.push(`renamed "${oldTextPath}" to "oldString"`);
    }
  };
  renameEdit(args, '');
  if (Array.isArray(args.edits)) {
    args.edits.forEach((e, i) => renameEdit(e, `edits[${i}]`));
  }
  if (Array.isArray(args.files)) {
    args.files.forEach((f, i) => {
      if (!isRecord(f) || !Array.isArray(f.edits)) return;
      f.edits.forEach((e, j) => renameEdit(e, `files[${i}].edits[${j}]`));
    });
  }
  return fixes;
}

/** terminal 合法 action 枚举（与 tool.json 一致） */
const TERMINAL_ACTIONS = new Set(['exec', 'create', 'send', 'read', 'list', 'kill', 'restart']);

/** 判断一个非法 action 值是否更像一条命令（避免把 execute 之类短拼写误当成命令） */
function looksLikeCommand(value: string): boolean {
  return /[\s;|&"'/\\]/.test(value) || value.length > 24;
}

/** terminal：模型把整条命令误写进 action（且未给 command）→ 迁移为 exec + command */
function normalizeTerminal(args: Record<string, unknown>): string[] {
  const action = args.action;
  if (typeof action !== 'string' || TERMINAL_ACTIONS.has(action)) return [];
  if (typeof args.command === 'string' && args.command.trim() !== '') return [];
  if (!looksLikeCommand(action)) return [];
  args.command = action;
  args.action = 'exec';
  return ['moved invalid "action" value into "command" and set action="exec"'];
}

/** browser：reload/back/forward 作为 action → navigate + 对应布尔参数（navigate 原生支持） */
const BROWSER_NAV_ALIASES = new Set(['reload', 'back', 'forward']);

function normalizeBrowser(args: Record<string, unknown>): string[] {
  const action = args.action;
  if (typeof action !== 'string' || !BROWSER_NAV_ALIASES.has(action)) return [];
  if (typeof args[action] !== 'boolean') args[action] = true;
  args.action = 'navigate';
  return [`mapped action="${action}" to action="navigate" with ${action}=true`];
}

/** 工具参数归一化入口：无修复时原样返回 args 引用 */
export function normalizeToolArgs(toolName: string, args: unknown): NormalizeResult {
  if (!isRecord(args)) return { args, fixes: [] };
  let fixes: string[];
  switch (toolName) {
    case 'edit':
      fixes = normalizeEdit(args);
      break;
    case 'terminal':
      fixes = normalizeTerminal(args);
      break;
    case 'browser':
      fixes = normalizeBrowser(args);
      break;
    default:
      return { args, fixes: [] };
  }
  return { args, fixes };
}
