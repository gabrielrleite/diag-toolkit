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
  assert.deepStrictEqual(regraDaRota('/api/rede/roteadores', 'GET'), { mods: ['rede.varredura', 'rede.roteadores'], nivel: 1 });
  assert.deepStrictEqual(regraDaRota('/api/rede/roteadores', 'POST'), { mods: ['rede.roteadores'], nivel: 2 });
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

test('roteadores: sinais e confiança', () => {
  const { sinaisRoteador, marcarConfianca, normMac } = require('../rotas/rede');
  assert.strictEqual(normMac('64-d1-54-12-34-56'), '64:D1:54:12:34:56');
  assert.strictEqual(normMac('64d1.5412.3456'), '64:D1:54:12:34:56');
  assert.strictEqual(normMac('00:00:00:00:00:00'), '');
  assert.ok(sinaisRoteador({ ip: '192.168.1.1', fabricante: 'Routerboard.com', portas: [{ porta: 8291 }] }));
  assert.ok(sinaisRoteador({ ip: '192.168.1.20', portas: [], snmp: { encaminha: true, descr: '', nome: '', servicos: 0, macs: [] } }));
  assert.strictEqual(sinaisRoteador({ ip: '192.168.1.1', fabricante: 'TP-LINK', portas: [{ porta: 9100 }] }), null, 'impressora no .1 não é roteador');
  assert.strictEqual(sinaisRoteador({ ip: '192.168.1.1', fabricante: '', portas: [{ porta: 80 }] }), null, 'só o .1 não basta');
  // casos de uma rede real: TP-Link que o nmap vê como "general purpose" (Linux) é roteador; telefone IP com a porta 7547,
  // relógio de ponto e impressora que o nmap chama de roteador não são
  const tp = { ip: '192.168.13.8', portas: [{ porta: 80 }, { porta: 443 }], web: { resumo: 'TP-LINK HTTPD/1.0', texto: 'TP-LINK HTTPD/1.0' }, so: { tipo: 'general purpose', precisao: 95 } };
  assert.ok(sinaisRoteador(tp), 'TP-Link com Linux');
  const fone = { ip: '192.168.13.23', portas: [{ porta: 22 }, { porta: 80 }, { porta: 443 }, { porta: 7547 }], web: { resumo: 'GRP2601', texto: 'GRP2601' }, so: { tipo: 'general purpose', precisao: 95 } };
  assert.strictEqual(sinaisRoteador(fone), null, 'telefone Grandstream');
  assert.strictEqual(sinaisRoteador({ ip: '192.168.13.9', portas: [{ porta: 80 }], web: { resumo: 'R WebServer - REP', texto: 'R WebServer - REP' } }), null, 'relógio de ponto');
  // câmeras e gravadores Intelbras: a marca sozinha não faz roteador; portas de vídeo e páginas de câmera descartam
  const intel = (texto, portas = [{ porta: 80 }]) => ({ ip: '192.168.13.230', portas, web: { resumo: texto, texto } });
  assert.strictEqual(sinaisRoteador(intel('Intelbras')), null, 'só a marca Intelbras');
  assert.strictEqual(sinaisRoteador({ ...intel('Intelbras'), ip: '192.168.13.1' }), null, 'Intelbras no .1');
  assert.strictEqual(sinaisRoteador(intel('WEB SERVICE · Intelbras')), null, 'página de câmera');
  assert.strictEqual(sinaisRoteador(intel('Intelbras', [{ porta: 80 }, { porta: 554 }, { porta: 37777 }])), null, 'portas de vídeo');
  assert.strictEqual(sinaisRoteador({ ip: '192.168.13.231', fabricante: 'Intelbras', portas: [{ porta: 80 }] }), null, 'placa Intelbras');
  assert.ok(sinaisRoteador(intel('Intelbras Twibi Giga')), 'roteador Intelbras (Twibi)');
  assert.ok(sinaisRoteador(intel('Intelbras · Wireless Router')), 'roteador Intelbras (página de roteador)');
  assert.strictEqual(sinaisRoteador({ ip: '192.168.13.106', portas: [{ porta: 9100 }, { porta: 631 }], so: { tipo: 'router', fabricante: 'Linksys', familia: 'embedded', precisao: 85 } }), null, 'impressora');
  const hosts = [
    { ip: '10.0.0.1', mac: 'AA:AA:AA:AA:AA:01', portas: [], roteador: { motivos: [] } },
    { ip: '10.0.0.2', mac: '', portas: [], snmp: { macs: ['AA:AA:AA:AA:AA:02'] }, roteador: { motivos: [] } },
    { ip: '10.0.0.3', mac: 'BB:BB:BB:BB:BB:03', portas: [], roteador: { motivos: [] } },
    { ip: '10.0.0.4', mac: '', portas: [], roteador: { motivos: [] } },
    { ip: '10.0.0.5', mac: '', portas: [], roteador: { motivos: [] } },
    { ip: '10.0.0.6', mac: '', portas: [] }];
  const lista = [{ id: 'a', nome: 'A', mac: 'AA:AA:AA:AA:AA:01', ip: '10.0.0.9' }, { id: 'b', nome: 'B', mac: 'AA:AA:AA:AA:AA:02', ip: '' },
    { id: 'c', nome: 'C', mac: 'CC:CC:CC:CC:CC:03', ip: '10.0.0.3' }, { id: 'd', nome: 'D', mac: '', ip: '10.0.0.4' }];
  const r = marcarConfianca(hosts, lista);
  assert.deepStrictEqual(r.hosts.map(h => h.confianca && [h.confianca.estado, h.confianca.por || '', h.confianca.id || '']),
    [['confiavel', 'mac', 'a'], ['confiavel', 'mac', 'b'], ['mac_diferente', '', 'c'], ['confiavel', 'ip', 'd'], ['desconhecido', '', ''], undefined]);
  assert.match(r.hosts[0].confianca.aviso, /10\.0\.0\.9/, 'mudou de IP');
  assert.deepStrictEqual(r.roteadores, { desconhecidos: 1, macDiferente: 1 });
});

