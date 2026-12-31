; scripts/installer/uninstaller.nsh.template
; 由 scripts/build-gui.mjs 复制为 build/moss-uninstaller.nsh。
; 卸载器（单次编译，WriteUninstaller 生成）：
; - 交互模式：复制运行时到临时目录 → 启动 MOSS.exe --moss-uninstaller-ui 自绘界面 → 等待退出标记 → 清理；
; - worker / 静默模式：直接执行 un.MOSS_UninstallCore。

!ifndef UNINSTALL_SECTION_NAME
  !define UNINSTALL_SECTION_NAME "Uninstall"
!endif

; ---------------------------------------------------------------------------
; 卸载器辅助函数
; ---------------------------------------------------------------------------

Function un.MOSS_WriteProgress
  ${If} $mossProgressFile == ""
    Return
  ${EndIf}
  Push $R8
  Push $R9
  StrCpy $R9 0
  un_moss_wp_retry:
    IntOp $R9 $R9 + 1
    ClearErrors
    FileOpen $R8 "$mossProgressFile" w
    ${If} $R8 != ""
      FileWrite $R8 "$R0"
      FileClose $R8
      Pop $R9
      Pop $R8
      Return
    ${EndIf}
    ${If} $R9 >= 4
      Pop $R9
      Pop $R8
      Return
    ${EndIf}
    Sleep 40
    Goto un_moss_wp_retry
FunctionEnd

Function un.MOSS_Fail
  Push $R0
  Push $R1
  ${If} $mossUninstallWorker == 1
    StrCpy $R2 "-1|error:$R0"
    StrCpy $R0 $R2
    Call un.MOSS_WriteProgress
  ${Else}
    ${IfNot} ${Silent}
      MessageBox MB_OK|MB_ICONSTOP "$R1"
    ${EndIf}
  ${EndIf}
  Pop $R1
  Pop $R0
  SetErrorLevel 1
  Quit
FunctionEnd

Function un.MOSS_CheckRunning
  !insertmacro customCheckAppRunning
FunctionEnd

Function un.MOSS_BroadcastEnvChange
  System::Call 'user32::SendMessageTimeoutW(p 0xffff, i 0x001A, p 0, w "Environment", i 0x0002, i 2000, p 0) i .r9'
FunctionEnd

; 复制已安装的 Electron 运行时子集到目标目录（入参 $R0 = 目标目录）
Function un.MOSS_CopyUiRuntime
  CreateDirectory "$R0"
  CreateDirectory "$R0\locales"
  CreateDirectory "$R0\resources"
  ClearErrors
  CopyFiles /SILENT "$INSTDIR\*.exe" "$R0"
  CopyFiles /SILENT "$INSTDIR\*.dll" "$R0"
  CopyFiles /SILENT "$INSTDIR\*.pak" "$R0"
  CopyFiles /SILENT "$INSTDIR\*.bin" "$R0"
  CopyFiles /SILENT "$INSTDIR\*.dat" "$R0"
  CopyFiles /SILENT "$INSTDIR\*.json" "$R0"
  CopyFiles /SILENT "$INSTDIR\version" "$R0"
  CopyFiles /SILENT "$INSTDIR\LICENSE*" "$R0"
  CopyFiles /SILENT "$INSTDIR\locales\zh-CN.pak" "$R0\locales"
  CopyFiles /SILENT "$INSTDIR\locales\en-US.pak" "$R0\locales"
  CopyFiles /SILENT "$INSTDIR\resources\app.asar" "$R0\resources"
FunctionEnd

; 快速删除目录（robocopy 空目录镜像，失败回退 RMDir /r）；入参 $R0 = 目录
Function un.MOSS_RemoveDirFast
  ${If} $R0 == ""
    Return
  ${EndIf}
  ${IfNot} ${FileExists} "$R0"
    Return
  ${EndIf}
  InitPluginsDir
  CreateDirectory "$PLUGINSDIR\empty"
  nsExec::ExecToStack '"$SYSDIR\robocopy.exe" "$PLUGINSDIR\empty" "$R0" /MIR /NFL /NDL /NJH /NJS /NP /R:1 /W:1'
  Pop $R1
  Pop $R1
  RMDir "$R0"
  ${If} ${FileExists} "$R0"
    RMDir /r "$R0"
  ${EndIf}
FunctionEnd

