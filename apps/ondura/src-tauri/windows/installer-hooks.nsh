; Non-ASCII characters are written as ${U+XXXX} because NSIS reads this file in the ANSI code page.
; Ondura NSIS hooks.
; The suite is a single binary; every app gets its own Start menu and desktop
; shortcut that launches the binary with `--app <id>`. Calendar, contacts and
; tasks are modules inside Ondura Mail and have no shortcut of their own.
; When a new app becomes available, add it to the hooks below, to
; `bundle.resources` in tauri.conf.json and to src-tauri/linux/.
;
; Components: three groups, each can be installed on its own: Ondura Mail,
; the office apps (Text, Tabellen, Pr${U+00E4}sentation, PDF, Notizen, Planer,
; Diagramme; no server needed) and the apps for an Ondura Server (Meet,
; Drive, Sites, Archiv, Formulare). The choice is made on a page of
; installer.nsi (functions below), with `/APPS=mail,office,server` (any of
; them) on the command line for silent installs (Ondura Setup passes it;
; `/MAILONLY` and `/OFFICEONLY` still work and leave the server apps as they
; were), and remembered in the registry. It is written to components.ini next
; to the binary, which the app reads to hide the apps that are not installed.
;
; Desktop shortcuts are optional (checkbox on the same page, `/NODESKTOP` or
; `/DESKTOP` on the command line) and remembered in the registry as well, so
; the next installation offers the same choice. A silent or passive run over
; an existing installation (updates, Microsoft Store) without either option
; leaves the desktop as it is: it creates no shortcuts and removes only those
; of apps that are no longer installed (OnduraDesktopKeep).

!include nsDialogs.nsh
!include LogicLib.nsh

!define ONDURA_KEY "Software\MirraNET\Ondura"

Var OnduraMail
Var OnduraOffice
Var OnduraServer
Var OnduraServerBox
Var OnduraMailBox
Var OnduraOfficeBox
Var OnduraDefault
Var OnduraDefaultBox
Var OnduraDesktop
Var OnduraDesktopBox
; 1: an unattended update, the desktop stays as it is.
Var OnduraDesktopKeep
; 1: the group whose old shortcuts are being removed is still installed.
Var OnduraGroupStays
; 1: installed in Program Files, where only administrators can write.
Var OnduraInPrograms

; Previous selection (or everything), then command line overrides.
Function OnduraDefaults
  ${If} $OnduraMail != ""
    Return
  ${EndIf}
  StrCpy $OnduraMail 1
  StrCpy $OnduraOffice 1
  StrCpy $OnduraServer 1
  StrCpy $OnduraDesktop 1
  ClearErrors
  ReadRegStr $0 HKLM "${ONDURA_KEY}" "Mail"
  ${IfNot} ${Errors}
    StrCpy $OnduraMail $0
    ReadRegStr $OnduraOffice HKLM "${ONDURA_KEY}" "Office"
    ; Before 1.1.105 the server apps came with every installation.
    ClearErrors
    ReadRegStr $0 HKLM "${ONDURA_KEY}" "Server"
    ${IfNot} ${Errors}
      StrCpy $OnduraServer $0
    ${EndIf}
  ${EndIf}
  ClearErrors
  ReadRegStr $0 HKLM "${ONDURA_KEY}" "Desktop"
  ${IfNot} ${Errors}
  ${AndIf} $0 == 0
    StrCpy $OnduraDesktop 0
  ${EndIf}
  ClearErrors
  ${GetOptions} $CMDLINE "/NODESKTOP" $0
  ${IfNot} ${Errors}
    StrCpy $OnduraDesktop 0
  ${EndIf}
  ClearErrors
  ${GetOptions} $CMDLINE "/DESKTOP" $0
  ${IfNot} ${Errors}
    StrCpy $OnduraDesktop 1
  ${EndIf}
  ClearErrors
  ${GetOptions} $CMDLINE "/MAILONLY" $0
  ${IfNot} ${Errors}
    StrCpy $OnduraMail 1
    StrCpy $OnduraOffice 0
  ${EndIf}
  ClearErrors
  ${GetOptions} $CMDLINE "/OFFICEONLY" $0
  ${IfNot} ${Errors}
    StrCpy $OnduraMail 0
    StrCpy $OnduraOffice 1
  ${EndIf}
  ClearErrors
  ${GetOptions} $CMDLINE "/APPS=" $1
  ${IfNot} ${Errors}
    StrCpy $OnduraMail 0
    StrCpy $OnduraOffice 0
    StrCpy $OnduraServer 0
    ${StrLoc} $0 "$1" "mail" ">"
    ${If} $0 != ""
      StrCpy $OnduraMail 1
    ${EndIf}
    ${StrLoc} $0 "$1" "office" ">"
    ${If} $0 != ""
      StrCpy $OnduraOffice 1
    ${EndIf}
    ${StrLoc} $0 "$1" "server" ">"
    ${If} $0 != ""
      StrCpy $OnduraServer 1
    ${EndIf}
  ${EndIf}
  ${If} $OnduraMail != 1
  ${AndIf} $OnduraOffice != 1
  ${AndIf} $OnduraServer != 1
    StrCpy $OnduraMail 1
  ${EndIf}
  ; Offered on a fresh installation; updates keep what the user has chosen.
  StrCpy $OnduraDefault 0
  ClearErrors
  ReadRegStr $0 HKLM "${ONDURA_KEY}" "Mail"
  ${If} ${Errors}
    StrCpy $OnduraDefault 1
  ${EndIf}
