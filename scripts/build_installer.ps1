param(
    [string]$Version = ''
)
$ErrorActionPreference = 'Stop'
$Root = Split-Path $PSScriptRoot -Parent

if (!$Version) {
    $Version = (Get-Content -LiteralPath (Join-Path $Root 'Harness\studio\package.json') -Raw -Encoding UTF8 | ConvertFrom-Json).version
}
Write-Host "Building PrintLab Studio Windows Installer v$Version ..."

# 1. Verify Inno Setup 6 ISCC.exe
$ISCC = @(
    "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe",
    "$env:ProgramFiles\Inno Setup 6\ISCC.exe",
    "$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe"
) | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1

if (!$ISCC) {
    throw 'Inno Setup 6 (ISCC.exe) not found. Install Inno Setup 6 from https://jrsoftware.org/isinfo.php'
}

# 2. Build fresh frontend dist/ bundle (so users do NOT need Node.js installed)
$Studio = Join-Path $Root 'Harness\studio'
$Dist = Join-Path $Studio 'dist'
if (Test-Path -LiteralPath $Dist) { Remove-Item -LiteralPath $Dist -Recurse -Force }
Set-Location -LiteralPath $Studio
node -e "import('vite').then(({build})=>build({build:{emptyOutDir:false}}))"
if ($LASTEXITCODE -ne 0 -or !(Test-Path -LiteralPath (Join-Path $Dist 'index.html'))) {
    throw 'Vite production build failed.'
}

# 3. Compile Inno Setup installer
Set-Location -LiteralPath $Root
$Iss = Join-Path $Root 'installer\PrintLab.iss'
& $ISCC "/DMyAppVersion=$Version" $Iss
if ($LASTEXITCODE -ne 0) {
    throw "Inno Setup compile failed (exit $LASTEXITCODE)"
}

# 4. Generate SHA256SUMS.txt (required by the built-in auto-updater!)
$OutDir = Join-Path $Root 'installer\output'
$Exe = Join-Path $OutDir "PrintLab-Creality-Edition-Setup-v$Version.exe"
if (!(Test-Path -LiteralPath $Exe)) {
    throw "Expected installer not found: $Exe"
}
$Hash = (Get-FileHash -LiteralPath $Exe -Algorithm SHA256).Hash.ToLower()
$Sums = Join-Path $OutDir 'SHA256SUMS.txt'
"$Hash  $(Split-Path $Exe -Leaf)" | Set-Content -LiteralPath $Sums -Encoding ASCII
$SizeMB = [Math]::Round((Get-Item -LiteralPath $Exe).Length / 1MB, 2)
Write-Host "OK: $Exe ($SizeMB MB)"
Write-Host "SHA-256: $Hash"
Write-Host "Checksums written to: $Sums"
