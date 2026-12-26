// UI/TUI/src/ink/colorize.ts
import chalk from 'chalk';

import type { Color, TextStyles } from './styles';

// 在模块加载时计算一次——终端/tmux 环境不会在会话中途变化。
// 顺序很重要：先提升，这样 tmux 运行时 tmux 钳制可以重新钳制
// 在任一 truecolor 宿主内。导出用于调试——未使用时会被 tree-shake。

/** 颜色应用于单元格的哪个部分：文本还是背景。 */
type ColorType = 'foreground' | 'background';

// 空白容忍度必须保持为 theme-color 校验器的超集
// （`customTheme.isValidThemeColor`，由主题文件和插件共享
// 描述符）：它们接受 `rgb(34 ,48,95)`、`rgb(34,  48, 95)` 和
// `ansi256(  33)`。通过校验但在此处解析失败的值
// 不是可见错误，而是静默无颜色（没有填充的光标、未填充的
// 上下文栏片段），因此两者必须一起移动。
const RGB_REGEX = /^rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)$/;
const ANSI_REGEX = /^ansi256\(\s*(\d+)\s*\)$/;

type StyleFn = (text: string) => string;

// 解析后的 chalk 样式器（#hex、ansi256()、rgb()）的有界缓存，按
// 前景色/背景色，以便查找从不分配复合键字符串。
// 每当 `chalk.level` 变化时立即失效。
const COLOR_CACHE_MAX_ENTRIES = 512;
const fgColorCache = new Map<string, StyleFn>();
const bgColorCache = new Map<string, StyleFn>();
let cachedChalkLevel = chalk.level;

function syncChalkCacheLevel(): void {
  if (chalk.level !== cachedChalkLevel) {
    fgColorCache.clear();
    bgColorCache.clear();
    cachedChalkLevel = chalk.level;
  }
}

function setCachedStyle(cache: Map<string, StyleFn>, color: string, fn: StyleFn): void {
  if (fgColorCache.size + bgColorCache.size >= COLOR_CACHE_MAX_ENTRIES) {
    const target = cache.size > 0 ? cache : cache === fgColorCache ? bgColorCache : fgColorCache;
    const oldest = target.keys().next().value;
    if (oldest !== undefined) target.delete(oldest);
  }
  cache.set(color, fn);
}

function getDynamicStyle(color: string, type: ColorType): StyleFn | undefined {
  syncChalkCacheLevel();
  const cache = type === 'foreground' ? fgColorCache : bgColorCache;
  const cached = cache.get(color);
  if (cached !== undefined) return cached;

  let fn: StyleFn | undefined;
  if (color.startsWith('#')) {
    fn = type === 'foreground' ? chalk.hex(color) : chalk.bgHex(color);
  } else if (color.startsWith('ansi256')) {
    const matches = ANSI_REGEX.exec(color);
    if (!matches) return undefined;
    const value = Number(matches[1]);
    fn = type === 'foreground' ? chalk.ansi256(value) : chalk.bgAnsi256(value);
  } else if (color.startsWith('rgb')) {
    const matches = RGB_REGEX.exec(color);
    if (!matches) return undefined;
    const firstValue = Number(matches[1]);
    const secondValue = Number(matches[2]);
    const thirdValue = Number(matches[3]);
    fn =
      type === 'foreground'
        ? chalk.rgb(firstValue, secondValue, thirdValue)
        : chalk.bgRgb(firstValue, secondValue, thirdValue);
  }
  if (fn !== undefined) {
    setCachedStyle(cache, color, fn);
  }
  return fn;
}

/**
 * 使用 chalk 将原始颜色值应用到字符串。
 * @param str - 要着色的文本。
 * @param color - 原始颜色值（ansi:*、hex、ansi256 或 rgb）；空值或无法解析的值会使 `str` 保持不变。
 * @param type - 颜色应用于前景还是背景。
 * @returns 包裹在 chalk 颜色序列中的 `str`；没有可应用的颜色时返回未改动的 `str`。
 */
