; scripts/installer/install-functions.nsh.template
; 由 scripts/build-gui.mjs 复制为 build/moss-install-functions.nsh。
; 在 installer.nsi 的 installUtil.nsh 之后、Section 之前 include。

!include "installer.nsh"

; ---------------------------------------------------------------------------
; 进度文件与错误处理
; ---------------------------------------------------------------------------

; 规范化目录：去首尾空白与首尾引号、去结尾反斜杠（保留 X:\），避免命令行 `--moss-xxx="D:\foo\"` 引号转义。
; 入参/出参均为 $R0；使用 $R1-$R3。
Function MOSS_NormalizeDir
  moss_nd_lead:
    StrCpy $R1 $R0 1
    ${If} $R1 == " "
    ${OrIf} $R1 == "$\t"
      StrCpy $R0 $R0 "" 1
      Goto moss_nd_lead
    ${EndIf}
  moss_nd_trail:
    StrLen $R2 $R0
    ${If} $R2 == 0
      Return
    ${EndIf}
    StrCpy $R1 $R0 1 -1
    ${If} $R1 == " "
    ${OrIf} $R1 == "$\t"
      StrCpy $R0 $R0 -1
      Goto moss_nd_trail
    ${EndIf}
  StrCpy $R1 $R0 1
  ${If} $R1 == '"'
  ${OrIf} $R1 == "'"
    StrLen $R2 $R0
    StrCpy $R3 $R0 1 -1
    ${If} $R2 > 1
    ${AndIf} $R3 == $R1
      StrCpy $R0 $R0 -2 1
    ${EndIf}
  ${EndIf}
  moss_nd_cut:
    StrLen $R2 $R0
    ${If} $R2 <= 3
      Goto moss_nd_done
    ${EndIf}
    StrCpy $R1 $R0 1 -1
    ${If} $R1 == "\"
    ${OrIf} $R1 == "/"
      StrCpy $R0 $R0 -1
      Goto moss_nd_cut
    ${EndIf}
  moss_nd_done:
  StrLen $R2 $R0
  ${If} $R2 == 3
    StrCpy $R1 $R0 1 2
    ${If} $R1 == "/"
      StrCpy $R0 $R0 2
      StrCpy $R0 "$R0\"
    ${EndIf}
  ${EndIf}
FunctionEnd

; $R0 = "percent|stage" 或 "-1|error:<code>"；保护 $R8/$R9，不破坏 $R0-$R9
; 使用覆盖写单行（NSIS 的 FileOpen a 实测并不追加到末尾，会覆盖文件开头导致进度停在旧值）
Function MOSS_WriteProgress
  ${If} $mossProgressFile == ""
    Return
  ${EndIf}
  Push $R8
  Push $R9
  StrCpy $R9 0
  moss_wp_retry:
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
    Goto moss_wp_retry
FunctionEnd

; $R0 = 错误码；$R1 = 非 worker 时的对话框提示文本
Function MOSS_Fail
  Push $R0
  Push $R1
  ${If} $mossWorker == 1
    ; 自动清理本次写入的半成品安装目录（close-app / remove-old 阶段尚未修改目标目录）
    ${If} $R0 != "close-app"
    ${AndIf} $R0 != "remove-old"
    ${AndIf} $mossWorkDir != ""
    ${AndIf} ${FileExists} "$mossWorkDir\target-touched.flag"
      ${If} $mossInstallDir != ""
        RMDir /r "$mossInstallDir"
      ${EndIf}
    ${EndIf}
    StrCpy $R2 "-1|error:$R0"
    StrCpy $R0 $R2
    Call MOSS_WriteProgress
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

Function MOSS_CheckRunning
  !insertmacro customCheckAppRunning
FunctionEnd

; ---------------------------------------------------------------------------
; 默认值读取（快捷方式 / 数据目录）
; ---------------------------------------------------------------------------

Function MOSS_LoadShortcutDefaults
  StrCpy $mossOptDesktop 1
  StrCpy $mossOptStartMenu 1
  StrCpy $mossOptTaskbar 1

  ClearErrors
  ReadRegStr $R0 HKLM "${INSTALL_REGISTRY_KEY}" ShortcutDesktop
  ${If} $R0 == ""
    ClearErrors
    ReadRegStr $R0 HKCU "${INSTALL_REGISTRY_KEY}" ShortcutDesktop
  ${EndIf}
  ${If} $R0 == "0"
    StrCpy $mossOptDesktop 0
  ${EndIf}

  ClearErrors
  ReadRegStr $R0 HKLM "${INSTALL_REGISTRY_KEY}" ShortcutStartMenu
  ${If} $R0 == ""
    ClearErrors
    ReadRegStr $R0 HKCU "${INSTALL_REGISTRY_KEY}" ShortcutStartMenu
  ${EndIf}
  ${If} $R0 == "0"
    StrCpy $mossOptStartMenu 0
  ${EndIf}

  ClearErrors
  ReadRegStr $R0 HKLM "${INSTALL_REGISTRY_KEY}" ShortcutTaskbar
  ${If} $R0 == ""
    ClearErrors
    ReadRegStr $R0 HKCU "${INSTALL_REGISTRY_KEY}" ShortcutTaskbar
  ${EndIf}
  ${If} $R0 == "0"
    StrCpy $mossOptTaskbar 0
  ${EndIf}
FunctionEnd

