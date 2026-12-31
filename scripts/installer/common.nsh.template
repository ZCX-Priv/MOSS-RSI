; scripts/installer/common.nsh.template
; 由 scripts/build-gui.mjs 复制为 build/moss-common.nsh。
; 安装器/卸载器共用定义与宏（MOSS 自绘界面版，不使用任何 MUI 页面）。

!include "x64.nsh"
!include "WinVer.nsh"
!include "LogicLib.nsh"

; electron-builder 为安装器传入 MUI_ICON/MUI_UNICON（由 build/icon.png 转换出的 MOSS ico）。
; 本脚本不使用 MUI 页面，必须显式声明 Icon/UninstallIcon，否则 NSIS 编译器会使用默认图标。
!ifdef MUI_ICON
  Icon "${MUI_ICON}"
!endif
!ifdef MUI_UNICON
  UninstallIcon "${MUI_UNICON}"
!else
  !ifdef MUI_ICON
    UninstallIcon "${MUI_ICON}"
  !endif
!endif

BrandingText "${PRODUCT_NAME} ${VERSION}"
ShowUninstDetails hide
FileBufSize 64

Name "${PRODUCT_NAME}"

!define APP_EXECUTABLE_FILENAME "${PRODUCT_FILENAME}.exe"
!define UNINSTALL_FILENAME "Uninstall ${PRODUCT_FILENAME}.exe"

; ---- 全局变量（安装器与卸载器单次编译共享声明）----
Var newStartMenuLink
Var oldStartMenuLink
Var newDesktopLink
Var oldDesktopLink
Var oldShortcutName
Var oldMenuDirectory
Var appExe
Var launchLink

Var mossWorker
Var mossStageDir
Var mossInstallDir
Var mossDataDir
Var mossProgressFile
Var mossUiPid
Var mossUiDir
Var mossWorkDir
Var mossPrefetch
Var mossCleanup
Var mossTouched
Var mossPayload
Var mossOptDesktop
Var mossOptStartMenu
Var mossOptTaskbar
Var mossDataLocked
Var mossDataEnv
Var mossExisting
Var mossOldDir
Var mossPidFile

Var mossUninstallWorker
Var mossDeleteData
Var mossDeleteDataFlag
Var mossUiExitFile

!macro quitSuccess
  SetErrorLevel 0
  Quit
!macroend

; 单实例互斥（不依赖 MUI / allowOnlyOneInstallerInstance）
!macro MOSS_SINGLE_INSTANCE
  System::Call 'kernel32::CreateMutex(p 0, i 1, t"${APP_GUID}")?e'
  Pop $0
  ${If} $0 == 183
    MessageBox MB_OK|MB_ICONINFORMATION "MOSS 安装程序已在运行。"
    Abort
  ${EndIf}
!macroend

!macro check64BitAndSetRegView
  ${If} ${IsWin2000}
  ${OrIf} ${IsWinME}
  ${OrIf} ${IsWinXP}
  ${OrIf} ${IsWinVista}
    MessageBox MB_OK "MOSS 需要 Windows 7 或更高版本。"
    Quit
  ${EndIf}

  ${If} ${RunningX64}
    SetRegView 64
  ${Else}
    !ifndef APP_32
      MessageBox MB_OK|MB_ICONEXCLAMATION "MOSS 需要 64 位 Windows。"
      Quit
    !endif
  ${EndIf}
!macroend