; 启动自绘卸载界面（使用带 PID 的唯一工作目录，避免残留界面进程占用旧目录）
Function un.MOSS_LaunchUninstallUi
  ${IfNot} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
    Goto un_ui_fallback
  ${EndIf}
  ${IfNot} ${FileExists} "$INSTDIR\resources\app.asar"
    Goto un_ui_fallback
  ${EndIf}

  System::Call 'kernel32::GetCurrentProcessId() i .R1'
  StrCpy $R9 "$TEMP\MOSS-Uninstall-UI-$R1"
  RMDir /r "$TEMP\MOSS-Uninstall-UI"
  RMDir /r "$R9"
  StrCpy $R0 $R9
  Call un.MOSS_CopyUiRuntime
  ${IfNot} ${FileExists} "$R9\MOSS.exe"
    Goto un_ui_fallback_cleanup
  ${EndIf}
  ${IfNot} ${FileExists} "$R9\resources\app.asar"
    Goto un_ui_fallback_cleanup
  ${EndIf}

  StrCpy $mossProgressFile "$R9\progress.txt"
  StrCpy $mossUiExitFile "$R9\ui-exit.flag"

  ; 启动自绘卸载界面后立即退出：释放 ~nsu.tmp，供界面随后拉起的卸载 worker 正常复制运行。
  ; 临时运行时目录由界面退出时延迟清理（下方仍保留启动失败时的兜底清理）。
  StrCpy $R0 '"$R9\MOSS.exe" --moss-uninstaller-ui --moss-work-dir="$R9" --moss-dir="$INSTDIR" --moss-uninstaller="$INSTDIR\${UNINSTALL_FILENAME}" --moss-data-dir="$mossDataDir" --moss-data-env=$mossDataEnv --moss-progress="$mossProgressFile" --moss-exit-file="$mossUiExitFile"'
  Exec $R0
  Return

  un_ui_fallback_cleanup:
    RMDir /r "$R9"
  un_ui_fallback:
    MessageBox MB_YESNO|MB_ICONQUESTION "无法加载自绘卸载界面，是否继续卸载 MOSS？" /SD IDYES IDYES un_ui_fallback_go
    SetErrorLevel 0
    Quit
  un_ui_fallback_go:
    SetSilent silent
    Call un.MOSS_UninstallCore
    Quit
FunctionEnd

; ---------------------------------------------------------------------------
; --updated 原子移出/恢复（沿用 electron-builder 逻辑，跨卷失败由调用方兜底）
; ---------------------------------------------------------------------------

Function un.atomicRMDir
  Exch $R0
  Push $R1
  Push $R2
  Push $R3

  StrCpy $R3 "$INSTDIR$R0\*.*"
  FindFirst $R1 $R2 $R3

  loop:
    StrCmp $R2 "" break

    StrCmp $R2 "." continue
    StrCmp $R2 ".." continue

    IfFileExists "$INSTDIR$R0\$R2\*.*" isDir isNotDir

    isDir:
      CreateDirectory "$PLUGINSDIR\old-install$R0\$R2"

      Push "$R0\$R2"
      Call un.atomicRMDir
      Pop $R3

      ${If} $R3 != 0
        Goto done
      ${EndIf}

      Goto continue

    isNotDir:
      ClearErrors
      Rename "$INSTDIR$R0\$R2" "$PLUGINSDIR\old-install$R0\$R2"

      ; Ignore errors when renaming ourselves.
      StrCmp "$R0\$R2" "${UNINSTALL_FILENAME}" 0 +2
      ClearErrors

      IfErrors 0 +3
      StrCpy $R3 "$INSTDIR$R0\$R2"
      Goto done

    continue:
      FindNext $R1 $R2
      Goto loop

  break:
    StrCpy $R3 0

  done:
    FindClose $R1

    StrCpy $R0 $R3

    Pop $R3
    Pop $R2
    Pop $R1
    Exch $R0
FunctionEnd

Function un.restoreFiles
  Exch $R0
  Push $R1
  Push $R2
  Push $R3

  StrCpy $R3 "$PLUGINSDIR\old-install$R0\*.*"
  FindFirst $R1 $R2 $R3

  loop:
    StrCmp $R2 "" break

    StrCmp $R2 "." continue
    StrCmp $R2 ".." continue

    IfFileExists "$INSTDIR$R0\$R2\*.*" isDir isNotDir

    isDir:
      CreateDirectory "$INSTDIR$R0\$R2"

      Push "$R0\$R2"
      Call un.restoreFiles
      Pop $R3

      Goto continue

    isNotDir:
      Rename "$PLUGINSDIR\old-install$R0\$R2" "$INSTDIR$R0\$R2"

    continue:
      FindNext $R1 $R2
      Goto loop

  break:
    StrCpy $R0 0
    FindClose $R1

    Pop $R3
    Pop $R2
    Pop $R1
    Exch $R0
FunctionEnd

; ---------------------------------------------------------------------------
; 取消任务栏固定（沿用既有 PowerShell 实现）
; ---------------------------------------------------------------------------