test('roteador de ponta a ponta: SNMP, não cadastrado, confiável pelo MAC e MAC diferente', { timeout: 120000 }, async t => {
  const { agente } = require('./snmp-agente');
  const rot = await agente([['1.3.6.1.2.1.1.1.0', 's', 'RouterOS RB4011iGS+'], ['1.3.6.1.2.1.1.5.0', 's', 'rb-secretaria'], ['1.3.6.1.2.1.1.7.0', 'i', 78],
    ['1.3.6.1.2.1.2.2.1.6.1', 'x', '64d154123456'], ['1.3.6.1.2.1.2.2.1.6.2', 'x', '64d154123457'], ['1.3.6.1.2.1.4.1.0', 'i', 1],
    ['1.3.6.1.2.1.4.22.1.2.1.127.0.0.6', 'x', 'aabbccddee06']], { comunidade: 'segredo', host: '127.0.0.5' });
  t.after(() => rot.close());
  // 127.0.0.5/.6: longe do 127.0.0.1, onde outros testes abrem a porta 9100 (impressora) ao mesmo tempo
  const { P, fim, log, dir } = await servidor(t, { SNMP_PORTA: String(rot.address().port), REDE_WEB_PORTAS: String(await portaLivre()) });
  const varrer = async () => { const p = await P('POST', '/api/rede/varredura', { alvo: '127.0.0.5-127.0.0.6', comunidade: 'segredo' }); assert.strictEqual(p.s, 202, JSON.stringify(p.j)); return fim(p.j.id); };
  const v1 = await varrer();
  const h1 = v1.hosts[0];
  assert.ok(h1.roteador, 'identificado como roteador: ' + JSON.stringify(h1) + '\n' + log());
  assert.ok(h1.roteador.motivos.some(m => /ipForwarding/.test(m)) && h1.roteador.motivos.some(m => /RouterOS/.test(m)));
  assert.deepStrictEqual([h1.provavel, h1.snmp.nome, h1.snmp.macs], ['roteador', 'rb-secretaria', ['64:D1:54:12:34:56', '64:D1:54:12:34:57']]);
  assert.deepStrictEqual(h1.confianca, { estado: 'desconhecido' });
  assert.deepStrictEqual([v1.hosts[1].ip, v1.hosts[1].mac, v1.hosts[1].macFonte], ['127.0.0.6', 'AA:BB:CC:DD:EE:06', 'tabela ARP de 127.0.0.5'], 'MAC pela tabela ARP do roteador');
  assert.deepStrictEqual([v1.diag.snmpResponderam, v1.diag.arpRoteadores], [1, ['127.0.0.5']]);
  assert.ok(!fs.readFileSync(path.join(dir, 'rede', 'varreduras.json'), 'utf8').includes('segredo'), 'a comunidade não fica guardada');
  assert.deepStrictEqual((await P('GET', '/api/rede/varredura')).j.varreduras[0].roteadores, { desconhecidos: 1, macDiferente: 0 });
  // cadastro dos confiáveis: validação, duplicado, e a varredura antiga passa a mostrar "confiável" (calculado na hora)
  assert.strictEqual((await P('POST', '/api/rede/roteadores', { nome: 'X', mac: 'zz:zz' })).s, 400);
  assert.strictEqual((await P('POST', '/api/rede/roteadores', { nome: 'X' })).s, 400);
  const c = await P('POST', '/api/rede/roteadores', { nome: 'MikroTik da Secretaria', mac: '64-d1-54-12-34-57', ip: '127.0.0.5', local: 'Secretaria' });
  assert.strictEqual(c.s, 201); assert.strictEqual(c.j.mac, '64:D1:54:12:34:57');
  assert.strictEqual((await P('POST', '/api/rede/roteadores', { nome: 'Outro', mac: '64:D1:54:12:34:57' })).s, 409);
  const antiga = (await P('GET', '/api/rede/varredura/' + v1.id)).j.hosts[0].confianca;
  assert.deepStrictEqual([antiga.estado, antiga.por, antiga.nome], ['confiavel', 'mac', 'MikroTik da Secretaria']);
  // nova varredura anota "visto pela última vez"
  const v2 = await varrer();
  assert.strictEqual(v2.hosts[0].confianca.estado, 'confiavel');
  const lista = (await P('GET', '/api/rede/roteadores')).j.roteadores;
  assert.deepStrictEqual([lista.length, lista[0].visto && lista[0].visto.ip, lista[0].visto && lista[0].visto.varredura], [1, '127.0.0.5', v2.id]);
  // o confiável do IP tem outro MAC: alerta
  assert.strictEqual((await P('PUT', '/api/rede/roteadores/' + c.j.id, { nome: 'MikroTik da Secretaria', mac: '00:11:22:33:44:55', ip: '127.0.0.5' })).s, 200);
  const md = (await P('GET', '/api/rede/varredura/' + v2.id)).j.hosts[0].confianca;
  assert.strictEqual(md.estado, 'mac_diferente'); assert.match(md.aviso, /00:11:22:33:44:55/);
  assert.strictEqual((await P('DELETE', '/api/rede/roteadores/' + c.j.id)).s, 200);
  assert.deepStrictEqual((await P('GET', '/api/rede/roteadores')).j.roteadores, []);
  const aud = fs.readFileSync(path.join(dir, 'audit.log'), 'utf8');
  assert.ok(/rede_roteador_confiavel/.test(aud) && /rede_roteador_alterado/.test(aud) && /rede_roteador_removido/.test(aud));
  // "Testar" do gateway: responde, o que é e quantos MACs; comunidade errada; IP público recusado
  const tg = await P('POST', '/api/rede/snmp-teste', { ip: '127.0.0.5', comunidade: 'segredo' });
  assert.deepStrictEqual([tg.s, tg.j.ok, tg.j.descr, tg.j.arp, tg.j.exemplo], [200, true, 'RouterOS RB4011iGS+', 1, ['127.0.0.6 → AA:BB:CC:DD:EE:06']]);
  assert.deepStrictEqual([(await P('POST', '/api/rede/snmp-teste', { ip: '127.0.0.5', comunidade: 'errada' })).j.ok], [false]);
  assert.strictEqual((await P('POST', '/api/rede/snmp-teste', { ip: '8.8.8.8' })).s, 400);
  // gateway informado (fora da faixa varrida): MAC do 127.0.0.6 pela tabela ARP dele; IP público recusado
  assert.strictEqual((await P('POST', '/api/rede/varredura', { alvo: '127.0.0.6', gateway: '8.8.8.8' })).s, 400);
  const pg = await P('POST', '/api/rede/varredura', { alvo: '127.0.0.6', comunidade: 'segredo', gateway: '127.0.0.5' });
  const vg = await fim(pg.j.id);
  assert.deepStrictEqual([vg.hosts[0].mac, vg.hosts[0].macFonte, vg.diag.gateway], ['AA:BB:CC:DD:EE:06', 'tabela ARP de 127.0.0.5', { ip: '127.0.0.5', entradas: 1 }]);
  // sem a comunidade certa: sem SNMP nem outro sinal, não é roteador
  const p3 = await P('POST', '/api/rede/varredura', { alvo: '127.0.0.5', comunidade: 'errada' });
  const v3 = await fim(p3.j.id);
  assert.ok(!v3.hosts[0].snmp && !v3.hosts[0].roteador, JSON.stringify(v3.hosts[0]));
  assert.ok(!/TypeError|ReferenceError/.test(log()), log());
});