; 旧版/新版快捷方式路径变量（沿用 electron-builder 约定）
!macro setLinkVars
  ReadRegStr $oldShortcutName SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" ShortcutName
  ${If} $oldShortcutName == ""
    StrCpy $oldShortcutName "${PRODUCT_FILENAME}"
  ${EndIf}
  StrCpy $oldDesktopLink "$DESKTOP\$oldShortcutName.lnk"
  StrCpy $newDesktopLink "$DESKTOP\${SHORTCUT_NAME}.lnk"

  ReadRegStr $oldMenuDirectory SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" MenuDirectory
  ${If} $oldMenuDirectory == ""
    StrCpy $oldStartMenuLink "$SMPROGRAMS\$oldShortcutName.lnk"
  ${Else}
    StrCpy $oldStartMenuLink "$SMPROGRAMS\$oldMenuDirectory\$oldShortcutName.lnk"
  ${EndIf}

  !ifdef MENU_FILENAME
    StrCpy $newStartMenuLink "$SMPROGRAMS\${MENU_FILENAME}\${SHORTCUT_NAME}.lnk"
  !else
    StrCpy $newStartMenuLink "$SMPROGRAMS\${SHORTCUT_NAME}.lnk"
  !endif
!macroend

!macro StartApp
  Var /GLOBAL startAppArgs
  ${If} ${isUpdated}
    StrCpy $startAppArgs "--updated"
  ${Else}
    StrCpy $startAppArgs ""
  ${EndIf}
  ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" "$startAppArgs"
!macroend

; ---------------------------------------------------------------------------
; 安装/卸载前检查并关闭已运行的 MOSS 进程
; 结果：$R5 = 0 成功（或无需处理），1 失败
; - 快速路径：MOSS.exe / bun.exe 均未运行时直接返回，不启动 PowerShell；
; - PowerShell 通过 -StatusFile 写状态（OK/BUSY）：区分「脚本判定有残留」与「脚本未正常执行」；
; - 脚本未正常执行且目标目录无旧程序文件时视为无需关闭（避免假失败）；
; - worker / 静默模式不弹对话框，失败由调用方写入错误进度并退出。
; ---------------------------------------------------------------------------
!macro customCheckAppRunning
  StrCpy $R5 0
  nsProcess::_FindProcess "MOSS.exe"
  Pop $R0
  StrCmp $R0 0 moss_check_run
  nsProcess::_FindProcess "bun.exe"
  Pop $R0
  StrCmp $R0 0 moss_check_run moss_check_done

  moss_check_run:
  InitPluginsDir
  File /oname=$PLUGINSDIR\moss-check-running.ps1 "${PROJECT_DIR}\scripts\installer\moss-check-running.ps1"
  StrCpy $R8 0
  moss_check_loop:
  IntOp $R8 $R8 + 1
  DetailPrint "正在检查并关闭已运行的 MOSS 进程..."
  System::Call 'kernel32::GetCurrentProcessId() i .R7'
  StrCpy $R6 "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe"
  ${If} ${FileExists} "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
    StrCpy $R6 "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
  ${EndIf}
  StrCpy $R2 ""
  ${If} $mossUiPid != ""
    StrCpy $R2 " -UiPid $mossUiPid"
  ${EndIf}
  StrCpy $R3 ""
  ${If} $mossUiDir != ""
    StrCpy $R3 " -IgnoreDir $\"$mossUiDir$\""
  ${EndIf}
  Delete "$PLUGINSDIR\moss-check.status"
  nsExec::ExecToStack `"$R6" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\moss-check-running.ps1" "$INSTDIR" "$R7"$R2$R3 -StatusFile "$PLUGINSDIR\moss-check.status"`
  Pop $R0
  Pop $R1
  ${If} $R0 == 0
    Goto moss_check_ok
  ${EndIf}
  ${IfNot} ${FileExists} "$PLUGINSDIR\moss-check.status"
    ${IfNot} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
      Goto moss_check_ok
    ${EndIf}
  ${EndIf}
  ${If} $mossWorker == 1
  ${OrIf} $mossUninstallWorker == 1
  ${OrIf} ${Silent}
    StrCpy $R5 1
    Goto moss_check_done
  ${EndIf}
  MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "无法完全关闭正在运行的 MOSS 进程，请手动结束后重试。" /SD IDCANCEL IDRETRY moss_check_loop
  StrCpy $R5 1
  Goto moss_check_done
  moss_check_ok:
  Delete "$PLUGINSDIR\moss-check.status"
  moss_check_done:
!macroend
