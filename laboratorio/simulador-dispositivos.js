'use strict';
/*
  Simulador de dispositivos para o laboratório da varredura de rede (docs/LABORATORIO-REDE.md).
  Roda numa VM Linux da rede "das câmeras" e responde, em cada IP configurado, como o equipamento real responderia
  às consultas que a Central faz de outra rede:
    camera     ONVIF (WS-Discovery, UDP 3702): marca, modelo e identificador no formato Intelbras (sem o MAC)
    windows    NetBIOS (UDP 137): nome do PC e MAC
    impressora SNMP (UDP 161): sysDescr, ipAddrTable e ifPhysAddress (MAC)
    upnp       SSDP (UDP 1900): servidor e USN com o MAC no fim
  Uso (como root, porque as portas são < 1024):
    sudo node laboratorio/simulador-dispositivos.js laboratorio/dispositivos.json
  Cada IP do arquivo precisa existir na VM (ex.: sudo ip addr add 192.168.13.223/24 dev eth0).
  Só para testes: SIM_PORTAS="137:13700,161:16100,1900:19000,3702:37020" troca as portas.
*/
const fs = require('fs');
const path = require('path');
const dgram = require('dgram');
const { agente } = require(path.join(__dirname, '..', 'diag-viewer', 'test', 'snmp-agente.js'));

const troca = new Map(String(process.env.SIM_PORTAS || '').split(',').filter(Boolean).map(p => p.split(':').map(Number)));
const porta = p => troca.get(p) || p;
const macHex = m => String(m).replace(/[^0-9a-f]/gi, '').toLowerCase();

function udp(ip, p, responder) {
  const s = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  s.on('message', (q, r) => { const resp = responder(q); if (resp) s.send(resp, r.port, r.address); });
  s.on('error', e => console.error(`${ip}:${p}`, e.message));
  s.bind(porta(p), ip, () => console.log(`  ${ip} UDP ${porta(p)}`));
  return s;
}
// NetBIOS: resposta à consulta de status (NBSTAT), no formato do Windows
function netbios(d) {
  return q => {
    if (q.length < 50) return null;
    const nome = (n, suf, flags) => Buffer.concat([Buffer.from(n.slice(0, 15).padEnd(15, ' '), 'latin1'), Buffer.from([suf, flags, 0])]);
    const dados = Buffer.concat([Buffer.from([2]), nome(d.grupo || 'PREFEITURA', 0x00, 0x84), nome(d.nome, 0x00, 0x04), Buffer.from(macHex(d.mac), 'hex'), Buffer.alloc(40)]);
    const rr = Buffer.alloc(10); rr.writeUInt16BE(0x21, 0); rr.writeUInt16BE(1, 2); rr.writeUInt16BE(dados.length, 8);
    return Buffer.concat([Buffer.from([q[0], q[1], 0x84, 0, 0, 0, 0, 1, 0, 0, 0, 0]), q.subarray(12, 46), rr, dados]);
  };
}
// ONVIF: ProbeMatch como as câmeras Intelbras (endereço "uuid:..." sem MAC; escopos com marca e modelo)
function onvif(d) {
  return q => {
    const x = q.toString();
    if (!/Probe/.test(x)) return null;
    const rel = (/<[^>]*MessageID>([^<]+)</.exec(x) || [])[1] || '';
    return Buffer.from('<?xml version="1.0" encoding="UTF-8"?><SOAP-ENV:Envelope xmlns:SOAP-ENV="http://www.w3.org/2003/05/soap-envelope" '
      + 'xmlns:wsa="http://schemas.xmlsoap.org/ws/2004/08/addressing" xmlns:d="http://schemas.xmlsoap.org/ws/2005/04/discovery">'
      + `<SOAP-ENV:Header><wsa:RelatesTo>${rel}</wsa:RelatesTo></SOAP-ENV:Header><SOAP-ENV:Body><d:ProbeMatches><d:ProbeMatch>`
      + `<wsa:EndpointReference><wsa:Address>uuid:${d.uuid || 'aad78f00-8c30-a4f9-514e-9080441d8c30'}</wsa:Address></wsa:EndpointReference>`
      + `<d:Scopes>onvif://www.onvif.org/name/${encodeURIComponent(d.marca || 'IntelBras')} onvif://www.onvif.org/hardware/${encodeURIComponent(d.modelo || 'VIP-1430-B-G2')} `
      + 'onvif://www.onvif.org/type/Network_Video_Transmitter</d:Scopes>'
      + `<d:XAddrs>http://${d.ip}/onvif/device_service</d:XAddrs></d:ProbeMatch></d:ProbeMatches></SOAP-ENV:Body></SOAP-ENV:Envelope>`);
  };
}
function upnp(d) {
  return q => /M-SEARCH/.test(q.toString())
    ? Buffer.from(`HTTP/1.1 200 OK\r\nCACHE-CONTROL: max-age=1800\r\nST: upnp:rootdevice\r\nSERVER: ${d.servidor || 'Linux/4.9 UPnP/1.0 Simulador'}\r\n`
      + `USN: uuid:a1b2c3d4-0000-0000-0000-${macHex(d.mac)}::upnp:rootdevice\r\nLOCATION: http://${d.ip}:49152/desc.xml\r\n\r\n`) : null;
}

async function main() {
  const arq = process.argv[2] || path.join(__dirname, 'dispositivos.json');
  const lista = JSON.parse(fs.readFileSync(arq, 'utf8'));
  for (const d of lista) {
    console.log(`${d.ip}: ${d.tipo} ${d.nome || d.modelo || ''} ${d.mac || ''}`);
    if (d.tipo === 'windows') udp(d.ip, 137, netbios(d));
    if (d.tipo === 'camera') udp(d.ip, 3702, onvif(d));
    if (d.tipo === 'upnp') udp(d.ip, 1900, upnp(d));
    if (d.tipo === 'impressora') {
      const ifIdx = 2;
      await agente([['1.3.6.1.2.1.1.1.0', 's', d.descr || 'Brother NC-8300h, Firmware Ver.1.10'], ['1.3.6.1.2.1.1.5.0', 's', d.nome || 'IMPRESSORA'],
        ['1.3.6.1.2.1.2.2.1.6.1', 'x', '000000000000'], ['1.3.6.1.2.1.2.2.1.6.' + ifIdx, 'x', macHex(d.mac)],
        [`1.3.6.1.2.1.4.20.1.2.${d.ip}`, 'i', ifIdx]], { host: d.ip, porta: porta(161), comunidade: d.comunidade || 'public' });
      console.log(`  ${d.ip} UDP ${porta(161)} (SNMP, comunidade ${d.comunidade || 'public'})`);
    }
  }
  console.log('Simulador rodando. Ctrl+C para parar.');
}
main().catch(e => { console.error(e.message); process.exit(1); });