test('roteador sem SNMP: pela página de administração; impressora com página web não vira roteador', { timeout: 120000 }, async t => {
  const http = require('http'), pw = await portaLivre();
  const rot = http.createServer((q, r) => { r.writeHead(401, { 'WWW-Authenticate': 'Basic realm="TP-LINK Wireless N Router WR840N"', 'Content-Type': 'text/html' }); r.end('<html><title>Login</title></html>'); });
  const imp = http.createServer((q, r) => { r.writeHead(200, { 'Content-Type': 'text/html' }); r.end('<html><title>EPSON WF-C5790 Series</title><p>Router</p></html>'); });
  // redireciona para a página de login, onde está o modelo (como muitos TP-Link e Intelbras)
  const red = http.createServer((q, r) => { if (q.url === '/') { r.writeHead(302, { Location: '/webpages/login.html', Server: 'TP-LINK HTTPD/1.0' }); return r.end(); } r.writeHead(200, { 'Content-Type': 'text/html' }); r.end('<title>Archer C6</title>'); });
  await new Promise(ok => rot.listen(pw, '127.0.0.7', ok)); await new Promise(ok => imp.listen(pw, '127.0.0.8', ok)); await new Promise(ok => red.listen(pw, '127.0.0.9', ok));
  t.after(() => { rot.close(); imp.close(); red.close(); });
  const { P, fim, log } = await servidor(t, { REDE_WEB_PORTAS: String(pw), SNMP_PORTA: String(await portaLivre()) });
  const p = await P('POST', '/api/rede/varredura', { alvo: '127.0.0.7-127.0.0.9' });
  const v = await fim(p.j.id);
  const [r7, r8, r9] = v.hosts;
  assert.ok(r9.roteador && /Archer C6 · TP-LINK HTTPD/.test(r9.web.resumo), 'seguiu o redirecionamento: ' + JSON.stringify(r9));
  assert.strictEqual(r8.provavel, 'impressora');
  assert.ok(r7.roteador && r7.roteador.motivos.some(m => /página de administração: .*TP-LINK Wireless N Router WR840N/.test(m)), JSON.stringify(r7) + '\n' + log());
  assert.deepStrictEqual([r7.provavel, r7.confianca && r7.confianca.estado], ['roteador', 'desconhecido']);
  assert.ok(!r8.roteador, 'impressora não é roteador: ' + JSON.stringify(r8));
  assert.match(r8.web.resumo, /EPSON/);
  assert.deepStrictEqual([v.diag.web, v.diag.snmpResponderam], [3, 0]);
});