export const colorize = (str: string, color: string | undefined, type: ColorType): string => {
  if (!color) {
    return str;
  }

  if (color.startsWith('ansi:')) {
    const value = color.substring('ansi:'.length);
    switch (value) {
      case 'black':
        return type === 'foreground' ? chalk.black(str) : chalk.bgBlack(str);
      case 'red':
        return type === 'foreground' ? chalk.red(str) : chalk.bgRed(str);
      case 'green':
        return type === 'foreground' ? chalk.green(str) : chalk.bgGreen(str);
      case 'yellow':
        return type === 'foreground' ? chalk.yellow(str) : chalk.bgYellow(str);
      case 'blue':
        return type === 'foreground' ? chalk.blue(str) : chalk.bgBlue(str);
      case 'magenta':
        return type === 'foreground' ? chalk.magenta(str) : chalk.bgMagenta(str);
      case 'cyan':
        return type === 'foreground' ? chalk.cyan(str) : chalk.bgCyan(str);
      case 'white':
        return type === 'foreground' ? chalk.white(str) : chalk.bgWhite(str);
      case 'blackBright':
        return type === 'foreground' ? chalk.blackBright(str) : chalk.bgBlackBright(str);
      case 'redBright':
        return type === 'foreground' ? chalk.redBright(str) : chalk.bgRedBright(str);
      case 'greenBright':
        return type === 'foreground' ? chalk.greenBright(str) : chalk.bgGreenBright(str);
      case 'yellowBright':
        return type === 'foreground' ? chalk.yellowBright(str) : chalk.bgYellowBright(str);
      case 'blueBright':
        return type === 'foreground' ? chalk.blueBright(str) : chalk.bgBlueBright(str);
      case 'magentaBright':
        return type === 'foreground' ? chalk.magentaBright(str) : chalk.bgMagentaBright(str);
      case 'cyanBright':
        return type === 'foreground' ? chalk.cyanBright(str) : chalk.bgCyanBright(str);
      case 'whiteBright':
        return type === 'foreground' ? chalk.whiteBright(str) : chalk.bgWhiteBright(str);
    }
  }

  if (color.startsWith('#') || color.startsWith('ansi256') || color.startsWith('rgb')) {
    const fn = getDynamicStyle(color, type);
    return fn !== undefined ? fn(str) : str;
  }

  return str;
};

/**
 * 使用 chalk 将 TextStyles 应用到字符串。
 * 这是解析 ANSI 码的逆过程——我们从结构化样式生成它们。
 * 主题解析发生在组件层，而非此处。
 * @param text - 要设置样式的文本。
 * @param styles - 要应用的结构化样式。
 * @returns 为启用的样式包裹在 chalk 序列中的 `text`。
 */
export function applyTextStyles(text: string, styles: TextStyles): string {
  let result = text;

  // 按所需嵌套的逆序应用样式。
  // chalk 包裹文本，因此后续调用成为外层包装。
  // 期望顺序（从最外层到最内层）：
  //   背景 > 前景 > 文本修饰符
  // 因此我们按此顺序应用：先文本修饰符，然后前景色，最后背景色。

  if (styles.inverse) {
    result = chalk.inverse(result);
  }

  if (styles.strikethrough) {
    result = chalk.strikethrough(result);
  }

  if (styles.underline) {
    result = chalk.underline(result);
  }

  if (styles.italic) {
    result = chalk.italic(result);
  }

  if (styles.bold) {
    result = chalk.bold(result);
  }

  if (styles.dim) {
    result = chalk.dim(result);
  }

  if (styles.color) {
    // 颜色现在始终是原始颜色值（主题解析发生在组件层）
    result = colorize(result, styles.color, 'foreground');
  }

  if (styles.backgroundColor) {
    // backgroundColor 现在始终是原始颜色值
    result = colorize(result, styles.backgroundColor, 'background');
  }

  return result;
}

/**
 * 将原始颜色值应用到文本。
 * 主题解析应在组件层完成，而不是这里。
 * @param text - 要着色的文本。
 * @param color - 原始前景色值；undefined 或空字符串使 `text` 保持不变。
 * @returns 用前景色序列包裹的 `text`。
 */
export function applyColor(text: string, color: Color | undefined): string {
  if (!color) {
    return text;
  }
  return colorize(text, color, 'foreground');
}

/**
 * 用于拆分 chalk 开/闭配对的标记。没有 SGR 序列包含 NUL，
 * 因此其之前的内容就是开启码。
 */
const SGR_OPEN_MARKER = '\u0000';

/**
 * 原始背景色的起始 SGR 序列——无文本，无重置。
 *
 * SixelGraphicsManager 需要它来给 Erase-Character 提供放置位置的表面色作为填充：
 * 被擦除的单元在单元模型中保留“仅背景”样式，因此用终端默认色填充它们
 * 会留下黑色补丁。
 * @param color - 原始背景色值；undefined 或空产生 ''。
 * @returns 起始 SGR 序列，无颜色适用时为 ''。
 */
export function backgroundOpenCode(color: Color | undefined): string {
  if (!color) return '';
  const styled = colorize(SGR_OPEN_MARKER, color, 'background');
  const end = styled.indexOf(SGR_OPEN_MARKER);
  return end <= 0 ? '' : styled.slice(0, end);
}

/**
 * 原始前景色的起始 SGR，不含文本或重置。
 * @param color - 原始颜色；缺失或禁用的颜色产生空字符串。
 * @returns 感知能力的前景起始序列。
 */
export function foregroundOpenCode(color: Color | undefined): string {
  if (!color) return '';
  const styled = colorize(SGR_OPEN_MARKER, color, 'foreground');
  const end = styled.indexOf(SGR_OPEN_MARKER);
  return end <= 0 ? '' : styled.slice(0, end);
}
