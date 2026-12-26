// UI/TUI/src/components/MossMark.tsx
// MOSS 像素图标：以 UI/WebUI/public/MOSS.png 为原型手绘的字符像素画。
//
// 造型：左右各一片蓝色机翼（M 形回路）+ 中央红色虹膜。
// 每个像素渲染为两个半角块（`██`），保持终端里的近正方形比例；
// 提供深色 / 浅色两套调色板，跟随主题明暗自适应。
import React from 'react';

import { foregroundOpenCode } from '../ink/colorize';
import type { Color } from '../ink/styles';
import { getTheme, isLightThemeActive } from '../theme';
import { Box, Text } from '../ui';
import { useTheme } from './design-system/ThemeProvider';

/** 深色终端调色板：亮蓝机翼 + 红瞳。 */
const DARK_PALETTE: Readonly<Record<string, string>> = {
  B: '#2F5BD0',
  L: '#8FB4FF',
  W: '#EDEDED',
  R: '#D64541',
  D: '#2A0A08',
  H: '#FFFFFF',
};

/** 浅色终端调色板：深一档的蓝，保持对比度。 */
const LIGHT_PALETTE: Readonly<Record<string, string>> = {
  B: '#1E3C8C',
  L: '#4A7BE8',
  W: '#3A3F4A',
  R: '#B5382F',
  D: '#1A0605',
  H: '#FFFFFF',
};

/** 14 行 × 16 列：机翼 + 虹膜。字符含义见调色板键。 */
const SPRITE: readonly string[] = [
  '                ',
  '  BB        BB  ',
  ' BLLB      BLLB ',
  ' BLB   WW   BLB ',
  ' BLB  WWWW  BLB ',
  ' BLB  WRRW  BLB ',
  ' BLB  RDRR  BLB ',
  ' BLB  WRRW  BLB ',
  ' BLB  WWWW  BLB ',
  ' BLB   WW   BLB ',
  ' BLLB      BLLB ',
  '  BB        BB  ',
  '   B        B   ',
  '                ',
];

const RESET = '\x1b[39m';

/** 一行像素 → 同色连续段（减少 ANSI 切换）。 */
function runsOf(row: string): { char: string; count: number }[] {
  const runs: { char: string; count: number }[] = [];
  for (const char of row) {
    const last = runs[runs.length - 1];
    if (last !== undefined && last.char === char) last.count++;
    else runs.push({ char, count: 1 });
  }
  return runs;
}

/** 一行像素 → 带 ANSI 前景色的字符串。 */
function rowToAnsi(row: string, palette: Readonly<Record<string, string>>, scale: number): string {
  const cell = '██'.repeat(scale);
  let out = '';
  for (const run of runsOf(row)) {
    const color = palette[run.char];
    if (color === undefined) {
      out += '  '.repeat(run.count * scale);
      continue;
    }
    out += `${foregroundOpenCode(color as unknown as Parameters<typeof foregroundOpenCode>[0])}${cell.repeat(run.count)}${RESET}`;
  }
  return out;
}

/** MOSS 像素图标。 */
export function MossMark({
  scale = 1,
  light,
}: {
  /** 每个像素渲染的字符宽度倍数（默认 1 = 两个半角块）。 */
  readonly scale?: number;
  /** 强制使用浅色调色板（默认跟随主题）。 */
  readonly light?: boolean;
}): React.ReactElement {
  const [themeName] = useTheme();
  const theme = getTheme(themeName);
  void theme;
  const palette = light === true ? LIGHT_PALETTE : DARK_PALETTE;
  return (
    <Box flexDirection="column">
      {SPRITE.map((row, index) => (
        <Text key={index}>{rowToAnsi(row, palette, scale)}</Text>
      ))}
    </Box>
  );
}

/** 迷你图标的一段同样式字符：合并相邻同色格以减少渲染节点。 */
interface MiniMarkRun {
  readonly glyph: string;
  readonly fg?: string;
  readonly bg?: string;
}

/** 两行像素压成一行半高块的一行（16 列）。空白用空格，不设前景/背景。 */
function miniRowRuns(
  top: string,
  bottom: string,
  palette: Readonly<Record<string, string>>,
): MiniMarkRun[] {
  const runs: MiniMarkRun[] = [];
  const append = (glyph: string, fg: string | undefined, bg: string | undefined): void => {
    const last = runs[runs.length - 1];
    if (last !== undefined && last.glyph === glyph && last.fg === fg && last.bg === bg) {
      runs[runs.length - 1] = { glyph: last.glyph + glyph, fg: last.fg, bg: last.bg };
      return;
    }
    runs.push({ glyph, fg, bg });
  };
  for (let col = 0; col < 16; col += 1) {
    const topColor = palette[top[col] ?? ' '];
    const bottomColor = palette[bottom[col] ?? ' '];
    if (topColor === undefined && bottomColor === undefined) {
      append(' ', undefined, undefined);
    } else if (topColor !== undefined && bottomColor === undefined) {
      append('▀', topColor, undefined);
    } else if (topColor === undefined && bottomColor !== undefined) {
      append('▄', bottomColor, undefined);
    } else if (topColor === bottomColor) {
      append('█', topColor, undefined);
    } else {
      // 同一格上下两半颜色不同：▀ 的前景画上半，背景画下半。
      append('▀', topColor, bottomColor);
    }
  }
  return runs;
}

/**
 * 迷你像素标：把 14 行 SPRITE 两行合一行，输出 16 列 × 7 行的半高块图标。
 *
 * 与完整 MossMark 的 32×14 相比高度减半，用于欢迎页英雄区；像素配对保留
 * 机翼与红瞳的上下双色（同一单元格同时用前景/背景色）。
 */
export function MossMarkMini({
  light,
}: {
  /** 强制使用浅色调色板（默认跟随当前主题明暗）。 */
  readonly light?: boolean;
} = {}): React.ReactElement {
  const [themeName] = useTheme();
  const useLight = light ?? isLightThemeActive(themeName);
  const palette = useLight ? LIGHT_PALETTE : DARK_PALETTE;
  const rows: ReadonlyArray<readonly MiniMarkRun[]> = Array.from({ length: 7 }, (_, rowIndex) => {
    const top = SPRITE[rowIndex * 2] ?? '';
    const bottom = SPRITE[rowIndex * 2 + 1] ?? '';
    return miniRowRuns(top, bottom, palette);
  });
  return (
    <Box flexDirection="column">
      {rows.map((runs, rowIndex) => (
        <Text key={rowIndex}>
          {runs.map((run, runIndex) => (
            <Text
              key={runIndex}
              color={run.fg as Color | undefined}
              backgroundColor={run.bg as Color | undefined}
            >
              {run.glyph}
            </Text>
          ))}
        </Text>
      ))}
    </Box>
  );
}

/** 窄终端降级：单行文字标记。 */
export function MossMarkCompact(): React.ReactElement {
  const [themeName] = useTheme();
  const theme = getTheme(themeName);
  return (
    <Text>
      {foregroundOpenCode(theme.accent as unknown as Parameters<typeof foregroundOpenCode>[0])}
      {'o '}
      {RESET}
      <Text bold>MOSS</Text>
    </Text>
  );
}