test('nmap -O: classe do equipamento', () => {
  const { lerXmlNmap, sinaisRoteador } = require('../rotas/rede');
  const [h] = lerXmlNmap(`<host><status state="up"/><address addr="192.168.5.20" addrtype="ipv4"/><ports><port protocol="tcp" portid="80"><state state="open"/></port></ports>
    <os><osmatch name="MikroTik RouterOS 6.X" accuracy="96"><osclass type="router" vendor="MikroTik" osfamily="RouterOS" osgen="6.X" accuracy="96"/></osmatch>
    <osmatch name="Linux 3.X" accuracy="90"><osclass type="general purpose" vendor="Linux" osfamily="Linux" osgen="3.X" accuracy="90"/></osmatch></os></host>`);
  assert.deepStrictEqual(h.so, { tipo: 'router', fabricante: 'MikroTik', familia: 'RouterOS', precisao: 96, nome: 'MikroTik RouterOS 6.X' });
  assert.ok(sinaisRoteador(h).some(m => /nmap: router MikroTik RouterOS \(96%\)/.test(m)));
});

test('ARP pela tabela nova (ipNetToPhysical) quando a antiga não existe', { timeout: 60000 }, async t => {
  const { agente } = require('./snmp-agente');
  const gw = await agente([['1.3.6.1.2.1.1.1.0', 's', 'Huawei S5735'], ['1.3.6.1.2.1.4.35.1.4.12.1.4.127.0.0.6', 'x', '00e0fc000006']], { comunidade: 'c', host: '127.0.0.5' });
  t.after(() => gw.close());
  const { P } = await servidor(t, { SNMP_PORTA: String(gw.address().port) });
  const r = await P('POST', '/api/rede/snmp-teste', { ip: '127.0.0.5', comunidade: 'c' });
  assert.deepStrictEqual([r.j.ok, r.j.arp, r.j.exemplo], [true, 1, ['127.0.0.6 → 00:E0:FC:00:00:06']]);
});

