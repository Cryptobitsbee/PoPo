;
; hooks.nsh — PoPo's NSIS installer/uninstaller hooks.
;
; Tauri v2 exposes four extension points via `installerHooks`. These macros
; run inside installer sections, so finish-page language belongs in English.nsh.
;

; 1 when this install found no earlier PoPo for this user (set in PREINSTALL,
; read in POSTINSTALL). Declared here because hooks.nsh is included at the
; top level of the generated installer script.
Var PopoFreshInstall

; PoPo Uninstall (apps/setup, built by scripts/build-setup.mjs before the
; NSIS installer). When it exists at compile time, the install keeps a copy
; next to popo.exe and Settings → Apps opens it instead of NSIS's pages. A
; plain `tauri build` without it keeps the standard NSIS uninstaller.
!define POPO_UNINSTALLER_SRC "${TAURIDIR}\target\release\popo-uninstall\PoPo Uninstall.exe"
!if /FileExists "${POPO_UNINSTALLER_SRC}"
  !define POPO_BRANDED_UNINSTALL
!endif

!macro NSIS_HOOK_PREINSTALL
  ; Session 25 wrote metadata to a bundle-id key that Tauri never owned.
  ; Remove only that stale uninstall-list entry; application data is untouched.
  DeleteRegKey SHCTX "Software\Microsoft\Windows\CurrentVersion\Uninstall\ai.popo.desktop"

  ; Tauri writes this key later in the same section, so reading it here
  ; tells a fresh install apart from an update or repair.
  ReadRegStr $PopoFreshInstall SHCTX "Software\Microsoft\Windows\CurrentVersion\Uninstall\${PRODUCTNAME}" "UninstallString"
  ${If} $PopoFreshInstall == ""
    StrCpy $PopoFreshInstall 1
  ${Else}
    StrCpy $PopoFreshInstall 0
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ; Show onboarding after a fresh install by removing PoPo's first-run
  ; marker (the external GCP JSON is never touched). Only on a fresh
  ; install: the app turns on start at login when the marker is missing,
  ; so deleting it on every update re-enabled start at login for users who
  ; had turned it off.
  ${If} $PopoFreshInstall = 1
    Delete "$APPDATA\ai.popo.desktop\.installed"
  ${EndIf}

  ; Tauri creates the main shortcut under startMenuFolder. Add the direct
  ; uninstaller shortcut beside it so Start Menu search can find it.
  !ifdef POPO_BRANDED_UNINSTALL
    File "/oname=$INSTDIR\PoPo Uninstall.exe" "${POPO_UNINSTALLER_SRC}"
    CreateShortcut "$SMPROGRAMS\PoPo\Uninstall PoPo.lnk" \
      "$INSTDIR\PoPo Uninstall.exe" "--uninstall" "$INSTDIR\PoPo Uninstall.exe" 0 \
      SW_SHOWNORMAL "" "Remove PoPo from this machine"
  !else
    CreateShortcut "$SMPROGRAMS\PoPo\Uninstall PoPo.lnk" \
      "$INSTDIR\uninstall.exe" "" "$INSTDIR\uninstall.exe" 0 \
      SW_SHOWNORMAL "" "Remove PoPo from this machine"
  !endif

  ; Tauri's current template keys uninstall metadata by PRODUCTNAME, not by
  ; bundle identifier. Enrich that same entry instead of creating a duplicate.
  !define POPO_UNINST_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\${PRODUCTNAME}"

  WriteRegStr SHCTX "${POPO_UNINST_KEY}" "DisplayName"          "${PRODUCTNAME}"
  WriteRegStr SHCTX "${POPO_UNINST_KEY}" "DisplayVersion"       "${VERSION}"
  WriteRegStr SHCTX "${POPO_UNINST_KEY}" "Publisher"            "${MANUFACTURER}"
  WriteRegStr SHCTX "${POPO_UNINST_KEY}" "InstallLocation"      "$INSTDIR"
  WriteRegStr SHCTX "${POPO_UNINST_KEY}" "DisplayIcon"          "$INSTDIR\${MAINBINARYNAME}.exe,0"
  !ifdef POPO_BRANDED_UNINSTALL
    WriteRegStr SHCTX "${POPO_UNINST_KEY}" "UninstallString"    '"$INSTDIR\PoPo Uninstall.exe" --uninstall'
  !else
    WriteRegStr SHCTX "${POPO_UNINST_KEY}" "UninstallString"    '"$INSTDIR\uninstall.exe"'
  !endif
  WriteRegStr SHCTX "${POPO_UNINST_KEY}" "QuietUninstallString" '"$INSTDIR\uninstall.exe" /S'
  WriteRegStr SHCTX "${POPO_UNINST_KEY}" "URLInfoAbout"         "https://github.com/Cryptobitsbee/PoPo"
  WriteRegStr SHCTX "${POPO_UNINST_KEY}" "HelpLink"             "https://github.com/Cryptobitsbee/PoPo/issues"
  WriteRegStr SHCTX "${POPO_UNINST_KEY}" "Comments"             "System-wide voice dictation for Windows."
  WriteRegDWORD SHCTX "${POPO_UNINST_KEY}" "NoModify" 1
  WriteRegDWORD SHCTX "${POPO_UNINST_KEY}" "NoRepair" 1
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ; Warm goodbye prompt. /SD IDYES keeps silent uninstalls (/S) non-blocking.
  MessageBox MB_YESNO|MB_ICONQUESTION \
    "Sorry to see you go.$\r$\n$\r$\nWe'll walk you through removing PoPo. \
Your synced history, modes, and settings stay safe in your Google account \
so you can pick up from any machine later.$\r$\n$\r$\nContinue uninstalling?" \
    /SD IDYES \
    IDYES continueUninstall
    Abort "Uninstall cancelled."
  continueUninstall:

  ; PoPo Uninstall runs from a copy under %TEMP%, so the one in the install
  ; folder is free to delete, and the folder can then be removed. Only once
  ; removal is confirmed: "No" must leave the Start menu entry working.
  Delete "$INSTDIR\PoPo Uninstall.exe"

  ; Remove current and historical plugin-managed autostart value names.
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "popo"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "ai.popo.desktop"
  DeleteRegKey SHCTX "Software\Microsoft\Windows\CurrentVersion\Uninstall\ai.popo.desktop"
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ; Tauri removes bundle-id AppData when the user chooses data deletion.
  ; Diagnostics intentionally remain in the historical lowercase path.
  ${If} $DeleteAppDataCheckboxState = 1
  ${AndIf} $UpdateMode <> 1
    RmDir /r "$APPDATA\popo"
  ${EndIf}

  Delete "$SMPROGRAMS\PoPo\Uninstall PoPo.lnk"
  RMDir "$SMPROGRAMS\PoPo"
!macroend