Function MOSS_ComputeDataDirDefaults
  ; 是否已存在安装（HKLM 或 HKCU）
  StrCpy $mossExisting 0
  ClearErrors
  ReadRegStr $R0 HKLM "${INSTALL_REGISTRY_KEY}" InstallLocation
  ${If} $R0 != ""
    StrCpy $mossExisting 1
  ${Else}
    ClearErrors
    ReadRegStr $R0 HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
    ${If} $R0 != ""
      StrCpy $mossExisting 1
    ${EndIf}
  ${EndIf}

  StrCpy $mossDataLocked 0
  StrCpy $mossDataDir "$PROFILE\.moss"

  ; 环境变量 MOSS_DATA_DIR 优先
  ReadEnvStr $R0 "MOSS_DATA_DIR"
  ${If} $R0 != ""
    StrCpy $mossDataDir $R0
    StrCpy $mossDataLocked 1
  ${Else}
    ; 注册表记录的数据目录
    ClearErrors
    ReadRegStr $R0 HKLM "${INSTALL_REGISTRY_KEY}" DataDirEnv
    ${If} $R0 == "1"
      ClearErrors
      ReadRegStr $R1 HKLM "${INSTALL_REGISTRY_KEY}" DataDir
      ${If} $R1 != ""
        StrCpy $mossDataDir $R1
        StrCpy $mossDataLocked 1
      ${EndIf}
    ${EndIf}
  ${EndIf}

  ; 升级安装时锁定数据目录
  ${If} $mossExisting == 1
    StrCpy $mossDataLocked 1
  ${EndIf}

  StrCpy $R0 $mossDataDir
  Call MOSS_NormalizeDir
  StrCpy $mossDataDir $R0
FunctionEnd

; ---------------------------------------------------------------------------
; 界面运行时准备、prefetch 与取消清理
; ---------------------------------------------------------------------------

; 交互模式：静默解压界面运行时（仅 Electron + app.asar）并启动 Electron 自绘界面。
; 使用带 PID 的唯一工作目录，避免残留界面进程占用旧目录导致覆盖失败。
Function MOSS_LaunchUiBootstrap
  SetSilent silent
  InitPluginsDir
  System::Call 'kernel32::GetCurrentProcessId() i .R0'
  StrCpy $mossWorkDir "$TEMP\MOSS-Install-$R0"
  RMDir /r "$TEMP\MOSS-Install"
  ; 清理历史残留的唯一工作目录（若其 ui\MOSS.exe 可删除说明对应界面未运行；失败则跳过，避免破坏运行中的界面）
  FindFirst $R1 $R2 "$TEMP\MOSS-Install-*"
  moss_cleanup_old_work:
    ${If} $R2 == ""
      Goto moss_cleanup_old_work_done
    ${EndIf}
    ${If} $R2 != "."
    ${AndIf} $R2 != ".."
      ClearErrors
      Delete "$TEMP\$R2\ui\MOSS.exe"
      ${IfNot} ${Errors}
        RMDir /r "$TEMP\$R2"
      ${EndIf}
    ${EndIf}
    FindNext $R1 $R2
    Goto moss_cleanup_old_work
  moss_cleanup_old_work_done:
  FindClose $R1
  RMDir /r "$mossWorkDir"
  CreateDirectory "$mossWorkDir"
  CreateDirectory "$mossWorkDir\ui"
  SetOutPath $PLUGINSDIR
  !ifdef COMPRESS
    SetCompress off
  !endif
  File /oname=moss-ui.7z "${PROJECT_DIR}\build\installer-assets\moss-ui.7z"
  !ifdef COMPRESS
    SetCompress "${COMPRESS}"
  !endif
  SetOutPath "$mossWorkDir\ui"
  Nsis7z::Extract "$PLUGINSDIR\moss-ui.7z"
  Delete "$PLUGINSDIR\moss-ui.7z"
  SetOutPath $TEMP
  ${IfNot} ${FileExists} "$mossWorkDir\ui\MOSS.exe"
    Goto moss_bootstrap_fail
  ${EndIf}
  ${IfNot} ${FileExists} "$mossWorkDir\ui\resources\app.asar"
    Goto moss_bootstrap_fail
  ${EndIf}
  StrCpy $R0 $INSTDIR
  Call MOSS_NormalizeDir
  StrCpy $INSTDIR $R0
  StrCpy $R0 $mossDataDir
  Call MOSS_NormalizeDir
  StrCpy $mossDataDir $R0
  StrCpy $R0 '"$mossWorkDir\ui\MOSS.exe" --moss-installer-ui --moss-work-dir="$mossWorkDir" --moss-setup="$EXEPATH" --moss-install-dir="$INSTDIR" --moss-data-dir="$mossDataDir" --moss-existing=$mossExisting --moss-data-locked=$mossDataLocked --moss-shortcut-desktop=$mossOptDesktop --moss-shortcut-startmenu=$mossOptStartMenu --moss-shortcut-taskbar=$mossOptTaskbar'
  Exec $R0
  SetErrorLevel 0
  Return

  moss_bootstrap_fail:
    MessageBox MB_OK|MB_ICONSTOP "安装界面准备失败，请确认磁盘空间充足且临时目录可写后重试。"
    RMDir /r "$mossWorkDir"
    SetErrorLevel 1
    Quit
FunctionEnd

; 获取文件字节数：入参 $R0 = 文件路径；输出 $R1 = 字节数（失败 0）；使用 $R2-$R4。
; 仅用于 < 4GB 的 payload 归档（GetFileSize 返回低 32 位）。
Function MOSS_GetFileSize
  StrCpy $R1 0
  System::Call 'kernel32::CreateFileW(w "$R0", i 0x80000000, i 7, p 0, i 3, i 0x80, p 0) p .R2'
  ${If} $R2 == -1
    Return
  ${EndIf}
  ${If} $R2 == 0
    Return
  ${EndIf}
  System::Call 'kernel32::GetFileSize(p R2, p 0) i .R3'
  System::Call 'kernel32::CloseHandle(p R2)'
  StrCpy $R1 $R3
FunctionEnd

; 后台预释放应用主体归档到 workDir（由 Electron 首屏期间拉起，避免 worker 阶段阻塞）。
; 写入 payload.ready 时记录文件字节数，供主进程与 worker 校验完整性。
Function MOSS_PrefetchPayload
  SetSilent silent
  ${If} $mossWorkDir == ""
    StrCpy $mossWorkDir "$TEMP\MOSS-Install"
  ${EndIf}
  CreateDirectory "$mossWorkDir"
  Delete "$mossWorkDir\payload.ready"
  Delete "$mossWorkDir\payload.7z"
  SetOutPath "$mossWorkDir"
  !ifdef COMPRESS
    SetCompress off
  !endif
  File /oname=payload.7z "${PROJECT_DIR}\build\installer-assets\moss-payload.7z"
  !ifdef COMPRESS
    SetCompress "${COMPRESS}"
  !endif
  SetOutPath $TEMP
  StrCpy $R1 0
  ${If} ${FileExists} "$mossWorkDir\payload.7z"
    StrCpy $R0 "$mossWorkDir\payload.7z"
    Call MOSS_GetFileSize
  ${EndIf}
  ${If} $R1 > 0
    ClearErrors
    FileOpen $R0 "$mossWorkDir\payload.ready" w
    ${If} $R0 != ""
      FileWrite $R0 "$R1"
      FileClose $R0
      SetErrorLevel 0
    ${Else}
      SetErrorLevel 1
    ${EndIf}
  ${Else}
    SetErrorLevel 1
  ${EndIf}
