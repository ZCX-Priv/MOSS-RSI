// UI/TUI/src/view/workspaces.ts
// 工作台运行时（MOSS 版）：数据源是后端 /api/workspaces 与当前 cwd；
// 这里给出 Chat 需要的门面（列表、解析、命令入口）。
import type {
  TuiWorkspaceChoice,
  TuiWorkspaceCommand,
  TuiWorkspaceCommandResult,
  TuiWorkspaceEntry,
  TuiWorkspaceKind,
  TuiWorkspaceTarget,
} from './contracts/channel-workspace';

export type {
  TuiWorkspaceChoice,
  TuiWorkspaceCommand,
  TuiWorkspaceCommandResult,
  TuiWorkspaceEntry,
  TuiWorkspaceKind,
  TuiWorkspaceTarget,
};

/** 工作台提供者超时（毫秒）。 */
export const WORKSPACE_PROVIDER_TIMEOUT_MS = 5_000;

/** 运行时名称（与 MOSS 的插件名同形）。 */
export const name = 'moss-workspaces';

/** 命令执行外壳（provider 命令用）。 */
export interface TuiCommandShell {
  run(
    command: string,
    args: readonly string[],
    options?: { cwd?: string },
  ): Promise<{ stdout: string; stderr: string; code: number }>;
}

/** 工作台提供者门面。 */
export interface TuiWorkspaceProvider {
  readonly id: string;
  list(signal?: AbortSignal): Promise<readonly TuiWorkspaceTarget[]>;
  resolve(reference: string, signal?: AbortSignal): Promise<TuiWorkspaceTarget | undefined>;
  commands?(): readonly TuiWorkspaceCommand[];
}

/** 本地路径 → 可粘贴的规范化路径引用（跨平台统一正斜杠）。 */
export function localWorkspaceUri(path: string): string {
  return path.replace(/\\/g, '/').replace(/\/+$/, '');
}

/** 解析本地绝对路径引用（Windows 盘符路径或 POSIX 路径）。 */
export function parseLocalWorkspaceReference(reference: string): TuiWorkspaceTarget | undefined {
  const trimmed = reference.trim();
  if (!/^([a-zA-Z]:[\\/]|\/)/.test(trimmed)) return undefined;
  const label =
    trimmed
      .replace(/[\\/]+$/, '')
      .split(/[\\/]/)
      .pop() ?? trimmed;
  return {
    uri: localWorkspaceUri(trimmed),
    cwd: trimmed,
    label: label || trimmed,
    kind: 'local',
    badge: 'local',
  };
}

/** 本地工作台运行时。 */
export class TuiWorkspaceRuntime {
  constructor(private readonly cwd: string = process.cwd()) {}

  /** 当前可用的工作台（本地 cwd + 已注册项）。 */
  async list(): Promise<readonly TuiWorkspaceTarget[]> {
    const local: TuiWorkspaceTarget = {
      uri: localWorkspaceUri(this.cwd),
      cwd: this.cwd,
      label: this.cwd.split(/[\\/]/).pop() ?? this.cwd,
      kind: 'local',
      badge: 'local',
    };
    return [local];
  }

  /** 解析一个引用（本地路径或绝对路径）。 */
  async resolve(reference: string): Promise<TuiWorkspaceTarget | undefined> {
    const parsed = parseLocalWorkspaceReference(reference);
    if (parsed !== undefined) return parsed;
    if (/^([a-zA-Z]:[\\/]|\/)/.test(reference)) {
      return {
        uri: localWorkspaceUri(reference),
        cwd: reference,
        label: reference.split(/[\\/]/).pop() ?? reference,
        kind: 'local',
        badge: 'local',
      };
    }
    return undefined;
  }

  /** provider 命令（MOSS 首版无）。 */
  commands(): readonly TuiWorkspaceCommand[] {
    return [];
  }
}

/** 创建本地工作台运行时。 */
export function createLocalWorkspaceRuntime(cwd: string = process.cwd()): TuiWorkspaceRuntime {
  return new TuiWorkspaceRuntime(cwd);
}

/** 已注册工作台（MOSS 首版由后端 /api/workspaces 管理，这里恒空）。 */
export async function listRegistryWorkspaces(): Promise<readonly TuiWorkspaceEntry[]> {
  return [];
}

/** 移除注册项（空操作）。 */
export async function removeRegistryWorkspace(_path: string): Promise<boolean> {
  return false;
}
