# scripts/installer/moss-extract-progress.ps1
# (7za extract -> percent|stage progress writer)
param(
  [Parameter(Mandatory = $true)][string]$SevenZip,
  [Parameter(Mandatory = $true)][string]$Archive,
  [Parameter(Mandatory = $true)][string]$Dest,
  [Parameter(Mandatory = $true)][string]$ProgressFile,
  [int]$StartPercent = 0,
  [int]$EndPercent = 100,
  [string]$Stage = 'extract'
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

function PublishRawPercent([int]$rawPercent) {
  $clamped = [Math]::Max(0, [Math]::Min(100, $rawPercent))
  $span = $EndPercent - $StartPercent
  $mapped = [int][Math]::Floor($StartPercent + ($span * $clamped / 100.0))
  if ($mapped -lt $StartPercent) { $mapped = $StartPercent }
  if ($mapped -gt $EndPercent) { $mapped = $EndPercent }
  while ($script:lastPercent -lt $mapped) {
    $script:lastPercent = $script:lastPercent + 1
    Write-ProgressLine $script:lastPercent $Stage
  }
}

function PublishText([string]$text) {
  if ([string]::IsNullOrWhiteSpace($text)) { return }
  $found = [regex]::Matches($text, '(\d{1,3})%')
  if ($found.Count -eq 0) { return }
  $last = $found[$found.Count - 1]
  $raw = [int]$last.Groups[1].Value
  PublishRawPercent $raw
}

function Invoke-SevenZip([string]$sevenZip, [string]$arguments) {
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = $sevenZip
  $psi.Arguments = $arguments
  $psi.UseShellExecute = $false
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $false
  $psi.CreateNoWindow = $true
  $psi.StandardOutputEncoding = [System.Text.Encoding]::UTF8
  $proc = New-Object System.Diagnostics.Process
  $proc.StartInfo = $psi
  [void]$proc.Start()

  $buffer = New-Object System.Text.StringBuilder
  while ($true) {
    $code = $proc.StandardOutput.Read()
    if ($code -lt 0) { break }
    $ch = [char]$code
    if ($ch -eq "`r" -or $ch -eq "`n" -or $ch -eq "`t" -or $ch -eq ' ') {
      if ($buffer.Length -gt 0) {
        PublishText $buffer.ToString()
        [void]$buffer.Clear()
      }
    } else {
      [void]$buffer.Append($ch)
    }
  }
  if ($buffer.Length -gt 0) {
    PublishText $buffer.ToString()
  }
  $proc.WaitForExit()
  return $proc.ExitCode
}

try {
  Write-ProgressLine $StartPercent $Stage
  $dest = $Dest
  if ($dest.Length -gt 3) {
    $dest = $dest.TrimEnd('\')
  }
  $arguments = 'x -y -aoa -bsp1 -bso1 -bse1 -o"' + $dest + '" "' + $Archive + '"'
  $exitCode = Invoke-SevenZip $SevenZip $arguments
  if ($exitCode -eq 1) {
    # 7za exit code 1 = warning (e.g. transient file lock): retry once; NSIS key-file checks make final decision.
    $exitCode = Invoke-SevenZip $SevenZip $arguments
  }
  if ($exitCode -ne 0 -and $exitCode -ne 1) {
    Write-ProgressLine -1 'error:files'
    exit 1
  }
  PublishRawPercent 100
  while ($script:lastPercent -lt $EndPercent) {
    $script:lastPercent = $script:lastPercent + 1
    Write-ProgressLine $script:lastPercent $Stage
  }
  exit 0
} catch {
  Write-ProgressLine -1 'error:files'
  exit 1
}
