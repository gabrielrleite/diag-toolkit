'use strict';
// Coletor da unidade de ponta a ponta: Central + impressora SNMP falsa + caixa postal (ntfy) falsa.
//  1) envelope montado aqui (o mesmo formato do coletor) entregue direto: leitura, estado, adulteração, repetição;
//  2) o coletor de verdade (coletor-impressoras.ps1) pela caixa postal e direto, se houver PowerShell
//     (pwsh no Linux/CI; no Windows o workflow Scripts do Windows roda o Windows PowerShell 5.1).
// A impressora da unidade usa o mesmo IP de uma impressora da rede principal (127.0.0.1): não podem se misturar.
const test = require('node:test'), assert = require('assert');
const fs = require('fs'), os = require('os'), path = require('path'), net = require('net'), { spawn, spawnSync } = require('child_process');
const zipler = require('../zipler');
const cifra = require('../coletor-cifra');
const snmp = require('../snmp');
const { agente } = require('./snmp-agente');
const { ntfyFalso } = require('./ntfy-falso');

const portaLivre = () => new Promise(ok => { const s = net.createServer().listen(0, () => { const p = s.address().port; s.close(() => ok(p)); }); });
const B = '1.3.6.1.2.1.43.11.1.1';
const EPSON = [['1.3.6.1.2.1.1.1.0', 's', 'EPSON Built-in 11b/g/n Print Server'], ['1.3.6.1.2.1.25.3.2.1.3.1', 's', 'EPSON WF-C5790 Series'], ['1.3.6.1.2.1.43.5.1.1.17.1', 's', 'X3BQ001234'],
  ...['Black', 'Cyan', 'Magenta', 'Yellow'].flatMap((c, k) => [[`${B}.4.1.${k + 1}`, 'i', 3], [`${B}.5.1.${k + 1}`, 'i', 5], [`${B}.6.1.${k + 1}`, 's', c + ' Ink'], [`${B}.8.1.${k + 1}`, 'i', 100], [`${B}.9.1.${k + 1}`, 'i', [62, 18, 40, 4][k]]]),
  ['1.3.6.1.2.1.43.10.2.1.3.1.1', 'i', 7], ['1.3.6.1.2.1.43.10.2.1.4.1.1', 'i', 48213]];
