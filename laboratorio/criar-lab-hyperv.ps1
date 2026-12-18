<#
  Laboratório da varredura de rede no Hyper-V (Windows 10/11 Pro). Veja docs/LABORATORIO-REDE.md.
  Cria, sem tocar na rede do PC:
    - switches PRIVADOS "lab-lan0" (192.168.0.x) e "lab-lan13" (192.168.13.x): só as VMs se falam por eles;
    - VM "lab-sophos": port1 lab-lan0, port2 lab-lan13, port3 "Default Switch" (internet com NAT do Windows,
      só para o registro do Sophos e para as VMs Ubuntu baixarem pacotes passando por ele);
    - VMs "lab-servidor" (lab-lan0) e "lab-dispositivos" (lab-lan13), Ubuntu Server.
  As VMs ficam limitadas (CPU com teto e memória fixa) para o PC continuar livre, e começam desligadas:
  o script só liga quando você pedir (-Ligar). Rodar como administrador:
    powershell -ExecutionPolicy Bypass -File .\criar-lab-hyperv.ps1 -SophosIso C:\Laboratorio\sophos.iso -UbuntuIso C:\Laboratorio\ubuntu-24.04-live-server-amd64.iso
  Pode rodar de novo: o que já existe é mantido. -Remover apaga VMs, discos e switches do laboratório.
#>
param(
  [string]$Pasta = 'C:\Laboratorio',
  [string]$SophosIso = '',
  [string]$UbuntuIso = '',
  [switch]$Ligar,
  [switch]$Remover
)
$ErrorActionPreference = 'Stop'
function Msg($t) { Write-Host "[lab] $t" }

$adm = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $adm) { throw 'Rode como administrador (PowerShell > Executar como administrador).' }

# Hyper-V ligado? (ligar pede reinício)
$hv = Get-WindowsOptionalFeature -Online -FeatureName Microsoft-Hyper-V-All
if ($hv.State -ne 'Enabled') {
  Msg 'Hyper-V desligado: ligando (o Windows vai pedir para reiniciar; depois rode este script de novo).'
  Enable-WindowsOptionalFeature -Online -FeatureName Microsoft-Hyper-V-All -All -NoRestart | Out-Null
  return
}
$cpu = Get-CimInstance Win32_Processor | Select-Object -First 1
if (-not $cpu.VirtualizationFirmwareEnabled -and -not (Get-Command Get-VM -ErrorAction SilentlyContinue)) {
  throw 'Virtualização desligada no BIOS: ligue o "SVM Mode" (AMD-V) e tente de novo.'
}

$vms = @(
  @{ Nome = 'lab-sophos';       Cpu = 2; Mem = 4GB; Disco = 40GB; Gen = 1; Redes = @('lab-lan0', 'lab-lan13', 'Default Switch'); Iso = $SophosIso },
  @{ Nome = 'lab-servidor';     Cpu = 2; Mem = 2GB; Disco = 20GB; Gen = 2; Redes = @('lab-lan0');  Iso = $UbuntuIso },
  @{ Nome = 'lab-dispositivos'; Cpu = 1; Mem = 1GB; Disco = 10GB; Gen = 2; Redes = @('lab-lan13'); Iso = $UbuntuIso }
)

if ($Remover) {
  foreach ($v in $vms) {
    if (Get-VM -Name $v.Nome -ErrorAction SilentlyContinue) { Stop-VM -Name $v.Nome -TurnOff -Force -ErrorAction SilentlyContinue; Remove-VM -Name $v.Nome -Force; Msg "VM $($v.Nome) removida" }
    $vhd = Join-Path $Pasta "$($v.Nome).vhdx"; if (Test-Path $vhd) { Remove-Item $vhd -Force }
  }
  foreach ($s in 'lab-lan0', 'lab-lan13') { if (Get-VMSwitch -Name $s -ErrorAction SilentlyContinue) { Remove-VMSwitch -Name $s -Force; Msg "switch $s removido" } }
  return
}

New-Item -ItemType Directory -Force -Path $Pasta | Out-Null
foreach ($s in 'lab-lan0', 'lab-lan13') {
  if (-not (Get-VMSwitch -Name $s -ErrorAction SilentlyContinue)) { New-VMSwitch -Name $s -SwitchType Private | Out-Null; Msg "switch privado $s criado" }
}
if (-not (Get-VMSwitch -Name 'Default Switch' -ErrorAction SilentlyContinue)) { throw 'Não achei o "Default Switch" do Hyper-V (internet das VMs).' }

foreach ($v in $vms) {
  if (Get-VM -Name $v.Nome -ErrorAction SilentlyContinue) { Msg "$($v.Nome) já existe (mantida)"; continue }
  $vhd = Join-Path $Pasta "$($v.Nome).vhdx"
  New-VM -Name $v.Nome -Generation $v.Gen -MemoryStartupBytes $v.Mem -NewVHDPath $vhd -NewVHDSizeBytes $v.Disco -SwitchName $v.Redes[0] | Out-Null
  Set-VMMemory -VMName $v.Nome -DynamicMemoryEnabled $false
  # teto de 50% de cada núcleo virtual: o PC continua livre mesmo com a VM ocupada
  Set-VMProcessor -VMName $v.Nome -Count $v.Cpu -Maximum 50
  Set-VM -Name $v.Nome -AutomaticStartAction Nothing -AutomaticStopAction ShutDown -CheckpointType Standard
  Get-VMNetworkAdapter -VMName $v.Nome | Rename-VMNetworkAdapter -NewName "port1-$($v.Redes[0])"
  for ($i = 1; $i -lt $v.Redes.Count; $i++) { Add-VMNetworkAdapter -VMName $v.Nome -SwitchName $v.Redes[$i] -Name "port$($i + 1)-$($v.Redes[$i])" }
  # o simulador e a varredura usam vários MACs/IPs na mesma placa
  Get-VMNetworkAdapter -VMName $v.Nome | Set-VMNetworkAdapter -MacAddressSpoofing On
  if ($v.Gen -eq 2) { Set-VMFirmware -VMName $v.Nome -SecureBootTemplate MicrosoftUEFICertificateAuthority }
  if ($v.Iso) {
    if (-not (Test-Path $v.Iso)) { throw "ISO não encontrada: $($v.Iso)" }
    if ($v.Gen -eq 2) { Add-VMDvdDrive -VMName $v.Nome -Path $v.Iso; Set-VMFirmware -VMName $v.Nome -FirstBootDevice (Get-VMDvdDrive -VMName $v.Nome) }
    else { Set-VMDvdDrive -VMName $v.Nome -ControllerNumber 1 -ControllerLocation 0 -Path $v.Iso }
  }
  Msg "VM $($v.Nome): $($v.Cpu) vCPU (teto 50%), $([int]($v.Mem / 1GB)) GB, disco $([int]($v.Disco / 1GB)) GB, redes $($v.Redes -join ', ')"
}

if ($Ligar) { foreach ($v in $vms) { if ((Get-VM -Name $v.Nome).State -ne 'Running') { Start-VM -Name $v.Nome; Msg "$($v.Nome) ligada (sem janela; console: vmconnect localhost $($v.Nome))" } } }
Get-VM -Name ($vms | ForEach-Object { $_.Nome }) | Format-Table Name, State, CPUUsage, MemoryAssigned -AutoSize
