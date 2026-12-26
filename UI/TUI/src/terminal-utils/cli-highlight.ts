// UI/TUI/src/terminal-utils/cli-highlight.ts
// highlight.js 的类型定义带有 `/// <reference lib="dom" />`。SSETransport、
// mcp/client、ssh、dumpPrompts 使用 DOM 类型（TextDecodeOptions、RequestInfo）
// 它们能通过类型检查只是因为本文件的 `typeof import('highlight.js')` 引入了
// 引入 lib.dom。tsconfig 仅有 lib: ["ESNext"]——修复实际的 DOM 类型
// deps 是单独的扫描；此 ref 保持现状。

/** MOSS 消费的 cli-highlight 接口：语法高亮器和语言支持检查。 */
export type CliHighlight = {
  highlight: typeof import('cli-highlight').highlight;
  supportsLanguage: typeof import('cli-highlight').supportsLanguage;
};

// 由 Fallback.tsx、markdown.ts、events.ts、getLanguageName 共享的单个 promise。
// 借用 highlight.js 的导入：cli-highlight 已将它拉入
// 模块缓存，因此第二次 import() 会命中缓存——没有额外字节
// 已换入。
let cliHighlightPromise: Promise<CliHighlight | null> | undefined;

// highlight.js 类型随版本而异；语言注册表查找仅
// 由可选遥测路径使用，因此保持宽松签名。
let loadedGetLanguage: ((name: string) => { name?: string } | undefined) | undefined;

async function loadCliHighlight(): Promise<CliHighlight | null> {
  try {
    const cliHighlight = await import('cli-highlight');
    // 缓存命中 —— cli-highlight 已加载 highlight.js
    const highlightJs = await import('highlight.js');
    loadedGetLanguage = (highlightJs as { getLanguage?: typeof loadedGetLanguage }).getLanguage;
    return {
      highlight: cliHighlight.highlight,
      supportsLanguage: cliHighlight.supportsLanguage,
    };
  } catch {
    return null;
  }
}

/**
 * 返回共享的 cli-highlight 加载 promise，首次调用时启动惰性加载。
 * @returns 已加载的 cli-highlight 接口的 promise，动态导入失败时为 null。
 */
export function getCliHighlightPromise(): Promise<CliHighlight | null> {
  cliHighlightPromise ??= loadCliHighlight();
  return cliHighlightPromise;
}