FunctionEnd

Function OnduraComponentsPage
  Call SkipIfPassive
  Call OnduraDefaults
  !insertmacro MUI_HEADER_TEXT "$(OnduraAppsTitle)" "$(OnduraAppsSubtitle)"
  nsDialogs::Create 1018
  Pop $0
  ${If} $0 == error
    Abort
  ${EndIf}
  ${NSD_CreateCheckbox} 0 0 100% 12u "Ondura Mail"
  Pop $OnduraMailBox
  ${NSD_CreateLabel} 14u 12u -14u 18u "$(OnduraMailText)"
  Pop $0
  ${NSD_CreateCheckbox} 0 30u 100% 12u "$(OnduraOfficeApps)"
  Pop $OnduraOfficeBox
  ${NSD_CreateLabel} 14u 42u -14u 16u "$(OnduraOfficeText)"
  Pop $0
  ${NSD_CreateCheckbox} 0 60u 100% 12u "$(OnduraServerApps)"
  Pop $OnduraServerBox
  ${NSD_CreateLabel} 14u 72u -14u 16u "$(OnduraServerText)"
  Pop $0
  ${NSD_CreateLabel} 0 90u 100% 16u "$(OnduraAppsHint)"
  Pop $0
  ${NSD_CreateCheckbox} 0 108u 100% 12u "$(OnduraDesktopShortcuts)"
  Pop $OnduraDesktopBox
  ${NSD_CreateCheckbox} 0 122u 100% 12u "$(OnduraDefaultApps)"
  Pop $OnduraDefaultBox
  ${NSD_CreateLabel} 14u 134u -14u 16u "$(OnduraDefaultAppsText)"
  Pop $0
  ${If} $OnduraDesktop == 1
    ${NSD_Check} $OnduraDesktopBox
  ${EndIf}
  ${If} $OnduraDefault == 1
    ${NSD_Check} $OnduraDefaultBox
  ${EndIf}
  ${If} $OnduraMail == 1
    ${NSD_Check} $OnduraMailBox
  ${EndIf}
  ${If} $OnduraOffice == 1
    ${NSD_Check} $OnduraOfficeBox
  ${EndIf}
  ${If} $OnduraServer == 1
    ${NSD_Check} $OnduraServerBox
  ${EndIf}
  nsDialogs::Show
FunctionEnd

Function OnduraComponentsLeave
  ${NSD_GetState} $OnduraMailBox $0
  ${NSD_GetState} $OnduraOfficeBox $1
  ${NSD_GetState} $OnduraServerBox $2
  ${If} $0 != ${BST_CHECKED}
  ${AndIf} $1 != ${BST_CHECKED}
  ${AndIf} $2 != ${BST_CHECKED}
    MessageBox MB_ICONEXCLAMATION|MB_OK "$(OnduraAppsNone)"
    Abort
  ${EndIf}
  StrCpy $OnduraMail 0
  StrCpy $OnduraOffice 0
  StrCpy $OnduraServer 0
  ${If} $2 == ${BST_CHECKED}
    StrCpy $OnduraServer 1
  ${EndIf}
  ${If} $0 == ${BST_CHECKED}
    StrCpy $OnduraMail 1
  ${EndIf}
  ${If} $1 == ${BST_CHECKED}
    StrCpy $OnduraOffice 1
  ${EndIf}
  ${NSD_GetState} $OnduraDesktopBox $0
  StrCpy $OnduraDesktop 0
  ${If} $0 == ${BST_CHECKED}
    StrCpy $OnduraDesktop 1
  ${EndIf}
  ${NSD_GetState} $OnduraDefaultBox $0
  StrCpy $OnduraDefault 0
  ${If} $0 == ${BST_CHECKED}
    StrCpy $OnduraDefault 1
  ${EndIf}
