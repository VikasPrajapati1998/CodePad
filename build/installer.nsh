; CodePad installer hooks (electron-builder NSIS, nsis.include).
; 1. Before any file is written: check that the AI model download server can be reached (INetC HEAD probe).
;    The probe is advisory only: when it fails the installer warns, skips the model download and carries on.
; 2. After the files are extracted: CodePad.exe --install-model downloads the model as the real (non-elevated) user.
; The app's own downloader does the work (resume, host allow-list, SHA-256 check); NSIS only probes the network.
; Exit codes of --install-model: 0 ready, 2 cancelled, 3 offline, 4 integrity, 5 disk space, 6 locked, 1 other.
; Installer error levels (silent installs): 6 model failed and install aborted, 7 installed but the model is missing.
; An offline install finishes normally; CodePad downloads the model on first start.
; 3. Registers CodePad in the Explorer "Open with" list for all file types (per-user registry keys, removed on uninstall).
; 4. Command line: adds $INSTDIR\bin (codepad.cmd, from build/bin via package.json win.extraFiles) to the per-user
;    PATH (HKCU\Environment) so `codepad .` works in new terminals; removed again on uninstall (not on update).
; The install is per-user only (package.json nsis.perMachine=false, allowElevation=false), see SECURITY.md.

!include LogicLib.nsh

; electron-builder compiles this file twice (installer and uninstaller) with -WX (warnings are errors), so
; anything only the installer references must not exist in the uninstaller pass (unused Var/Function warn).
!ifndef BUILD_UNINSTALLER

Var cpOffline

!define CP_PROBE1 "https://registry.ollama.ai/v2/library/qwen3/blobs/sha256:7f4030143c1c477224c5434f8272c662a8b042079a0a584f0a27a1684fe2e1fa"
!define CP_PROBE2 "https://huggingface.co/Qwen/Qwen3-0.6B-GGUF/resolve/23749fefcc72300e3a2ad315e1317431b06b590a/Qwen3-0.6B-Q8_0.gguf"

; Runs in .onInit after initMultiUser and before any file is written.
!macro customInit
  StrCpy $cpOffline "0"
  ${IfNot} ${UAC_IsInnerInstance}
    InitPluginsDir
    inetc::head /SILENT /CONNECTTIMEOUT 15 /RECEIVETIMEOUT 20 "${CP_PROBE1}" "$PLUGINSDIR\cp-net.txt" /END
    Pop $0
    ${If} $0 != "OK"
      inetc::head /SILENT /CONNECTTIMEOUT 15 /RECEIVETIMEOUT 20 "${CP_PROBE2}" "$PLUGINSDIR\cp-net.txt" /END
      Pop $0
    ${EndIf}
    ${If} $0 != "OK"
      StrCpy $cpOffline "1"
      ${IfNot} ${Silent}
        MessageBox MB_OK|MB_ICONINFORMATION "The AI model download server could not be reached ($0).$\r$\n$\r$\nCodePad will be installed without the AI model and downloads it on first start once you are online."
      ${EndIf}
    ${EndIf}
  ${EndIf}
!macroend

; Runs as the real user so the model lands in that user's profile (also for per-machine installs).
; This file is included before electron-builder's common.nsh, so APP_EXECUTABLE_FILENAME (defined there as
; "${PRODUCT_FILENAME}.exe") does not exist yet when a Function body is compiled; use the command-line define.
Function cpRunModelInstall
  ${If} ${Silent}
    ExecWait '"$INSTDIR\${PRODUCT_FILENAME}.exe" --install-model --silent' $0
  ${Else}
    ExecWait '"$INSTDIR\${PRODUCT_FILENAME}.exe" --install-model' $0
  ${EndIf}
FunctionEnd

