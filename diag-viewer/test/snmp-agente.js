'use strict';
// Agente SNMP mínimo para os testes (snmp.test.js, coletor da unidade): responde GetNext (v1/v2c) e GetBulk (v2c)
// a partir de uma tabela [[oid, tipo, valor]] (tipo 's' texto, 'x' bytes em hex, 'i' inteiro), ou de uma função que a devolve.
const dgram = require('dgram');
const { decodificar, oid, int, tlv, seq } = require('../snmp.js')._ber;

// agente: responde GetNext (v1/v2c) e GetBulk (v2c) a partir de uma tabela ordenada
// maxVbs: descarta respostas com mais valores (simula rede que perde UDP fragmentado); tooBig: responde erro 1
// mudo: nunca responde; pedidos: conta os pedidos recebidos
function agente(tabela, { comunidade = 'public', soV1 = false, maxVbs = 0, tooBig = 0, mudo = false, host = '127.0.0.1', porta = 0 } = {}) {
  const ordem = o => o.split('.').map(Number);
  const cmp = (a, b) => { const x = ordem(a), y = ordem(b); for (let k = 0; k < Math.min(x.length, y.length); k++) if (x[k] !== y[k]) return x[k] - y[k]; return x.length - y.length; };
  // tabela fixa, ou uma função (o teste muda o que a impressora responde: erro aparece e some)
  const ordenada = () => [...(typeof tabela === 'function' ? tabela() : tabela)].sort((a, b) => cmp(a[0], b[0]));
  let t = ordenada();
  const prox = o => t.find(([x]) => cmp(x, o) > 0);
  const valor = ([, tipo, v]) => tipo === 's' ? tlv(0x04, Buffer.from(v)) : tipo === 'x' ? tlv(0x04, Buffer.from(v, 'hex')) : int(v);
  const sock = dgram.createSocket('udp4');
  sock.on('message', (buf, rinfo) => {
    // versão e comunidade: 1º e 2º campos da SEQUENCE (o tamanho pode ocupar 1 ou mais bytes)
    const tam = p => (buf[p + 1] & 0x80 ? { ini: p + 2 + (buf[p + 1] & 0x7f), n: buf.readUIntBE(p + 2, buf[p + 1] & 0x7f) } : { ini: p + 2, n: buf[p + 1] });
    let versao, com, req;
    try {
      const raiz = tam(0), v = tam(raiz.ini), c = tam(v.ini + v.n);
      versao = buf[v.ini]; com = buf.subarray(c.ini, c.ini + c.n).toString(); req = decodificar(buf);
    } catch { return; }
    sock.pedidos = (sock.pedidos || 0) + 1;
    if (typeof tabela === 'function') t = ordenada();
    if (mudo || com !== comunidade || (soV1 && versao !== 0)) return; // comunidade errada / versão não suportada: silêncio
    const vbs = [];
    if (req.tipo === 0xa1) for (const vb of req.vbs) { const n = prox(vb.oid); vbs.push(n ? seq(oid(n[0]), valor(n)) : seq(oid(vb.oid), Buffer.from([0x82, 0]))); }
    if (req.tipo === 0xa5) {
      const atuais = req.vbs.map(vb => vb.oid), maxRep = Math.min(req.indice, 50);
      for (let r = 0; r < maxRep; r++) atuais.forEach((o, k) => { const n = o && prox(o); atuais[k] = n ? n[0] : null; vbs.push(n ? seq(oid(n[0]), valor(n)) : seq(oid(o || '1.3'), Buffer.from([0x82, 0]))); });
    }
    if (maxVbs && vbs.length > maxVbs) return;
    const grande = tooBig && vbs.length > tooBig;
    const resp = seq(int(versao), tlv(0x04, Buffer.from(com)), tlv(0xa2, Buffer.concat([int(req.id), int(grande ? 1 : 0), int(0), seq(...(grande ? [] : vbs))])));
    sock.send(resp, rinfo.port, rinfo.address);
  });
  return new Promise(ok => sock.bind(porta, host, () => ok(sock)));
}


module.exports = { agente };

// node test/snmp-agente.js PORTA [IP] -> impressora Epson falsa (para testar o coletor à mão ou no CI do Windows)
if (require.main === module) {
  const B = '1.3.6.1.2.1.43.11.1.1';
  const epson = [['1.3.6.1.2.1.1.1.0', 's', 'EPSON Built-in 11b/g/n Print Server'], ['1.3.6.1.2.1.25.3.2.1.3.1', 's', 'EPSON WF-C5790 Series'], ['1.3.6.1.2.1.43.5.1.1.17.1', 's', 'X3BQ001234'],
    ...['Black', 'Cyan', 'Magenta', 'Yellow'].flatMap((c, k) => [[`${B}.4.1.${k + 1}`, 'i', 3], [`${B}.5.1.${k + 1}`, 'i', 5], [`${B}.6.1.${k + 1}`, 's', c + ' Ink'], [`${B}.8.1.${k + 1}`, 'i', 100], [`${B}.9.1.${k + 1}`, 'i', [62, 18, 40, 4][k]]]),
    [`${B}.4.1.5`, 'i', 4], [`${B}.5.1.5`, 'i', 8], [`${B}.6.1.5`, 's', 'Maintenance Box'], [`${B}.8.1.5`, 'i', 100], [`${B}.9.1.5`, 'i', 70],
    ['1.3.6.1.2.1.43.10.2.1.3.1.1', 'i', 7], ['1.3.6.1.2.1.43.10.2.1.4.1.1', 'i', 48213]];
  agente(epson, { porta: +process.argv[2] || 16161, host: process.argv[3] || '127.0.0.1' }).then(s => console.log('agente SNMP falso em', s.address()));
}