test('MAC pela tabela ARP do servidor (cópia do serviço arp-host) e fabricante pela lista do nmap', { timeout: 60000 }, async t => {
  const arq = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'diag-arp-')), 'arp');
  fs.writeFileSync(arq, 'IP address       HW type     Flags       HW address            Mask     Device\n'
    + '127.0.0.5        0x1         0x2         64:d1:54:aa:bb:cc     *        eth0\n'
    + '127.0.0.6        0x1         0x0         00:00:00:00:00:00     *        eth0\n');
  t.after(() => fs.rmSync(path.dirname(arq), { recursive: true, force: true }));
  const { P, fim } = await servidor(t, { REDE_ARP_HOST: arq, REDE_WEB_PORTAS: String(await portaLivre()), SNMP_PORTA: String(await portaLivre()) });
  const v = await fim((await P('POST', '/api/rede/varredura', { alvo: '127.0.0.5-127.0.0.6' })).j.id);
  const [h5, h6] = v.hosts;
  assert.deepStrictEqual([h5.mac, h5.macFonte, h6.mac], ['64:D1:54:AA:BB:CC', 'tabela ARP do servidor', ''], 'incompleta (flags 0x0) não conta');
  assert.deepStrictEqual([v.diag.arpServidor.lida, v.diag.arpServidor.macs, v.diag.arpServidor.entradas, v.diag.arpServidor.completas], ['host', 1, 2, 1]);
  if (fs.existsSync('/usr/share/nmap/nmap-mac-prefixes')) assert.match(h5.fabricante, /Routerboard/i, 'fabricante pela lista do nmap');
});

