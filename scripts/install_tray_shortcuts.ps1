param(
    [switch]$AutoStart
)
$ErrorActionPreference = 'Stop'
$Root = Split-Path $PSScriptRoot -Parent
$PythonW = Join-Path $Root 'Runtime\venv\Scripts\pythonw.exe'
$Icon = Join-Path $Root 'Harness\assets\printlab.ico'

function New-PrintLabShortcut([string]$LnkPath) {
    $dir = Split-Path $LnkPath -Parent
    if (!(Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
    $ws = New-Object -ComObject WScript.Shell
    $sc = $ws.CreateShortcut($LnkPath)
    $sc.TargetPath = $PythonW
    $sc.Arguments = '-X utf8 Harness\tray_app.py'
    $sc.WorkingDirectory = $Root
    $sc.IconLocation = $Icon
    $sc.Description = 'PrintLab Studio (Creality Hi & SolidCraft)'
    $sc.Save()
    Write-Output "Created shortcut: $LnkPath"
}

$StartMenuLnk = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\PrintLab Studio.lnk'
New-PrintLabShortcut $StartMenuLnk

$LocalLnk = Join-Path $Root 'PrintLab Studio.lnk'
New-PrintLabShortcut $LocalLnk

if ($AutoStart) {
    $StartupLnk = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Startup\PrintLab Studio.lnk'
    New-PrintLabShortcut $StartupLnk
}
