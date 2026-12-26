# electron/gui/win32-devtools-icon.ps1
param(
  [int]$TargetPid = 0,
  [long]$SourceHwnd = 0,
  [string]$TitleHex = '',
  [int]$SetIcon = 1,
  [int]$Dark = -1,
  [switch]$Server
)
# Apply MOSS window chrome (DevTools native window):
# - copy source HICON (MOSS main window) to DevTools window (Electron 43 leaves it empty);
# - DwmSetWindowAttribute(DWMWA_USE_IMMERSIVE_DARK_MODE) -> dark/light native titlebar
#   + non-client repaint (inactive window too);
# - -Server: resident process (C# precompiled), stdin lines ->
#   SETCLASS <sourceHwnd>
#   APPLY <pid> <sourceHwnd> <titleHex> <setIcon> <dark>
#   WATCH <pid> <sourceHwnd> <titleHex> <dark> <timeoutMs>
#   QUIT
# -Dark: -1 = skip, 0 = light, 1 = dark. -SetIcon: 1 = copy icon, 0 = skip.
Add-Type -TypeDefinition @"
using System;
using System.Text;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
public class MossHwndIcon {
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc cb, IntPtr lParam);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder sb, int max);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr hWnd, StringBuilder sb, int max);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", EntryPoint = "GetClassLongPtrW")] public static extern IntPtr GetClassLongPtr(IntPtr hWnd, int index);
  [DllImport("user32.dll", EntryPoint = "SetClassLongPtrW")] public static extern IntPtr SetClassLongPtr(IntPtr hWnd, int index, IntPtr value);
  [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")] public static extern IntPtr GetWindowLongPtr(IntPtr hWnd, int index);
  [DllImport("user32.dll", EntryPoint = "SetWindowLongPtrW")] public static extern IntPtr SetWindowLongPtr(IntPtr hWnd, int index, IntPtr value);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);
  [DllImport("user32.dll")] public static extern bool RedrawWindow(IntPtr hWnd, IntPtr lprcUpdate, IntPtr hrgnUpdate, uint flags);
  [DllImport("dwmapi.dll")] public static extern int DwmSetWindowAttribute(IntPtr hWnd, int attr, ref int attrValue, int attrSize);
  [DllImport("dwmapi.dll")] public static extern int DwmFlush();

  const uint WM_GETICON = 0x007F;
  const uint WM_SETICON = 0x0080;
  const uint WM_NCACTIVATE = 0x0086;
  const int GCLP_HICON = -14;
  const int GCLP_HICONSM = -34;
  const int GWL_STYLE = -16;
  const long WS_CAPTION_BITS = 0x00C00000L;
  const uint SWP_FLAGS = 0x0037; // NOSIZE | NOMOVE | NOZORDER | NOACTIVATE | FRAMECHANGED
  const uint RDW_FLAGS = 0x0585; // INVALIDATE | ERASE | FRAME | ALLCHILDREN | UPDATENOW

  public static string DecodeHex(string hex) {
    if (string.IsNullOrEmpty(hex)) return "";
    var sb = new StringBuilder();
    for (int i = 0; i + 4 <= hex.Length; i += 4) {
      sb.Append((char)Convert.ToInt32(hex.Substring(i, 4), 16));
    }
    return sb.ToString();
  }

  static bool ReadSourceIcons(IntPtr source, out IntPtr big, out IntPtr small) {
    big = SendMessage(source, WM_GETICON, (IntPtr)1, IntPtr.Zero);
    small = SendMessage(source, WM_GETICON, (IntPtr)0, IntPtr.Zero);
    if (big == IntPtr.Zero) big = GetClassLongPtr(source, GCLP_HICON);
    if (small == IntPtr.Zero) small = GetClassLongPtr(source, GCLP_HICONSM);
    if (small == IntPtr.Zero) small = big;
    if (big == IntPtr.Zero) big = small;
    return big != IntPtr.Zero;
  }

  static void ApplyTarget(IntPtr target, IntPtr source, int setIcon, int dark) {
    if (setIcon != 0) {
      IntPtr big, small;
      if (ReadSourceIcons(source, out big, out small)) {
        SetClassLongPtr(target, GCLP_HICON, big);
        SetClassLongPtr(target, GCLP_HICONSM, small);
        SendMessage(target, WM_SETICON, (IntPtr)1, big);
        SendMessage(target, WM_SETICON, (IntPtr)0, small);
      }
    }
    if (dark >= 0) {
      int value = dark;
      int hr = DwmSetWindowAttribute(target, 20, ref value, sizeof(int));
      if (hr != 0) DwmSetWindowAttribute(target, 19, ref value, sizeof(int));
      // Windows 10 caption repaint:
      // - Inactive window: WM_NCACTIVATE(TRUE) -> WM_NCACTIVATE(FALSE) forces DWM to repaint the inactive caption.
      // - Active window: WM_NCACTIVATE has no effect on the active frame; briefly toggling WS_CAPTION off/on
      //   with SWP_FRAMECHANGED (restored immediately, no message-loop wait) rebuilds the active caption with
      //   the new immersive dark/light state. The caption style is restored before returning.
      bool active = GetForegroundWindow() == target;
      if (active) {
        long style = GetWindowLongPtr(target, GWL_STYLE).ToInt64();
        long noCaption = style & ~WS_CAPTION_BITS;
        SetWindowLongPtr(target, GWL_STYLE, new IntPtr(noCaption));
        SetWindowPos(target, IntPtr.Zero, 0, 0, 0, 0, SWP_FLAGS);
        SetWindowLongPtr(target, GWL_STYLE, new IntPtr(style));
        SetWindowPos(target, IntPtr.Zero, 0, 0, 0, 0, SWP_FLAGS);
      } else {
        SendMessage(target, WM_NCACTIVATE, new IntPtr(1), IntPtr.Zero);
        System.Threading.Thread.Sleep(30);
        SendMessage(target, WM_NCACTIVATE, IntPtr.Zero, IntPtr.Zero);
      }
      RedrawWindow(target, IntPtr.Zero, IntPtr.Zero, RDW_FLAGS);
    }
    SetWindowPos(target, IntPtr.Zero, 0, 0, 0, 0, SWP_FLAGS);
    if (dark >= 0) DwmFlush();
  }

  public static List<IntPtr> FindTargets(uint pid, string title, IntPtr exclude) {
    var list = new List<IntPtr>();
    EnumWindows((h, l) => {
      if (h == exclude) return true;
      uint p; GetWindowThreadProcessId(h, out p);
      if (p != pid || !IsWindowVisible(h)) return true;
      var sb = new StringBuilder(512);
      GetWindowText(h, sb, 512);
      if (sb.ToString().IndexOf(title, StringComparison.OrdinalIgnoreCase) >= 0) list.Add(h);
      return true;
    }, IntPtr.Zero);
    return list;
  }

  static bool IsDevToolsTitle(IntPtr h, string title) {
    if (string.IsNullOrEmpty(title)) return false;
    var sb = new StringBuilder(512);
    GetWindowText(h, sb, 512);
    return sb.ToString().IndexOf(title, StringComparison.OrdinalIgnoreCase) >= 0;
  }

  static bool IsChromeWidgetClass(IntPtr h) {
    var cls = new StringBuilder(256);
    GetClassName(h, cls, 256);
    return cls.ToString().StartsWith("Chrome_WidgetWin_", StringComparison.Ordinal);
  }

  public static string Apply(uint pid, IntPtr source, string title, int setIcon, int dark) {
    var targets = FindTargets(pid, title, source);
    if (targets.Count == 0) return "dev-not-found";
    if (setIcon != 0) {
      IntPtr big, small;
      if (!ReadSourceIcons(source, out big, out small)) return "no-source-icon";
    }
    foreach (var target in targets) ApplyTarget(target, source, setIcon, dark);
    return "ok count=" + targets.Count;
  }

  public static string SetClassIcon(IntPtr source) {
    IntPtr big, small;
    if (!ReadSourceIcons(source, out big, out small)) return "no-source-icon";
    SetClassLongPtr(source, GCLP_HICON, big);
    SetClassLongPtr(source, GCLP_HICONSM, small);
    return "ok";
  }

  public static string WatchAndApply(uint pid, IntPtr source, string title, int setIcon, int dark, int timeoutMs) {
    // Slow-helper edge: if a matching DevTools window already exists, apply immediately instead of waiting for a new one
    IntPtr existingMatch = IntPtr.Zero;
    EnumWindows((h, l) => {
      if (existingMatch != IntPtr.Zero) return false;
      if (h == source) return true;
      uint p; GetWindowThreadProcessId(h, out p);
      if (p != pid || !IsWindowVisible(h)) return true;
      if (IsDevToolsTitle(h, title)) {
        existingMatch = h;
        return false;
      }
      return true;
    }, IntPtr.Zero);
    if (existingMatch != IntPtr.Zero) {
      ApplyTarget(existingMatch, source, setIcon, dark);
      return "ok count=1";
    }

    var existing = new HashSet<IntPtr>();
    EnumWindows((h, l) => {
      if (h == source) return true;
      uint p; GetWindowThreadProcessId(h, out p);
      if (p == pid) existing.Add(h);
      return true;
    }, IntPtr.Zero);

    var sw = Stopwatch.StartNew();
    while (sw.ElapsedMilliseconds < timeoutMs) {
      IntPtr found = IntPtr.Zero;
      EnumWindows((h, l) => {
        if (found != IntPtr.Zero) return false;
        if (h == source || existing.Contains(h)) return true;
        uint p; GetWindowThreadProcessId(h, out p);
        if (p != pid) return true;
        if (IsDevToolsTitle(h, title)) {
          found = h;
          return false;
        }
        if (IsWindowVisible(h) && IsChromeWidgetClass(h)) {
          found = h;
          return false;
        }
        return true;
      }, IntPtr.Zero);
      if (found != IntPtr.Zero) {
        ApplyTarget(found, source, setIcon, dark);
        return "ok count=1";
      }
      System.Threading.Thread.Sleep(8);
    }
    return "timeout";
  }
}
"@

