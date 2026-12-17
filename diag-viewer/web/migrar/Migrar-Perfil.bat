@echo off
REM Abre o Migrar-Perfil (pede elevacao sozinho)
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0Migrar-Perfil.ps1"
