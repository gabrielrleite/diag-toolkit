@echo off
rem Remove o coletor de impressoras da unidade (tarefa agendada e pasta). Precisa ser executado como administrador.
net session >nul 2>&1
if errorlevel 1 (
  echo   Execute como administrador.
  pause
  exit /b 1
)
schtasks /delete /f /tn "Central diag - coletor de impressoras" >nul 2>&1
cd /d "%ProgramData%"
rmdir /s /q "%ProgramData%\CentralDiag\coletor"
echo   Coletor removido.
pause
