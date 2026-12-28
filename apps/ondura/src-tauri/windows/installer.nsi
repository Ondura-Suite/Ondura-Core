; Ondura installer: the NSIS template of tauri-cli 2.12.5 with one addition,
; a page to choose the apps (marked "Ondura:" below). Its functions live in
; installer-hooks.nsh. When updating tauri-cli, refresh this file from
; crates/tauri-bundler/src/bundle/windows/nsis/installer.nsi and re-apply it.
Unicode true
ManifestDPIAware true
; Add in `dpiAwareness` `PerMonitorV2` to manifest for Windows 10 1607+ (note this should not affect lower versions since they should be able to ignore this and pick up `dpiAware` `true` set by `ManifestDPIAware true`)
; Currently undocumented on NSIS's website but is in the Docs folder of source tree, see
; https://github.com/kichik/nsis/blob/5fc0b87b819a9eec006df4967d08e522ddd651c9/Docs/src/attributes.but#L286-L300
; https://github.com/tauri-apps/tauri/pull/10106
ManifestDPIAwareness PerMonitorV2

!if "{{compression}}" == "none"
  SetCompress off
!else
  ; Set the compression algorithm. We default to LZMA.
  SetCompressor /SOLID "{{compression}}"
!endif

; Keep above !include to stay ahead of any plugin command
; see https://github.com/tauri-apps/tauri/pull/15422#discussion_r3289239624
{{#if signed_plugins_path}}
!addplugindir "{{signed_plugins_path}}"
{{/if}}

!include MUI2.nsh
!include FileFunc.nsh
!include x64.nsh
!include WordFunc.nsh
!include "utils.nsh"
!include "FileAssociation.nsh"
!include "Win\COM.nsh"
!include "Win\Propkey.nsh"
!include "Win\RestartManager.nsh"
!include "StrFunc.nsh"
${StrCase}
${StrLoc}

{{#if installer_hooks}}
!include "{{installer_hooks}}"
{{/if}}

!define WEBVIEW2APPGUID "{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"

!define MANUFACTURER "{{manufacturer}}"
!define PRODUCTNAME "{{product_name}}"
!define VERSION "{{version}}"
!define VERSIONWITHBUILD "{{version_with_build}}"
!define HOMEPAGE "{{homepage}}"
!define INSTALLMODE "{{install_mode}}"
!define LICENSE "{{license}}"
!define INSTALLERICON "{{installer_icon}}"
!define SIDEBARIMAGE "{{sidebar_image}}"
!define HEADERIMAGE "{{header_image}}"
!define UNINSTALLERICON "{{uninstaller_icon}}"
!define UNINSTALLERHEADERIMAGE "{{uninstaller_header_image}}"
!define MAINBINARYNAME "{{main_binary_name}}"
!define MAINBINARYSRCPATH "{{main_binary_path}}"
;; Ondura: a file built next to the main binary (target/release), copied to
;; the installation folder.
!macro ONDURA_BINARY NAME
  !searchreplace ONDURA_BINARY_SRC "${MAINBINARYSRCPATH}" "${MAINBINARYNAME}.exe" "${NAME}"
  File "${ONDURA_BINARY_SRC}"
  !undef ONDURA_BINARY_SRC
!macroend
!define BUNDLEID "{{bundle_id}}"
!define COPYRIGHT "{{copyright}}"
!define OUTFILE "{{out_file}}"
!define ARCH "{{arch}}"
!define ADDITIONALPLUGINSPATH "{{additional_plugins_path}}"
!define ALLOWDOWNGRADES "{{allow_downgrades}}"
!define DISPLAYLANGUAGESELECTOR "{{display_language_selector}}"
!define INSTALLWEBVIEW2MODE "{{install_webview2_mode}}"
!define WEBVIEW2INSTALLERARGS "{{webview2_installer_args}}"
!define WEBVIEW2BOOTSTRAPPERPATH "{{webview2_bootstrapper_path}}"
!define WEBVIEW2INSTALLERPATH "{{webview2_installer_path}}"
!define MINIMUMWEBVIEW2VERSION "{{minimum_webview2_version}}"
!define UNINSTKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\${PRODUCTNAME}"
!define MANUKEY "Software\${MANUFACTURER}"
!define MANUPRODUCTKEY "${MANUKEY}\${PRODUCTNAME}"
!define UNINSTALLERSIGNCOMMAND "{{uninstaller_sign_cmd}}"
!define ESTIMATEDSIZE "{{estimated_size}}"
!define STARTMENUFOLDER "{{start_menu_folder}}"

Var PassiveMode
Var UpdateMode
Var NoShortcutMode
Var WixMode
Var OldMainBinaryName

Name "${PRODUCTNAME}"
BrandingText "${COPYRIGHT}"
OutFile "${OUTFILE}"

; We don't actually use this value as default install path,
; it's just for nsis to append the product name folder in the directory selector
; https://nsis.sourceforge.io/Reference/InstallDir
!define PLACEHOLDER_INSTALL_DIR "placeholder\${PRODUCTNAME}"
InstallDir "${PLACEHOLDER_INSTALL_DIR}"

VIProductVersion "${VERSIONWITHBUILD}"
VIAddVersionKey "ProductName" "${PRODUCTNAME}"
VIAddVersionKey "FileDescription" "${PRODUCTNAME}"
VIAddVersionKey "LegalCopyright" "${COPYRIGHT}"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "ProductVersion" "${VERSION}"

# additional plugins
!addplugindir "${ADDITIONALPLUGINSPATH}"

; Uninstaller signing command
!if "${UNINSTALLERSIGNCOMMAND}" != ""
  !uninstfinalize '${UNINSTALLERSIGNCOMMAND}'
!endif

; Handle install mode, `perUser`, `perMachine` or `both`
!if "${INSTALLMODE}" == "perMachine"
  RequestExecutionLevel admin
!endif

!if "${INSTALLMODE}" == "currentUser"
  RequestExecutionLevel user
!endif

!if "${INSTALLMODE}" == "both"
  !define MULTIUSER_MUI
  !define MULTIUSER_INSTALLMODE_INSTDIR "${PRODUCTNAME}"
  !define MULTIUSER_INSTALLMODE_COMMANDLINE
  !if "${ARCH}" == "x64"
    !define MULTIUSER_USE_PROGRAMFILES64
  !else if "${ARCH}" == "arm64"
    !define MULTIUSER_USE_PROGRAMFILES64
  !endif
  !define MULTIUSER_INSTALLMODE_DEFAULT_REGISTRY_KEY "${UNINSTKEY}"
  !define MULTIUSER_INSTALLMODE_DEFAULT_REGISTRY_VALUENAME "CurrentUser"
  !define MULTIUSER_INSTALLMODEPAGE_SHOWUSERNAME
  !define MULTIUSER_INSTALLMODE_FUNCTION RestorePreviousInstallLocation
  !define MULTIUSER_EXECUTIONLEVEL Highest
  !include MultiUser.nsh
!endif

; Installer icon
!if "${INSTALLERICON}" != ""
  !define MUI_ICON "${INSTALLERICON}"
!endif

; Installer sidebar image
!if "${SIDEBARIMAGE}" != ""
  !define MUI_WELCOMEFINISHPAGE_BITMAP "${SIDEBARIMAGE}"
!endif

; Enable header images for installer and uninstaller pages when either image is configured.
!if "${HEADERIMAGE}" != ""
  !define MUI_HEADERIMAGE
!else if "${UNINSTALLERHEADERIMAGE}" != ""
  !define MUI_HEADERIMAGE
!endif

; Installer header image
!if "${HEADERIMAGE}" != ""
  !define MUI_HEADERIMAGE_BITMAP "${HEADERIMAGE}"
!endif

; Uninstaller header image
!if "${UNINSTALLERHEADERIMAGE}" != ""
  !define MUI_HEADERIMAGE_UNBITMAP "${UNINSTALLERHEADERIMAGE}"
!endif

; Uninstaller icon
!if "${UNINSTALLERICON}" != ""
  !define MUI_UNICON "${UNINSTALLERICON}"
!endif

; Define registry key to store installer language
!define MUI_LANGDLL_REGISTRY_ROOT "HKCU"
!define MUI_LANGDLL_REGISTRY_KEY "${MANUPRODUCTKEY}"
!define MUI_LANGDLL_REGISTRY_VALUENAME "Installer Language"

; Installer pages, must be ordered as they appear
; 1. Welcome Page
!define MUI_PAGE_CUSTOMFUNCTION_PRE SkipIfPassive
!insertmacro MUI_PAGE_WELCOME

; 2. License Page (if defined)
!if "${LICENSE}" != ""
  !define MUI_PAGE_CUSTOMFUNCTION_PRE SkipIfPassive
  !insertmacro MUI_PAGE_LICENSE "${LICENSE}"
!endif

; 3. Install mode (if it is set to `both`)
!if "${INSTALLMODE}" == "both"
  !define MUI_PAGE_CUSTOMFUNCTION_PRE SkipIfPassive
  !insertmacro MULTIUSER_PAGE_INSTALLMODE
!endif

; 4. Custom page to ask user if he wants to reinstall/uninstall
;    only if a previous installation was detected
Var ReinstallPageCheck
Page custom PageReinstall PageLeaveReinstall

; Find a previous WiX installation and set $R6 to its uninstall registry key, or to "" if none.
;
; A WiX installer stores the installation info in registry
; using a UUID and so we have to loop through all keys under
; `HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall`
; and check if `DisplayName` and `Publisher` keys match ${PRODUCTNAME} and ${MANUFACTURER}
;
; This has a potential issue that there maybe another installation that matches
; our ${PRODUCTNAME} and ${MANUFACTURER} but wasn't installed by our WiX installer,
; however, this should be fine since the user will have to confirm the uninstallation
; and they can chose to abort it if doesn't make sense.
Function FindWixInstall
  StrCpy $R6 ""
  StrCpy $0 0
  wix_loop:
    EnumRegKey $1 HKLM "SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall" $0
    StrCmp $1 "" wix_loop_done ; Exit loop if there is no more keys to loop on
    IntOp $0 $0 + 1
    ReadRegStr $R0 HKLM "SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\$1" "DisplayName"
    ReadRegStr $R1 HKLM "SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\$1" "Publisher"
    StrCmp "$R0$R1" "${PRODUCTNAME}${MANUFACTURER}" 0 wix_loop
    ReadRegStr $R0 HKLM "SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\$1" "UninstallString"
    ${StrCase} $R1 $R0 "L"
    ${StrLoc} $R0 $R1 "msiexec" ">"
    StrCmp $R0 0 0 wix_loop_done
    StrCpy $R6 "SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\$1"
  wix_loop_done:
FunctionEnd

Function PageReinstall
  ; Uninstall previous WiX installation if exists.
  Call FindWixInstall
  ${If} $R6 != ""
    StrCpy $WixMode 1
    Goto compare_version
  ${EndIf}

  ; Check if there is an existing installation, if not, abort the reinstall page
  ReadRegStr $R0 SHCTX "${UNINSTKEY}" ""
  ReadRegStr $R1 SHCTX "${UNINSTKEY}" "UninstallString"
  ${IfThen} "$R0$R1" == "" ${|} Abort ${|}

  ; Compare this installar version with the existing installation
  ; and modify the messages presented to the user accordingly
  compare_version:
  StrCpy $R4 "$(older)"
  ${If} $WixMode = 1
    ReadRegStr $R0 HKLM "$R6" "DisplayVersion"
  ${Else}
    ReadRegStr $R0 SHCTX "${UNINSTKEY}" "DisplayVersion"
  ${EndIf}
  ${IfThen} $R0 == "" ${|} StrCpy $R4 "$(unknown)" ${|}

  nsis_tauri_utils::SemverCompare "${VERSION}" $R0
  Pop $R0

  ; Read the install choice header through $R5 so a custom language file that only
  ; defines the misspelled `choowHowToInstall` still shows its own text
  ; TODO: remove the `choowHowToInstall` fallback in a future major version
  StrCpy $R5 "$(chooseHowToInstall)"
  ${IfThen} $R5 == "" ${|} StrCpy $R5 "$(choowHowToInstall)" ${|}

  ; Reinstalling the same version
  ${If} $R0 = 0
    StrCpy $R1 "$(alreadyInstalledLong)"
    StrCpy $R2 "$(addOrReinstall)"
    StrCpy $R3 "$(uninstallApp)"
    !insertmacro MUI_HEADER_TEXT "$(alreadyInstalled)" "$(chooseMaintenanceOption)"
  ; Upgrading
  ${ElseIf} $R0 = 1
    StrCpy $R1 "$(olderOrUnknownVersionInstalled)"
    StrCpy $R2 "$(uninstallBeforeInstalling)"
    StrCpy $R3 "$(dontUninstall)"
    !insertmacro MUI_HEADER_TEXT "$(alreadyInstalled)" "$R5"
  ; Downgrading
  ${ElseIf} $R0 = -1
    StrCpy $R1 "$(newerVersionInstalled)"
    StrCpy $R2 "$(uninstallBeforeInstalling)"
    !if "${ALLOWDOWNGRADES}" == "true"
      StrCpy $R3 "$(dontUninstall)"
    !else
      StrCpy $R3 "$(dontUninstallDowngrade)"
    !endif
    !insertmacro MUI_HEADER_TEXT "$(alreadyInstalled)" "$R5"
  ${Else}
    Abort
  ${EndIf}

  ; Skip showing the page if passive
  ;
  ; Note that we don't call this earlier at the beginning
  ; of this function because we need to populate some variables
  ; related to current installed version if detected and whether
  ; we are downgrading or not.
  ${If} $PassiveMode = 1
    Call PageLeaveReinstall
  ${Else}
    nsDialogs::Create 1018
    Pop $R4
    ${IfThen} $(^RTL) = 1 ${|} nsDialogs::SetRTL $(^RTL) ${|}

    ${NSD_CreateLabel} 0 0 100% 24u $R1
    Pop $R1

    ${NSD_CreateRadioButton} 30u 50u -30u 8u $R2
    Pop $R2
    ${NSD_OnClick} $R2 PageReinstallUpdateSelection

    ${NSD_CreateRadioButton} 30u 70u -30u 8u $R3
    Pop $R3
    ; Disable this radio button if downgrading and downgrades are disabled
    !if "${ALLOWDOWNGRADES}" == "false"
      ${IfThen} $R0 = -1 ${|} EnableWindow $R3 0 ${|}
    !endif
    ${NSD_OnClick} $R3 PageReinstallUpdateSelection

    ; Check the first radio button if this the first time
    ; we enter this page or if the second button wasn't
    ; selected the last time we were on this page
    ${If} $ReinstallPageCheck <> 2
      SendMessage $R2 ${BM_SETCHECK} ${BST_CHECKED} 0
    ${Else}
      SendMessage $R3 ${BM_SETCHECK} ${BST_CHECKED} 0
    ${EndIf}

    ${NSD_SetFocus} $R2
    nsDialogs::Show
  ${EndIf}
FunctionEnd
Function PageReinstallUpdateSelection
  ${NSD_GetState} $R2 $R1
  ${If} $R1 == ${BST_CHECKED}
    StrCpy $ReinstallPageCheck 1
  ${Else}
    StrCpy $ReinstallPageCheck 2
  ${EndIf}
FunctionEnd
Function PageLeaveReinstall
  ${NSD_GetState} $R2 $R1

  ; If migrating from Wix, always uninstall
  ${If} $WixMode = 1
    Goto reinst_uninstall
  ${EndIf}

  ; In update mode, always proceeds without uninstalling
  ${If} $UpdateMode = 1
    Goto reinst_done
  ${EndIf}

  ; $R0 holds whether same(0)/upgrading(1)/downgrading(-1) version
  ; $R1 holds the radio buttons state:
  ;   1 => first choice was selected
  ;   0 => second choice was selected
  ${If} $R0 = 0 ; Same version, proceed
    ${If} $R1 = 1              ; User chose to add/reinstall
      Goto reinst_done
    ${Else}                    ; User chose to uninstall
      Goto reinst_uninstall
    ${EndIf}
  ${ElseIf} $R0 = 1 ; Upgrading
    ${If} $R1 = 1              ; User chose to uninstall
      Goto reinst_uninstall
    ${Else}
      Goto reinst_done         ; User chose NOT to uninstall
    ${EndIf}
  ${ElseIf} $R0 = -1 ; Downgrading
    ${If} $R1 = 1              ; User chose to uninstall
      Goto reinst_uninstall
    ${Else}
      Goto reinst_done         ; User chose NOT to uninstall
    ${EndIf}
  ${EndIf}

  reinst_uninstall:
    HideWindow
    ClearErrors

    ${If} $WixMode = 1
      ReadRegStr $R1 HKLM "$R6" "UninstallString"
      ExecWait '$R1' $0
    ${Else}
      ReadRegStr $4 SHCTX "${MANUPRODUCTKEY}" ""
      ReadRegStr $R1 SHCTX "${UNINSTKEY}" "UninstallString"
      ${IfThen} $UpdateMode = 1 ${|} StrCpy $R1 "$R1 /UPDATE" ${|} ; append /UPDATE
      ${IfThen} $PassiveMode = 1 ${|} StrCpy $R1 "$R1 /P" ${|} ; append /P
      StrCpy $R1 "$R1 _?=$4" ; append uninstall directory
      ExecWait '$R1' $0
    ${EndIf}

    BringToFront

    ${IfThen} ${Errors} ${|} StrCpy $0 2 ${|} ; ExecWait failed, set fake exit code

    ${If} $0 <> 0
    ${OrIf} ${FileExists} "$INSTDIR\${MAINBINARYNAME}.exe"
      ; User cancelled wix uninstaller? return to select un/reinstall page
      ${If} $WixMode = 1
      ${AndIf} $0 = 1602
        Abort
      ${EndIf}

      ; User cancelled NSIS uninstaller? return to select un/reinstall page
      ${If} $0 = 1
        Abort
      ${EndIf}

      ; Other errors? show generic error message and return to select un/reinstall page
      MessageBox MB_ICONEXCLAMATION "$(unableToUninstall)"
      Abort
    ${EndIf}

    ; The NSIS uninstaller was run in place (`_?=`), so it cannot delete itself
    ; and the install directory, clean them up here once the uninstall succeeded
    ; https://nsis.sourceforge.io/Docs/Chapter3.html#:~:text=path%20contains%20spaces.-,3.2.3%20Examples,-installer.exe%20/NCRC
    ${If} $WixMode = 0
    ${AndIf} $4 != ""
      Delete "$4\uninstall.exe"
      RMDir "$4"
    ${EndIf}
  reinst_done:
FunctionEnd

; 5. Choose install directory page
!define MUI_PAGE_CUSTOMFUNCTION_PRE SkipIfPassive
!insertmacro MUI_PAGE_DIRECTORY

; Ondura: choose the apps to install (Ondura Mail and/or the office apps)
Page custom OnduraComponentsPage OnduraComponentsLeave

; 6. Start menu shortcut page
Var AppStartMenuFolder
!if "${STARTMENUFOLDER}" != ""
  !define MUI_PAGE_CUSTOMFUNCTION_PRE SkipIfPassive
  !define MUI_STARTMENUPAGE_DEFAULTFOLDER "${STARTMENUFOLDER}"
!else
  !define MUI_PAGE_CUSTOMFUNCTION_PRE Skip
!endif
!insertmacro MUI_PAGE_STARTMENU Application $AppStartMenuFolder

; 7. Installation page
!insertmacro MUI_PAGE_INSTFILES

; 8. Finish page
;
; Don't auto jump to finish page after installation page,
; because the installation page has useful info that can be used debug any issues with the installer.
!define MUI_FINISHPAGE_NOAUTOCLOSE
; Use show readme button in the finish page as a button create a desktop shortcut
!define MUI_FINISHPAGE_SHOWREADME
!define MUI_FINISHPAGE_SHOWREADME_TEXT "$(createDesktop)"
!define MUI_FINISHPAGE_SHOWREADME_FUNCTION CreateOrUpdateDesktopShortcut
; Show run app after installation.
!define MUI_FINISHPAGE_RUN
!define MUI_FINISHPAGE_RUN_FUNCTION RunMainBinary
!define MUI_PAGE_CUSTOMFUNCTION_PRE SkipIfPassive
!insertmacro MUI_PAGE_FINISH

Function RunMainBinary
  nsis_tauri_utils::RunAsUser "$INSTDIR\${MAINBINARYNAME}.exe" ""
FunctionEnd

; Uninstaller Pages
; 1. Confirm uninstall page
Var DeleteAppDataCheckbox
Var DeleteAppDataCheckboxState
!define /ifndef WS_EX_LAYOUTRTL         0x00400000
!define MUI_PAGE_CUSTOMFUNCTION_SHOW un.ConfirmShow
Function un.ConfirmShow ; Add add a `Delete app data` check box
  ; $1 inner dialog HWND
  ; $2 window DPI
  ; $3 style
  ; $4 x
  ; $5 y
  ; $6 width
  ; $7 height
  FindWindow $1 "#32770" "" $HWNDPARENT ; Find inner dialog
  System::Call "user32::GetDpiForWindow(p r1) i .r2"
  ${If} $(^RTL) = 1
    StrCpy $3 "${__NSD_CheckBox_EXSTYLE} | ${WS_EX_LAYOUTRTL}"
    IntOp $4 50 * $2
  ${Else}
    StrCpy $3 "${__NSD_CheckBox_EXSTYLE}"
    IntOp $4 0 * $2
  ${EndIf}
  IntOp $5 100 * $2
  IntOp $6 400 * $2
  IntOp $7 25 * $2
  IntOp $4 $4 / 96
  IntOp $5 $5 / 96
  IntOp $6 $6 / 96
  IntOp $7 $7 / 96
  System::Call 'user32::CreateWindowEx(i r3, w "${__NSD_CheckBox_CLASS}", w "$(deleteAppData)", i ${__NSD_CheckBox_STYLE}, i r4, i r5, i r6, i r7, p r1, i0, i0, i0) i .s'
  Pop $DeleteAppDataCheckbox
  SendMessage $HWNDPARENT ${WM_GETFONT} 0 0 $1
  SendMessage $DeleteAppDataCheckbox ${WM_SETFONT} $1 1
FunctionEnd
!define MUI_PAGE_CUSTOMFUNCTION_LEAVE un.ConfirmLeave
Function un.ConfirmLeave
  SendMessage $DeleteAppDataCheckbox ${BM_GETCHECK} 0 0 $DeleteAppDataCheckboxState
FunctionEnd
!define MUI_PAGE_CUSTOMFUNCTION_PRE un.SkipIfPassive
!insertmacro MUI_UNPAGE_CONFIRM

; 2. Uninstalling Page
!insertmacro MUI_UNPAGE_INSTFILES

;Languages
; PageReinstall reads the misspelled `choowHowToInstall` as a fallback, and makensis warns
; about a language string that is read but never set, so default it to an empty string for
; every language. This runs before the language files are included, so a custom language
; file that only defines the old spelling overrides the default and the fallback shows its
; text. `0` as the language id means the language inserted right above.
; TODO: remove the `choowHowToInstall` fallback in a future major version
{{#each languages}}
!insertmacro MUI_LANGUAGE "{{this}}"
LangString choowHowToInstall 0 ""
{{/each}}
!insertmacro MUI_RESERVEFILE_LANGDLL
{{#each language_files}}
  !include "{{this}}"
{{/each}}

; Texts of the Ondura component page (installer-hooks.nsh).
LangString OnduraDesktopShortcuts ${LANG_GERMAN} "Verkn${U+00FC}pfungen auf dem Desktop anlegen"
LangString OnduraDesktopShortcuts ${LANG_ENGLISH} "Create desktop shortcuts"
LangString OnduraDesktopShortcuts ${LANG_FRENCH} "Cr${U+00E9}er des raccourcis sur le bureau"
LangString OnduraDesktopShortcuts ${LANG_SPANISH} "Crear accesos directos en el escritorio"
LangString OnduraDesktopShortcuts ${LANG_ITALIAN} "Crea collegamenti sul desktop"
LangString OnduraDesktopShortcuts ${LANG_DUTCH} "Snelkoppelingen op het bureaublad maken"
LangString OnduraDesktopShortcuts ${LANG_PORTUGUESE} "Criar atalhos no ambiente de trabalho"
LangString OnduraDesktopShortcuts ${LANG_FINNISH} "Luo pikakuvakkeet ty${U+00F6}p${U+00F6}yd${U+00E4}lle"
LangString OnduraDesktopShortcuts ${LANG_NORWEGIAN} "Opprett snarveier p${U+00E5} skrivebordet"
LangString OnduraDesktopShortcuts ${LANG_DANISH} "Opret genveje p${U+00E5} skrivebordet"
LangString OnduraDesktopShortcuts ${LANG_SWEDISH} "Skapa genv${U+00E4}gar p${U+00E5} skrivbordet"
LangString OnduraDesktopShortcuts ${LANG_TURKISH} "Masa${U+00FC}st${U+00FC} k${U+0131}sayollar${U+0131} olu${U+015F}tur"
LangString OnduraDesktopShortcuts ${LANG_UKRAINIAN} "${U+0421}${U+0442}${U+0432}${U+043E}${U+0440}${U+0438}${U+0442}${U+0438} ${U+044F}${U+0440}${U+043B}${U+0438}${U+043A}${U+0438} ${U+043D}${U+0430} ${U+0440}${U+043E}${U+0431}${U+043E}${U+0447}${U+043E}${U+043C}${U+0443} ${U+0441}${U+0442}${U+043E}${U+043B}${U+0456}"
LangString OnduraDesktopShortcuts ${LANG_RUSSIAN} "${U+0421}${U+043E}${U+0437}${U+0434}${U+0430}${U+0442}${U+044C} ${U+044F}${U+0440}${U+043B}${U+044B}${U+043A}${U+0438} ${U+043D}${U+0430} ${U+0440}${U+0430}${U+0431}${U+043E}${U+0447}${U+0435}${U+043C} ${U+0441}${U+0442}${U+043E}${U+043B}${U+0435}"
LangString OnduraDesktopShortcuts ${LANG_CZECH} "Vytvo${U+0159}it z${U+00E1}stupce na plo${U+0161}e"
LangString OnduraDesktopShortcuts ${LANG_POLISH} "Utw${U+00F3}rz skr${U+00F3}ty na pulpicie"
LangString OnduraDefaultApps ${LANG_GERMAN} "Ondura als Standard-App festlegen"
LangString OnduraDefaultApps ${LANG_ENGLISH} "Make Ondura the default app"
LangString OnduraDefaultApps ${LANG_FRENCH} "D${U+00E9}finir Ondura comme application par d${U+00E9}faut"
LangString OnduraDefaultApps ${LANG_SPANISH} "Establecer Ondura como aplicaci${U+00F3}n predeterminada"
LangString OnduraDefaultApps ${LANG_ITALIAN} "Imposta Ondura come app predefinita"
LangString OnduraDefaultApps ${LANG_DUTCH} "Ondura als standaard-app instellen"
LangString OnduraDefaultApps ${LANG_PORTUGUESE} "Definir o Ondura como aplica${U+00E7}${U+00E3}o predefinida"
LangString OnduraDefaultApps ${LANG_FINNISH} "Aseta Ondura oletussovellukseksi"
LangString OnduraDefaultApps ${LANG_NORWEGIAN} "Gj${U+00F8}r Ondura til standardapp"
LangString OnduraDefaultApps ${LANG_DANISH} "G${U+00F8}r Ondura til standardapp"
LangString OnduraDefaultApps ${LANG_SWEDISH} "G${U+00F6}r Ondura till standardapp"
LangString OnduraDefaultApps ${LANG_TURKISH} "Ondura'y${U+0131} varsay${U+0131}lan uygulama yap"
LangString OnduraDefaultApps ${LANG_UKRAINIAN} "${U+0417}${U+0440}${U+043E}${U+0431}${U+0438}${U+0442}${U+0438} Ondura ${U+0437}${U+0430}${U+0441}${U+0442}${U+043E}${U+0441}${U+0443}${U+043D}${U+043A}${U+043E}${U+043C} ${U+0437}${U+0430} ${U+0437}${U+0430}${U+043C}${U+043E}${U+0432}${U+0447}${U+0443}${U+0432}${U+0430}${U+043D}${U+043D}${U+044F}${U+043C}"
LangString OnduraDefaultApps ${LANG_RUSSIAN} "${U+0421}${U+0434}${U+0435}${U+043B}${U+0430}${U+0442}${U+044C} Ondura ${U+043F}${U+0440}${U+0438}${U+043B}${U+043E}${U+0436}${U+0435}${U+043D}${U+0438}${U+0435}${U+043C} ${U+043F}${U+043E} ${U+0443}${U+043C}${U+043E}${U+043B}${U+0447}${U+0430}${U+043D}${U+0438}${U+044E}"
LangString OnduraDefaultApps ${LANG_CZECH} "Nastavit Ondura jako v${U+00FD}choz${U+00ED} aplikaci"
LangString OnduraDefaultApps ${LANG_POLISH} "Ustaw Ondura jako aplikacj${U+0119} domy${U+015B}ln${U+0105}"
LangString OnduraDefaultAppsText ${LANG_GERMAN} "F${U+00FC}r E-Mail-Links und Office-Dateien. Windows ${U+00F6}ffnet dazu nach der Installation die Einstellungen, in denen Sie die Auswahl best${U+00E4}tigen."
LangString OnduraDefaultAppsText ${LANG_ENGLISH} "For email links and Office files. Windows then opens Settings after the installation, where you confirm the choice."
LangString OnduraDefaultAppsText ${LANG_FRENCH} "Pour les liens e-mail et les fichiers Office. Windows ouvre ensuite les Param${U+00E8}tres, o${U+00F9} vous confirmez le choix."
LangString OnduraDefaultAppsText ${LANG_SPANISH} "Para v${U+00ED}nculos de correo y archivos de Office. Despu${U+00E9}s de la instalaci${U+00F3}n, Windows abre Configuraci${U+00F3}n, donde confirma la elecci${U+00F3}n."
LangString OnduraDefaultAppsText ${LANG_ITALIAN} "Per i collegamenti e-mail e i file Office. Dopo l'installazione Windows apre Impostazioni, dove confermi la scelta."
LangString OnduraDefaultAppsText ${LANG_DUTCH} "Voor e-mailkoppelingen en Office-bestanden. Na de installatie opent Windows Instellingen, waar u de keuze bevestigt."
LangString OnduraDefaultAppsText ${LANG_PORTUGUESE} "Para liga${U+00E7}${U+00F5}es de e-mail e ficheiros Office. Ap${U+00F3}s a instala${U+00E7}${U+00E3}o, o Windows abre as Defini${U+00E7}${U+00F5}es, onde confirma a escolha."
LangString OnduraDefaultAppsText ${LANG_FINNISH} "S${U+00E4}hk${U+00F6}postilinkeille ja Office-tiedostoille. Asennuksen j${U+00E4}lkeen Windows avaa Asetukset, joissa vahvistat valinnan."
LangString OnduraDefaultAppsText ${LANG_NORWEGIAN} "For e-postkoblinger og Office-filer. Etter installasjonen ${U+00E5}pner Windows Innstillinger, der du bekrefter valget."
LangString OnduraDefaultAppsText ${LANG_DANISH} "Til maillinks og Office-filer. Efter installationen ${U+00E5}bner Windows Indstillinger, hvor du bekr${U+00E6}fter valget."
LangString OnduraDefaultAppsText ${LANG_SWEDISH} "F${U+00F6}r e-postl${U+00E4}nkar och Office-filer. Efter installationen ${U+00F6}ppnar Windows Inst${U+00E4}llningar, d${U+00E4}r du bekr${U+00E4}ftar valet."
LangString OnduraDefaultAppsText ${LANG_TURKISH} "E-posta ba${U+011F}lant${U+0131}lar${U+0131} ve Office dosyalar${U+0131} i${U+00E7}in. Windows y${U+00FC}klemeden sonra Ayarlar'${U+0131} a${U+00E7}ar; se${U+00E7}imi orada onaylars${U+0131}n${U+0131}z."
LangString OnduraDefaultAppsText ${LANG_UKRAINIAN} "${U+0414}${U+043B}${U+044F} ${U+043F}${U+043E}${U+0441}${U+0438}${U+043B}${U+0430}${U+043D}${U+044C} ${U+0435}${U+043B}${U+0435}${U+043A}${U+0442}${U+0440}${U+043E}${U+043D}${U+043D}${U+043E}${U+0457} ${U+043F}${U+043E}${U+0448}${U+0442}${U+0438} ${U+0442}${U+0430} ${U+0444}${U+0430}${U+0439}${U+043B}${U+0456}${U+0432} Office. ${U+041F}${U+0456}${U+0441}${U+043B}${U+044F} ${U+0432}${U+0441}${U+0442}${U+0430}${U+043D}${U+043E}${U+0432}${U+043B}${U+0435}${U+043D}${U+043D}${U+044F} Windows ${U+0432}${U+0456}${U+0434}${U+043A}${U+0440}${U+0438}${U+0454} ${U+00AB}${U+041F}${U+0430}${U+0440}${U+0430}${U+043C}${U+0435}${U+0442}${U+0440}${U+0438}${U+00BB}, ${U+0434}${U+0435} ${U+0441}${U+043B}${U+0456}${U+0434} ${U+043F}${U+0456}${U+0434}${U+0442}${U+0432}${U+0435}${U+0440}${U+0434}${U+0438}${U+0442}${U+0438} ${U+0432}${U+0438}${U+0431}${U+0456}${U+0440}."
LangString OnduraDefaultAppsText ${LANG_RUSSIAN} "${U+0414}${U+043B}${U+044F} ${U+0441}${U+0441}${U+044B}${U+043B}${U+043E}${U+043A} ${U+044D}${U+043B}${U+0435}${U+043A}${U+0442}${U+0440}${U+043E}${U+043D}${U+043D}${U+043E}${U+0439} ${U+043F}${U+043E}${U+0447}${U+0442}${U+044B} ${U+0438} ${U+0444}${U+0430}${U+0439}${U+043B}${U+043E}${U+0432} Office. ${U+041F}${U+043E}${U+0441}${U+043B}${U+0435} ${U+0443}${U+0441}${U+0442}${U+0430}${U+043D}${U+043E}${U+0432}${U+043A}${U+0438} Windows ${U+043E}${U+0442}${U+043A}${U+0440}${U+043E}${U+0435}${U+0442} ${U+00AB}${U+041F}${U+0430}${U+0440}${U+0430}${U+043C}${U+0435}${U+0442}${U+0440}${U+044B}${U+00BB}, ${U+0433}${U+0434}${U+0435} ${U+043D}${U+0443}${U+0436}${U+043D}${U+043E} ${U+043F}${U+043E}${U+0434}${U+0442}${U+0432}${U+0435}${U+0440}${U+0434}${U+0438}${U+0442}${U+044C} ${U+0432}${U+044B}${U+0431}${U+043E}${U+0440}."
LangString OnduraDefaultAppsText ${LANG_CZECH} "Pro e-mailov${U+00E9} odkazy a soubory Office. Windows po instalaci otev${U+0159}e Nastaven${U+00ED}, kde volbu potvrd${U+00ED}te."
LangString OnduraDefaultAppsText ${LANG_POLISH} "Dla link${U+00F3}w e-mail i plik${U+00F3}w Office. Po instalacji Windows otworzy Ustawienia, w kt${U+00F3}rych potwierdzisz wyb${U+00F3}r."
LangString OnduraCapsText ${LANG_GERMAN} "E-Mail, Kalender und Office-Dateien"
LangString OnduraCapsText ${LANG_ENGLISH} "Email, calendar and Office files"
LangString OnduraCapsText ${LANG_FRENCH} "E-mail, calendrier et fichiers Office"
LangString OnduraCapsText ${LANG_SPANISH} "Correo, calendario y archivos de Office"
LangString OnduraCapsText ${LANG_ITALIAN} "E-mail, calendario e file Office"
LangString OnduraCapsText ${LANG_DUTCH} "E-mail, agenda en Office-bestanden"
LangString OnduraCapsText ${LANG_PORTUGUESE} "E-mail, calend${U+00E1}rio e ficheiros Office"
LangString OnduraCapsText ${LANG_FINNISH} "S${U+00E4}hk${U+00F6}posti, kalenteri ja Office-tiedostot"
LangString OnduraCapsText ${LANG_NORWEGIAN} "E-post, kalender og Office-filer"
LangString OnduraCapsText ${LANG_DANISH} "Mail, kalender og Office-filer"
LangString OnduraCapsText ${LANG_SWEDISH} "E-post, kalender och Office-filer"
LangString OnduraCapsText ${LANG_TURKISH} "E-posta, takvim ve Office dosyalar${U+0131}"
LangString OnduraCapsText ${LANG_UKRAINIAN} "${U+041F}${U+043E}${U+0448}${U+0442}${U+0430}, ${U+043A}${U+0430}${U+043B}${U+0435}${U+043D}${U+0434}${U+0430}${U+0440} ${U+0456} ${U+0444}${U+0430}${U+0439}${U+043B}${U+0438} Office"
LangString OnduraCapsText ${LANG_RUSSIAN} "${U+041F}${U+043E}${U+0447}${U+0442}${U+0430}, ${U+043A}${U+0430}${U+043B}${U+0435}${U+043D}${U+0434}${U+0430}${U+0440}${U+044C} ${U+0438} ${U+0444}${U+0430}${U+0439}${U+043B}${U+044B} Office"
LangString OnduraCapsText ${LANG_CZECH} "E-mail, kalend${U+00E1}${U+0159} a soubory Office"
LangString OnduraCapsText ${LANG_POLISH} "Poczta, kalendarz i pliki Office"
LangString OnduraMailtoName ${LANG_GERMAN} "E-Mail-Link (Ondura Mail)"
LangString OnduraMailtoName ${LANG_ENGLISH} "Email link (Ondura Mail)"
LangString OnduraMailtoName ${LANG_FRENCH} "Lien e-mail (Ondura Mail)"
LangString OnduraMailtoName ${LANG_SPANISH} "V${U+00ED}nculo de correo (Ondura Mail)"
LangString OnduraMailtoName ${LANG_ITALIAN} "Collegamento e-mail (Ondura Mail)"
LangString OnduraMailtoName ${LANG_DUTCH} "E-mailkoppeling (Ondura Mail)"
LangString OnduraMailtoName ${LANG_PORTUGUESE} "Liga${U+00E7}${U+00E3}o de e-mail (Ondura Mail)"
LangString OnduraMailtoName ${LANG_FINNISH} "S${U+00E4}hk${U+00F6}postilinkki (Ondura Mail)"
LangString OnduraMailtoName ${LANG_NORWEGIAN} "E-postkobling (Ondura Mail)"
LangString OnduraMailtoName ${LANG_DANISH} "Maillink (Ondura Mail)"
LangString OnduraMailtoName ${LANG_SWEDISH} "E-postl${U+00E4}nk (Ondura Mail)"
LangString OnduraMailtoName ${LANG_TURKISH} "E-posta ba${U+011F}lant${U+0131}s${U+0131} (Ondura Mail)"
LangString OnduraMailtoName ${LANG_UKRAINIAN} "${U+041F}${U+043E}${U+0441}${U+0438}${U+043B}${U+0430}${U+043D}${U+043D}${U+044F} ${U+0435}${U+043B}${U+0435}${U+043A}${U+0442}${U+0440}${U+043E}${U+043D}${U+043D}${U+043E}${U+0457} ${U+043F}${U+043E}${U+0448}${U+0442}${U+0438} (Ondura Mail)"
LangString OnduraMailtoName ${LANG_RUSSIAN} "${U+0421}${U+0441}${U+044B}${U+043B}${U+043A}${U+0430} ${U+044D}${U+043B}${U+0435}${U+043A}${U+0442}${U+0440}${U+043E}${U+043D}${U+043D}${U+043E}${U+0439} ${U+043F}${U+043E}${U+0447}${U+0442}${U+044B} (Ondura Mail)"
LangString OnduraMailtoName ${LANG_CZECH} "E-mailov${U+00FD} odkaz (Ondura Mail)"
LangString OnduraMailtoName ${LANG_POLISH} "Link e-mail (Ondura Mail)"
LangString OnduraAppsTitle ${LANG_GERMAN} "Apps ausw${U+00E4}hlen"
LangString OnduraAppsTitle ${LANG_ENGLISH} "Choose apps"
LangString OnduraAppsTitle ${LANG_FRENCH} "Choisir les applications"
LangString OnduraAppsTitle ${LANG_SPANISH} "Elegir aplicaciones"
LangString OnduraAppsTitle ${LANG_ITALIAN} "Scegli le app"
LangString OnduraAppsTitle ${LANG_DUTCH} "Apps kiezen"
LangString OnduraAppsTitle ${LANG_PORTUGUESE} "Escolher aplica${U+00E7}${U+00F5}es"
LangString OnduraAppsTitle ${LANG_FINNISH} "Valitse sovellukset"
LangString OnduraAppsTitle ${LANG_NORWEGIAN} "Velg apper"
LangString OnduraAppsTitle ${LANG_DANISH} "V${U+00E6}lg apps"
LangString OnduraAppsTitle ${LANG_SWEDISH} "V${U+00E4}lj appar"
LangString OnduraAppsTitle ${LANG_TURKISH} "Uygulamalar${U+0131} se${U+00E7}in"
LangString OnduraAppsTitle ${LANG_UKRAINIAN} "${U+0412}${U+0438}${U+0431}${U+0456}${U+0440} ${U+0437}${U+0430}${U+0441}${U+0442}${U+043E}${U+0441}${U+0443}${U+043D}${U+043A}${U+0456}${U+0432}"
LangString OnduraAppsTitle ${LANG_RUSSIAN} "${U+0412}${U+044B}${U+0431}${U+043E}${U+0440} ${U+043F}${U+0440}${U+0438}${U+043B}${U+043E}${U+0436}${U+0435}${U+043D}${U+0438}${U+0439}"
LangString OnduraAppsTitle ${LANG_CZECH} "Vybrat aplikace"
LangString OnduraAppsTitle ${LANG_POLISH} "Wybierz aplikacje"
LangString OnduraAppsSubtitle ${LANG_GERMAN} "W${U+00E4}hlen Sie, welche Ondura-Apps installiert werden sollen."
LangString OnduraAppsSubtitle ${LANG_ENGLISH} "Choose which Ondura apps to install."
LangString OnduraAppsSubtitle ${LANG_FRENCH} "Choisissez les applications Ondura ${U+00E0} installer."
LangString OnduraAppsSubtitle ${LANG_SPANISH} "Elija qu${U+00E9} aplicaciones de Ondura se instalar${U+00E1}n."
LangString OnduraAppsSubtitle ${LANG_ITALIAN} "Scegli quali app di Ondura installare."
LangString OnduraAppsSubtitle ${LANG_DUTCH} "Kies welke Ondura-apps worden ge${U+00EF}nstalleerd."
LangString OnduraAppsSubtitle ${LANG_PORTUGUESE} "Escolha que aplica${U+00E7}${U+00F5}es Ondura instalar."
LangString OnduraAppsSubtitle ${LANG_FINNISH} "Valitse asennettavat Ondura-sovellukset."
LangString OnduraAppsSubtitle ${LANG_NORWEGIAN} "Velg hvilke Ondura-apper som skal installeres."
LangString OnduraAppsSubtitle ${LANG_DANISH} "V${U+00E6}lg, hvilke Ondura-apps der skal installeres."
LangString OnduraAppsSubtitle ${LANG_SWEDISH} "V${U+00E4}lj vilka Ondura-appar som ska installeras."
LangString OnduraAppsSubtitle ${LANG_TURKISH} "Hangi Ondura uygulamalar${U+0131}n${U+0131}n y${U+00FC}klenece${U+011F}ini se${U+00E7}in."
LangString OnduraAppsSubtitle ${LANG_UKRAINIAN} "${U+0412}${U+0438}${U+0431}${U+0435}${U+0440}${U+0456}${U+0442}${U+044C}, ${U+044F}${U+043A}${U+0456} ${U+0437}${U+0430}${U+0441}${U+0442}${U+043E}${U+0441}${U+0443}${U+043D}${U+043A}${U+0438} Ondura ${U+0431}${U+0443}${U+0434}${U+0435} ${U+0432}${U+0441}${U+0442}${U+0430}${U+043D}${U+043E}${U+0432}${U+043B}${U+0435}${U+043D}${U+043E}."
LangString OnduraAppsSubtitle ${LANG_RUSSIAN} "${U+0412}${U+044B}${U+0431}${U+0435}${U+0440}${U+0438}${U+0442}${U+0435}, ${U+043A}${U+0430}${U+043A}${U+0438}${U+0435} ${U+043F}${U+0440}${U+0438}${U+043B}${U+043E}${U+0436}${U+0435}${U+043D}${U+0438}${U+044F} Ondura ${U+0431}${U+0443}${U+0434}${U+0443}${U+0442} ${U+0443}${U+0441}${U+0442}${U+0430}${U+043D}${U+043E}${U+0432}${U+043B}${U+0435}${U+043D}${U+044B}."
LangString OnduraAppsSubtitle ${LANG_CZECH} "Vyberte, kter${U+00E9} aplikace Ondura se nainstaluj${U+00ED}."
LangString OnduraAppsSubtitle ${LANG_POLISH} "Wybierz, kt${U+00F3}re aplikacje Ondura zainstalowa${U+0107}."
LangString OnduraMailText ${LANG_GERMAN} "E-Mail, Kalender, Kontakte und Aufgaben ${U+2013} Microsoft 365, Exchange, IMAP/SMTP und CalDAV/CardDAV."
LangString OnduraMailText ${LANG_ENGLISH} "Email, calendar, contacts and tasks ${U+2013} Microsoft 365, Exchange, IMAP/SMTP and CalDAV/CardDAV."
LangString OnduraMailText ${LANG_FRENCH} "E-mail, calendrier, contacts et t${U+00E2}ches ${U+2013} Microsoft 365, Exchange, IMAP/SMTP et CalDAV/CardDAV."
LangString OnduraMailText ${LANG_SPANISH} "Correo, calendario, contactos y tareas ${U+2013} Microsoft 365, Exchange, IMAP/SMTP y CalDAV/CardDAV."
LangString OnduraMailText ${LANG_ITALIAN} "E-mail, calendario, contatti e attivit${U+00E0} ${U+2013} Microsoft 365, Exchange, IMAP/SMTP e CalDAV/CardDAV."
LangString OnduraMailText ${LANG_DUTCH} "E-mail, agenda, contactpersonen en taken ${U+2013} Microsoft 365, Exchange, IMAP/SMTP en CalDAV/CardDAV."
LangString OnduraMailText ${LANG_PORTUGUESE} "E-mail, calend${U+00E1}rio, contactos e tarefas ${U+2013} Microsoft 365, Exchange, IMAP/SMTP e CalDAV/CardDAV."
LangString OnduraMailText ${LANG_FINNISH} "S${U+00E4}hk${U+00F6}posti, kalenteri, yhteystiedot ja teht${U+00E4}v${U+00E4}t ${U+2013} Microsoft 365, Exchange, IMAP/SMTP ja CalDAV/CardDAV."
LangString OnduraMailText ${LANG_NORWEGIAN} "E-post, kalender, kontakter og oppgaver ${U+2013} Microsoft 365, Exchange, IMAP/SMTP og CalDAV/CardDAV."
LangString OnduraMailText ${LANG_DANISH} "Mail, kalender, kontakter og opgaver ${U+2013} Microsoft 365, Exchange, IMAP/SMTP og CalDAV/CardDAV."
LangString OnduraMailText ${LANG_SWEDISH} "E-post, kalender, kontakter och uppgifter ${U+2013} Microsoft 365, Exchange, IMAP/SMTP och CalDAV/CardDAV."
LangString OnduraMailText ${LANG_TURKISH} "E-posta, takvim, ki${U+015F}iler ve g${U+00F6}revler ${U+2013} Microsoft 365, Exchange, IMAP/SMTP ve CalDAV/CardDAV."
LangString OnduraMailText ${LANG_UKRAINIAN} "${U+041F}${U+043E}${U+0448}${U+0442}${U+0430}, ${U+043A}${U+0430}${U+043B}${U+0435}${U+043D}${U+0434}${U+0430}${U+0440}, ${U+043A}${U+043E}${U+043D}${U+0442}${U+0430}${U+043A}${U+0442}${U+0438} ${U+0439} ${U+0437}${U+0430}${U+0432}${U+0434}${U+0430}${U+043D}${U+043D}${U+044F} ${U+2013} Microsoft 365, Exchange, IMAP/SMTP ${U+0456} CalDAV/CardDAV."
LangString OnduraMailText ${LANG_RUSSIAN} "${U+041F}${U+043E}${U+0447}${U+0442}${U+0430}, ${U+043A}${U+0430}${U+043B}${U+0435}${U+043D}${U+0434}${U+0430}${U+0440}${U+044C}, ${U+043A}${U+043E}${U+043D}${U+0442}${U+0430}${U+043A}${U+0442}${U+044B} ${U+0438} ${U+0437}${U+0430}${U+0434}${U+0430}${U+0447}${U+0438} ${U+2013} Microsoft 365, Exchange, IMAP/SMTP ${U+0438} CalDAV/CardDAV."
LangString OnduraMailText ${LANG_CZECH} "E-mail, kalend${U+00E1}${U+0159}, kontakty a ${U+00FA}koly ${U+2013} Microsoft 365, Exchange, IMAP/SMTP a CalDAV/CardDAV."
LangString OnduraMailText ${LANG_POLISH} "Poczta, kalendarz, kontakty i zadania ${U+2013} Microsoft 365, Exchange, IMAP/SMTP i CalDAV/CardDAV."
LangString OnduraOfficeApps ${LANG_GERMAN} "Office-Apps"
LangString OnduraOfficeApps ${LANG_ENGLISH} "Office apps"
LangString OnduraOfficeApps ${LANG_FRENCH} "Applications Office"
LangString OnduraOfficeApps ${LANG_SPANISH} "Aplicaciones de Office"
LangString OnduraOfficeApps ${LANG_ITALIAN} "App Office"
LangString OnduraOfficeApps ${LANG_DUTCH} "Office-apps"
LangString OnduraOfficeApps ${LANG_PORTUGUESE} "Aplica${U+00E7}${U+00F5}es Office"
LangString OnduraOfficeApps ${LANG_FINNISH} "Office-sovellukset"
LangString OnduraOfficeApps ${LANG_NORWEGIAN} "Office-apper"
LangString OnduraOfficeApps ${LANG_DANISH} "Office-apps"
LangString OnduraOfficeApps ${LANG_SWEDISH} "Office-appar"
LangString OnduraOfficeApps ${LANG_TURKISH} "Office uygulamalar${U+0131}"
LangString OnduraOfficeApps ${LANG_UKRAINIAN} "${U+041E}${U+0444}${U+0456}${U+0441}${U+043D}${U+0456} ${U+0437}${U+0430}${U+0441}${U+0442}${U+043E}${U+0441}${U+0443}${U+043D}${U+043A}${U+0438}"
LangString OnduraOfficeApps ${LANG_RUSSIAN} "${U+041E}${U+0444}${U+0438}${U+0441}${U+043D}${U+044B}${U+0435} ${U+043F}${U+0440}${U+0438}${U+043B}${U+043E}${U+0436}${U+0435}${U+043D}${U+0438}${U+044F}"
LangString OnduraOfficeApps ${LANG_CZECH} "Kancel${U+00E1}${U+0159}sk${U+00E9} aplikace"
LangString OnduraOfficeApps ${LANG_POLISH} "Aplikacje biurowe"
LangString OnduraOfficeText ${LANG_GERMAN} "Ondura Text, Tabellen, Pr${U+00E4}sentation, PDF, Notizen, Planer und Diagramme. Sie laufen ohne Server und werden nur gemeinsam installiert."
LangString OnduraOfficeText ${LANG_ENGLISH} "Ondura Text, Sheets, Slides, PDF, Notes, Planner and Diagrams. They work without a server and are only installed together."
LangString OnduraOfficeText ${LANG_FRENCH} "Ondura Texte, Tableur, Pr${U+00E9}sentation, PDF, Notes, Planificateur et Diagrammes. Elles fonctionnent sans serveur et sont install${U+00E9}es ensemble."
LangString OnduraOfficeText ${LANG_SPANISH} "Ondura Text, Sheets, Slides, PDF, Notes, Planner y Diagrams. Funcionan sin servidor y solo se instalan juntas."
LangString OnduraOfficeText ${LANG_ITALIAN} "Ondura Text, Sheets, Slides, PDF, Notes, Planner e Diagrams. Funzionano senza server e vengono installate solo insieme."
LangString OnduraOfficeText ${LANG_DUTCH} "Ondura Text, Sheets, Slides, PDF, Notes, Planner en Diagrams. Ze werken zonder server en worden alleen samen ge${U+00EF}nstalleerd."
LangString OnduraOfficeText ${LANG_PORTUGUESE} "Ondura Text, Sheets, Slides, PDF, Notes, Planner e Diagrams. Funcionam sem servidor e s${U+00F3} s${U+00E3}o instaladas em conjunto."
LangString OnduraOfficeText ${LANG_FINNISH} "Ondura Text, Sheets, Slides, PDF, Notes, Planner ja Diagrams. Ne toimivat ilman palvelinta ja asennetaan vain yhdess${U+00E4}."
LangString OnduraOfficeText ${LANG_NORWEGIAN} "Ondura Text, Sheets, Slides, PDF, Notes, Planner og Diagrams. De fungerer uten server og installeres bare sammen."
LangString OnduraOfficeText ${LANG_DANISH} "Ondura Text, Sheets, Slides, PDF, Notes, Planner og Diagrams. De virker uden server og installeres kun samlet."
LangString OnduraOfficeText ${LANG_SWEDISH} "Ondura Text, Sheets, Slides, PDF, Notes, Planner och Diagrams. De fungerar utan server och installeras bara tillsammans."
LangString OnduraOfficeText ${LANG_TURKISH} "Ondura Text, Sheets, Slides, PDF, Notes, Planner ve Diagrams. Sunucu olmadan ${U+00E7}al${U+0131}${U+015F}${U+0131}r ve yaln${U+0131}zca birlikte y${U+00FC}klenir."
LangString OnduraOfficeText ${LANG_UKRAINIAN} "Ondura Text, Sheets, Slides, PDF, Notes, Planner ${U+0456} Diagrams. ${U+041F}${U+0440}${U+0430}${U+0446}${U+044E}${U+044E}${U+0442}${U+044C} ${U+0431}${U+0435}${U+0437} ${U+0441}${U+0435}${U+0440}${U+0432}${U+0435}${U+0440}${U+0430} ${U+0439} ${U+0432}${U+0441}${U+0442}${U+0430}${U+043D}${U+043E}${U+0432}${U+043B}${U+044E}${U+044E}${U+0442}${U+044C}${U+0441}${U+044F} ${U+043B}${U+0438}${U+0448}${U+0435} ${U+0440}${U+0430}${U+0437}${U+043E}${U+043C}."
LangString OnduraOfficeText ${LANG_RUSSIAN} "Ondura Text, Sheets, Slides, PDF, Notes, Planner ${U+0438} Diagrams. ${U+0420}${U+0430}${U+0431}${U+043E}${U+0442}${U+0430}${U+044E}${U+0442} ${U+0431}${U+0435}${U+0437} ${U+0441}${U+0435}${U+0440}${U+0432}${U+0435}${U+0440}${U+0430} ${U+0438} ${U+0443}${U+0441}${U+0442}${U+0430}${U+043D}${U+0430}${U+0432}${U+043B}${U+0438}${U+0432}${U+0430}${U+044E}${U+0442}${U+0441}${U+044F} ${U+0442}${U+043E}${U+043B}${U+044C}${U+043A}${U+043E} ${U+0432}${U+043C}${U+0435}${U+0441}${U+0442}${U+0435}."
LangString OnduraOfficeText ${LANG_CZECH} "Ondura Text, Sheets, Slides, PDF, Notes, Planner a Diagrams. Funguj${U+00ED} bez serveru a instaluj${U+00ED} se jen spole${U+010D}n${U+011B}."
LangString OnduraOfficeText ${LANG_POLISH} "Ondura Text, Sheets, Slides, PDF, Notes, Planner i Diagrams. Dzia${U+0142}aj${U+0105} bez serwera i s${U+0105} instalowane tylko razem."
LangString OnduraServerApps ${LANG_GERMAN} "Apps f${U+00FC}r den Ondura Server"
LangString OnduraServerApps ${LANG_ENGLISH} "Apps for Ondura Server"
LangString OnduraServerApps ${LANG_FRENCH} "Applications pour Ondura Server"
LangString OnduraServerApps ${LANG_SPANISH} "Aplicaciones para Ondura Server"
LangString OnduraServerApps ${LANG_ITALIAN} "App per Ondura Server"
LangString OnduraServerApps ${LANG_DUTCH} "Apps voor Ondura Server"
LangString OnduraServerApps ${LANG_PORTUGUESE} "Aplica${U+00E7}${U+00F5}es para o Ondura Server"
LangString OnduraServerApps ${LANG_FINNISH} "Ondura Server -sovellukset"
LangString OnduraServerApps ${LANG_NORWEGIAN} "Apper for Ondura Server"
LangString OnduraServerApps ${LANG_DANISH} "Apps til Ondura Server"
LangString OnduraServerApps ${LANG_SWEDISH} "Appar f${U+00F6}r Ondura Server"
LangString OnduraServerApps ${LANG_TURKISH} "Ondura Server uygulamalar${U+0131}"
LangString OnduraServerApps ${LANG_UKRAINIAN} "${U+0417}${U+0430}${U+0441}${U+0442}${U+043E}${U+0441}${U+0443}${U+043D}${U+043A}${U+0438} ${U+0434}${U+043B}${U+044F} Ondura Server"
LangString OnduraServerApps ${LANG_RUSSIAN} "${U+041F}${U+0440}${U+0438}${U+043B}${U+043E}${U+0436}${U+0435}${U+043D}${U+0438}${U+044F} ${U+0434}${U+043B}${U+044F} Ondura Server"
LangString OnduraServerApps ${LANG_CZECH} "Aplikace pro Ondura Server"
LangString OnduraServerApps ${LANG_POLISH} "Aplikacje dla Ondura Server"
LangString OnduraServerText ${LANG_GERMAN} "Ondura Meet, Drive, Sites, Archiv und Formulare. Sie brauchen ein Konto auf einem Ondura Server."
LangString OnduraServerText ${LANG_ENGLISH} "Ondura Meet, Drive, Sites, Archive and Forms. They need an account on an Ondura Server."
LangString OnduraServerText ${LANG_FRENCH} "Ondura Meet, Drive, Sites, Archives et Formulaires. Elles n${U+00E9}cessitent un compte sur un Ondura Server."
LangString OnduraServerText ${LANG_SPANISH} "Ondura Meet, Drive, Sites, Archive y Forms. Necesitan una cuenta en un Ondura Server."
LangString OnduraServerText ${LANG_ITALIAN} "Ondura Meet, Drive, Sites, Archive e Forms. Richiedono un account su un Ondura Server."
LangString OnduraServerText ${LANG_DUTCH} "Ondura Meet, Drive, Sites, Archive en Forms. Ze hebben een account op een Ondura Server nodig."
LangString OnduraServerText ${LANG_PORTUGUESE} "Ondura Meet, Drive, Sites, Archive e Forms. Precisam de uma conta num Ondura Server."
LangString OnduraServerText ${LANG_FINNISH} "Ondura Meet, Drive, Sites, Archive ja Forms. Ne tarvitsevat tilin Ondura Server -palvelimella."
LangString OnduraServerText ${LANG_NORWEGIAN} "Ondura Meet, Drive, Sites, Archive og Forms. De krever en konto p${U+00E5} en Ondura Server."
LangString OnduraServerText ${LANG_DANISH} "Ondura Meet, Drive, Sites, Archive og Forms. De kr${U+00E6}ver en konto p${U+00E5} en Ondura Server."
LangString OnduraServerText ${LANG_SWEDISH} "Ondura Meet, Drive, Sites, Archive och Forms. De kr${U+00E4}ver ett konto p${U+00E5} en Ondura Server."
LangString OnduraServerText ${LANG_TURKISH} "Ondura Meet, Drive, Sites, Archive ve Forms. Bir Ondura Server hesab${U+0131} gerektirir."
LangString OnduraServerText ${LANG_UKRAINIAN} "Ondura Meet, Drive, Sites, Archive ${U+0456} Forms. ${U+041F}${U+043E}${U+0442}${U+0440}${U+0456}${U+0431}${U+0435}${U+043D} ${U+043E}${U+0431}${U+043B}${U+0456}${U+043A}${U+043E}${U+0432}${U+0438}${U+0439} ${U+0437}${U+0430}${U+043F}${U+0438}${U+0441} ${U+043D}${U+0430} Ondura Server."
LangString OnduraServerText ${LANG_RUSSIAN} "Ondura Meet, Drive, Sites, Archive ${U+0438} Forms. ${U+041D}${U+0443}${U+0436}${U+043D}${U+0430} ${U+0443}${U+0447}${U+0451}${U+0442}${U+043D}${U+0430}${U+044F} ${U+0437}${U+0430}${U+043F}${U+0438}${U+0441}${U+044C} ${U+043D}${U+0430} Ondura Server."
LangString OnduraServerText ${LANG_CZECH} "Ondura Meet, Drive, Sites, Archive a Forms. Pot${U+0159}ebuj${U+00ED} ${U+00FA}${U+010D}et na Ondura Serveru."
LangString OnduraServerText ${LANG_POLISH} "Ondura Meet, Drive, Sites, Archive i Forms. Wymagaj${U+0105} konta na serwerze Ondura Server."
LangString OnduraAppsHint ${LANG_GERMAN} "Mindestens eine Komponente muss ausgew${U+00E4}hlt sein. Sie k${U+00F6}nnen das Setup sp${U+00E4}ter erneut ausf${U+00FC}hren, um die Auswahl zu ${U+00E4}ndern."
LangString OnduraAppsHint ${LANG_ENGLISH} "At least one component must be selected. You can run the setup again later to change the selection."
LangString OnduraAppsHint ${LANG_FRENCH} "Au moins un composant doit ${U+00EA}tre s${U+00E9}lectionn${U+00E9}. Vous pourrez relancer l'installation plus tard pour modifier la s${U+00E9}lection."
LangString OnduraAppsHint ${LANG_SPANISH} "Debe seleccionar al menos un componente. Puede volver a ejecutar la instalaci${U+00F3}n m${U+00E1}s tarde para cambiar la selecci${U+00F3}n."
LangString OnduraAppsHint ${LANG_ITALIAN} "Deve essere selezionato almeno un componente. Puoi eseguire di nuovo il setup in seguito per cambiare la selezione."
LangString OnduraAppsHint ${LANG_DUTCH} "Er moet minstens ${U+00E9}${U+00E9}n onderdeel zijn geselecteerd. U kunt de setup later opnieuw uitvoeren om de selectie te wijzigen."
LangString OnduraAppsHint ${LANG_PORTUGUESE} "Tem de selecionar pelo menos um componente. Pode executar a instala${U+00E7}${U+00E3}o novamente mais tarde para alterar a sele${U+00E7}${U+00E3}o."
LangString OnduraAppsHint ${LANG_FINNISH} "V${U+00E4}hint${U+00E4}${U+00E4}n yksi osa on valittava. Voit muuttaa valintaa my${U+00F6}hemmin suorittamalla asennuksen uudelleen."
LangString OnduraAppsHint ${LANG_NORWEGIAN} "Minst ${U+00E9}n komponent m${U+00E5} velges. Du kan endre valget senere ved ${U+00E5} kj${U+00F8}re installasjonen p${U+00E5} nytt."
LangString OnduraAppsHint ${LANG_DANISH} "Mindst ${U+00E9}n komponent skal v${U+00E6}lges. Du kan ${U+00E6}ndre valget senere ved at k${U+00F8}re installationen igen."
LangString OnduraAppsHint ${LANG_SWEDISH} "Minst en komponent m${U+00E5}ste v${U+00E4}ljas. Du kan ${U+00E4}ndra valet senare genom att k${U+00F6}ra installationen igen."
LangString OnduraAppsHint ${LANG_TURKISH} "En az bir bile${U+015F}en se${U+00E7}ilmelidir. Se${U+00E7}imi daha sonra kurulumu yeniden ${U+00E7}al${U+0131}${U+015F}t${U+0131}rarak de${U+011F}i${U+015F}tirebilirsiniz."
LangString OnduraAppsHint ${LANG_UKRAINIAN} "${U+041C}${U+0430}${U+0454} ${U+0431}${U+0443}${U+0442}${U+0438} ${U+0432}${U+0438}${U+0431}${U+0440}${U+0430}${U+043D}${U+043E} ${U+043F}${U+0440}${U+0438}${U+043D}${U+0430}${U+0439}${U+043C}${U+043D}${U+0456} ${U+043E}${U+0434}${U+0438}${U+043D} ${U+043A}${U+043E}${U+043C}${U+043F}${U+043E}${U+043D}${U+0435}${U+043D}${U+0442}. ${U+0412}${U+0438}${U+0431}${U+0456}${U+0440} ${U+043C}${U+043E}${U+0436}${U+043D}${U+0430} ${U+0437}${U+043C}${U+0456}${U+043D}${U+0438}${U+0442}${U+0438} ${U+043F}${U+0456}${U+0437}${U+043D}${U+0456}${U+0448}${U+0435}, ${U+0437}${U+0430}${U+043F}${U+0443}${U+0441}${U+0442}${U+0438}${U+0432}${U+0448}${U+0438} ${U+0432}${U+0441}${U+0442}${U+0430}${U+043D}${U+043E}${U+0432}${U+043B}${U+0435}${U+043D}${U+043D}${U+044F} ${U+0437}${U+043D}${U+043E}${U+0432}${U+0443}."
LangString OnduraAppsHint ${LANG_RUSSIAN} "${U+0414}${U+043E}${U+043B}${U+0436}${U+0435}${U+043D} ${U+0431}${U+044B}${U+0442}${U+044C} ${U+0432}${U+044B}${U+0431}${U+0440}${U+0430}${U+043D} ${U+0445}${U+043E}${U+0442}${U+044F} ${U+0431}${U+044B} ${U+043E}${U+0434}${U+0438}${U+043D} ${U+043A}${U+043E}${U+043C}${U+043F}${U+043E}${U+043D}${U+0435}${U+043D}${U+0442}. ${U+0412}${U+044B}${U+0431}${U+043E}${U+0440} ${U+043C}${U+043E}${U+0436}${U+043D}${U+043E} ${U+0438}${U+0437}${U+043C}${U+0435}${U+043D}${U+0438}${U+0442}${U+044C} ${U+043F}${U+043E}${U+0437}${U+0436}${U+0435}, ${U+0437}${U+0430}${U+043F}${U+0443}${U+0441}${U+0442}${U+0438}${U+0432} ${U+0443}${U+0441}${U+0442}${U+0430}${U+043D}${U+043E}${U+0432}${U+043A}${U+0443} ${U+0441}${U+043D}${U+043E}${U+0432}${U+0430}."
LangString OnduraAppsHint ${LANG_CZECH} "Mus${U+00ED} b${U+00FD}t vybr${U+00E1}na alespo${U+0148} jedna sou${U+010D}${U+00E1}st. V${U+00FD}b${U+011B}r m${U+016F}${U+017E}ete pozd${U+011B}ji zm${U+011B}nit op${U+011B}tovn${U+00FD}m spu${U+0161}t${U+011B}n${U+00ED}m instalace."
LangString OnduraAppsHint ${LANG_POLISH} "Musi by${U+0107} wybrany co najmniej jeden sk${U+0142}adnik. P${U+00F3}${U+017A}niej mo${U+017C}esz ponownie uruchomi${U+0107} instalator, aby zmieni${U+0107} wyb${U+00F3}r."
LangString OnduraAppsNone ${LANG_GERMAN} "Bitte w${U+00E4}hlen Sie mindestens eine Komponente aus."
LangString OnduraAppsNone ${LANG_ENGLISH} "Please select at least one component."
LangString OnduraAppsNone ${LANG_FRENCH} "Veuillez s${U+00E9}lectionner au moins un composant."
LangString OnduraAppsNone ${LANG_SPANISH} "Seleccione al menos un componente."
LangString OnduraAppsNone ${LANG_ITALIAN} "Seleziona almeno un componente."
LangString OnduraAppsNone ${LANG_DUTCH} "Selecteer minstens ${U+00E9}${U+00E9}n onderdeel."
LangString OnduraAppsNone ${LANG_PORTUGUESE} "Selecione pelo menos um componente."
LangString OnduraAppsNone ${LANG_FINNISH} "Valitse v${U+00E4}hint${U+00E4}${U+00E4}n yksi osa."
LangString OnduraAppsNone ${LANG_NORWEGIAN} "Velg minst ${U+00E9}n komponent."
LangString OnduraAppsNone ${LANG_DANISH} "V${U+00E6}lg mindst ${U+00E9}n komponent."
LangString OnduraAppsNone ${LANG_SWEDISH} "V${U+00E4}lj minst en komponent."
LangString OnduraAppsNone ${LANG_TURKISH} "L${U+00FC}tfen en az bir bile${U+015F}en se${U+00E7}in."
LangString OnduraAppsNone ${LANG_UKRAINIAN} "${U+0412}${U+0438}${U+0431}${U+0435}${U+0440}${U+0456}${U+0442}${U+044C} ${U+043F}${U+0440}${U+0438}${U+043D}${U+0430}${U+0439}${U+043C}${U+043D}${U+0456} ${U+043E}${U+0434}${U+0438}${U+043D} ${U+043A}${U+043E}${U+043C}${U+043F}${U+043E}${U+043D}${U+0435}${U+043D}${U+0442}."
LangString OnduraAppsNone ${LANG_RUSSIAN} "${U+0412}${U+044B}${U+0431}${U+0435}${U+0440}${U+0438}${U+0442}${U+0435} ${U+0445}${U+043E}${U+0442}${U+044F} ${U+0431}${U+044B} ${U+043E}${U+0434}${U+0438}${U+043D} ${U+043A}${U+043E}${U+043C}${U+043F}${U+043E}${U+043D}${U+0435}${U+043D}${U+0442}."
LangString OnduraAppsNone ${LANG_CZECH} "Vyberte alespo${U+0148} jednu sou${U+010D}${U+00E1}st."
LangString OnduraAppsNone ${LANG_POLISH} "Wybierz co najmniej jeden sk${U+0142}adnik."
LangString OnduraNameText ${LANG_GERMAN} "Ondura Text"
LangString OnduraNameText ${LANG_ENGLISH} "Ondura Text"
LangString OnduraNameText ${LANG_FRENCH} "Ondura Texte"
LangString OnduraNameText ${LANG_SPANISH} "Ondura Text"
LangString OnduraNameText ${LANG_ITALIAN} "Ondura Text"
LangString OnduraNameText ${LANG_DUTCH} "Ondura Text"
LangString OnduraNameText ${LANG_PORTUGUESE} "Ondura Text"
LangString OnduraNameText ${LANG_FINNISH} "Ondura Text"
LangString OnduraNameText ${LANG_NORWEGIAN} "Ondura Text"
LangString OnduraNameText ${LANG_DANISH} "Ondura Text"
LangString OnduraNameText ${LANG_SWEDISH} "Ondura Text"
LangString OnduraNameText ${LANG_TURKISH} "Ondura Text"
LangString OnduraNameText ${LANG_UKRAINIAN} "Ondura Text"
LangString OnduraNameText ${LANG_RUSSIAN} "Ondura Text"
LangString OnduraNameText ${LANG_CZECH} "Ondura Text"
LangString OnduraNameText ${LANG_POLISH} "Ondura Text"
LangString OnduraNameSheets ${LANG_GERMAN} "Ondura Tabellen"
LangString OnduraNameSheets ${LANG_ENGLISH} "Ondura Sheets"
LangString OnduraNameSheets ${LANG_FRENCH} "Ondura Tableur"
LangString OnduraNameSheets ${LANG_SPANISH} "Ondura Sheets"
LangString OnduraNameSheets ${LANG_ITALIAN} "Ondura Sheets"
LangString OnduraNameSheets ${LANG_DUTCH} "Ondura Sheets"
LangString OnduraNameSheets ${LANG_PORTUGUESE} "Ondura Sheets"
LangString OnduraNameSheets ${LANG_FINNISH} "Ondura Sheets"
LangString OnduraNameSheets ${LANG_NORWEGIAN} "Ondura Sheets"
LangString OnduraNameSheets ${LANG_DANISH} "Ondura Sheets"
LangString OnduraNameSheets ${LANG_SWEDISH} "Ondura Sheets"
LangString OnduraNameSheets ${LANG_TURKISH} "Ondura Sheets"
LangString OnduraNameSheets ${LANG_UKRAINIAN} "Ondura Sheets"
LangString OnduraNameSheets ${LANG_RUSSIAN} "Ondura Sheets"
LangString OnduraNameSheets ${LANG_CZECH} "Ondura Sheets"
LangString OnduraNameSheets ${LANG_POLISH} "Ondura Sheets"
LangString OnduraNameSlides ${LANG_GERMAN} "Ondura Pr${U+00E4}sentation"
LangString OnduraNameSlides ${LANG_ENGLISH} "Ondura Slides"
LangString OnduraNameSlides ${LANG_FRENCH} "Ondura Pr${U+00E9}sentation"
LangString OnduraNameSlides ${LANG_SPANISH} "Ondura Slides"
LangString OnduraNameSlides ${LANG_ITALIAN} "Ondura Slides"
LangString OnduraNameSlides ${LANG_DUTCH} "Ondura Slides"
LangString OnduraNameSlides ${LANG_PORTUGUESE} "Ondura Slides"
LangString OnduraNameSlides ${LANG_FINNISH} "Ondura Slides"
LangString OnduraNameSlides ${LANG_NORWEGIAN} "Ondura Slides"
LangString OnduraNameSlides ${LANG_DANISH} "Ondura Slides"
LangString OnduraNameSlides ${LANG_SWEDISH} "Ondura Slides"
LangString OnduraNameSlides ${LANG_TURKISH} "Ondura Slides"
LangString OnduraNameSlides ${LANG_UKRAINIAN} "Ondura Slides"
LangString OnduraNameSlides ${LANG_RUSSIAN} "Ondura Slides"
LangString OnduraNameSlides ${LANG_CZECH} "Ondura Slides"
LangString OnduraNameSlides ${LANG_POLISH} "Ondura Slides"
LangString OnduraNameNotes ${LANG_GERMAN} "Ondura Notizen"
LangString OnduraNameNotes ${LANG_ENGLISH} "Ondura Notes"
LangString OnduraNameNotes ${LANG_FRENCH} "Ondura Notes"
LangString OnduraNameNotes ${LANG_SPANISH} "Ondura Notes"
LangString OnduraNameNotes ${LANG_ITALIAN} "Ondura Notes"
LangString OnduraNameNotes ${LANG_DUTCH} "Ondura Notes"
LangString OnduraNameNotes ${LANG_PORTUGUESE} "Ondura Notes"
LangString OnduraNameNotes ${LANG_FINNISH} "Ondura Notes"
LangString OnduraNameNotes ${LANG_NORWEGIAN} "Ondura Notes"
LangString OnduraNameNotes ${LANG_DANISH} "Ondura Notes"
LangString OnduraNameNotes ${LANG_SWEDISH} "Ondura Notes"
LangString OnduraNameNotes ${LANG_TURKISH} "Ondura Notes"
LangString OnduraNameNotes ${LANG_UKRAINIAN} "Ondura Notes"
LangString OnduraNameNotes ${LANG_RUSSIAN} "Ondura Notes"
LangString OnduraNameNotes ${LANG_CZECH} "Ondura Notes"
LangString OnduraNameNotes ${LANG_POLISH} "Ondura Notes"
LangString OnduraNamePlanner ${LANG_GERMAN} "Ondura Planer"
LangString OnduraNamePlanner ${LANG_ENGLISH} "Ondura Planner"
LangString OnduraNamePlanner ${LANG_FRENCH} "Ondura Planificateur"
LangString OnduraNamePlanner ${LANG_SPANISH} "Ondura Planner"
LangString OnduraNamePlanner ${LANG_ITALIAN} "Ondura Planner"
LangString OnduraNamePlanner ${LANG_DUTCH} "Ondura Planner"
LangString OnduraNamePlanner ${LANG_PORTUGUESE} "Ondura Planner"
LangString OnduraNamePlanner ${LANG_FINNISH} "Ondura Planner"
LangString OnduraNamePlanner ${LANG_NORWEGIAN} "Ondura Planner"
LangString OnduraNamePlanner ${LANG_DANISH} "Ondura Planner"
LangString OnduraNamePlanner ${LANG_SWEDISH} "Ondura Planner"
LangString OnduraNamePlanner ${LANG_TURKISH} "Ondura Planner"
LangString OnduraNamePlanner ${LANG_UKRAINIAN} "Ondura Planner"
LangString OnduraNamePlanner ${LANG_RUSSIAN} "Ondura Planner"
LangString OnduraNamePlanner ${LANG_CZECH} "Ondura Planner"
LangString OnduraNamePlanner ${LANG_POLISH} "Ondura Planner"
LangString OnduraNameDiagram ${LANG_GERMAN} "Ondura Diagramme"
LangString OnduraNameDiagram ${LANG_ENGLISH} "Ondura Diagrams"
LangString OnduraNameDiagram ${LANG_FRENCH} "Ondura Diagrammes"
LangString OnduraNameDiagram ${LANG_SPANISH} "Ondura Diagrams"
LangString OnduraNameDiagram ${LANG_ITALIAN} "Ondura Diagrams"
LangString OnduraNameDiagram ${LANG_DUTCH} "Ondura Diagrams"
LangString OnduraNameDiagram ${LANG_PORTUGUESE} "Ondura Diagrams"
LangString OnduraNameDiagram ${LANG_FINNISH} "Ondura Diagrams"
LangString OnduraNameDiagram ${LANG_NORWEGIAN} "Ondura Diagrams"
LangString OnduraNameDiagram ${LANG_DANISH} "Ondura Diagrams"
LangString OnduraNameDiagram ${LANG_SWEDISH} "Ondura Diagrams"
LangString OnduraNameDiagram ${LANG_TURKISH} "Ondura Diagrams"
LangString OnduraNameDiagram ${LANG_UKRAINIAN} "Ondura Diagrams"
LangString OnduraNameDiagram ${LANG_RUSSIAN} "Ondura Diagrams"
LangString OnduraNameDiagram ${LANG_CZECH} "Ondura Diagrams"
LangString OnduraNameDiagram ${LANG_POLISH} "Ondura Diagrams"
LangString OnduraNameForms ${LANG_GERMAN} "Ondura Formulare"
LangString OnduraNameForms ${LANG_ENGLISH} "Ondura Forms"
LangString OnduraNameForms ${LANG_FRENCH} "Ondura Formulaires"
LangString OnduraNameForms ${LANG_SPANISH} "Ondura Forms"
LangString OnduraNameForms ${LANG_ITALIAN} "Ondura Forms"
LangString OnduraNameForms ${LANG_DUTCH} "Ondura Forms"
LangString OnduraNameForms ${LANG_PORTUGUESE} "Ondura Forms"
LangString OnduraNameForms ${LANG_FINNISH} "Ondura Forms"
LangString OnduraNameForms ${LANG_NORWEGIAN} "Ondura Forms"
LangString OnduraNameForms ${LANG_DANISH} "Ondura Forms"
LangString OnduraNameForms ${LANG_SWEDISH} "Ondura Forms"
LangString OnduraNameForms ${LANG_TURKISH} "Ondura Forms"
LangString OnduraNameForms ${LANG_UKRAINIAN} "Ondura Forms"
LangString OnduraNameForms ${LANG_RUSSIAN} "Ondura Forms"
LangString OnduraNameForms ${LANG_CZECH} "Ondura Forms"
LangString OnduraNameForms ${LANG_POLISH} "Ondura Forms"
LangString OnduraNameArchive ${LANG_GERMAN} "Ondura Archiv"
LangString OnduraNameArchive ${LANG_ENGLISH} "Ondura Archive"
LangString OnduraNameArchive ${LANG_FRENCH} "Ondura Archives"
LangString OnduraNameArchive ${LANG_SPANISH} "Ondura Archive"
LangString OnduraNameArchive ${LANG_ITALIAN} "Ondura Archive"
LangString OnduraNameArchive ${LANG_DUTCH} "Ondura Archive"
LangString OnduraNameArchive ${LANG_PORTUGUESE} "Ondura Archive"
LangString OnduraNameArchive ${LANG_FINNISH} "Ondura Archive"
LangString OnduraNameArchive ${LANG_NORWEGIAN} "Ondura Archive"
LangString OnduraNameArchive ${LANG_DANISH} "Ondura Archive"
LangString OnduraNameArchive ${LANG_SWEDISH} "Ondura Archive"
LangString OnduraNameArchive ${LANG_TURKISH} "Ondura Archive"
LangString OnduraNameArchive ${LANG_UKRAINIAN} "Ondura Archive"
LangString OnduraNameArchive ${LANG_RUSSIAN} "Ondura Archive"
LangString OnduraNameArchive ${LANG_CZECH} "Ondura Archive"
LangString OnduraNameArchive ${LANG_POLISH} "Ondura Archive"

Function .onInit
  ${GetOptions} $CMDLINE "/P" $PassiveMode
  ${IfNot} ${Errors}
    StrCpy $PassiveMode 1
  ${EndIf}

  ${GetOptions} $CMDLINE "/NS" $NoShortcutMode
  ${IfNot} ${Errors}
    StrCpy $NoShortcutMode 1
  ${EndIf}

  ${GetOptions} $CMDLINE "/UPDATE" $UpdateMode
  ${IfNot} ${Errors}
    StrCpy $UpdateMode 1
  ${EndIf}

  !if "${DISPLAYLANGUAGESELECTOR}" == "true"
    !insertmacro MUI_LANGDLL_DISPLAY
  !endif

  !insertmacro SetContext

  ${If} $INSTDIR == "${PLACEHOLDER_INSTALL_DIR}"
    ; Set default install location
    !if "${INSTALLMODE}" == "perMachine"
      ${If} ${RunningX64}
        !if "${ARCH}" == "x64"
          StrCpy $INSTDIR "$PROGRAMFILES64\${PRODUCTNAME}"
        !else if "${ARCH}" == "arm64"
          StrCpy $INSTDIR "$PROGRAMFILES64\${PRODUCTNAME}"
        !else
          StrCpy $INSTDIR "$PROGRAMFILES\${PRODUCTNAME}"
        !endif
      ${Else}
        StrCpy $INSTDIR "$PROGRAMFILES\${PRODUCTNAME}"
      ${EndIf}
    !else if "${INSTALLMODE}" == "currentUser"
      StrCpy $INSTDIR "$LOCALAPPDATA\${PRODUCTNAME}"
    !endif

    Call RestorePreviousInstallLocation
  ${EndIf}


  !if "${INSTALLMODE}" == "both"
    !insertmacro MULTIUSER_INIT
  !endif

  ; Abort downgrades if they are disabled, in the modes that skip the reinstall page choice:
  ; silent, passive and update
  !if "${ALLOWDOWNGRADES}" == "false"
  ${If} ${Silent}
  ${OrIf} $PassiveMode = 1
  ${OrIf} $UpdateMode = 1
    ; Compare with the same installation the reinstall page would: a WiX one first
    Call FindWixInstall
    ${If} $R6 != ""
      ReadRegStr $R0 HKLM "$R6" "DisplayVersion"
    ${Else}
      ReadRegStr $R0 SHCTX "${UNINSTKEY}" "DisplayVersion"
    ${EndIf}
    nsis_tauri_utils::SemverCompare "${VERSION}" $R0
    Pop $R0
    ; If downgrading
    ${If} $R0 = -1
      ${If} ${Silent}
        System::Call 'kernel32::AttachConsole(i -1)i.r0'
        ${If} $0 <> 0
          System::Call 'kernel32::GetStdHandle(i -11)i.r0'
          System::call 'kernel32::SetConsoleTextAttribute(i r0, i 0x0004)' ; set red color
          FileWrite $0 "$(silentDowngrades)"
        ${EndIf}
      ${Else}
        MessageBox MB_ICONSTOP "$(silentDowngrades)"
      ${EndIf}
      Abort
    ${EndIf}
  ${EndIf}
  !endif
FunctionEnd

Section WebView2
  ; Check if Webview2 is already installed and skip this section
  ${If} ${RunningX64}
    ReadRegStr $4 HKLM "SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\${WEBVIEW2APPGUID}" "pv"
  ${Else}
    ReadRegStr $4 HKLM "SOFTWARE\Microsoft\EdgeUpdate\Clients\${WEBVIEW2APPGUID}" "pv"
  ${EndIf}
  ${If} $4 == ""
    ReadRegStr $4 HKCU "SOFTWARE\Microsoft\EdgeUpdate\Clients\${WEBVIEW2APPGUID}" "pv"
  ${EndIf}

  ${If} $4 == ""
    ; Webview2 installation
    ;
    ; Skip if updating
    ${If} $UpdateMode <> 1
      ; Ondura: never downloaded here. NSISdl knows no encryption (an https
      ; address is fetched over plain http), so whoever sits on the way could
      ; put any program in place of Microsoft's, and it runs as administrator.
      ; tauri.conf.json has the installer carry it (embedBootstrapper).
      !if "${INSTALLWEBVIEW2MODE}" == "downloadBootstrapper"
        !error "WebView2 has to be part of the installer (webviewInstallMode)"
      !endif

      ; Ondura: unpacked into the installer's own folder, which only
      ; administrators write to, not beside other programs' files in $TEMP.
      InitPluginsDir
      !if "${INSTALLWEBVIEW2MODE}" == "embedBootstrapper"
        File "/oname=$PLUGINSDIR\MicrosoftEdgeWebview2Setup.exe" "${WEBVIEW2BOOTSTRAPPERPATH}"
        DetailPrint "$(installingWebview2)"
        StrCpy $6 "$PLUGINSDIR\MicrosoftEdgeWebview2Setup.exe"
        Goto install_webview2
      !endif

      !if "${INSTALLWEBVIEW2MODE}" == "offlineInstaller"
        File "/oname=$PLUGINSDIR\MicrosoftEdgeWebView2RuntimeInstaller.exe" "${WEBVIEW2INSTALLERPATH}"
        DetailPrint "$(installingWebview2)"
        StrCpy $6 "$PLUGINSDIR\MicrosoftEdgeWebView2RuntimeInstaller.exe"
        Goto install_webview2
      !endif

      Goto webview2_done

      install_webview2:
        DetailPrint "$(installingWebview2)"
        ; $6 holds the path to the webview2 installer
        ExecWait '"$6" ${WEBVIEW2INSTALLERARGS} /install' $1
        ${If} $1 = 0
          DetailPrint "$(webview2InstallSuccess)"
        ${Else}
          DetailPrint "$(webview2InstallError)"
          Abort "$(webview2AbortError)"
        ${EndIf}
      webview2_done:
    ${EndIf}
  ${Else}
    !if "${MINIMUMWEBVIEW2VERSION}" != ""
      ${VersionCompare} "${MINIMUMWEBVIEW2VERSION}" "$4" $R0
      ${If} $R0 = 1
        update_webview:
          DetailPrint "$(installingWebview2)"
          ${If} ${RunningX64}
            ReadRegStr $R1 HKLM "SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate" "path"
          ${Else}
            ReadRegStr $R1 HKLM "SOFTWARE\Microsoft\EdgeUpdate" "path"
          ${EndIf}
          ; Ondura: not from HKCU, where the user's programs could name any
          ; program to be run as administrator.
          ${If} $R1 != ""
            ; Chromium updater docs: https://source.chromium.org/chromium/chromium/src/+/main:docs/updater/user_manual.md
            ; Modified from "HKEY_LOCAL_MACHINE\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\Microsoft EdgeWebView\ModifyPath"
            ExecWait `"$R1" /install appguid=${WEBVIEW2APPGUID}&needsadmin=true` $1
            ${If} $1 = 0
              DetailPrint "$(webview2InstallSuccess)"
            ${Else}
              MessageBox MB_ICONEXCLAMATION|MB_ABORTRETRYIGNORE "$(webview2InstallError)" IDIGNORE ignore IDRETRY update_webview
              Quit
              ignore:
            ${EndIf}
          ${EndIf}
      ${EndIf}
    !endif
  ${EndIf}
SectionEnd

Section Install
  SetOutPath $INSTDIR

  !ifmacrodef NSIS_HOOK_PREINSTALL
    !insertmacro NSIS_HOOK_PREINSTALL
  !endif

  ${If} ${Silent}
  ${AndIf} $UpdateMode = 1
    !insertmacro ONDURA_RELEASE_FILES 1
  ${Else}
    !insertmacro ONDURA_RELEASE_FILES 0
  ${EndIf}
  !insertmacro CheckIfAppIsRunning "$INSTDIR\${MAINBINARYNAME}.exe" "${PRODUCTNAME}"
  ; Every app process loads ondura_core.dll: this finds all of them.
  !insertmacro CheckIfAppIsRunning "$INSTDIR\ondura_core.dll" "${PRODUCTNAME}"

  ; Copy main executable
  File "${MAINBINARYSRCPATH}"

  ; The suite and its per-app programs, built next to ondura.exe by
  ; scripts/windows-binaries.ps1 (Tauri's beforeBundleCommand).
  ; Ondura Drive first: Windows may start its helper for previews again at any
  ; moment, which would hold the old program while the library is copied.
  !insertmacro ONDURA_BINARY "ondura-drive.exe"
  !insertmacro ONDURA_BINARY "ondura_core.dll"
  !insertmacro ONDURA_BINARY "ondura-mail.exe"
  !insertmacro ONDURA_BINARY "ondura-text.exe"
  !insertmacro ONDURA_BINARY "ondura-sheets.exe"
  !insertmacro ONDURA_BINARY "ondura-slides.exe"
  !insertmacro ONDURA_BINARY "ondura-pdf.exe"
  !insertmacro ONDURA_BINARY "ondura-notes.exe"
  !insertmacro ONDURA_BINARY "ondura-planner.exe"
  !insertmacro ONDURA_BINARY "ondura-diagram.exe"
  !insertmacro ONDURA_BINARY "ondura-forms.exe"
  !insertmacro ONDURA_BINARY "ondura-meet.exe"
  !insertmacro ONDURA_BINARY "ondura-sites.exe"
  !insertmacro ONDURA_BINARY "ondura-archive.exe"

  ; Copy resources
  {{#each resources_dirs}}
    CreateDirectory "$INSTDIR\\{{this}}"
  {{/each}}
  {{#each resources}}
    File /a "/oname={{this.[1]}}" "{{no-escape @key}}"
  {{/each}}

  ; Copy external binaries
  {{#each binaries}}
    File /a "/oname={{this}}" "{{no-escape @key}}"
  {{/each}}

  ; Create file associations
  {{#each file_associations as |association| ~}}
    {{#each association.ext as |ext| ~}}
       !insertmacro APP_ASSOCIATE "{{ext}}" "{{or association.name ext}}" "{{association-description association.description ext}}" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\",0" "Open with ${PRODUCTNAME}" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\""
    {{/each}}
  {{/each}}

  ; Register deep links
  {{#each deep_link_protocols as |protocol| ~}}
    WriteRegStr SHCTX "Software\Classes\\{{protocol}}" "URL Protocol" ""
    WriteRegStr SHCTX "Software\Classes\\{{protocol}}" "" "URL:${BUNDLEID} protocol"
    WriteRegStr SHCTX "Software\Classes\\{{protocol}}\DefaultIcon" "" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\",0"
    WriteRegStr SHCTX "Software\Classes\\{{protocol}}\shell\open\command" "" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\""
  {{/each}}

  ; Create uninstaller
  WriteUninstaller "$INSTDIR\uninstall.exe"

  ; Save $INSTDIR in registry for future installations
  WriteRegStr SHCTX "${MANUPRODUCTKEY}" "" $INSTDIR

  !if "${INSTALLMODE}" == "both"
    ; Save install mode to be selected by default for the next installation such as updating
    ; or when uninstalling
    WriteRegStr SHCTX "${UNINSTKEY}" $MultiUser.InstallMode 1
  !endif

  ; Remove old main binary if it doesn't match new main binary name
  ReadRegStr $OldMainBinaryName SHCTX "${UNINSTKEY}" "MainBinaryName"
  ${If} $OldMainBinaryName != ""
  ${AndIf} $OldMainBinaryName != "${MAINBINARYNAME}.exe"
    Delete "$INSTDIR\$OldMainBinaryName"
  ${EndIf}

  ; Save current MAINBINARYNAME for future updates
  WriteRegStr SHCTX "${UNINSTKEY}" "MainBinaryName" "${MAINBINARYNAME}.exe"

  ; Registry information for add/remove programs
  WriteRegStr SHCTX "${UNINSTKEY}" "DisplayName" "${PRODUCTNAME}"
  WriteRegStr SHCTX "${UNINSTKEY}" "DisplayIcon" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\""
  WriteRegStr SHCTX "${UNINSTKEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr SHCTX "${UNINSTKEY}" "Publisher" "${MANUFACTURER}"
  WriteRegStr SHCTX "${UNINSTKEY}" "InstallLocation" "$\"$INSTDIR$\""
  WriteRegStr SHCTX "${UNINSTKEY}" "UninstallString" "$\"$INSTDIR\uninstall.exe$\""
  WriteRegDWORD SHCTX "${UNINSTKEY}" "NoModify" "1"
  WriteRegDWORD SHCTX "${UNINSTKEY}" "NoRepair" "1"

  ${GetSize} "$INSTDIR" "/M=uninstall.exe /S=0K /G=0" $0 $1 $2
  IntOp $0 $0 + ${ESTIMATEDSIZE}
  IntFmt $0 "0x%08X" $0
  WriteRegDWORD SHCTX "${UNINSTKEY}" "EstimatedSize" "$0"

  !if "${HOMEPAGE}" != ""
    WriteRegStr SHCTX "${UNINSTKEY}" "URLInfoAbout" "${HOMEPAGE}"
    WriteRegStr SHCTX "${UNINSTKEY}" "URLUpdateInfo" "${HOMEPAGE}"
    WriteRegStr SHCTX "${UNINSTKEY}" "HelpLink" "${HOMEPAGE}"
  !endif

  ; Create start menu shortcut
  !insertmacro MUI_STARTMENU_WRITE_BEGIN Application
    Call CreateOrUpdateStartMenuShortcut
  !insertmacro MUI_STARTMENU_WRITE_END

  ; Create desktop shortcut for silent and passive installers
  ; because finish page will be skipped
  ; Ondura: only while desktop shortcuts are wanted, and never in an
  ; unattended update (OnduraDesktopKeep).
  ${If} $PassiveMode = 1
  ${OrIf} ${Silent}
    ${If} $OnduraDesktop == 1
      Call CreateOrUpdateDesktopShortcut
    ${EndIf}
  ${EndIf}

  !ifmacrodef NSIS_HOOK_POSTINSTALL
    !insertmacro NSIS_HOOK_POSTINSTALL
  !endif

  ; Auto close this page for passive mode
  ${If} $PassiveMode = 1
    SetAutoClose true
  ${EndIf}
SectionEnd

Function .onInstSuccess
  ; Check for `/R` flag only in silent and passive installers because
  ; GUI installer has a toggle for the user to (re)start the app
  ${If} $PassiveMode = 1
  ${OrIf} ${Silent}
    ${GetOptions} $CMDLINE "/R" $R0
    ${IfNot} ${Errors}
      ${GetOptions} $CMDLINE "/ARGS" $R0
      nsis_tauri_utils::RunAsUser "$INSTDIR\${MAINBINARYNAME}.exe" "$R0"
    ${EndIf}
  ${EndIf}
FunctionEnd

Function un.onInit
  !insertmacro SetContext

  !if "${INSTALLMODE}" == "both"
    !insertmacro MULTIUSER_UNINIT
  !endif

  !insertmacro MUI_UNGETLANGUAGE

  ${GetOptions} $CMDLINE "/P" $PassiveMode
  ${IfNot} ${Errors}
    StrCpy $PassiveMode 1
  ${EndIf}

  ${GetOptions} $CMDLINE "/UPDATE" $UpdateMode
  ${IfNot} ${Errors}
    StrCpy $UpdateMode 1
  ${EndIf}
FunctionEnd

Section Uninstall

  !ifmacrodef NSIS_HOOK_PREUNINSTALL
    !insertmacro NSIS_HOOK_PREUNINSTALL
  !endif

  !insertmacro ONDURA_RELEASE_FILES 0
  !insertmacro CheckIfAppIsRunning "$INSTDIR\${MAINBINARYNAME}.exe" "${PRODUCTNAME}"
  !insertmacro CheckIfAppIsRunning "$INSTDIR\ondura_core.dll" "${PRODUCTNAME}"

  ; Delete the app directory and its content from disk
  ; Copy main executable
  Delete "$INSTDIR\${MAINBINARYNAME}.exe"
  Delete "$INSTDIR\ondura_core.dll"
  Delete "$INSTDIR\ondura-mail.exe"
  Delete "$INSTDIR\ondura-text.exe"
  Delete "$INSTDIR\ondura-sheets.exe"
  Delete "$INSTDIR\ondura-slides.exe"
  Delete "$INSTDIR\ondura-pdf.exe"
  Delete "$INSTDIR\ondura-notes.exe"
  Delete "$INSTDIR\ondura-planner.exe"
  Delete "$INSTDIR\ondura-diagram.exe"
  Delete "$INSTDIR\ondura-forms.exe"
  Delete "$INSTDIR\ondura-meet.exe"
  Delete "$INSTDIR\ondura-drive.exe"
  Delete "$INSTDIR\ondura-sites.exe"
  Delete "$INSTDIR\ondura-archive.exe"

  ; Delete resources
  {{#each resources}}
    Delete "$INSTDIR\\{{this.[1]}}"
  {{/each}}

  ; Delete external binaries
  {{#each binaries}}
    Delete "$INSTDIR\\{{this}}"
  {{/each}}

  ; Delete app associations
  {{#each file_associations as |association| ~}}
    {{#each association.ext as |ext| ~}}
      !insertmacro APP_UNASSOCIATE "{{ext}}" "{{or association.name ext}}"
    {{/each}}
  {{/each}}

  ; Delete deep links
  {{#each deep_link_protocols as |protocol| ~}}
    ReadRegStr $R7 SHCTX "Software\Classes\\{{protocol}}\shell\open\command" ""
    ${If} $R7 == "$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\""
      DeleteRegKey SHCTX "Software\Classes\\{{protocol}}"
    ${EndIf}
  {{/each}}


  ; Delete uninstaller
  Delete "$INSTDIR\uninstall.exe"

  {{#each resources_ancestors}}
  RMDir /REBOOTOK "$INSTDIR\\{{this}}"
  {{/each}}
  RMDir "$INSTDIR"

  ; Remove shortcuts if not updating
  ${If} $UpdateMode <> 1
    !insertmacro DeleteAppUserModelId

    ; Remove start menu shortcut
    !insertmacro MUI_STARTMENU_GETFOLDER Application $AppStartMenuFolder
    !insertmacro IsShortcutTarget "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    Pop $0
    ${If} $0 = 1
      !insertmacro UnpinShortcut "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk"
      Delete "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk"
      RMDir "$SMPROGRAMS\$AppStartMenuFolder"
    ${EndIf}
    !insertmacro IsShortcutTarget "$SMPROGRAMS\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    Pop $0
    ${If} $0 = 1
      !insertmacro UnpinShortcut "$SMPROGRAMS\${PRODUCTNAME}.lnk"
      Delete "$SMPROGRAMS\${PRODUCTNAME}.lnk"
    ${EndIf}

    ; Remove desktop shortcuts
    !insertmacro IsShortcutTarget "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    Pop $0
    ${If} $0 = 1
      !insertmacro UnpinShortcut "$DESKTOP\${PRODUCTNAME}.lnk"
      Delete "$DESKTOP\${PRODUCTNAME}.lnk"
    ${EndIf}
  ${EndIf}

  ; Remove registry information for add/remove programs
  !if "${INSTALLMODE}" == "both"
    DeleteRegKey SHCTX "${UNINSTKEY}"
  !else if "${INSTALLMODE}" == "perMachine"
    DeleteRegKey HKLM "${UNINSTKEY}"
  !else
    DeleteRegKey HKCU "${UNINSTKEY}"
  !endif

  ; Removes the Autostart entry for ${PRODUCTNAME} from the HKCU Run key if it exists.
  ; This ensures the program does not launch automatically after uninstallation if it exists.
  ; If it doesn't exist, it does nothing.
  ; We do this when not updating (to preserve the registry value on updates)
  ${If} $UpdateMode <> 1
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${PRODUCTNAME}"
  ${EndIf}

  ; Delete app data if the checkbox is selected
  ; and if not updating
  ${If} $DeleteAppDataCheckboxState = 1
  ${AndIf} $UpdateMode <> 1
    ; Clear the install location $INSTDIR from registry
    DeleteRegKey SHCTX "${MANUPRODUCTKEY}"
    DeleteRegKey /ifempty SHCTX "${MANUKEY}"

    ; Clear the install language from registry
    DeleteRegValue HKCU "${MANUPRODUCTKEY}" "Installer Language"
    DeleteRegKey /ifempty HKCU "${MANUPRODUCTKEY}"
    DeleteRegKey /ifempty HKCU "${MANUKEY}"

    ; Ondura: deleted by the signed-in user, not by the administrator this runs
    ; as. RMDir /r goes through links, and in a user's own folder any program of
    ; theirs could have put one that leads to files only administrators may
    ; delete (rmdir of cmd removes the link itself). The user's own registry
    ; names the folders, so they are the right ones as well when somebody
    ; else's name and password were entered for the administrator rights.
    nsis_tauri_utils::RunAsUser "$SYSDIR\cmd.exe" `/d /c for %n in (APPDATA LOCALAPPDATA) do for /f "skip=2 tokens=2,*" %a in ('reg query "HKCU\Volatile Environment" /v %n') do rmdir /s /q "%b\${BUNDLEID}"`
  ${EndIf}

  !ifmacrodef NSIS_HOOK_POSTUNINSTALL
    !insertmacro NSIS_HOOK_POSTUNINSTALL
  !endif

  ; Auto close if passive mode or updating
  ${If} $PassiveMode = 1
  ${OrIf} $UpdateMode = 1
    SetAutoClose true
  ${EndIf}
SectionEnd

Function RestorePreviousInstallLocation
  ReadRegStr $4 SHCTX "${MANUPRODUCTKEY}" ""
  StrCmp $4 "" +2 0
    StrCpy $INSTDIR $4
FunctionEnd

Function Skip
  Abort
FunctionEnd

Function SkipIfPassive
  ${IfThen} $PassiveMode = 1  ${|} Abort ${|}
FunctionEnd
Function un.SkipIfPassive
  ${IfThen} $PassiveMode = 1  ${|} Abort ${|}
FunctionEnd

Function CreateOrUpdateStartMenuShortcut
  ; We used to use product name as MAINBINARYNAME
  ; migrate old shortcuts to target the new MAINBINARYNAME
  StrCpy $R0 0

  !insertmacro IsShortcutTarget "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk" "$INSTDIR\$OldMainBinaryName"
  Pop $0
  ${If} $0 = 1
    !insertmacro SetShortcutTarget "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    StrCpy $R0 1
  ${EndIf}

  !insertmacro IsShortcutTarget "$SMPROGRAMS\${PRODUCTNAME}.lnk" "$INSTDIR\$OldMainBinaryName"
  Pop $0
  ${If} $0 = 1
    !insertmacro SetShortcutTarget "$SMPROGRAMS\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    StrCpy $R0 1
  ${EndIf}

  ${If} $R0 = 1
    Return
  ${EndIf}

  ; Skip creating shortcut if in update mode or no shortcut mode
  ; but always create if migrating from wix
  ${If} $WixMode = 0
    ${If} $UpdateMode = 1
    ${OrIf} $NoShortcutMode = 1
      Return
    ${EndIf}
  ${EndIf}

  !if "${STARTMENUFOLDER}" != ""
    CreateDirectory "$SMPROGRAMS\$AppStartMenuFolder"
    CreateShortcut "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    !insertmacro SetLnkAppUserModelId "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk"
  !else
    CreateShortcut "$SMPROGRAMS\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    !insertmacro SetLnkAppUserModelId "$SMPROGRAMS\${PRODUCTNAME}.lnk"
  !endif
FunctionEnd

Function CreateOrUpdateDesktopShortcut
  ; We used to use product name as MAINBINARYNAME
  ; migrate old shortcuts to target the new MAINBINARYNAME
  !insertmacro IsShortcutTarget "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\$OldMainBinaryName"
  Pop $0
  ${If} $0 = 1
    !insertmacro SetShortcutTarget "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    Return
  ${EndIf}

  ; Skip creating shortcut if in update mode or no shortcut mode
  ; but always create if migrating from wix
  ${If} $WixMode = 0
    ${If} $UpdateMode = 1
    ${OrIf} $NoShortcutMode = 1
    ${OrIf} $OnduraDesktopKeep = 1
      Return
    ${EndIf}
  ${EndIf}

  CreateShortcut "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
  !insertmacro SetLnkAppUserModelId "$DESKTOP\${PRODUCTNAME}.lnk"
FunctionEnd
