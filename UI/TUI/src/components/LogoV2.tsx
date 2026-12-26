// UI/TUI/src/components/LogoV2.tsx
// MOSS 开屏词标：像素图标 + 点阵大字 + 模型/目录信息行，
// 保留「图标 + 大字 + 信息行」的排版语言与窄终端回退阶梯。
import React from 'react';

import { type Brand, BRAND_SPLASH_WORDS } from '../branding';
import { foregroundOpenCode } from '../ink/colorize';
import { getTheme } from '../theme';
import { Box, Text, useTerminalSize } from '../ui';
import { bigTextWidth, renderBigText, type Rgb } from './bigfont';
import { useTheme } from './design-system/ThemeProvider';
import { MossMark, MossMarkCompact, MossMarkMini } from './MossMark';
import { parseRGB } from './spinner/spinner-utils';
import { resolveSplashTitleFont, splashFontById } from './splash-fonts';

/** 图标与文字列的间距。 */
const COLUMN_GAP = 3;
/** 像素图标画出来的列数（SPRITE 每行 16 格，每格两个半角块）。 */
const MARK_WIDTH = 32;
/** 低于该宽度连大字都放不下，退化为纯文本标题。 */
const PLAIN_WIDTH = 24;

/** 开屏词标 props。 */
interface LogoV2Props {
  readonly model?: string;
  readonly effort?: string;
  readonly cwd?: string;
  readonly fontId?: string;
  readonly brand?: Brand | string;
  readonly align?: 'left' | 'center';
  readonly chrome?: 'full' | 'minimal';
  readonly arrangement?: 'row' | 'column';
  /** 使用 16×7 半高块迷你图标（欢迎页英雄区），默认完整 32×14 图标。 */
  readonly mini?: boolean;
}

/** 单色兜底（主题色解析失败时）。 */
const FALLBACK: Rgb = { r: 74, g: 123, b: 232 };

/** MOSS 开屏词标。 */
export function LogoV2({
  model = '',
  effort,
  cwd = '',
  fontId,
  brand = 'moss',
  alignment,
  align = 'center',
  chrome = 'full',
  arrangement = 'row',
  mini = false,
}: LogoV2Props & { readonly alignment?: 'left' | 'center' }): React.ReactElement {
  const [themeName] = useTheme();
  const theme = getTheme(themeName);
  const { columns } = useTerminalSize();
  const brandKey: Brand = brand === 'moss' ? 'moss' : 'moss';
  const words = BRAND_SPLASH_WORDS[brandKey];
  const font = resolveSplashTitleFont(splashFontById(fontId ?? 'bold'));
  const from = parseRGB(theme.accent) ?? FALLBACK;
  const to = parseRGB(theme.accentShimmer) ?? from;
  const flash = parseRGB(theme.text) ?? to;
  const titleLines =
    columns >= PLAIN_WIDTH ? renderBigText(font, words.top, 0, from, to, flash, 60, 1, 0) : [];
  const textAlign = align === 'center' || alignment === 'center' ? 'center' : 'left';
  const showInfo = chrome !== 'minimal';
  // 词标布局的两个独立判据（列数都是终端内容区列数）：
  //  - markFits：像素图标 MARK_WIDTH 列放不放得下，放不下退化成单行标记；
  //  - rowFits：图标 + 列间距 + 大字宽度放不放得下，放不下改成上下排。
  // 以前只有「columns < 46」一个判据，但 row 实际要 ≈70 列——46~70 列区间
  // 会强行 row，整块横向溢出被终端左右裁掉（真机截图只剩左边缘碎片）。
  const markWidth = mini ? 16 : MARK_WIDTH;
  const markFits = columns >= markWidth;
  const titleWidth = titleLines.length > 0 ? bigTextWidth(font, words.top, 1) : words.plain.length;
  const rowFits = markFits && columns >= markWidth + COLUMN_GAP + titleWidth;
  const stacked = arrangement === 'column' || !rowFits;

  const infoRows = showInfo
    ? [
        [model === '' ? 'MOSS' : model, effort]
          .filter((part) => part !== undefined && part !== '')
          .join(' | '),
        cwd,
      ].filter((line) => line !== '')
    : [];

  const title = (
    <Box flexDirection="column" alignItems={textAlign === 'center' ? 'center' : 'flex-start'}>
      {titleLines.length > 0 ? (
        titleLines.map((line, index) => (
          <Text key={index} wrap="truncate-end">
            {line.replace(/\s+$/u, '')}
          </Text>
        ))
      ) : (
        <Text
          bold
        >{`${foregroundOpenCode(theme.accent as unknown as Parameters<typeof foregroundOpenCode>[0])}MOSS\x1b[39m`}</Text>
      )}
      {showInfo && (
        <Box
          marginTop={1}
          flexDirection="column"
          alignItems={textAlign === 'center' ? 'center' : 'flex-start'}
        >
          {infoRows.map((line, index) => (
            <Text key={index} color={index === 0 ? 'inactiveShimmer' : 'inactive'} wrap="truncate">
              {line}
            </Text>
          ))}
        </Box>
      )}
    </Box>
  );

  return (
    <Box
      flexDirection="column"
      marginTop={1}
      alignItems={textAlign === 'center' ? 'center' : 'flex-start'}
    >
      <Box
        flexDirection={stacked ? 'column' : 'row'}
        gap={stacked ? 1 : COLUMN_GAP}
        alignItems="center"
      >
        {markFits ? mini ? <MossMarkMini /> : <MossMark /> : <MossMarkCompact />}
        {title}
      </Box>
    </Box>
  );
}