FunctionEnd

; 校验 prefetch 的 payload 归档：存在且大小与 payload.ready 记录一致。
; 入参 $R0 = 候选 payload 路径；输出 $R1 = 1 有效 / 0 无效；使用 $R2-$R5。
Function MOSS_ValidatePayload
  StrCpy $R1 0
  ${If} $R0 == ""
    Return
  ${EndIf}
  ${If} $mossWorkDir == ""
    Return
  ${EndIf}
  ${IfNot} ${FileExists} "$R0"
    Return
  ${EndIf}
  ${IfNot} ${FileExists} "$mossWorkDir\payload.ready"
    Return
  ${EndIf}
  StrCpy $R5 ""
  ClearErrors
  FileOpen $R3 "$mossWorkDir\payload.ready" r
  ${If} $R3 == ""
    Return
  ${EndIf}
  FileRead $R3 $R5
  FileClose $R3
  StrCpy $R5 $R5 20
  Call MOSS_GetFileSize
  ${If} $R1 > 0
  ${AndIf} $R5 == $R1
    StrCpy $R1 1
  ${Else}
    StrCpy $R1 0
  ${EndIf}
FunctionEnd

; 准备目标目录：清理旧目录；无法删除时同卷重命名为 .moss-old（慢删除移到安装完成之后）。
; 输出 $R1 = 0 成功 / 1 失败；$mossOldDir 记录被移走的旧目录。使用 $R2-$R4。
Function MOSS_PrepareTargetDir
  StrCpy $mossOldDir ""
  StrCpy $R1 0
  ${IfNot} ${FileExists} "$INSTDIR"
    CreateDirectory "$INSTDIR"
    ${IfNot} ${FileExists} "$INSTDIR"
      StrCpy $R1 1
    ${EndIf}
    Return
  ${EndIf}
  RMDir /r "$INSTDIR"
  ; 旧关键程序文件仍存在才需要整目录移走；仅剩无关残留文件不影响新文件解压
  ${If} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
  ${OrIf} ${FileExists} "$INSTDIR\${UNINSTALL_FILENAME}"
  ${OrIf} ${FileExists} "$INSTDIR\resources\app.asar"
    StrCpy $R2 "$INSTDIR.moss-old"
    ${If} ${FileExists} "$R2"
      RMDir /r "$R2"
    ${EndIf}
    ${If} ${FileExists} "$R2"
      System::Call 'kernel32::GetCurrentProcessId() i .R3'
      StrCpy $R2 "$INSTDIR.moss-old-$R3"
    ${EndIf}
    StrCpy $R4 0
    moss_pt_loop:
      IntOp $R4 $R4 + 1
      ClearErrors
      Rename "$INSTDIR" "$R2"
      ${IfNot} ${Errors}
        StrCpy $mossOldDir "$R2"
        CreateDirectory "$INSTDIR"
        StrCpy $R1 0
        Return
      ${EndIf}
      ${If} $R4 >= 3
        StrCpy $R1 1
        Return
      ${EndIf}
      Sleep 300
      RMDir /r "$INSTDIR"
      ${IfNot} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
      ${AndIfNot} ${FileExists} "$INSTDIR\${UNINSTALL_FILENAME}"
      ${AndIfNot} ${FileExists} "$INSTDIR\resources\app.asar"
        Goto moss_pt_ok
      ${EndIf}
      Goto moss_pt_loop
  ${EndIf}
  moss_pt_ok:
  CreateDirectory "$INSTDIR"
  StrCpy $R1 0
FunctionEnd

; 安装完成（100|done）之后执行：任务栏固定（尽力而为）与清理旧目录残留，不阻塞完成页。
Function MOSS_PostInstall
  Call MOSS_PinTaskbarIfNeeded
  ${If} $mossOldDir != ""
    ${If} ${FileExists} "$mossOldDir"
      RMDir /r "$mossOldDir"
    ${EndIf}
  ${EndIf}
  ${If} ${FileExists} "$INSTDIR.moss-old"
    RMDir /r "$INSTDIR.moss-old"
  ${EndIf}
FunctionEnd

