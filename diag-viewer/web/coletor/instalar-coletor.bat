@echo off
setlocal
rem Instala o coletor de impressoras da unidade (Central diag): copia para C:\ProgramData\CentralDiag\coletor,
rem protege a pasta (so SYSTEM e administradores leem a chave) e cria a tarefa agendada (a cada 5 min, como SYSTEM).
rem Precisa ser executado como administrador. Nao altera nada alem disso.
net session >nul 2>&1
if errorlevel 1 (
  echo.
  echo   Execute como administrador: botao direito em instalar-coletor.bat ^> Executar como administrador.
  echo.
  pause
  exit /b 1
)
set "ORIGEM=%~dp0"
set "DESTINO=%ProgramData%\CentralDiag\coletor"
if not exist "%ORIGEM%coletor.cfg" (
  echo   coletor.cfg nao encontrado. Baixe o pacote da unidade na Central ^(Impressoras ^> Unidades^).
  pause
  exit /b 1
)
if not exist "%DESTINO%" mkdir "%DESTINO%"
copy /y "%ORIGEM%coletor-impressoras.ps1" "%DESTINO%\" >nul
copy /y "%ORIGEM%coletor.cfg" "%DESTINO%\" >nul
copy /y "%ORIGEM%desinstalar-coletor.bat" "%DESTINO%\" >nul
copy /y "%ORIGEM%LEIA-ME.txt" "%DESTINO%\" >nul
rem a pasta guarda a chave da unidade: so o sistema e os administradores
icacls "%DESTINO%" /inheritance:r /grant:r *S-1-5-18:(OI)(CI)F *S-1-5-32-544:(OI)(CI)F >nul
schtasks /create /f /tn "Central diag - coletor de impressoras" /sc minute /mo 5 /ru SYSTEM /rl HIGHEST ^
  /tr "powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File \"%DESTINO%\coletor-impressoras.ps1\"" >nul
if errorlevel 1 (
  echo   Nao foi possivel criar a tarefa agendada.
  pause
  exit /b 1
)
echo.
echo   Coletor instalado em %DESTINO%
echo   Tarefa: "Central diag - coletor de impressoras" ^(a cada 5 min^)
echo.
echo   Primeira leitura agora:
echo.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%DESTINO%\coletor-impressoras.ps1" -Teste
echo.
echo   Se a lista da Central veio com 0 impressoras, cadastre na Central os SELBs desta unidade
echo   ^(Cadastros ^> SELBs, campo Unidade^); o coletor recebe a lista sozinho na proxima leitura.
echo.
pause
