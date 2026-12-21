# Run from repo root: powershell -ExecutionPolicy Bypass -File .\scripts\setup-windows.ps1
$ErrorActionPreference = 'Stop'
Set-Location (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
if (Get-Command py -ErrorAction SilentlyContinue) {
    $python = 'py'
    & py -3.12 --version 2>$null
    if ($LASTEXITCODE -eq 0) { $version = '-3.12' }
    else { $version = '-3' }
} elseif (Get-Command python -ErrorAction SilentlyContinue) {
    $python = 'python'; $version = ''
} else { throw 'Install Python 3.11 or newer before running this script' }
if (Test-Path '.venv') { Remove-Item '.venv' -Recurse -Force }
if ($version) { & $python $version -m venv .venv }
else { & $python -m venv .venv }
if ($LASTEXITCODE -ne 0) { throw 'Unable to create a virtual environment' }
$venvPython = '.\.venv\Scripts\python.exe'
& $venvPython -m pip install --upgrade pip
if ($LASTEXITCODE -ne 0) { throw 'pip setup failed' }
& $venvPython -m pip install -r Backend/requirements-dev.txt
if ($LASTEXITCODE -ne 0) { throw 'Dependency installation failed' }
& $venvPython -m pytest Backend/tests -q
if ($LASTEXITCODE -ne 0) { throw 'Tests failed' }
Write-Host 'Ready! Set GEMINI_API_KEY in .env and start server with:'
Write-Host '.\.venv\Scripts\python.exe -m uvicorn main:app --app-dir Backend --reload --port 8080'
