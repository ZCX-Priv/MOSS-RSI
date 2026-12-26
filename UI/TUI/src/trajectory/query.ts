// UI/TUI/src/trajectory/query.ts
/**
 * 轨迹查询——全会话结构化过滤。
 *
 * 官方 Web 轨迹是分页的，其文档明确说明搜索仅覆盖当前加载的窗口。
 * 在终端中整个事件日志已经常驻，因此过滤可以穷尽——而一旦
 * 可以穷尽，纯子串搜索就不再够用。这里改用一个小型字段语言：
 *
 * ```
 *   tool:web_search        名称相等（不区分大小写）
 *   kind:retry             行类型
 *   turn:9                 所属轮次
 *   err:                   仅失败行
 *   run:                   仅仍在运行的行
 *   >10s  <500ms           自身持续时间界限（ms / s / m 后缀）
 *   tok>1k                 token 界限
 *   anything else          在 label、detail 和 outcome 上的自由文本
 * ```
 *
 * 所有条件按 AND 组合。无法解析的词项降级为自由文本而非报错，
 * 因此输入一半的查询在键入时仍能合理缩小范围。
 */

import { burstErrors, burstRunning, previewText } from '../view/trajectory';
import type { TrajNode } from '../view/types';

/** 一个解析后的谓词。 */
type Term =
  | { readonly kind: 'text'; readonly value: string }
  | { readonly kind: 'tool'; readonly value: string }
  | { readonly kind: 'rowKind'; readonly value: string }
  | { readonly kind: 'turn'; readonly value: number }
  | { readonly kind: 'error' }
  | { readonly kind: 'running' }
  | { readonly kind: 'duration'; readonly op: '>' | '<'; readonly ms: number }
  | { readonly kind: 'tokens'; readonly op: '>' | '<'; readonly count: number };

/** 已编译的查询：解析后的词项及其来源原始文本。 */
interface TrajQuery {
  readonly raw: string;
  readonly terms: readonly Term[];
  /** 当查询选中全部（为空或仅空白）时为 true。 */
  readonly empty: boolean;
}

/** 将持续时间字面量（`500ms`、`2s`、`3m`）解析为毫秒。 */
function parseDuration(text: string): number | undefined {
  const match = /^(\d+(?:\.\d+)?)(ms|s|m)?$/.exec(text);
  if (match === null) return undefined;
  const value = Number(match[1]);
  if (!Number.isFinite(value)) return undefined;
  switch (match[2]) {
    case 'm':
      return value * 60_000;
    case 'ms':
      return value;
    // 裸数字表示秒：`>10` 读作十秒，这正是
    // 用户扫描慢调用时意味着。
    default:
      return value * 1000;
  }
}

/** 解析 token 字面量（`1k`、`20000`、`1.5M`）。 */
function parseCount(text: string): number | undefined {
  const match = /^(\d+(?:\.\d+)?)([km])?$/i.exec(text);
  if (match === null) return undefined;
  const value = Number(match[1]);
  if (!Number.isFinite(value)) return undefined;
  const unit = match[2]?.toLowerCase();
  return unit === 'k' ? value * 1000 : unit === 'm' ? value * 1_000_000 : value;
}

/**
 * 编译查询字符串。
 *
 * @param raw - 用户的查询文本。
 * @returns 可由 {@link matchesQuery} 求值的查询。永不抛出。
 */
