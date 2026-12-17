<#
  Coletor de impressoras da unidade - Central diag
  Roda num PC da unidade que fica ligado (tarefa agendada, a cada 5 min; le no intervalo que a Central mandar).
  Le SO as impressoras que a Central cadastrou para esta unidade (nunca varre a rede, nunca acessa PCs):
    - ping (e, se falhar, as portas de impressao 9100/631/515): ligada ou fora do ar;
    - SNMP (Printer MIB): niveis de tinta/toner/caixa, modelo, serie, contador de paginas e erros/alertas
      (atolamento, sem papel, tampa aberta...: o que o painel mostra).
  Envia o resultado cifrado (AES-256 + HMAC, a chave da unidade esta no coletor.cfg) direto para a Central, se o PC
  alcancar o servidor; senao, pela caixa postal (ntfy). Sem internet, guarda na fila e manda depois.
  A interpretacao dos valores (cores, %, contador) e feita na Central.

  Uso:  powershell -NoProfile -ExecutionPolicy Bypass -File coletor-impressoras.ps1 [-Teste]
        -Teste: roda agora (sem esperar o intervalo) e mostra o que leu e para onde enviou.
  Arquivos (na mesma pasta): coletor.cfg (ID, CHAVE, TOPICO, CAIXA, SERVIDOR), coletor-estado.json (lista de
  impressoras recebida da Central, fila, ultima execucao), coletor.log.
#>
param([switch]$Teste)
$ErrorActionPreference = 'Stop'
$VERSAO = '1.1'
$dir = $PSScriptRoot
$arqCfg = Join-Path $dir 'coletor.cfg'; $arqEstado = Join-Path $dir 'coletor-estado.json'; $arqLog = Join-Path $dir 'coletor.log'
try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch { }

function Log([string]$m) {
  $l = "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')  $m"
  if ($Teste) { Write-Host $l }
  try {
    $ant = @(); if (Test-Path $arqLog) { $ant = @(Get-Content $arqLog -Encoding UTF8 | Select-Object -Last 400) }
    Set-Content -Path $arqLog -Value (@($ant) + $l) -Encoding UTF8
  } catch { }
}

# ---------------------------------------------------------------- configuracao
$cfg = @{}
foreach ($l in (Get-Content $arqCfg -Encoding UTF8)) { if ($l -match '^\s*([A-Z_]+)\s*=\s*(.*?)\s*$') { $cfg[$Matches[1]] = $Matches[2] } }
foreach ($k in 'ID', 'CHAVE', 'TOPICO', 'CAIXA') { if (-not $cfg[$k]) { throw "coletor.cfg sem $k" } }
$ID = $cfg.ID; $CAIXA = $cfg.CAIXA.TrimEnd('/'); $SERVIDOR = "$($cfg.SERVIDOR)".TrimEnd('/')
$SNMP_PORTA = 161; if ($cfg.SNMP_PORTA) { $SNMP_PORTA = [int]$cfg.SNMP_PORTA }
$estado = @{ impressoras = @(); intervaloMin = 15; ultima = ''; fila = @(); cfgT = '' }
if (Test-Path $arqEstado) {
  try { $e = Get-Content $arqEstado -Raw -Encoding UTF8 | ConvertFrom-Json; foreach ($p in $e.PSObject.Properties) { $estado[$p.Name] = $p.Value } } catch { Log "estado ilegivel, comecando de novo: $($_.Exception.Message)" }
}
function SalvarEstado { ($estado | ConvertTo-Json -Depth 6 -Compress) | Set-Content -Path $arqEstado -Encoding UTF8 }

