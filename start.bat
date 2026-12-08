@echo off
setlocal
pushd "%~dp0" || exit /b 1
set "PYTHON=python"
where py >nul 2>&1
if not errorlevel 1 (
    py -3.12 -c "import uvicorn, backend.app" >nul 2>&1
    if not errorlevel 1 set "PYTHON=py -3.12"
)
%PYTHON% -c "import uvicorn, backend.app"
if errorlevel 1 (
    echo Install dependencies with: python -m pip install -r requirements.txt
    pause
    exit /b 1
)
if "%PORT%"=="" set "PORT=18765"
start "" /b powershell -NoProfile -Command "for ($i=0; $i -lt 30; $i++) { try { $r = Invoke-WebRequest -UseBasicParsing -TimeoutSec 1 http://127.0.0.1:%PORT%/api/metadata; if ($r.StatusCode -eq 200 -and $r.Content -match 'default_disposition') { Start-Process 'http://127.0.0.1:%PORT%/'; break } } catch {}; Start-Sleep -Milliseconds 500 }"
%PYTHON% -m uvicorn backend.app:app --host 127.0.0.1 --port %PORT%
set "EXIT_CODE=%ERRORLEVEL%"
if not "%EXIT_CODE%"=="0" pause
popd
exit /b %EXIT_CODE%
