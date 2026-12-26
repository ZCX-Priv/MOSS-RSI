// UI/TUI/src/components/SyntaxText.tsx
import React from 'react';

import type { Color } from '../ink/styles';
import { type CliHighlight, getCliHighlightPromise } from '../terminal-utils/cli-highlight';
import {
  highlightLines,
  type SyntaxLines,
  syntaxThemeSignature,
} from '../terminal-utils/syntax-runs';
import { getTheme } from '../theme';
import { Text } from '../ui';
import { useTheme } from './design-system/ThemeProvider';

type Props = {
  readonly text: string;
  readonly language?: string;
  /** 用于词法分析的完整 payload；text 是可见行。 */
  readonly sourceText?: string;
  readonly lineIndex?: number;
  readonly color?: Color;
  readonly dimColor?: boolean;
};

/** 异步嵌套 Text 渲染器。在拆分前先对完整载荷做词法分析。 */
export function SyntaxText({
  text,
  language,
  sourceText = text,
  lineIndex = 0,
  color,
  dimColor,
}: Props): React.ReactNode {
  const [highlighter, setHighlighter] = React.useState<CliHighlight | null>(null);
  const [themeName] = useTheme();
  React.useEffect(() => {
    let mounted = true;
    void getCliHighlightPromise().then((value) => {
      if (mounted) setHighlighter(value);
    });
    return () => {
      mounted = false;
    };
  }, []);
  // 当次渲染解析色板，**不按名字 memo**：`auto` 明暗翻转、运行时同名重注册
  // 都不改名字，只改色板身份；按名字缓存会一直留着旧色板（getTheme 本身只是
  // 一次 switch / resolver 查表，与其它取色组件一致）。
  const theme = getTheme(themeName);
  const themeSig = React.useMemo(() => syntaxThemeSignature(theme), [theme]);
  const syntax: SyntaxLines | undefined = React.useMemo(
    () => highlightLines(sourceText, language, highlighter, theme, themeSig),
    [sourceText, language, highlighter, theme, themeSig],
  );
  const runs = syntax?.[lineIndex];
  if (runs === undefined || color !== undefined || dimColor) {
    return (
      <Text color={color} dimColor={dimColor}>
        {text === '' ? ' ' : text}
      </Text>
    );
  }
  let remaining = text.length;
  const visibleRuns = runs.flatMap((run) => {
    if (remaining <= 0) return [];
    const visible = run.text.slice(0, remaining);
    remaining -= visible.length;
    return visible === '' ? [] : [{ ...run, text: visible }];
  });
  return (
    <Text>
      {visibleRuns.length === 0
        ? text
        : visibleRuns.map((run, index) => (
            <Text key={index} color={run.color as Color | undefined}>
              {run.text}
            </Text>
          ))}
    </Text>
  );
}
