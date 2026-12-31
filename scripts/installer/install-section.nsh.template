; scripts/installer/install-section.nsh.template
; 由 scripts/build-gui.mjs 生成 build/moss-install-section.nsh（installer.nsi 的 Section "install" 内部）。
; Section 只保留一条 Call 指令，让 NSIS 自动进度条不按指令数推进，
; 总进度完全由 MOSS_Install 内的 MOSS_SetProgress 单调控制。
Call MOSS_Install
