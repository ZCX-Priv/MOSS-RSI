; scripts/installer/installer.nsi.template
; 由 scripts/build-gui.mjs 复制为 build/installer.nsi（electron-builder 自定义脚本）。
; 路由：
; - --moss-worker：自绘界面拉起的静默安装 worker（解析参数后进入 Section → MOSS_Install）；
; - --moss-prefetch：后台预释放应用主体归档到 workDir；
; - --moss-cleanup：取消安装后的清理（安装目录/快捷方式/注册表/临时文件）；
; - /S：静默安装（直接解压界面运行时 + 应用主体到 $INSTDIR，不显示任何界面）；
; - 其他：交互安装（静默解压界面运行时到临时目录 → 启动 Electron 自绘首屏 → 退出）。

ManifestDPIAware true
RequestExecutionLevel admin

!include "${PROJECT_DIR}\build\moss-common.nsh"
!include "multiUser.nsh"
!include "LogicLib.nsh"
!include "WinMessages.nsh"
!include "FileFunc.nsh"

; 估算安装体积（KB）：由 scripts/build-gui.mjs 生成时替换，跳过 registryAddInstallInfo 的 GetSize 全目录遍历。
; electron-builder 在完整构建时也会注入 ESTIMATED_SIZE，使用 /ifndef 避免重复定义。
!define /ifndef ESTIMATED_SIZE 789967

!include "${PROJECT_DIR}\build\moss-install-functions.nsh"

Caption "MOSS 安装程序"
LoadLanguageFile "${NSISDIR}\Contrib\Language files\SimpChinese.nlf"

Function .onInit
  StrCpy $mossWorker 0
  StrCpy $mossUninstallWorker 0
  StrCpy $mossStageDir ""
  StrCpy $mossInstallDir ""
  StrCpy $mossDataDir ""
  StrCpy $mossProgressFile ""
  StrCpy $mossUiPid ""
  StrCpy $mossUiDir ""
  StrCpy $mossWorkDir ""
  StrCpy $mossPrefetch 0
  StrCpy $mossCleanup 0
  StrCpy $mossTouched 0
  StrCpy $mossPayload ""
  StrCpy $mossDataLocked 0
  StrCpy $mossDataEnv 0
  StrCpy $mossExisting 0
  StrCpy $mossOptDesktop 1
  StrCpy $mossOptStartMenu 1
  StrCpy $mossOptTaskbar 1
  StrCpy $mossDeleteData 0
  StrCpy $mossUiExitFile ""
  StrCpy $installMode all
  SetShellVarContext all

  !insertmacro check64BitAndSetRegView

  ; ---- 模式判定 ----
  ${StdUtils.TestParameter} $R0 "moss-worker"
  ${If} $R0 == "true"
    StrCpy $mossWorker 1
  ${EndIf}
  ${StdUtils.TestParameter} $R0 "moss-prefetch"
  ${If} $R0 == "true"
    StrCpy $mossPrefetch 1
  ${EndIf}
  ${StdUtils.TestParameter} $R0 "moss-cleanup"
  ${If} $R0 == "true"
    StrCpy $mossCleanup 1
  ${EndIf}

  ${If} $mossWorker == 1
    ${StdUtils.GetParameter} $R0 "moss-stage" ""
    StrCpy $mossStageDir $R0
    ${StdUtils.GetParameter} $R0 "moss-work-dir" ""
    StrCpy $mossWorkDir $R0
    ${StdUtils.GetParameter} $R0 "moss-dir" ""
    StrCpy $mossInstallDir $R0
    ${StdUtils.GetParameter} $R0 "moss-data-dir" ""
    StrCpy $mossDataDir $R0
    ${StdUtils.GetParameter} $R0 "moss-desktop" "1"
    StrCpy $mossOptDesktop $R0
    ${StdUtils.GetParameter} $R0 "moss-startmenu" "1"
    StrCpy $mossOptStartMenu $R0
    ${StdUtils.GetParameter} $R0 "moss-taskbar" "1"
    StrCpy $mossOptTaskbar $R0
    ${StdUtils.GetParameter} $R0 "moss-progress" ""
    StrCpy $mossProgressFile $R0
    ${StdUtils.GetParameter} $R0 "moss-ui-pid" ""
    StrCpy $mossUiPid $R0
    ${StdUtils.GetParameter} $R0 "moss-ui-dir" ""
    StrCpy $mossUiDir $R0
    ${StdUtils.GetParameter} $R0 "moss-payload" ""
    StrCpy $mossPayload $R0
    ${If} $mossWorkDir == ""
    ${AndIf} $mossStageDir != ""
      ${StdUtils.GetParentPath} $R0 "$mossStageDir"
      StrCpy $mossWorkDir $R0
    ${EndIf}
    ${If} $mossWorkDir == ""
    ${AndIf} $mossProgressFile != ""
      ${StdUtils.GetParentPath} $R0 "$mossProgressFile"
      StrCpy $mossWorkDir $R0
    ${EndIf}
    SetSilent silent
    StrCpy $installMode all
    SetShellVarContext all
    StrCpy $INSTDIR $mossInstallDir
    Return
  ${EndIf}

  ${If} $mossPrefetch == 1
    ${StdUtils.GetParameter} $R0 "moss-work-dir" ""
    StrCpy $mossWorkDir $R0
    SetSilent silent
    Call MOSS_PrefetchPayload
    SetErrorLevel 0
    Quit
  ${EndIf}

  ${If} $mossCleanup == 1
    ${StdUtils.GetParameter} $R0 "moss-work-dir" ""
    StrCpy $mossWorkDir $R0
    ${StdUtils.GetParameter} $R0 "moss-dir" ""
    StrCpy $mossInstallDir $R0
    ${StdUtils.GetParameter} $R0 "moss-touched" "0"
    StrCpy $mossTouched $R0
    SetSilent silent
    Call MOSS_Cleanup
    SetErrorLevel 0
    Quit
  ${EndIf}

  ${If} ${Silent}
    ; ---- 静默安装（/S）：在 MOSS_Install 静默分支解压界面运行时 + 应用主体 ----
    !insertmacro MOSS_SINGLE_INSTANCE
    !insertmacro setInstallModePerAllUsers
    Call MOSS_LoadShortcutDefaults
    Call MOSS_ComputeDataDirDefaults
    InitPluginsDir
    Return
  ${EndIf}

  ; ---- 交互安装：静默准备界面运行时并启动 Electron 自绘界面 ----
  !insertmacro MOSS_SINGLE_INSTANCE
  !insertmacro setInstallModePerAllUsers
  Call MOSS_LoadShortcutDefaults
  Call MOSS_ComputeDataDirDefaults
  Call MOSS_LaunchUiBootstrap
  SetErrorLevel 0
  Quit
FunctionEnd

Section "install"
  !include "${PROJECT_DIR}\build\moss-install-section.nsh"
SectionEnd

!include "${PROJECT_DIR}\build\moss-uninstaller.nsh"
