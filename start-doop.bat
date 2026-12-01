@echo off
chcp 65001 >nul
title Doop Server (Port 4400)
cd /d "%~dp0"

echo ==================================================
echo   KHOI DONG DOOP SERVER + CLOUDFLARE TUNNEL DOC LAP
echo ==================================================
echo.

echo [1/3] Tat cac tien trinh cu
powershell -NoProfile -Command "Get-CimInstance Win32_Process -Filter \"Name='powershell.exe'\" | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -match 'server/index\.ts|cloudflared' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }; Get-NetTCPConnection -LocalPort 4400 -State Listen -ErrorAction SilentlyContinue | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue }; Get-Process -Name 'cloudflared' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue"
timeout /t 1 /nobreak >nul

echo [2/3] Bat Cloudflare Tunnel 
powershell -NoProfile -Command "$line = Get-Content '.env' | Where-Object { $_ -match '^CLOUDFLARE_TUNNEL_TOKEN=' } | Select-Object -First 1; if ($line) { $tok = ($line -replace '^CLOUDFLARE_TUNNEL_TOKEN=','').Trim(); Start-Process -FilePath 'C:\Users\gistr\.local\bin\cloudflared.exe' -ArgumentList 'tunnel','--no-autoupdate','run','--token',$tok; Write-Host '  -> Da mo cua so Cloudflare Tunnel doc lap.' } else { Write-Host '  -> LOI: Khong tim thay CLOUDFLARE_TUNNEL_TOKEN trong .env' }"

echo [3/3] Khoi dong Doop server 
echo   (Giu cua so nay mo; tat Antigravity thoai mai!)
echo.

:loop
node --env-file-if-exists=.env server/index.ts
echo.
echo [Doop] Server vua dung (ma %ERRORLEVEL%), tu khoi dong lai...
timeout /t 3 /nobreak >nul
goto loop
