; Inno Setup 6 installer script for PrintLab Studio (Creality & SolidCraft Edition)
; Legal compliance:
;   - Displays PolyForm Noncommercial License 1.0.0 (LICENSE.md) during installation
;   - Includes NOTICE.txt with both Required Notice lines from AFangTeam/PrintLab
;   - Bundles ZERO proprietary Creality Print / Bambu Studio binaries or manufacturer JSON profiles
;   - Per-user install (%LOCALAPPDATA%\Programs\PrintLab Studio) — no UAC elevation required
;   - Preserves user data (Project/, Runtime/config.json, Library/, Context/) across upgrades/updates

#ifndef MyAppVersion
  #define MyAppVersion "1.2.3"
#endif

#define MyAppName "PrintLab Studio"
#define MyAppPublisher "LampKeeper2026 (Community fork of AFangTeam/PrintLab)"
#define MyAppURL "https://github.com/LampKeeper2026/PrintLabFork-for-Creality"
#define MyAppExeName "PrintLab_Tray.vbs"

[Setup]
AppId={{9B7C4D82-6A1F-4B9E-8C2D-3E5F7A1B9C0D}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppVerName={#MyAppName} v{#MyAppVersion} (Creality & SolidCraft Edition)
AppPublisher={#MyAppPublisher}
AppPublisherURL={#MyAppURL}
AppSupportURL={#MyAppURL}/issues
AppUpdatesURL={#MyAppURL}/releases
DefaultDirName={localappdata}\Programs\{#MyAppName}
DefaultGroupName={#MyAppName}
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=dialog
LicenseFile=..\LICENSE.md
InfoAfterFile=..\NOTICE.txt
OutputDir=output
OutputBaseFilename=PrintLab-Creality-Edition-Setup-v{#MyAppVersion}
SetupIconFile=..\Harness\assets\printlab.ico
UninstallDisplayIcon={app}\Harness\assets\printlab.ico
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
CloseApplications=yes
RestartApplications=yes
UsePreviousAppDir=yes

[Languages]
Name: "japanese"; MessagesFile: "compiler:Languages\Japanese.isl"
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"; Flags: unchecked
Name: "autostart"; Description: "Windows 起動時にタスクトレイへ自動常駐"; GroupDescription: "起動オプション:"; Flags: unchecked

[Files]
; Core legal notices & documentation (REQUIRED by PolyForm Noncommercial 1.0.0)
Source: "..\LICENSE.md"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\NOTICE.txt"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\README.md"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\AGENTS.md"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\PrintLab_Tray.vbs"; DestDir: "{app}"; Flags: ignoreversion

; Python backend + Tray app + Icons + Prebuilt Web UI (NO node_modules, NO __pycache__, NO venv!)
Source: "..\Harness\*"; DestDir: "{app}\Harness"; Excludes: "*\__pycache__\*,*.pyc,*\node_modules\*,*\studio\src\*,native-toolchain.json,image3d-toolchain.json"; Flags: ignoreversion recursesubdirs createallsubdirs

; Setup / launcher scripts
Source: "..\scripts\*"; DestDir: "{app}\scripts"; Excludes: "*\__pycache__\*,*.pyc"; Flags: ignoreversion recursesubdirs createallsubdirs

; Empty project templates & docs & skills (never overwrite user Project/, Runtime/, Library/, Context/)
Source: "..\Templates\*"; DestDir: "{app}\Templates"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "..\docs\*"; DestDir: "{app}\docs"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "..\.agents\*"; DestDir: "{app}\.agents"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{autoprograms}\{#MyAppName}"; Filename: "{app}\PrintLab_Tray.vbs"; WorkingDir: "{app}"; IconFilename: "{app}\Harness\assets\printlab.ico"; Comment: "PrintLab Studio (Creality & SolidCraft Edition)"
Name: "{autodesktop}\{#MyAppName}"; Filename: "{app}\PrintLab_Tray.vbs"; WorkingDir: "{app}"; IconFilename: "{app}\Harness\assets\printlab.ico"; Tasks: desktopicon
Name: "{userstartup}\{#MyAppName}"; Filename: "{app}\PrintLab_Tray.vbs"; WorkingDir: "{app}"; IconFilename: "{app}\Harness\assets\printlab.ico"; Tasks: autostart

[Run]
; Bootstrap Python venv & permissive runtime packages (preserves existing Runtime\config.json and Project\)
Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\scripts\bootstrap_runtime.ps1"""; StatusMsg: "PrintLab ランタイム環境を準備しています…"; Flags: runhidden waituntilterminated
; Launch PrintLab Studio tray app after install/update
Filename: "wscript.exe"; Parameters: """{app}\PrintLab_Tray.vbs"""; Description: "{cm:LaunchProgram,{#StringChange(MyAppName, '&', '&&')}}"; Flags: nowait postinstall skipifsilent
; Auto-relaunch silently when triggered by the built-in auto-updater
Filename: "wscript.exe"; Parameters: """{app}\PrintLab_Tray.vbs"""; Flags: nowait runasoriginaluser; Check: WizardSilent

[UninstallRun]
Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -Command ""Get-CimInstance Win32_Process | Where-Object {{ $_.CommandLine -like '*{app}*' }} | ForEach-Object {{ Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }}"""; Flags: runhidden; RunOnceId: "StopPrintLab"

[UninstallDelete]
; Only remove generated runtime cache/logs on uninstall — keep user Project/ intact unless manually deleted
Type: filesandordirs; Name: "{app}\Runtime\logs"
Type: filesandordirs; Name: "{app}\Runtime\venv"