# ---------------------------------------------------------------- envelope cifrado (igual ao coletor-cifra.js da Central)
$chave = [Convert]::FromBase64String($cfg.CHAVE)
function Hmac([byte[]]$k, [byte[]]$d) { $h = New-Object Security.Cryptography.HMACSHA256 -ArgumentList (, $k); try { , $h.ComputeHash($d) } finally { $h.Dispose() } }
$u8 = New-Object Text.UTF8Encoding $false
$kCifra = Hmac $chave $u8.GetBytes('cifra'); $kAuth = Hmac $chave $u8.GetBytes('autentica')
function Fechar($obj) {
  $b = $u8.GetBytes(($obj | ConvertTo-Json -Depth 10 -Compress))
  $ms = New-Object IO.MemoryStream; $gz = New-Object IO.Compression.GZipStream($ms, [IO.Compression.CompressionMode]::Compress)
  $gz.Write($b, 0, $b.Length); $gz.Close(); $z = $ms.ToArray()
  $aes = [Security.Cryptography.Aes]::Create(); $aes.Mode = 'CBC'; $aes.Padding = 'PKCS7'; $aes.Key = $kCifra; $aes.GenerateIV()
  $ct = $aes.CreateEncryptor().TransformFinalBlock($z, 0, $z.Length)
  $ivB = [Convert]::ToBase64String($aes.IV); $dB = [Convert]::ToBase64String($ct); $aes.Dispose()
  $mac = [Convert]::ToBase64String((Hmac $kAuth $u8.GetBytes("cd1|$ID|$ivB|$dB")))
  "cd1.$ID.$ivB.$dB.$mac"
}
function Abrir([string]$env) {
  $p = $env.Trim().Split('.')
  if ($p.Length -ne 5 -or $p[0] -ne 'cd1' -or $p[1] -ne $ID) { throw 'envelope de outra unidade ou invalido' }
  $esp = Hmac $kAuth $u8.GetBytes("cd1|$ID|$($p[2])|$($p[3])"); $mac = [Convert]::FromBase64String($p[4])
  $dif = $mac.Length -bxor $esp.Length; for ($i = 0; $i -lt [Math]::Min($mac.Length, $esp.Length); $i++) { $dif = $dif -bor ($mac[$i] -bxor $esp[$i]) }
  if ($dif -ne 0) { throw 'assinatura do envelope nao confere' }
  $aes = [Security.Cryptography.Aes]::Create(); $aes.Mode = 'CBC'; $aes.Padding = 'PKCS7'; $aes.Key = $kCifra; $aes.IV = [Convert]::FromBase64String($p[2])
  $ct = [Convert]::FromBase64String($p[3]); $z = $aes.CreateDecryptor().TransformFinalBlock($ct, 0, $ct.Length); $aes.Dispose()
  $gz = New-Object IO.Compression.GZipStream((New-Object IO.MemoryStream (, $z)), [IO.Compression.CompressionMode]::Decompress)
  $sr = New-Object IO.StreamReader($gz, $u8); try { $sr.ReadToEnd() | ConvertFrom-Json } finally { $sr.Dispose() }
}
function Nonce { $b = New-Object byte[] 12; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); -join ($b | ForEach-Object { $_.ToString('x2') }) }
function Agora { (Get-Date).ToUniversalTime().ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'") }
# corpo da resposta como texto UTF-8 (no PowerShell 5.1, Content pode vir em bytes conforme o tipo)
function Corpo($r) { $u8.GetString($r.RawContentStream.ToArray()) }

# ---------------------------------------------------------------- SNMP minimo (v2c GetBulk / v1 GetNext), so leitura
function BerTam([int]$n) { if ($n -lt 128) { return , [byte[]]@($n) }; $l = New-Object Collections.Generic.List[byte]; while ($n -gt 0) { $l.Insert(0, [byte]($n -band 0xff)); $n = $n -shr 8 }; $l.Insert(0, [byte](0x80 -bor $l.Count)); , $l.ToArray() }
function Tlv([int]$tag, [byte[]]$v) { $l = New-Object Collections.Generic.List[byte]; $l.Add([byte]$tag); $l.AddRange([byte[]](BerTam $v.Length)); $l.AddRange($v); , $l.ToArray() }
function BerInt([long]$n) {
  $l = New-Object Collections.Generic.List[byte]
  do { $l.Insert(0, [byte]($n -band 0xff)); $n = [Math]::Floor($n / 256) } while ($n -ne 0 -and $n -ne -1)
  if (($n -eq 0 -and ($l[0] -band 0x80)) -or ($n -eq -1 -and -not ($l[0] -band 0x80))) { $l.Insert(0, [byte]$(if ($n -eq 0) { 0 } else { 0xff })) }
  , (Tlv 0x02 $l.ToArray())
}
function BerOid([string]$s) {
  $p = $s.Split('.') | ForEach-Object { [long]$_ }; $l = New-Object Collections.Generic.List[byte]; $l.Add([byte](40 * $p[0] + $p[1]))
  foreach ($n in $p[2..($p.Length - 1)]) { $t = New-Object Collections.Generic.List[byte]; $t.Add([byte]($n -band 0x7f)); $n = [Math]::Floor($n / 128); while ($n -gt 0) { $t.Insert(0, [byte](($n -band 0x7f) -bor 0x80)); $n = [Math]::Floor($n / 128) }; $l.AddRange($t) }
  , (Tlv 0x06 $l.ToArray())
}
function Junta([byte[][]]$partes) { $l = New-Object Collections.Generic.List[byte]; foreach ($x in $partes) { $l.AddRange($x) }; , $l.ToArray() }
function Mensagem([int]$ver, [string]$com, [int]$pdu, [int]$reqId, [int]$a, [int]$b, [string]$oid) {
  $vb = Tlv 0x30 (Tlv 0x30 (Junta @((BerOid $oid), [byte[]]@(0x05, 0x00))))
  , (Tlv 0x30 (Junta @((BerInt $ver), (Tlv 0x04 $u8.GetBytes($com)), (Tlv $pdu (Junta @((BerInt $reqId), (BerInt $a), (BerInt $b), $vb))))))
}
function Ler([byte[]]$buf, [int]$off) {
  $tag = $buf[$off]; $n = $buf[$off + 1]; $p = $off + 2
  if ($n -band 0x80) { $k = $n -band 0x7f; $n = 0; for ($i = 0; $i -lt $k; $i++) { $n = $n * 256 + $buf[$p + $i] }; $p += $k }
  @{ tag = $tag; ini = $p; fim = $p + $n }
}
function Filhos([byte[]]$buf, $no) { $o = @(); $p = $no.ini; while ($p -lt $no.fim) { $f = Ler $buf $p; $o += , $f; $p = $f.fim }; , $o }
function Valor([byte[]]$buf, $no) {
  $n = $no.fim - $no.ini; $v = New-Object byte[] $n; if ($n) { [Array]::Copy($buf, $no.ini, $v, 0, $n) }
  switch ($no.tag) {
    0x02 { $x = [double]0; foreach ($c in $v) { $x = $x * 256 + $c }; if ($n -and ($v[0] -band 0x80)) { $x = $x - [Math]::Pow(2, 8 * $n) }; return @('i', $x) } # com sinal
    0x04 { return @('s', [Convert]::ToBase64String($v)) }
    0x06 { $o = New-Object Collections.Generic.List[string]; $o.Add([string][Math]::Floor($v[0] / 40)); $o.Add([string]($v[0] % 40)); $x = [long]0; for ($i = 1; $i -lt $n; $i++) { $x = $x * 128 + ($v[$i] -band 0x7f); if (-not ($v[$i] -band 0x80)) { $o.Add([string]$x); $x = 0 } }; return @('o', ($o -join '.')) }
    { $_ -in 0x41, 0x42, 0x43, 0x46 } { $x = [double]0; foreach ($c in $v) { $x = $x * 256 + $c }; return @('i', $x) }
    0x40 { return @('s', [Convert]::ToBase64String($v)) }
    { $_ -in 0x80, 0x81, 0x82 } { return @('fim', $null) }
    default { return @('n', $null) }
  }
}
function OidDe([byte[]]$buf, $no) { (Valor $buf $no)[1] }
function Pedir($udp, [byte[]]$msg, [int]$reqId) {
  for ($t = 0; $t -lt 2; $t++) {
    [void]$udp.Send($msg, $msg.Length)
    $fim = (Get-Date).AddMilliseconds(2000)
    while ((Get-Date) -lt $fim) {
      $ep = New-Object Net.IPEndPoint ([Net.IPAddress]::Any, 0)
      try { $r = $udp.Receive([ref]$ep) } catch { break }
      try {
        $raiz = Ler $r 0; $f = Filhos $r $raiz; $pdu = $f[2]; $pf = Filhos $r $pdu
        if ((Valor $r $pf[0])[1] -ne $reqId) { continue }
        $vl = New-Object Collections.ArrayList
        foreach ($x in (Filhos $r $pf[3])) { $c = Filhos $r $x; [void]$vl.Add(@((OidDe $r $c[0]), (Valor $r $c[1]))) }
        return @{ erro = (Valor $r $pf[1])[1]; vbs = $vl }
      } catch { continue }
    }
  }
  throw 'sem resposta'
}
function Dentro([string]$o, [string]$raiz) { $o -eq $raiz -or $o.StartsWith($raiz + '.') }
# percorre as raizes; devolve @{ versao; vbs = lista de @(oid, tipo, valor) }
function Percorrer([string]$ip, [string]$com, [string[]]$raizes) {
  $udp = New-Object Net.Sockets.UdpClient; $udp.Client.ReceiveTimeout = 2000; $udp.Connect($ip, $SNMP_PORTA)
  $rnd = New-Object Random
  try {
    foreach ($ver in 1, 0) {
      $vbs = New-Object Collections.ArrayList; $respondeu = $false
      try {
        foreach ($raiz in $raizes) {
          $atual = $raiz
          for ($volta = 0; $volta -lt 200; $volta++) {
            $id = $rnd.Next(1, 2147483647)
            $msg = if ($ver -eq 1) { Mensagem 1 $com 0xa5 $id 0 20 $atual } else { Mensagem 0 $com 0xa1 $id 0 0 $atual }
            $r = Pedir $udp $msg $id; $respondeu = $true
            if ($r.erro -and $ver -eq 0) { break } # v1: noSuchName = fim da tabela
            if ($r.erro) { throw "erro SNMP $($r.erro)" }
            $andou = $false
            foreach ($vb in $r.vbs) {
              $o = [string]$vb[0]; $tv = $vb[1]
              if ($tv[0] -eq 'fim' -or -not (Dentro $o $raiz) -or $o -eq $atual) { $andou = $false; break }
              [void]$vbs.Add(@($o, $tv[0], $tv[1])); $atual = $o; $andou = $true
            }
            if (-not $andou) { break }
          }
        }
        return @{ versao = $(if ($ver -eq 1) { 'v2c' } else { 'v1' }); vbs = $vbs }
      } catch { $ultimo = $_.Exception.Message } # v2c nao deu: tenta v1 (GetNext)
    }
    throw $ultimo
  } finally { $udp.Close() }
}
$RAIZES = @('1.3.6.1.2.1.43.11.1.1.3', '1.3.6.1.2.1.43.11.1.1.4', '1.3.6.1.2.1.43.11.1.1.5', '1.3.6.1.2.1.43.11.1.1.6', '1.3.6.1.2.1.43.11.1.1.8', '1.3.6.1.2.1.43.11.1.1.9',
  '1.3.6.1.2.1.43.12.1.1.4', '1.3.6.1.2.1.25.3.2.1.3', '1.3.6.1.2.1.43.5.1.1.17', '1.3.6.1.2.1.1.1', '1.3.6.1.2.1.43.10.2.1.3', '1.3.6.1.2.1.43.10.2.1.4', '1.3.6.1.4.1.2435.2.3.9.4.2.1.5.5.8',
  # estado e erros (atolamento, sem papel, tampa aberta...): o mesmo que o painel mostra; interpretados na Central
  '1.3.6.1.2.1.25.3.2.1.5', '1.3.6.1.2.1.25.3.5.1.1', '1.3.6.1.2.1.25.3.5.1.2', '1.3.6.1.2.1.43.18.1.1.2', '1.3.6.1.2.1.43.18.1.1.4', '1.3.6.1.2.1.43.18.1.1.7', '1.3.6.1.2.1.43.18.1.1.8')

# ---------------------------------------------------------------- ligada? (ping e, se falhar, portas de impressora)
function Online([string]$ip) {
  $t0 = Get-Date
  try { if (Test-Connection -ComputerName $ip -Count 1 -Quiet -ErrorAction Stop) { return @{ online = $true; via = 'ping'; ms = [int]((Get-Date) - $t0).TotalMilliseconds } } } catch { }
  foreach ($porta in 9100, 631, 515) {
    $c = New-Object Net.Sockets.TcpClient
    try { $a = $c.BeginConnect($ip, $porta, $null, $null); if ($a.AsyncWaitHandle.WaitOne(1500) -and $c.Connected) { return @{ online = $true; via = "porta $porta"; ms = $null } } } catch { } finally { $c.Close() }
  }
  @{ online = $false; via = 'ping'; ms = $null }
}

# ---------------------------------------------------------------- envio
function EnviarDireto([string]$env) {
  if (-not $SERVIDOR) { return $null }
  $r = Invoke-WebRequest -UseBasicParsing -Method Post -Uri "$SERVIDOR/coletor/$ID" -Body $env -ContentType 'text/plain; charset=utf-8' -TimeoutSec 10
  ((Corpo $r) | ConvertFrom-Json)
}
function EnviarCaixa([string]$env) { [void](Invoke-WebRequest -UseBasicParsing -Method Post -Uri "$CAIXA/$($cfg.TOPICO)" -Body $env -ContentType 'text/plain' -TimeoutSec 20) }
function AplicarConfig($c) {
  if (-not $c -or $c.tipo -ne 'config') { return }
  if ($estado.cfgT -and [string]$c.t -le [string]$estado.cfgT) { return } # mais antiga que a que ja temos
  $estado.impressoras = @($c.impressoras); $estado.intervaloMin = [int]$c.intervaloMin; $estado.cfgT = [string]$c.t
  Log "lista recebida da Central: $(@($c.impressoras).Count) impressora(s), a cada $($c.intervaloMin) min"
}
function ConfigDaCaixa {
  try {
    $r = Invoke-WebRequest -UseBasicParsing -Uri "$CAIXA/$($cfg.TOPICO)-cfg/json?poll=1&since=12h" -TimeoutSec 20
    foreach ($l in ((Corpo $r) -split "`n")) { if (-not $l.Trim()) { continue }; $m = $l | ConvertFrom-Json; if ($m.event -eq 'message') { try { AplicarConfig (Abrir $m.message) } catch { Log "lista ilegivel na caixa postal: $($_.Exception.Message)" } } }
  } catch { Log "caixa postal (lista): $($_.Exception.Message)" }
}

# ---------------------------------------------------------------- rodada
$agora = Get-Date
if (-not $Teste -and $estado.ultima) {
  $falta = [datetime]::Parse($estado.ultima).AddMinutes([Math]::Max(5, [int]$estado.intervaloMin) - 1) - $agora
  if ($falta.TotalSeconds -gt 0) { exit 0 } # ainda nao deu o intervalo
}
$estado.ultima = $agora.ToString('o')
ConfigDaCaixa
$leituras = New-Object Collections.ArrayList
foreach ($imp in @($estado.impressoras)) {
  if (-not $imp.ip) { continue }
  $o = Online $imp.ip
  $l = [ordered]@{ ip = $imp.ip; selb = $imp.selb; t = (Agora); online = $o.online; via = $o.via; ms = $o.ms }
  try {
    $s = Percorrer $imp.ip $(if ($imp.comunidade) { $imp.comunidade } else { 'public' }) $RAIZES
    $l.snmp = @{ versao = $s.versao; vbs = $s.vbs }
    if ($Teste) { Write-Host ("  {0,-12} {1,-15} {2}, SNMP {3} com {4} valores" -f $imp.selb, $imp.ip, $(if ($o.online) { 'ligada (' + $o.via + ')' } else { 'sem ping' }), $s.versao, $s.vbs.Count) }
  } catch {
    $l.erroSnmp = $_.Exception.Message
    if ($Teste) { Write-Host ("  {0,-12} {1,-15} {2}, SNMP: {3}" -f $imp.selb, $imp.ip, $(if ($o.online) { 'ligada (' + $o.via + ')' } else { 'FORA DO AR' }), $l.erroSnmp) -ForegroundColor Yellow }
  }
  [void]$leituras.Add($l)
}
# envelopes: um so, ou varios (a caixa postal aceita ate 4 KB por mensagem)
function Envelope($lista, $parte) { Fechar ([ordered]@{ tipo = 'leitura'; t = (Agora); n = (Nonce); pc = $env:COMPUTERNAME; versao = $VERSAO; parte = $parte; impressoras = @($lista) }) }
$envs = New-Object Collections.ArrayList
$tudo = Envelope $leituras $null
if ($tudo.Length -le 3900 -or $leituras.Count -le 1) { [void]$envs.Add($tudo) }
else { $k = 0; foreach ($l in $leituras) { $k++; [void]$envs.Add((Envelope @($l) "$k/$($leituras.Count)")) } }
# fila (o que nao saiu antes) + os novos
$fila = New-Object Collections.ArrayList; foreach ($x in @($estado.fila)) { if ($x) { [void]$fila.Add([string]$x) } }; foreach ($x in $envs) { [void]$fila.Add($x) }
$sobra = New-Object Collections.ArrayList; $modo = ''
foreach ($env in $fila) {
  $ok = $false
  try { $r = EnviarDireto $env; if ($r -and $r.ok) { $ok = $true; $modo = 'direto'; if ($r.config) { try { AplicarConfig (Abrir $r.config) } catch { Log "lista ilegivel: $($_.Exception.Message)" } } } } catch { }
  if (-not $ok) { try { EnviarCaixa $env; $ok = $true; if (-not $modo) { $modo = 'caixa postal' } } catch { Log "envio falhou: $($_.Exception.Message)" } }
  if (-not $ok) { [void]$sobra.Add($env) }
}
$estado.fila = @($sobra | Select-Object -Last 100)
SalvarEstado
Log ("{0} impressora(s) lida(s); enviado {1}{2}" -f $leituras.Count, $(if ($modo) { $modo } else { 'nada' }), $(if ($sobra.Count) { "; $($sobra.Count) na fila" } else { '' }))
if ($Teste) { Write-Host ''; Write-Host "  Lista da Central: $(@($estado.impressoras).Count) impressora(s). Envio: $(if ($modo) { $modo } else { 'falhou (fica na fila)' })." -ForegroundColor Green }
