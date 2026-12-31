# First-time / upgrade Python runtime bootstrapper for PrintLab Studio (Windows).
# Creates Runtime\venv and installs permissive-licensed dependencies without bundling third-party binaries.
# Preserves Project/, Runtime/config.json, Library/, and Context/ across updates.
$ErrorActionPreference = 'Stop'
$env:PYTHONUTF8 = '1'
$Root = Split-Path $PSScriptRoot -Parent
Set-Location -LiteralPath $Root

function Find-Python311 {
    foreach ($candidate in @('py', 'python')) {
        $cmd = Get-Command $candidate -ErrorAction SilentlyContinue
        if ($cmd) {
            try {
                $verArgs = if ($candidate -eq 'py') { @('-3', '-c', 'import sys; print(f"{sys.version_info[0]}.{sys.version_info[1]}")') } else { @('-c', 'import sys; print(f"{sys.version_info[0]}.{sys.version_info[1]}")') }
                $ver = & $cmd.Source @verArgs 2>$null
                if ($ver -match '^(\d+)\.(\d+)$') {
                    if ([int]$Matches[1] -gt 3 -or ([int]$Matches[1] -eq 3 -and [int]$Matches[2] -ge 11)) {
                        $exeArgs = if ($candidate -eq 'py') { @('-3', '-c', 'import sys; print(sys.executable)') } else { @('-c', 'import sys; print(sys.executable)') }
                        return (& $cmd.Source @exeArgs).Trim()
                    }
                }
            } catch {}
        }
    }
    return $null
}

$VenvPy = Join-Path $Root 'Runtime\venv\Scripts\python.exe'
if (!(Test-Path -LiteralPath $VenvPy)) {
    $SysPy = Find-Python311
    if (!$SysPy) {
        Write-Host 'Python 3.11+ was not found. Please install Python 3.11+ from https://www.python.org/downloads/ and re-run PrintLab setup.' -ForegroundColor Yellow
        exit 1
    }
    New-Item -ItemType Directory -Path (Join-Path $Root 'Runtime') -Force | Out-Null
    Write-Host "Creating Python virtual environment using $SysPy ..."
    & $SysPy -m venv (Join-Path $Root 'Runtime\venv')
}

$LockFile = Join-Path $Root 'scripts\requirements.lock'
if (Test-Path -LiteralPath $LockFile) {
    Write-Host 'Installing verified Python runtime dependencies...'
    & $VenvPy -m pip install --upgrade pip --quiet
    & $VenvPy -m pip install --require-hashes -r $LockFile --quiet
} else {
    & $VenvPy -m pip install -e (Join-Path $Root 'Harness') --quiet
}
& $VenvPy -m pip install --no-deps -e (Join-Path $Root 'Harness') --quiet

# Initialize workspace cleanly without overwriting user config/projects
$InitScript = Join-Path $Root 'scripts\init_workspace.py'
if (Test-Path -LiteralPath $InitScript) {
    & $VenvPy -X utf8 $InitScript
}

# Set sensible defaults for first-time Creality & Japanese UI installation (never overwrites existing config!)
$CfgPath = Join-Path $Root 'Runtime\config.json'
& $VenvPy -X utf8 -c "
import json
from pathlib import Path
p = Path(r'$CfgPath')
p.parent.mkdir(parents=True, exist_ok=True)
cfg = json.loads(p.read_text(encoding='utf-8')) if p.is_file() else {}
cfg.setdefault('printer_backend', 'creality_hi')
cfg.setdefault('creality_filaments_enabled', True)
cfg.setdefault('creality_printer_model', 'Creality Hi')
cfg.setdefault('ui_language', 'ja-JP')
p.write_text(json.dumps(cfg, ensure_ascii=False, indent=2), encoding='utf-8')
"
Write-Host 'PrintLab Studio runtime setup complete.'
