// UI/TUI/src/view/mention-providers.ts
// `@` 提及宿主：MOSS 首版只提供文件提及（/api/filesystem/search-files），
// 插件级提及提供者留作后续扩展点——`size()` 为 0 时输入框只展示文件列表。
import type { ProvidedMentionCandidate } from './contracts/channel-catalog';

/** 提及宿主门面（与 MOSS 的 `tuiMentions` 同形）。 */
export interface TuiMentionHost {
  /** 已注册的提供者数量；0 = 只用文件列表。 */
  size(): number;
  /** 一次性取回所有提供者的候选（按 query 过滤）。 */
  complete(query: string, signal: AbortSignal): Promise<readonly ProvidedMentionCandidate[]>;
}