FunctionEnd

; Default apps. Since Windows 8 an app may not make itself the default; it
; registers what it can open ("Capabilities", listed under RegisteredApplications)
; so it appears in Settings › Apps › Default apps, where the user confirms.
!define ONDURA_CAPS "${ONDURA_KEY}\Capabilities"

!macro ONDURA_CAP_FILE EXT CLASS
  WriteRegStr HKLM "${ONDURA_CAPS}\FileAssociations" ".${EXT}" "${CLASS}"
!macroend

!macro ONDURA_REGISTER_CAPABILITIES
  DeleteRegKey HKLM "${ONDURA_CAPS}"
  WriteRegStr HKLM "${ONDURA_CAPS}" "ApplicationName" "Ondura"
  WriteRegStr HKLM "${ONDURA_CAPS}" "ApplicationIcon" "$INSTDIR\${MAINBINARYNAME}.exe,0"
  WriteRegStr HKLM "${ONDURA_CAPS}" "ApplicationDescription" "$(OnduraCapsText)"
  ${If} $OnduraOffice == 1
    !insertmacro ONDURA_CAP_FILE "docx" "Ondura.Text.docx"
    !insertmacro ONDURA_CAP_FILE "odt" "Ondura.Text.odt"
    !insertmacro ONDURA_CAP_FILE "xlsx" "Ondura.Tabellen.xlsx"
    !insertmacro ONDURA_CAP_FILE "ods" "Ondura.Tabellen.ods"
    !insertmacro ONDURA_CAP_FILE "pptx" "Ondura.Praesentation.pptx"
    !insertmacro ONDURA_CAP_FILE "odp" "Ondura.Praesentation.odp"
    !insertmacro ONDURA_CAP_FILE "pdf" "Ondura.PDF.pdf"
    !insertmacro ONDURA_CAP_FILE "drawio" "Ondura.Diagramme.drawio"
  ${EndIf}
  ${If} $OnduraServer == 1
    !insertmacro ONDURA_CAP_FILE "ondform" "Ondura.Formulare.ondform"
  ${EndIf}
  DeleteRegKey HKLM "Software\Classes\Ondura.Mail.mailto"
  ${If} $OnduraMail == 1
    ; mailto: links open a new message in Ondura Mail (`--mailto <link>`).
    WriteRegStr HKLM "Software\Classes\Ondura.Mail.mailto" "" "$(OnduraMailtoName)"
    WriteRegStr HKLM "Software\Classes\Ondura.Mail.mailto" "URL Protocol" ""
    WriteRegStr HKLM "Software\Classes\Ondura.Mail.mailto\DefaultIcon" "" "$INSTDIR\icons\mail.ico,0"
    WriteRegStr HKLM "Software\Classes\Ondura.Mail.mailto\shell\open\command" "" '"$INSTDIR\ondura-mail.exe" --mailto "%1"'
    WriteRegStr HKLM "${ONDURA_CAPS}\URLAssociations" "mailto" "Ondura.Mail.mailto"
  ${EndIf}
  WriteRegStr HKLM "Software\RegisteredApplications" "Ondura" "${ONDURA_CAPS}"
!macroend

; Opens Ondura's page in Settings › Default apps (Windows 11; Windows 10 opens
; the default apps overview). Interactive installations only.
!macro ONDURA_OFFER_DEFAULTS
  ${If} $OnduraDefault == 1
  ${AndIfNot} ${Silent}
  ${AndIf} $UpdateMode <> 1
  ${AndIf} $PassiveMode <> 1
    ExecShell "open" "ms-settings:defaultapps?registeredAppMachine=Ondura"
  ${EndIf}
!macroend

; AppUserModelID of a shortcut: the same id as the app's windows
; (windows.rs `app_user_model_id`), so pinned shortcuts and open windows share
; one taskbar button per app. Same steps as SetLnkAppUserModelId in utils.nsh.
!macro ONDURA_SET_AUMID SHORTCUT AUMID
  !insertmacro ComHlpr_CreateInProcInstance ${CLSID_ShellLink} ${IID_IShellLink} r0 ""
  ${If} $0 P<> 0
    ${IUnknown::QueryInterface} $0 '("${IID_IPersistFile}",.r1)'
    ${If} $1 P<> 0
      ${IPersistFile::Load} $1 '("${SHORTCUT}", ${STGM_READWRITE})'
      ${IUnknown::QueryInterface} $0 '("${IID_IPropertyStore}",.r2)'
      ${If} $2 P<> 0
        System::Call 'Oleaut32::SysAllocString(w "${AUMID}") i.r3'
        System::Call '*${SYSSTRUCT_PROPERTYKEY}(${PKEY_AppUserModel_ID})p.r4'
        System::Call '*${SYSSTRUCT_PROPVARIANT}(${VT_BSTR},,&i4 $3)p.r5'
        ${IPropertyStore::SetValue} $2 '($4,$5)'
        System::Call 'Oleaut32::SysFreeString($3)'
        System::Free $4
        System::Free $5
        ${IPropertyStore::Commit} $2 ""
        ${IUnknown::Release} $2 ""
        ${IPersistFile::Save} $1 '("${SHORTCUT}",1)'
      ${EndIf}
      ${IUnknown::Release} $1 ""
    ${EndIf}
    ${IUnknown::Release} $0 ""
  ${EndIf}
