// UI/TUI/src/channel/working-directory.ts
/** 会话当前工作的目录：打开后移动到的位置（MOSS `working-directory/change`，
 *  由投影器折叠为 `workingDirectory`），否则为其打开时所在的项目。
 *  项目身份（工作区注册表、会话列表、历史记录）仍为 `cwd`。 */
export function sessionWorkingDirectory(session: {
  readonly cwd: string;
  readonly workingDirectory: string | undefined;
}): string {
  return session.workingDirectory ?? session.cwd;
}
