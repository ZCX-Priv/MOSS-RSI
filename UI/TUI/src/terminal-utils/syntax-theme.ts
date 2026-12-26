// UI/TUI/src/terminal-utils/syntax-theme.ts
import chalk from 'chalk';

import type { Theme } from '../theme';

// --- 语法高亮主题桥接 ----------------------------------------
// 由 SplitDiffView（diff 面板）和 markdown 渲染器（围栏
// 代码块）。两者都提供给 cli-highlight 的 `theme` 选项，使代码颜色来自
// 来自活动的 MOSS 主题，而不是 cli-highlight 自己的稀疏
// 默认调色板。

/** highlight.js token 类 -> 主题语法 token。`default` 捕获
 *  所有未映射的类，使 cli-highlight 自带的黄色绝不会泄漏出来
 *  （issue #250, P2-6）。 */
export const SYNTAX_CLASS_TO_TOKEN: Record<string, string> = {
  keyword: 'syntaxKeyword',
  built_in: 'syntaxKeyword',
  literal: 'syntaxKeyword',
  string: 'syntaxString',
  subst: 'syntaxString',
  quote: 'syntaxString',
  comment: 'syntaxComment',
  number: 'syntaxNumber',
  title: 'syntaxFunction',
  'title.function_': 'syntaxFunction',
  function: 'syntaxFunction',
  'title.class_': 'syntaxType',
  type: 'syntaxType',
  class: 'syntaxType',
  tag: 'syntaxType',
  name: 'syntaxType',
  attr: 'syntaxVariable',
  attribute: 'syntaxVariable',
  variable: 'syntaxVariable',
  'template-variable': 'syntaxVariable',
  params: 'syntaxVariable',
  operator: 'syntaxOperator',
  punctuation: 'syntaxPunctuation',
  meta: 'syntaxPunctuation',
  symbol: 'syntaxConstant',
  regexp: 'syntaxConstant',
  default: 'syntaxVariable',
};

const HEX3_RE = /^#([0-9a-fA-F]{3})$/;
const HEX6_RE = /^#([0-9a-fA-F]{6})(?:[0-9a-fA-F]{2})?$/;
const RGB_RE = /^rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)$/;
const ANSI256_RE = /^ansi256\((\d+)\)$/;
const ANSI_NAME_RE = /^ansi:(\w+)$/;
const IDENTITY_STYLE = (text: string): string => text;
const SYNTAX_CLASS_ENTRIES = Object.entries(SYNTAX_CLASS_TO_TOKEN);

const syntaxThemeCache = new WeakMap<
  Theme,
  { level: number; styles: Record<string, (text: string) => string> }
>();

/** 单个原始主题值的 chalk 样式。接受主题加载器
 *  文档化的所有形式：#rgb、#rrggbb、#rrggbbaa（剥离 alpha）、带或不带空格的
 *  rgb()、ansi256(n)、ansi:name（issue #250，P2-5）。 */
export function chalkFromToken(token: string): (text: string) => string {
  let match = HEX3_RE.exec(token);
  if (match !== null) {
    const hex = match[1]!;
    const r = parseInt(hex[0]! + hex[0]!, 16);
    const g = parseInt(hex[1]! + hex[1]!, 16);
    const b = parseInt(hex[2]! + hex[2]!, 16);
    return chalk.rgb(r, g, b);
  }
  match = HEX6_RE.exec(token);
  if (match !== null) return chalk.hex(`#${match[1]}`);
  match = RGB_RE.exec(token);
  if (match !== null) return chalk.rgb(Number(match[1]), Number(match[2]), Number(match[3]));
  match = ANSI256_RE.exec(token);
  if (match !== null) return chalk.ansi256(Number(match[1]));
  match = ANSI_NAME_RE.exec(token);
  if (match !== null) {
    const name = match[1] === 'blackBright' ? 'gray' : match[1]!;
    const style = (chalk as unknown as Record<string, ((text: string) => string) | undefined>)[
      name
    ];
    if (style !== undefined) return style;
  }
  return IDENTITY_STYLE;
}

/** 从当前活动主题调色板构建 cli-highlight 的 `theme` 选项。
 *  按 Theme 对象标识缓存，并绑定到 `chalk.level`。 */
export function buildSyntaxTheme(theme: Theme): Record<string, (text: string) => string> {
  const level = chalk.level;
  const cached = syntaxThemeCache.get(theme);
  if (cached !== undefined && cached.level === level) {
    return cached.styles;
  }
  const palette = theme as unknown as Record<string, string>;
  const out: Record<string, (text: string) => string> = {};
  const parsedByValue = new Map<string, (text: string) => string>();
  for (let i = 0; i < SYNTAX_CLASS_ENTRIES.length; i++) {
    const [tokenClass, tokenKey] = SYNTAX_CLASS_ENTRIES[i]!;
    const value = palette[tokenKey];
    if (value === undefined) continue;
    let style = parsedByValue.get(value);
    if (style === undefined) {
      style = chalkFromToken(value);
      parsedByValue.set(value, style);
    }
    out[tokenClass] = style;
  }
  syntaxThemeCache.set(theme, { level, styles: out });
  return out;
}
