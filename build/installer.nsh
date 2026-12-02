!include LogicLib.nsh
!ifndef BUILD_UNINSTALLER
Var AGA_DefaultDInstall

; Updates (src/updater.cjs runs this setup with --updated --force-run), as Linger's /update /relaunch: no questions,
; only the progress page titled "Updating Agoragentic Desktop to <version>…", which closes by itself and starts the
; new version. electron-builder already skips the license and folder pages and closes the running app.
; (Functions live inside these page macros: they are inserted after NSIS has its plugins, unlike this file's top.)
!macro customWelcomePage
  Function AGA_SkipIfUpdated
    ${if} ${isUpdated}
      Abort
    ${endif}
  FunctionEnd
  !define MUI_PAGE_CUSTOMFUNCTION_PRE AGA_SkipIfUpdated
  !define MUI_WELCOMEPAGE_TITLE "Welcome to Agoragentic Desktop"
  !define MUI_WELCOMEPAGE_TEXT "Install the desktop workspace and its local language model on this PC.$\r$\n$\r$\nSelect the program folder on the next page. After launch, Quick setup will check your GPU and RAM, help you choose a separate model drive, and test a local reply.$\r$\n$\r$\nNode.js, SQLite and the local inference engines come with the app. When you open it, your agent will help you connect your work apps."
  !insertmacro MUI_PAGE_WELCOME
!macroend

; Assisted installer: use D: for a genuinely fresh install when available.
; Existing registry locations and NSIS's explicit /D= override always win.
!macro customInit
  !insertmacro GetDParameter $R0
  StrCpy $AGA_DefaultDInstall "0"
  ${If} $R0 == ""
    ReadRegStr $R1 HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
    ReadRegStr $R2 HKLM "${INSTALL_REGISTRY_KEY}" InstallLocation
    ${If} $R1 == ""
    ${AndIf} $R2 == ""
      System::Call 'kernel32::GetDriveType(t "D:\\") i .r3'
      ${If} $3 == 3
        StrCpy $AGA_DefaultDInstall "1"
        StrCpy $INSTDIR "D:\Agoragentic\Agoragentic Desktop"
      ${EndIf}
    ${EndIf}
  ${EndIf}
!macroend

; Inserted just before the progress page: its header says this is an update.
!macro customPageAfterChangeDir
  !ifdef allowToChangeInstallationDirectory
    !undef MUI_PAGE_CUSTOMFUNCTION_PRE
    !define MUI_PAGE_CUSTOMFUNCTION_PRE AGA_InstFilesPre
    Function AGA_InstFilesPre
      ${IfNot} ${isUpdated}
        Call instFilesPre
      ${EndIf}
    FunctionEnd
  !endif
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW AGA_InstFilesShow
  Function AGA_InstFilesShow
    ${if} ${isUpdated}
      !insertmacro MUI_HEADER_TEXT "Updating Agoragentic Desktop" "Updating Agoragentic Desktop to ${VERSION}…"
      DetailPrint "Closing Agoragentic Desktop on this computer…"
    ${endif}
  FunctionEnd
!macroend

; The finish page for a first install (with "Run Agoragentic Desktop"); an update skips it and starts the new
; version straight away.
!macro customFinishPage
  Function AGA_StartApp
    ${if} ${isUpdated}
      StrCpy $1 "--updated"
    ${else}
      StrCpy $1 ""
    ${endif}
    ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" "$1"
  FunctionEnd
  Function AGA_FinishPre
    ${if} ${isUpdated}
      Call AGA_StartApp
      Abort
    ${endif}
  FunctionEnd
  !define MUI_PAGE_CUSTOMFUNCTION_PRE AGA_FinishPre
  !define MUI_FINISHPAGE_RUN
  !define MUI_FINISHPAGE_RUN_FUNCTION "AGA_StartApp"
  !insertmacro MUI_PAGE_FINISH
!macroend

!macro customInstallMode
  !insertmacro setInstallModePerUser
  ${If} $AGA_DefaultDInstall == "1"
    StrCpy $INSTDIR "D:\Agoragentic\Agoragentic Desktop"
  ${EndIf}
  Abort
!macroend
!endif

; The app uses this marker to distinguish an installed copy from a portable
; extraction. User data lives beside the install directory and is not removed.
!macro customInstall
  ClearErrors
  FileOpen $0 "$INSTDIR\installed.flag" w
  FileWrite $0 "Agoragentic Desktop installed"
  FileClose $0
  ${if} ${Errors}
    DetailPrint "Could not record the installation; stopping before relaunch."
    Abort
  ${endif}
  ; An update's progress page moves on by itself, so the window closes and the new version starts.
  ${if} ${isUpdated}
    SetAutoClose true
    ; /S suppresses the finish page (and therefore its callback).  Relaunch here
    ; after the marker is durable so a headless updater cannot strand the user
    ; on the old process.
    ; Use the installed executable directly: the runner may not have an
    ; Explorer shell for StdUtils.ExecShellAsUser to hand off to.
    Exec '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --updated'
    ${if} ${Errors}
      DetailPrint "The update was installed but the application could not be restarted."
      Abort
    ${endif}
    ; Both old --updated --force-run clients and newer silent clients use this
    ; single launch. Do not reach the finish callback or builder's doStartApp.
    !insertmacro quitSuccess
  ${endif}
!macroend

!macro customUnInstall
  Delete "$INSTDIR\installed.flag"
!macroend

; Closing a running Desktop before files are replaced, without ever asking (electron-builder's default can end in
; "… is running. Quit it, then select Retry", which Linger's updater hit). Desktop quits by itself when it starts an
; update, so wait up to 20 seconds for it and its local engines to exit, then end every process still running from
; the install folder (Desktop, llama-server, the Prime runner and sidecar, gh). Never a prompt, never a Retry.
!macro customCheckAppRunning
  ; Test the actual CIM command below. The builder's availability macro rejects
  ; Restricted execution policy even though inline inspection is permitted.
  ; Never change execution policy; errors/timeouts still stop this installer.
  System::Call 'kernel32::SetEnvironmentVariable(t, t) i ("AGA_TARGET_EXE", "$INSTDIR\${APP_EXECUTABLE_FILENAME}")'
  StrCpy $R1 0
  aga_wait_for_app:
    ; Match the normalized executable path, not only the image name. A user
    ; may have another isolated Desktop install open at the same time.
      nsExec::Exec `"$PowerShellPath" -NoProfile -NonInteractive -C "try { $$R2=[IO.Path]::GetFullPath($$env:AGA_TARGET_EXE); if (@(Get-CimInstance -ClassName Win32_Process -ErrorAction Stop | ? {$$_.ExecutablePath -and [IO.Path]::GetFullPath($$_.ExecutablePath) -ieq $$R2 }).Count -gt 0) { exit 0 } else { exit 1 } } catch { exit 2 }"`
      Pop $R0
      ${if} $R0 != 0
        ${if} $R0 != 1
          DetailPrint "Unable to verify the target installation process safely; stopping."
          Abort
        ${endif}
      ${endif}
    ${if} $R0 == 0
      ${if} $R1 == 0
        DetailPrint "Waiting for Agoragentic Desktop to close…"
      ${endif}
      ${if} $R1 < 40
        IntOp $R1 $R1 + 1
        Sleep 500
        Goto aga_wait_for_app
      ${endif}
      DetailPrint "Ending Agoragentic Desktop and its local engines…"
        nsExec::Exec `"$PowerShellPath" -NoProfile -NonInteractive -C "try { $$R2=[IO.Path]::GetFullPath($$env:AGA_TARGET_EXE); $$R3=[IO.Path]::GetDirectoryName($$R2)+[IO.Path]::DirectorySeparatorChar; Get-CimInstance -ClassName Win32_Process -ErrorAction Stop | ? {$$_.ExecutablePath -and [IO.Path]::GetFullPath($$_.ExecutablePath) -ieq $$R2} | % { Stop-Process -Id $$_.ProcessId -Force -ErrorAction SilentlyContinue }; Get-CimInstance -ClassName Win32_Process -ErrorAction Stop | ? {$$_.ExecutablePath -and [IO.Path]::GetFullPath($$_.ExecutablePath).StartsWith($$R3, [StringComparison]::OrdinalIgnoreCase)} | % { Stop-Process -Id $$_.ProcessId -Force -ErrorAction SilentlyContinue } } catch { exit 2 }"`
        Pop $0
        ${if} $0 != 0
          DetailPrint "Unable to stop the target installation process safely; stopping."
          Abort
        ${endif}
      Sleep 1500
    ${endif}
!macroend