; 取消安装后的清理：删除本次写入的安装目录/快捷方式/注册表/环境变量与临时文件。
Function MOSS_Cleanup
  SetSilent silent
  SetShellVarContext all
  StrCpy $installMode all
  !insertmacro setLinkVars
  ${If} $mossTouched == 1
    ${If} $mossInstallDir != ""
      RMDir /r "$mossInstallDir"
      RMDir /r "$mossInstallDir.moss-old"
    ${EndIf}
    ${If} $newDesktopLink != ""
      Delete "$newDesktopLink"
    ${EndIf}
    ${If} $oldDesktopLink != ""
      Delete "$oldDesktopLink"
    ${EndIf}
    ${If} $newStartMenuLink != ""
      Delete "$newStartMenuLink"
    ${EndIf}
    ${If} $oldStartMenuLink != ""
      Delete "$oldStartMenuLink"
    ${EndIf}
    !ifndef DO_NOT_CREATE_START_MENU_SHORTCUT
      !ifdef MENU_FILENAME
        Delete "$SMPROGRAMS\${MENU_FILENAME}\${SHORTCUT_NAME}.lnk"
        RMDir "$SMPROGRAMS\${MENU_FILENAME}"
      !endif
    !endif

    ClearErrors
    ReadRegStr $R7 SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" DataDirEnv
    ${If} $R7 == "1"
      DeleteRegValue HKCU "Environment" "MOSS_DATA_DIR"
      Call MOSS_BroadcastEnvChange
    ${EndIf}

    DeleteRegKey SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}"
    !ifdef UNINSTALL_REGISTRY_KEY_2
      DeleteRegKey SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY_2}"
    !endif
    DeleteRegKey SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}"
    DeleteRegKey HKCU "${INSTALL_REGISTRY_KEY}"
    DeleteRegKey HKCU "${UNINSTALL_REGISTRY_KEY}"
    !ifdef UNINSTALL_REGISTRY_KEY_2
      DeleteRegKey HKCU "${UNINSTALL_REGISTRY_KEY_2}"
    !endif
    System::Call 'shell32::SHChangeNotify(i, i, i, i) v (0x08000000, 0, 0, 0)'

    ; 任务栏取消固定放在关键清理之后（慢操作不阻塞注册表/快捷方式清理）
    InitPluginsDir
    File /oname=$PLUGINSDIR\moss-pin-taskbar.ps1 "${PROJECT_DIR}\scripts\installer\moss-pin-taskbar.ps1"
    StrCpy $R6 "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe"
    ${If} ${FileExists} "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
      StrCpy $R6 "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
    ${EndIf}
    StrCpy $R7 "$newDesktopLink"
    ${IfNot} ${FileExists} "$R7"
      StrCpy $R7 "$newStartMenuLink"
    ${EndIf}
    ${If} ${FileExists} "$R7"
      nsExec::ExecToStack `"$R6" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\moss-pin-taskbar.ps1" -Shortcut "$R7" -Action unpin`
      Pop $R0
      Pop $R1
    ${EndIf}
  ${EndIf}

  ${If} $mossWorkDir != ""
    RMDir /r "$mossWorkDir\stage"
    Delete "$mossWorkDir\payload.7z"
    Delete "$mossWorkDir\payload.ready"
    Delete "$mossWorkDir\progress.txt"
    Delete "$mossWorkDir\target-touched.flag"
  ${EndIf}
FunctionEnd

; ---------------------------------------------------------------------------
; 旧版本卸载（不弹对话框；结果 $R5 = 0 成功 / 1 失败）
; 传入栈顶 rootKey：SHELL_CONTEXT 或 HKEY_CURRENT_USER
; 说明：不向旧卸载器传递 --updated，避免旧版跨卷原子重命名失败；旧版卸载器
; 在未定义 DELETE_APP_DATA_ON_UNINSTALL 时不会删除用户数据。
; ---------------------------------------------------------------------------

Function GetInQuotes
  Exch $R0
  Push $R1
  Push $R2
  Push $R3

  StrCpy $R2 -1
  IntOp $R2 $R2 + 1
  moss_giq_loop1:
    StrCpy $R3 $R0 1 $R2
    StrCmp $R3 "" moss_giq_empty 0
    StrCmp $R3 '"' moss_giq_found1 0
    Goto moss_giq_loop1
  moss_giq_empty:
    StrCpy $R0 ""
    Goto moss_giq_done
  moss_giq_found1:
    IntOp $R2 $R2 + 1
    StrCpy $R0 $R0 "" $R2
    StrCpy $R2 0
  moss_giq_loop2:
    StrCpy $R3 $R0 1 $R2
    StrCmp $R3 "" moss_giq_finish 0
    StrCmp $R3 '"' moss_giq_found2 0
    IntOp $R2 $R2 + 1
    Goto moss_giq_loop2
  moss_giq_found2:
    StrCpy $R0 $R0 $R2
    Goto moss_giq_done
  moss_giq_finish:
    StrCpy $R0 ""
  moss_giq_done:
  Pop $R3
  Pop $R2
  Pop $R1
  Exch $R0
FunctionEnd

Function GetFileParent
  Exch $R0
  Push $R1
  Push $R2
  Push $R3

  StrCpy $R1 0
  StrLen $R2 $R0

  moss_gfp_loop:
    IntOp $R1 $R1 + 1
    IntCmp $R1 $R2 moss_gfp_get 0 moss_gfp_get
    StrCpy $R3 $R0 1 -$R1
    StrCmp $R3 "\" moss_gfp_get
    Goto moss_gfp_loop

  moss_gfp_get:
    StrCpy $R0 $R0 -$R1
    Pop $R3
    Pop $R2
    Pop $R1
    Exch $R0
FunctionEnd