$stdout = [System.IO.StreamWriter]::new([Console]::OpenStandardOutput())
$stdout.AutoFlush = $true

if ($Server) {
  $stdout.WriteLine('ready')
  while ($true) {
    $line = [Console]::In.ReadLine()
    if ($null -eq $line) { break }
    $line = $line.Trim()
    if ($line.Length -eq 0) { continue }
    if ($line -eq 'QUIT') { break }
    $parts = $line.Split(' ')
    try {
      switch ($parts[0]) {
        'SETCLASS' {
          $src = New-Object System.IntPtr([long]$parts[1])
          $res = [MossHwndIcon]::SetClassIcon($src)
        }
        'APPLY' {
          $pidVal = [uint32]$parts[1]
          $src = New-Object System.IntPtr([long]$parts[2])
          $title = [MossHwndIcon]::DecodeHex($parts[3])
          $res = [MossHwndIcon]::Apply($pidVal, $src, $title, [int]$parts[4], [int]$parts[5])
        }
        'WATCH' {
          $pidVal = [uint32]$parts[1]
          $src = New-Object System.IntPtr([long]$parts[2])
          $title = [MossHwndIcon]::DecodeHex($parts[3])
          $res = [MossHwndIcon]::WatchAndApply($pidVal, $src, $title, 1, [int]$parts[4], [int]$parts[5])
        }
        default { $res = 'err unknown-command' }
      }
    } catch {
      $res = 'err ' + $_.Exception.Message
    }
    $stdout.WriteLine($res)
  }
  $stdout.Flush()
  exit 0
}

$devTitle = [MossHwndIcon]::DecodeHex($TitleHex)
$src = New-Object System.IntPtr($SourceHwnd)
$res = [MossHwndIcon]::Apply([uint32]$TargetPid, $src, $devTitle, $SetIcon, $Dark)
$stdout.WriteLine($res)
$stdout.Flush()
