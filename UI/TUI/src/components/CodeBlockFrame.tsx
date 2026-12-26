// UI/TUI/src/components/CodeBlockFrame.tsx
import chalk from 'chalk';
import type { Tokens } from 'marked';
import React from 'react';

import { colorize } from '../ink/colorize';
import { useTerminalSize } from '../ink/hooks/useTerminalSize';
import type { Color, TextDecoration } from '../ink/styles';
import type { CliHighlight } from '../terminal-utils/cli-highlight';
import { codeLanguageTag, formatCodeBody, formatToken } from '../terminal-utils/markdown';
import { getActiveTheme, getTheme } from '../theme';
import { getCodeFrameStyle, subscribeCodeFrameStyle } from '../tui-display-prefs';
import { Box, NoSelect, Text } from '../ui';
import { useTheme } from './design-system/ThemeProvider';

/**
 * 渲染为轻量边框的围栏代码块：
 *
 *     ┌─ ts ─────────────────
 *     │   const answer = await agent.run()
 *     │   return answer
 *
 * 顶边只包含拐角、语言标签和一条细微分隔线；每个正文行得到竖轨和一列内边距。
 * 没有右墙或底边，因此代码块不额外占用行。
 *
 * 两个引擎绘制相同的边框：
 *
 * - typed（默认）：一个 ink-text 叶子节点。标题行和逐行
 *   竖轨是 Text 装饰，因此代码块不增加 Yoga 节点，像普通 ANSI 字符串一样
 *   流式渲染。
 * - hybrid（MOSS_TUI_CODE_FRAME=hybrid）：标题和竖轨作为围绕正文 Text 的
 *   NoSelect box（每个代码块约 7 个 Yoga 节点）。保留为无需改代码即可
 *   开启的回退方案。
 *
 * 标题和竖轨不参与选择，正文可选择。
 * 正文净宽低于 8 时，代码块回退为普通 ANSI 围栏，
 * 因为边框只会挤压代码。
 */

/** 与 MarkdownTable/MermaidDiagram 为边沟和消息内边距保留的
 *  视口余量相同：内容列宽为终端宽度减去此值。 */
const SAFETY_MARGIN = 4;
/** 能获得全宽短横线标题的内容列宽度。 */
const WIDE_HEADER_MIN_COLUMNS = 56;
/** 净主体宽度低于此值时，框架回退到 ANSI 围栏。 */
const MIN_NET_BODY_WIDTH = 8;
/** 轨道列 + 单个内边距列。 */
const FRAME_OVERHEAD = 2;
/** 保持硬行内缩可选；软换行填充是装饰。 */
const BODY_DECORATION: TextDecoration = {
  prefix: { text: ' ', width: 1, continuationNoSelect: 1 },
};

/**
 * 哪个帧引擎渲染代码围栏。`typed` 是默认值；
 * `MOSS_TUI_CODE_FRAME=hybrid` 选择组件布局。
 */
function codeFrameEngine(): 'typed' | 'hybrid' {
  return process.env.MOSS_TUI_CODE_FRAME === 'hybrid' ? 'hybrid' : 'typed';
}

type Props = {
  token: Tokens.Code;
  highlight: CliHighlight | null;
  /** 使正文变暗（思考块）；装饰保持主题柔和色。 */
  dimColor?: boolean;
  /** 覆盖终端宽度（便于测试）。 */
  forceWidth?: number;
};