; 旧版本清理（保留「先卸载旧版再安装」语义）：
; - 旧卸载器存在时静默执行，最多等待 60 秒，超时强制结束；
; - 旧卸载器缺失/失败/超时不再导致安装失败：旧目录由 MOSS_PrepareTargetDir 处理，
;   其他目录的旧版尽力删除/移走，HKCU 旧快捷方式与旧注册表键一并清理；
; - 结果 $R5 恒为 0（目标目录无法清理由调用方 MOSS_PrepareTargetDir 报 remove-old）。
; 传入栈顶 rootKey：SHELL_CONTEXT 或 HKEY_CURRENT_USER
Function MOSS_UninstallOldVersion
  Exch $R0 ; rootKey
  Push $R1
  Push $R2
  Push $R3
  Push $R4
  Push $R6
  Push $R7
  Push $R8
  StrCpy $R5 0

  StrCpy $R1 ""
  ${If} $R0 == "SHELL_CONTEXT"
    ClearErrors
    ReadRegStr $R1 SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}" UninstallString
    !ifdef UNINSTALL_REGISTRY_KEY_2
      ${If} $R1 == ""
        ClearErrors
        ReadRegStr $R1 SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY_2}" UninstallString
      ${EndIf}
    !endif
  ${ElseIf} $R0 == "HKEY_CURRENT_USER"
    ClearErrors
    ReadRegStr $R1 HKEY_CURRENT_USER "${UNINSTALL_REGISTRY_KEY}" UninstallString
    !ifdef UNINSTALL_REGISTRY_KEY_2
      ${If} $R1 == ""
        ClearErrors
        ReadRegStr $R1 HKEY_CURRENT_USER "${UNINSTALL_REGISTRY_KEY_2}" UninstallString
      ${EndIf}
    !endif
  ${EndIf}
  StrCpy $R2 ""
  ${If} $R1 != ""
    Push $R1
    Call GetInQuotes
    Pop $R2 ; 卸载器路径
  ${EndIf}
  StrCpy $R3 ""
  ${If} $R0 == "SHELL_CONTEXT"
    ClearErrors
    ReadRegStr $R3 SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" InstallLocation
  ${ElseIf} $R0 == "HKEY_CURRENT_USER"
    ClearErrors
    ReadRegStr $R3 HKEY_CURRENT_USER "${INSTALL_REGISTRY_KEY}" InstallLocation
  ${EndIf}
  ${If} $R3 == ""
  ${AndIf} $R2 != ""
    Push $R2
    Call GetFileParent
    Pop $R3
  ${EndIf}
  ; 规范化旧目录与卸载器路径（MOSS_NormalizeDir 入参/出参为 $R0，并使用 $R1-$R3；先保存）
  StrCpy $R4 $R0
  StrCpy $R6 $R2
  StrCpy $R7 $R3
  StrCpy $R0 $R7
  Call MOSS_NormalizeDir
  StrCpy $R3 $R0
  StrCpy $R0 $R6
  Call MOSS_NormalizeDir
  StrCpy $R2 $R0
  StrCpy $R0 $R4

  ; 执行旧卸载器（存在时）；等待其退出最多 60 秒
  ${If} $R2 != ""
  ${AndIf} ${FileExists} "$R2"
    ${If} $R0 == "HKEY_CURRENT_USER"
      StrCpy $R4 "/currentuser"
    ${Else}
      StrCpy $R4 "/allusers"
    ${EndIf}
    InitPluginsDir
    StrCpy $R6 "$PLUGINSDIR\old-uninstaller.exe"
    ClearErrors
    CopyFiles /SILENT "$R2" "$R6"
    ${If} ${Errors}
      StrCpy $R6 "$R2"
    ${EndIf}
    StrCpy $R8 "old-uninstaller.exe"
    ${If} $R6 == $R2
      StrCpy $R8 "Uninstall MOSS.exe"
    ${EndIf}
    StrCpy $R7 ""
    ${If} $R3 != ""
      StrCpy $R7 " _?=$R3"
    ${EndIf}
    ClearErrors
    Exec '"$R6" /S /KEEP_APP_DATA $R4$R7'
    ${If} ${Errors}
      ClearErrors
      Exec '"$R2" /S /KEEP_APP_DATA $R4$R7'
      ${If} ${Errors}
        StrCpy $R8 ""
      ${EndIf}
    ${EndIf}
    ${If} $R8 != ""
      StrCpy $R1 0
      moss_old_wait:
        Sleep 500
        IntOp $R1 $R1 + 1
        nsProcess::_FindProcess "$R8"
        Pop $R4
        ${If} $R4 != 0
          Goto moss_old_waited
        ${EndIf}
        ${If} $R1 >= 120
          nsExec::ExecToStack '"$SYSDIR\taskkill.exe" /IM "$R8" /T /F'
          Pop $R4
          Pop $R4
          Sleep 500
          Goto moss_old_waited
        ${EndIf}
        Goto moss_old_wait
      moss_old_waited:
    ${EndIf}
  ${EndIf}

  ; 旧版安装在其他目录（不是本次目标目录）：尽力清理，不影响新安装
  ${If} $R3 != ""
  ${AndIf} $R3 != $INSTDIR
  ${AndIf} ${FileExists} "$R3"
    RMDir /r "$R3"
    ${If} ${FileExists} "$R3"
      RMDir /r "$R3.moss-old"
      ClearErrors
      Rename "$R3" "$R3.moss-old"
    ${EndIf}
  ${EndIf}

  ; HKCU（旧 per-user 安装）额外清理：迁移数据目录标记、删除用户快捷方式与旧注册表键
  ${If} $R0 == "HKEY_CURRENT_USER"
    ClearErrors
    ReadRegStr $R1 HKCU "${INSTALL_REGISTRY_KEY}" DataDirEnv
    ${If} $R1 == "1"
      ClearErrors
      ReadRegStr $R6 HKLM "${INSTALL_REGISTRY_KEY}" DataDirEnv
      ${If} $R6 == ""
        ClearErrors
        ReadRegStr $R7 HKCU "${INSTALL_REGISTRY_KEY}" DataDir
        ${If} $R7 != ""
          WriteRegStr HKLM "${INSTALL_REGISTRY_KEY}" DataDirEnv "1"
          WriteRegStr HKLM "${INSTALL_REGISTRY_KEY}" DataDir "$R7"
        ${EndIf}
      ${EndIf}
    ${EndIf}
    ClearErrors
    ReadRegStr $R6 HKCU "${INSTALL_REGISTRY_KEY}" ShortcutName
    ${If} $R6 == ""
      StrCpy $R6 "${PRODUCT_FILENAME}"
    ${EndIf}
    ClearErrors
    ReadRegStr $R7 HKCU "${INSTALL_REGISTRY_KEY}" MenuDirectory
    SetShellVarContext current
    ${If} ${FileExists} "$DESKTOP\$R6.lnk"
      Delete "$DESKTOP\$R6.lnk"
    ${EndIf}
    ${If} $R7 != ""
      ${If} ${FileExists} "$SMPROGRAMS\$R7\$R6.lnk"
        Delete "$SMPROGRAMS\$R7\$R6.lnk"
      ${EndIf}
      RMDir "$SMPROGRAMS\$R7"
    ${Else}
      ${If} ${FileExists} "$SMPROGRAMS\$R6.lnk"
        Delete "$SMPROGRAMS\$R6.lnk"
      ${EndIf}
    ${EndIf}
    SetShellVarContext all
    DeleteRegKey HKCU "${UNINSTALL_REGISTRY_KEY}"
    !ifdef UNINSTALL_REGISTRY_KEY_2
      DeleteRegKey HKCU "${UNINSTALL_REGISTRY_KEY_2}"
    !endif
    DeleteRegKey HKCU "${INSTALL_REGISTRY_KEY}"
  ${EndIf}

  Pop $R8
  Pop $R7
  Pop $R6
  Pop $R4
  Pop $R3
  Pop $R2
  Pop $R1
  Pop $R0
