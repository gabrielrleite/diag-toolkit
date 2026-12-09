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
  if (/^(token|codigo|sessao|ticket|sha256|sha)$/i.test(chave) && v) return '<' + chave + '>';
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
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, DATA_DIR: dir, PORT: String(porta), UPLOAD_TOKEN: 'envio-teste', READ_TOKEN: '', MONITOR_MIN: '0', SUPRIMENTOS_HORAS: '0', ALERTA_WEBHOOK: '', OCR_URL: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let saida = ''; srv.stdout.on('data', d => { saida += d; }); srv.stderr.on('data', d => { saida += d; });
  const base = `http://127.0.0.1:${porta}`;
  for (let i = 0; i < 100; i++) { try { await fetch(base + '/api/info'); break; } catch { await new Promise(r => setTimeout(r, 100)); } }

  const linhas = [];
  let token = '';
  const v = {}; // valores que passam de um passo para o outro (ids, códigos)
  async function pedir(passo, metodo, caminho, corpo, { cab = {}, bruto = false, semToken = false } = {}) {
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
    const linha = { passo, status: r.status, corpo: normalizar(dados) };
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
    await pedir('eu', 'GET', '/api/eu');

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

    // ---------------------------------------------------------------- pedidos malformados (nunca 500)
    for (const [m, c] of [['PUT', '/api/equipamentos/026586'], ['POST', '/api/etiquetas-num/lote'], ['PUT', '/api/etiquetas-num/1'], ['POST', '/api/laudos'],
      ['PUT', '/api/receb-selbs/SELB9'], ['POST', '/api/estoque'], ['POST', '/api/usuarios'], ['POST', '/api/recebimentos/lote'], ['POST', '/api/monitor/pausa']])
      for (const corpo of ['null', '"x"', '{"a":']) await pedir(`malformado ${corpo} ${m} ${c}`, m, c, corpo);

    // ---------------------------------------------------------------- auditoria (no fim: registra tudo acima)
    const aud = await pedir('auditoria', 'GET', '/api/auditoria');
    linhas.push({ passo: 'ações auditadas', status: 0, corpo: [...new Set((aud.dados.registros || []).map(r => r.acao))].sort() });
  } finally {
    srv.kill();
    fs.rmSync(dir, { recursive: true, force: true });
  }
  return { linhas, saida };
}

module.exports = { roteiro, normalizar };

// node test/api-roteiro.js  -> imprime o roteiro (uma linha por passo), para comparar duas versões do código
if (require.main === module) roteiro().then(({ linhas }) => { for (const l of linhas) console.log(JSON.stringify(l)); }, e => { console.error(e); process.exit(1); });