export function CodeBlockFrame({
  token,
  highlight,
  dimColor = false,
  forceWidth,
}: Props): React.ReactNode {
  const { columns } = useTerminalSize();
  // 实时设置（设置项 `moss-tui.codeFrameStyle`）：在渲染时读取
  // 时间，以便样式翻转时已结算块重新渲染；store
  // 同时镜像 /settings 编辑和 配置文件。
  const frameStyle = React.useSyncExternalStore(subscribeCodeFrameStyle, getCodeFrameStyle);
  const [themeName] = useTheme();
  const theme = getTheme(themeName);
  const activeTheme = getActiveTheme();
  const chalkLevel = chalk.level;
  // 主题值是原始颜色字符串；ink 级边框属性接受
  // 直接使用 Color 类型（NoSelect 不像 ThemedBox 那样感知主题）。
  const subtle = theme.subtle as Color;
  const width = Math.max(0, forceWidth ?? columns);
  const contentWidth = width - SAFETY_MARGIN;
  const wideHeader = contentWidth >= WIDE_HEADER_MIN_COLUMNS;
  const label = codeLanguageTag(token) || 'code';
  // 在终端尺寸变化和 frameStyle 切换间记忆化语法高亮；
  // theme + activeTheme + chalkLevel 让热切换与颜色级别变化实时生效。
  const body = React.useMemo(
    () => formatCodeBody(token, highlight),
    [token.text, token.lang, highlight, theme, activeTheme, chalkLevel],
  );

  // 窄回退和混合引擎提前返回，因此这些
  // memo 在每个分支之前运行。
  const headerText = React.useMemo(() => {
    // 宽框在分隔线运行前保留一个空格；窄
    // 标签保持紧凑（`┌─ ts`），匹配混合头部的 noSelect
    // 列。
    return colorize('┌─ ' + label + (wideHeader ? ' ' : ''), theme.subtle, 'foreground');
  }, [label, theme.subtle, wideHeader]);
  const headerFill = React.useMemo(() => {
    if (!wideHeader) return undefined;
    return colorize('─', theme.subtle, 'foreground');
  }, [theme.subtle, wideHeader]);
  // 以空与否为键，而非正文：流式围栏保持一个
  // 装饰对象，而其文本在增长。
  const emptyBody = body === '';
  const decoration = React.useMemo<TextDecoration>(() => {
    if (emptyBody) {
      // 空围栏只显示标题行。
      return { header: headerText, headerFill };
    }
    return {
      header: headerText,
      headerFill,
      prefix: {
        // 硬行保留其缩进；续行只复制源文本。
        text: colorize('│', theme.subtle, 'foreground') + ' ',
        width: FRAME_OVERHEAD,
        noSelect: 1,
        continuationNoSelect: FRAME_OVERHEAD,
      },
    };
  }, [headerText, headerFill, emptyBody, theme.subtle]);

  if (contentWidth - FRAME_OVERHEAD < MIN_NET_BODY_WIDTH) {
    // 太窄无法加框：使用普通 ANSI 围栏。
    return (
      <Text dimColor={dimColor}>{formatToken(token, 0, null, null, highlight).trimEnd()}</Text>
    );
  }

  if (frameStyle === 'full') {
    // 闭合形式本质上是结构性的（右墙必须
    // 跟随内容列，并在换行……间保持连续
    // 行），因此它随混合布局与墙和底部一起
    // 添加的边缘 - 无论 typed/hybrid 引擎开关如何。
    return (
      <CodeBlockFrameFull
        contentWidth={contentWidth}
        label={label}
        body={body}
        subtle={subtle}
        themeSubtle={theme.subtle}
        dimColor={dimColor}
      />
    );
  }

  if (codeFrameEngine() === 'hybrid') {
    return (
      <CodeBlockFrameHybrid
        contentWidth={contentWidth}
        label={label}
        body={body}
        subtle={subtle}
        themeSubtle={theme.subtle}
        dimColor={dimColor}
      />
    );
  }

  // 类型化引擎：一个 ink-text 叶子，其绘制携带边框。
  return (
    <Text dimColor={dimColor} decoration={decoration}>
      {body}
    </Text>
  );
}

/** MOSS_TUI_CODE_FRAME=hybrid 背后的组件布局。 */
function CodeBlockFrameHybrid({
  contentWidth,
  label,
  body,
  subtle,
  themeSubtle,
  dimColor,
}: {
  contentWidth: number;
  label: string;
  body: string;
  subtle: Color;
  themeSubtle: string;
  dimColor: boolean;
}): React.ReactNode {
  return (
    <Box flexDirection="column" width="100%">
      {contentWidth >= WIDE_HEADER_MIN_COLUMNS ? (
        <NoSelect
          borderStyle="single"
          borderTop
          borderLeft
          borderRight={false}
          borderBottom={false}
          borderColor={subtle}
          borderText={{
            content: colorize(' ' + label + ' ', themeSubtle, 'foreground'),
            position: 'top',
            align: 'start',
            offset: 1,
          }}
        />
      ) : (
        <NoSelect>
          <Text color="subtle">{'┌─ ' + label}</Text>
        </NoSelect>
      )}
      <Box flexDirection="row">
        <NoSelect
          borderStyle="single"
          borderLeft
          borderTop={false}
          borderRight={false}
          borderBottom={false}
          borderColor={subtle}
        />
        <Box flexGrow={1} flexBasis={0}>
          <Text dimColor={dimColor} decoration={BODY_DECORATION}>
            {body}
          </Text>
        </Box>
      </Box>
    </Box>
  );
}

function CodeBlockFrameFull({
  contentWidth,
  label,
  body,
  subtle,
  themeSubtle,
  dimColor,
}: {
  contentWidth: number;
  label: string;
  body: string;
  subtle: Color;
  themeSubtle: string;
  dimColor: boolean;
}): React.ReactNode {
  return (
    <Box flexDirection="column" width="100%">
      <NoSelect
        borderStyle="single"
        borderTop
        borderLeft
        borderRight
        borderBottom={false}
        borderColor={subtle}
        borderText={{
          content: colorize(' ' + label + ' ', themeSubtle, 'foreground'),
          position: 'top',
          align: 'start',
          offset: 1,
        }}
      />
      <Box flexDirection="row">
        <NoSelect
          borderStyle="single"
          borderLeft
          borderTop={false}
          borderRight={false}
          borderBottom={false}
          borderColor={subtle}
        />
        {/* Paint the wall before the body so it cannot clear soft-wrap flags. */}
        <NoSelect
          position="absolute"
          right={0}
          top={0}
          bottom={0}
          borderStyle="single"
          borderRight
          borderTop={false}
          borderLeft={false}
          borderBottom={false}
          borderColor={subtle}
        />
        <Box paddingRight={1} flexGrow={1} flexBasis={0}>
          <Text dimColor={dimColor} decoration={BODY_DECORATION}>
            {body}
          </Text>
        </Box>
      </Box>
      <NoSelect
        borderStyle="single"
        borderLeft
        borderRight
        borderBottom
        borderTop={false}
        borderColor={subtle}
      />
    </Box>
  );
}