; Runs in the install section after the files are extracted.
!macro customInstall
  ${If} $cpOffline == "1"
    Goto cp_model_done
  ${EndIf}
  cp_model_retry:
  ${If} ${UAC_IsInnerInstance}
    !insertmacro UAC_AsUser_Call Function cpRunModelInstall ${UAC_SYNCREGISTERS}|${UAC_SYNCINSTDIR}
  ${Else}
    Call cpRunModelInstall
  ${EndIf}
  ${If} $0 != 0
    ${If} ${Silent}
      SetErrorLevel 7
    ${Else}
      MessageBox MB_ABORTRETRYIGNORE|MB_ICONEXCLAMATION "The AI model could not be downloaded (code $0).$\r$\n$\r$\nRetry: try again.$\r$\nIgnore: finish without AI (CodePad downloads it on first start).$\r$\nAbort: cancel the installation." IDRETRY cp_model_retry IDIGNORE cp_model_done
      ExecWait '"$INSTDIR\${UNINSTALL_FILENAME}" /S _?=$INSTDIR'
      Delete "$INSTDIR\${UNINSTALL_FILENAME}"
      RMDir "$INSTDIR"
      SetErrorLevel 6
      Quit
    ${EndIf}
  ${EndIf}
  cp_model_done:
  ; Windows "Open with": list CodePad for every file type (not as the default handler). SHCTX is HKCU for the per-user install.
  ; Re-running on an update just rewrites the same values.
  WriteRegStr SHCTX "Software\Classes\Applications\${PRODUCT_FILENAME}.exe" "FriendlyAppName" "${PRODUCT_NAME}"
  WriteRegStr SHCTX "Software\Classes\Applications\${PRODUCT_FILENAME}.exe\shell\open\command" "" '"$INSTDIR\${PRODUCT_FILENAME}.exe" "%1"'
  WriteRegStr SHCTX "Software\Classes\*\OpenWithList\${PRODUCT_FILENAME}.exe" "" ""
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
  Call cpAddBinToPath
!macroend

; Appends $INSTDIR\bin to the per-user PATH unless it is already listed (compared case-insensitively as a whole
; entry). A PATH as long as an NSIS string is left alone, because reading it may have truncated it and writing it
; back would damage it; the user is told to add the folder by hand instead.
Function cpAddBinToPath
  Push $R0
  Push $R1
  Push $R2
  Push $R3
  Push $R4
  Push $R5
  Push $R6
  ClearErrors
  ReadRegStr $R0 HKCU "Environment" "Path"
  StrCpy $R1 "$INSTDIR\bin"
  StrLen $R2 $R0
  StrLen $R3 $R1
  IntOp $R4 $R2 + $R3
  IntOp $R4 $R4 + 1
  IntOp $R5 ${NSIS_MAX_STRLEN} - 1
  IntCmp $R4 $R5 cp_path_toolong cp_path_check cp_path_toolong
  cp_path_check:
  ; Search ";<bin>;" inside ";<PATH>;" one position at a time (StrCmp ignores case).
  StrCpy $R2 ";$R0;"
  StrCpy $R3 ";$R1;"
  StrLen $R4 $R3
  StrLen $R5 $R2
  StrCpy $R6 0
  cp_path_scan:
    IntCmp $R6 $R5 cp_path_add 0 cp_path_add
    StrCpy $R2 ";$R0;" $R4 $R6
    StrCmp $R2 $R3 cp_path_done
    IntOp $R6 $R6 + 1
    Goto cp_path_scan
  cp_path_add:
  StrCmp $R0 "" 0 cp_path_append
    StrCpy $R0 $R1
    Goto cp_path_write
  cp_path_append:
  StrCpy $R2 $R0 1 -1
  StrCmp $R2 ";" 0 cp_path_separator
    StrCpy $R0 "$R0$R1"
    Goto cp_path_write
  cp_path_separator:
  StrCpy $R0 "$R0;$R1"
  cp_path_write:
  WriteRegExpandStr HKCU "Environment" "Path" $R0
  ; WM_SETTINGCHANGE "Environment" to all top-level windows, so new terminals see the new PATH.
  SendMessage 0xFFFF 0x001A 0 "STR:Environment" /TIMEOUT=5000
  Goto cp_path_done
  cp_path_toolong:
  ${IfNot} ${Silent}
    MessageBox MB_OK|MB_ICONINFORMATION "Your PATH is too long to be changed safely by the installer.$\r$\n$\r$\nTo use the codepad command, add this folder to your PATH yourself:$\r$\n$INSTDIR\bin"
  ${EndIf}
  cp_path_done:
  Pop $R6
  Pop $R5
  Pop $R4
  Pop $R3
  Pop $R2
  Pop $R1
  Pop $R0
