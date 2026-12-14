'use strict';
// node diag-viewer/test/snmp.test.js — cliente SNMP (snmp.js) contra um agente SNMP mínimo, sem rede externa
const assert = require('assert'), dgram = require('dgram');
const snmp = require('../snmp.js');

const { agente } = require('./snmp-agente');

const B = '1.3.6.1.2.1.43.11.1.1';
const brother = [
  ['1.3.6.1.2.1.1.1.0', 's', 'Brother NC-8300w'], ['1.3.6.1.2.1.25.3.2.1.3.1', 's', 'Brother HL-L5100DN series'], ['1.3.6.1.2.1.43.5.1.1.17.1', 's', 'E78ABC'],
  [`${B}.3.1.1`, 'i', 1], [`${B}.4.1.1`, 'i', 3], [`${B}.5.1.1`, 'i', 21], [`${B}.6.1.1`, 's', 'Black Toner Cartridge'], [`${B}.8.1.1`, 'i', 100], [`${B}.9.1.1`, 'i', 12],
  [`${B}.3.1.2`, 'i', 0], [`${B}.4.1.2`, 'i', 3], [`${B}.5.1.2`, 'i', 9], [`${B}.6.1.2`, 's', 'Drum Unit'], [`${B}.8.1.2`, 'i', 30000], [`${B}.9.1.2`, 'i', 21000],
  [`${B}.3.1.3`, 'i', 0], [`${B}.4.1.3`, 'i', 4], [`${B}.5.1.3`, 'i', 8], [`${B}.6.1.3`, 's', 'Maintenance Box'], [`${B}.8.1.3`, 'i', 100], [`${B}.9.1.3`, 'i', 92],
  ['1.3.6.1.2.1.43.12.1.1.4.1.1', 's', 'black'], ['1.3.6.1.2.1.99.1', 'i', 7],
];

