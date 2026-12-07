@echo off
setlocal EnableExtensions EnableDelayedExpansion
title Central diag - consultar config do PC - %COMPUTERNAME%

rem ============================================================
rem  consultar-pc.bat
rem  Envia a configuracao deste PC para a ficha do equipamento na
rem  Central (botao "Consultar config do PC" na ficha mostra o codigo).
rem  So leitura, sem instalar nada e sem administrador.
rem  O .bat, o .ps1 e o diag-servidor.cfg ficam na MESMA pasta.
rem ============================================================

set "PS1=%~dp0consultar-pc.ps1"
if not exist "!PS1!" (
  echo.
  echo   ERRO: consultar-pc.ps1 nao encontrado ao lado deste arquivo.
  echo   Extraia o .zip inteiro antes de abrir.
  echo.
  pause
  exit /b 1
)
powershell -NoProfile -ExecutionPolicy Bypass -File "!PS1!" %*
echo.
pause
