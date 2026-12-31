# scripts/installer/moss-pin-taskbar.ps1
# (IPinnedList3 COM taskbar pin/unpin; Windows 10 1809+)
# (Windows 11 24H2+ -> exit 2; unsupported)
# (exit codes: 0=ok, 1=fail, 2=unsupported, 3=pending)
param(
  [string]$Shortcut = '',
  [string]$Action = 'pin'
)

$ErrorActionPreference = 'Stop'

try {
  $build = [Environment]::OSVersion.Version.Build
  if ($build -ge 26100) { exit 2 }

  if ([string]::IsNullOrWhiteSpace($Shortcut)) { exit 1 }
  if (-not (Test-Path -LiteralPath $Shortcut)) { exit 1 }

  $code = @'
using System;
using System.Runtime.InteropServices;

[ComImport]
[Guid("0dd79ae2-d156-45d4-9eeb-3b549769e940")]
[InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IMossPinnedList3
{
  [PreserveSig] int Reserved3();
  [PreserveSig] int Reserved4();
  [PreserveSig] int Reserved5();
  [PreserveSig] int Reserved6();
  [PreserveSig] int Reserved7();
  [PreserveSig] int Reserved8();
  [PreserveSig] int Reserved9();
  [PreserveSig] int Reserved10();
  [PreserveSig] int Reserved11();
  [PreserveSig] int Reserved12();
  [PreserveSig] int Reserved13();
  [PreserveSig] int Reserved14();
  [PreserveSig] int Reserved15();
  [PreserveSig] int Modify(IntPtr unpin, IntPtr pin, int caller);
}

public static class MossTaskbarPin
{
  [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
  private static extern int SHParseDisplayName(string pszName, IntPtr pbc, out IntPtr ppidl, uint sfgaoIn, out uint psfgaoOut);

  [DllImport("shell32.dll")]
  private static extern void ILFree(IntPtr pidl);

  public static int Pin(string shortcutPath, bool unpin)
  {
    IntPtr pidl = IntPtr.Zero;
    uint sfgao = 0;
    int hr = SHParseDisplayName(shortcutPath, IntPtr.Zero, out pidl, 0, out sfgao);
    if (hr != 0 || pidl == IntPtr.Zero)
    {
      return hr != 0 ? hr : unchecked((int)0x80004005);
    }
    try
    {
      Type t = Type.GetTypeFromCLSID(new Guid("90aa3a4e-1cba-4233-b8bb-535773d48449"));
      if (t == null) { return unchecked((int)0x80004005); }
      object obj = Activator.CreateInstance(t);
      IMossPinnedList3 pinnedList = obj as IMossPinnedList3;
      if (pinnedList == null) { return unchecked((int)0x80004005); }
      // PINNEDLISTMODIFYCALLER: PLMC_EXPLORER = 4 (same as Explorer; works on Win10 and early Win11)
      if (unpin)
      {
        return pinnedList.Modify(pidl, IntPtr.Zero, 4);
      }
      return pinnedList.Modify(IntPtr.Zero, pidl, 4);
    }
    finally
    {
      if (pidl != IntPtr.Zero) { ILFree(pidl); }
    }
  }
}
'@

  Add-Type -TypeDefinition $code -Language CSharp

  $unpin = ($Action -ieq 'unpin')
  $hr = [MossTaskbarPin]::Pin($Shortcut, $unpin)
  if ($hr -ne 0) { exit 1 }

  # (verify pinned copy state after Modify)
  $taskbarDir = Join-Path $env:APPDATA 'Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar'
  $target = Join-Path $taskbarDir ([IO.Path]::GetFileName($Shortcut))
  $deadline = (Get-Date).AddSeconds(3)
  if ($unpin) {
    while ((Get-Date) -lt $deadline) {
      if (-not (Test-Path -LiteralPath $target)) { exit 0 }
      Start-Sleep -Milliseconds 250
    }
    exit 3
  }
  while ((Get-Date) -lt $deadline) {
    if (Test-Path -LiteralPath $target) { exit 0 }
    Start-Sleep -Milliseconds 250
  }
  exit 3
}
catch {
  Write-Output ("pin-taskbar error: " + $_.Exception.Message)
  exit 1
}
