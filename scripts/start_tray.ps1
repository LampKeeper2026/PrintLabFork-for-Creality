param(
    [int]$Port = 0,
    [switch]$Open,
    [switch]$Foreground
)
$ErrorActionPreference = 'Stop'
$Root = Split-Path $PSScriptRoot -Parent
$PythonW = Join-Path $Root 'Runtime\venv\Scripts\pythonw.exe'
if (!(Test-Path -LiteralPath $PythonW)) {
    throw "Runtime/venv pythonw.exe not found: $PythonW"
}
$argList = @('-X', 'utf8', 'Harness\tray_app.py')
if ($Port -gt 0) { $argList += '--port'; $argList += "$Port" }
if ($Open) { $argList += '--open' }
if ($Foreground) {
    Start-Process -FilePath $PythonW -ArgumentList $argList -WorkingDirectory $Root -Wait
    exit 0
}
Start-Process -FilePath $PythonW -ArgumentList $argList -WorkingDirectory $Root