!macroend

; Whether this run leaves the desktop alone: silent or passive, over an
; existing installation, and the command line does not say otherwise.
!macro ONDURA_DESKTOP_KEEP
  StrCpy $OnduraDesktopKeep 0
  ${If} ${Silent}
  ${OrIf} $PassiveMode = 1
    ClearErrors
    ReadRegStr $0 HKLM "${ONDURA_KEY}" "Mail"
    ${IfNot} ${Errors}
    ${OrIf} $UpdateMode = 1
      StrCpy $OnduraDesktopKeep 1
    ${EndIf}
    ClearErrors
    ${GetOptions} $CMDLINE "/DESKTOP" $0
    ${IfNot} ${Errors}
      StrCpy $OnduraDesktopKeep 0
    ${EndIf}
    ClearErrors
    ${GetOptions} $CMDLINE "/NODESKTOP" $0
    ${IfNot} ${Errors}
      StrCpy $OnduraDesktopKeep 0
    ${EndIf}
    ClearErrors
  ${EndIf}
!macroend

; Each app is its own program (ondura-<id>.exe, see windows.rs).
!macro ONDURA_APP_SHORTCUT NAME ID
  CreateShortcut "$SMPROGRAMS\Ondura\${NAME}.lnk" "$INSTDIR\ondura-${ID}.exe" "" "$INSTDIR\icons\${ID}.ico" 0
  !insertmacro ONDURA_SET_AUMID "$SMPROGRAMS\Ondura\${NAME}.lnk" "${BUNDLEID}.${ID}"
  ${If} $OnduraDesktopKeep == 1
    ; Nothing to do: shortcuts that are there still lead to the app.
  ${ElseIf} $OnduraDesktop == 1
    CreateShortcut "$DESKTOP\${NAME}.lnk" "$INSTDIR\ondura-${ID}.exe" "" "$INSTDIR\icons\${ID}.ico" 0
    !insertmacro ONDURA_SET_AUMID "$DESKTOP\${NAME}.lnk" "${BUNDLEID}.${ID}"
  ${Else}
    Delete "$DESKTOP\${NAME}.lnk"
  ${EndIf}
!macroend

!macro ONDURA_DOC_ICON CLASS ID
  WriteRegStr SHCTX "Software\Classes\${CLASS}\DefaultIcon" "" "$INSTDIR\icons\${ID}.ico,0"
!macroend

!macro ONDURA_APP_REMOVE NAME
  Delete "$SMPROGRAMS\Ondura\${NAME}.lnk"
  ${If} $OnduraDesktopKeep != 1
  ${OrIf} $OnduraGroupStays != 1
    Delete "$DESKTOP\${NAME}.lnk"
  ${EndIf}
!macroend

; Shortcut names in every installer language (the language may change
; between installations).
!macro ONDURA_OFFICE_REMOVE
  !insertmacro ONDURA_APP_REMOVE "Ondura Text"
  !insertmacro ONDURA_APP_REMOVE "Ondura Texte"
  !insertmacro ONDURA_APP_REMOVE "Ondura Tabellen"
  !insertmacro ONDURA_APP_REMOVE "Ondura Sheets"
  !insertmacro ONDURA_APP_REMOVE "Ondura Tableur"
  !insertmacro ONDURA_APP_REMOVE "Ondura Pr${U+00E4}sentation"
  !insertmacro ONDURA_APP_REMOVE "Ondura Slides"
  !insertmacro ONDURA_APP_REMOVE "Ondura Pr${U+00E9}sentation"
  !insertmacro ONDURA_APP_REMOVE "Ondura PDF"
  !insertmacro ONDURA_APP_REMOVE "Ondura Notizen"
  !insertmacro ONDURA_APP_REMOVE "Ondura Notes"
  !insertmacro ONDURA_APP_REMOVE "Ondura Planer"
  !insertmacro ONDURA_APP_REMOVE "Ondura Planner"
  !insertmacro ONDURA_APP_REMOVE "Ondura Planificateur"
  !insertmacro ONDURA_APP_REMOVE "Ondura Diagramme"
  !insertmacro ONDURA_APP_REMOVE "Ondura Diagrams"
  !insertmacro ONDURA_APP_REMOVE "Ondura Diagrammes"
