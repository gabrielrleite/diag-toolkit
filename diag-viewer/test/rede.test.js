'use strict';
// Varredura de rede sob demanda (rotas/rede.js): faixas aceitas e recusadas, leitura do XML do nmap, permissão,
// uma por vez (409), cancelamento e varredura de ponta a ponta no 127.0.0.1 (liberado só aqui com REDE_FAIXAS_EXTRA),
// com o nmap (se instalado) e com a varredura simples (NMAP_BIN inexistente).
const test = require('node:test'), assert = require('assert');
const fs = require('fs'), os = require('os'), path = require('path'), net = require('net'), { spawn } = require('child_process');
const portaLivre = () => new Promise(ok => { const s = net.createServer().listen(0, () => { const p = s.address().port; s.close(() => ok(p)); }); });
const espera = ms => new Promise(r => setTimeout(r, ms));

test('faixas e XML do nmap', () => {
  process.env.REDE_FAIXAS_EXTRA = '';
  const { faixa, lerXmlNmap } = require('../rotas/rede');
  assert.deepStrictEqual([faixa('192.168.12.0/24').n, faixa('192.168.12.0/24').txt], [254, '192.168.12.1-192.168.12.254']);
  assert.strictEqual(faixa('10.1.2.10-50').txt, '10.1.2.10-10.1.2.50');
  assert.strictEqual(faixa('172.20.0.5 - 172.20.1.5').n, 257);
  assert.strictEqual(faixa('192.168.0.7').txt, '192.168.0.7');
  assert.strictEqual(faixa('10.0.0.0/22').n, 1022);
  for (const [alvo, re] of [['8.8.8.0/24', /rede interna/], ['172.32.0.0/24', /rede interna/], ['10.0.0.0/16', /grande demais/], ['10.0.0.0/8', /máscara/],
    ['192.168.1.50-10', /inválida/], ['abc', /inválida/], ['192.168.1.256', /inválida/], ['', /inválida/], ['127.0.0.1', /rede interna/]])
    assert.throws(() => faixa(alvo), re, alvo);
  const xml = `<?xml version="1.0"?><nmaprun><host><status state="up" reason="arp-response"/><address addr="192.168.1.20" addrtype="ipv4"/>
    <address addr="64:EB:8C:11:22:33" addrtype="mac" vendor="Seiko Epson"/><hostnames><hostname name="epson-sala.local" type="PTR"/></hostnames>
    <ports><port protocol="tcp" portid="80"><state state="open" reason="syn-ack"/><service name="http" method="table" conf="3"/></port>
    <port protocol="tcp" portid="9100"><state state="open" reason="syn-ack"/><service name="jetdirect"/></port></ports></host>
    <host><status state="down" reason="no-response"/><address addr="192.168.1.21" addrtype="ipv4"/></host>
    <host><status state="up" reason="syn-ack"/><address addr="192.168.1.30" addrtype="ipv4"/></host></nmaprun>`;
  assert.deepStrictEqual(lerXmlNmap(xml), [
    { ip: '192.168.1.20', nome: 'epson-sala.local', mac: '64:EB:8C:11:22:33', fabricante: 'Seiko Epson', portas: [{ porta: 80, servico: 'http' }, { porta: 9100, servico: 'jetdirect' }] },
    { ip: '192.168.1.30', nome: '', mac: '', fabricante: '', portas: [] }]);
  const { regraDaRota } = require('../usuarios');
  assert.deepStrictEqual(regraDaRota('/api/rede/varredura', 'GET'), { mods: ['rede.varredura'], nivel: 1 });
  assert.deepStrictEqual(regraDaRota('/api/rede/varredura/0123456789', 'DELETE'), { mods: ['rede.varredura'], nivel: 2 });
});

async function servidor(t, env) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'diag-rede-')), porta = await portaLivre();
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, DATA_DIR: dir, PORT: String(porta), UPLOAD_TOKEN: 'x', READ_TOKEN: '', MONITOR_MIN: '0', SUPRIMENTOS_HORAS: '0', ALERTA_WEBHOOK: '', OCR_URL: '',
      BACKUP_DESLIGADO: '1', REDE_FAIXAS_EXTRA: '127.0.0.0/8', ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; srv.stdout.on('data', d => { log += d; }); srv.stderr.on('data', d => { log += d; });
  t.after(() => { srv.kill(); fs.rmSync(dir, { recursive: true, force: true }); });
  const b = `http://127.0.0.1:${porta}`;
  for (let i = 0; i < 100; i++) { try { await fetch(b + '/api/info'); break; } catch { await espera(100); } }
  const P = async (m, c, corpo) => { const r = await fetch(b + c, { method: m, headers: corpo ? { 'Content-Type': 'application/json' } : {}, body: corpo ? JSON.stringify(corpo) : undefined }); return { s: r.status, j: await r.json().catch(() => null) }; };
  const fim = async id => { for (let i = 0; i < 600; i++) { const r = await P('GET', '/api/rede/varredura/' + id); if (r.j.estado !== 'rodando') return r.j; await espera(100); } throw new Error('a varredura não terminou:\n' + log); };
  return { P, fim, log: () => log, dir };
}

