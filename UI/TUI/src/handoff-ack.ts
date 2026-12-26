// UI/TUI/src/handoff-ack.ts

/** 内核切换 ACK 是否已武装（恒 false）。 */
export function handoffAckArmed(): boolean {
  return false;
}

/** 屏幕是否已被新内核接管（恒 false）。 */
export function ownsAltScreenExit(): boolean {
  return false;
}

/** 记录屏幕接管（空操作）。 */
export function noteScreenAdopted(): void {}
