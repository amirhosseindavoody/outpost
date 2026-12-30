; The Windows installer: one program in your own user folder, a Start menu
; entry, PATH, and an uninstaller. No administrator is asked for.
; Built by scripts/package-windows.sh; /S installs without a window and /D=
; names another folder.

Unicode true
SetCompressor /SOLID lzma
Name "outpost"
OutFile "${OUT}"
RequestExecutionLevel user
InstallDir "$LOCALAPPDATA\Programs\outpost"
InstallDirRegKey HKCU "Software\outpost" "Folder"
Icon "${ICON}"
UninstallIcon "${ICON}"
VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "outpost"
VIAddVersionKey "FileDescription" "Installs outpost"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "ProductVersion" "${VERSION}"
VIAddVersionKey "LegalCopyright" "MIT license"

!include "MUI2.nsh"
!define MUI_ICON "${ICON}"
!define MUI_UNICON "${ICON}"
!define MUI_FINISHPAGE_RUN "$INSTDIR\outpost.exe"
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"
!insertmacro MUI_LANGUAGE "German"
!insertmacro MUI_LANGUAGE "SimpChinese"
!insertmacro MUI_LANGUAGE "TradChinese"

!define UNINSTALL "Software\Microsoft\Windows\CurrentVersion\Uninstall\outpost"

; PATH is changed with PowerShell: a variable in this installer would cut a
; long PATH short.
!macro ChangePath How
  nsExec::Exec `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "$$dir = '$INSTDIR'; $$old = [Environment]::GetEnvironmentVariable('Path', 'User'); $$rest = @($$old -split ';' | Where-Object { $$_ -and $$_ -ne $$dir }); $$new = (@($$rest) + ${How}) -join ';'; if ($$new -ne $$old) { [Environment]::SetEnvironmentVariable('Path', $$new, 'User') }"`
  Pop $0
!macroend

Section "outpost"
  SetOutPath "$INSTDIR"
  ; A running window keeps its file open, but lets it be renamed.
  Delete "$INSTDIR\.outpost.exe.old"
  Rename "$INSTDIR\outpost.exe" "$INSTDIR\.outpost.exe.old"
  File "${FILES}/outpost.exe"
  File "${FILES}/outpostd.exe"
  File "${FILES}/outpostd"
  File "${FILES}/LICENSE.txt"
  Delete "$INSTDIR\.outpost.exe.old"
  WriteUninstaller "$INSTDIR\uninstall.exe"
  CreateShortcut "$SMPROGRAMS\outpost.lnk" "$INSTDIR\outpost.exe"
  WriteRegStr HKCU "Software\outpost" "Folder" "$INSTDIR"
  WriteRegStr HKCU "${UNINSTALL}" "DisplayName" "outpost"
  WriteRegStr HKCU "${UNINSTALL}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNINSTALL}" "DisplayIcon" "$INSTDIR\outpost.exe"
  WriteRegStr HKCU "${UNINSTALL}" "Publisher" "outpost"
  WriteRegStr HKCU "${UNINSTALL}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINSTALL}" "UninstallString" '"$INSTDIR\uninstall.exe"'
  WriteRegStr HKCU "${UNINSTALL}" "QuietUninstallString" '"$INSTDIR\uninstall.exe" /S'
  WriteRegDWORD HKCU "${UNINSTALL}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINSTALL}" "NoRepair" 1
  !insertmacro ChangePath "@($$dir)"
SectionEnd

; Settings in your profile stay: they are yours, and a later install finds them.
Section "Uninstall"
  ; Windows keeps a list of apps that show notifications.
  ExecWait '"$INSTDIR\outpost.exe" --nsh-unregister'
  ; The daemon of folders on this computer runs from a copy, which goes with it.
  nsExec::Exec `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "Get-Process outpostd -ErrorAction SilentlyContinue | Where-Object { $$_.Path -like '$LOCALAPPDATA\outpost\daemon\*' } | Stop-Process -Force"`
  Pop $0
  RMDir /r "$LOCALAPPDATA\outpost\daemon"
  !insertmacro ChangePath "@()"
  Delete "$SMPROGRAMS\outpost.lnk"
  Delete "$INSTDIR\outpost.exe"
  Delete "$INSTDIR\.outpost.exe.old"
  Delete "$INSTDIR\outpostd"
  Delete "$INSTDIR\outpostd.exe"
  Delete "$INSTDIR\.outpostd.exe.old"
  Delete "$INSTDIR\.outpostd.old"
  Delete "$INSTDIR\LICENSE.txt"
  Delete "$INSTDIR\uninstall.exe"
  RMDir "$INSTDIR"
  DeleteRegKey HKCU "${UNINSTALL}"
  DeleteRegKey HKCU "Software\outpost"
SectionEnd
