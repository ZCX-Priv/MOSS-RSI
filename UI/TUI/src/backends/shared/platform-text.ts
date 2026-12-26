// UI/TUI/src/backends/shared/platform-text.ts
// 平台共享文案（MOSS 版）：MOSS 的这一层给内置后端与宿主提供同一批 10 条文案，
// MOSS 的内核与界面共用本仓库 i18n 字典，没有需要跨后端共享的条目。
//
// 保留同名导出让 i18n 的 `...PLATFORM_TEXT` 展开点继续成立。
type PlatformTextEntry = { readonly zh: string; readonly en: string };

export const PLATFORM_TEXT: Readonly<Record<string, PlatformTextEntry>> = Object.freeze({});