FunctionEnd

; ---------------------------------------------------------------------------
; 快捷方式 / 任务栏 / 数据目录环境变量
; ---------------------------------------------------------------------------

Function MOSS_ApplyShortcuts
  ; 清理旧名称快捷方式（升级安装时旧 ShortcutName/MenuDirectory 可能不同）
  ${If} $oldDesktopLink != ""
  ${AndIf} $oldDesktopLink != $newDesktopLink
  ${AndIf} ${FileExists} "$oldDesktopLink"
    Delete "$oldDesktopLink"
  ${EndIf}
  ${If} $oldStartMenuLink != ""
  ${AndIf} $oldStartMenuLink != $newStartMenuLink
  ${AndIf} ${FileExists} "$oldStartMenuLink"
    Delete "$oldStartMenuLink"
  ${EndIf}
  !ifdef MENU_FILENAME
    ${If} $oldMenuDirectory != ""
    ${AndIf} $oldMenuDirectory != "${MENU_FILENAME}"
      RMDir "$SMPROGRAMS\$oldMenuDirectory"
    ${EndIf}
  !endif

  ; 桌面快捷方式
  ${If} $mossOptDesktop == 1
  ${AndIfNot} ${isNoDesktopShortcut}
    CreateShortCut "$newDesktopLink" "$appExe" "" "$appExe" 0 "" "" "${APP_DESCRIPTION}"
    ClearErrors
    WinShell::SetLnkAUMI "$newDesktopLink" "${APP_ID}"
  ${Else}
    ${If} ${FileExists} "$newDesktopLink"
      Delete "$newDesktopLink"
      ClearErrors
    ${EndIf}
  ${EndIf}

  ; 开始菜单快捷方式
  ${If} $mossOptStartMenu == 1
    !ifdef MENU_FILENAME
      CreateDirectory "$SMPROGRAMS\${MENU_FILENAME}"
    !endif
    CreateShortCut "$newStartMenuLink" "$appExe" "" "$appExe" 0 "" "" "${APP_DESCRIPTION}"
    ClearErrors
    WinShell::SetLnkAUMI "$newStartMenuLink" "${APP_ID}"
  ${Else}
    ${If} ${FileExists} "$newStartMenuLink"
      Delete "$newStartMenuLink"
      ClearErrors
    ${EndIf}
  ${EndIf}

  WriteRegStr SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" ShortcutDesktop "$mossOptDesktop"
  WriteRegStr SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" ShortcutStartMenu "$mossOptStartMenu"
  WriteRegStr SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" ShortcutTaskbar "$mossOptTaskbar"
FunctionEnd

Function MOSS_BroadcastEnvChange
  System::Call 'user32::SendMessageTimeoutW(p 0xffff, i 0x001A, p 0, w "Environment", i 0x0002, i 2000, p 0) i .r9'
FunctionEnd

Function MOSS_ApplyDataDirEnv
  StrCpy $R6 "$PROFILE\.moss"
  ${If} $mossDataDir == ""
    StrCpy $mossDataDir "$R6"
  ${EndIf}

  ClearErrors
  ReadRegStr $R7 HKLM "${INSTALL_REGISTRY_KEY}" DataDirEnv
  ${If} $R7 == ""
    StrCpy $R7 "0"
  ${EndIf}

  ; 当前环境变量值
  ReadEnvStr $R8 "MOSS_DATA_DIR"

  ${If} $mossDataDir == $R6
    ; 默认目录：仅清理此前由安装器写入的环境变量
    ${If} $R7 == "1"
      DeleteRegValue HKCU "Environment" "MOSS_DATA_DIR"
      Call MOSS_BroadcastEnvChange
    ${EndIf}
    WriteRegStr SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" DataDirEnv "0"
    DeleteRegValue SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" "DataDir"
    Return
  ${EndIf}

  ; 非默认目录
  ${If} $R7 == "1"
    WriteRegStr HKCU "Environment" "MOSS_DATA_DIR" "$mossDataDir"
    Call MOSS_BroadcastEnvChange
    WriteRegStr SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" DataDirEnv "1"
    WriteRegStr SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" DataDir "$mossDataDir"
    Return
  ${EndIf}

  ; 尚未由安装器管理：若与用户已有环境变量一致则保持用户自有配置
  ${If} $R8 != ""
  ${AndIf} $R8 == $mossDataDir
    WriteRegStr SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" DataDirEnv "0"
    DeleteRegValue SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" "DataDir"
    Return
  ${EndIf}

  WriteRegStr HKCU "Environment" "MOSS_DATA_DIR" "$mossDataDir"
  Call MOSS_BroadcastEnvChange
  WriteRegStr SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" DataDirEnv "1"
  WriteRegStr SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" DataDir "$mossDataDir"
FunctionEnd

Function MOSS_PinTaskbarIfNeeded
  ${If} $mossOptTaskbar != 1
    Return
  ${EndIf}
  InitPluginsDir
  File /oname=$PLUGINSDIR\moss-pin-taskbar.ps1 "${PROJECT_DIR}\scripts\installer\moss-pin-taskbar.ps1"
  StrCpy $R6 "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe"
  ${If} ${FileExists} "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
    StrCpy $R6 "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
  ${EndIf}
  StrCpy $R7 "$newDesktopLink"
  ${IfNot} ${FileExists} "$R7"
    StrCpy $R7 "$newStartMenuLink"
  ${EndIf}
  ${IfNot} ${FileExists} "$R7"
    Return
  ${EndIf}
  nsExec::ExecToStack `"$R6" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\moss-pin-taskbar.ps1" -Shortcut "$R7" -Action pin`
  Pop $R0
  Pop $R1
FunctionEnd

; ---------------------------------------------------------------------------
; 安装主流程（Section "install" 内唯一调用）
; ---------------------------------------------------------------------------