FunctionEnd

!endif ; BUILD_UNINSTALLER

!ifdef BUILD_UNINSTALLER
; Removes the $INSTDIR\bin entry that cpAddBinToPath added; every other entry (even an empty one) is kept as it was.
; A PATH as long as an NSIS string may have been truncated on reading and is left alone.
Function un.cpRemoveBinFromPath
  Push $R0
  Push $R1
  Push $R2
  Push $R3
  Push $R4
  Push $R5
  Push $R6
  ClearErrors
  ReadRegStr $R0 HKCU "Environment" "Path"
  StrCmp $R0 "" cp_unpath_done
  StrLen $R1 $R0
  IntOp $R2 ${NSIS_MAX_STRLEN} - 1
  IntCmp $R1 $R2 cp_unpath_done 0 cp_unpath_done
  StrCpy $R1 ""    ; the new PATH
  StrCpy $R2 ""    ; the entry being read
  StrCpy $R3 0     ; position in the old PATH
  StrCpy $R5 "0"   ; 1 once an entry was kept (the next one needs a separator)
  StrCpy $R6 "0"   ; 1 once the bin entry was dropped
  cp_unpath_loop:
    StrCpy $R4 $R0 1 $R3
    StrCmp $R4 "" cp_unpath_entry
    StrCmp $R4 ";" cp_unpath_entry
    StrCpy $R2 "$R2$R4"
    IntOp $R3 $R3 + 1
    Goto cp_unpath_loop
  cp_unpath_entry:
    StrCmp $R2 "$INSTDIR\bin" 0 cp_unpath_keep
      StrCpy $R6 "1"
      Goto cp_unpath_next
    cp_unpath_keep:
    StrCmp $R5 "1" 0 cp_unpath_first
      StrCpy $R1 "$R1;$R2"
      Goto cp_unpath_next
    cp_unpath_first:
    StrCpy $R1 $R2
    StrCpy $R5 "1"
    cp_unpath_next:
    StrCpy $R2 ""
    StrCmp $R4 "" cp_unpath_write
    IntOp $R3 $R3 + 1
    Goto cp_unpath_loop
  cp_unpath_write:
  StrCmp $R6 "1" 0 cp_unpath_done
  StrCmp $R1 "" 0 cp_unpath_store
    DeleteRegValue HKCU "Environment" "Path"
    Goto cp_unpath_notify
  cp_unpath_store:
  WriteRegExpandStr HKCU "Environment" "Path" $R1
  cp_unpath_notify:
  SendMessage 0xFFFF 0x001A 0 "STR:Environment" /TIMEOUT=5000
  cp_unpath_done:
  Pop $R6
  Pop $R5
  Pop $R4
  Pop $R3
  Pop $R2
  Pop $R1
  Pop $R0
FunctionEnd
!endif ; BUILD_UNINSTALLER

; Settings and sessions are kept on uninstall as before; only the large model file and the "Open with" entries are removed.
!macro customUnInstall
  ${IfNot} ${isUpdated}
    RMDir /r "$APPDATA\${PRODUCT_NAME}\models"
    DeleteRegKey SHCTX "Software\Classes\Applications\${PRODUCT_FILENAME}.exe"
    DeleteRegKey SHCTX "Software\Classes\*\OpenWithList\${PRODUCT_FILENAME}.exe"
    System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
    Call un.cpRemoveBinFromPath
  ${EndIf}
!macroend