test('MAC de outras redes: NetBIOS (PC Windows) e SNMP do próprio equipamento', { timeout: 60000 }, async t => {
  const dgram = require('dgram');
  // PC Windows simulado: resposta NBSTAT com o mesmo formato do Windows (nomes de 18 bytes + MAC + estatísticas)
  const pc = dgram.createSocket('udp4');
  pc.on('message', (q, r) => {
    const nome = (n, suf, flags) => Buffer.concat([Buffer.from(n.padEnd(15, ' '), 'latin1'), Buffer.from([suf, flags, 0])]);
    const dados = Buffer.concat([Buffer.from([2]), nome('PREFEITURA', 0x00, 0x84), nome('PC-RH-01', 0x00, 0x04), Buffer.from('d4be d9 12 34 56'.replace(/ /g, ''), 'hex'), Buffer.alloc(40)]);
    const rr = Buffer.alloc(10); rr.writeUInt16BE(0x21, 0); rr.writeUInt16BE(1, 2); rr.writeUInt16BE(dados.length, 8);
    const cab = Buffer.from([q[0], q[1], 0x84, 0, 0, 0, 0, 1, 0, 0, 0, 0]);
    pc.send(Buffer.concat([cab, q.subarray(12, 12 + 34), rr, dados]), r.port, r.address);
  });
  await new Promise(ok => pc.bind(0, '127.0.0.6', ok));
  // impressora/switch com SNMP: o MAC da placa que tem o IP (ipAddrTable -> ifIndex 2)
  const { agente } = require('./snmp-agente');
  const eq = await agente([['1.3.6.1.2.1.2.2.1.6.1', 'x', '000000000000'], ['1.3.6.1.2.1.2.2.1.6.2', 'x', '0026ab778899'], ['1.3.6.1.2.1.4.20.1.2.127.0.0.7', 'i', 2]], { host: '127.0.0.7' });
  t.after(() => { pc.close(); eq.close(); });
  const { P, fim } = await servidor(t, { REDE_NBSTAT_PORTA: String(pc.address().port), SNMP_PORTA: String(eq.address().port), REDE_WEB_PORTAS: String(await portaLivre()),
    REDE_ARP_HOST: path.join(os.tmpdir(), 'nao-existe-arp') });
  const v = await fim((await P('POST', '/api/rede/varredura', { alvo: '127.0.0.6-127.0.0.7' })).j.id);
  const [h6, h7] = v.hosts;
  // o nome reverso (DNS) do 127.0.0.6 varia de máquina para máquina ("localhost" no runner do GitHub): o nome NetBIOS fica no campo próprio
  assert.deepStrictEqual([h6.mac, h6.macFonte, h6.netbios], ['D4:BE:D9:12:34:56', 'NetBIOS do próprio equipamento', 'PC-RH-01'], JSON.stringify(h6));
  assert.deepStrictEqual([h7.mac, h7.macFonte], ['00:26:AB:77:88:99', 'SNMP do próprio equipamento'], JSON.stringify(h7));
  assert.deepStrictEqual([v.diag.macsNetbios, v.diag.macsSnmpEquip], [1, 1]);
});

