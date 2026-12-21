'use strict';
/*
  Roteiro de ponta a ponta da API (usado por api.test.js).

  Sobe o servidor de verdade (server.js) com uma pasta de dados vazia e percorre as rotas na ordem em que uma
  pessoa usaria a Central: modo aberto -> cria o administrador -> cadastros (locais, SELBs, estoque) ->
  etiquetas numeradas -> ficha de equipamento -> consulta do PC -> coletas e anexos -> laudos -> usuários com
  permissão limitada -> visitante -> pedidos malformados.

  Cada passo vira uma linha { passo, status, corpo } com o corpo "normalizado" (datas, ids e tokens trocados
  por marcadores), para que duas execuções possam ser comparadas: é assim que se confere que uma
  reorganização do código não mudou o comportamento (node test/api-roteiro.js > antes.txt; ... > depois.txt).
*/
const { spawn } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path'), net = require('net');
const zipler = require('../zipler.js');

const portaLivre = () => new Promise(ok => { const s = net.createServer().listen(0, () => { const p = s.address().port; s.close(() => ok(p)); }); });

// troca o que muda a cada execução por marcadores estáveis
function normalizar(v, chave = '') {
  if (Array.isArray(v)) return v.map(x => normalizar(x, chave));
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map(k => [k, normalizar(v[k], k)]));
  if (chave === 'porta' && typeof v === 'number') return '<porta>';
  if (typeof v !== 'string') return v;
  if (/^(token|codigo|sessao|ticket|sha256|sha|id|aid|lote)$/i.test(chave) && v) return '<' + chave + '>';
  return v
    .replace(/[^\s"]*diag-api-[A-Za-z0-9]+/g, '<pasta>')
    .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z/g, '<data>')
    .replace(/\b\d{8}T\d{6}Z-[0-9a-f]{6}\b/g, '<coleta>')
    .replace(/\b\d{8}-[0-9a-f]{6}\b/g, '<id>')
    .replace(/\b[0-9a-f]{10,64}\b/g, '<hex>')
    .replace(/\b[A-Z2-9]{5}-[A-Z2-9]{5}\b/g, '<codigo>');
}