Function un.MOSS_UnpinTaskbar
  ClearErrors
  ReadRegStr $R0 SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" ShortcutTaskbar
  ${If} $R0 != "1"
    Return
  ${EndIf}
  InitPluginsDir
  File /oname=$PLUGINSDIR\moss-pin-taskbar.ps1 "${PROJECT_DIR}\scripts\installer\moss-pin-taskbar.ps1"
  StrCpy $R6 "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe"
  ${If} ${FileExists} "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
    StrCpy $R6 "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
  ${EndIf}
  StrCpy $R7 "$oldDesktopLink"
  ${IfNot} ${FileExists} "$R7"
    StrCpy $R7 "$oldStartMenuLink"
  ${EndIf}
  ${IfNot} ${FileExists} "$R7"
    Return
  ${EndIf}
  nsExec::ExecToStack `"$R6" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\moss-pin-taskbar.ps1" -Shortcut "$R7" -Action unpin`
  Pop $R0
  Pop $R1
FunctionEnd

; ---------------------------------------------------------------------------
; 卸载核心流程（Section 唯一调用；fallback 也直接调用）
; ---------------------------------------------------------------------------

Function un.MOSS_UninstallCore
  InitPluginsDir
  SetDetailsPrint listonly
  !insertmacro setLinkVars

  ; 写入实际卸载 worker 的 PID（NSIS 卸载器会自我复制到 ~nsu.tmp 运行，父进程很快退出）
  ${If} $mossPidFile != ""
    System::Call 'kernel32::GetCurrentProcessId() i .R1'
    ClearErrors
    FileOpen $R0 "$mossPidFile" w
    ${If} $R0 != ""
      FileWrite $R0 "$R1"
      FileClose $R0
    ${EndIf}
  ${EndIf}

  StrCpy $R0 "2|prepare"
  Call un.MOSS_WriteProgress

  StrCpy $R0 "8|close-app"
  Call un.MOSS_WriteProgress
  Call un.MOSS_CheckRunning
  ${If} $R5 == 1
    StrCpy $R0 "close-app"
    StrCpy $R1 "无法完全关闭正在运行的 MOSS 进程，请手动结束后重试。"
    Call un.MOSS_Fail
  ${EndIf}

  ; 是否删除用户数据：界面勾选 > --delete-app-data > DELETE_APP_DATA_ON_UNINSTALL
  StrCpy $mossDeleteDataFlag 0
  ${If} $mossDeleteData == 1
    StrCpy $mossDeleteDataFlag 1
  ${ElseIf} ${isDeleteAppData}
    StrCpy $mossDeleteDataFlag 1
  ${ElseIf} ${isUpdated}
    StrCpy $mossDeleteDataFlag 0
  ${Else}
    !ifdef DELETE_APP_DATA_ON_UNINSTALL
      StrCpy $mossDeleteDataFlag 1
    !endif
  ${EndIf}

  StrCpy $R0 "15|files"
  Call un.MOSS_WriteProgress
  ${If} ${isUpdated}
    CreateDirectory "$PLUGINSDIR\old-install"
    Push ""
    Call un.atomicRMDir
    Pop $R0
    ${If} $R0 != 0
      Push ""
      Call un.restoreFiles
      Pop $R0
      ; 跨卷/占用导致原子移出失败：安装器已关闭应用，直接删除
      SetOutPath $TEMP
      RMDir /r "$INSTDIR"
    ${Else}
      RMDir /r "$PLUGINSDIR\old-install"
    ${EndIf}
  ${Else}
    SetOutPath $TEMP
    StrCpy $R0 "$INSTDIR"
    Call un.MOSS_RemoveDirFast
  ${EndIf}
  StrCpy $R0 "70|files"
  Call un.MOSS_WriteProgress

  Call un.MOSS_UnpinTaskbar
  StrCpy $R0 "75|shortcuts"
  Call un.MOSS_WriteProgress
  ${IfNot} ${isKeepShortcuts}
    WinShell::UninstAppUserModelId "${APP_ID}"
    !ifndef DO_NOT_CREATE_DESKTOP_SHORTCUT
      WinShell::UninstShortcut "$oldDesktopLink"
      Delete "$oldDesktopLink"
      Delete "$newDesktopLink"
    !endif
    !ifndef DO_NOT_CREATE_START_MENU_SHORTCUT
      WinShell::UninstShortcut "$oldStartMenuLink"
      Delete "$oldStartMenuLink"
      Delete "$newStartMenuLink"
      ReadRegStr $R1 SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" MenuDirectory
      ${IfNot} $R1 == ""
        RMDir "$SMPROGRAMS\$R1"
      ${EndIf}
    !endif
  ${EndIf}

  StrCpy $R0 "85|registry"
  Call un.MOSS_WriteProgress
  ${If} $mossDataEnv == 1
    DeleteRegValue HKCU "Environment" "MOSS_DATA_DIR"
    Call un.MOSS_BroadcastEnvChange
  ${EndIf}
  DeleteRegKey SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}"
  !ifdef UNINSTALL_REGISTRY_KEY_2
    DeleteRegKey SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY_2}"
  !endif
  DeleteRegKey SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}"
  DeleteRegKey HKCU "${INSTALL_REGISTRY_KEY}"

  StrCpy $R0 "92|data"
  Call un.MOSS_WriteProgress
  ${If} $mossDeleteDataFlag == 1
    ${If} $mossDataDir != ""
    ${AndIf} $mossDataDir != "$PROFILE"
      StrLen $R7 $mossDataDir
      ${If} $R7 > 4
        RMDir /r "$mossDataDir"
      ${EndIf}
    ${EndIf}
    ; 既有 AppData 清理逻辑
    ${If} $installMode == "all"
      SetShellVarContext current
    ${EndIf}
    RMDir /r "$APPDATA\${APP_FILENAME}"
    !ifdef APP_PRODUCT_FILENAME
      RMDir /r "$APPDATA\${APP_PRODUCT_FILENAME}"
    !endif
    !ifdef APP_PACKAGE_NAME
      RMDir /r "$APPDATA\${APP_PACKAGE_NAME}"
    !endif
    ${If} $installMode == "all"
      SetShellVarContext all
    ${EndIf}
  ${EndIf}

  System::Call 'shell32::SHChangeNotify(i, i, i, i) v (0x08000000, 0, 0, 0)'
  StrCpy $R0 "100|done"
  Call un.MOSS_WriteProgress
  SetErrorLevel 0
