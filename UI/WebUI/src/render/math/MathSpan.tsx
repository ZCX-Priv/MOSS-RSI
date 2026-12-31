// UI/WebUI/src/render/math/MathSpan.tsx
// 公式渲染组件：KaTeX 异步按需加载（无公式消息不加载引擎，首屏更小）；
// KaTeX 失败且块已闭合时懒加载 MathJax 4 重渲（复杂宏/amscd 100% 覆盖）；
// 全部失败显示原始 LaTeX 文本（mono，不丢内容）。
//
// 流式行为：未闭合（closed=false）时公式仍在增长 —— 当前前缀渲染失败只显示原始文本
// （不触发 MathJax、不显示错误），闭合后才走回退链。

import { useEffect, useState } from 'react';

import { useRenderSettings } from '../core/settings';
import { renderKatexAsync } from './katex';
import { mathjaxTypeset } from './mathjax';

interface MathSpanProps {
  tex: string;
  /** 块级（display）还是行内公式 */
  display: boolean;
  /** 所在块是否已闭合（流式） */
  closed: boolean;
}

/**
 * 引擎全部失败时的带框兜底：剥掉 `\box{...}` / `\boxed{...}` 包裹层，
 * 内部公式用 KaTeX 渲染，再套一层 CSS 边框 —— 保证「框起来」而不是红字。
 */
async function renderBoxedFallback(tex: string, display: boolean): Promise<string | null> {
  const match = /^\s*\\(?:box|boxed)\s*\{([\s\S]*)\}\s*$/.exec(tex);
  const inner = match?.[1]?.trim() ?? '';
  if (!inner) return null;
  return renderKatexAsync(inner, display);
}

export function MathSpan({ tex, display, closed }: MathSpanProps) {
  const settings = useRenderSettings();
  const mathEnabled = settings.mathEnabled;
  const fallbackEnabled = settings.mathFallback;

  const [katexHtml, setKatexHtml] = useState<string | null>(null);
  const [fallbackHtml, setFallbackHtml] = useState<string | null>(null);
  const [boxedHtml, setBoxedHtml] = useState<string | null>(null);

  useEffect(() => {
    if (!mathEnabled) {
      setKatexHtml(null);
      setFallbackHtml(null);
      setBoxedHtml(null);
      return;
    }
    let cancelled = false;
    setFallbackHtml(null);
    setBoxedHtml(null);
    setKatexHtml(null);

    void (async () => {
      // KaTeX 异步加载/渲染；首次公式才加载引擎
      const k = await renderKatexAsync(tex, display);
      if (cancelled) return;
      setKatexHtml(k);
      if (k !== null) return;

      // KaTeX 失败：未闭合（流式中）等待，不做回退
      if (!closed) return;

      if (fallbackEnabled) {
        try {
          const html = await mathjaxTypeset(tex, display);
          if (!cancelled && html) {
            setFallbackHtml(html);
            return;
          }
        } catch {
          // MathJax 失败（含 mjx-merror 红字错误）：继续尝试带框兜底
        }
      }
      const boxed = await renderBoxedFallback(tex, display);
      if (!cancelled) setBoxedHtml(boxed);
    })();

    return () => {
      cancelled = true;
    };
  }, [tex, display, closed, mathEnabled, fallbackEnabled]);

  // 公式渲染总开关关闭：显示原始 LaTeX
  if (!mathEnabled) {
    return <code className="math-raw">{tex}</code>;
  }

  const html = katexHtml ?? fallbackHtml;
  if (html !== null) {
    return display ? (
      <div
        className="math-display"
        // KaTeX/MathJax 输出为库生成的可信 HTML（trust:false 禁用 \href 等危险命令）
        dangerouslySetInnerHTML={{ __html: html }}
      />
    ) : (
      <span className="math-inline" dangerouslySetInnerHTML={{ __html: html }} />
    );
  }

  if (boxedHtml !== null) {
    return <span className="math-boxed" dangerouslySetInnerHTML={{ __html: boxedHtml }} />;
  }

  // 加载中 / 未闭合流式 / 回退失败：原始文本（弱色，不染红、不误判为错误）
  return <code className="math-raw">{tex}</code>;
}
