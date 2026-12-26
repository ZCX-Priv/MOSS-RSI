// UI/TUI/src/ink/terminal-image-protocol.ts
type TerminalImageProtocol = 'kitty' | 'sixel' | 'none';

/** 覆盖项仅选择协议；TTY/无障碍/交接守卫仍然适用。 */
export function selectTerminalImageProtocol(
  kittyStatus: string | undefined,
  attributes: readonly number[] | undefined,
  override: string | undefined,
): TerminalImageProtocol {
  if (override === 'none' || override === 'kitty' || override === 'sixel') return override;
  if (kittyStatus?.startsWith('OK')) return 'kitty';
  return attributes?.slice(1).includes(4) ? 'sixel' : 'none';
}
