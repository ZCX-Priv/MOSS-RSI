# scripts/installer/moss-copy-runtime.ps1
# (directory copy -> percent|stage byte progress writer)
param(
  [Parameter(Mandatory = $true)][string]$Source,
  [Parameter(Mandatory = $true)][string]$Dest,
  [Parameter(Mandatory = $true)][string]$ProgressFile,
  [int]$StartPercent = 0,
  [int]$EndPercent = 100,
  [string]$Stage = 'files'
)

$ErrorActionPreference = 'Stop'

function Write-ProgressLine([int]$percent, [string]$stage) {
  try {
    $line = [string]$percent + '|' + $stage
    [System.IO.File]::WriteAllText($ProgressFile, $line, [System.Text.Encoding]::ASCII)
  } catch {
  }
}

$script:lastPercent = $StartPercent

function PublishFraction([double]$fraction) {
  if ($fraction -lt 0) { $fraction = 0 }
  if ($fraction -gt 1) { $fraction = 1 }
  $span = $EndPercent - $StartPercent
  $mapped = [int][Math]::Floor($StartPercent + ($span * $fraction))
  if ($mapped -lt $StartPercent) { $mapped = $StartPercent }
  if ($mapped -gt $EndPercent) { $mapped = $EndPercent }
  while ($script:lastPercent -lt $mapped) {
    $script:lastPercent = $script:lastPercent + 1
    Write-ProgressLine $script:lastPercent $Stage
  }
}

try {
  Write-ProgressLine $StartPercent $Stage
  if (-not (Test-Path -LiteralPath $Source)) {
    throw 'source directory missing'
  }
  $sourceItem = Get-Item -LiteralPath $Source
  $sourceRoot = $sourceItem.FullName.TrimEnd('\')
  if (-not (Test-Path -LiteralPath $Dest)) {
    [void](New-Item -ItemType Directory -Path $Dest -Force)
  }
  $destRoot = (Get-Item -LiteralPath $Dest).FullName.TrimEnd('\')

  $dirs = @(Get-ChildItem -LiteralPath $sourceRoot -Recurse -Directory -Force -ErrorAction SilentlyContinue)
  foreach ($dir in $dirs) {
    $relDir = $dir.FullName.Substring($sourceRoot.Length).TrimStart('\')
    $targetDir = Join-Path $destRoot $relDir
    if (-not (Test-Path -LiteralPath $targetDir)) {
      [void](New-Item -ItemType Directory -Path $targetDir -Force)
    }
  }

  $files = @(Get-ChildItem -LiteralPath $sourceRoot -Recurse -File -Force -ErrorAction SilentlyContinue)
  if ($files.Count -eq 0) {
    throw 'source directory has no files'
  }
  $total = 0.0
  foreach ($file in $files) {
    $total += [double]$file.Length
  }
  if ($total -le 0) {
    throw 'source files are empty'
  }

  $done = 0.0
  $buffer = New-Object byte[] (1048576)
  foreach ($file in $files) {
    $relFile = $file.FullName.Substring($sourceRoot.Length).TrimStart('\')
    $targetFile = Join-Path $destRoot $relFile
    $parent = Split-Path -Parent $targetFile
    if (-not (Test-Path -LiteralPath $parent)) {
      [void](New-Item -ItemType Directory -Path $parent -Force)
    }
    $copied = $false
    $attempt = 0
    while (-not $copied -and $attempt -lt 3) {
      $attempt = $attempt + 1
      try {
        if (Test-Path -LiteralPath $targetFile) {
          try { [System.IO.File]::SetAttributes($targetFile, [System.IO.FileAttributes]::Normal) } catch {}
        }
        $in = [System.IO.File]::OpenRead($file.FullName)
        try {
          $out = [System.IO.File]::Create($targetFile)
          try {
            while ($true) {
              $read = $in.Read($buffer, 0, $buffer.Length)
              if ($read -le 0) { break }
              $out.Write($buffer, 0, $read)
            }
          } finally {
            $out.Close()
          }
        } finally {
          $in.Close()
        }
        $targetItem = Get-Item -LiteralPath $targetFile
        if ([int64]$targetItem.Length -ne [int64]$file.Length) {
          throw 'size mismatch'
        }
        $copied = $true
      } catch {
        if ($attempt -ge 3) { throw }
        Start-Sleep -Milliseconds 120
      }
    }
    $done += [double]$file.Length
    PublishFraction ($done / $total)
  }
  if ([Math]::Abs($done - $total) -gt 0.5) {
    throw 'copied byte mismatch'
  }
  PublishFraction 1.0
  while ($script:lastPercent -lt $EndPercent) {
    $script:lastPercent = $script:lastPercent + 1
    Write-ProgressLine $script:lastPercent $Stage
  }
  exit 0
} catch {
  Write-ProgressLine -1 'error:files'
  exit 1
}
