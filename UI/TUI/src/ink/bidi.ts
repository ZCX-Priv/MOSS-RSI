// UI/TUI/src/ink/bidi.ts
/**
 * 用于终端渲染的双向文本重排序。
 *
 * Windows 上的终端未实现 Unicode 双向算法，
 * 因此 RTL 文本（希伯来语、阿拉伯语等）会显示为反向。本模块
 * 应用双向算法，在 Ink 的 LTR 单元格放置循环之前，
 * 将 ClusteredChar 数组从逻辑顺序重排为视觉顺序。
 *
 * 在 macOS 终端（Terminal.app、iTerm2）上，双向文本原生可用。
 * Windows Terminal（包括 WSL）未实现双向文本
 * （https://github.com/microsoft/terminal/issues/538）。
 *
 * 检测方式：Windows Terminal 会设置 WT_SESSION；原生 Windows cmd/conhost
 * 同样缺少双向文本支持。当运行在 Windows 上或
 * Windows Terminal 内时（涵盖 WSL），我们启用双向重排序。
 */
import bidiFactory from 'bidi-js';

type ClusteredChar = {
  value: string;
  width: number;
  styleId: number;
  hyperlink: string | undefined;
};

let bidiInstance: ReturnType<typeof bidiFactory> | undefined;
let needsSoftwareBidi: boolean | undefined;

function needsBidi(): boolean {
  if (needsSoftwareBidi === undefined) {
    needsSoftwareBidi =
      process.platform === 'win32' ||
      typeof process.env['WT_SESSION'] === 'string' || // Windows Terminal 中的 WSL
      process.env['TERM_PROGRAM'] === 'vscode'; // VS Code 集成终端（xterm.js）
  }
  return needsSoftwareBidi;
}

function getBidi() {
  if (!bidiInstance) {
    bidiInstance = bidiFactory();
  }
  return bidiInstance;
}

/**
 * 使用 Unicode 双向算法将 ClusteredChars 数组从逻辑顺序
 * 重排为视觉顺序。在缺乏原生双向支持的终端上
 * 生效（Windows Terminal、conhost、WSL）。
 *
 * 在支持双向的终端上返回同一数组（空操作）。
 * @param characters - 逻辑顺序的聚簇字符。
 * @returns 视觉顺序的字符；不需要重排时返回同一数组。
 */
export function reorderBidi(characters: ClusteredChar[]): ClusteredChar[] {
  if (!needsBidi() || characters.length === 0) {
    return characters;
  }

  // 从聚簇字符构建普通字符串以运行 bidi
  const plainText = characters.map((c) => c.value).join('');

  // 检查是否存在任何 RTL 字符 — 纯 LTR 则跳过 bidi
  if (!hasRTLCharacters(plainText)) {
    return characters;
  }

  const bidi = getBidi();
  const { levels } = bidi.getEmbeddingLevels(plainText, 'auto');

  // 将双向级别映射回 ClusteredChar 索引。
  // 每个 ClusteredChar 在拼接字符串中可能是多个代码单元。
  const charLevels: number[] = [];
  let offset = 0;
  for (let i = 0; i < characters.length; i++) {
    charLevels.push(levels[offset]!);
    offset += characters[i]!.value.length;
  }

  // 从 bidi-js 获取重排序段，但我们需要在……层面工作
  // ClusteredChar 级别，而不是字符串级别。我们将实现
  // 标准 bidi 重排：找到最大级别，然后对每个级别
  // 从 max 递减到 1，反转所有 >= 该级别的连续运行。
  const reordered = [...characters];
  const maxLevel = Math.max(...charLevels);

  for (let level = maxLevel; level >= 1; level--) {
    let i = 0;
    while (i < reordered.length) {
      if (charLevels[i]! >= level) {
        // 查找此段的结尾
        let j = i + 1;
        while (j < reordered.length && charLevels[j]! >= level) {
          j++;
        }
        // 在两个数组中反转该段
        reverseRange(reordered, i, j - 1);
        reverseRangeNumbers(charLevels, i, j - 1);
        i = j;
      } else {
        i++;
      }
    }
  }

  return reordered;
}

function reverseRange<T>(arr: T[], start: number, end: number): void {
  while (start < end) {
    const temp = arr[start]!;
    arr[start] = arr[end]!;
    arr[end] = temp;
    start++;
    end--;
  }
}

function reverseRangeNumbers(arr: number[], start: number, end: number): void {
  while (start < end) {
    const temp = arr[start]!;
    arr[start] = arr[end]!;
    arr[end] = temp;
    start++;
    end--;
  }
}

/**
 * 快速检查 RTL 字符（希伯来文、阿拉伯文及相关文字）。
 * 避免对纯 LTR 文本运行完整 bidi 算法。
 */
function hasRTLCharacters(text: string): boolean {
  // 希伯来语：U+0590-U+05FF, U+FB1D-U+FB4F
  // 阿拉伯文：U+0600-U+06FF、U+0750-U+077F、U+08A0-U+08FF、U+FB50-U+FDFF、U+FE70-U+FEFF
  // 塔纳文：U+0780-U+07BF
  // 叙利亚文：U+0700-U+074F
  return /[\u0590-\u05FF\uFB1D-\uFB4F\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF\u0780-\u07BF\u0700-\u074F]/u.test(
    text,
  );
}