function acharPwsh() {
  for (const c of [process.env.PWSH, 'pwsh', 'powershell']) {
    if (!c) continue;
    const r = spawnSync(c, ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.Major'], { encoding: 'utf8' });
    if (r.status === 0) return c;
  }
  return '';
}

test('coletor da unidade: envelope, caixa postal e o coletor de verdade', { timeout: 180000 }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'diag-col-')), porta = await portaLivre();
  const ntfy = await ntfyFalso(), caixa = `http://127.0.0.1:${ntfy.address().port}`;
  const imp = await agente(EPSON);
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, DATA_DIR: dir, PORT: String(porta), UPLOAD_TOKEN: 'x', READ_TOKEN: '', MONITOR_MIN: '0', SUPRIMENTOS_HORAS: '0', ALERTA_WEBHOOK: '', OCR_URL: '', BACKUP_DESLIGADO: '1',
      COLETOR_NTFY: caixa, COLETOR_POLL_S: '2' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; srv.stdout.on('data', d => { log += d; }); srv.stderr.on('data', d => { log += d; });
  const base = `http://127.0.0.1:${porta}`;
  t.after(() => { if (srv.exitCode != null) console.log('servidor parou:\n' + log); srv.kill(); ntfy.close(); imp.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  for (let i = 0; i < 100; i++) { try { await fetch(base + '/api/info'); break; } catch { await new Promise(r => setTimeout(r, 100)); } }
  let token = '';
  const P = async (m, c, corpo, cab = {}) => {
    const h = { ...cab }; if (token) h['X-Token'] = token;
    let body; if (corpo !== undefined) { body = typeof corpo === 'string' ? corpo : JSON.stringify(corpo); h['Content-Type'] = h['Content-Type'] || 'application/json'; }
    const r = await fetch(base + c, { method: m, headers: h, body }); const buf = Buffer.from(await r.arrayBuffer());
    let j; try { j = JSON.parse(buf.toString('utf8')); } catch { j = buf; }
    return { s: r.status, j };
  };
  const espera = async (fn, ms = 20000) => { const fim = Date.now() + ms; for (;;) { const v = await fn(); if (v || Date.now() > fim) return v; await new Promise(r => setTimeout(r, 300)); } };
  await P('POST', '/api/usuarios', { login: 'admin', nome: 'Admin', senha: 'senha-forte-1', admin: true });
  token = (await P('POST', '/api/sessao', { login: 'admin', senha: 'senha-forte-1' })).j.token;

  // unidade e impressoras: a da unidade com o MESMO IP de uma da rede principal
  const un = await P('POST', '/api/coletores', { nome: 'UBS Vila Nova' });
  assert.strictEqual(un.s, 201); const id = un.j.id;
  assert.strictEqual((await P('POST', '/api/coletores', { nome: 'ubs vila nova' })).s, 409);
  assert.strictEqual((await P('PUT', '/api/receb-selbs/SELB100', { marca: 'HP', ip: '127.0.0.1' })).s, 200);
  assert.strictEqual((await P('PUT', '/api/receb-selbs/SELBU1', { marca: 'Epson', ip: '127.0.0.1', coletor: id })).s, 200, 'mesmo IP em outra rede é permitido');
  assert.strictEqual((await P('PUT', '/api/receb-selbs/SELBU2', { ip: '127.0.0.1', coletor: id, novo: true })).s, 409, 'IP repetido na mesma unidade');
  assert.strictEqual((await P('PUT', '/api/receb-selbs/SELBU3', { ip: '127.0.0.2', coletor: 'ffffffffff' })).s, 400);
  assert.strictEqual((await P('DELETE', '/api/coletores/' + id)).s, 409, 'unidade com impressoras não se apaga');
  // a Central não acessa a página da impressora de unidade
  assert.strictEqual((await P('GET', '/api/suprimentos/contadores/pagina?selb=SELBU1')).s, 422);

  // a lista vai cifrada para a caixa postal (<tópico>-cfg)
  const zip = await fetch(base + `/api/coletores/${id}/pacote.zip`, { headers: { 'X-Token': token } });
  assert.strictEqual(zip.status, 200);
  const arquivos = Object.fromEntries(zipler.lerZip(Buffer.from(await zip.arrayBuffer())).map(a => [a.nome, a.dados]));
  assert.deepStrictEqual(Object.keys(arquivos).sort(), ['LEIA-ME.txt', 'coletor-impressoras.ps1', 'coletor.cfg', 'desinstalar-coletor.bat', 'instalar-coletor.bat']);
  const cfg = Object.fromEntries(arquivos['coletor.cfg'].toString().split(/\r?\n/).filter(Boolean).map(l => l.split(/=(.*)/s).slice(0, 2)));
  assert.strictEqual(cfg.ID, id); assert.strictEqual(cfg.CAIXA, caixa);
  const lista = await espera(() => { const m = (ntfy.topicos.get(cfg.TOPICO + '-cfg') || []).slice(-1)[0]; return m && cifra.abrir(m.message, cfg.CHAVE).dados; });
  assert.deepStrictEqual(lista.impressoras.map(i => [i.selb, i.ip]), [['SELBU1', '127.0.0.1']], 'a lista leva só as impressoras da unidade');

  // 1) envelope como o coletor monta, direto
  const { versao, valores } = await snmp.percorrer('127.0.0.1', 'public', snmp.RAIZES(), { porta: imp.address().port, timeout: 500 });
  const vbs = [...valores].map(([o, v]) => Buffer.isBuffer(v) ? [o, 's', v.toString('base64')] : typeof v === 'number' ? [o, 'i', v] : [o, 'n', null]);
  const leitura = { tipo: 'leitura', t: new Date().toISOString(), n: 'aa11bb22cc33', pc: 'PC-UBS', versao: '1.0', impressoras: [{ ip: '127.0.0.1', selb: 'SELBU1', t: new Date().toISOString(), online: true, via: 'ping', ms: 777, snmp: { versao, vbs } }] };
  const env = cifra.fechar(id, cfg.CHAVE, leitura);
  const r1 = await fetch(`${base}/coletor/${id}`, { method: 'POST', body: env });
  const j1 = await r1.json();
  assert.strictEqual(r1.status, 200); assert.strictEqual(cifra.abrir(j1.config, cfg.CHAVE).dados.impressoras.length, 1, 'a resposta traz a lista cifrada');
  assert.strictEqual((await (await fetch(`${base}/coletor/${id}`, { method: 'POST', body: env })).json()).repetido, true, 'o mesmo envio não entra duas vezes');
  const adulterado = env.slice(0, -6) + (env.slice(-6, -5) === 'A' ? 'B' : 'A') + env.slice(-5);
  assert.strictEqual((await fetch(`${base}/coletor/${id}`, { method: 'POST', body: adulterado })).status, 403);
  const velho = cifra.fechar(id, cfg.CHAVE, { ...leitura, n: 'dd44ee55ff66', t: '2020-01-01T00:00:00Z' });
  assert.strictEqual((await fetch(`${base}/coletor/${id}`, { method: 'POST', body: velho })).status, 422);
  const sup = (await P('GET', '/api/suprimentos')).j.selbs.SELBU1;
  assert.ok(sup && sup.ok, 'leitura do coletor gravada');
  assert.deepStrictEqual(sup.itens.filter(i => i.item !== 'outro').map(i => [i.item, i.pct]), [['preto', 62], ['azul', 18], ['magenta', 40], ['amarelo', 4]]);
  assert.strictEqual(sup.contador.total, 48213);
  const mon = (await P('GET', '/api/monitor')).j.impressoras;
  const u1 = mon.find(i => i.selb === 'SELBU1'), p100 = mon.find(i => i.selb === 'SELB100');
  assert.deepStrictEqual([u1.online, u1.unidade.nome, u1.unidade.semNoticias], [true, 'UBS Vila Nova', false]);
  // a da rede principal tem o próprio estado (o monitor da Central verifica 127.0.0.1 por conta própria; online ou não,
  // conforme a máquina): o que o coletor mandou (ms 777) vale só para a da unidade
  assert.strictEqual(u1.ms, 777);
  assert.notStrictEqual(p100.ms, 777, 'a impressora da rede principal com o mesmo IP não pode receber o estado da unidade');

  // 2) o coletor de verdade (PowerShell), se houver
  const ps = acharPwsh();
  if (!ps) { t.diagnostic('sem PowerShell: o coletor .ps1 não foi executado (o CI do Windows executa)'); return; }
  const pasta = path.join(dir, 'coletor'); fs.mkdirSync(pasta);
  for (const [n, d] of Object.entries(arquivos)) fs.writeFileSync(path.join(pasta, n), d);
  const rodar = async servidor => {
    fs.writeFileSync(path.join(pasta, 'coletor.cfg'), arquivos['coletor.cfg'].toString().replace(/SERVIDOR=.*\r?\n/, `SERVIDOR=${servidor}\r\n`) + `SNMP_PORTA=${imp.address().port}\r\n`);
    // o coletor fala com 127.0.0.1: sem proxy (no CI e em ambientes com proxy) e sem telemetria do pwsh
    const envPs = { ...process.env, NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost', POWERSHELL_TELEMETRY_OPTOUT: '1' };
    for (const k of ['HTTPS_PROXY', 'HTTP_PROXY', 'https_proxy', 'http_proxy', 'ALL_PROXY', 'all_proxy']) delete envPs[k];
    // assíncrono: a caixa postal e a impressora falsas rodam neste mesmo processo e precisam responder
    const r = await new Promise(ok => {
      const p = spawn(ps, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(pasta, 'coletor-impressoras.ps1'), '-Teste'], { env: envPs });
      let out = ''; p.stdout.on('data', d => { out += d; }); p.stderr.on('data', d => { out += d; });
      const tm = setTimeout(() => p.kill(), 90000);
      p.on('close', status => { clearTimeout(tm); ok({ status, out }); });
    });
    t.diagnostic(r.out);
    assert.strictEqual(r.status, 0, 'coletor terminou com erro:\n' + r.out);
    return r.out;
  };
  // sem caminho até a Central: vai pela caixa postal e a Central busca de lá
  const antes = (await P('GET', '/api/coletores/' + id)).j.ultimo.em;
  const s1 = await rodar('http://127.0.0.1:9');
  assert.match(s1, /caixa postal/);
  assert.ok(await espera(async () => { const u = (await P('GET', '/api/coletores/' + id)).j.ultimo; return u.em !== antes && u.via === 'caixa postal'; }), 'a Central buscou o envio na caixa postal');
  // com caminho: direto
  const s2 = await rodar(base);
  assert.match(s2, /Envio: direto/);
  const u = (await P('GET', '/api/coletores/' + id)).j.ultimo;
  assert.strictEqual(u.via, 'direto');
  const sup2 = (await P('GET', '/api/suprimentos')).j.selbs.SELBU1;
  assert.strictEqual(sup2.contador.total, 48213); assert.strictEqual(sup2.via, 'coletor');
  assert.ok(!/TypeError|ReferenceError/.test(log), log);
});