for (const modo of ['nmap', 'simples']) {
  test(`varredura de ponta a ponta (${modo})`, { timeout: 120000 }, async t => {
    const { P, fim, log, dir } = await servidor(t, modo === 'simples' ? { NMAP_BIN: '/nao/existe/nmap' } : {});
    // um "serviço" na porta 5900 (VNC) do 127.0.0.1 — se já estiver em uso, também serve
    const vnc = net.createServer(s => { s.on('error', () => {}); s.end(); }); vnc.on('error', () => {}); vnc.listen(5900, '127.0.0.1'); t.after(() => vnc.close());
    const g = await P('GET', '/api/rede/varredura');
    assert.strictEqual(g.s, 200);
    if (modo === 'simples') assert.strictEqual(g.j.nmap.ok, false);
    if (modo === 'nmap' && !g.j.nmap.ok) t.diagnostic('nmap não instalado: este teste usou a varredura simples');
    assert.strictEqual((await P('POST', '/api/rede/varredura', { alvo: '8.8.8.8' })).s, 400);
    assert.match((await P('POST', '/api/rede/varredura', { alvo: '10.0.0.0/16' })).j.erro, /grande demais/);
    // cadastro: SELB e ficha com o IP 127.0.0.1 aparecem no resultado
    assert.strictEqual((await P('PUT', '/api/receb-selbs/SELB900', { marca: 'Epson', modelo: 'WF-C5790', ip: '127.0.0.1', local: 'UBS Teste' })).s, 200);
    const pv = await P('POST', '/api/rede/varredura', { alvo: '127.0.0.1', tipo: 'portas', local: 'UBS Teste' });
    assert.strictEqual(pv.s, 202, JSON.stringify(pv.j));
    const v = await fim(pv.j.id);
    assert.strictEqual(v.estado, 'concluida', JSON.stringify(v) + '\n' + log());
    assert.strictEqual(v.hosts.length, 1);
    const h = v.hosts[0];
    assert.strictEqual(h.ip, '127.0.0.1');
    assert.ok(h.portas.some(p => p.porta === 5900), 'porta 5900 aberta: ' + JSON.stringify(h));
    assert.deepStrictEqual(h.cadastro.map(c => c.tipo + ':' + c.id), ['selb:SELB900']);
    // faixa com vários IPs (no 127.x todos respondem)
    const pf = await P('POST', '/api/rede/varredura', { alvo: '127.0.0.1-127.0.0.3' });
    const vf = await fim(pf.j.id);
    assert.deepStrictEqual([vf.estado, vf.hosts.map(x => x.ip)], ['concluida', ['127.0.0.1', '127.0.0.2', '127.0.0.3']], JSON.stringify(vf));
    // uma por vez; cancelar
    const longa = await P('POST', '/api/rede/varredura', { alvo: '127.0.0.1-127.0.3.254', tipo: 'portas' });
    assert.strictEqual(longa.s, 202);
    const outra = await P('POST', '/api/rede/varredura', { alvo: '127.0.0.1' });
    assert.strictEqual(outra.s, 409);
    assert.strictEqual((await P('GET', '/api/rede/varredura')).j.andamento.id, longa.j.id);
    assert.strictEqual((await P('DELETE', '/api/rede/varredura/' + longa.j.id)).s, 200);
    const c = await fim(longa.j.id);
    assert.ok(['cancelada', 'concluida'].includes(c.estado), c.estado);
    // histórico, sugestão de faixa pelo local e auditoria
    const g2 = (await P('GET', '/api/rede/varredura')).j;
    assert.strictEqual(g2.andamento, null);
    assert.deepStrictEqual(g2.varreduras.map(x => x.id), [longa.j.id, pf.j.id, pv.j.id]);
    assert.ok(!('hosts' in g2.varreduras[0]), 'a lista não leva os resultados');
    assert.deepStrictEqual(g2.sugestoes.find(s => s.local === 'UBS Teste').faixas, ['127.0.0.0/24']);
    const aud = fs.readFileSync(path.join(dir, 'audit.log'), 'utf8');
    assert.ok(/rede_varredura/.test(aud));
    assert.ok(!/TypeError|ReferenceError/.test(log()), log());
  });
}
