// UI/TUI/src/lib/env.ts
/**
 * 用于终端能力检查的最小终端环境垫片。渲染器
 * 读取 `env.terminal` 来为 Kitty 选择 OSC 终止符。
 */
export const env: { readonly terminal: string } = {
  terminal: (process.env.TERM_PROGRAM ?? process.env.TERM ?? 'unknown').toLowerCase(),
};