test('câmera ONVIF e aparelho UPnP: identificação e MAC pelo identificador; locais unificados nas sugestões', { timeout: 60000 }, async t => {
  const dgram = require('dgram');
  const udp = async (host, resposta, porta = 0) => {
    const s = dgram.createSocket('udp4'); s.on('message', (q, r) => s.send(Buffer.from(resposta(q.toString())), r.port, r.address));
    await new Promise(ok => s.bind(porta, host, ok)); t.after(() => s.close()); return s.address().port;
  };
  // câmera Dahua/Intelbras: ProbeMatch com escopos (marca, modelo) e o MAC no fim do identificador
  const pw = await udp('127.0.0.8', q => /Probe/.test(q) ? '<?xml version="1.0"?><SOAP-ENV:Envelope><SOAP-ENV:Body><d:ProbeMatches><d:ProbeMatch>'
    + '<wsa:EndpointReference><wsa:Address>urn:uuid:4c2c1f3a-0000-1000-8000-3cef8c112233</wsa:Address></wsa:EndpointReference>'
    + '<d:Scopes>onvif://www.onvif.org/type/video_encoder onvif://www.onvif.org/name/Intelbras onvif://www.onvif.org/hardware/VIP%201230%20B</d:Scopes>'
    + '</d:ProbeMatch></d:ProbeMatches></SOAP-ENV:Body></SOAP-ENV:Envelope>' : '');
  // aparelho UPnP com o MAC no fim do USN (Hikvision) e outro com identificador sem MAC
  const pu = await udp('127.0.0.9', q => /M-SEARCH/.test(q) ? 'HTTP/1.1 200 OK\r\nSERVER: Linux/3.0 UPnP/1.0 Hikvision\r\nUSN: uuid:a1b2c3d4-0000-0000-0000-bcad28445566::upnp:rootdevice\r\n\r\n' : '');
  // câmera Intelbras real: endereço "uuid:..." sem o "urn:" (como na varredura da rede de produção)
  await udp('127.0.0.11', q => /Probe/.test(q) ? '<SOAP-ENV:Envelope><SOAP-ENV:Body><d:ProbeMatches><d:ProbeMatch><wsa:EndpointReference>'
    + '<wsa:Address>uuid:7b2e5c10-1dd2-11b2-a105-e0508b112233</wsa:Address></wsa:EndpointReference>'
    + '<d:Scopes>onvif://www.onvif.org/name/IntelBras onvif://www.onvif.org/hardware/VIP-1430-B-G2</d:Scopes></d:ProbeMatch></d:ProbeMatches></SOAP-ENV:Body></SOAP-ENV:Envelope>' : '', pw);
  await udp('127.0.0.10', q => /M-SEARCH/.test(q) ? 'HTTP/1.1 200 OK\r\nSERVER: X\r\nUSN: uuid:00000000-0000-0000-0000-000000000000::upnp:rootdevice\r\n\r\n' : '');
  const { P, fim, dir } = await servidor(t, { REDE_WSD_PORTA: String(pw), REDE_SSDP_PORTA: String(pu), REDE_WEB_PORTAS: String(await portaLivre()),
    SNMP_PORTA: String(await portaLivre()), REDE_ARP_HOST: path.join(os.tmpdir(), 'nao-existe-arp') });
  const v = await fim((await P('POST', '/api/rede/varredura', { alvo: '127.0.0.8-127.0.0.11' })).j.id);
  const [c8, u9, x10, c11] = v.hosts;
  assert.strictEqual(c11.onvif.uuid, '7b2e5c10-1dd2-11b2-a105-e0508b112233', 'uuid sem o "urn:" (Intelbras)');
  assert.deepStrictEqual([c8.onvif.nome, c8.onvif.modelo, c8.onvif.uuid, c8.provavel, !!c8.roteador], ['Intelbras', 'VIP 1230 B', '4c2c1f3a-0000-1000-8000-3cef8c112233', 'câmera/gravador', false]);
  assert.match(c8.onvif.escopos, /onvif:\/\/www\.onvif\.org\/hardware\/VIP 1230 B/);
  assert.strictEqual(x10.mac, '', 'identificador sem MAC de fabricante conhecido não vira MAC');
  if (fs.existsSync('/usr/share/nmap/nmap-mac-prefixes')) {
    assert.deepStrictEqual([c8.mac, c8.macFonte], ['3C:EF:8C:11:22:33', 'identificador ONVIF (provável)']);
    assert.deepStrictEqual([u9.mac, u9.macFonte, u9.upnp.servidor], ['BC:AD:28:44:55:66', 'identificador UPnP (provável)', 'Linux/3.0 UPnP/1.0 Hikvision']);
    assert.deepStrictEqual([c11.mac, c11.macFonte], ['E0:50:8B:11:22:33', 'identificador ONVIF (provável)']);
    assert.deepStrictEqual([v.diag.macsOnvif, v.diag.macsUpnp], [2, 1]);
  }
  // sugestões: sublocal entra no principal; principais com as mesmas faixas viram uma opção
  fs.mkdirSync(path.join(dir, 'recebimentos'), { recursive: true });
  const loc = (id, nome, pai = '') => ({ id, nome, pai });
  const arqLocais = require('../rotas/locais.js') && path.join(dir, 'recebimentos', 'locais.json');
  for (const [s, local, ip] of [['S1', 'UBS Centro', '10.9.1.5'], ['S2', 'Sala 2 da UBS Centro', '10.9.1.6'], ['S3', 'CAPS', '10.9.1.7'], ['S4', 'Escola Norte', '10.9.2.8']])
    assert.strictEqual((await P('PUT', '/api/receb-selbs/' + s, { marca: 'Epson', ip, local })).s, 200);
  const db = JSON.parse(fs.readFileSync(arqLocais, 'utf8'));
  const id = n => db.locais.find(l => l.nome === n).id;
  db.locais.find(l => l.nome === 'Sala 2 da UBS Centro').pai = id('UBS Centro');
  fs.writeFileSync(arqLocais, JSON.stringify(db));
  const sug = (await P('GET', '/api/rede/varredura')).j.sugestoes;
  assert.deepStrictEqual(sug.map(x => [x.local, x.faixas]), [['CAPS / UBS Centro', ['10.9.1.0/24']], ['Escola Norte', ['10.9.2.0/24']]], JSON.stringify(sug));
});
