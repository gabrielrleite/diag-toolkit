'use strict';
// Erros da impressora de ponta a ponta: impressora falsa (SNMP com bits de erro e tabela de alertas + painel web),
// verificação do monitor, alerta "erro" e, quando some, "erro_resolvido".
const test = require('node:test'), assert = require('assert');
const fs = require('fs'), os = require('os'), path = require('path'), net = require('net'), http = require('http'), { spawn } = require('child_process');
const { agente } = require('./snmp-agente');
const portaLivre = () => new Promise(ok => { const s = net.createServer().listen(0, () => { const p = s.address().port; s.close(() => ok(p)); }); });

test('erros: SNMP e painel web, alerta e resolução', { timeout: 60000 }, async t => {
  let comErro = true;
  const base = [['1.3.6.1.2.1.25.3.2.1.3.1', 's', 'EPSON WF-C5790 Series'], ['1.3.6.1.2.1.25.3.2.1.5.1', 'i', 2], ['1.3.6.1.2.1.25.3.5.1.1.1', 'i', 3]];
  const tabela = () => comErro ? [...base, ['1.3.6.1.2.1.25.3.5.1.2.1', 'x', '0400'], // bit 5 = atolamento
    ['1.3.6.1.2.1.43.18.1.1.2.1.1', 'i', 3], ['1.3.6.1.2.1.43.18.1.1.7.1.1', 'i', 8], ['1.3.6.1.2.1.43.18.1.1.8.1.1', 's', 'Atolamento de papel. Remova o papel.']]
    : [...base, ['1.3.6.1.2.1.25.3.5.1.2.1', 'x', '0000']];
  const imp = await agente(tabela);
  const web = http.createServer((q, r) => { r.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); r.end(comErro ? '<p>Status da impressora:</p><p>Atolamento de papel</p>' : '<p>Status da impressora:</p><p>Disponível</p>'); });
  const portaWeb = await portaLivre(); await new Promise(ok => web.listen(portaWeb, '127.0.0.1', ok));
  // "ligada" sem depender do ping: a porta de impressão 9100 responde (se já houver algo nela, também serve)
  const p9100 = net.createServer(s => s.end()); p9100.on('error', () => {}); p9100.listen(9100, '127.0.0.1');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'diag-err-')), porta = await portaLivre();
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, DATA_DIR: dir, PORT: String(porta), UPLOAD_TOKEN: 'x', READ_TOKEN: '', MONITOR_MIN: '0', SUPRIMENTOS_HORAS: '0', ALERTA_WEBHOOK: '', OCR_URL: '', BACKUP_DESLIGADO: '1',
      SNMP_PORTA: String(imp.address().port), IMP_WEB_PORTA: String(portaWeb) }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; srv.stdout.on('data', d => { log += d; }); srv.stderr.on('data', d => { log += d; });
  t.after(() => { srv.kill(); imp.close(); web.close(); p9100.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const b = `http://127.0.0.1:${porta}`;
  for (let i = 0; i < 100; i++) { try { await fetch(b + '/api/info'); break; } catch { await new Promise(r => setTimeout(r, 100)); } }
  const P = async (m, c, corpo) => { const r = await fetch(b + c, { method: m, headers: corpo ? { 'Content-Type': 'application/json' } : {}, body: corpo ? JSON.stringify(corpo) : undefined }); return { s: r.status, j: await r.json().catch(() => null) }; };

  assert.strictEqual((await P('PUT', '/api/receb-selbs/SELB777', { marca: 'Epson', modelo: 'WF-C5790', ip: '127.0.0.1' })).s, 200);
  const sp = await P('PUT', '/api/monitor/status-paginas', { marca: 'Epson', caminho: '/status' });
  assert.deepStrictEqual([sp.s, sp.j.paginas.Epson, sp.j.ativo], [200, '/status', true]);
  assert.strictEqual((await P('PUT', '/api/monitor/status-paginas', { marca: 'Epson', caminho: 'http://outro/x' })).s, 400);
  await P('POST', '/api/monitor/verificar');
  const i1 = (await P('GET', '/api/monitor')).j.impressoras.find(i => i.selb === 'SELB777');
  assert.strictEqual(i1.online, true, 'impressora falsa respondendo (ping ou porta 9100):\n' + log);
  assert.deepStrictEqual([...new Set(i1.erros.map(e => e.origem + ':' + e.codigo))].sort(), ['painel:atolamento', 'snmp:atolamento']);
  assert.ok(i1.erros.some(e => e.detalhe === 'Atolamento de papel. Remova o papel.'), 'o texto do alerta da impressora vem junto');
  assert.ok(i1.erros.every(e => e.desde));
  const al1 = (await P('GET', '/api/monitor/alertas')).j.alertas.filter(a => a.tipo === 'erro');
  assert.strictEqual(al1.length, 1, 'um alerta só, mesmo vindo pelo SNMP e pelo painel');
  assert.match(al1[0].texto, /Impressora com erro: SELB777.*Atolamento de papel/);
  // de novo com o mesmo erro: não repete o alerta
  await P('POST', '/api/monitor/verificar');
  assert.strictEqual((await P('GET', '/api/monitor/alertas')).j.alertas.filter(a => a.tipo === 'erro').length, 1);
  // resolvido: some do SNMP agora; o painel é conferido de novo só depois do intervalo (15 min), então o erro do
  // painel ainda fica — o resolvido sai quando os dois somem
  comErro = false;
  await P('PUT', '/api/config', { valores: { erroPainelMin: 5 } });
  await P('POST', '/api/monitor/verificar');
  const i2 = (await P('GET', '/api/monitor')).j.impressoras.find(i => i.selb === 'SELB777');
  assert.deepStrictEqual(i2.erros.map(e => e.origem), ['painel'], 'SNMP já sem erro; painel conferido no próximo intervalo');
  const cfgSem = await P('PUT', '/api/config', { valores: { erroPainel: false } });
  assert.strictEqual(cfgSem.s, 200);
  await P('POST', '/api/monitor/verificar');
  const i3 = (await P('GET', '/api/monitor')).j.impressoras.find(i => i.selb === 'SELB777');
  assert.deepStrictEqual(i3.erros, []);
  const res = (await P('GET', '/api/monitor/alertas')).j.alertas.filter(a => a.tipo === 'erro_resolvido');
  assert.strictEqual(res.length, 1); assert.match(res[0].texto, /Erro resolvido: SELB777.*Atolamento de papel/);
  assert.ok(!/TypeError|ReferenceError/.test(log), log);
});