(async () => {
  // v2c (GetBulk)
  const a1 = await agente(brother);
  const r = await snmp.lerSuprimentos('127.0.0.1', 'public', { porta: a1.address().port, timeout: 500 });
  assert.strictEqual(r.versao, 'v2c');
  assert.strictEqual(r.modelo, 'Brother HL-L5100DN series');
  assert.strictEqual(r.serie, 'E78ABC');
  const por = Object.fromEntries(r.itens.map(i => [i.desc, i]));
  assert.deepStrictEqual([por['Black Toner Cartridge'].item, por['Black Toner Cartridge'].pct, por['Black Toner Cartridge'].estado], ['preto', 12, 'baixo']);
  assert.strictEqual(snmp.LIMITE_BAIXO, 25);
  assert.deepStrictEqual([por['Drum Unit'].item, por['Drum Unit'].pct], ['outro', 70]);
  // caixa de manutenção lida como vida útil: 92% = quase nova
  assert.deepStrictEqual([por['Maintenance Box'].item, por['Maintenance Box'].pct, por['Maintenance Box'].estado, por['Maintenance Box'].receptaculo], ['caixa', 92, 'ok', true]);
  // sem contador na Printer MIB: não inventa
  assert.strictEqual(r.contador, undefined);
  // contador de páginas (prtMarkerLifeCount), lido na mesma consulta
  const aC = await agente([...brother, ['1.3.6.1.2.1.43.10.2.1.3.1.1', 'i', 7], ['1.3.6.1.2.1.43.10.2.1.4.1.1', 'i', 123456]].sort((x, y) => x[0].localeCompare(y[0], 'en', { numeric: true })));
  const rC = await snmp.lerSuprimentos('127.0.0.1', 'public', { porta: aC.address().port, timeout: 500 });
  assert.deepStrictEqual(rC.contador, { total: 123456, unidade: 'impressões' });
  aC.close();
  assert.deepStrictEqual(snmp.contadorDe(new Map([['1.2', 50], ['1.1', 900]]), new Map([['1.1', 8]])),
    { total: 900, unidade: 'folhas', marcadores: [{ idx: '1.1', total: 900, unidade: 'folhas' }, { idx: '1.2', total: 50, unidade: '' }] });
  assert.strictEqual(snmp.contadorDe(new Map([['1.1', -2]]), new Map()), null);
  // comunidade errada: sem resposta
  await assert.rejects(snmp.lerSuprimentos('127.0.0.1', 'errada', { porta: a1.address().port, timeout: 200, repeticoes: 0 }), /sem resposta/);
  a1.close();
  // agente só v1: cai para GetNext
  const a2 = await agente(brother, { soV1: true });
  const r2 = await snmp.lerSuprimentos('127.0.0.1', 'public', { porta: a2.address().port, timeout: 200, repeticoes: 0 });
  assert.strictEqual(r2.versao, 'v1');
  assert.strictEqual(r2.itens.length, 3);
  a2.close();
  // rede que descarta respostas grandes: reduz o tamanho e continua em v2c, com os mesmos dados
  for (const o of [{ maxVbs: 9 }, { tooBig: 5 }]) {
    const a = await agente(brother, o);
    const rr = await snmp.lerSuprimentos('127.0.0.1', 'public', { porta: a.address().port, timeout: 150, repeticoes: 0 });
    assert.strictEqual(rr.versao, 'v2c', JSON.stringify(o));
    assert.strictEqual(rr.itens.length, 3, JSON.stringify(o));
    assert.strictEqual(rr.modelo, 'Brother HL-L5100DN series');
    a.close();
  }
  // nunca responde: erro marcado como "nenhuma resposta" (para o diagnóstico), poucos pedidos
  const a3 = await agente(brother, { mudo: true });
  const e3 = await snmp.lerSuprimentos('127.0.0.1', 'public', { porta: a3.address().port, timeout: 100, repeticoes: 0 }).catch(e => e);
  assert.match(e3.message, /sem resposta/); assert.strictEqual(e3.nenhumaResposta, true);
  assert.ok(a3.pedidos <= 3, 'pedidos: ' + a3.pedidos);
  a3.close();
  // sonda: responde (v2c / só v1) ou não
  const a4 = await agente(brother, { soV1: true });
  assert.deepStrictEqual(await snmp.sondar('127.0.0.1', 'public', { porta: a4.address().port, timeout: 150, repeticoes: 0 }), { versao: 'v1', sysDescr: 'Brother NC-8300w' });
  assert.strictEqual(await snmp.sondar('127.0.0.1', 'outra', { porta: a4.address().port, timeout: 100, repeticoes: 0 }), null);
  a4.close();
  // equipamento a partir da leitura (preenche o cadastro do SELB)
  const it = (item, tipo, desc) => ({ item, tipo, desc, tipoTxt: '' });
  assert.deepStrictEqual(snmp.equipamentoDe(r), { marca: 'Brother', modelo: 'HL-L5100DN', serie: 'E78ABC', tipo: 'impressora', cor: 'pb', cores: ['preto'], suprimento: 'toner' });
  assert.deepStrictEqual(r.equipamento, snmp.equipamentoDe(r));
  // só preto = toner (regra do parque), mesmo se a impressora diz tinta
  assert.strictEqual(snmp.equipamentoDe({ ok: true, modelo: 'EPSON WF-M5299 Series', itens: [it('preto', 6, 'Black Ink')] }).suprimento, 'toner');
  assert.deepStrictEqual(snmp.equipamentoDe({ ok: true, modelo: 'EPSON WF-C5790 Series', serie: 'X3', itens: ['preto', 'azul', 'magenta', 'amarelo'].map(c => it(c, 6, c + ' ink')) }),
    { marca: 'Epson', modelo: 'WF-C5790', serie: 'X3', tipo: 'multifuncional', cor: 'colorida', cores: ['preto', 'azul', 'magenta', 'amarelo'], suprimento: 'tinta' });
  assert.strictEqual(snmp.equipamentoDe({ ok: true, modelo: 'EPSON WF-C5290 Series', itens: [it('preto', 6, 'Black Ink'), it('azul', 6, 'Cyan Ink')] }).tipo, 'impressora');
  assert.deepStrictEqual(snmp.equipamentoDe({ ok: true, modelo: 'RICOH IM C3000', itens: [it('preto', 21, 'Toner Black'), it('amarelo', 21, 'Toner Yellow')] }).suprimento, 'toner');
  assert.strictEqual(snmp.equipamentoDe({ ok: true, modelo: 'HP LaserJet Pro MFP M428fdw', itens: [it('preto', 21, 'Black Cartridge')] }).marca, 'HP');
  assert.deepStrictEqual(snmp.equipamentoDe({ ok: true, modelo: 'Canon iR-ADV C3530', serie: '', itens: [] }), { marca: 'Canon', modelo: 'iR-ADV C3530', serie: '' });
  assert.strictEqual(snmp.equipamentoDe({ ok: false }), null);
  // classificação por nome/cor
  assert.strictEqual(snmp.classificar('Toner Cyan', '', 3, 3), 'azul');
  assert.strictEqual(snmp.classificar('Cartucho de tinta', 'yellow', 3, 6), 'amarelo');
  assert.strictEqual(snmp.classificar('Waste Toner Bottle', '', 4, 4), 'caixa');
  assert.strictEqual(snmp.classificar('Fuser Unit', '', 3, 15), 'outro');
  for (const nome of ['Used Toner Bottle', 'Ink Collector Unit', 'Ink Absorber', 'Caixa de manutenção', 'Waste Ink Pad']) assert.strictEqual(snmp.classificar(nome, '', 3, 1), 'caixa', nome);
  // código do cartucho a partir do nome
  assert.strictEqual(snmp.codigoDe('Black Toner Cartridge TN-3472'), 'TN-3472');
  assert.strictEqual(snmp.codigoDe('Black Cartridge HP 26A CF226A'), 'CF226A');
  assert.strictEqual(snmp.codigoDe('Black Ink T544120'), 'T544120');
  assert.strictEqual(snmp.codigoDe('Print Cartridge Black SP C252HA'), 'C252HA');
  assert.strictEqual(snmp.codigoDe('Black Toner Cartridge'), '');
  assert.strictEqual(snmp.codigoDe('Maintenance Box C9345'), 'C9345');
  // ---- Brother: toner "-3" no padrão; a % vem da MIB da Brother (maintenance)
  const BM = '1.3.6.1.4.1.2435.2.3.9.4.2.1.5.5.8.0';
  const blob = '630104000000011101040000052c410104000022c4310104000000016f01040000190081010400000046860104 0000000a'.replace(/ /g, '') + 'ff';
  assert.deepStrictEqual(snmp.nivelBrother(Buffer.from(blob, 'hex')), { preto: 64 });
  // modelo antigo: blocos de 5 bytes (valor / máximo)
  assert.deepStrictEqual(snmp.nivelBrother(Buffer.from('a101020414a201020c14a301020614a401020b14ff', 'hex')), { preto: 20, azul: 60, magenta: 30, amarelo: 55 });
  assert.deepStrictEqual(snmp.nivelBrother(Buffer.from('ff', 'hex')), {});
  const brotherMenos3 = brother.map(l => l[0] === `${B}.8.1.1` ? [l[0], 'i', -2] : l[0] === `${B}.9.1.1` ? [l[0], 'i', -3] : l);
  const a5 = await agente([...brotherMenos3, [BM, 'x', blob]]);
  const r5 = await snmp.lerSuprimentos('127.0.0.1', 'public', { porta: a5.address().port, timeout: 300 });
  const t5 = r5.itens.find(i => i.desc === 'Black Toner Cartridge');
  assert.deepStrictEqual([t5.item, t5.pct, t5.estado, t5.fonte], ['preto', 64, 'ok', 'brother']);
  assert.strictEqual(r5.itens.find(i => i.desc === 'Drum Unit').pct, 70); // o cilindro continua
  a5.close();
  // toner nem aparece no padrão (só o cilindro): o item é criado pela MIB da Brother
  const soDrum = brother.filter(l => !/\.1\.1$/.test(l[0]) || !l[0].startsWith(B));
  const a6 = await agente([...soDrum, [BM, 'x', blob]]);
  const r6 = await snmp.lerSuprimentos('127.0.0.1', 'public', { porta: a6.address().port, timeout: 300 });
  const t6 = r6.itens.find(i => i.item === 'preto');
  assert.deepStrictEqual([t6.desc, t6.pct, t6.tipoTxt, t6.fonte], ['Toner preto', 64, 'toner', 'brother']);
  assert.strictEqual(r6.equipamento.suprimento, 'toner');
  a6.close();
  // Brother sem a MIB própria: fica o "-3" (há toner), sem quebrar a leitura
  const a7 = await agente(brotherMenos3);
  const r7 = await snmp.lerSuprimentos('127.0.0.1', 'public', { porta: a7.address().port, timeout: 200, repeticoes: 0 });
  const t7 = r7.itens.find(i => i.desc === 'Black Toner Cartridge');
  assert.deepStrictEqual([t7.pct, t7.estado], [null, 'tem']);
  a7.close();
  // outras marcas não fazem a consulta extra
  const a8 = await agente(brotherMenos3.map(l => l[0] === '1.3.6.1.2.1.25.3.2.1.3.1' ? [l[0], 's', 'HP LaserJet M404'] : l[0] === '1.3.6.1.2.1.1.1.0' ? [l[0], 's', 'HP ETHERNET'] : l));
  await snmp.lerSuprimentos('127.0.0.1', 'public', { porta: a8.address().port, timeout: 200, repeticoes: 0 });
  const pedidosHp = a8.pedidos; a8.close();
  const a9 = await agente(brotherMenos3);
  await snmp.lerSuprimentos('127.0.0.1', 'public', { porta: a9.address().port, timeout: 200, repeticoes: 0 });
  assert.ok(a9.pedidos > pedidosHp, 'Brother faz 1 consulta a mais'); a9.close();
  console.log('snmp: ok');
})().catch(e => { console.error(e); process.exit(1); });