async function roteiro({ log = () => {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'diag-api-'));
  const porta = await portaLivre();
  // site da impressora (para a captura da página de contadores): responde no IP do SELB777 (127.0.0.1)
  const portaImp = await portaLivre();
  const impWeb = require('http').createServer((rq, rs) => {
    if (rq.url === '/contadores.html') { rs.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); return rs.end('<html><body><table><tr><th>Total</th><td>12345</td></tr></table></body></html>'); }
    if (rq.url === '/fora') { rs.writeHead(302, { Location: 'http://example.com/' }); return rs.end(); }
    if (rq.url === '/senha') { rs.writeHead(401); return rs.end(); }
    rs.writeHead(404); rs.end();
  }).listen(portaImp, '127.0.0.1');
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, DATA_DIR: dir, PORT: String(porta), UPLOAD_TOKEN: 'envio-teste', READ_TOKEN: '', MONITOR_MIN: '0', SUPRIMENTOS_HORAS: '0', ALERTA_WEBHOOK: '', OCR_URL: '', IMP_WEB_PORTA: String(portaImp) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let saida = ''; srv.stdout.on('data', d => { saida += d; }); srv.stderr.on('data', d => { saida += d; });
  const base = `http://127.0.0.1:${porta}`;
  for (let i = 0; i < 100; i++) { try { await fetch(base + '/api/info'); break; } catch { await new Promise(r => setTimeout(r, 100)); } }

  const linhas = [];
  let token = '';
  const v = {}; // valores que passam de um passo para o outro (ids, códigos)
  async function pedir(passo, metodo, caminho, corpo, { cab = {}, semToken = false, resumo = false } = {}) {
    const headers = { ...cab };
    if (token && !semToken) headers['X-Token'] = token;
    let body;
    if (Buffer.isBuffer(corpo)) body = corpo;
    else if (typeof corpo === 'string') { body = corpo; headers['Content-Type'] = headers['Content-Type'] || 'application/json'; }
    else if (corpo !== undefined) { body = JSON.stringify(corpo); headers['Content-Type'] = 'application/json'; }
    const r = await fetch(base + caminho, { method: metodo, headers, body, redirect: 'manual' });
    const tipo = (r.headers.get('content-type') || '').split(';')[0];
    const buf = Buffer.from(await r.arrayBuffer());
    let dados;
    if (tipo === 'application/json') dados = JSON.parse(buf.toString('utf8') || 'null');
    else if (tipo === 'application/zip') dados = { zip: zipler.lerZip(buf).map(a => a.nome).sort() };
    else if (/^(text|application\/(javascript|manifest))/.test(tipo)) dados = { tipo, bytes: buf.length > 0, local: r.headers.get('location') || undefined };
    else dados = { tipo, bytes: buf.length > 0, local: r.headers.get('location') || undefined };
    const linha = { passo, status: r.status, corpo: resumo ? '(não comparado)' : normalizar(dados) };
    linhas.push(linha); log(linha);
    return { status: r.status, dados, buf, headers: r.headers };
  }

  try {
    // ---------------------------------------------------------------- modo aberto (sem usuários) e estáticos
    await pedir('info', 'GET', '/api/info');
    await pedir('página inicial', 'GET', '/');
    await pedir('service worker', 'GET', '/sw.js');
    await pedir('estático inexistente', 'GET', '/nao-existe.js');
    await pedir('caminho fora da pasta', 'GET', '/../server.js');
    await pedir('rota inexistente', 'GET', '/api/nada');
    await pedir('método não aceito em estático', 'POST', '/index.html', {});
    await pedir('manifesto do app', 'GET', '/app/manifesto.json');
    await pedir('QR de equipamento', 'GET', '/q/e/026586');
    await pedir('QR de equipamento no Chrome Android', 'GET', '/q/e/026586', undefined, { cab: { 'User-Agent': 'Mozilla/5.0 (Linux; Android 14) Chrome/120.0 Mobile' } });
    await pedir('QR com ?web', 'GET', '/q/l/abc?web');
    await pedir('eu (aberto)', 'GET', '/api/eu');

    // ---------------------------------------------------------------- primeiro administrador
    await pedir('login sem usuários', 'POST', '/api/sessao', { login: 'x', senha: 'y' });
    await pedir('cria administrador', 'POST', '/api/usuarios', { login: 'admin', nome: 'Admin', senha: 'senha-forte-1', admin: true });
    await pedir('sem login depois de criar', 'GET', '/api/laudos', undefined, { semToken: true });
    await pedir('senha errada', 'POST', '/api/sessao', { login: 'admin', senha: 'errada' });
    const ent = await pedir('login', 'POST', '/api/sessao', { login: 'admin', senha: 'senha-forte-1' });
    token = ent.dados.token;
    // logins ao mesmo tempo (todos gravam sessoes.json): nenhum pode dar erro 500
    const lgs = await Promise.all(Array.from({ length: 20 }, () => pedir('login simultâneo', 'POST', '/api/sessao', { login: 'admin', senha: 'senha-forte-1' }, { semToken: true })));
    for (let i = linhas.length - 1; i >= 0; i--) if (linhas[i].passo === 'login simultâneo') linhas.splice(i, 1);
    linhas.push({ passo: 'logins simultâneos', status: 0, corpo: lgs.map(x => x.status).filter(st => st !== 200) });
    const link = (await pedir('eu', 'GET', '/api/eu')).dados.link;
    // token de link (vai no endereço dos downloads): só leitura
    await pedir('download com token de link', 'GET', '/api/laudos?token=' + link, undefined, { semToken: true });
    await pedir('token de link não altera', 'PUT', '/api/config?token=' + link, { valores: {} }, { semToken: true });
    await pedir('token de link inválido', 'GET', '/api/laudos?token=L.' + '0'.repeat(48), undefined, { semToken: true });

    // ---------------------------------------------------------------- listas vazias
    for (const c of ['/api/coletas', '/api/laudos', '/api/modelos', '/api/recebimentos', '/api/recebimentos?linhas=1', '/api/receb-locais',
      '/api/receb-locais/categorias', '/api/receb-locais/padroes', '/api/receb-selbs', '/api/receb-textos', '/api/receb-entrega-campos',
      '/api/monitor', '/api/monitor/quedas?dias=30', '/api/monitor/alertas?dias=30', '/api/suprimentos', '/api/suprimentos/codigos',
      '/api/suprimentos/trocas?dias=90', '/api/suprimentos/intensivo', '/api/estoque?dias=90', '/api/etiquetas-num', '/api/equipamentos',
      '/api/config', '/api/arquivo', '/api/usuarios', '/api/usuarios/visitante', '/api/downloads', '/api/treino', '/api/ocr/saude'])
      await pedir('lista ' + c, 'GET', c);
    await pedir('pacote de coleta', 'GET', '/api/coleta/pacote.zip');

    // ---------------------------------------------------------------- locais e SELBs
    const loc = await pedir('cria local', 'POST', '/api/receb-locais', { nome: 'UBS Centro', logradouro: 'Rua A', numero: '10', bairro: 'Centro' });
    v.local = loc.dados.id;
    await pedir('local repetido', 'POST', '/api/receb-locais', { nome: 'ubs centro' });
    await pedir('altera local', 'PUT', '/api/receb-locais/' + v.local, { nome: 'UBS Centro', logradouro: 'Rua B', numero: '20' });
    await pedir('cadastra SELB', 'PUT', '/api/receb-selbs/SELB123', { tipo: 'impressora', marca: 'Epson', modelo: 'L3250', cor: 'colorida', suprimento: 'tinta', cores: ['preto', 'azul'], novo: true });
    await pedir('SELB já existe', 'PUT', '/api/receb-selbs/SELB123', { novo: true });
    await pedir('SELB inválido', 'PUT', '/api/receb-selbs/%20', {});
    await pedir('lista SELBs', 'GET', '/api/receb-selbs');

    // ---------------------------------------------------------------- estoque
    const it = await pedir('cria item de estoque', 'POST', '/api/estoque', { codigo: 'T544', descricao: 'Tinta preta', qtd: 5, minimo: 2 });
    v.item = it.dados.id;
    await pedir('código repetido', 'POST', '/api/estoque', { codigo: 'T544' });
    await pedir('saída', 'POST', `/api/estoque/${v.item}/mov`, { tipo: 'saida', qtd: 2, selb: 'SELB123' });
    await pedir('saída maior que o saldo', 'POST', `/api/estoque/${v.item}/mov`, { tipo: 'saida', qtd: 50 });
    await pedir('estoque', 'GET', '/api/estoque?dias=90');

    // ---------------------------------------------------------------- etiquetas numeradas
    await pedir('gera lote', 'POST', '/api/etiquetas-num/lote', { qtd: 3 });
    await pedir('lote sem quantidade', 'POST', '/api/etiquetas-num/lote', {});
    await pedir('vincula ao local', 'PUT', '/api/etiquetas-num/1', { vinculo: { tipo: 'l', id: v.local, texto: 'UBS Centro' } });
    await pedir('vincula ao patrimônio', 'PUT', '/api/etiquetas-num/2', { vinculo: { tipo: 'e', id: '026586', texto: '' } });
    await pedir('vínculo inválido', 'PUT', '/api/etiquetas-num/3', { vinculo: { tipo: 'x' } });
    await pedir('serviço na etiqueta', 'POST', '/api/etiquetas-num/1/servicos', { tipo: 'reparo', texto: 'Troca de cabo' });
    await pedir('link secreto (admin)', 'PUT', '/api/etiquetas-num/3', { redireciona: 'https://example.com/video' });
    await pedir('QR com link secreto', 'GET', '/q/n/3');
    await pedir('destino do QR', 'GET', '/api/qr-destino/3');
    await pedir('etiqueta inexistente', 'GET', '/api/etiquetas-num/999');
    await pedir('etiquetas', 'GET', '/api/etiquetas-num');

    // ---------------------------------------------------------------- ficha do equipamento
    await pedir('cria ficha', 'PUT', '/api/equipamentos/026586', {
      tipo: 'desktop', marca: 'Lenovo', modelo: 'M70q', nomePc: 'saude-rh01', localNome: 'UBS Centro', setor: 'RH', rede: 'fixo', ip: '192.168.59.40',
      discos: [{ tipo: 'ssd_nvme', cap: '256 GB' }, { tipo: 'hd', cap: '1 TB' }], memorias: [{ cap: '8 GB', tipo: 'ddr4' }, { cap: '8 GB', tipo: 'ddr4' }],
      redes: [{ tipo: 'cabo', mac: 'aa-bb-cc-dd-ee-ff' }], garantia: '2027-01-31', atendimento: { tipo: 'cadastro' } });
    await pedir('altera ficha (DHCP)', 'PUT', '/api/equipamentos/026586', { tipo: 'desktop', marca: 'Lenovo', modelo: 'M70q', ip: 'DHCP' });
    // edição simultânea: versão (rev) que o formulário abriu; ficha nova parecida; barra no patrimônio
    const dhcp = { tipo: 'desktop', marca: 'Lenovo', modelo: 'M70q', ip: 'DHCP' };
    await pedir('ficha: versão antiga', 'PUT', '/api/equipamentos/026586', { ...dhcp, rev: 1 });
    await pedir('ficha: versão atual', 'PUT', '/api/equipamentos/026586', { ...dhcp, rev: 2 });
    await pedir('ficha nova já existente', 'PUT', '/api/equipamentos/026586', { ...dhcp, novo: true });
    await pedir('ficha parecida', 'PUT', '/api/equipamentos/26586', { tipo: 'monitor', novo: true });
    await pedir('ficha parecida confirmada', 'PUT', '/api/equipamentos/26586', { tipo: 'monitor', novo: true, ignorarParecida: true });
    await pedir('patrimônio com barra', 'PUT', '/api/equipamentos/02658%2F7', { tipo: 'outro', novo: true });
    await pedir('apaga ficha parecida', 'DELETE', '/api/equipamentos/26586');
    await pedir('apaga ficha com barra', 'DELETE', '/api/equipamentos/02658%207');
    // trocar o número do patrimônio: a ficha e a etiqueta vinculada passam para o novo; o antigo continua achando a ficha
    await pedir('ficha para trocar nº', 'PUT', '/api/equipamentos/11111', { tipo: 'outro', novo: true });
    await pedir('vincula etiqueta à ficha a trocar', 'PUT', '/api/etiquetas-num/3', { vinculo: { tipo: 'e', id: '11111', texto: '' } });
    await pedir('troca nº: igual', 'POST', '/api/equipamentos/11111/patrimonio', { novo: '11111' });
    await pedir('troca nº: já existe', 'POST', '/api/equipamentos/11111/patrimonio', { novo: '026586' });
    await pedir('troca nº: versão antiga', 'POST', '/api/equipamentos/11111/patrimonio', { novo: '22222', rev: 0 });
    await pedir('troca nº', 'POST', '/api/equipamentos/11111/patrimonio', { novo: '22222', rev: 1, motivo: 'digitado errado' });
    await pedir('ficha pelo nº antigo', 'GET', '/api/equipamentos/11111');
    await pedir('ficha nova com nº antigo', 'PUT', '/api/equipamentos/11111', { tipo: 'outro', novo: true });
    await pedir('etiqueta da ficha trocada', 'GET', '/api/etiquetas-num/3');
    // editar depois de trocar o número mantém os números antigos; foto e atendimento pelo número antigo vão para a ficha atual
    await pedir('edita ficha trocada', 'PUT', '/api/equipamentos/22222', { tipo: 'outro', rev: 2, marca: 'Dell' });
    await pedir('ficha pelo nº antigo depois de editar', 'GET', '/api/equipamentos/11111');
    await pedir('atendimento pelo nº antigo', 'POST', '/api/equipamentos/11111/servicos', { tipo: 'obs', texto: 'pela etiqueta antiga' });
    await pedir('consulta pelo nº antigo', 'POST', '/api/equipamentos/11111/consulta', { gerar: true });
    await pedir('apaga ficha trocada', 'DELETE', '/api/equipamentos/22222');
    await pedir('atendimento', 'POST', '/api/equipamentos/026586/servicos', { tipo: 'manutencao', feitos: ['Limpeza'], texto: 'Limpeza interna', resultado: 'ok' });
    await pedir('atendimento vazio', 'POST', '/api/equipamentos/026586/servicos', { tipo: 'reparo' });
    await pedir('foto inválida', 'PUT', '/api/equipamentos/026586/foto', { foto: 'data:image/png;base64,AAAA' });
    await pedir('ficha', 'GET', '/api/equipamentos/026586');
    await pedir('ficha inexistente', 'GET', '/api/equipamentos/999999');
    await pedir('equipamentos', 'GET', '/api/equipamentos');

    // ---------------------------------------------------------------- consulta do PC
    const cq = await pedir('gera código de consulta', 'POST', '/api/equipamentos/777777/consulta', { gerar: true });
    v.codigo = cq.dados.codigo;
    await pedir('zip da consulta', 'GET', `/pc/${v.codigo}.zip`);
    await pedir('consulta sem .zip', 'GET', `/pc/${v.codigo}`);
    await pedir('envio da consulta', 'POST', `/pc/${v.codigo}`, {
      origem: 'consulta', computador: 'PC-TESTE', fabricante: 'Dell Inc.', modelo: 'OptiPlex 3080', serie: 'ABC123', cpu: 'Intel Core i5-10500',
      memoria: [{ slot: 'DIMM1', gb: 8, mhz: 2666, smbios: 26 }], discos: [{ nome: 'SSD NVMe', tipo: 'SSD', barramento: 'NVMe', gb: 238.5 }],
      rede: [{ nome: 'Ethernet', descricao: 'Intel Ethernet', mac: '11-22-33-44-55-66', status: 'Up', midia: '802.3', ip: '192.168.10.5', dhcp: true }] }, { semToken: true });
    await pedir('código já usado', 'POST', `/pc/${v.codigo}`, {}, { semToken: true });
    await pedir('ficha criada pela consulta', 'GET', '/api/equipamentos/777777');
    await pedir('descarta consulta', 'DELETE', '/api/equipamentos/777777/consulta');

    // ---------------------------------------------------------------- coletas e anexos
    const pac = await pedir('pacote para enviar', 'GET', '/api/coleta/pacote.zip');
    await pedir('envio sem token', 'POST', '/api/coletas', pac.buf, { semToken: true, cab: { 'Content-Type': 'application/zip' } });
    const col = await pedir('envio de coleta', 'POST', '/api/coletas', pac.buf, { semToken: true, cab: { 'Content-Type': 'application/zip', 'X-Token': 'envio-teste', 'X-Computador': 'PC-TESTE', 'X-Patrimonio': '026586', 'X-Tipo': 'diagnostico', 'X-Arquivo': 'coleta.zip' } });
    v.coleta = col.dados && col.dados.id;
    await pedir('coletas', 'GET', '/api/coletas');
    if (v.coleta) {
      await pedir('baixa coleta', 'GET', `/api/coletas/${v.coleta}/zip`);
      const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082', 'hex');
      const anx = await pedir('anexo na coleta', 'POST', `/api/coletas/${v.coleta}/anexos`, png, { cab: { 'Content-Type': 'image/png', 'X-Legenda': 'foto' } });
      await pedir('anexos da coleta', 'GET', `/api/coletas/${v.coleta}/anexos`);
      if (anx.dados && anx.dados.id) await pedir('remove anexo', 'DELETE', `/api/coletas/${v.coleta}/anexos/${anx.dados.id}`);
      await pedir('usa coleta na ficha', 'POST', '/api/equipamentos/026586/consulta', { coleta: v.coleta });
    }

    // ---------------------------------------------------------------- laudos e modelos
    const ld = await pedir('cria laudo', 'POST', '/api/laudos', { patrimonio: '026586', computador: 'PC-TESTE', problema: 'Lento', tecnico: 'Fulano' });
    v.laudo = ld.dados.id;
    await pedir('altera laudo', 'PUT', '/api/laudos/' + v.laudo, { revisao: 1, problema: 'Muito lento' });
    await pedir('laudo com revisão velha', 'PUT', '/api/laudos/' + v.laudo, { revisao: 1, problema: 'x' });
    await pedir('laudo', 'GET', '/api/laudos/' + v.laudo);
    await pedir('laudo id inválido', 'GET', '/api/laudos/..%2f..%2fetc');
    await pedir('modelos', 'GET', '/api/modelos');

    // ---------------------------------------------------------------- usuário com acesso limitado
    await pedir('cria técnico', 'POST', '/api/usuarios', { login: 'tecnico', nome: 'Técnico', senha: 'senha-forte-2', admin: false, perm: { laudos: 2, cadastros: 1 } });
    const tec = await pedir('login técnico', 'POST', '/api/sessao', { login: 'tecnico', senha: 'senha-forte-2' });
    const tokAdmin = token; token = tec.dados.token;
    await pedir('técnico vê laudos', 'GET', '/api/laudos');
    await pedir('técnico não altera SELB', 'PUT', '/api/receb-selbs/SELB123', { modelo: 'x' });
    await pedir('técnico não vê usuários', 'GET', '/api/usuarios');
    await pedir('técnico não muda config', 'PUT', '/api/config', {});
    await pedir('técnico não vê backups', 'GET', '/api/backup');
    await pedir('técnico não captura página da impressora', 'GET', '/api/suprimentos/contadores/pagina?selb=SELB777');
    await pedir('técnico não põe link secreto', 'PUT', '/api/etiquetas-num/1', { redireciona: 'https://example.com' });
    await pedir('técnico sai', 'DELETE', '/api/sessao');
    await pedir('sessão encerrada', 'GET', '/api/laudos');
    token = tokAdmin;

    // ---------------------------------------------------------------- visitante
    await pedir('liga visitante', 'PUT', '/api/usuarios/visitante', { ativo: true, perm: { impressoras: 1 }, downloads: [], pacotes: [], horas: 8 });
    const vis = await pedir('entra como visitante', 'POST', '/api/sessao', { visitante: true });
    token = vis.dados.token;
    await pedir('visitante vê impressoras', 'GET', '/api/monitor');
    await pedir('visitante não vê laudos', 'GET', '/api/laudos');
    await pedir('visitante não vê auditoria', 'GET', '/api/auditoria');
    token = tokAdmin;

    // ---------------------------------------------------------------- impressoras: ping, suprimentos, pausas, intensivo
    // (127.0.0.1 não é impressora: o resultado do ping/SNMP varia com a máquina, então só o código HTTP importa)
    await pedir('SELB com IP', 'PUT', '/api/receb-selbs/SELB777', { tipo: 'impressora', modelo: 'L3250', ip: '127.0.0.1', novo: true });
    await pedir('IP repetido', 'PUT', '/api/receb-selbs/SELB778', { ip: '127.0.0.1', novo: true });
    await pedir('verificar agora', 'POST', '/api/monitor/verificar', {});
    await pedir('pausa', 'POST', '/api/monitor/pausa', { alvo: 'SELB777', horas: 1, motivo: 'manutenção' });
    await pedir('tira pausa', 'DELETE', '/api/monitor/pausa', { alvo: 'SELB777' });
    await pedir('histórico do ping', 'GET', '/api/monitor/historico?selb=SELB777&dias=1');
    await pedir('alerta de teste sem webhook', 'POST', '/api/monitor/alerta-teste', {});
    await pedir('códigos por modelo', 'PUT', '/api/suprimentos/codigos', { modelo: 'L3250', codigos: { preto: 'T544' } });
    await pedir('cadastro de suprimentos', 'GET', '/api/suprimentos/cadastro');
    await pedir('histórico de suprimentos', 'GET', '/api/suprimentos/historico?selb=SELB777');
    await pedir('liga intensivo', 'POST', '/api/suprimentos/intensivo', { selbs: ['SELB777'], min: 5, ate: new Date(Date.now() + 86400000).toISOString() });
    await pedir('desliga intensivo', 'POST', '/api/suprimentos/intensivo', { selbs: ['SELB777'], parar: true });
    // contadores de páginas: leituras com contador no histórico (o SNMP de 127.0.0.1 não responde): 900 antes do mês, 1000 e 1500 dentro
    {
      const mon = path.join(dir, 'recebimentos', 'monitor'), agora = new Date(), ini = new Date(agora.getFullYear(), agora.getMonth(), 1);
      const lin = (t, c) => JSON.stringify({ t: t.toISOString(), s: 'SELB777', i: [], c }) + '\n';
      const antes = new Date(ini.getTime() - 3600000), dentro = new Date(ini.getTime() + 3600000), fim = new Date(Math.max(dentro.getTime() + 60000, agora.getTime() - 60000));
      fs.appendFileSync(path.join(mon, `suprimentos-${antes.toISOString().slice(0, 7)}.jsonl`), lin(antes, 900));
      fs.appendFileSync(path.join(mon, `suprimentos-${dentro.toISOString().slice(0, 7)}.jsonl`), lin(dentro, 1000));
      fs.appendFileSync(path.join(mon, `suprimentos-${fim.toISOString().slice(0, 7)}.jsonl`), lin(fim, 1500));
    }
    v.contadores = (await pedir('contadores do mês', 'GET', '/api/suprimentos/contadores')).dados;
    await pedir('contadores em planilha', 'GET', '/api/suprimentos/contadores?formato=csv');
    await pedir('contadores: período invertido', 'GET', '/api/suprimentos/contadores?de=2026-05-10&ate=2026-05-01');
    await pedir('página de contadores inválida', 'PUT', '/api/suprimentos/contadores', { marca: 'Epson', caminho: 'http://outro/x' });
    // captura da página da impressora (o servidor busca no IP do SELB; a interface monta a folha)
    const pag = await pedir('captura da página da impressora', 'GET', '/api/suprimentos/contadores/pagina?selb=SELB777&u=/contadores.html');
    linhas.push({ passo: 'conteúdo capturado', status: 0, corpo: pag.dados && { status: pag.dados.status, final: pag.dados.final, texto: Buffer.from(pag.dados.dados || '', 'base64').toString('utf8').includes('12345') } });
    await pedir('captura: página que pede senha', 'GET', '/api/suprimentos/contadores/pagina?selb=SELB777&u=/senha');
    await pedir('captura: redireciona para fora', 'GET', '/api/suprimentos/contadores/pagina?selb=SELB777&u=/fora');
    await pedir('captura: caminho inválido', 'GET', '/api/suprimentos/contadores/pagina?selb=SELB777&u=//outro/x');
    await pedir('captura: SELB sem cadastro', 'GET', '/api/suprimentos/contadores/pagina?selb=NAOEXISTE');
    // salvo com o padrão antigo e errado da Epson ("Estado do produto"): vale o padrão novo ("Estado de utilização")
    await pedir('página de contadores antiga da Epson', 'PUT', '/api/suprimentos/contadores', { marca: 'Epson', caminho: '/PRESENTATION/ADVANCED/INFO_PRTINFO/TOP' });
    await pedir('página de contadores', 'PUT', '/api/suprimentos/contadores', { marca: 'Epson', caminho: '/contadores.html' });
    await pedir('remove SELB', 'DELETE', '/api/receb-selbs/SELB777');

    // ---------------------------------------------------------------- recebimentos, locais (categorias, padrões, unificar)
    await pedir('folha sem dados', 'POST', '/api/recebimentos', {});
    const fl = await pedir('folha', 'POST', '/api/recebimentos', { linhas: [{ local: 'UBS Centro', selb: 'SELB123', data: '01/12/2026', itens: { preto: 1 } }] });
    if (fl.dados && fl.dados.id) {
      await pedir('altera folha', 'PUT', '/api/recebimentos/' + fl.dados.id, { revisao: fl.dados.revisao, linhas: [{ local: 'UBS Centro', selb: 'SELB123', data: '02/12/2026' }] });
      await pedir('folha', 'GET', '/api/recebimentos/' + fl.dados.id);
      await pedir('apaga folha', 'DELETE', '/api/recebimentos/' + fl.dados.id);
    }
    await pedir('correção em lote', 'POST', '/api/recebimentos/lote', { campo: 'local', de: 'UBS Velha', para: 'UBS Centro' });
    await pedir('entrega manual sem assinatura', 'POST', '/api/recebimentos/manual', { local: 'UBS Centro', selb: 'SELB123' });
    // entrega manual (sem assinatura obrigatória) + reenvio simultâneo da fila offline: uma folha só
    await pedir('campos sem assinatura', 'PUT', '/api/receb-entrega-campos', { campos: [], assinatura: { obrigatoria: false } });
    const ents = await Promise.all([1, 2, 3].map(() => pedir('entrega manual (reenvio)', 'POST', '/api/recebimentos/manual', { local: 'UBS Velha', selb: 'SELB555', recebedor: 'Maria', documento: '123', idCliente: 'fila-offline-0001' })));
    for (let i = linhas.length - 1; i >= 0; i--) if (linhas[i].passo === 'entrega manual (reenvio)') linhas.splice(i, 1); // a ordem varia: vale o resumo
    linhas.push({ passo: 'reenvios simultâneos', status: 0, corpo: { status: ents.map(e => e.status).sort(), folhas: new Set(ents.map(e => e.dados && e.dados.id)).size } });
    if (!ents.some(e => e.status === 201)) throw new Error('entrega manual: ' + JSON.stringify(ents.map(e => [e.status, e.dados])));
    const folhaM = ents.find(e => e.status === 201).dados.id;
    await pedir('correção em lote (UBS Velha)', 'POST', '/api/recebimentos/lote', { campo: 'local', de: 'UBS Velha', para: 'UBS Nova' });
    // a cópia da revisão 1 guarda o local como era antes da correção
    const bak = JSON.parse(fs.readFileSync(path.join(dir, 'recebimentos', folhaM + '.r1.json.bak'), 'utf8'));
    linhas.push({ passo: 'cópia da revisão anterior', status: 0, corpo: { local: bak.linhas[0].local, revisao: bak.revisao } });
    await pedir('apaga folha manual', 'DELETE', '/api/recebimentos/' + folhaM);
    await pedir('campos da entrega', 'PUT', '/api/receb-entrega-campos', { campos: [], assinatura: { obrigatoria: true } });
    await pedir('textos', 'PUT', '/api/receb-textos', { titulo: 'Recebimento' });
    await pedir('categorias', 'PUT', '/api/receb-locais/categorias', { categorias: [{ nome: 'Saúde', cor: 'verde' }] });
    await pedir('padrões de endereço', 'PUT', '/api/receb-locais/padroes', { padroes: { cidade: 'Cidade', uf: 'SP' } });
    await pedir('unificar locais', 'POST', '/api/receb-locais/unificar', { principal: 'UBS Centro', sublocais: ['UBS Centro - Sala 1'] });
    await pedir('posição manual', 'POST', `/api/receb-locais/${v.local}/posicao`, { lat: -23.5, lon: -46.6 });
    await pedir('locais', 'GET', '/api/receb-locais');

    // ---------------------------------------------------------------- estoque, etiquetas e fichas: alterar e apagar
    await pedir('altera item', 'PUT', '/api/estoque/' + v.item, { codigo: 'T544', descricao: 'Tinta preta 70 ml', minimo: 3 });
    await pedir('contagem', 'POST', `/api/estoque/${v.item}/mov`, { tipo: 'contagem', qtd: 10 });
    await pedir('apaga item', 'DELETE', '/api/estoque/' + v.item);
    const etq1 = await pedir('etiqueta 1', 'GET', '/api/etiquetas-num/1');
    const sv = (etq1.dados.servicos || []).find(x => x.tipo === 'reparo');
    if (sv) await pedir('apaga serviço da etiqueta', 'DELETE', `/api/etiquetas-num/1/servicos/${sv.id}`);
    await pedir('desvincula', 'PUT', '/api/etiquetas-num/2', { vinculo: null });
    const fch = await pedir('ficha para apagar atendimento', 'GET', '/api/equipamentos/026586');
    const at = (fch.dados.servicos || []).find(x => x.tipo === 'manutencao');
    if (at) await pedir('apaga atendimento', 'DELETE', `/api/equipamentos/026586/servicos/${at.id}`);
    await pedir('apaga ficha', 'DELETE', '/api/equipamentos/777777');

    // ---------------------------------------------------------------- treino, configurações, conta
    await pedir('treino: exemplos', 'POST', '/api/treino/exemplos', { exemplos: [{ campo: 'selb', lido: 'SE1B123', certo: 'SELB123' }] });
    await pedir('treino: desliga', 'PUT', '/api/treino/config', { ativo: false });
    await pedir('treino: exportar', 'GET', '/api/treino/exportar.zip');
    await pedir('config: altera', 'PUT', '/api/config', { valores: { monitorMin: 10 } });
    await pedir('config: valor inválido', 'PUT', '/api/config', { valores: { monitorMin: 99999 } });
    await pedir('config: restaura', 'PUT', '/api/config', { restaurar: ['monitorMin'] });
    await pedir('troca de senha errada', 'POST', '/api/eu/senha', { atual: 'errada', nova: 'outra-senha-1' });
    await pedir('auditoria em CSV', 'GET', '/api/auditoria?formato=csv');
    await pedir('assinar laudo sem PDF', 'POST', `/api/laudos/${v.laudo}/preparar`, Buffer.from('não é pdf'), { cab: { 'Content-Type': 'application/pdf', 'X-Revisao': '2' } });
    await pedir('laudo assinado inexistente', 'GET', `/api/laudos/${v.laudo}/assinado`);
    await pedir('ticket inválido', 'GET', '/api/assinatura/' + '0'.repeat(48) + '/pdf', undefined, { semToken: true });
    await pedir('download inexistente', 'GET', '/api/downloads/naoexiste');
    await pedir('mapa: zoom inválido', 'GET', '/mapa/ruas/25/1/1.png');
    // imagens do mapa: sem login só com a chave do dia (zoom inválido: não sai para a internet)
    await pedir('mapa sem login', 'GET', '/mapa/ruas/25/1/1.png', undefined, { semToken: true });
    await pedir('mapa com chave errada', 'GET', '/mapa/ruas/25/1/1.png?k=' + '0'.repeat(32), undefined, { semToken: true });
    const km = (await pedir('chave do mapa', 'GET', '/api/mapa/chave', undefined, { resumo: true })).dados.k;
    await pedir('mapa com a chave', 'GET', '/mapa/ruas/25/1/1.png?k=' + km, undefined, { semToken: true });
    await pedir('versão do app', 'GET', '/app/versao.json');
    // backup: fazer agora, listar, baixar (o conteúdo muda com o horário: só os nomes de alguns arquivos são conferidos)
    await pedir('config: pasta do backup relativa', 'PUT', '/api/config', { valores: { backupPasta: 'backup' } });
    const bk = await pedir('backup agora', 'POST', '/api/backup', undefined, { resumo: true });
    await pedir('backups', 'GET', '/api/backup', undefined, { resumo: true });
    const bkz = await pedir('baixa backup', 'GET', '/api/backup/' + bk.dados.arquivo, undefined, { resumo: true });
    const nomesBk = bkz.dados.zip || [];
    linhas.push({ passo: 'conteúdo do backup', status: 0, corpo: { arquivos: nomesBk.length,
      tem: ['equipamentos.json', 'etiquetas.json', 'usuarios.json', 'audit.log'].filter(n => nomesBk.includes(n)),
      zips: nomesBk.filter(n => /\.zip$/i.test(n)), fora: nomesBk.filter(n => /^(backups|mapa-ruas|app)\//.test(n)) } });
    // Migrar Perfil: .zip montado com os arquivos de web/migrar (o .ps1 igual, com o BOM que o PowerShell 5.1 precisa)
    const mz = await fetch(base + '/migrar/migrar-perfil.zip');
    const mzArq = mz.ok ? zipler.lerZip(Buffer.from(await mz.arrayBuffer())) : [];
    const ps1 = mzArq.find(a => a.nome === 'Migrar-Perfil.ps1');
    linhas.push({ passo: 'pacote do Migrar Perfil', status: 0, corpo: { status: mz.status, arquivos: mzArq.map(a => a.nome).sort(),
      igual: !!ps1 && ps1.dados.equals(fs.readFileSync(path.join(__dirname, '..', 'web', 'migrar', 'Migrar-Perfil.ps1'))), bom: !!ps1 && ps1.dados.subarray(0, 3).toString('hex') === 'efbbbf' } });
    await pedir('backup inexistente', 'GET', '/api/backup/central-2000-01-01-0000.zip');
    await pedir('backup com nome inválido', 'GET', '/api/backup/..%2Fusuarios.json');

    // ---------------------------------------------------------------- pedidos malformados (nunca 500)
    for (const [m, c] of [['PUT', '/api/equipamentos/026586'], ['POST', '/api/etiquetas-num/lote'], ['PUT', '/api/etiquetas-num/1'], ['POST', '/api/laudos'],
      ['PUT', '/api/receb-selbs/SELB9'], ['POST', '/api/estoque'], ['POST', '/api/usuarios'], ['POST', '/api/recebimentos/lote'], ['POST', '/api/monitor/pausa']])
      for (const corpo of ['null', '"x"', '{"a":']) await pedir(`malformado ${corpo} ${m} ${c}`, m, c, corpo);

    // ---------------------------------------------------------------- auditoria (no fim: registra tudo acima)
    // só as ações dos pedidos: as do próprio servidor (queda, fim do intensivo, alertas) dependem do tempo
    const aud = await pedir('auditoria', 'GET', '/api/auditoria', undefined, { resumo: true });
    linhas.push({ passo: 'ações auditadas', status: 0, corpo: [...new Set((aud.dados.registros || []).filter(r => !r.sistema).map(r => r.acao))].sort() });
  } finally {
    srv.kill(); impWeb.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
  return { linhas, saida };
}

module.exports = { roteiro, normalizar };

// node test/api-roteiro.js  -> imprime o roteiro (uma linha por passo), para comparar duas versões do código
if (require.main === module) roteiro().then(({ linhas }) => { for (const l of linhas) console.log(JSON.stringify(l)); }, e => { console.error(e); process.exit(1); });
