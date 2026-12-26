// src/utils/process-tree.ts
// 进程树终止工具：Windows 使用 taskkill /T /F 或 PowerShell CIM 递归后代；
// POSIX 通过 ps 构建父子表递归收集后 SIGKILL。所有失败均为 best-effort（静默）。
import { spawnSync } from 'node:child_process';

interface ProcessRow {
  pid: number;
  ppid: number;
}

/** POSIX：读取 pid/ppid 快照（失败返回空表）。 */
function listPosixProcesses(): ProcessRow[] {
  const result = spawnSync('ps', ['-eo', 'pid=,ppid='], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 3000,
  });
  if (result.status !== 0 || typeof result.stdout !== 'string') return [];
  const rows: ProcessRow[] = [];
  for (const line of result.stdout.split(/\r?\n/)) {
    const match = /^\s*(\d+)\s+(\d+)\s*$/.exec(line);
    if (!match) continue;
    rows.push({ pid: Number(match[1]), ppid: Number(match[2]) });
  }
  return rows;
}

/** POSIX：收集 rootPid 的全部后代（不含自身，广度优先）。 */
function collectDescendantsPosix(rootPid: number): number[] {
  const rows = listPosixProcesses();
  const children = new Map<number, number[]>();
  for (const row of rows) {
    const list = children.get(row.ppid) ?? [];
    list.push(row.pid);
    children.set(row.ppid, list);
  }
  const seen = new Set<number>([rootPid]);
  const queue = [...(children.get(rootPid) ?? [])];
  const descendants: number[] = [];
  while (queue.length > 0) {
    const current = queue.shift();
    if (current === undefined || seen.has(current)) continue;
    seen.add(current);
    descendants.push(current);
    queue.push(...(children.get(current) ?? []));
  }
  return descendants;
}

/** 杀掉指定 PID 及其全部后代进程（Windows：taskkill /T /F；POSIX：递归 SIGKILL）。 */
export function killProcessTree(pid: number): void {
  if (!Number.isInteger(pid) || pid <= 0) return;
  if (process.platform === 'win32') {
    try {
      spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
        timeout: 5000,
      });
    } catch {
      // 进程可能已退出
    }
    return;
  }
  const descendants = collectDescendantsPosix(pid);
  for (const target of [...descendants.reverse(), pid]) {
    try {
      process.kill(target, 'SIGKILL');
    } catch {
      // 进程可能已退出
    }
  }
}

/** 仅杀掉 rootPid 的全部后代进程（不含 rootPid 自身）。 */
export function killDescendantProcesses(rootPid: number): void {
  if (!Number.isInteger(rootPid) || rootPid <= 0) return;
  if (process.platform === 'win32') {
    const script = [
      `$rootPid = ${rootPid}`,
      '$all = @(Get-CimInstance -ClassName Win32_Process -ErrorAction SilentlyContinue | Select-Object ProcessId, ParentProcessId)',
      '$children = @{}',
      'foreach ($p in $all) {',
      '  $ppid = [int]$p.ParentProcessId',
      '  if (-not $children.ContainsKey($ppid)) { $children[$ppid] = New-Object System.Collections.Generic.List[int] }',
      '  [void]$children[$ppid].Add([int]$p.ProcessId)',
      '}',
      '$seen = New-Object System.Collections.Generic.HashSet[int]',
      '[void]$seen.Add($rootPid)',
      '$queue = New-Object System.Collections.Generic.Queue[int]',
      'if ($children.ContainsKey($rootPid)) { foreach ($c in $children[$rootPid]) { $queue.Enqueue($c) } }',
      '$ids = New-Object System.Collections.Generic.List[int]',
      'while ($queue.Count -gt 0) {',
      '  $id = $queue.Dequeue()',
      '  if (-not $seen.Add($id)) { continue }',
      '  $ids.Add($id)',
      '  if ($children.ContainsKey($id)) { foreach ($c in $children[$id]) { $queue.Enqueue($c) } }',
      '}',
      'foreach ($id in $ids) { Stop-Process -Id $id -Force -ErrorAction SilentlyContinue }',
    ].join('\n');
    try {
      spawnSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-EncodedCommand',
          Buffer.from(script, 'utf16le').toString('base64'),
        ],
        { stdio: 'ignore', windowsHide: true, timeout: 8000 },
      );
    } catch {
      // best-effort
    }
    return;
  }
  for (const target of collectDescendantsPosix(rootPid)) {
    try {
      process.kill(target, 'SIGKILL');
    } catch {
      // 进程可能已退出
    }
  }
}