export function parseQuery(raw: string): TrajQuery {
  const trimmed = raw.trim();
  if (trimmed === '') return { raw, terms: [], empty: true };

  const terms: Term[] = [];
  for (const token of trimmed.split(/\s+/)) {
    const lower = token.toLowerCase();

    if (lower === 'err:' || lower === 'error:') {
      terms.push({ kind: 'error' });
      continue;
    }
    if (lower === 'run:' || lower === 'running:') {
      terms.push({ kind: 'running' });
      continue;
    }

    const tool = /^tool:(.+)$/.exec(lower);
    if (tool !== null) {
      terms.push({ kind: 'tool', value: tool[1]! });
      continue;
    }

    const rowKind = /^kind:(.+)$/.exec(lower);
    if (rowKind !== null) {
      terms.push({ kind: 'rowKind', value: rowKind[1]! });
      continue;
    }

    const turn = /^turn:(\d+)$/.exec(lower);
    if (turn !== null) {
      terms.push({ kind: 'turn', value: Number(turn[1]) });
      continue;
    }

    const tokens = /^tok([<>])(.+)$/.exec(lower);
    if (tokens !== null) {
      const count = parseCount(tokens[2]!);
      if (count !== undefined) {
        terms.push({ kind: 'tokens', op: tokens[1] as '>' | '<', count });
        continue;
      }
    }

    const duration = /^([<>])(.+)$/.exec(lower);
    if (duration !== null) {
      const ms = parseDuration(duration[2]!);
      if (ms !== undefined) {
        terms.push({ kind: 'duration', op: duration[1] as '>' | '<', ms });
        continue;
      }
    }

    // 任何无法识别的——包括输入一半的 `tool:`——都是自由文本。
    terms.push({ kind: 'text', value: lower });
  }
  return { raw, terms, empty: false };
}

/** 归属于某一行的 token 总数。 */
function tokenTotal(node: TrajNode): number {
  const t = node.tokens;
  return t === undefined ? 0 : t.input + t.output + t.think;
}

/**
 * 单行的自由文本搜索堆。
 *
 * 有意设定上限：200 KB 的工具结果不能让每次按键每行都付出全量扫描的代价，
 * 而且超出前几百个字符的匹配本来也不是单行账本能显示的。
 */
function haystack(node: TrajNode): string {
  return `${node.label} ${previewText(node.detail ?? '', 200)} ${previewText(node.outcome ?? '', 200)}`.toLowerCase();
}

/** 用单个词项评估一行。 */
function matchesTerm(node: TrajNode, term: Term): boolean {
  switch (term.kind) {
    case 'text':
      return haystack(node).includes(term.value);
    case 'tool':
      return (
        (node.kind === 'tool' || node.kind === 'subtool') && node.label.toLowerCase() === term.value
      );
    case 'rowKind':
      return (node.kind as string) === term.value;
    case 'turn':
      return node.turn === term.value;
    case 'error':
      return node.status === 'error' || (node.burst !== undefined && burstErrors(node.burst) > 0);
    case 'running':
      return node.status === 'running' || (node.burst !== undefined && burstRunning(node.burst));
    case 'duration': {
      const ms = node.durationMs;
      if (ms === undefined) return false;
      return term.op === '>' ? ms > term.ms : ms < term.ms;
    }
    case 'tokens': {
      const count = tokenTotal(node);
      return term.op === '>' ? count > term.count : count < term.count;
    }
  }
}

/** 当某行满足所有检索词时为 true（空查询匹配一切）。 */
function matchesQuery(node: TrajNode, query: TrajQuery): boolean {
  if (query.empty) return true;
  for (const term of query.terms) if (!matchesTerm(node, term)) return false;
  return true;
}

/**
 * 对账本应用查询。
 *
 * @returns 匹配的行，以及并行的其原始账本索引——
 *   波形带就地高亮匹配项，因此需要这些行在过滤前而非过滤后的位置。
 */
export function applyQuery(
  nodes: readonly TrajNode[],
  query: TrajQuery,
): { rows: TrajNode[]; indexes: number[] } {
  if (query.empty) return { rows: [...nodes], indexes: nodes.map((_, index) => index) };
  const rows: TrajNode[] = [];
  const indexes: number[] = [];
  for (let index = 0; index < nodes.length; index++) {
    const node = nodes[index]!;
    if (matchesQuery(node, query)) {
      rows.push(node);
      indexes.push(index);
    }
  }
  return { rows, indexes };
}
