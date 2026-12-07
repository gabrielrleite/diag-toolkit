<#
  consultar-pc.ps1 - Central diag
  Le a configuracao deste PC (processador, memoria, discos, video, monitores, placas de rede,
  Windows, Office e antivirus) e envia para a ficha do equipamento na Central.
  So leitura: nao instala nada e nao precisa de administrador.

  Uso: consultar-pc.bat (pede o codigo mostrado na ficha, botao "Consultar config do PC")
       powershell -NoProfile -ExecutionPolicy Bypass -File consultar-pc.ps1 -Codigo ABCDE-FGHJK [-Servidor http://...]
  O servidor e o codigo podem vir do diag-servidor.cfg ao lado (SERVIDOR=..., CODIGO=...).
#>
param([string]$Servidor = '', [string]$Codigo = '')
$ErrorActionPreference = 'SilentlyContinue'; $ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor 3072

$cfgArq = Join-Path $PSScriptRoot 'diag-servidor.cfg'
if (Test-Path $cfgArq) {
  foreach ($l in Get-Content $cfgArq) {
    if ($l -match '^\s*SERVIDOR\s*=\s*(.+?)\s*$' -and -not $Servidor) { $Servidor = $Matches[1] }
    if ($l -match '^\s*CODIGO\s*=\s*(.+?)\s*$' -and -not $Codigo) { $Codigo = $Matches[1] }
  }
}
if (-not $Servidor) { Write-Host '  ERRO: servidor nao configurado (diag-servidor.cfg ou -Servidor).' -ForegroundColor Red; exit 1 }
if (-not $Codigo) {
  Write-Host ''
  Write-Host '  Abra a ficha do equipamento na Central, clique em "Consultar config do PC"'
  $Codigo = Read-Host '  e digite o codigo mostrado'
}
$Codigo = ($Codigo -replace '[^A-Za-z0-9]', '').ToUpper()
if ($Codigo.Length -ne 10) { Write-Host '  ERRO: o codigo tem 10 letras/numeros (ex.: ABCDE-FGHJK).' -ForegroundColor Red; exit 1 }
$url = $Servidor.TrimEnd('/') + '/pc/' + $Codigo

Write-Host ''; Write-Host '  Consultando a configuracao deste PC...' -ForegroundColor Cyan
$cs = Get-CimInstance Win32_ComputerSystem; $bios = Get-CimInstance Win32_BIOS; $os = Get-CimInstance Win32_OperatingSystem
$csp = Get-CimInstance Win32_ComputerSystemProduct; $enc = Get-CimInstance Win32_SystemEnclosure | Select-Object -First 1
$cpu = Get-CimInstance Win32_Processor | Select-Object -First 1
$d = [ordered]@{ versao = 1; origem = 'consulta'; computador = $env:COMPUTERNAME; fabricante = "$($cs.Manufacturer)"; modelo = "$($cs.Model)"
  modeloVersao = "$($csp.Version)"; serie = "$($bios.SerialNumber)"; chassi = @($enc.ChassisTypes); usuario = "$($cs.UserName)"
  noDominio = [bool]$cs.PartOfDomain; dominio = "$($cs.Domain)"; sistema = "$($os.Caption)"; build = "$($os.Version)"
  edicao = "$((Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion').DisplayVersion)"; cpu = "$($cpu.Name)" }
$d.memoria = @(Get-CimInstance Win32_PhysicalMemory | ForEach-Object { [ordered]@{ slot = "$($_.DeviceLocator)"; gb = [math]::Round($_.Capacity / 1GB, 1)
  mhz = $(if ($_.ConfiguredClockSpeed) { $_.ConfiguredClockSpeed } else { $_.Speed }); smbios = $_.SMBIOSMemoryType; fabricante = "$($_.Manufacturer)".Trim(); modelo = "$($_.PartNumber)".Trim() } })
$d.discos = @(Get-PhysicalDisk | Where-Object { "$($_.BusType)" -ne 'USB' } | ForEach-Object { [ordered]@{ nome = "$($_.FriendlyName)"; tipo = "$($_.MediaType)"
  barramento = "$($_.BusType)"; gb = [math]::Round($_.Size / 1GB, 1); serial = "$($_.SerialNumber)".Trim(); saude = "$($_.HealthStatus)" } })
if (-not $d.discos.Count) { $d.discos = @(Get-CimInstance Win32_DiskDrive | Where-Object { $_.InterfaceType -ne 'USB' -and $_.Size -gt 0 } | ForEach-Object {
  [ordered]@{ nome = "$($_.Model)"; tipo = ''; barramento = "$($_.InterfaceType)"; gb = [math]::Round($_.Size / 1GB, 1); serial = "$($_.SerialNumber)".Trim() } }) }
$d.video = @(Get-CimInstance Win32_VideoController | ForEach-Object { [ordered]@{ nome = "$($_.Name)"; ramMb = [math]::Round($_.AdapterRAM / 1MB) } })
$dec = { param($a) if ($a) { (-join ($a | Where-Object { $_ } | ForEach-Object { [char]$_ })).Trim() } }
$d.monitores = @(Get-CimInstance -Namespace root\wmi -ClassName WmiMonitorID | ForEach-Object { [ordered]@{ fabricante = & $dec $_.ManufacturerName; modelo = & $dec $_.UserFriendlyName; serial = & $dec $_.SerialNumberID } })
$d.rede = @(Get-NetAdapter -Physical | ForEach-Object { $c = Get-NetIPConfiguration -InterfaceIndex $_.ifIndex
  [ordered]@{ nome = "$($_.Name)"; descricao = "$($_.InterfaceDescription)"; mac = "$($_.MacAddress)"; status = "$($_.Status)"; midia = "$($_.PhysicalMediaType)"
    ip = (@($c.IPv4Address.IPAddress) -join ', '); dhcp = "$((Get-NetIPInterface -InterfaceIndex $_.ifIndex -AddressFamily IPv4).Dhcp)" } })
$lic = Get-CimInstance SoftwareLicensingProduct -Filter "ApplicationID='55c92734-d682-4d71-983e-d6ec3f16059f' AND PartialProductKey IS NOT NULL" | Select-Object -First 1
if ($lic) { $d.ativacao = [ordered]@{ ativado = ($lic.LicenseStatus -eq 1); canal = "$($lic.ProductKeyChannel)" } }
$d.antivirus = @(Get-CimInstance -Namespace root\SecurityCenter2 -ClassName AntiVirusProduct | ForEach-Object { "$($_.displayName)" } | Select-Object -Unique)
$chaves = 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*', 'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*'
$d.programas = @(Get-ItemProperty $chaves | Where-Object { $_.DisplayName -match '^(Microsoft (365|Office)|LibreOffice|WPS Office|OnlyOffice)' } | ForEach-Object { "$($_.DisplayName)" } | Select-Object -Unique)
$corpo = [Text.Encoding]::UTF8.GetBytes(($d | ConvertTo-Json -Depth 5 -Compress))
try {
  $r = Invoke-RestMethod -Uri $url -Method Post -Body $corpo -ContentType 'application/json; charset=utf-8' -ErrorAction Stop
  Write-Host ''; Write-Host ('  ' + $r.mensagem) -ForegroundColor Green
  exit 0
} catch {
  $m = $_.Exception.Message; try { $m = ($_.ErrorDetails.Message | ConvertFrom-Json).erro } catch { }
  Write-Host ''; Write-Host ('  ERRO: ' + $m) -ForegroundColor Red
  exit 2
}
