// UI/TUI/src/components/MermaidDiagram.tsx
import type { Tokens } from 'marked';
import React from 'react';

import { t } from '../i18n';
import { useTerminalSize } from '../ink/hooks/useTerminalSize';
import { stringWidth } from '../ink/string-width';
import type { CliHighlight } from '../terminal-utils/cli-highlight';
import {
  getMermaidEnginePromise,
  type MermaidEngine,
  paintMermaidArt,
  peekMermaidEngine,
  renderMermaid,
} from '../terminal-utils/mermaid';
import { getTheme } from '../theme';
import { getMermaidDiagrams, subscribeMermaidDiagrams } from '../tui-display-prefs';
import { Box, Text } from '../ui';
import { CodeBlockFrame } from './CodeBlockFrame';
import { useTheme } from './design-system/ThemeProvider';

/**
 * 渲染为 Unicode 制表符艺术的 ```mermaid 围栏。
 *
 * 艺术图单独显示，像代码块正文一样缩进；```mermaid 围栏行是代码块的可视提示，
 * 而图表不需要它。每当没有艺术图可显示（设置关闭、引擎仍在加载或不可用、
 * 不支持的图表类型、未解析出内容，或布局比视口更宽）时，该块回退到共享的
 * CodeBlockFrame——因为它确实就是代码块——而过宽的图表会添加一条说明其所需宽度的标题。
 */

/** 与 MarkdownTable 为边距和消息内缩保留相同的视口余量。 */
const SAFETY_MARGIN = 4;
const INDENT = '  ';
/** 缩进占用的列预算：按显示宽度，而不是字符串长度。 */
const INDENT_WIDTH = stringWidth(INDENT);

type Props = {
  token: Tokens.Code;
  highlight: CliHighlight | null;
  dimColor: boolean;
  /** 覆盖终端宽度（便于测试）。 */
  forceWidth?: number;
};

/** 懒加载的引擎：一旦更早的图表加载过它，
 *  首次渲染即可用，否则在挂载后解析。 */
function useMermaidEngine(): MermaidEngine | null {
  const [engine, setEngine] = React.useState<MermaidEngine | null>(
    () => peekMermaidEngine() ?? null,
  );
  React.useEffect(() => {
    if (engine !== null) return;
    let mounted = true;
    void getMermaidEnginePromise().then((loaded) => {
      if (mounted && loaded !== null) setEngine(loaded);
    });
    return () => {
      mounted = false;
    };
  }, [engine]);
  return engine;
}

export function MermaidDiagram({ token, highlight, dimColor, forceWidth }: Props): React.ReactNode {
  const enabled = React.useSyncExternalStore(subscribeMermaidDiagrams, getMermaidDiagrams);
  const engine = useMermaidEngine();
  const { columns } = useTerminalSize();
  const [themeName] = useTheme();
  const theme = getTheme(themeName);
  const width = Math.max(0, forceWidth ?? columns);

  // 布局与宽度无关（引擎按自然尺寸绘制），因此
  // 调整大小或切换主题只会重绘；流式传输会更改 token.text
  // 每帧并重新布局——热引擎为亚毫秒级。
  const art = React.useMemo(
    () => (enabled && engine !== null ? renderMermaid(engine, token.text) : null),
    [enabled, engine, token.text],
  );

  if (art === null || art.width > width - INDENT_WIDTH - SAFETY_MARGIN) {
    // 无可显示的图形：这本身就是一个代码块，因此回退到
    // 普通 CodeBlockFrame（与普通围栏共享）。
    return (
      <Box flexDirection="column">
        <CodeBlockFrame
          token={token}
          highlight={highlight}
          dimColor={dimColor}
          forceWidth={forceWidth}
        />
        {art !== null && (
          <Text color="inactive">{INDENT + t('mermaid-too-wide', { width: art.width })}</Text>
        )}
      </Box>
    );
  }

  return (
    <Text dimColor={dimColor}>
      {paintMermaidArt(art, theme)
        .map((line) => INDENT + line)
        .join('\n')}
    </Text>
  );
}