!macroend

!macro ONDURA_FORMS_REMOVE
  !insertmacro ONDURA_APP_REMOVE "Ondura Formulare"
  !insertmacro ONDURA_APP_REMOVE "Ondura Forms"
  !insertmacro ONDURA_APP_REMOVE "Ondura Formulaires"
!macroend

!macro ONDURA_ARCHIVE_REMOVE
  !insertmacro ONDURA_APP_REMOVE "Ondura Archiv"
  !insertmacro ONDURA_APP_REMOVE "Ondura Archive"
  !insertmacro ONDURA_APP_REMOVE "Ondura Archives"
!macroend

; "Ondura Update" service: installs signed updates without a UAC prompt
; (update_helper.rs). Every user may start it; it only accepts installers
; signed with the Ondura update key.
!define ONDURA_SERVICE "OnduraUpdate"
!define ONDURA_AGENT "OnduraAgent"
!define ONDURA_SC '"$SYSDIR\sc.exe"'

; What lies in the installation folder runs as the system: the service itself
; and the uninstaller an update calls. So there is a service in Program Files
; only, which Windows keeps closed to users. On another drive ("D:\Ondura") a
; user may have made the folder or one above it, keeps rights in it and could
; put another program in the service's place, whatever is set on the folder
; here. There an update asks for administrator rights.
!macro ONDURA_PROBE_FOLDER
  StrCpy $OnduraInPrograms 0
  StrLen $0 "$PROGRAMFILES64\"
  StrCpy $1 "$INSTDIR\" $0
  ${If} $1 == "$PROGRAMFILES64\"
    StrCpy $OnduraInPrograms 1
  ${EndIf}
!macroend

; On another drive a new folder usually lets everyone write. A folder of
; Ondura's own is closed before anything is copied, so that no user changes
; the programs the others run: system and administrators full control, users
; read and run. Any other folder may hold someone's files and is left as it is.
!macro ONDURA_CLOSE_FOLDER
  ${If} $OnduraInPrograms != 1
    ${GetFileName} "$INSTDIR" $0
    ${StrLoc} $1 "$0" "Ondura" ">"
    ${If} $1 != ""
      ; Whoever made the folder could open it again as its owner.
      nsExec::Exec '"$SYSDIR\icacls.exe" "$INSTDIR" /setowner *S-1-5-32-544'
      Pop $0
      nsExec::Exec '"$SYSDIR\icacls.exe" "$INSTDIR" /inheritance:r /grant:r *S-1-5-18:(OI)(CI)F *S-1-5-32-544:(OI)(CI)F *S-1-5-32-545:(OI)(CI)RX'
      Pop $0
      ${If} $0 == 0
        ; What was put here while it was open is not kept: libraries, which
        ; the programs would load, and programs under Ondura's names (written
        ; over, a file would still belong to whoever made it).
        Delete "$INSTDIR\*.dll"
        Delete "$INSTDIR\ondura*.exe"
      ${EndIf}
    ${EndIf}
  ${EndIf}
!macroend

!macro ONDURA_SERVICE_INSTALL
  ${If} $OnduraInPrograms == 1
    !insertmacro ONDURA_SERVICE_CREATE
    !insertmacro ONDURA_AGENT_CREATE
  ${Else}
    nsExec::Exec '${ONDURA_SC} delete ${ONDURA_SERVICE}'
    Pop $0
    nsExec::Exec '${ONDURA_SC} delete ${ONDURA_AGENT}'
    Pop $0
  ${EndIf}
!macroend

