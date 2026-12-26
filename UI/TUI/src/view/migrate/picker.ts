// UI/TUI/src/view/migrate/picker.ts
// 外部 Agent 会话导入：MOSS 用 /api/migration/* 管理，TUI 首版只保留
// Chat 编译所需的行/命令类型（扫描恒空 → 启动器不显示导入入口）。
export interface MigratePickerRow {
  readonly agentId: string;
  readonly label: string;
  readonly count: number;
  readonly minutesAgo: number;
  readonly lastAt?: number;
}

/** 一次导入的汇总行。 */
interface ImportSummary {
  readonly agentId: string;
  readonly imported: number;
  readonly skipped: number;
  readonly failed: number;
  readonly existing: number;
}

/** 迁移子命令。 */
type MigrateCommand =
  | { readonly kind: 'scan' }
  | { readonly kind: 'usage' }
  | { readonly kind: 'dry-run-needs-source' }
  | {
      readonly kind: 'import';
      readonly agentId: string;
      readonly key?: string;
      readonly dryRun?: boolean;
    }
  | { readonly kind: 'unknown'; readonly raw: string; readonly agentId: string };

/** 扫描可导入会话：MOSS 首版返回空。 */
export function collectMigratePickerRows(_nowMs: number): MigratePickerRow[] {
  return [];
}

/** 解析 CLI 导入输出（无输出 = 空汇总）。 */
export function parseImportSummary(_stdout: string): ImportSummary[] {
  return [];
}

/** 解析 `/migrate ...` 子命令。 */
export function resolveMigrateCommand(
  rawInput: string,
  _knownAgentIds: readonly string[],
): MigrateCommand {
  const text = rawInput.trim();
  if (text === '' || text === 'scan') return { kind: 'scan' };
  if (text === 'help' || text === '--help') return { kind: 'usage' };
  if (text === 'dry-run') return { kind: 'dry-run-needs-source' };
  return { kind: 'unknown', raw: text, agentId: text.split(/\s+/)[0] ?? text };
}