Function MOSS_Install
  InitPluginsDir
  SetDetailsPrint listonly

  ; 规范化安装目录与数据目录（避免尾随反斜杠导致的路径/引号问题）
  StrCpy $R0 $INSTDIR
  Call MOSS_NormalizeDir
  StrCpy $INSTDIR $R0
  StrCpy $mossInstallDir $R0
  StrCpy $R0 $mossDataDir
  Call MOSS_NormalizeDir
  StrCpy $mossDataDir $R0
  StrCpy $appExe "$INSTDIR\${APP_EXECUTABLE_FILENAME}"

  !insertmacro setLinkVars

  ${If} $mossWorker == 1
    ; ======================= worker 模式（由自绘界面拉起） =======================
    ${If} $mossWorkDir == ""
      ${If} $mossStageDir != ""
        ${StdUtils.GetParentPath} $R0 "$mossStageDir"
        StrCpy $mossWorkDir $R0
      ${EndIf}
    ${EndIf}
    ${If} $mossWorkDir == ""
    ${AndIf} $mossProgressFile != ""
      ${StdUtils.GetParentPath} $R0 "$mossProgressFile"
      StrCpy $mossWorkDir $R0
    ${EndIf}

    StrCpy $R0 "2|prepare"
    Call MOSS_WriteProgress

    ; 仅当目标目录存在旧程序文件时才检查/关闭旧进程（全新安装跳过，避免界面自身命中 MOSS.exe）
    StrCpy $R0 "5|close-app"
    Call MOSS_WriteProgress
    ${If} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
      Call MOSS_CheckRunning
      ${If} $R5 == 1
        StrCpy $R0 "close-app"
        StrCpy $R1 ""
        Call MOSS_Fail
      ${EndIf}
    ${EndIf}

    ; 旧版本卸载（旧卸载器存在时执行并带超时；失败/缺失兜底清理，不再直接失败）
    StrCpy $R0 "8|remove-old"
    Call MOSS_WriteProgress
    Push SHELL_CONTEXT
    Call MOSS_UninstallOldVersion
    Push HKEY_CURRENT_USER
    Call MOSS_UninstallOldVersion

    ; 标记本次安装已开始修改目标（取消/失败时据此清理安装目录）
    StrCpy $R0 "10|files"
    Call MOSS_WriteProgress
    ${If} $mossWorkDir != ""
      FileOpen $R0 "$mossWorkDir\target-touched.flag" w
      FileWrite $R0 "1"
      FileClose $R0
    ${EndIf}

    ; 准备目标目录：删除旧目录；无法删除时同卷重命名后继续（慢删除移到安装完成之后）
    Call MOSS_PrepareTargetDir
    ${If} $R1 != 0
      StrCpy $R0 "remove-old"
      StrCpy $R1 ""
      Call MOSS_Fail
    ${EndIf}

    ; 应用主体归档：优先使用 prefetch 且校验通过的文件，否则释放内嵌归档到 PLUGINSDIR
    StrCpy $R9 $mossPayload
    StrCpy $R0 $R9
    Call MOSS_ValidatePayload
    ${If} $R1 != 1
      SetOutPath $PLUGINSDIR
      !ifdef COMPRESS
        SetCompress off
      !endif
      File /oname=payload.7z "${PROJECT_DIR}\build\installer-assets\moss-payload.7z"
      !ifdef COMPRESS
        SetCompress "${COMPRESS}"
      !endif
      StrCpy $R9 "$PLUGINSDIR\payload.7z"
    ${EndIf}

    SetOutPath $PLUGINSDIR
    File /oname=7za.exe "${PROJECT_DIR}\build\installer-assets\7za.exe"
    File /oname=moss-extract-progress.ps1 "${PROJECT_DIR}\scripts\installer\moss-extract-progress.ps1"
    File /oname=moss-copy-runtime.ps1 "${PROJECT_DIR}\scripts\installer\moss-copy-runtime.ps1"
    SetOutPath $TEMP

    StrCpy $R6 "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe"
    ${If} ${FileExists} "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
      StrCpy $R6 "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
    ${EndIf}

    ; 直接解压应用主体到目标安装目录（不再经 stage 中转，消除跨卷复制 512MB 的 88%→92% 停滞）
    StrCpy $R0 "10|extract"
    Call MOSS_WriteProgress
    nsExec::ExecToStack `"$R6" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\moss-extract-progress.ps1" -SevenZip "$PLUGINSDIR\7za.exe" -Archive "$R9" -Dest "$INSTDIR" -ProgressFile "$mossProgressFile" -StartPercent 10 -EndPercent 84 -Stage extract`
    Pop $R0
    Pop $R1
    ${If} $R0 != 0
      RMDir /r "$INSTDIR"
      StrCpy $R0 "files"
      StrCpy $R1 ""
      Call MOSS_Fail
    ${EndIf}
    ${IfNot} ${FileExists} "$INSTDIR\resources\moss\dist\main.js"
      RMDir /r "$INSTDIR"
      StrCpy $R0 "files"
      StrCpy $R1 ""
      Call MOSS_Fail
    ${EndIf}
    ${IfNot} ${FileExists} "$INSTDIR\resources\runtime\bun.exe"
      RMDir /r "$INSTDIR"
      StrCpy $R0 "files"
      StrCpy $R1 ""
      Call MOSS_Fail
    ${EndIf}

    ; 复制界面运行时到目标安装目录（真实字节进度，84→92）
    StrCpy $R0 "84|files"
    Call MOSS_WriteProgress
    ${If} $mossUiDir == ""
      StrCpy $mossUiDir "$TEMP\MOSS-Install\ui"
    ${EndIf}
    nsExec::ExecToStack `"$R6" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\moss-copy-runtime.ps1" -Source "$mossUiDir" -Dest "$INSTDIR" -ProgressFile "$mossProgressFile" -StartPercent 84 -EndPercent 92 -Stage files`
    Pop $R0
    Pop $R1
    ${If} $R0 != 0
      RMDir /r "$INSTDIR"
      StrCpy $R0 "files"
      StrCpy $R1 ""
      Call MOSS_Fail
    ${EndIf}
    ${IfNot} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
      RMDir /r "$INSTDIR"
      StrCpy $R0 "files"
      StrCpy $R1 ""
      Call MOSS_Fail
    ${EndIf}
    ${IfNot} ${FileExists} "$INSTDIR\resources\app.asar"
      RMDir /r "$INSTDIR"
      StrCpy $R0 "files"
      StrCpy $R1 ""
      Call MOSS_Fail
    ${EndIf}
    ${IfNot} ${FileExists} "$INSTDIR\resources\moss\dist\main.js"
      RMDir /r "$INSTDIR"
      StrCpy $R0 "files"
      StrCpy $R1 ""
      Call MOSS_Fail
    ${EndIf}
    ${IfNot} ${FileExists} "$INSTDIR\resources\runtime\bun.exe"
      RMDir /r "$INSTDIR"
      StrCpy $R0 "files"
      StrCpy $R1 ""
      Call MOSS_Fail
    ${EndIf}
    StrCpy $R0 "92|files"
    Call MOSS_WriteProgress

    StrCpy $R0 "93|uninstaller"
    Call MOSS_WriteProgress
    SetOutPath "$INSTDIR"
    !ifdef UNINSTALLER_ICON
      File /oname=uninstallerIcon.ico "${UNINSTALLER_ICON}"
    !endif
    WriteUninstaller "$INSTDIR\${UNINSTALL_FILENAME}"
    ${IfNot} ${FileExists} "$INSTDIR\${UNINSTALL_FILENAME}"
      StrCpy $R0 "uninstaller"
      StrCpy $R1 ""
      Call MOSS_Fail
    ${EndIf}

    StrCpy $R0 "94|registry"
    Call MOSS_WriteProgress
    !insertmacro registryAddInstallInfo

    StrCpy $R0 "95|shortcuts"
    Call MOSS_WriteProgress
    Call MOSS_ApplyShortcuts
    StrCpy $R0 "96|shortcuts"
    Call MOSS_WriteProgress

    StrCpy $R0 "99|data-dir"
    Call MOSS_WriteProgress
    Call MOSS_ApplyDataDirEnv

    ${If} ${FileExists} "$newStartMenuLink"
      StrCpy $launchLink "$newStartMenuLink"
    ${Else}
      StrCpy $launchLink "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
    ${EndIf}
    !ifmacrodef registerFileAssociations
      !insertmacro registerFileAssociations
    !endif
    !ifmacrodef customInstall
      !insertmacro customInstall
    !endif

    ; 先写终态：界面立即显示完成页；任务栏固定与旧目录删除放到 done 之后执行
    StrCpy $R0 "100|done"
    Call MOSS_WriteProgress
    Call MOSS_PostInstall
    SetErrorLevel 0
    Quit
  ${ElseIf} ${Silent}
    ; ======================= 静默模式（/S） =======================
    ${If} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
      Call MOSS_CheckRunning
      ${If} $R5 == 1
        SetErrorLevel 1
        Quit
      ${EndIf}
    ${EndIf}

    Push SHELL_CONTEXT
    Call MOSS_UninstallOldVersion
    Push HKEY_CURRENT_USER
    Call MOSS_UninstallOldVersion

    Call MOSS_PrepareTargetDir
    ${If} $R1 != 0
      SetErrorLevel 1
      Quit
    ${EndIf}

    InitPluginsDir
    SetOutPath $PLUGINSDIR
    !ifdef COMPRESS
      SetCompress off
    !endif
    File /oname=moss-ui.7z "${PROJECT_DIR}\build\installer-assets\moss-ui.7z"
    File /oname=moss-payload.7z "${PROJECT_DIR}\build\installer-assets\moss-payload.7z"
    !ifdef COMPRESS
      SetCompress "${COMPRESS}"
    !endif
    SetOutPath "$INSTDIR"
    Nsis7z::Extract "$PLUGINSDIR\moss-ui.7z"
    Nsis7z::Extract "$PLUGINSDIR\moss-payload.7z"
    Delete "$PLUGINSDIR\moss-ui.7z"
    Delete "$PLUGINSDIR\moss-payload.7z"
    SetOutPath $TEMP
    ${IfNot} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
      RMDir /r "$INSTDIR"
      SetErrorLevel 1
      Quit
    ${EndIf}
    ${IfNot} ${FileExists} "$INSTDIR\resources\app.asar"
      RMDir /r "$INSTDIR"
      SetErrorLevel 1
      Quit
    ${EndIf}
    ${IfNot} ${FileExists} "$INSTDIR\resources\moss\dist\main.js"
      RMDir /r "$INSTDIR"
      SetErrorLevel 1
      Quit
    ${EndIf}
    ${IfNot} ${FileExists} "$INSTDIR\resources\runtime\bun.exe"
      RMDir /r "$INSTDIR"
      SetErrorLevel 1
      Quit
    ${EndIf}

    SetOutPath "$INSTDIR"
    !ifdef UNINSTALLER_ICON
      File /oname=uninstallerIcon.ico "${UNINSTALLER_ICON}"
    !endif
    WriteUninstaller "$INSTDIR\${UNINSTALL_FILENAME}"
    ${IfNot} ${FileExists} "$INSTDIR\${UNINSTALL_FILENAME}"
      RMDir /r "$INSTDIR"
      SetErrorLevel 1
      Quit
    ${EndIf}

    !insertmacro registryAddInstallInfo
    Call MOSS_ApplyShortcuts
    Call MOSS_ApplyDataDirEnv

    ${If} ${FileExists} "$newStartMenuLink"
      StrCpy $launchLink "$newStartMenuLink"
    ${Else}
      StrCpy $launchLink "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
    ${EndIf}
    !ifmacrodef registerFileAssociations
      !insertmacro registerFileAssociations
    !endif
    !ifmacrodef customInstall
      !insertmacro customInstall
    !endif

    Call MOSS_PostInstall

    ${If} ${isForceRun}
      HideWindow
      !insertmacro StartApp
    ${EndIf}
    SetErrorLevel 0
    Quit
  ${Else}
    ; 交互安装已在 .onInit 中启动 Electron 自绘界面并退出，此处不应到达
    SetErrorLevel 0
    Quit
  ${EndIf}
FunctionEnd