; "Ondura Agent" service (agent.rs): keeps a line to the organisation's Ondura
; server. It is only registered here and stays off until somebody at this
; computer allows their organisation to manage Ondura; the update service
; switches it on then (agent_setup.rs). It runs under an account of its own
; that has hardly any rights.
!macro ONDURA_AGENT_CREATE
  ; (An existing service keeps whether it starts with Windows.)
  nsExec::Exec '${ONDURA_SC} create ${ONDURA_AGENT} binPath= "\"$INSTDIR\${MAINBINARYNAME}.exe\" --agent" start= demand obj= "NT SERVICE\${ONDURA_AGENT}" DisplayName= "Ondura Agent"'
  Pop $0
  nsExec::Exec '${ONDURA_SC} config ${ONDURA_AGENT} binPath= "\"$INSTDIR\${MAINBINARYNAME}.exe\" --agent" obj= "NT SERVICE\${ONDURA_AGENT}"'
  Pop $0
  nsExec::Exec '${ONDURA_SC} description ${ONDURA_AGENT} "Verbindet diesen Computer mit dem Ondura Server Ihrer Organisation (Updates und Ger${U+00E4}tedaten). L${U+00E4}uft nur, wenn Sie der Verwaltung zugestimmt haben."'
  Pop $0
  nsExec::Exec '${ONDURA_SC} failure ${ONDURA_AGENT} reset= 86400 actions= restart/60000/restart/60000/restart/300000'
  Pop $0
  ; SYSTEM and administrators: full control; users: query only.
  nsExec::Exec '${ONDURA_SC} sdset ${ONDURA_AGENT} D:(A;;CCLCSWRPWPDTLOCRRC;;;SY)(A;;CCDCLCSWRPWPDTLOCRSDRCWDWO;;;BA)(A;;CCLCSWLOCRRC;;;IU)(A;;CCLCSWLOCRRC;;;AU)'
  Pop $0
  ; The servers it talks to and its secrets: written by the system, read by
  ; the agent, closed to everybody else.
  CreateDirectory "$INSTDIR\agent"
  nsExec::Exec '"$SYSDIR\icacls.exe" "$INSTDIR\agent" /inheritance:r /grant:r *S-1-5-18:(OI)(CI)F *S-1-5-32-544:(OI)(CI)F "NT SERVICE\${ONDURA_AGENT}:(OI)(CI)R"'
  Pop $0
  ${If} ${FileExists} "$INSTDIR\agent\agent.json"
    nsExec::Exec '${ONDURA_SC} start ${ONDURA_AGENT}'
    Pop $0
  ${EndIf}
!macroend

!macro ONDURA_SERVICE_CREATE
  nsExec::Exec '${ONDURA_SC} create ${ONDURA_SERVICE} binPath= "\"$INSTDIR\${MAINBINARYNAME}.exe\" --update-service" start= demand obj= LocalSystem DisplayName= "Ondura Update"'
  Pop $0
  nsExec::Exec '${ONDURA_SC} config ${ONDURA_SERVICE} binPath= "\"$INSTDIR\${MAINBINARYNAME}.exe\" --update-service" start= demand obj= LocalSystem'
  Pop $0
  nsExec::Exec '${ONDURA_SC} description ${ONDURA_SERVICE} "Installiert signierte Ondura-Updates im Hintergrund."'
  Pop $0
  ; SYSTEM and administrators: full control; interactive and authenticated
  ; users: query and start.
  nsExec::Exec '${ONDURA_SC} sdset ${ONDURA_SERVICE} D:(A;;CCLCSWRPWPDTLOCRRC;;;SY)(A;;CCDCLCSWRPWPDTLOCRSDRCWDWO;;;BA)(A;;CCLCSWRPLOCRRC;;;IU)(A;;CCLCSWRPLOCRRC;;;AU)'
  Pop $0
!macroend

!macro ONDURA_SERVICE_STOP
  nsExec::Exec '${ONDURA_SC} stop ${ONDURA_SERVICE}'
  Pop $0
  ; The agent runs all the time; it starts again after the update.
  nsExec::Exec '${ONDURA_SC} stop ${ONDURA_AGENT}'
  Pop $0
  ; The update service stops itself right after starting an update; give both
  ; a moment so ondura.exe is no longer in use.
  Sleep 1500
!macroend

; Before the program files are replaced: ends the helper that makes previews
; for the Explorer (`ondura-drive.exe --thumbnails`, src/drive_thumbs.rs).
; Windows starts it, so it doesn't quit with the apps, and it holds
; ondura_core.dll. The Restart Manager can't end it during an update: the
; installer runs in the session of the services then, not in the person's.
; For the same reason an update (WAIT 1) gives the apps, which were asked to
; quit, up to 30 seconds to do so. Apps themselves are never ended here.
; (`release_files` in src/update.rs tests this command on Windows.)
!define ONDURA_RELEASE `for ($$i = 0; $$i -lt 60; $$i++) { $$all = @(Get-CimInstance Win32_Process -Filter 'Name like ''ondura%''' | Where-Object { $$_.ExecutablePath -and (Split-Path $$_.ExecutablePath) -eq $$env:ONDURA_FOLDER }); $$old = @($$all | Where-Object { $$_.Name -eq 'ondura-drive.exe' -and $$_.CommandLine -like '* --thumbnails*' }); foreach ($$p in $$old) { Stop-Process -Id $$p.ProcessId -Force; Wait-Process -Id $$p.ProcessId -Timeout 5 }; if ($$all.Count -eq $$old.Count -or $$env:ONDURA_WAIT -ne '1') { break }; Start-Sleep -Milliseconds 500 }`

