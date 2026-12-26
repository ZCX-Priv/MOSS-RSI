# scripts/installer/moss-check-running.ps1
# Installer helper: close existing MOSS processes (main + daemon + descendants) rigorously.
# Exit code: 0 = no live MOSS process remains; 1 = some target still running.
param(
  [string]$TargetDir = ''
)

$ErrorActionPreference = 'SilentlyContinue'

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

function Test-ProcessAlive([int]$processId) {
  if ($processId -le 0) { return $false }
  try {
    $live = Get-Process -Id $processId -ErrorAction Stop
    if ($null -eq $live) { return $false }
    if ($live.HasExited) { return $false }
    return $true
  } catch {
    return $false
  }
}

function Test-IsTarget($process, $byId) {
  $exe = [string]$process.ExecutablePath
  if ($targetPrefix -ne '' -and $exe -ne '') {
    try {
      $full = [IO.Path]::GetFullPath($exe)
      if ($full.StartsWith($targetPrefix, [StringComparison]::OrdinalIgnoreCase)) { return $true }
    } catch {}
  }
  $cmd = [string]$process.CommandLine
  if ($targetPrefix -ne '' -and $cmd -ne '') {
    if ($cmd.IndexOf($targetPrefix, [StringComparison]::OrdinalIgnoreCase) -ge 0) { return $true }
  }
  if ([string]$process.Name -ieq 'MOSS.exe') {
    $parent = $byId[[int]$process.ParentProcessId]
    if ($null -ne $parent -and ([string]$parent.Name -match '(?i)^MOSS-.*-portable\.exe$')) {
      return $true
    }
  }
  return $false
}

function Get-TargetSnapshot {
  $snap = @(Get-CimInstance -ClassName Win32_Process -ErrorAction SilentlyContinue)
  if ($snap.Count -eq 0) { return }
  $byId = @{}
  $children = @{}
  foreach ($node in $snap) {
    $nodeId = [int]$node.ProcessId
    $byId[$nodeId] = $node
    $ppid = [int]$node.ParentProcessId
    if (-not $children.ContainsKey($ppid)) {
      $children[$ppid] = New-Object 'System.Collections.Generic.List[int]'
    }
    [void]$children[$ppid].Add($nodeId)
  }
  # Exclude set = self + ancestor chain (installer / shell).
  $excluded = New-Object 'System.Collections.Generic.HashSet[int]'
  [void]$excluded.Add($selfPid)
  $current = $selfPid
  for ($depth = 0; $depth -lt 32; $depth++) {
    $node = $byId[$current]
    if ($null -eq $node) { break }
    $parentId = [int]$node.ParentProcessId
    if ($parentId -le 0 -or $parentId -eq $current) { break }
    if (-not $excluded.Add($parentId)) { break }
    $current = $parentId
  }
  $selected = New-Object 'System.Collections.Generic.HashSet[int]'
  $queue = New-Object 'System.Collections.Generic.Queue[int]'
  foreach ($node in $snap) {
    $nodeId = [int]$node.ProcessId
    if ($excluded.Contains($nodeId)) { continue }
    if (Test-IsTarget $node $byId) {
      if ($selected.Add($nodeId)) { $queue.Enqueue($nodeId) }
    }
  }
  while ($queue.Count -gt 0) {
    $currentId = $queue.Dequeue()
    if (-not $children.ContainsKey($currentId)) { continue }
    foreach ($childId in $children[$currentId]) {
      if ($excluded.Contains($childId)) { continue }
      if ($selected.Add($childId)) { $queue.Enqueue($childId) }
    }
  }
  foreach ($selectedId in $selected) {
    if (-not (Test-ProcessAlive $selectedId)) { continue }
    $node = $byId[$selectedId]
    [pscustomobject]@{
      Id = $selectedId
      CreationDate = $node.CreationDate
      Name = [string]$node.Name
      Path = [string]$node.ExecutablePath
    }
  }
}

function Test-SameProcess($target) {
  if (-not (Test-ProcessAlive $target.Id)) { return $false }
  $now = Get-CimInstance -ClassName Win32_Process -Filter "ProcessId = $($target.Id)" -ErrorAction SilentlyContinue
  if ($null -eq $now) { return $false }
  if ($null -ne $target.CreationDate -and $null -ne $now.CreationDate) {
    if ($now.CreationDate -ne $target.CreationDate) { return $false }
  }
  return $true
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
        [void]$proc.WaitForExit(6000)
        $attempted = $true
      } catch {}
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
    [void]$proc.WaitForExit(5000)
  } catch {}
}

$initial = @(Get-TargetSnapshot)
if ($initial.Count -eq 0) { exit 0 }

$gracefulAttempted = $false
if (Invoke-GracefulQuit $initial) { $gracefulAttempted = $true }

if ($gracefulAttempted) {
  $deadline = (Get-Date).AddSeconds(8)
  while ((Get-Date) -lt $deadline) {
    Start-Sleep -Milliseconds 250
    $remaining = @(Get-TargetSnapshot)
    if ($remaining.Count -eq 0) { exit 0 }
  }
}

for ($round = 0; $round -lt 3; $round++) {
  $remaining = @(Get-TargetSnapshot)
  if ($remaining.Count -eq 0) { exit 0 }
  foreach ($target in $remaining) {
    if (-not (Test-SameProcess $target)) { continue }
    Invoke-TaskKill $target.Id
  }
  Start-Sleep -Milliseconds 400
}

$final = @(Get-TargetSnapshot)
if ($final.Count -eq 0) { exit 0 }
foreach ($target in $final) {
  Write-Output ("MOSS process still running: PID={0} NAME={1}" -f $target.Id, $target.Name)
}
exit 1