FunctionEnd

; ---------------------------------------------------------------------------
; 初始化与 Section
; ---------------------------------------------------------------------------

Function un.onInit
  SetRegView 64
  StrCpy $installMode all
  SetShellVarContext all
  StrCpy $mossWorker 0
  StrCpy $mossUninstallWorker 0
  StrCpy $mossProgressFile ""
  StrCpy $mossUiPid ""
  StrCpy $mossUiDir ""
  StrCpy $mossUiExitFile ""
  StrCpy $mossPidFile ""
  StrCpy $mossDeleteData 0
  StrCpy $mossDeleteDataFlag 0
  StrCpy $mossDataEnv 0
  StrCpy $mossDataDir ""

  ${StdUtils.TestParameter} $R0 "moss-uninstall-worker"
  ${If} $R0 == "true"
    StrCpy $mossUninstallWorker 1
  ${EndIf}
  ${StdUtils.GetParameter} $R0 "moss-progress" ""
  StrCpy $mossProgressFile $R0
  ${StdUtils.GetParameter} $R0 "moss-ui-pid" ""
  StrCpy $mossUiPid $R0
  ${StdUtils.GetParameter} $R0 "moss-ui-dir" ""
  StrCpy $mossUiDir $R0
  ${StdUtils.GetParameter} $R0 "moss-exit-file" ""
  StrCpy $mossUiExitFile $R0
  ${StdUtils.GetParameter} $R0 "moss-pid-file" ""
  StrCpy $mossPidFile $R0
  ${StdUtils.TestParameter} $R0 "moss-delete-data"
  ${If} $R0 == "true"
    StrCpy $mossDeleteData 1
  ${EndIf}

  ${GetParameters} $R0
  ${GetOptions} $R0 "/S" $R1
  ${IfNot} ${Errors}
    SetSilent silent
  ${EndIf}

  ReadRegStr $INSTDIR HKLM "${INSTALL_REGISTRY_KEY}" InstallLocation
  ${If} $INSTDIR == ""
    ReadRegStr $INSTDIR HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
  ${EndIf}
  ${If} $INSTDIR == ""
    StrCpy $INSTDIR "$EXEDIR"
  ${EndIf}

  ReadRegStr $R0 HKLM "${INSTALL_REGISTRY_KEY}" DataDirEnv
  ${If} $R0 == "1"
    StrCpy $mossDataEnv 1
  ${EndIf}
  ReadEnvStr $R0 "MOSS_DATA_DIR"
  ${If} $R0 != ""
    StrCpy $mossDataDir $R0
  ${Else}
    ClearErrors
    ReadRegStr $R0 HKLM "${INSTALL_REGISTRY_KEY}" DataDir
    ${If} $R0 != ""
      StrCpy $mossDataDir $R0
    ${Else}
      StrCpy $mossDataDir "$PROFILE\.moss"
    ${EndIf}
  ${EndIf}

  ${If} $mossUninstallWorker == 1
  ${OrIf} ${Silent}
    SetSilent silent
    Return
  ${EndIf}

  Call un.MOSS_LaunchUninstallUi
  SetErrorLevel 0
  Quit
FunctionEnd

Section "un.${UNINSTALL_SECTION_NAME}"
  SectionIn RO
  Call un.MOSS_UninstallCore
SectionEnd