!macro ONDURA_RELEASE_FILES WAIT
  System::Call 'kernel32::SetEnvironmentVariable(t "ONDURA_FOLDER", t "$INSTDIR")'
  System::Call 'kernel32::SetEnvironmentVariable(t "ONDURA_WAIT", t "${WAIT}")'
  nsExec::Exec /TIMEOUT=60000 `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -Command "$$ErrorActionPreference = 'SilentlyContinue'; ${ONDURA_RELEASE}"`
  Pop $0
!macroend

!macro NSIS_HOOK_PREINSTALL
  !insertmacro ONDURA_SERVICE_STOP
  !insertmacro ONDURA_PROBE_FOLDER
  !insertmacro ONDURA_CLOSE_FOLDER
  Call OnduraDefaults
  !insertmacro ONDURA_DESKTOP_KEEP
  ; The first versions installed per user. Ondura Setup removes such an
  ; installation, running as that user. Not from here: the registry of the
  ; user (HKCU) names the uninstaller, any program of theirs can write there,
  ; and this installer would run it as administrator.
!macroend

!macro NSIS_HOOK_POSTINSTALL
  CreateDirectory "$SMPROGRAMS\Ondura"
  ; Archive and Forms shortcuts are removed first in every language, so a
  ; language change leaves no stale shortcut behind.
  StrCpy $OnduraGroupStays $OnduraServer
  !insertmacro ONDURA_ARCHIVE_REMOVE
  !insertmacro ONDURA_FORMS_REMOVE
  ${If} $OnduraServer == 1
    !insertmacro ONDURA_APP_SHORTCUT "Ondura Meet" "meet"
    !insertmacro ONDURA_APP_SHORTCUT "Ondura Drive" "drive"
    !insertmacro ONDURA_APP_SHORTCUT "Ondura Sites" "sites"
    !insertmacro ONDURA_APP_SHORTCUT "$(OnduraNameArchive)" "archive"
    !insertmacro ONDURA_APP_SHORTCUT "$(OnduraNameForms)" "forms"
    !insertmacro ONDURA_DOC_ICON "Ondura.Formulare.ondform" "forms"
  ${Else}
    !insertmacro ONDURA_APP_REMOVE "Ondura Meet"
    !insertmacro ONDURA_APP_REMOVE "Ondura Drive"
    !insertmacro ONDURA_APP_REMOVE "Ondura Sites"
    !insertmacro APP_UNASSOCIATE "ondform" "Ondura.Formulare.ondform"
    ; Ondura Drive starts with Windows for the signed-in user; not without it.
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Ondura Drive"
  ${EndIf}
  StrCpy $OnduraGroupStays $OnduraMail
  ${If} $OnduraMail == 1
    !insertmacro ONDURA_APP_SHORTCUT "Ondura Mail" "mail"
  ${Else}
    !insertmacro ONDURA_APP_REMOVE "Ondura Mail"
  ${EndIf}
  StrCpy $OnduraGroupStays $OnduraOffice
  !insertmacro ONDURA_OFFICE_REMOVE
  ${If} $OnduraOffice == 1
    !insertmacro ONDURA_APP_SHORTCUT "$(OnduraNameText)" "text"
    !insertmacro ONDURA_APP_SHORTCUT "$(OnduraNameSheets)" "sheets"
    !insertmacro ONDURA_APP_SHORTCUT "$(OnduraNameSlides)" "slides"
    !insertmacro ONDURA_APP_SHORTCUT "Ondura PDF" "pdf"
    !insertmacro ONDURA_APP_SHORTCUT "$(OnduraNameNotes)" "notes"
    !insertmacro ONDURA_APP_SHORTCUT "$(OnduraNamePlanner)" "planner"
    !insertmacro ONDURA_APP_SHORTCUT "$(OnduraNameDiagram)" "diagram"
    ; Tauri registers every file type with the suite icon; documents show the
    ; icon of the app that opens them instead (written after Tauri's keys).
    !insertmacro ONDURA_DOC_ICON "Ondura.Text.docx" "text"
    !insertmacro ONDURA_DOC_ICON "Ondura.Text.odt" "text"
    !insertmacro ONDURA_DOC_ICON "Ondura.Tabellen.xlsx" "sheets"
    !insertmacro ONDURA_DOC_ICON "Ondura.Tabellen.ods" "sheets"
    !insertmacro ONDURA_DOC_ICON "Ondura.Praesentation.pptx" "slides"
    !insertmacro ONDURA_DOC_ICON "Ondura.Praesentation.odp" "slides"
    !insertmacro ONDURA_DOC_ICON "Ondura.PDF.pdf" "pdf"
    !insertmacro ONDURA_DOC_ICON "Ondura.Diagramme.drawio" "diagram"
    !insertmacro UPDATEFILEASSOC
  ${Else}
    ; Without the office apps Ondura does not open Office files.
    !insertmacro APP_UNASSOCIATE "docx" "Ondura.Text.docx"
    !insertmacro APP_UNASSOCIATE "xlsx" "Ondura.Tabellen.xlsx"
    !insertmacro APP_UNASSOCIATE "pptx" "Ondura.Praesentation.pptx"
    !insertmacro APP_UNASSOCIATE "odt" "Ondura.Text.odt"
    !insertmacro APP_UNASSOCIATE "ods" "Ondura.Tabellen.ods"
    !insertmacro APP_UNASSOCIATE "odp" "Ondura.Praesentation.odp"
    !insertmacro APP_UNASSOCIATE "pdf" "Ondura.PDF.pdf"
    !insertmacro APP_UNASSOCIATE "drawio" "Ondura.Diagramme.drawio"
    !insertmacro UPDATEFILEASSOC
  ${EndIf}
  !insertmacro ONDURA_SERVICE_INSTALL
  !insertmacro ONDURA_REGISTER_CAPABILITIES
  !insertmacro ONDURA_OFFER_DEFAULTS
  WriteINIStr "$INSTDIR\components.ini" "Apps" "mail" $OnduraMail
  WriteINIStr "$INSTDIR\components.ini" "Apps" "office" $OnduraOffice
  WriteINIStr "$INSTDIR\components.ini" "Apps" "server" $OnduraServer
  WriteRegStr HKLM "${ONDURA_KEY}" "Mail" $OnduraMail
  WriteRegStr HKLM "${ONDURA_KEY}" "Office" $OnduraOffice
  WriteRegStr HKLM "${ONDURA_KEY}" "Server" $OnduraServer
  ${If} $OnduraDesktopKeep != 1
    WriteRegStr HKLM "${ONDURA_KEY}" "Desktop" $OnduraDesktop
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  !insertmacro ONDURA_SERVICE_STOP
  ${If} $UpdateMode <> 1
    nsExec::Exec '${ONDURA_SC} delete ${ONDURA_SERVICE}'
    Pop $0
    nsExec::Exec '${ONDURA_SC} delete ${ONDURA_AGENT}'
    Pop $0
    ; What the services keep in the program folder: the log, the folder
    ; installers start from and the agent's list of servers. They exist in
    ; Program Files only; elsewhere a link of that name could lead the
    ; deletion to other files.
    Delete "$INSTDIR\update.log"
    StrLen $0 "$PROGRAMFILES64\"
    StrCpy $1 "$INSTDIR\" $0
    ${If} $1 == "$PROGRAMFILES64\"
      RMDir /r "$INSTDIR\update"
      RMDir /r "$INSTDIR\agent"
    ${EndIf}
  ${EndIf}
  !insertmacro ONDURA_APP_REMOVE "Ondura Mail"
  !insertmacro ONDURA_APP_REMOVE "Ondura Meet"
  !insertmacro ONDURA_APP_REMOVE "Ondura Drive"
  !insertmacro ONDURA_APP_REMOVE "Ondura Sites"
  !insertmacro ONDURA_ARCHIVE_REMOVE
  !insertmacro ONDURA_FORMS_REMOVE
  !insertmacro ONDURA_OFFICE_REMOVE
  RMDir "$SMPROGRAMS\Ondura"
  Delete "$INSTDIR\components.ini"
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $UpdateMode <> 1
    DeleteRegValue HKLM "Software\RegisteredApplications" "Ondura"
    DeleteRegKey HKLM "Software\Classes\Ondura.Mail.mailto"
    DeleteRegKey HKLM "${ONDURA_KEY}"
    ; Autostart of Ondura Drive (set by the app for the signed-in user).
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Ondura Drive"
    ; Its previews for the Explorer (src/drive_thumbs.rs).
    DeleteRegKey HKCU "Software\Classes\CLSID\{3470DA7A-40CE-463A-AC00-2C1184BF2A41}"
  ${EndIf}
!macroend
