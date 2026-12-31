# scripts/installer/moss-check-running.ps1
# Installer helper: close existing MOSS processes (main + daemon + descendants) rigorously.
# Exit code: 0 = no live MOSS process remains; 1 = some target still running.
param(
  [string]$TargetDir = '',
  [int]$HostPid = 0,
  [string]$IgnoreDir = '',
  [int]$UiPid = 0,
  [string]$StatusFile = ''
)

$ErrorActionPreference = 'SilentlyContinue'

function Complete-Check([int]$code) {
  if (-not [string]::IsNullOrWhiteSpace($StatusFile)) {
    try {
      $text = if ($code -eq 0) { 'OK' } else { 'BUSY' }
      [System.IO.File]::WriteAllText($StatusFile, $text, [System.Text.Encoding]::ASCII)
    } catch {
    }
  }
  exit $code
}

if (-not [string]::IsNullOrWhiteSpace($TargetDir)) {
  if (-not (Test-Path -LiteralPath $TargetDir)) {
    Complete-Check 0
  }
}

$selfPid = $PID
$targetRoot = ''
if (-not [string]::IsNullOrWhiteSpace($TargetDir)) {
  try {
    $targetRoot = [IO.Path]::GetFullPath($TargetDir).TrimEnd('\')
  } catch {
    $targetRoot = $TargetDir.TrimEnd('\')
  }
}
$targetPrefix = ''
if ($targetRoot -ne '') { $targetPrefix = $targetRoot + '\' }
$ignoreRoot = ''
if (-not [string]::IsNullOrWhiteSpace($IgnoreDir)) {
  try {
    $ignoreRoot = [IO.Path]::GetFullPath($IgnoreDir).TrimEnd('\')
  } catch {
    $ignoreRoot = $IgnoreDir.TrimEnd('\')
  }
}
$ignorePrefix = ''
if ($ignoreRoot -ne '') { $ignorePrefix = $ignoreRoot + '\' }

function Get-ProcessInfo([int]$processId) {
  if ($processId -le 0) { return $null }
  try {
    return Get-Process -Id $processId -ErrorAction Stop
  } catch {
    return $null
  }
}

function Test-Alive([int]$processId) {
  $proc = Get-ProcessInfo $processId
  if ($null -eq $proc) { return $false }
  try {
    if ($proc.HasExited) { return $false }
  } catch {}
  return $true
}

function Get-TargetSnapshot {
  $snap = @(Get-CimInstance -ClassName Win32_Process -ErrorAction SilentlyContinue)
  if ($snap.Count -eq 0) { return @() }

  $byId = @{}
  $children = @{}
  foreach ($node in $snap) {
    $nodeId = [int]$node.ProcessId
    $byId[$nodeId] = $node
    $ppid = [int]$node.ParentProcessId
    if (-not $children.ContainsKey($ppid)) {
      $children[$ppid] = New-Object 'System.Collections.Generic.List[int]'
    }
    $children[$ppid].Add($nodeId) | Out-Null
  }

  $excluded = New-Object 'System.Collections.Generic.HashSet[int]'
  [void]$excluded.Add($selfPid)
  if ($HostPid -gt 0) { [void]$excluded.Add($HostPid) }
  if ($UiPid -gt 0) { [void]$excluded.Add($UiPid) }
  foreach ($seed in @($selfPid, $HostPid, $UiPid)) {
    if ($seed -le 0) { continue }
    $current = $seed
    for ($depth = 0; $depth -lt 32; $depth++) {
      $node = $byId[$current]
      if ($null -eq $node) { break }
      $parentId = [int]$node.ParentProcessId
      if ($parentId -le 0 -or $parentId -eq $current) { break }
      if (-not $excluded.Add($parentId)) { break }
      $current = $parentId
    }
  }

  $selected = New-Object 'System.Collections.Generic.Dictionary[int,string]'
  foreach ($node in $snap) {
    $nodeId = [int]$node.ProcessId
    if ($excluded.Contains($nodeId)) { continue }
    $exe = [string]$node.ExecutablePath
    $cmd = [string]$node.CommandLine
    $name = [string]$node.Name
    $hit = $false
    if ($targetPrefix -ne '') {
      if ($exe -ne '') {
        try {
          $full = [IO.Path]::GetFullPath($exe)
          if ($full.StartsWith($targetPrefix, [StringComparison]::OrdinalIgnoreCase)) { $hit = $true }
        } catch {}
      }
      if (-not $hit -and $cmd -ne '') {
        if ($cmd.IndexOf($targetPrefix, [StringComparison]::OrdinalIgnoreCase) -ge 0) { $hit = $true }
      }
    }
    if (-not $hit -and $name -match '^MOSS-.*-portable\.exe$') { $hit = $true }
    if (-not $hit -and $name -ieq 'MOSS.exe') {
      $parent = $byId[[int]$node.ParentProcessId]
      if ($null -ne $parent -and ([string]$parent.Name -match '(?i)^MOSS-.*-portable\.exe$')) {
        $hit = $true
      }
    }
    if ($hit) { $selected[$nodeId] = $name }
  }

  $queue = New-Object 'System.Collections.Generic.Queue[int]'
  foreach ($id in @($selected.Keys)) { $queue.Enqueue([int]$id) }
  while ($queue.Count -gt 0) {
    $currentId = $queue.Dequeue()
    if (-not $children.ContainsKey($currentId)) { continue }
    foreach ($childId in $children[$currentId]) {
      if ($excluded.Contains($childId)) { continue }
      if (-not $selected.ContainsKey($childId)) {
        $node = $byId[$childId]
        $selected[$childId] = if ($null -ne $node) { [string]$node.Name } else { 'unknown' }
        $queue.Enqueue($childId)
      }
    }
  }

  $result = @()
  foreach ($entry in $selected.GetEnumerator()) {
    $id = [int]$entry.Key
    if ($excluded.Contains($id)) { continue }
    if (-not (Test-Alive $id)) { continue }
    $result += [pscustomobject]@{
      Id = $id
      Name = [string]$entry.Value
    }
  }
  return @($result)
}

function Get-TargetSnapshotFast {
  # Fast path: Get-Process (~0.3s) instead of full CIM enumeration (~4s).
  # CIM fallback (portable MOSS-*-portable.exe)
  $excluded = New-Object 'System.Collections.Generic.HashSet[int]'
  [void]$excluded.Add($selfPid)
  if ($HostPid -gt 0) { [void]$excluded.Add($HostPid) }
  if ($UiPid -gt 0) { [void]$excluded.Add($UiPid) }

  $result = @()
  $needTree = $false
  foreach ($proc in @(Get-Process -ErrorAction SilentlyContinue)) {
    $procId = [int]$proc.Id
    if ($excluded.Contains($procId)) { continue }
    $name = ''
    try { $name = [string]$proc.ProcessName } catch {}
    $exe = ''
    try { $exe = [string]$proc.Path } catch {}
    if ($exe -eq '') {
      if ($name -match '^(MOSS|bun)(\.exe)?$') { $needTree = $true }
      continue
    }
    if ($ignorePrefix -ne '') {
      try {
        $fullExe = [IO.Path]::GetFullPath($exe)
        if ($fullExe.StartsWith($ignorePrefix, [StringComparison]::OrdinalIgnoreCase)) { continue }
      } catch {}
    }
    $hit = $false
    if ($targetPrefix -ne '') {
      try {
        $full = [IO.Path]::GetFullPath($exe)
        if ($full.StartsWith($targetPrefix, [StringComparison]::OrdinalIgnoreCase)) { $hit = $true }
      } catch {}
    }
    if ($name -match '^MOSS-.*-portable(\.exe)?$') { $needTree = $true }
    if ($hit) {
      $displayName = $name
      if ($displayName -notmatch '\.exe$') { $displayName = $displayName + '.exe' }
      $result += [pscustomobject]@{ Id = $procId; Name = $displayName }
    }
  }
  if ($needTree) {
    return @(Get-TargetSnapshot)
  }
  return @($result)
}

function Invoke-GracefulQuit($targets) {
  $attempted = $false
  $guiFile = Join-Path $env:USERPROFILE '.moss\gui.json'
  if (Test-Path -LiteralPath $guiFile) {
    try {
      $state = Get-Content -LiteralPath $guiFile -Raw -Encoding UTF8 | ConvertFrom-Json
      $guiPid = 0
      if ($null -ne $state -and $state.pid) { $guiPid = [int]$state.pid }
      $guiMatched = $false
      foreach ($item in $targets) {
        if ($item.Id -eq $guiPid) { $guiMatched = $true; break }
      }
      if ($guiMatched -and $state.pipe -and $state.token) {
        $pipeName = [string]$state.pipe
        $marker = '\\.\pipe\'
        if ($pipeName.StartsWith($marker, [StringComparison]::OrdinalIgnoreCase)) {
          $pipeName = $pipeName.Substring($marker.Length)
        }
        $client = New-Object System.IO.Pipes.NamedPipeClientStream('.', $pipeName, [System.IO.Pipes.PipeDirection]::InOut)
        try {
          $client.Connect(1500)
          $writer = New-Object System.IO.StreamWriter($client, (New-Object System.Text.UTF8Encoding($false)))
          $writer.AutoFlush = $true
          $payload = @{ token = [string]$state.token; command = 'quit' } | ConvertTo-Json -Compress
          $writer.WriteLine($payload)
          $reader = New-Object System.IO.StreamReader($client, (New-Object System.Text.UTF8Encoding($false)))
          [void]$reader.ReadLine()
          $writer.Dispose()
          $reader.Dispose()
          $attempted = $true
        } finally {
          $client.Dispose()
        }
      }
    } catch {}
  }
  if ($targetRoot -ne '') {
    $hasBun = $false
    foreach ($item in $targets) {
      if ([string]$item.Name -match '^bun(\.exe)?$') { $hasBun = $true; break }
    }
    if ($hasBun) {
      $bun = Join-Path $targetRoot 'resources\runtime\bun.exe'
      $entry = Join-Path $targetRoot 'resources\moss\dist\main.js'
      if ((Test-Path -LiteralPath $bun) -and (Test-Path -LiteralPath $entry)) {
        try {
          $psi = New-Object System.Diagnostics.ProcessStartInfo
          $psi.FileName = $bun
          $psi.Arguments = '"' + $entry + '" stop'
          $psi.UseShellExecute = $false
          $psi.CreateNoWindow = $true
          $psi.RedirectStandardOutput = $true
          $psi.RedirectStandardError = $true
          $proc = [System.Diagnostics.Process]::Start($psi)
          [void]$proc.WaitForExit(3000)
          $attempted = $true
        } catch {}
      }
    }
  }
  return $attempted
}

function Invoke-TaskKill([int]$processId) {
  try {
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = (Join-Path $env:SystemRoot 'System32\taskkill.exe')
    $psi.Arguments = "/PID $processId /T /F"
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $proc = [System.Diagnostics.Process]::Start($psi)
    [void]$proc.WaitForExit(3000)
  } catch {}
}

$initial = @(Get-TargetSnapshotFast)
if ($initial.Count -eq 0) { Complete-Check 0 }

$gracefulAttempted = $false
if (Invoke-GracefulQuit $initial) { $gracefulAttempted = $true }

if ($gracefulAttempted) {
  $deadline = (Get-Date).AddSeconds(4)
  while ((Get-Date) -lt $deadline) {
    $alive = @()
    foreach ($item in $initial) {
      if (Test-Alive $item.Id) { $alive += $item }
    }
    if ($alive.Count -eq 0) { Complete-Check 0 }
    Start-Sleep -Milliseconds 200
  }
}

$remaining = @($initial)
for ($round = 0; $round -lt 2; $round++) {
  foreach ($target in $remaining) {
    if (Test-Alive $target.Id) { Invoke-TaskKill $target.Id }
  }
  Start-Sleep -Milliseconds 250
  $stillAlive = @()
  foreach ($target in $remaining) {
    if (Test-Alive $target.Id) { $stillAlive += $target }
  }
  if ($stillAlive.Count -eq 0) { Complete-Check 0 }
  $remaining = @(Get-TargetSnapshot)
  if ($remaining.Count -eq 0) { Complete-Check 0 }
}

foreach ($target in $remaining) {
  Write-Output ("MOSS process still running: PID={0} NAME={1}" -f $target.Id, $target.Name)
}
Complete-Check 1
