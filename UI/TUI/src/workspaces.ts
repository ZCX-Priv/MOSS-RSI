// UI/TUI/src/workspaces.ts
// 工作区类型与工厂的重导出入口，UI 消费者只使用本地接口。
export {
  name,
  WORKSPACE_PROVIDER_TIMEOUT_MS,
  TuiWorkspaceRuntime,
  createLocalWorkspaceRuntime,
  localWorkspaceUri,
  parseLocalWorkspaceReference,
  listRegistryWorkspaces,
  removeRegistryWorkspace,
} from './view/workspaces';
export type {
  TuiWorkspaceKind,
  TuiWorkspaceTarget,
  TuiWorkspaceChoice,
  TuiWorkspaceCommandResult,
  TuiWorkspaceCommand,
  TuiCommandShell,
  TuiWorkspaceProvider,
} from './view/workspaces';
export type { TuiWorkspaceEntry } from './view/contracts/channel-workspace';
