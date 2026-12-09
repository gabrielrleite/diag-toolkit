'use strict';
/*
  Servidor da Central diag (coletas, laudos, equipamentos e recebimentos)
  - Serve a interface web (pasta web/)
  - POST /api/coletas           recebe o .zip enviado pelo script (token obrigatorio)
  - GET  /api/coletas           lista as coletas recebidas
  - GET  /api/coletas/:id/zip   baixa uma coleta
  - GET  /api/info              estado do servidor (envio ativo, leitura protegida)
  - GET/POST   /api/coletas/:id/anexos        lista / adiciona anexo (foto ou PDF)
  - GET/PUT/DELETE /api/coletas/:id/anexos/:aid  baixa / altera legenda / remove
  - GET/POST   /api/laudos                    lista / cria laudo de manutencao
  - GET/PUT    /api/laudos/:id                le / atualiza (guarda revisoes)
  - .../api/laudos/:id/anexos[/:aid]          anexos do laudo (mesmas regras)
  - GET/POST /api/modelos, GET/PUT/DELETE /api/modelos/:id, POST /api/modelos/:id/restaurar
  - POST /api/laudos/:id/preparar   PDF com campo de assinatura -> ticket para o assinador local
  - GET  /api/assinatura/:ticket/pdf, POST /api/assinatura/:ticket   (assinador do Windows)
  - GET  /api/laudos/:id/assinado    PDF assinado digitalmente
  - GET/POST /api/laudos/:id/digitalizado   via fisica assinada (digitalizada)
  - GET  /api/coleta/pacote.zip     scripts de coleta com diag-servidor.cfg preenchido
  - GET/POST /api/recebimentos, GET/PUT/DELETE /api/recebimentos/:id   folhas de recebimento (lidas por OCR no navegador)
  - .../api/recebimentos/:id/anexos[/:aid]   foto original e imagem retificada da folha
  - GET/POST /api/receb-locais, PUT/DELETE /api/receb-locais/:id   cadastro de locais (endereço completo)
  - POST /api/recebimentos/lote     corrige/apaga um local ou SELB em todas as folhas
  - GET /api/receb-selbs, PUT/DELETE /api/receb-selbs/:selb   cadastro dos SELBs (equipamento, cores, tinta/toner)
  - GET /api/monitor, POST /api/monitor/verificar   ping das impressoras com IP (a cada MONITOR_MIN minutos)
  - POST/DELETE /api/monitor/pausa, GET /api/monitor/historico?selb=&dias=, GET /api/monitor/quedas?dias=
  - GET /api/suprimentos, POST /api/suprimentos/ler, POST /api/suprimentos/testar, GET /api/suprimentos/historico
    níveis de tinta/toner/caixa pelas impressoras (SNMP, Printer MIB), a cada SUPRIMENTOS_HORAS horas
  - GET /api/ocr/saude, POST /api/ocr   repasse ao serviço diag-ocr (TrOCR), se OCR_URL estiver definido
  - GET /api/treino, PUT /api/treino/config, POST /api/treino/exemplos, POST /api/treino/esquecer,
    GET /api/treino/exportar.zip, DELETE /api/treino   modo treinamento (aprender com as correções)
  Sem dependencias externas: so Node.js.
*/
const http = require('http');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const { pipeline } = require('stream/promises');
const { Transform } = require('stream');

const PORT = +process.env.PORT || 8080;
const DATA = process.env.DATA_DIR || path.join(__dirname, 'data');
const WEB = path.join(__dirname, 'web');
const UPLOAD_TOKEN = process.env.UPLOAD_TOKEN || '';
const READ_TOKEN = process.env.READ_TOKEN || '';
const OCR_URL = (process.env.OCR_URL || '').replace(/\/$/, ''); // serviço diag-ocr (ex.: http://ocr:8000)
const DIR = path.join(DATA, 'coletas');
const ID_RE = /^\d{8}T\d{6}Z-[0-9a-f]{6}$/;
const AID_RE = /^[0-9a-f]{12}$/;
const ANX_TYPES = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif', 'application/pdf': '.pdf' };

fs.mkdirSync(DIR, { recursive: true });

// ------------------------------------------------------------------ configurações (interface > variável da stack > padrão)
// Gravadas em DATA_DIR/config.json pela página Configurações; valem na hora (sem reiniciar). A variável de ambiente da
// stack continua valendo enquanto o valor não for alterado pela interface ("Restaurar" volta a ela).
const CONFIG_FILE = path.join(DATA, 'config.json');
const CFG_DEF = [
  // impressoras
  { k: 'monitorMin', env: 'MONITOR_MIN', tipo: 'int', min: 1, max: 240, padrao: 5, grupo: 'impressoras', un: 'min', rotulo: 'Verificar se as impressoras estão online a cada', ajuda: 'Ping de 28 bytes por impressora; se falhar, confirma pelas portas de impressão.' },
  { k: 'monitorDias', env: 'MONITOR_DIAS', tipo: 'int', min: 1, max: 365, padrao: 30, grupo: 'impressoras', un: 'dias', rotulo: 'Guardar o histórico de online/fora do ar por' },
  { k: 'suprHoras', env: 'SUPRIMENTOS_HORAS', tipo: 'num', min: 0.25, max: 72, padrao: 6, grupo: 'impressoras', un: 'h', rotulo: 'Ler tinta, toner e caixa (SNMP) a cada', ajuda: 'Use decimais para menos de 1 hora (0,5 = 30 min). Para algumas impressoras com mais frequência, use o Monitoramento intensivo.' },
  { k: 'suprInicio', env: 'SUPRIMENTOS_INICIO', tipo: 'hora', padrao: '', grupo: 'impressoras', rotulo: 'Começar as leituras de tinta/toner às', ajuda: 'Ex.: 12:00 com intervalo de 6 h = 12h, 18h, 0h e 6h, todo dia. Vazio = conta a partir da última leitura.' },
  { k: 'suprRetentarMin', tipo: 'int', min: 1, max: 240, padrao: 15, grupo: 'impressoras', un: 'min', rotulo: 'Se a leitura falhar por problema do servidor, tentar de novo em', ajuda: 'Falha = erro interno, disco, ou nenhuma impressora respondeu (rede do servidor). Impressora desligada não conta.' },
  { k: 'suprTentativas', tipo: 'int', min: 0, max: 10, padrao: 3, grupo: 'impressoras', un: 'vezes', rotulo: '… no máximo', ajuda: 'Depois, volta ao horário normal. 0 = não repete.' },
  { k: 'fuso', env: 'TZ', tipo: 'fuso', max: 60, padrao: 'America/Sao_Paulo', grupo: 'impressoras', rotulo: 'Fuso horário dos horários', ajuda: 'Ex.: America/Sao_Paulo, America/Manaus, America/Recife.' },
  { k: 'suprDias', env: 'SUPRIMENTOS_DIAS', tipo: 'int', min: 30, max: 1825, padrao: 365, grupo: 'impressoras', un: 'dias', rotulo: 'Guardar o histórico dos níveis por' },
  { k: 'snmpComunidade', env: 'SNMP_COMUNIDADE', tipo: 'texto', max: 64, padrao: 'public', grupo: 'impressoras', rotulo: 'Comunidade SNMP padrão', ajuda: 'Vale para os SELBs sem comunidade própria no cadastro.' },
  { k: 'snmpPorta', env: 'SNMP_PORTA', tipo: 'int', min: 1, max: 65535, padrao: 161, grupo: 'impressoras', rotulo: 'Porta SNMP' },
  // limites
  { k: 'limiteBaixo', tipo: 'int', min: 1, max: 90, padrao: 25, grupo: 'limites', un: '%', rotulo: 'Suprimento baixo (alerta) em', ajuda: 'Tinta, toner e vida útil da caixa de manutenção.' },
  { k: 'limiteVazio', tipo: 'int', min: 0, max: 50, padrao: 5, grupo: 'limites', un: '%', rotulo: 'Trocar (vazio) em', ajuda: 'Precisa ser menor que o de suprimento baixo.' },
  { k: 'trocaAlertaPct', env: 'TROCA_ALERTA_PCT', tipo: 'int', min: 0, max: 99, padrao: 10, grupo: 'limites', un: '%', rotulo: 'Troca antecipada: tinta/toner trocado com mais de', ajuda: '0 desliga o alerta de troca antecipada.' },
  { k: 'trocaSalto', tipo: 'int', min: 5, max: 100, padrao: 25, grupo: 'limites', un: 'pontos', rotulo: 'Detectar troca quando o nível sobe pelo menos' },
  { k: 'trocaMin', tipo: 'int', min: 10, max: 100, padrao: 50, grupo: 'limites', un: '%', rotulo: '… e vai a pelo menos' },
  // alertas
  { k: 'alertaWebhook', env: 'ALERTA_WEBHOOK', tipo: 'url', max: 500, padrao: '', grupo: 'alertas', rotulo: 'Webhook dos alertas', ajuda: 'Teams (Workflows), Google Chat, Discord, Slack ou ntfy.sh. Vazio = alertas só na tela.' },
  { k: 'alertaQueda', tipo: 'bool', padrao: true, grupo: 'alertas', rotulo: 'Enviar quando uma impressora cai ou volta' },
  { k: 'alertaSuprimento', tipo: 'bool', padrao: true, grupo: 'alertas', rotulo: 'Enviar suprimento baixo / para trocar' },
  { k: 'alertaTroca', tipo: 'bool', padrao: true, grupo: 'alertas', rotulo: 'Enviar troca antecipada' },
  // monitoramento intensivo
  { k: 'intMinutos', tipo: 'lista', min: 1, max: 1440, padrao: [5, 10, 15, 30, 60], grupo: 'intensivo', un: 'min', rotulo: 'Intervalos oferecidos', ajuda: 'Separados por vírgula (ex.: 5, 10, 15, 30, 60).' },
  { k: 'intMaxDias', tipo: 'int', min: 1, max: 365, padrao: 31, grupo: 'intensivo', un: 'dias', rotulo: 'Prazo máximo' },
  // mapa e endereços
  { k: 'geocodificar', env: 'GEOCODIFICAR', tipo: 'bool', padrao: true, grupo: 'mapa', rotulo: 'Procurar a posição dos locais pelo endereço (OpenStreetMap)' },
  { k: 'geocoderUrl', env: 'GEOCODER_URL', tipo: 'url', max: 300, padrao: 'https://nominatim.openstreetmap.org/search', grupo: 'mapa', rotulo: 'Serviço de busca de endereços (Nominatim)' },
  { k: 'cepUrl', env: 'CEP_URL', tipo: 'url', max: 300, padrao: 'https://viacep.com.br/ws/{cep}/json/', grupo: 'mapa', marcas: ['{cep}'], rotulo: 'Serviço de CEP', ajuda: 'Use {cep} no lugar do número.' },
  { k: 'mapaRuasUrl', env: 'MAPA_RUAS_URL', tipo: 'url', max: 300, padrao: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png', grupo: 'mapa', marcas: ['{z}', '{x}', '{y}'], rotulo: 'Imagens das ruas do mapa', ajuda: 'Use {z}, {x} e {y}.' },
  // envios
  { k: 'maxMb', env: 'MAX_MB', tipo: 'int', min: 1, max: 4096, padrao: 500, grupo: 'envios', un: 'MB', rotulo: 'Tamanho máximo de uma coleta enviada pelos PCs' },
  { k: 'anexoMaxMb', env: 'ANEXO_MAX_MB', tipo: 'int', min: 1, max: 500, padrao: 25, grupo: 'envios', un: 'MB', rotulo: 'Tamanho máximo de cada anexo ou foto' },
];
let cfgSalvo = {};
try { cfgSalvo = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')) || {}; } catch { /* primeira vez */ }
// valor da stack (variável de ambiente) já convertido; undefined = não definida
function cfgEnv(d) {
  const v = d.env ? process.env[d.env] : undefined;
  if (v === undefined || v === '') return undefined;
  try { return cfgValidar(d, d.tipo === 'bool' ? v !== '0' && v !== 'false' : v); } catch { return undefined; }
}
// converte e confere um valor; erro com mensagem para a tela
function cfgValidar(d, v) {
  if (d.tipo === 'bool') return v === true || v === 'true' || v === 1 || v === '1';
  if (d.tipo === 'int' || d.tipo === 'num') {
    const n = typeof v === 'string' ? +v.replace(',', '.') : +v;
    if (!Number.isFinite(n) || (d.tipo === 'int' && !Number.isInteger(n))) throw new Error(`${d.rotulo}: número inválido.`);
    if (n < d.min || n > d.max) throw new Error(`${d.rotulo}: use de ${String(d.min).replace('.', ',')} a ${d.max}${d.un ? ' ' + d.un : ''}.`);
    return n;
  }
  if (d.tipo === 'lista') {
    const l = [...new Set((Array.isArray(v) ? v : String(v).split(/[,;\s]+/)).filter(x => x !== '').map(Number))].sort((a, b) => a - b);
    if (!l.length || l.length > 12 || l.some(n => !Number.isInteger(n) || n < d.min || n > d.max)) throw new Error(`${d.rotulo}: de 1 a 12 números inteiros, de ${d.min} a ${d.max}.`);
    return l;
  }
  if (d.tipo === 'hora') {
    const h = String(v ?? '').trim();
    if (h && !/^([01]\d|2[0-3]):[0-5]\d$/.test(h)) throw new Error(`${d.rotulo}: use HH:MM (ex.: 12:00).`);
    return h;
  }
  const t = String(v ?? '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, d.max);
  if (d.tipo === 'fuso') { try { new Intl.DateTimeFormat('pt-BR', { timeZone: t }); } catch { throw new Error(`${d.rotulo}: fuso desconhecido (ex.: America/Sao_Paulo).`); } }
  if (d.tipo === 'url' && t) {
    let u; try { u = new URL(t.replace(/\{[a-z]+\}/g, '0')); } catch { throw new Error(`${d.rotulo}: endereço inválido.`); }
    if (!/^https?:$/.test(u.protocol)) throw new Error(`${d.rotulo}: use http:// ou https://.`);
    for (const m of d.marcas || []) if (!t.includes(m)) throw new Error(`${d.rotulo}: falta ${m} no endereço.`);
  }
  if (d.tipo === 'texto' && !t) throw new Error(`${d.rotulo}: não pode ficar vazio.`);
  return t;
}
function cfgValor(d) {
  if (Object.prototype.hasOwnProperty.call(cfgSalvo, d.k)) { try { return cfgValidar(d, cfgSalvo[d.k]); } catch { /* inválido no arquivo: ignora */ } }
  const e = cfgEnv(d);
  return e !== undefined ? e : d.padrao;
}
const CFG = {};
// variáveis usadas pelo resto do servidor (atualizadas a cada mudança)
let MAX_BYTES, ANX_MAX, MONITOR_MIN, MONITOR_DIAS, ALERTA_WEBHOOK, SUPR_HORAS, SUPR_DIAS, SNMP_COMUNIDADE, SNMP_PORTA, TROCA_ALERTA_PCT, TROCA_SALTO, TROCA_MIN,
  INT_MINUTOS, INT_MAX_DIAS, GEOCODIFICAR, GEOCODER_URL, CEP_URL, MAPA_RUAS_URL;
function aplicarConfig() {
  for (const d of CFG_DEF) CFG[d.k] = cfgValor(d);
  if (CFG.limiteVazio >= CFG.limiteBaixo) CFG.limiteVazio = Math.max(0, CFG.limiteBaixo - 1);
  MAX_BYTES = CFG.maxMb * 1048576; ANX_MAX = CFG.anexoMaxMb * 1048576;
  MONITOR_MIN = CFG.monitorMin; MONITOR_DIAS = CFG.monitorDias; ALERTA_WEBHOOK = CFG.alertaWebhook;
  SUPR_HORAS = CFG.suprHoras; SUPR_DIAS = CFG.suprDias; SNMP_COMUNIDADE = CFG.snmpComunidade; SNMP_PORTA = CFG.snmpPorta;
  TROCA_ALERTA_PCT = CFG.trocaAlertaPct; TROCA_SALTO = CFG.trocaSalto; TROCA_MIN = CFG.trocaMin;
  INT_MINUTOS = CFG.intMinutos; INT_MAX_DIAS = CFG.intMaxDias;
  GEOCODIFICAR = CFG.geocodificar; GEOCODER_URL = CFG.geocoderUrl; CEP_URL = CFG.cepUrl; MAPA_RUAS_URL = CFG.mapaRuasUrl;
  require('./snmp').definirLimites(CFG.limiteBaixo, CFG.limiteVazio);
}
aplicarConfig();
// tarefas periódicas com intervalo configurável: o próximo disparo usa o valor atual; reagendar() aplica na hora
const ciclos = {};
function ciclo(nome, msFn, fn) {
  const c = ciclos[nome] = ciclos[nome] || {};
  clearTimeout(c.t); Object.assign(c, { msFn, fn });
  c.t = setTimeout(() => quem.exit(async () => { try { await fn(); } catch (e) { console.error(nome + ':', e.message); } ciclo(nome, msFn, fn); }), Math.max(5000, msFn()));
  c.t.unref();
}
const reagendar = nome => { const c = ciclos[nome]; if (c) ciclo(nome, c.msFn, c.fn); };
const temCfg = k => Object.prototype.hasOwnProperty.call(cfgSalvo, k);
function configPayload() {
  return {
    itens: CFG_DEF.map(d => { const st = cfgEnv(d); return { k: d.k, tipo: d.tipo, min: d.min, max: d.max, un: d.un || '', grupo: d.grupo, rotulo: d.rotulo, ajuda: d.ajuda || '',
      padrao: d.padrao, valor: CFG[d.k], env: d.env || '', stack: st === undefined ? null : st, origem: temCfg(d.k) ? 'interface' : st !== undefined ? 'stack' : 'padrao' }; }),
    sistema: { porta: PORT, dados: DATA, envioAtivo: !!UPLOAD_TOKEN, leituraProtegida: !!READ_TOKEN, ocr: OCR_URL || '', apk: APP_APK_URL },
  };
}
// GET: valores, padrões e origem; PUT {valores: {chave: valor}, restaurar: [chave]}
async function configRoute(req, res, url) {
  if (!canRead(req, url)) { req.resume(); return json(res, 401, { erro: 'Token de leitura necessário.' }); }
  if (req.method === 'GET') { req.resume(); return json(res, 200, configPayload()); }
  if (req.method !== 'PUT') { req.resume(); return json(res, 405, { erro: 'Método não permitido.' }); }
  let b; try { b = await readJsonBody(req, 20000); } catch { return json(res, 400, { erro: 'Dados inválidos.' }); }
  const novo = { ...cfgSalvo }, mudou = [];
  try {
    for (const k of Array.isArray(b.restaurar) ? b.restaurar : []) if (CFG_DEF.some(d => d.k === k) && temCfg(k)) { delete novo[k]; mudou.push(k); }
    for (const [k, v] of Object.entries(b.valores && typeof b.valores === 'object' ? b.valores : {})) {
      const d = CFG_DEF.find(x => x.k === k);
      if (!d) continue;
      novo[k] = cfgValidar(d, v); mudou.push(k);
    }
    // conferências entre campos (com o valor efetivo de cada um)
    const ef = k => Object.prototype.hasOwnProperty.call(novo, k) ? novo[k] : (cfgEnv(CFG_DEF.find(d => d.k === k)) ?? CFG_DEF.find(d => d.k === k).padrao);
    if (ef('limiteVazio') >= ef('limiteBaixo')) throw new Error('"Trocar (vazio)" precisa ser menor que "Suprimento baixo".');
  } catch (e) { return json(res, 400, { erro: e.message }); }
  await writeJsonAtomic(CONFIG_FILE, novo);
  cfgSalvo = novo; aplicarConfig();
  reagendar('monitor'); reagendarSup();
  await audit({ acao: 'configuracoes', mudou: [...new Set(mudou)], ip: ipOf(req) });
  return json(res, 200, configPayload());
}

const SEC = {
  // wasm-unsafe-eval: o OCR (Tesseract) roda em WebAssembly no navegador
  'Content-Security-Policy': "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' blob: data:; object-src 'none'; base-uri 'none'; form-action 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json; charset=utf-8', '.woff2': 'font/woff2', '.png': 'image/png', '.ico': 'image/x-icon', '.md': 'text/plain; charset=utf-8',
  '.ps1': 'application/octet-stream', '.bat': 'application/octet-stream', '.txt': 'text/plain; charset=utf-8', '.zip': 'application/zip',
};

function json(res, code, obj) {
  res.writeHead(code, { ...SEC, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}
const ipOf = req => (req.socket.remoteAddress || '').replace(/^::ffff:/, '');
function safeEq(a, b) {
  const A = Buffer.from(String(a)), B = Buffer.from(String(b));
  return A.length === B.length && crypto.timingSafeEqual(A, B);
}
const tokenOf = (req, url) => req.headers['x-token'] || url.searchParams.get('token') || '';
function hdr(req, name, max = 200) {
  let v = req.headers[name] || '';
  try { v = decodeURIComponent(v); } catch { /* mantem bruto */ }
  return v.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, max);
}
// quem fez: o usuário da sessão do pedido (AsyncLocalStorage) entra em cada linha da auditoria
const { AsyncLocalStorage } = require('async_hooks');
const quem = new AsyncLocalStorage();
const AUDIT_FILE = path.join(DATA, 'audit.log');
async function audit(ev) {
  const u = quem.getStore();
  const line = JSON.stringify({ quando: new Date().toISOString(), ...(u && u.login ? { usuario: u.login } : {}), ...ev }) + '\n';
  await withLock('audit', () => fsp.appendFile(AUDIT_FILE, line)).catch(e => console.error('audit:', e.message));
}
// ---- arquivo: o que passa do prazo vai para DATA_DIR/arquivo/<tipo>/<tipo>-AAAA-MM.jsonl.gz (não é apagado)
const arquivo = require('./arquivo');
const ARQ = arquivo.criar(DATA, (k, fn) => withLock(k, fn));
const arquivar = (tipo, lista, data) => lista && lista.length ? ARQ.itens(tipo, lista, data).catch(e => console.error('arquivo ' + tipo + ':', e.message)) : null;
// auditoria: audit.log fica só com o mês corrente; os meses anteriores vão para o arquivo
async function rotacionarAuditoria() {
  await withLock('audit', async () => {
    const t = await fsp.readFile(AUDIT_FILE, 'utf8').catch(() => '');
    if (!t) return;
    const mesAtual = new Date().toISOString().slice(0, 7), fica = [], por = new Map();
    for (const l of t.split('\n')) {
      if (!l) continue;
      const m = (l.match(/"quando":\s*"(\d{4}-\d{2})/) || [])[1];
      if (m && m < mesAtual) por.set(m, (por.get(m) || '') + l + '\n'); else fica.push(l);
    }
    if (!por.size) return;
    for (const [m, txt2] of por) await ARQ.linhasTexto('auditoria', m, txt2);
    const tmp = AUDIT_FILE + '.tmp';
    await fsp.writeFile(tmp, fica.length ? fica.join('\n') + '\n' : '');
    await fsp.rename(tmp, AUDIT_FILE);
    console.log('auditoria: meses arquivados:', [...por.keys()].join(', '));
  });
}
// GET /api/auditoria?de=&ate=&usuario=&acao=&q=&pular=[&formato=csv]: registros do período (mês corrente no
// audit.log, meses anteriores no arquivo), do mais novo ao mais antigo, 300 por vez; + usuários e ações do período
// eventos gerados pelo próprio servidor (ping, leituras, alertas, prazos): nunca são de um usuário
const ACOES_SISTEMA = new Set(['impressora_caiu', 'impressora_voltou', 'suprimento_trocado', 'suprimentos_rodada_falhou']);
const ehDoSistema = r => ACOES_SISTEMA.has(r.acao) || /^alerta_/.test(r.acao || '') || (r.acao === 'monitor_intensivo_fim' && r.motivo !== 'interrompido');
async function auditoriaRoute(req, res, url) {
  req.resume();
  if (req.method !== 'GET') return json(res, 405, { erro: 'Método não permitido.' });
  const dia = k => { const v = String(url.searchParams.get(k) || ''); return /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : ''; };
  const de = dia('de') || new Date(Date.now() - 6 * 86400000).toISOString().slice(0, 10), ate = dia('ate') || new Date().toISOString().slice(0, 10);
  const t0 = new Date(de + 'T00:00:00').getTime(), t1 = new Date(ate + 'T23:59:59.999').getTime();
  const usuario = txt(url.searchParams.get('usuario'), 40).trim(), acao = txt(url.searchParams.get('acao'), 60).trim(), q = normRec(txt(url.searchParams.get('q'), 100));
  const pular = Math.max(0, +url.searchParams.get('pular') || 0), csv = url.searchParams.get('formato') === 'csv';
  let regs = [];
  // meses arquivados do período
  const mesAtual = new Date().toISOString().slice(0, 7);
  for (let d = new Date(de.slice(0, 7) + '-01T00:00:00Z'); d.toISOString().slice(0, 7) <= ate.slice(0, 7) && d.toISOString().slice(0, 7) < mesAtual; d.setUTCMonth(d.getUTCMonth() + 1))
    regs.push(...await ARQ.registros('auditoria', d.toISOString().slice(0, 7)));
  for (const l of (await fsp.readFile(AUDIT_FILE, 'utf8').catch(() => '')).split('\n')) { if (!l) continue; try { regs.push(JSON.parse(l)); } catch { /* linha incompleta */ } }
  regs = regs.filter(r => { const t = Date.parse(r.quando); return t >= t0 && t <= t1; })
    .map(r => ehDoSistema(r) ? { ...r, usuario: undefined, sistema: true } : r);
  const usuarios = [...new Set(regs.map(r => r.usuario).filter(Boolean))].sort();
  const acoes = Object.entries(regs.reduce((a, r) => (a[r.acao] = (a[r.acao] || 0) + 1, a), {})).sort((a, b) => b[1] - a[1]);
  const filtrados = regs.filter(r => (!usuario || (usuario === '-' ? !r.usuario : r.usuario === usuario)) && (!acao || r.acao === acao || (acao.endsWith('*') && String(r.acao).startsWith(acao.slice(0, -1))))
    && (!q || normRec(JSON.stringify(r)).includes(q))).sort((a, b) => String(b.quando).localeCompare(String(a.quando)));
  if (csv) {
    res.writeHead(200, { ...SEC, 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="auditoria-${de}-a-${ate}.csv"`, 'Cache-Control': 'no-store' });
    return res.end(arquivo.csvDe(filtrados.slice(0, 200000)));
  }
  return json(res, 200, { de, ate, total: filtrados.length, registros: filtrados.slice(pular, pular + 300), usuarios, acoes });
}
// GET /api/arquivo: lista; /api/arquivo/:tipo/:nome baixa o .jsonl.gz (ou ?formato=csv)
async function arquivoRoute(req, res, url, tipo, nome) {
  req.resume();
  if (req.method !== 'GET') return json(res, 405, { erro: 'Método não permitido.' });
  if (!tipo) return json(res, 200, { tipos: arquivo.TIPOS, arquivos: await ARQ.lista() });
  const f = await ARQ.arquivo(tipo, nome);
  if (!f) return json(res, 404, { erro: 'Arquivo não encontrado.' });
  await audit({ acao: 'arquivo_baixado', tipo, nome, formato: url.searchParams.get('formato') === 'csv' ? 'csv' : 'gz', ip: ipOf(req) });
  if (url.searchParams.get('formato') === 'csv') {
    const regs = await ARQ.registros(tipo, nome.match(/-(\d{4}-\d{2})\./)[1]);
    res.writeHead(200, { ...SEC, 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${nome.replace('.jsonl.gz', '.csv')}"`, 'Cache-Control': 'no-store' });
    return res.end(arquivo.csvDe(regs));
  }
  const st = await fsp.stat(f);
  res.writeHead(200, { ...SEC, 'Content-Type': 'application/gzip', 'Content-Length': st.size, 'Content-Disposition': `attachment; filename="${nome}"`, 'Cache-Control': 'no-store' });
  return fs.createReadStream(f).pipe(res);
}
setTimeout(() => rotacionarAuditoria().catch(e => console.error('auditoria:', e.message)), 30000).unref();
setInterval(() => rotacionarAuditoria().catch(e => console.error('auditoria:', e.message)), 6 * 3600000).unref();
// ---- acesso: com usuários cadastrados, pela sessão (login); senão, pelo READ_TOKEN da stack (ou aberto)
const contas = require('./usuarios');
const USU = contas.criar(DATA, (f, d) => writeJsonAtomic(f, d));
function autenticar(req, url) {
  const tok = tokenOf(req, url);
  if (USU.temUsuarios()) { const u = USU.daSessao(tok); return u ? { ok: true, modo: 'usuarios', usuario: u } : { ok: false, modo: 'usuarios' }; }
  return { ok: !READ_TOKEN || safeEq(tok, READ_TOKEN), modo: READ_TOKEN ? 'token' : 'aberto' };
}
function podeRegra(acesso, regra) {
  if (!acesso.ok) return false;
  const u = acesso.usuario;
  if (!u || u.admin || !regra || !regra.mods.length) return true;
  return regra.mods.some(m => contas.nivelDe(u.perm, m) >= regra.nivel);
}
// "impressoras.intensivo" -> "Impressoras › Monitoramento intensivo"
const nomeMod = id => { const [m, s] = id.split('.'), mo = contas.MODULOS.find(x => x[0] === m); if (!mo) return id; const su = s && mo[3].find(x => x[0] === s); return su ? `${mo[1]} › ${su[1]}` : mo[1]; };
// as rotas continuam chamando canRead: o porteiro (no início do pedido) já conferiu login e permissão
function canRead(req, url) { return req.acesso ? req.acesso.ok : autenticar(req, url).ok; }
const ehAdmin = req => !!(req.acesso && req.acesso.ok && (!req.acesso.usuario || req.acesso.usuario.admin));

// POST /api/sessao {login, senha, lembrar} entra; DELETE sai
async function sessaoRoute(req, res, url) {
  if (req.method === 'DELETE') { req.resume(); const t = tokenOf(req, url); if (t) await USU.sair(t); return json(res, 200, { ok: true }); }
  if (req.method !== 'POST') { req.resume(); return json(res, 405, { erro: 'Método não permitido.' }); }
  let b; try { b = await readJsonBody(req, 5000); } catch { return json(res, 400, { erro: 'Dados inválidos.' }); }
  if (!USU.temUsuarios()) return json(res, 400, { erro: 'Ainda não há usuários: o acesso é pelo token.' });
  const r = b.visitante ? await USU.entrarVisitante(b.senha, ipOf(req), req.headers['user-agent'])
    : await USU.entrar(b.login, b.senha, b.lembrar !== false, ipOf(req), req.headers['user-agent']);
  await audit({ acao: r.erro ? 'login_falhou' : 'login', login: b.visitante ? 'visitante' : String(b.login || '').slice(0, 40).toLowerCase(), ip: ipOf(req) });
  return r.erro ? json(res, r.codigo || 400, { erro: r.erro }) : json(res, 200, r);
}
// GET /api/eu: quem está usando e o que pode; POST /api/eu/senha {atual, nova}
async function euRoute(req, res, url, sub) {
  const a = req.acesso;
  if (sub === 'senha') {
    if (req.method !== 'POST' || !a.usuario) { req.resume(); return json(res, 400, { erro: 'Só para quem entrou com usuário.' }); }
    let b; try { b = await readJsonBody(req, 5000); } catch { return json(res, 400, { erro: 'Dados inválidos.' }); }
    const r = await USU.trocarSenha(a.usuario.id, b.atual, b.nova, tokenOf(req, url));
    if (!r.erro) await audit({ acao: 'senha_trocada', ip: ipOf(req) });
    return r.erro ? json(res, r.codigo || 400, { erro: r.erro }) : json(res, 200, r);
  }
  req.resume();
  return json(res, 200, { modo: a.modo, usuario: a.usuario || null, modulos: contas.MODULOS, pacotes: contas.PACOTES });
}
// /api/usuarios (administradores): lista, cria; /api/usuarios/:id altera ou exclui. Sem usuários ainda: quem tem
// acesso cria o primeiro, que é sempre administrador (e já entra com ele)
// Quem não é administrador (permissão Usuários): só vê/gerencia quem não tem mais acesso do que ele, nunca administradores,
// nunca a si mesmo, e não dá a ninguém (nem ao visitante) mais do que o próprio acesso. O porteiro já conferiu o nível.
async function usuariosRoute(req, res, url, id) {
  const adm = ehAdmin(req), eu = req.acesso.usuario;
  const negar = erro => { req.resume(); return json(res, 403, { erro, semPermissao: true }); };
  const cabe = perm => adm || contas.cabeEm(perm, eu.perm);
  // acesso de visitante: GET configuração; PUT {ativo, senha?, perm, downloads, pacotes, horas}
  if (id === 'visitante') {
    const idsDl = (await fsp.readdir(DL_DIR).catch(() => [])).filter(d => DL_ID.test(d));
    if (req.method === 'GET') { req.resume(); return json(res, 200, { visitante: USU.visitanteConfig(), pacotes: contas.PACOTES, modulos: contas.MODULOS }); }
    if (req.method !== 'PUT') { req.resume(); return json(res, 405, { erro: 'Método não permitido.' }); }
    let b; try { b = await readJsonBody(req, 20000); } catch { return json(res, 400, { erro: 'Dados inválidos.' }); }
    if (!cabe(b.perm)) return json(res, 403, { erro: 'Você não pode dar ao visitante mais acesso do que o seu.', semPermissao: true });
    const r = await USU.salvarVisitante(b, idsDl);
    if (r.erro) return json(res, 400, { erro: r.erro });
    await audit({ acao: 'visitante_alterado', ativo: r.visitante.ativo, comSenha: r.visitante.comSenha, perm: r.visitante.perm, ocultos: r.visitante.ocultos, downloads: r.visitante.downloads, pacotes: r.visitante.pacotes, horas: r.visitante.horas, ip: ipOf(req) });
    return json(res, 200, r);
  }
  if (req.method === 'GET' && !id) { req.resume(); return json(res, 200, { usuarios: USU.lista().map(u => ({ ...u, sessoes: USU.sessoesDe(u.id),
    podeAlterar: adm || (!u.admin && u.id !== eu.id && contas.cabeEm(u.perm, eu.perm)) })), modulos: contas.MODULOS }); }
  if (id && !/^[0-9a-f]{12}$/.test(id)) { req.resume(); return json(res, 400, { erro: 'id inválido' }); }
  if (!adm && id) {
    const alvo = USU.usuario(id);
    if (!alvo) { req.resume(); return json(res, 404, { erro: 'Usuário não encontrado.' }); }
    if (alvo.admin) return negar('Só administradores alteram ou excluem administradores.');
    if (alvo.id === eu.id) return negar('Peça a outra pessoa para mudar o seu acesso (sua senha: Minha conta).');
    if (!cabe(alvo.perm)) return negar(`"${alvo.login}" tem acessos que você não tem: só um administrador pode alterá-lo.`);
  }
  if (req.method === 'DELETE' && id) {
    req.resume();
    if (req.acesso.usuario && req.acesso.usuario.id === id) return json(res, 400, { erro: 'Você não pode excluir o próprio usuário.' });
    const r = await USU.excluir(id);
    if (!r.erro) await audit({ acao: 'usuario_excluido', login: r.login, ip: ipOf(req) });
    return r.erro ? json(res, r.codigo || 400, { erro: r.erro }) : json(res, 200, r);
  }
  if (!((req.method === 'POST' && !id) || (req.method === 'PUT' && id))) { req.resume(); return json(res, 405, { erro: 'Método não permitido.' }); }
  let b; try { b = await readJsonBody(req, 10000); } catch { return json(res, 400, { erro: 'Dados inválidos.' }); }
  const primeiro = !USU.temUsuarios();
  if (primeiro) Object.assign(b, { admin: true, ativo: true });
  if (!adm && !primeiro) {
    if (b.admin) return json(res, 403, { erro: 'Só administradores dão acesso geral.', semPermissao: true });
    b.admin = false;
    if (b.perm !== undefined && !cabe(b.perm)) return json(res, 403, { erro: 'Você não pode dar mais acesso do que o seu: deixe cada módulo e subseção no máximo no seu nível.', semPermissao: true });
  }
  if (req.acesso.usuario && req.acesso.usuario.id === id && (b.admin === false || b.ativo === false)) return json(res, 400, { erro: 'Você não pode tirar o próprio acesso geral nem se desativar.' });
  const r = await USU.salvarUsuario(id || null, b);
  if (r.erro) return json(res, r.codigo || 400, { erro: r.erro });
  await audit({ acao: id ? 'usuario_alterado' : 'usuario_criado', login: r.usuario.login, admin: r.usuario.admin, perm: r.usuario.perm, ocultos: r.usuario.ocultos, senhaNova: !!b.senha, ip: ipOf(req) });
  // primeiro usuário: já entra com ele (o token antigo deixa de valer)
  if (primeiro) { const s = await USU.entrar(r.usuario.login, b.senha, true, ipOf(req), req.headers['user-agent']); return json(res, 201, { ...r, token: s.token }); }
  return json(res, id ? 200 : 201, r);
}

async function listMeta() {
  const names = (await fsp.readdir(DIR)).filter(n => n.endsWith('.json') && ID_RE.test(n.slice(0, -5)));
  const out = [];
  for (const n of names) {
    try {
      const m = JSON.parse(await fsp.readFile(path.join(DIR, n), 'utf8'));
      m.anexos = (await readAnx(owner('coleta', m.id))).length;
      out.push(m);
    } catch { /* ignora corrompido */ }
  }
  return out.sort((a, b) => String(b.recebidoEm).localeCompare(String(a.recebidoEm)));
}

// ------------------------------------------------------------------ upload
async function upload(req, res, url) {
  const ip = ipOf(req);
  const reject = async (code, erro, extra = {}) => {
    req.resume();
    await audit({ acao: 'envio_recusado', motivo: erro, ip, ...extra });
    json(res, code, { erro });
  };
  if (!UPLOAD_TOKEN) return reject(503, 'Envio desativado no servidor (UPLOAD_TOKEN não definido).');
  const tokEnvio = tokenOf(req, url);
  if (!safeEq(tokEnvio, UPLOAD_TOKEN)) return reject(401, 'Token de envio inválido.');
  if (+req.headers['content-length'] > MAX_BYTES) return reject(413, `Arquivo maior que o limite de ${MAX_BYTES / 1048576} MB.`);

  const meta = {
    arquivo: path.basename(hdr(req, 'x-arquivo', 160)).replace(/[^\w.\-]/g, '_') || 'coleta.zip',
    computador: hdr(req, 'x-computador', 64),
    patrimonio: hdr(req, 'x-patrimonio', 64),
    usuario: hdr(req, 'x-usuario', 128),
    tipo: hdr(req, 'x-tipo', 20) === 'diagnostico' ? 'diagnostico' : 'remocao',
    shaInformado: hdr(req, 'x-sha256', 64).toUpperCase(),
  };
  const id = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z') + '-' + crypto.randomBytes(3).toString('hex');
  const tmp = path.join(DIR, id + '.part');
  const hash = crypto.createHash('sha256');
  let size = 0, head = Buffer.alloc(0);
  const meter = new Transform({
    transform(chunk, _enc, cb) {
      size += chunk.length;
      if (size > MAX_BYTES) return cb(new Error('LIMITE'));
      if (head.length < 4) head = Buffer.concat([head, chunk.subarray(0, 4 - head.length)]);
      hash.update(chunk);
      cb(null, chunk);
    },
  });
  try {
    await pipeline(req, meter, fs.createWriteStream(tmp));
  } catch (e) {
    await fsp.rm(tmp, { force: true });
    if (e.message === 'LIMITE') return reject(413, `Arquivo maior que o limite de ${MAX_BYTES / 1048576} MB.`, meta);
    await audit({ acao: 'envio_interrompido', ip, erro: e.message, ...meta });
    if (!res.headersSent) json(res, 400, { erro: 'Envio interrompido.' });
    return;
  }

  const sha = hash.digest('hex').toUpperCase();
  if (size === 0 || !head.equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))) {
    await fsp.rm(tmp, { force: true });
    return reject(400, 'O conteúdo recebido não é um .zip.', meta);
  }
  if (meta.shaInformado && meta.shaInformado !== sha) {
    await fsp.rm(tmp, { force: true });
    return reject(422, 'SHA256 recebido não confere com o informado. Arquivo corrompido no envio; tente de novo.', { ...meta, shaRecebido: sha });
  }

  const dup = (await listMeta()).find(m => m.sha256 === sha);
  if (dup) {
    await fsp.rm(tmp, { force: true });
    await audit({ acao: 'envio_duplicado', id: dup.id, ip, sha256: sha });
    return json(res, 200, { ok: true, duplicado: true, id: dup.id, sha256: sha, recebidoEm: dup.recebidoEm });
  }

  const final = {
    id, ...meta, sha256: sha, tamanho: size,
    hashConferido: !!meta.shaInformado,
    recebidoEm: new Date().toISOString(),
    ip, userAgent: hdr(req, 'user-agent', 200),
  };
  delete final.shaInformado;
  await fsp.rename(tmp, path.join(DIR, id + '.zip'));
  await fsp.writeFile(path.join(DIR, id + '.json'), JSON.stringify(final, null, 2));
  await audit({ acao: 'envio_recebido', id, ip, sha256: sha, tamanho: size, computador: meta.computador, usuario: meta.usuario });
  console.log(`[recebido] ${id} ${meta.computador} ${size} bytes de ${ip}`);
  json(res, 201, { ok: true, id, sha256: sha, recebidoEm: final.recebidoEm });
}

// ------------------------------------------------------------------ anexos (coletas e laudos)
// "dono" do anexo: uma coleta ou um laudo
const LDIR = path.join(DATA, 'laudos');
fs.mkdirSync(LDIR, { recursive: true });
const LID_RE = /^\d{4}-\d{4}$/;
const RDIR = path.join(DATA, 'recebimentos');
fs.mkdirSync(RDIR, { recursive: true });
const RID_RE = /^\d{8}-[0-9a-f]{6}$/;
function owner(tipo, id) {
  const base = { laudo: LDIR, receb: RDIR }[tipo] || DIR;
  const re = { laudo: LID_RE, receb: RID_RE }[tipo] || ID_RE;
  return {
    tipo, id, chave: tipo + ':' + id,
    dir: path.join(base, id + '.anexos'),
    idx: path.join(base, id + '.anexos.json'),
    existe: () => re.test(id) && fs.existsSync(path.join(base, id + '.json')),
  };
}
async function readAnx(o) {
  try { return JSON.parse(await fsp.readFile(o.idx, 'utf8')); } catch { return []; }
}
async function writeJsonAtomic(file, data) {
  const tmp = file + '.tmp';
  await fsp.writeFile(tmp, JSON.stringify(data, null, 2));
  await fsp.rename(tmp, file);
}
const writeAnx = (o, list) => writeJsonAtomic(o.idx, list);
// serializa alteracoes concorrentes no mesmo recurso
const locks = new Map();
function withLock(key, fn) {
  const p = (locks.get(key) || Promise.resolve()).then(fn, fn);
  locks.set(key, p.catch(() => {}));
  return p;
}

async function readJsonBody(req, max = 65536) {
  let size = 0; const chunks = [];
  for await (const c of req) { size += c.length; if (size > max) throw new Error('grande'); chunks.push(c); }
  const v = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
  // só objeto (ou lista): null, número ou texto soltos são recusados como "Dados inválidos" (antes davam erro 500)
  if (!v || typeof v !== 'object') throw new Error('corpo não é um objeto JSON');
  return v;
}

async function anexoUpload(req, res, o) {
  const ip = ipOf(req);
  const fail = (code, erro) => { req.resume(); json(res, code, { erro }); };
  const tipo = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  const ext = ANX_TYPES[tipo];
  if (!ext) return fail(415, 'Tipo de arquivo não permitido. Use JPG, PNG, WEBP, GIF ou PDF.');
  if (+req.headers['content-length'] > ANX_MAX) return fail(413, `Anexo maior que ${ANX_MAX / 1048576} MB.`);
  await fsp.mkdir(o.dir, { recursive: true });
  const aid = crypto.randomBytes(6).toString('hex');
  const file = path.join(o.dir, aid + ext), tmp = file + '.part';
  const hash = crypto.createHash('sha256');
  let size = 0;
  const meter = new Transform({
    transform(chunk, _e, cb) {
      size += chunk.length;
      if (size > ANX_MAX) return cb(new Error('LIMITE'));
      hash.update(chunk); cb(null, chunk);
    },
  });
  try {
    await pipeline(req, meter, fs.createWriteStream(tmp));
  } catch (e) {
    await fsp.rm(tmp, { force: true });
    return fail(e.message === 'LIMITE' ? 413 : 400, e.message === 'LIMITE' ? `Anexo maior que ${ANX_MAX / 1048576} MB.` : 'Envio interrompido.');
  }
  const sha = hash.digest('hex').toUpperCase();
  const informado = hdr(req, 'x-sha256', 64).toUpperCase();
  if (!size || (informado && informado !== sha)) {
    await fsp.rm(tmp, { force: true });
    return json(res, 422, { erro: 'Arquivo vazio ou hash diferente do calculado no navegador. Tente de novo.' });
  }
  await fsp.rename(tmp, file);
  const meta = {
    aid, nome: hdr(req, 'x-nome', 160) || 'anexo' + ext, legenda: hdr(req, 'x-legenda', 300),
    tipo, tamanho: size, sha256: sha,
    modificado: hdr(req, 'x-modificado', 40), capturada: hdr(req, 'x-capturada', 40),
    enviadoEm: new Date().toISOString(), ip,
  };
  await withLock(o.chave, async () => { const l = await readAnx(o); l.push(meta); await writeAnx(o, l); });
  await audit({ acao: 'anexo_adicionado', [o.tipo]: o.id, aid, nome: meta.nome, sha256: sha, tamanho: size, ip });
  json(res, 201, meta);
}

async function anexoRoute(req, res, url, o, aid) {
  if (!canRead(req, url)) { req.resume(); return json(res, 401, { erro: 'Token de leitura necessário.' }); }
  if (!o.existe()) { req.resume(); return json(res, 404, { erro: { laudo: 'Laudo não encontrado.', receb: 'Folha não encontrada.' }[o.tipo] || 'Coleta não encontrada.' }); }
  if (!aid) {
    if (req.method === 'GET') return json(res, 200, await readAnx(o));
    if (req.method === 'POST') return anexoUpload(req, res, o);
    return json(res, 405, { erro: 'Método não permitido.' });
  }
  if (!AID_RE.test(aid)) return json(res, 400, { erro: 'id de anexo inválido' });
  const meta = (await readAnx(o)).find(a => a.aid === aid);
  if (!meta) { req.resume(); return json(res, 404, { erro: 'Anexo não encontrado.' }); }
  const file = path.join(o.dir, aid + ANX_TYPES[meta.tipo]);

  if (req.method === 'GET') {
    const st = await fsp.stat(file).catch(() => null);
    if (!st) return json(res, 404, { erro: 'Arquivo do anexo não encontrado no servidor.' });
    res.writeHead(200, {
      ...SEC, 'Content-Type': meta.tipo, 'Content-Length': st.size, 'Cache-Control': 'private, max-age=3600',
      'Content-Disposition': `inline; filename="${meta.nome.replace(/[^\w.\- ]/g, '_')}"`, 'X-Sha256': meta.sha256,
    });
    return fs.createReadStream(file).pipe(res);
  }
  if (req.method === 'PUT') {
    let body;
    try { body = await readJsonBody(req); } catch { return json(res, 400, { erro: 'JSON inválido.' }); }
    const legenda = String(body.legenda || '').replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 300);
    const upd = await withLock(o.chave, async () => {
      const l = await readAnx(o); const a = l.find(x => x.aid === aid);
      if (!a) return null;
      a.legenda = legenda; await writeAnx(o, l); return a;
    });
    if (!upd) return json(res, 404, { erro: 'Anexo não encontrado.' });
    await audit({ acao: 'anexo_legenda', [o.tipo]: o.id, aid, ip: ipOf(req) });
    return json(res, 200, upd);
  }
  if (req.method === 'DELETE') {
    // o arquivo nao e apagado: fica renomeado como .removido (rastro de auditoria)
    await withLock(o.chave, async () => {
      const l = (await readAnx(o)).filter(x => x.aid !== aid); await writeAnx(o, l);
    });
    await fsp.rename(file, file + '.removido').catch(() => {});
    await audit({ acao: 'anexo_removido', [o.tipo]: o.id, aid, nome: meta.nome, sha256: meta.sha256, ip: ipOf(req) });
    return json(res, 200, { ok: true });
  }
  json(res, 405, { erro: 'Método não permitido.' });
}

// ------------------------------------------------------------------ laudos de manutencao
const CONCLUSOES = ['', 'reparado', 'aguardando_peca', 'garantia', 'sem_defeito', 'antieconomico', 'baixa'];
const STATUS = ['rascunho', 'emitido', 'cancelado'];
const RESULTADOS = ['', 'ok', 'falha', 'na'];
const ACOES_PECA = ['', 'substituida', 'a_substituir', 'recuperada', 'removida'];
const txt = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').slice(0, max);
const pick = (v, list) => (list.includes(v) ? v : list[0]);

function sanitizeLaudo(b) {
  const L = {
    status: pick(b.status, STATUS),
    coletaId: ID_RE.test(b.coletaId || '') ? b.coletaId : '',
    patrimonio: txt(b.patrimonio, 40), computador: txt(b.computador, 64),
    setor: txt(b.setor, 120), local: txt(b.local, 120), solicitante: txt(b.solicitante, 120),
    chamado: txt(b.chamado, 60), dataAbertura: txt(b.dataAbertura, 10),
    problema: txt(b.problema, 4000), diagnostico: txt(b.diagnostico, 8000), solucao: txt(b.solucao, 8000),
    conclusao: pick(b.conclusao, CONCLUSOES), justificativa: txt(b.justificativa, 4000),
    recomendacoes: txt(b.recomendacoes, 4000), observacoes: txt(b.observacoes, 4000),
    testes: (Array.isArray(b.testes) ? b.testes : []).slice(0, 30).map(t => ({ nome: txt(t && t.nome, 120), resultado: pick(t && t.resultado, RESULTADOS), obs: txt(t && t.obs, 300) })),
    pecas: (Array.isArray(b.pecas) ? b.pecas : []).slice(0, 50).map(p => ({ item: txt(p && p.item, 160), qtd: Math.max(0, Math.min(999, parseInt(p && p.qtd, 10) || 0)), acao: pick(p && p.acao, ACOES_PECA), obs: txt(p && p.obs, 300) })),
    assinatura: {},
    snapshot: null,
  };
  const a = b.assinatura || {};
  L.assinatura = { responsavel: txt(a.responsavel, 120), cargo: txt(a.cargo, 120), matricula: txt(a.matricula, 40), cidade: txt(a.cidade, 80), data: txt(a.data, 10) };
  if (b.snapshot && typeof b.snapshot === 'object' && JSON.stringify(b.snapshot).length <= 100000) L.snapshot = b.snapshot;
  // modelo usado: id + copia (o laudo continua igual mesmo se o modelo for editado depois)
  L.modeloId = MID_RE.test(b.modeloId || '') ? b.modeloId : '';
  L.modeloSnap = b.modeloSnap && typeof b.modeloSnap === 'object' ? { id: L.modeloId, ...sanitizeModelo(b.modeloSnap) } : null;
  L.campos = {};
  if (b.campos && typeof b.campos === 'object') {
    for (const [k, v] of Object.entries(b.campos).slice(0, 30)) if (/^[a-z0-9_]{1,30}$/.test(k)) L.campos[k] = txt(v, 2000);
  }
  return L;
}

async function proximoNumero() {
  return withLock('laudo-seq', async () => {
    const ano = new Date().getFullYear();
    const f = path.join(LDIR, `seq-${ano}.txt`);
    const n = (parseInt(await fsp.readFile(f, 'utf8').catch(() => '0'), 10) || 0) + 1;
    await fsp.writeFile(f, String(n));
    const seq = String(n).padStart(4, '0');
    return { id: `${ano}-${seq}`, numero: `${seq}/${ano}` };
  });
}

async function listLaudos() {
  const names = (await fsp.readdir(LDIR)).filter(n => LID_RE.test(n.replace(/\.json$/, '')) && n.endsWith('.json'));
  const out = [];
  for (const n of names) {
    try {
      const l = JSON.parse(await fsp.readFile(path.join(LDIR, n), 'utf8'));
      out.push({
        id: l.id, numero: l.numero, status: l.status, conclusao: l.conclusao, revisao: l.revisao,
        patrimonio: l.patrimonio, computador: l.computador, setor: l.setor, chamado: l.chamado,
        problema: (l.problema || '').slice(0, 160), coletaId: l.coletaId,
        modeloId: l.modeloId || '', modeloNome: l.modeloSnap ? l.modeloSnap.nome : '',
        assinado: l.assinaturaDigital ? 'digital' : l.assinaturaFisica ? 'fisica' : '',
        criadoEm: l.criadoEm, atualizadoEm: l.atualizadoEm, anexos: (await readAnx(owner('laudo', l.id))).length,
      });
    } catch { /* ignora */ }
  }
  return out.sort((a, b) => String(b.criadoEm).localeCompare(String(a.criadoEm)));
}

async function laudoRoute(req, res, url, id) {
  if (!canRead(req, url)) { req.resume(); return json(res, 401, { erro: 'Token de leitura necessário.' }); }
  const ip = ipOf(req);
  if (!id) {
    if (req.method === 'GET') return json(res, 200, await listLaudos());
    if (req.method === 'POST') {
      let body;
      try { body = await readJsonBody(req, 300000); } catch { return json(res, 400, { erro: 'Dados inválidos.' }); }
      const { id: nid, numero } = await proximoNumero();
      const agora = new Date().toISOString();
      const l = { id: nid, numero, revisao: 1, criadoEm: agora, atualizadoEm: agora, criadoPorIp: ip, ...sanitizeLaudo(body) };
      await writeJsonAtomic(path.join(LDIR, nid + '.json'), l);
      await audit({ acao: 'laudo_criado', laudo: nid, patrimonio: l.patrimonio, ip });
      return json(res, 201, l);
    }
    return json(res, 405, { erro: 'Método não permitido.' });
  }
  if (!LID_RE.test(id)) { req.resume(); return json(res, 400, { erro: 'id de laudo inválido' }); }
  const file = path.join(LDIR, id + '.json');
  if (req.method === 'GET') {
    const l = await fsp.readFile(file, 'utf8').catch(() => null);
    return l ? json(res, 200, JSON.parse(l)) : json(res, 404, { erro: 'Laudo não encontrado.' });
  }
  if (req.method === 'PUT') {
    let body;
    try { body = await readJsonBody(req, 300000); } catch { return json(res, 400, { erro: 'Dados inválidos.' }); }
    const out = await withLock('laudo:' + id, async () => {
      const atual = JSON.parse(await fsp.readFile(file, 'utf8').catch(() => 'null'));
      if (!atual) return null;
      if (atual.assinaturaDigital || atual.assinaturaFisica) return { travado: true };
      if (body.revisao && +body.revisao !== atual.revisao) return { conflito: atual.revisao };
      // guarda a versao anterior (historico de revisoes)
      await fsp.writeFile(path.join(LDIR, `${id}.r${atual.revisao}.json.bak`), JSON.stringify(atual, null, 2));
      const novo = { ...atual, ...sanitizeLaudo(body), id: atual.id, numero: atual.numero, criadoEm: atual.criadoEm, criadoPorIp: atual.criadoPorIp, revisao: atual.revisao + 1, atualizadoEm: new Date().toISOString() };
      await writeJsonAtomic(file, novo);
      return novo;
    });
    if (!out) return json(res, 404, { erro: 'Laudo não encontrado.' });
    if (out.travado) return json(res, 409, { erro: 'Laudo assinado: não pode mais ser alterado.' });
    if (out.conflito) return json(res, 409, { erro: `O laudo foi alterado em outro lugar (revisão ${out.conflito}). Recarregue antes de salvar.` });
    await audit({ acao: 'laudo_atualizado', laudo: id, revisao: out.revisao, status: out.status, ip });
    return json(res, 200, out);
  }
  json(res, 405, { erro: 'Método não permitido.' });
}

// ------------------------------------------------------------------ folhas de recebimento (OCR)
// Cada folha: várias linhas (SELB, data, local, CPF, nome). A leitura é feita no navegador;
// o servidor guarda o resultado conferido, a foto original e a imagem retificada (anexos).
const COLS_RECEB = ['selb', 'data', 'local', 'cpf', 'nome'];
const ITENS_RECEB = ['preto', 'azul', 'magenta', 'amarelo', 'caixa']; // cores (azul = ciano) e caixa de manutenção
// mesma regra do navegador para separar vários SELBs numa entrega ("A123, A124")
const RecebOCR = require(path.join(WEB, 'receb-ocr.js'));
function sanitizeFolha(b) {
  const F = {
    titulo: txt(b.titulo, 160), obs: txt(b.obs, 2000), dataFolha: /^\d{4}-\d{2}-\d{2}$/.test(b.dataFolha || '') ? b.dataFolha : '',
    linhas: (Array.isArray(b.linhas) ? b.linhas : []).slice(0, 300).map(l => {
      const o = { n: Math.max(0, Math.min(999, parseInt(l && l.n, 10) || 0)), revisado: !!(l && l.revisado), escrita: !!(l && l.escrita), conf: {} };
      for (const k of COLS_RECEB) o[k] = txt(l && l[k], k === 'local' || k === 'nome' ? 160 : k === 'selb' ? 300 : 40).replace(/[\r\n\t]+/g, ' ').trim();
      o.selb = RecebOCR.juntarSelbs(RecebOCR.separarSelbs(o.selb).map(x => x.toUpperCase().slice(0, 40)).slice(0, 30));
      o.dataIso = /^\d{4}-\d{2}-\d{2}$/.test((l && l.dataIso) || '') ? l.dataIso : '';
      for (const k of COLS_RECEB) { const c = l && l.conf && +l.conf[k]; if (c >= 0 && c <= 100) o.conf[k] = Math.round(c); }
      // leitura original do OCR e motor usado (modo treinamento: compara com o texto conferido)
      o.lido = {};
      if (l && l.lido && typeof l.lido === 'object') for (const k of ['selb', 'data', 'local']) if (l.lido[k] != null) o.lido[k] = txt(l.lido[k], 300);
      o.motor = ['servidor', 'navegador'].includes(l && l.motor) ? l.motor : '';
      // itens entregues (tintas/toners por cor e caixa de manutenção), por SELB da linha
      o.itens = (Array.isArray(l && l.itens) ? l.itens : []).slice(0, 80).map(it => ({
        selb: txt(it && it.selb, 40).toUpperCase().trim(), item: ITENS_RECEB.includes(it && it.item) ? it.item : '',
        qtd: Math.max(1, Math.min(99, parseInt(it && it.qtd, 10) || 1)), tipo: ['tinta', 'toner'].includes(it && it.tipo) ? it.tipo : '',
      })).filter(it => it.item);
      return o;
    }).filter(l => l.escrita || COLS_RECEB.some(k => l[k]) || l.itens.length), // escrita: linha preenchida só com nome/assinatura também conta
    grade: null,
  };
  // posições das linhas na imagem retificada (para mostrar o recorte de cada linha)
  const g = b.grade;
  if (g && Array.isArray(g.linhas) && g.linhas.length <= 400) {
    F.grade = { w: +g.w || 0, h: +g.h || 0, linhas: g.linhas.map(v => Math.max(0, Math.round(+v || 0))), colunas: (Array.isArray(g.colunas) ? g.colunas : []).slice(0, 20).map(v => Math.max(0, Math.round(+v || 0))) };
  }
  return F;
}
const resumoFolha = f => ({
  id: f.id, titulo: f.titulo, dataFolha: f.dataFolha, criadoEm: f.criadoEm, atualizadoEm: f.atualizadoEm, revisao: f.revisao, manual: f.manual ? { hora: f.manual.hora || '' } : false,
  total: f.linhas.length, pendentes: f.linhas.filter(l => !l.revisado).length,
});
async function listFolhas(completo) {
  const names = (await fsp.readdir(RDIR)).filter(n => n.endsWith('.json') && RID_RE.test(n.slice(0, -5)));
  const out = [];
  for (const n of names) {
    try {
      const f = JSON.parse(await fsp.readFile(path.join(RDIR, n), 'utf8'));
      out.push(completo ? { ...resumoFolha(f), linhas: f.linhas } : resumoFolha(f));
    } catch { /* ignora */ }
  }
  return out.sort((a, b) => String(b.criadoEm).localeCompare(String(a.criadoEm)));
}
async function recebRoute(req, res, url, id) {
  if (!canRead(req, url)) { req.resume(); return json(res, 401, { erro: 'Token de leitura necessário.' }); }
  const ip = ipOf(req);
  if (!id) {
    if (req.method === 'GET') return json(res, 200, await listFolhas(url.searchParams.get('linhas') === '1'));
    if (req.method === 'POST') {
      let body;
      try { body = await readJsonBody(req, 500000); } catch { return json(res, 400, { erro: 'Dados inválidos.' }); }
      const agora = new Date();
      const nid = agora.toISOString().slice(0, 10).replace(/-/g, '') + '-' + crypto.randomBytes(3).toString('hex');
      const f = { id: nid, revisao: 1, criadoEm: agora.toISOString(), atualizadoEm: agora.toISOString(), criadoPorIp: ip, ...sanitizeFolha(body) };
      await writeJsonAtomic(path.join(RDIR, nid + '.json'), f);
      await audit({ acao: 'folha_recebimento_criada', folha: nid, linhas: f.linhas.length, ip });
      return json(res, 201, f);
    }
    return json(res, 405, { erro: 'Método não permitido.' });
  }
  if (!RID_RE.test(id)) { req.resume(); return json(res, 400, { erro: 'id de folha inválido' }); }
  const file = path.join(RDIR, id + '.json');
  if (req.method === 'GET') {
    const f = await fsp.readFile(file, 'utf8').catch(() => null);
    return f ? json(res, 200, JSON.parse(f)) : json(res, 404, { erro: 'Folha não encontrada.' });
  }
  if (req.method === 'PUT') {
    let body;
    try { body = await readJsonBody(req, 500000); } catch { return json(res, 400, { erro: 'Dados inválidos.' }); }
    const out = await withLock('receb:' + id, async () => {
      const atual = JSON.parse(await fsp.readFile(file, 'utf8').catch(() => 'null'));
      if (!atual) return null;
      if (body.revisao && +body.revisao !== atual.revisao) return { conflito: atual.revisao };
      await fsp.writeFile(path.join(RDIR, `${id}.r${atual.revisao}.json.bak`), JSON.stringify(atual, null, 2));
      const san = sanitizeFolha(body);
      const novo = { ...atual, ...san, grade: san.grade || atual.grade, id, criadoEm: atual.criadoEm, criadoPorIp: atual.criadoPorIp, revisao: atual.revisao + 1, atualizadoEm: new Date().toISOString() };
      await writeJsonAtomic(file, novo);
      return novo;
    });
    if (!out) return json(res, 404, { erro: 'Folha não encontrada.' });
    if (out.conflito) return json(res, 409, { erro: `A folha foi alterada em outro lugar (revisão ${out.conflito}). Recarregue antes de salvar.` });
    await audit({ acao: 'folha_recebimento_atualizada', folha: id, revisao: out.revisao, ip });
    return json(res, 200, out);
  }
  if (req.method === 'DELETE') {
    // não apaga: renomeia (rastro de auditoria), igual aos anexos
    const ok = await withLock('receb:' + id, async () => fsp.rename(file, file + '.removido').then(() => true, () => false));
    if (!ok) return json(res, 404, { erro: 'Folha não encontrada.' });
    await audit({ acao: 'folha_recebimento_removida', folha: id, ip });
    return json(res, 200, { ok: true });
  }
  json(res, 405, { erro: 'Método não permitido.' });
}

// ------------------------------------------------------------------ cadastro de locais e correção em lote
const LOCAIS_FILE = path.join(RDIR, 'locais.json');
const LOCID_RE = /^[0-9a-f]{10}$/;
const CATID_RE = /^[0-9a-f]{8}$/;
const CAT_CORES = ['azul', 'verde', 'ambar', 'vermelho', 'violeta', 'rosa', 'ciano', 'cinza'];
const normRec = t => String(t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();
const chaveSelbRec = t => normRec(t).replace(/ /g, '');
async function lerLocais() { try { return JSON.parse(await fsp.readFile(LOCAIS_FILE, 'utf8')); } catch { return { locais: [], removidos: [] }; } }
function sanitizeLocal(b) {
  const t = (k, max) => txt(b && b[k], max).replace(/[\r\n\t]+/g, ' ').trim();
  return {
    nome: t('nome', 160), logradouro: t('logradouro', 200), numero: t('numero', 20), complemento: t('complemento', 120),
    bairro: t('bairro', 120), cidade: t('cidade', 120), uf: t('uf', 2).toUpperCase().replace(/[^A-Z]/g, ''),
    cep: t('cep', 9).replace(/[^\d-]/g, ''), referencia: t('referencia', 300), obs: txt(b && b.obs, 1000),
    pai: LOCID_RE.test(t('pai', 10)) ? t('pai', 10) : '', // sublocal (sala, bloco...) de um local principal
    categoria: CATID_RE.test(t('categoria', 8)) ? t('categoria', 8) : '', // categoria personalizada (Escola, UBS...)
  };
}
// endereço padrão (cidade, UF e CEP do município): preenche os locais novos e orienta as buscas no mapa
function sanitizePadroes(b) {
  const t = (k, max) => txt(b && b[k], max).replace(/[\r\n\t]+/g, ' ').trim();
  const cep = t('cep', 9).replace(/\D/g, '');
  return { cidade: t('cidade', 120), uf: t('uf', 2).toUpperCase().replace(/[^A-Z]/g, ''), cep: cep.length === 8 ? cep.slice(0, 5) + '-' + cep.slice(5) : '' };
}
async function padroesRoute(req, res, ip) {
  if (req.method === 'GET') { req.resume(); return json(res, 200, (await lerLocais()).padroes || { cidade: '', uf: '', cep: '' }); }
  if (req.method !== 'PUT') { req.resume(); return json(res, 405, { erro: 'Método não permitido.' }); }
  let b; try { b = await readJsonBody(req, 5000); } catch { return json(res, 400, { erro: 'Dados inválidos.' }); }
  const P = sanitizePadroes(b);
  if (P.uf && !UFS.has(P.uf)) return json(res, 400, { erro: 'UF inválida.' });
  await withLock('receb-locais', async () => { const db = await lerLocais(); db.padroes = P; await writeJsonAtomic(LOCAIS_FILE, db); });
  await audit({ acao: 'locais_padroes', ...P, ip });
  return json(res, 200, P);
}
// sublocal: um nível só. O principal não pode ser sublocal; quem vira sublocal passa os seus sublocais para o novo principal
function ajustarPai(db, L, id) {
  if (!L.pai) return null;
  const p = db.locais.find(x => x.id === L.pai);
  if (!p || L.pai === id) return 'Local principal inválido.';
  if (p.pai) L.pai = p.pai; // escolheu um sublocal: usa o principal dele
  if (L.pai === id) return 'Local principal inválido.';
  if (id) for (const x of db.locais) if (x.pai === id) x.pai = L.pai;
  return null;
}
async function locaisRoute(req, res, url, id) {
  if (!canRead(req, url)) { req.resume(); return json(res, 401, { erro: 'Token de leitura necessário.' }); }
  const ip = ipOf(req);
  if (id === 'unificar') return unificarLocais(req, res, ip);
  if (id === 'geocodificar') {
    // procura a posição de todos os locais com endereço e sem posição (em segundo plano, 1 por segundo)
    if (req.method !== 'POST') { req.resume(); return json(res, 405, { erro: 'Método não permitido.' }); }
    req.resume();
    if (!GEOCODIFICAR) return json(res, 400, { erro: 'Busca de posição desligada (Configurações › Mapa e endereços).' });
    const db = await lerLocais(), ids = db.locais.filter(l => temEndereco(l, db.padroes) && l.lat == null).map(l => l.id);
    ids.forEach(agendarGeo);
    return json(res, 200, { agendados: ids.length });
  }
  if (id === 'categorias') return categoriasRoute(req, res, ip);
  if (id === 'padroes') return padroesRoute(req, res, ip);
  if (id === 'categorizar') return categorizarLocais(req, res, ip);
  if (id && !LOCID_RE.test(id)) { req.resume(); return json(res, 400, { erro: 'id de local inválido' }); }
  if (req.method === 'GET' && !id) return json(res, 200, (await lerLocais()).locais);
  let body = {};
  if (req.method === 'POST' || req.method === 'PUT') {
    try { body = await readJsonBody(req, 20000); } catch { return json(res, 400, { erro: 'Dados inválidos.' }); }
  }
  const out = await withLock('receb-locais', async () => {
    const db = await lerLocais();
    const agora = new Date().toISOString();
    const dup = (nome, exceto) => db.locais.find(l => l.id !== exceto && normRec(l.nome) === normRec(nome));
    if (req.method === 'POST' && !id) {
      const L = sanitizeLocal(body);
      if (!L.nome) return { code: 400, erro: 'Informe o nome do local.' };
      if (dup(L.nome)) return { code: 409, erro: `Já existe o local "${dup(L.nome).nome}".` };
      const ep = ajustarPai(db, L, ''); if (ep) return { code: 400, erro: ep };
      if (L.categoria && !(db.categorias || []).some(c => c.id === L.categoria)) L.categoria = '';
      const novo = { id: crypto.randomBytes(5).toString('hex'), ...L, criadoEm: agora, atualizadoEm: agora };
      db.locais.push(novo); await writeJsonAtomic(LOCAIS_FILE, db);
      if (temEndereco(novo, db.padroes)) agendarGeo(novo.id);
      return { code: 201, obj: novo, audit: { acao: 'local_cadastrado', local: novo.id, nome: novo.nome } };
    }
    const i = db.locais.findIndex(l => l.id === id);
    if (!id || i < 0) return { code: id ? 404 : 405, erro: id ? 'Local não encontrado.' : 'Método não permitido.' };
    if (req.method === 'PUT') {
      const L = sanitizeLocal(body);
      if (!L.nome) return { code: 400, erro: 'Informe o nome do local.' };
      if (dup(L.nome, id)) return { code: 409, erro: `Já existe o local "${dup(L.nome, id).nome}".` };
      const ep = ajustarPai(db, L, id); if (ep) return { code: 400, erro: ep };
      if (L.categoria && !(db.categorias || []).some(c => c.id === L.categoria)) L.categoria = '';
      const antes = db.locais[i];
      db.locais[i] = { ...antes, ...L, atualizadoEm: agora };
      // endereço novo (e posição não marcada à mão): procura a posição de novo
      if (temEndereco(db.locais[i], db.padroes) && (antes.lat == null || chaveEndereco(antes) !== chaveEndereco(db.locais[i])) && !['manual', 'gps'].includes(antes.geoFonte)) agendarGeo(id);
      await writeJsonAtomic(LOCAIS_FILE, db);
      return { code: 200, obj: db.locais[i], audit: { acao: 'local_alterado', local: id, nome: L.nome } };
    }
    if (req.method === 'DELETE') {
      // fica guardado em "removidos" (auditoria); as entregas não são alteradas
      const [rem] = db.locais.splice(i, 1);
      for (const x of db.locais) if (x.pai === id) x.pai = ''; // sublocais viram locais principais
      db.removidos = [...(db.removidos || []), { ...rem, removidoEm: agora, removidoPorIp: ip }];
      await writeJsonAtomic(LOCAIS_FILE, db);
      return { code: 200, obj: { ok: true }, audit: { acao: 'local_removido', local: id, nome: rem.nome } };
    }
    return { code: 405, erro: 'Método não permitido.' };
  });
  if (out.audit) await audit({ ...out.audit, ip });
  return json(res, out.code, out.erro ? { erro: out.erro } : out.obj);
}

// categorias dos locais (personalizáveis): GET lista; PUT grava a lista inteira [{id?, nome, cor}].
// Categoria removida sai dos locais que a usavam.
async function categoriasRoute(req, res, ip) {
  if (req.method === 'GET') return json(res, 200, (await lerLocais()).categorias || []);
  if (req.method !== 'PUT') { req.resume(); return json(res, 405, { erro: 'Método não permitido.' }); }
  let b; try { b = await readJsonBody(req, 50000); } catch { return json(res, 400, { erro: 'Dados inválidos.' }); }
  const lista = (Array.isArray(b) ? b : Array.isArray(b && b.categorias) ? b.categorias : []).slice(0, 100);
  const out = await withLock('receb-locais', async () => {
    const db = await lerLocais(), novas = [];
    for (const c of lista) {
      const nome = txt(c && c.nome, 60).replace(/[\r\n\t]+/g, ' ').trim();
      if (!nome) continue;
      if (novas.some(x => normRec(x.nome) === normRec(nome))) return { erro: `Categoria repetida: "${nome}".` };
      const id = CATID_RE.test(c.id) && (db.categorias || []).some(x => x.id === c.id) ? c.id : crypto.randomBytes(4).toString('hex');
      novas.push({ id, nome, cor: CAT_CORES.includes(c.cor) ? c.cor : CAT_CORES[novas.length % CAT_CORES.length] });
    }
    const ids = new Set(novas.map(c => c.id));
    let limpos = 0;
    for (const l of db.locais) if (l.categoria && !ids.has(l.categoria)) { l.categoria = ''; limpos++; }
    db.categorias = novas;
    await writeJsonAtomic(LOCAIS_FILE, db);
    return { categorias: novas, limpos };
  });
  if (out.erro) return json(res, 400, { erro: out.erro });
  await audit({ acao: 'locais_categorias', categorias: out.categorias.map(c => c.nome), ip });
  return json(res, 200, out.categorias);
}
// define a categoria de vários locais de uma vez (nomes sem cadastro são cadastrados)
async function categorizarLocais(req, res, ip) {
  if (req.method !== 'POST') { req.resume(); return json(res, 405, { erro: 'Método não permitido.' }); }
  let b; try { b = await readJsonBody(req, 50000); } catch { return json(res, 400, { erro: 'Dados inválidos.' }); }
  const nomes = [...new Set((Array.isArray(b.nomes) ? b.nomes : []).map(v => txt(v, 160).replace(/[\r\n\t]+/g, ' ').trim()).filter(Boolean))].slice(0, 500);
  const cat = txt(b.categoria, 8);
  if (!nomes.length) return json(res, 400, { erro: 'Selecione ao menos um local.' });
  const out = await withLock('receb-locais', async () => {
    const db = await lerLocais(), agora = new Date().toISOString();
    if (cat && !(db.categorias || []).some(c => c.id === cat)) return { erro: 'Categoria não encontrada.' };
    for (const nome of nomes) {
      let L = db.locais.find(l => normRec(l.nome) === normRec(nome));
      if (!L) { L = { id: crypto.randomBytes(5).toString('hex'), ...sanitizeLocal({ nome }), criadoEm: agora }; db.locais.push(L); }
      L.categoria = cat; L.atualizadoEm = agora;
    }
    await writeJsonAtomic(LOCAIS_FILE, db);
    return { n: nomes.length };
  });
  if (out.erro) return json(res, 400, { erro: out.erro });
  await audit({ acao: 'locais_categorizados', categoria: cat, nomes, ip });
  return json(res, 200, out);
}

// textos da aba Recebimentos e submenus (títulos, abas, ajudas) personalizados; vazio = texto padrão
const TEXTOS_FILE = path.join(RDIR, 'textos.json');
async function textosRoute(req, res, url) {
  if (!canRead(req, url)) { req.resume(); return json(res, 401, { erro: 'Token de leitura necessário.' }); }
  if (req.method === 'GET') { try { return json(res, 200, JSON.parse(await fsp.readFile(TEXTOS_FILE, 'utf8'))); } catch { return json(res, 200, {}); } }
  if (req.method !== 'PUT') { req.resume(); return json(res, 405, { erro: 'Método não permitido.' }); }
  let b; try { b = await readJsonBody(req, 100000); } catch { return json(res, 400, { erro: 'Dados inválidos.' }); }
  const out = {};
  for (const [k, v] of Object.entries(b && typeof b === 'object' ? b : {}).slice(0, 200)) {
    if (!/^[a-z]+\.[a-zA-Z]+$/.test(k) || k.length > 60 || typeof v !== 'string') continue;
    const t = v.replace(/\r/g, '').trim().slice(0, 1000);
    if (t) out[k] = t;
  }
  await writeJsonAtomic(TEXTOS_FILE, out);
  await audit({ acao: 'recebimentos_textos', chaves: Object.keys(out), ip: ipOf(req) });
  return json(res, 200, out);
}

// garante cadastro para os nomes de local informados (ex.: local vinculado no cadastro do SELB); devolve os criados
async function garantirLocais(nomes) {
  nomes = [...new Set(nomes.map(n => String(n || '').trim()).filter(Boolean))];
  if (!nomes.length) return [];
  return withLock('receb-locais', async () => {
    const db = await lerLocais(), agora = new Date().toISOString(), criados = [];
    for (const nome of nomes) {
      if (db.locais.some(l => normRec(l.nome) === normRec(nome))) continue;
      const n = { id: crypto.randomBytes(5).toString('hex'), ...sanitizeLocal({ nome }), criadoEm: agora, atualizadoEm: agora };
      db.locais.push(n); criados.push(n.nome);
    }
    if (criados.length) await writeJsonAtomic(LOCAIS_FILE, db);
    return criados;
  });
}

// ---- posição dos locais no mapa (latitude/longitude)
// Pelo endereço: OpenStreetMap (Nominatim), uma consulta por segundo, sem chave (GEOCODIFICAR=0 desliga;
// GEOCODER_URL troca o serviço). Ou marcada à mão no mapa / pelo GPS do celular (essas não são trocadas sozinhas).
// sem cidade no local, vale a cidade do endereço padrão (pad)
const temEndereco = (L, pad) => !!(L && (L.logradouro || L.cep) && (L.cidade || L.cep || (pad && pad.cidade)));
const comPadroes = (L, pad) => pad ? { ...L, cidade: L.cidade || pad.cidade || '', uf: L.uf || (L.cidade && L.cidade !== pad.cidade ? '' : pad.uf) || '' } : L;
// OpenStreetMap (Nominatim): no máximo 1 consulta por segundo, para todos os usos (fila, busca, mapa)
let nomiCadeia = Promise.resolve(), nomiUltimo = 0;
function nominatim(u) {
  const vez = nomiCadeia.then(async () => {
    const espera = nomiUltimo + 1100 - Date.now();
    if (espera > 0) await new Promise(ok => setTimeout(ok, espera));
    nomiUltimo = Date.now();
  });
  nomiCadeia = vez.catch(() => {});
  return vez.then(async () => {
    const r = await fetch(u, { headers: { 'User-Agent': 'CentralDiag/1.0 (servidor interno de TI)' }, signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw new Error('serviço de mapas ' + r.status);
    return r.json();
  });
}
const chaveEndereco = L => normRec([L.logradouro, L.numero, L.bairro, L.cidade, L.uf, L.cep].join(' '));
async function geocodificar(L, pad) {
  L = comPadroes(L, pad);
  const tentar = async params => {
    const u = new URL(GEOCODER_URL);
    for (const [k, v] of Object.entries({ format: 'jsonv2', limit: '1', countrycodes: 'br', 'accept-language': 'pt-BR', addressdetails: '1', ...params })) if (v) u.searchParams.set(k, v);
    const j = await nominatim(u);
    if (!j || !j[0]) return null;
    // busca pelo endereço: rua e número vieram de quem digitou; o mapa só completa bairro, cidade, UF e CEP
    const { logradouro, numero, ...partes } = partesEndereco(j[0].address);
    return { lat: +(+j[0].lat).toFixed(6), lon: +(+j[0].lon).toFixed(6), achado: j[0].display_name || '', partes };
  };
  // endereço completo; se não achar, sem o número; por fim só CEP/cidade (fica no centro da rua/cidade)
  const rua = [L.logradouro, L.numero].filter(Boolean).join(', ');
  return (L.logradouro && await tentar({ street: [L.numero, L.logradouro].filter(Boolean).join(' '), city: L.cidade, state: L.uf, postalcode: L.cep }))
    || (L.logradouro && await tentar({ q: [rua, L.bairro, L.cidade, L.uf].filter(Boolean).join(', ') }))
    || (L.logradouro && await tentar({ street: L.logradouro, city: L.cidade, state: L.uf }))
    || await tentar({ postalcode: L.cep, city: L.cidade, state: L.uf });
}
// endereço do OpenStreetMap -> campos do cadastro (rua, número, bairro, cidade, UF, CEP)
const UFS = new Set('AC AL AP AM BA CE DF ES GO MA MT MS MG PA PB PR PE PI RJ RN RS RO RR SC SP SE TO'.split(' '));
function partesEndereco(a) {
  if (!a || typeof a !== 'object') return {};
  const uf = String(a['ISO3166-2-lvl4'] || '').replace(/^BR-/, '');
  const cep = String(a.postcode || '').replace(/\D/g, '');
  const p = {
    logradouro: a.road || a.pedestrian || a.footway || a.residential || '', numero: a.house_number || '',
    bairro: a.suburb || a.neighbourhood || a.quarter || a.city_district || '', cidade: a.city || a.town || a.village || a.municipality || '',
    uf: UFS.has(uf) ? uf : '', cep: cep.length === 8 ? cep.slice(0, 5) + '-' + cep.slice(5) : '',
  };
  return Object.fromEntries(Object.entries(p).filter(([, v]) => v).map(([k, v]) => [k, String(v).slice(0, 200)]));
}
// completa só os campos vazios do local (nunca troca o que foi digitado)
function completarVazios(L, partes) {
  const feitos = [];
  for (const [k, v] of Object.entries(partes || {})) if (v && !String(L[k] || '').trim()) { L[k] = v; feitos.push(k); }
  return feitos;
}
// posição -> endereço (marcada no mapa / GPS do celular)
async function enderecoDaPosicao(lat, lon) {
  const u = new URL(GEOCODER_URL.replace(/\/search\/?$/, '/reverse'));
  for (const [k, v] of Object.entries({ format: 'jsonv2', lat, lon, zoom: '18', addressdetails: '1', 'accept-language': 'pt-BR' })) u.searchParams.set(k, v);
  const j = await nominatim(u);
  return j && j.address ? partesEndereco(j.address) : {};
}
// CEP -> endereço (ViaCEP, base dos Correios); guardado em memória
const cepCache = new Map();
async function buscarCep(cep) {
  const d = String(cep || '').replace(/\D/g, '');
  if (d.length !== 8) throw new Error('CEP deve ter 8 números.');
  if (cepCache.has(d)) return cepCache.get(d);
  const r = await fetch(CEP_URL.replace('{cep}', d), { headers: { 'User-Agent': 'CentralDiag/1.0' }, signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw new Error('consulta do CEP ' + r.status);
  const j = await r.json();
  if (!j || j.erro) return null;
  const res = Object.fromEntries(Object.entries({ cep: d.slice(0, 5) + '-' + d.slice(5), logradouro: j.logradouro, bairro: j.bairro, cidade: j.localidade, uf: UFS.has(j.uf) ? j.uf : '', complemento: '' })
    .filter(([, v]) => v).map(([k, v]) => [k, String(v).slice(0, 200)]));
  if (cepCache.size > 2000) cepCache.clear();
  cepCache.set(d, res);
  return res;
}
async function cepRoute(req, res, url, cep) {
  req.resume();
  if (!canRead(req, url)) return json(res, 401, { erro: 'Token de leitura necessário.' });
  try {
    const r = await buscarCep(cep);
    return r ? json(res, 200, r) : json(res, 404, { erro: 'CEP não encontrado.' });
  } catch (e) { return json(res, /8 números/.test(e.message) ? 400 : 502, { erro: e.message }); }
}

// busca pelo nome do lugar (escola, UBS, prefeitura...): GET /api/endereco/busca?q=nome[&cidade=&uf=][&todo=1]
// Só na cidade informada (a do formulário; vazia = a do endereço padrão): os resultados de outras cidades são descartados.
// todo=1 (ou sem cidade nenhuma): Brasil todo. Guardado em memória.
const buscaCache = new Map();
async function buscarLugar(q, area, todo) {
  const cidade = !todo && area && area.cidade ? area.cidade : '', uf = cidade ? area.uf || '' : '';
  const k = normRec([q, cidade, uf, todo ? 'todo' : ''].join(' '));
  if (buscaCache.has(k)) return buscaCache.get(k);
  const tentar = async (texto, limite) => {
    const u = new URL(GEOCODER_URL);
    for (const [c, v] of Object.entries({ format: 'jsonv2', limit: String(limite), countrycodes: 'br', 'accept-language': 'pt-BR', addressdetails: '1', q: texto })) u.searchParams.set(c, v);
    const j = await nominatim(u);
    return (Array.isArray(j) ? j : []).filter(x => x && x.lat && x.lon).map(x => ({
      nome: String(x.name || String(x.display_name || '').split(',')[0] || '').slice(0, 160), endereco: String(x.display_name || '').slice(0, 300),
      tipo: String(x.type || '').slice(0, 40), lat: +(+x.lat).toFixed(6), lon: +(+x.lon).toFixed(6), partes: partesEndereco(x.address),
    }));
  };
  let out;
  if (cidade) {
    const nc = normRec(cidade);
    const naCidade = x => (x.partes.cidade ? normRec(x.partes.cidade) === nc : (' ' + normRec(x.endereco) + ' ').includes(' ' + nc + ' '))
      && (!uf || !x.partes.uf || x.partes.uf === uf);
    const todos = await tentar([q, cidade, uf].filter(Boolean).join(', '), 10), lista = todos.filter(naCidade).slice(0, 6);
    out = { resultados: lista, cidade, uf, restrito: true, descartados: todos.length - lista.length };
  } else out = { resultados: await tentar(q, 6), cidade: '', uf: '', restrito: false, descartados: 0 };
  if (buscaCache.size > 500) buscaCache.clear();
  buscaCache.set(k, out);
  return out;
}
async function buscaLugarRoute(req, res, url) {
  req.resume();
  if (!canRead(req, url)) return json(res, 401, { erro: 'Token de leitura necessário.' });
  if (!GEOCODIFICAR) return json(res, 400, { erro: 'Busca no mapa desligada (Configurações › Mapa e endereços).' });
  const limpa = (k, n) => txt(url.searchParams.get(k), n).replace(/[\r\n\t]+/g, ' ').trim();
  const q = limpa('q', 160);
  if (q.length < 3) return json(res, 400, { erro: 'Digite ao menos 3 letras.' });
  // cidade do formulário; vazia = endereço padrão
  const cidade = limpa('cidade', 120), ufQ = limpa('uf', 2).toUpperCase();
  const area = cidade ? { cidade, uf: UFS.has(ufQ) ? ufQ : '' } : (await lerLocais()).padroes;
  try { return json(res, 200, await buscarLugar(q, area, url.searchParams.get('todo') === '1')); }
  catch (e) { return json(res, 502, { erro: 'O serviço de mapas não respondeu (' + e.message + ').' }); }
}

const geo = { fila: [], rodando: false };
function agendarGeo(id) { if (GEOCODIFICAR && !geo.fila.includes(id)) { geo.fila.push(id); processarGeo(); } }
async function processarGeo() {
  if (quem.getStore()) return quem.exit(() => processarGeo()); // tarefa automática: não leva o usuário do pedido que a disparou
  if (geo.rodando) return;
  geo.rodando = true;
  try {
    while (geo.fila.length) {
      // lê depois de quem está gravando (agendarGeo é chamado no meio da gravação do local)
      const id = geo.fila.shift(), db0 = await withLock('receb-locais', lerLocais), L = db0.locais.find(l => l.id === id);
      if (!L || !temEndereco(L, db0.padroes) || ['manual', 'gps'].includes(L.geoFonte)) continue;
      let r = null;
      try { r = await geocodificar(L, db0.padroes); } catch (e) { console.error('posição do local:', e.message); }
      await withLock('receb-locais', async () => {
        const db = await lerLocais(), x = db.locais.find(l => l.id === id);
        if (!x || ['manual', 'gps'].includes(x.geoFonte)) return;
        Object.assign(x, r ? { lat: r.lat, lon: r.lon, geoFonte: 'endereco', geoAchado: r.achado.slice(0, 300) } : { lat: null, lon: null, geoFonte: 'nao-achado', geoAchado: '' }, { geoEm: new Date().toISOString() });
        if (r) completarVazios(x, r.partes); // CEP, bairro, UF... que faltavam
        x.geoEndereco = chaveEndereco(x);
        await writeJsonAtomic(LOCAIS_FILE, db);
      });
    }
  } finally { geo.rodando = false; }
}
// posição marcada à mão/GPS ({lat, lon, fonte}) ou nova busca pelo endereço ({buscar: true})
async function posicaoLocalRoute(req, res, url, id) {
  if (!canRead(req, url)) { req.resume(); return json(res, 401, { erro: 'Token de leitura necessário.' }); }
  if (req.method !== 'POST') { req.resume(); return json(res, 405, { erro: 'Método não permitido.' }); }
  let b; try { b = await readJsonBody(req, 5000); } catch { return json(res, 400, { erro: 'Dados inválidos.' }); }
  let novo, partes = {};
  if (b.buscar) {
    const db0 = await lerLocais(), L = db0.locais.find(l => l.id === id);
    if (!L) return json(res, 404, { erro: 'Local não encontrado.' });
    if (!GEOCODIFICAR) return json(res, 400, { erro: 'Busca de posição desligada (Configurações › Mapa e endereços).' });
    if (!temEndereco(L, db0.padroes)) return json(res, 400, { erro: 'Preencha o endereço (rua e cidade, ou CEP) para buscar a posição.' });
    let r; try { r = await geocodificar(L, db0.padroes); } catch (e) { return json(res, 502, { erro: 'O serviço de mapas não respondeu (' + e.message + ').' }); }
    if (!r) return json(res, 404, { erro: 'Endereço não encontrado no mapa. Marque a posição à mão (arraste o marcador) ou use a localização do celular no local.' });
    novo = { lat: r.lat, lon: r.lon, geoFonte: 'endereco', geoAchado: r.achado.slice(0, 300) };
    partes = r.partes;
  } else if (b.limpar) {
    novo = { lat: null, lon: null, geoFonte: '', geoAchado: '' };
  } else {
    const lat = +b.lat, lon = +b.lon;
    if (!(Math.abs(lat) <= 90 && Math.abs(lon) <= 180) || (!lat && !lon)) return json(res, 400, { erro: 'Posição inválida.' });
    novo = { lat: +lat.toFixed(6), lon: +lon.toFixed(6), geoFonte: b.fonte === 'gps' ? 'gps' : 'manual', geoAchado: txt(b.achado, 300) };
    // escolhido na busca pelo nome: o endereço já veio junto; senão, o endereço do ponto marcado
    // (para completar o cadastro); sem serviço de mapas, segue sem ele
    if (b.partes && typeof b.partes === 'object') { const sp = sanitizeLocal({ nome: '-', ...b.partes }); partes = Object.fromEntries(['logradouro', 'numero', 'bairro', 'cidade', 'uf', 'cep'].filter(k => sp[k]).map(k => [k, sp[k]])); }
    else if (GEOCODIFICAR) partes = await enderecoDaPosicao(novo.lat, novo.lon).catch(() => ({}));
  }
  const out = await withLock('receb-locais', async () => {
    const db = await lerLocais(), x = db.locais.find(l => l.id === id);
    if (!x) return null;
    Object.assign(x, novo, { geoEm: new Date().toISOString() });
    // completa os campos vazios do endereço com o que o mapa achou (o digitado nunca é trocado)
    const completados = b.completar === false ? [] : completarVazios(x, partes);
    x.geoEndereco = chaveEndereco(x);
    await writeJsonAtomic(LOCAIS_FILE, db);
    return { ...x, completados, achadoPartes: partes };
  });
  if (!out) return json(res, 404, { erro: 'Local não encontrado.' });
  await audit({ acao: 'local_posicao', local: id, fonte: out.geoFonte, completados: out.completados, ip: ipOf(req) });
  return json(res, 200, out);
}

// unificar: os locais escolhidos viram sublocais (salas, blocos...) de um local principal.
// Nomes sem cadastro são cadastrados; as entregas não mudam (continuam com o nome da sala).
async function unificarLocais(req, res, ip) {
  if (req.method !== 'POST') { req.resume(); return json(res, 405, { erro: 'Método não permitido.' }); }
  let b; try { b = await readJsonBody(req, 50000); } catch { return json(res, 400, { erro: 'Dados inválidos.' }); }
  const limpa = v => txt(v, 160).replace(/[\r\n\t]+/g, ' ').trim();
  const principal = limpa(b.principal);
  const subs = [...new Set((Array.isArray(b.sublocais) ? b.sublocais : []).map(limpa).filter(n => n && normRec(n) !== normRec(principal)))].slice(0, 500);
  if (!principal || !subs.length) return json(res, 400, { erro: 'Informe o local principal e ao menos um sublocal.' });
  const out = await withLock('receb-locais', async () => {
    const db = await lerLocais(), agora = new Date().toISOString();
    const achar = nome => db.locais.find(l => normRec(l.nome) === normRec(nome));
    const criar = nome => { const n = { id: crypto.randomBytes(5).toString('hex'), ...sanitizeLocal({ nome }), criadoEm: agora, atualizadoEm: agora }; db.locais.push(n); return n; };
    const P = achar(principal) || criar(principal);
    if (P.pai) { P.pai = ''; P.atualizadoEm = agora; } // era sala de outro: vira principal
    for (const nome of subs) {
      const L = achar(nome) || criar(nome);
      for (const x of db.locais) if (x.pai === L.id) x.pai = P.id; // as salas dele passam para o novo principal
      L.pai = P.id; L.atualizadoEm = agora;
    }
    await writeJsonAtomic(LOCAIS_FILE, db);
    return { principal: P, n: subs.length };
  });
  await audit({ acao: 'locais_unificados', principal: out.principal.nome, sublocais: subs, ip });
  return json(res, 200, out);
}

// ------------------------------------------------------------------ estoque local (reserva de tinta, toner e caixa)
// Itens por código com quantidade, mínimo e onde ficam guardados; cada entrada/saída/contagem vira uma
// movimentação (histórico). O id do item pode vir do navegador (cadastro offline na fila).
// ------------------------------------------------------------------ etiquetas numeradas (QR em branco)
// Lotes de etiquetas com número sequencial (impressas antes de usar). Escaneando, a etiqueta é vinculada a uma
// impressora/SELB, local, patrimônio ou descrição livre, e guarda o histórico de reparos e serviços.
const ETQ_FILE = path.join(DATA, 'etiquetas.json');
const ETQ_TIPOS_SERV = ['reparo', 'servico', 'manutencao', 'obs'];
async function lerEtiquetasNum() { try { const e = JSON.parse(await fsp.readFile(ETQ_FILE, 'utf8')); return { prox: e.prox || 1, lotes: e.lotes || [], tags: e.tags || {} }; } catch { return { prox: 1, lotes: [], tags: {} }; } }
function limparVinculo(v) {
  if (!v || typeof v !== 'object') return null;
  const tipo = ['i', 'l', 'e', 'livre'].includes(v.tipo) ? v.tipo : '';
  const id = txt(v.id, 80).replace(/[\r\n\t]+/g, ' ').trim(), texto = txt(v.texto, 200).replace(/[\r\n\t]+/g, ' ').trim();
  if (!tipo || (tipo !== 'livre' && !id) || (tipo === 'livre' && !texto)) return null;
  return { tipo, id: tipo === 'i' ? id.toUpperCase() : tipo === 'livre' ? '' : id, texto };
}
const linkSecretoEtq = async n => { const t = (await lerEtiquetasNum()).tags[+n]; return (t && t.redireciona) || ''; };
const resumoEtq = t => ({ n: t.n, lote: t.lote, vinculo: t.vinculo || null, vinculadoEm: t.vinculadoEm || null, servicos: (t.servicos || []).length, ultimo: (t.servicos || []).slice(-1)[0] || null });
async function etiquetasNumRoute(req, res, url, num, acao, sid) {
  const ip = ipOf(req), por = req.acesso && req.acesso.usuario ? req.acesso.usuario.login : '';
  if (req.method === 'GET') {
    req.resume();
    const e = await lerEtiquetasNum();
    if (!num) return json(res, 200, { prox: e.prox, lotes: e.lotes.slice(-200).reverse(), tags: Object.values(e.tags).map(resumoEtq) });
    const t = e.tags[+num];
    if (t && t.redireciona && !ehAdmin(req)) { const { redireciona, ...resto } = t; return json(res, 200, resto); }
    return t ? json(res, 200, t) : json(res, 404, { erro: `A etiqueta nº ${String(num).padStart(6, '0')} não existe (nenhum lote com esse número foi gerado).` });
  }
  let b = {};
  if (req.method !== 'DELETE') { try { b = await readJsonBody(req, 20000); } catch { return json(res, 400, { erro: 'Dados inválidos.' }); } } else req.resume();
  const out = await withLock('etiquetas-num', async () => {
    const e = await lerEtiquetasNum(), agora = new Date().toISOString();
    if (!num && acao === 'lote' && req.method === 'POST') {
      const qtd = Math.max(1, Math.min(1000, parseInt(b.qtd, 10) || 0));
      if (e.prox + qtd > 999999) return { code: 400, erro: 'Limite de numeração atingido.' };
      const lote = { id: crypto.randomBytes(5).toString('hex'), de: e.prox, ate: e.prox + qtd - 1, qtd, criadoEm: agora, por, obs: txt(b.obs, 120).trim() };
      for (let n = lote.de; n <= lote.ate; n++) e.tags[n] = { n, lote: lote.id, criadoEm: agora, vinculo: null, servicos: [] };
      e.prox = lote.ate + 1; e.lotes.push(lote);
      await writeJsonAtomic(ETQ_FILE, e);
      return { code: 201, obj: lote, audit: { acao: 'etiquetas_lote', de: lote.de, ate: lote.ate } };
    }
    const t = num && e.tags[+num];
    if (!t) return { code: 404, erro: 'Etiqueta não encontrada.' };
    // opção secreta (só administrador): ao escanear, a etiqueta abre este link (ex.: um vídeo) em vez da Central.
    // O QR impresso não muda; a página da etiqueta continua em #etiqueta/N. Não entra no histórico, só na auditoria.
    if (!acao && req.method === 'PUT' && 'redireciona' in b) {
      if (!ehAdmin(req)) return { code: 403, erro: 'Só administradores.' };
      const u = b.redireciona === null ? '' : txt(b.redireciona, 500).trim();
      if (u && !/^https?:\/\/[^\s<>"']+$/i.test(u)) return { code: 400, erro: 'Informe um link começando com http:// ou https://.' };
      if (u) t.redireciona = u; else delete t.redireciona;
      await writeJsonAtomic(ETQ_FILE, e);
      return { code: 200, obj: t, audit: { acao: u ? 'etiqueta_redireciona' : 'etiqueta_redireciona_removido', n: t.n, url: u } };
    }
    if (!acao && req.method === 'PUT') {
      const v = b.vinculo === null ? null : limparVinculo(b.vinculo);
      if (b.vinculo !== null && !v) return { code: 400, erro: 'Escolha a que a etiqueta pertence (impressora, local, patrimônio ou descrição).' };
      const antes = t.vinculo;
      t.vinculo = v; t.vinculadoEm = v ? agora : null; t.vinculadoPor = v ? por : '';
      // o histórico registra as trocas de vínculo
      t.servicos.push({ id: crypto.randomBytes(5).toString('hex'), t: agora, tipo: 'vinculo', texto: v ? 'Vinculada a ' + (v.tipo === 'livre' ? v.texto : v.id + (v.texto ? ' · ' + v.texto : '')) : 'Vínculo removido' + (antes ? ' (era ' + (antes.id || antes.texto) + ')' : ''), por });
      await writeJsonAtomic(ETQ_FILE, e);
      return { code: 200, obj: t, audit: { acao: v ? 'etiqueta_vinculada' : 'etiqueta_desvinculada', n: t.n, tipo: v && v.tipo, id: v && (v.id || v.texto) } };
    }
    if (acao === 'servicos' && req.method === 'POST' && !sid) {
      const texto = txt(b.texto, 2000).trim(), tipo = ETQ_TIPOS_SERV.includes(b.tipo) ? b.tipo : 'servico';
      if (!texto) return { code: 400, erro: 'Descreva o reparo ou serviço.' };
      const quando = /^\d{4}-\d{2}-\d{2}/.test(b.quando || '') && Date.parse(b.quando) <= Date.now() + 86400000 ? new Date(b.quando).toISOString() : agora;
      const s = { id: crypto.randomBytes(5).toString('hex'), t: quando, tipo, texto, por, registradoEm: agora };
      t.servicos.push(s); t.servicos.sort((a, c) => a.t.localeCompare(c.t));
      if (t.servicos.length > 500) t.servicos = t.servicos.slice(-500);
      await writeJsonAtomic(ETQ_FILE, e);
      return { code: 201, obj: t, audit: { acao: 'etiqueta_servico', n: t.n, tipo } };
    }
    if (acao === 'servicos' && req.method === 'DELETE' && sid) {
      const i = t.servicos.findIndex(s => s.id === sid);
      if (i < 0) return { code: 404, erro: 'Registro não encontrado.' };
      const [s] = t.servicos.splice(i, 1);
      await writeJsonAtomic(ETQ_FILE, e);
      return { code: 200, obj: t, audit: { acao: 'etiqueta_servico_removido', n: t.n, texto: s.texto.slice(0, 80) } };
    }
    return { code: 405, erro: 'Método não permitido.' };
  });
  if (out.audit) await audit({ ...out.audit, ip });
  return json(res, out.code, out.erro ? { erro: out.erro } : out.obj);
}

// ------------------------------------------------------------------ ficha dos equipamentos (cadastro manual, sem script)
// Cadastrado pelo celular (normalmente escaneando a etiqueta numerada): patrimônio, tipo, marca/modelo, série, local,
// setor, configuração e uma foto da plaqueta. A chave é o patrimônio (sem patrimônio: ETQ-000123, da etiqueta).
const EQUIP_FILE = path.join(DATA, 'equipamentos.json');
const EQUIP_FOTOS = path.join(DATA, 'equip-fotos');
const EQUIP_TIPOS = ['desktop', 'notebook', 'allinone', 'monitor', 'impressora', 'nobreak', 'estabilizador', 'rede', 'projetor', 'tablet', 'outro'];
const EQUIP_SITUACOES = ['uso', 'reserva', 'manutencao', 'baixa'];
const EQUIP_CAMPOS = { marca: 60, modelo: 80, serie: 60, nomePc: 40, local: 40, localNome: 160, setor: 80, responsavel: 80, ramal: 40, usuarioLogin: 60,
  processador: 80, memoria: 200, armazenamento: 300, video: 200, monitor: 300, perifericos: 200,
  rede: 6, ip: 45, mac: 200, ponto: 40, dominio: 60,
  sistema: 60, licencaWin: 60, office: 60, antivirus: 60, programas: 500,
  aquisicao: 10, fornecedor: 120, notaFiscal: 40, garantia: 10, obs: 1000 };
const EQUIP_DATAS = ['aquisicao', 'garantia'];
// Componentes que podem ser vários (2 SSDs, pentes de memória, 2 monitores, cabo + Wi-Fi...). Cada lista gera um
// resumo no campo de texto antigo (armazenamento, memoria, video, monitor, mac), usado na busca, na lista e no histórico.
const EQUIP_LISTAS = {
  discos: { resumo: 'armazenamento', campos: { tipo: ['ssd_nvme', 'ssd_sata', 'hd', 'emmc', 'outro'], cap: 20, modelo: 60, serie: 60, obs: 80 } },
  memorias: { resumo: 'memoria', campos: { cap: 20, tipo: ['', 'ddr3', 'ddr4', 'ddr5', 'lpddr'], freq: 20, obs: 60 } },
  videos: { resumo: 'video', campos: { tipo: ['integrada', 'dedicada'], modelo: 80, mem: 20 } },
  monitores: { resumo: 'monitor', campos: { modelo: 80, pol: 10, patrimonio: 40, serie: 60, conexao: ['', 'hdmi', 'dp', 'vga', 'dvi', 'usbc'] } },
  redes: { resumo: 'mac', campos: { tipo: ['cabo', 'wifi', 'usb'], mac: 20, obs: 60 } },
};
const EQ_TXT = { ssd_nvme: 'SSD NVMe', ssd_sata: 'SSD SATA', hd: 'HD', emmc: 'eMMC', outro: '', ddr3: 'DDR3', ddr4: 'DDR4', ddr5: 'DDR5', lpddr: 'LPDDR',
  integrada: 'integrada', dedicada: 'dedicada', hdmi: 'HDMI', dp: 'DisplayPort', vga: 'VGA', dvi: 'DVI', usbc: 'USB-C', cabo: 'cabo', wifi: 'Wi-Fi', usb: 'USB' };
// "8 GB", "8", "1 TB", "512GB" -> GB (null se não der)
const capGb = s => { const m = /^\s*(\d+(?:[.,]\d+)?)\s*(tb|gb|mb)?\b/i.exec(s || ''); if (!m) return null; const n = parseFloat(m[1].replace(',', '.')); const u = (m[2] || 'gb').toLowerCase(); return u === 'tb' ? n * 1024 : u === 'mb' ? n / 1024 : n; };
const fmtGb = g => (g >= 1024 ? Math.round(g / 1024 * 100) / 100 + ' TB' : Math.round(g * 10) / 10 + ' GB').replace('.', ',');
function limparLista(nome, v) {
  const def = EQUIP_LISTAS[nome];
  return (Array.isArray(v) ? v : []).slice(0, 16).map(x => {
    const o = {};
    for (const [k, r] of Object.entries(def.campos)) {
      const val = txt(x && x[k], Array.isArray(r) ? 20 : r).replace(/[\r\n\t]+/g, ' ').trim();
      o[k] = Array.isArray(r) ? (r.includes(val) ? val : r[0]) : val;
    }
    if (o.mac) o.mac = o.mac.toUpperCase().replace(/-/g, ':');
    return o;
  }).filter(o => Object.entries(o).some(([k, val]) => val && !Array.isArray(def.campos[k])));
}
function resumoLista(nome, l) {
  if (!l.length) return '';
  const j = (...p) => p.filter(Boolean).join(' ');
  if (nome === 'discos') return l.map(d => j(EQ_TXT[d.tipo], d.cap, d.modelo && `(${d.modelo})`) || d.obs || d.serie).join(' + ');
  if (nome === 'memorias') {
    const caps = l.map(m => capGb(m.cap)), tot = caps.every(c => c != null) ? caps.reduce((a, c) => a + c, 0) : null;
    const pecas = l.map(m => j(m.cap, EQ_TXT[m.tipo], m.freq) || m.obs);
    const iguais = pecas.every(x => x === pecas[0]);
    const det = iguais && l.length > 1 ? `${l.length}× ${pecas[0]}` : pecas.join(' + ');
    return tot != null && l.length > 1 ? `${fmtGb(tot)} (${det})` : det;
  }
  if (nome === 'videos') return l.map(v => j(v.modelo || (v.tipo === 'integrada' ? 'Integrada' : 'Dedicada'), v.mem, v.modelo && `(${EQ_TXT[v.tipo]})`)).join(' + ');
  if (nome === 'monitores') return l.map(m => j(m.modelo, m.pol, m.patrimonio && `pat. ${m.patrimonio}`) || m.serie).join(' + ');
  if (nome === 'redes') return l.filter(r => r.mac).map(r => `${r.mac} (${EQ_TXT[r.tipo]})`).join(', ');
  return '';
}
const EQUIP_ROTULOS = { tipo: 'tipo', situacao: 'situação', marca: 'marca', modelo: 'modelo', serie: 'série', nomePc: 'nome do PC', localNome: 'local', setor: 'setor', responsavel: 'responsável',
  ramal: 'ramal', usuarioLogin: 'usuário', processador: 'processador', memoria: 'memória', armazenamento: 'armazenamento', video: 'vídeo', monitor: 'monitor', perifericos: 'periféricos',
  rede: 'tipo de IP', ip: 'IP', mac: 'MAC', ponto: 'ponto de rede', dominio: 'domínio', sistema: 'sistema', licencaWin: 'licença do Windows', office: 'Office', antivirus: 'antivírus', programas: 'programas',
  aquisicao: 'aquisição', fornecedor: 'fornecedor', notaFiscal: 'nota fiscal', garantia: 'garantia', obs: 'observação' };
// atendimentos (o que foi feito no equipamento): "cadastro" = só inventário; "ficha" = alteração da ficha (automático)
const ATD_TIPOS = ['cadastro', 'manutencao', 'reparo', 'instalacao', 'upgrade', 'movimentacao', 'obs'];
const ATD_RESULTADOS = ['', 'ok', 'pendente', 'aguardando_peca', 'sem_conserto'];
function limparAtendimento(b, por, agora) {
  if (!b || typeof b !== 'object' || !ATD_TIPOS.includes(b.tipo)) return null;
  const feitos = [...new Set((Array.isArray(b.feitos) ? b.feitos : []).map(x => txt(x, 60).replace(/[\r\n\t]+/g, ' ').trim()).filter(Boolean))].slice(0, 40);
  const a = { id: crypto.randomBytes(5).toString('hex'), tipo: b.tipo, feitos, texto: txt(b.texto, 3000).replace(/\r/g, '').trim(), pecas: txt(b.pecas, 500).replace(/[\r\n\t]+/g, ' ').trim(),
    resultado: ATD_RESULTADOS.includes(b.resultado) ? b.resultado : '', chamado: txt(b.chamado, 40).replace(/[\r\n\t]+/g, ' ').trim(), tecnico: txt(b.tecnico, 80).replace(/[\r\n\t]+/g, ' ').trim() };
  a.t = /^\d{4}-\d{2}-\d{2}/.test(b.quando || '') && Date.parse(b.quando) <= Date.now() + 86400000 ? new Date(b.quando).toISOString() : agora;
  a.por = por; a.registradoEm = agora;
  if (a.tipo !== 'cadastro' && !a.texto && !a.feitos.length && !a.pecas) return { erro: 'Diga o que foi feito (marque os serviços ou descreva).' };
  return a;
}
const addServico = (item, s) => { item.servicos = (item.servicos || []).concat(s).sort((x, y) => x.t.localeCompare(y.t)).slice(-1000); };
async function lerEquipamentos() { try { const e = JSON.parse(await fsp.readFile(EQUIP_FILE, 'utf8')); return { itens: e.itens || {} }; } catch { return { itens: {} }; } }
const chavePatr = v => txt(v, 40).replace(/[\r\n\t/\\]+/g, ' ').replace(/\s+/g, ' ').trim();
const arqFotoEquip = patr => path.join(EQUIP_FOTOS, crypto.createHash('sha1').update(patr).digest('hex') + '.jpg');
async function equipamentosRoute(req, res, url, patr, acao, sid) {
  const ip = ipOf(req), por = req.acesso && req.acesso.usuario ? req.acesso.usuario.login : '';
  if (patr) { try { patr = chavePatr(decodeURIComponent(patr)); } catch { patr = ''; } if (!patr) { req.resume(); return json(res, 400, { erro: 'Patrimônio inválido.' }); } }
  if (req.method === 'GET') {
    req.resume();
    if (acao === 'foto') {
      const buf = await fsp.readFile(arqFotoEquip(patr)).catch(() => null);
      if (!buf) return json(res, 404, { erro: 'Sem foto.' });
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=60' }); return res.end(buf);
    }
    const e = await lerEquipamentos();
    if (!patr) return json(res, 200, Object.values(e.itens).map(({ servicos, consulta, ...f }) => { const sv = (servicos || []).filter(x => !x.sistema); return { ...f, nServicos: sv.length, ultimoServico: sv.slice(-1)[0] || null, consultaEm: consulta ? consulta.em : null }; }));
    return e.itens[patr] ? json(res, 200, e.itens[patr]) : json(res, 404, { erro: 'Equipamento sem ficha.' });
  }
  let b = {};
  if (acao === 'consulta') return consultaEquipRoute(req, res, patr, por, ip);
  if (req.method !== 'DELETE') { try { b = await readJsonBody(req, acao === 'foto' ? 4 * 1048576 : 40000); } catch { return json(res, 400, { erro: 'Dados inválidos (foto grande demais?).' }); } } else req.resume();
  if (!patr) return json(res, 405, { erro: 'Método não permitido.' });
  const out = await withLock('equipamentos', async () => {
    const e = await lerEquipamentos(), agora = new Date().toISOString(), atual = e.itens[patr];
    if (acao === 'foto') {
      if (!atual) return { code: 404, erro: 'Salve a ficha antes da foto.' };
      if (req.method === 'DELETE') { await fsp.rm(arqFotoEquip(patr), { force: true }); atual.foto = false; }
      else {
        const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(String(b.foto || ''));
        const buf = m && Buffer.from(m[1], 'base64');
        if (!buf || buf.length < 100 || buf[0] !== 0xff || buf[1] !== 0xd8) return { code: 400, erro: 'Foto inválida (envie JPG).' };
        await fsp.mkdir(EQUIP_FOTOS, { recursive: true }); await fsp.writeFile(arqFotoEquip(patr), buf); atual.foto = true;
      }
      atual.atualizadoEm = agora; atual.atualizadoPor = por;
      await writeJsonAtomic(EQUIP_FILE, e);
      return { code: 200, obj: atual, audit: { acao: req.method === 'DELETE' ? 'equip_foto_removida' : 'equip_foto', patrimonio: patr } };
    }
    if (acao === 'servicos') {
      if (!atual) return { code: 404, erro: 'Equipamento sem ficha.' };
      if (req.method === 'POST' && !sid) {
        const a = limparAtendimento(b, por, agora);
        if (!a || a.erro) return { code: 400, erro: (a && a.erro) || 'Escolha o tipo de atendimento.' };
        addServico(atual, a);
        if (EQUIP_SITUACOES.includes(b.situacao) && b.situacao !== atual.situacao) atual.situacao = b.situacao;
        await writeJsonAtomic(EQUIP_FILE, e);
        return { code: 201, obj: atual, audit: { acao: 'equip_atendimento', patrimonio: patr, tipo: a.tipo, feitos: a.feitos.length } };
      }
      if (req.method === 'DELETE' && sid) {
        const i = (atual.servicos || []).findIndex(x => x.id === sid);
        if (i < 0) return { code: 404, erro: 'Registro não encontrado.' };
        const [x] = atual.servicos.splice(i, 1);
        await writeJsonAtomic(EQUIP_FILE, e);
        return { code: 200, obj: atual, audit: { acao: 'equip_atendimento_removido', patrimonio: patr, tipo: x.tipo } };
      }
      return { code: 405, erro: 'Método não permitido.' };
    }
    if (req.method === 'PUT') {
      const f = { patrimonio: patr, tipo: EQUIP_TIPOS.includes(b.tipo) ? b.tipo : 'outro', situacao: EQUIP_SITUACOES.includes(b.situacao) ? b.situacao : 'uso' };
      for (const [k, max] of Object.entries(EQUIP_CAMPOS)) f[k] = txt(b[k], max).replace(k === 'obs' ? /\r/g : /[\r\n\t]+/g, k === 'obs' ? '' : ' ').trim();
      f.nomePc = f.nomePc.toUpperCase(); f.mac = f.mac.toUpperCase();
      // listas de componentes: quando vêm, o texto antigo passa a ser o resumo delas
      for (const [nome, def] of Object.entries(EQUIP_LISTAS)) {
        if (!(nome in b)) { if (atual && atual[nome]) f[nome] = atual[nome]; continue; }
        f[nome] = limparLista(nome, b[nome]);
        f[def.resumo] = txt(resumoLista(nome, f[nome]), EQUIP_CAMPOS[def.resumo]);
      }
      // PC nem sempre tem IP fixo: rede = 'fixo' | 'dhcp' | '' (não informado); "DHCP" escrito no campo IP vira rede automática
      if (/^(dhcp|autom[aá]tico)$/i.test(f.ip)) { f.rede = 'dhcp'; f.ip = ''; }
      if (!['dhcp', 'fixo'].includes(f.rede)) f.rede = '';
      for (const k of EQUIP_DATAS) if (!/^\d{4}-\d{2}-\d{2}$/.test(f[k])) f[k] = '';
      const novo = !atual;
      let atd = null;
      if (b.atendimento) { atd = limparAtendimento(b.atendimento, por, agora); if (atd && atd.erro) return { code: 400, erro: atd.erro }; }
      const item = { ...f, foto: !!(atual && atual.foto), servicos: (atual && atual.servicos) || [], criadoEm: atual ? atual.criadoEm : agora, criadoPor: atual ? atual.criadoPor : por, atualizadoEm: agora, atualizadoPor: por };
      if (atual && atual.consulta) item.consulta = b.consultaAplicada ? { ...atual.consulta, aplicadaEm: agora, aplicadaPor: por } : atual.consulta;
      // histórico: o cadastro e cada alteração da ficha (campo: antes → depois)
      if (novo) addServico(item, { id: crypto.randomBytes(5).toString('hex'), t: agora, tipo: 'cadastro', sistema: true, feitos: [], texto: 'Ficha criada', por, registradoEm: agora });
      else {
        const mud = Object.keys(EQUIP_ROTULOS).filter(k => String(atual[k] || '') !== String(f[k] || ''))
          .map(k => {
            if (k === 'obs' || k === 'programas') return EQUIP_ROTULOS[k] + ' alterado(a)';
            const v = x => (k === 'rede' ? { dhcp: 'automático (DHCP)', fixo: 'fixo' }[x] : x) || '—';
            return `${EQUIP_ROTULOS[k]}: ${v(atual[k])} → ${v(f[k])}`;
          });
        if (mud.length) addServico(item, { id: crypto.randomBytes(5).toString('hex'), t: agora, tipo: 'ficha', sistema: true, feitos: [], texto: 'Ficha alterada — ' + mud.join('; '), por, registradoEm: agora });
      }
      if (atd && !(novo && atd.tipo === 'cadastro' && !atd.texto)) addServico(item, atd);
      e.itens[patr] = item;
      await writeJsonAtomic(EQUIP_FILE, e);
      return { code: novo ? 201 : 200, obj: e.itens[patr], audit: { acao: novo ? 'equip_cadastrado' : 'equip_alterado', patrimonio: patr, tipo: f.tipo, modelo: [f.marca, f.modelo].filter(Boolean).join(' ') } };
    }
    if (req.method === 'DELETE') {
      if (!atual) return { code: 404, erro: 'Equipamento sem ficha.' };
      delete e.itens[patr]; await fsp.rm(arqFotoEquip(patr), { force: true });
      await writeJsonAtomic(EQUIP_FILE, e);
      return { code: 200, obj: { ok: true }, audit: { acao: 'equip_ficha_apagada', patrimonio: patr } };
    }
    return { code: 405, erro: 'Método não permitido.' };
  });
  if (out.audit) await audit({ ...out.audit, ip });
  return json(res, out.code, out.erro ? { erro: out.erro } : out.obj);
}

// ------------------------------------------------------------------ consulta da configuração do PC (consulta-pc.js)
// Código de uso único (30 min) gerado na ficha; o PC roda o consultar-pc.bat (zip em /pc/CODIGO.zip, já com o código,
// ou o do pacote de diagnóstico, digitando o código) e envia a configuração (POST /pc/CODIGO).
// Ficha sem hardware preenchido recebe a configuração direto; ficha já preenchida guarda para "Aplicar na ficha".
const consultaPc = require('./consulta-pc');
const CONSULTAS = new Map(); // codigo -> { patr, expira, por }
const CONSULTA_MIN = 30;
const novoCodigoConsulta = () => { const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; let c = ''; for (const x of crypto.randomBytes(10)) c += A[x % 32]; return c; };
const limparConsultas = () => { const t = Date.now(); for (const [c, v] of CONSULTAS) if (v.expira < t) CONSULTAS.delete(c); };
const fichaSemHardware = f => !f || !(f.processador || (f.discos && f.discos.length) || (f.memorias && f.memorias.length) || f.armazenamento || f.memoria);

async function aplicarConsulta(patr, dados, por, via) {
  return withLock('equipamentos', async () => {
    const e = await lerEquipamentos(), agora = new Date().toISOString();
    const sug = consultaPc.sugestao(dados);
    let item = e.itens[patr];
    const novo = !item;
    if (novo) {
      item = { patrimonio: patr, tipo: sug.tipo || 'desktop', situacao: 'uso', foto: false, servicos: [], criadoEm: agora, criadoPor: por, atualizadoEm: agora, atualizadoPor: por };
      for (const k of Object.keys(EQUIP_CAMPOS)) item[k] = '';
      addServico(item, { id: crypto.randomBytes(5).toString('hex'), t: agora, tipo: 'cadastro', sistema: true, feitos: [], texto: 'Ficha criada', por, registradoEm: agora });
    }
    const direto = fichaSemHardware(item);
    item.consulta = { em: agora, origem: dados.origem, via, por, computador: dados.computador, sugestao: sug, dados, ...(direto ? { aplicadaEm: agora, aplicadaPor: por } : {}) };
    if (direto) {
      // ficha ainda sem hardware: preenche o que veio (sem apagar o que já foi digitado)
      if (EQUIP_TIPOS.includes(sug.tipo) && (novo || !item.marca)) item.tipo = sug.tipo;
      for (const [k, max] of Object.entries(EQUIP_CAMPOS)) if (sug[k] && !item[k] && typeof sug[k] === 'string') item[k] = txt(sug[k], max);
      if (!['dhcp', 'fixo'].includes(item.rede)) item.rede = '';
      for (const [nome, def] of Object.entries(EQUIP_LISTAS)) if (sug[nome] && !(item[nome] && item[nome].length)) {
        item[nome] = limparLista(nome, sug[nome]); item[def.resumo] = txt(resumoLista(nome, item[nome]), EQUIP_CAMPOS[def.resumo]);
      }
      item.atualizadoEm = agora; item.atualizadoPor = por;
      addServico(item, { id: crypto.randomBytes(5).toString('hex'), t: agora, tipo: 'ficha', sistema: true, feitos: [],
        texto: `Configuração preenchida pela ${via === 'coleta' ? 'coleta de diagnóstico' : 'consulta do PC'}${dados.computador ? ' (' + dados.computador + ')' : ''}`, por, registradoEm: agora });
    }
    e.itens[patr] = item;
    await writeJsonAtomic(EQUIP_FILE, e);
    return { item, direto };
  });
}

// POST /api/equipamentos/:patr/consulta  {gerar:true} -> código e comando | {coleta: id} -> usa a coleta | DELETE descarta
async function consultaEquipRoute(req, res, patr, por, ip) {
  if (req.method === 'DELETE') {
    req.resume();
    const ok = await withLock('equipamentos', async () => { const e = await lerEquipamentos(); const it = e.itens[patr]; if (!it || !it.consulta) return false; delete it.consulta; await writeJsonAtomic(EQUIP_FILE, e); return true; });
    return json(res, ok ? 200 : 404, ok ? { ok: true } : { erro: 'Nada para descartar.' });
  }
  if (req.method !== 'POST') { req.resume(); return json(res, 405, { erro: 'Método não permitido.' }); }
  let b; try { b = await readJsonBody(req, 4000); } catch { return json(res, 400, { erro: 'Dados inválidos.' }); }
  if (b.gerar) {
    limparConsultas();
    for (const [c, v] of CONSULTAS) if (v.patr === patr) CONSULTAS.delete(c); // um código válido por equipamento
    const codigo = novoCodigoConsulta(), expira = Date.now() + CONSULTA_MIN * 60000;
    CONSULTAS.set(codigo, { patr, expira, por });
    await audit({ acao: 'equip_consulta_gerada', patrimonio: patr, ip });
    return json(res, 200, { codigo, expira: new Date(expira).toISOString(), minutos: CONSULTA_MIN });
  }
  if (b.coleta) {
    const id = String(b.coleta);
    if (!ID_RE.test(id)) return json(res, 400, { erro: 'Coleta inválida.' });
    const buf = await fsp.readFile(path.join(DIR, id + '.zip')).catch(() => null);
    if (!buf) return json(res, 404, { erro: 'Coleta não encontrada.' });
    let dados;
    try { dados = consultaPc.dadosDaColeta(zipler.lerZip(buf, { maxTotal: 300 * 1048576 })); } catch (x) { return json(res, 422, { erro: x.message }); }
    const r = await aplicarConsulta(patr, dados, por, 'coleta');
    await audit({ acao: 'equip_consulta_coleta', patrimonio: patr, coleta: id, ip, direto: r.direto });
    return json(res, 200, { ...r.item, direto: r.direto });
  }
  return json(res, 400, { erro: 'Pedido inválido.' });
}

// rotas públicas do PC (protegidas pelo código de uso único)
async function pcConsultaRoute(req, res, codigo, zip) {
  limparConsultas();
  const c = CONSULTAS.get(codigo);
  const txtRes = (code, corpo, tipo = 'text/plain; charset=utf-8', extra = {}) => { res.writeHead(code, { ...SEC, 'Content-Type': tipo, 'Cache-Control': 'no-store', ...extra }); res.end(corpo); };
  if (req.method === 'GET') {
    req.resume();
    if (!zip) return txtRes(404, 'Use o consultar-pc.bat (ficha do equipamento > Consultar config do PC).');
    if (!c) return txtRes(404, 'Código inválido ou vencido. Gere outro na ficha do equipamento (Consultar config do PC).');
    // endereço como o navegador vê (proxy com subpasta): ?base=... vindo da ficha; senão o do pedido
    const base = (new URL(req.url, 'http://x').searchParams.get('base') || '').trim();
    const servidor = /^https?:\/\/[^\s'"`$;&|<>%^]+$/.test(base) ? base.replace(/\/+$/, '') : baseUrl(req);
    const z = criarZip(consultaPc.arquivosConsulta(servidor, codigo));
    return txtRes(200, z, 'application/zip', { 'Content-Length': z.length, 'Content-Disposition': `attachment; filename="consultar-pc-${c.patr.replace(/[^\w-]+/g, '_')}.zip"` });
  }
  if (req.method !== 'POST') { req.resume(); return txtRes(405, ''); }
  if (!c) { req.resume(); await audit({ acao: 'equip_consulta_recusada', ip: ipOf(req), motivo: 'código inválido ou vencido' }); return json(res, 404, { erro: 'Codigo invalido ou vencido. Gere outro na ficha do equipamento.' }); }
  let b; try { b = await readJsonBody(req, 256 * 1024); } catch { return json(res, 400, { erro: 'Dados invalidos.' }); }
  CONSULTAS.delete(codigo); // uso único
  const dados = consultaPc.limparDados(b);
  const r = await quem.run({ login: c.por }, () => aplicarConsulta(c.patr, dados, c.por, 'consulta'));
  await audit({ acao: 'equip_consulta_recebida', patrimonio: c.patr, computador: dados.computador, ip: ipOf(req), direto: r.direto, por: c.por });
  return json(res, 200, { mensagem: `Pronto! Configuracao de ${dados.computador || 'este PC'} enviada para a ficha do patrimonio ${c.patr}.` + (r.direto ? '' : ' Revise e aplique na ficha.') });
}

// ------------------------------------------------------------------ QR -> app Android (quando instalado)
// O link do QR continua o mesmo (http://servidor/q/tipo/id). No Chrome do Android, em vez do redirecionamento direto,
// vai uma página mínima que abre intent://q/tipo/id (esquema centraldiag, pacote br.diag.central): com o app instalado,
// o Android abre o app nesse item; sem o app, o Chrome segue o browser_fallback_url (a página na Central). Se o
// Chrome não deixar abrir sozinho, a página segue para a Central em 1,5 s e deixa o botão "Abrir no app".
const ehChromeAndroid = ua => /Android/i.test(ua || '') && /Chrome\/\d/.test(ua) && !/; wv\)|CentralDiagApp|Firefox|EdgA\//.test(ua);
function qrAbrirNoApp(res, tipo, id) {
  const nonce = crypto.randomBytes(12).toString('base64');
  const caminho = tipo + '/' + encodeURIComponent(id).replace(/['()*!~]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase()); // vai dentro de uma string JS
  const html = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Central diag</title><meta name="color-scheme" content="light dark"><style>
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;font:16px system-ui,sans-serif;background:#0f1630;color:#e2e8f0}
main{max-width:340px;padding:24px;text-align:center}p{color:#94a3b8;margin:8px 0 22px}
a{display:block;padding:13px;border-radius:10px;text-decoration:none;font-weight:600;margin-top:10px}
#app{background:#7b93ff;color:#0b1020}#web{border:1px solid #334155;color:#c7d2fe}</style></head>
<body><main><h1 style="font-size:20px;margin:0">Abrindo a etiqueta…</h1><p>Se o app Central diag estiver instalado, ele abre neste item.</p>
<a id="app" href="#">Abrir no app</a><a id="web" href="#">Continuar no navegador</a></main>
<script nonce="${nonce}">(function(){var web=new URL('../../#qr/${caminho}',location.href).href;
var app='intent://q/${caminho}#Intent;scheme=centraldiag;package=br.diag.central;S.browser_fallback_url='+encodeURIComponent(web)+';end';
document.getElementById('app').href=app;document.getElementById('web').href=web;
var saiu=false;document.addEventListener('visibilitychange',function(){if(document.hidden)saiu=true;});
setTimeout(function(){if(!saiu&&!document.hidden)location.replace(web);},1500);location.href=app;})();</script></body></html>`;
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'` });
  res.end(html);
}

const ESTOQUE_FILE = path.join(RDIR, 'estoque.json');
const ITENS_ESTOQUE = ['preto', 'azul', 'magenta', 'amarelo', 'caixa', 'outro'];
async function lerEstoque() { try { const e = JSON.parse(await fsp.readFile(ESTOQUE_FILE, 'utf8')); return { itens: e.itens || [], movs: e.movs || [] }; } catch { return { itens: [], movs: [] }; } }
function sanitizeItemEstoque(b) {
  const lim = (v, n) => txt(v, n).replace(/[\r\n\t]+/g, ' ').trim();
  return {
    codigo: lim(b.codigo, 30).toUpperCase(), item: ITENS_ESTOQUE.includes(b.item) ? b.item : 'outro',
    tipo: ['tinta', 'toner', ''].includes(b.tipo) ? b.tipo : '', descricao: lim(b.descricao, 160), guardado: lim(b.guardado, 160),
    minimo: Math.max(0, Math.min(9999, parseInt(b.minimo, 10) || 0)), obs: txt(b.obs, 1000),
  };
}
async function estoqueRoute(req, res, url, id, acao) {
  if (!canRead(req, url)) { req.resume(); return json(res, 401, { erro: 'Token de leitura necessário.' }); }
  const ip = ipOf(req);
  if (req.method === 'GET' && !id) {
    const e = await lerEstoque(), dias = Math.max(1, Math.min(3650, +url.searchParams.get('dias') || 365)), desde = Date.now() - dias * 86400000;
    return json(res, 200, { itens: e.itens, movs: e.movs.filter(m => Date.parse(m.t) >= desde).slice(-2000).reverse() });
  }
  if (!['POST', 'PUT', 'DELETE'].includes(req.method)) { req.resume(); return json(res, 405, { erro: 'Método não permitido.' }); }
  let b = {};
  if (req.method !== 'DELETE') { try { b = await readJsonBody(req, 20000); } catch { return json(res, 400, { erro: 'Dados inválidos.' }); } }
  const out = await withLock('estoque', async () => {
    const e = await lerEstoque(), agora = new Date().toISOString();
    const i = id ? e.itens.findIndex(x => x.id === id) : -1;
    if (req.method === 'POST' && !id) {
      // novo item (o id pode vir do aparelho; repetido = já foi criado, reenvio da fila)
      const nid = /^[0-9a-f]{10}$/.test(b.id || '') ? b.id : crypto.randomBytes(5).toString('hex');
      if (e.itens.some(x => x.id === nid)) return { code: 200, obj: e.itens.find(x => x.id === nid) };
      const it = { id: nid, ...sanitizeItemEstoque(b), qtd: Math.max(0, Math.min(99999, parseInt(b.qtd, 10) || 0)), criadoEm: agora, atualizadoEm: agora };
      if (!it.codigo) return { code: 400, erro: 'Informe o código.' };
      if (e.itens.some(x => x.codigo === it.codigo)) return { code: 409, erro: `O código ${it.codigo} já está no estoque.` };
      e.itens.push(it);
      if (it.qtd) e.movs.push({ id: crypto.randomBytes(5).toString('hex'), item: nid, codigo: it.codigo, t: agora, tipo: 'entrada', qtd: it.qtd, saldo: it.qtd, obs: 'estoque inicial', ip });
      await writeJsonAtomic(ESTOQUE_FILE, e);
      return { code: 201, obj: it, audit: { acao: 'estoque_item_criado', codigo: it.codigo, qtd: it.qtd } };
    }
    if (i < 0) return { code: 404, erro: 'Item do estoque não encontrado.' };
    const it = e.itens[i];
    if (req.method === 'POST' && acao === 'mov') {
      // entrada (+), saída (-) ou contagem (fica o número informado); idMov evita repetir na fila offline
      const tipo = ['entrada', 'saida', 'contagem'].includes(b.tipo) ? b.tipo : '';
      const qtd = Math.max(0, Math.min(99999, parseInt(b.qtd, 10) || 0));
      if (!tipo || (tipo !== 'contagem' && !qtd)) return { code: 400, erro: 'Informe o tipo e a quantidade.' };
      if (/^[0-9a-f]{10}$/.test(b.idMov || '') && e.movs.some(m => m.id === b.idMov)) return { code: 200, obj: it };
      if (tipo === 'saida' && qtd > it.qtd) return { code: 409, erro: `Saída de ${qtd} maior que o estoque (${it.qtd}) do ${it.codigo}. Faça uma contagem se o número estiver errado.` };
      const antes = it.qtd;
      it.qtd = tipo === 'entrada' ? it.qtd + qtd : tipo === 'saida' ? it.qtd - qtd : qtd;
      it.atualizadoEm = agora;
      const quando = /^\d{4}-\d{2}-\d{2}T/.test(b.quando || '') && Date.parse(b.quando) <= Date.now() + 60000 ? b.quando.slice(0, 30) : agora;
      const m = { id: /^[0-9a-f]{10}$/.test(b.idMov || '') ? b.idMov : crypto.randomBytes(5).toString('hex'), item: it.id, codigo: it.codigo, t: quando, tipo,
        qtd: tipo === 'contagem' ? it.qtd - antes : qtd, saldo: it.qtd, selb: txt(b.selb, 40).toUpperCase().trim(), obs: txt(b.obs, 300).trim(), ip };
      e.movs.push(m);
      if (e.movs.length > 20000) { await arquivar('estoque', e.movs.slice(0, e.movs.length - 20000), x => x.t); e.movs = e.movs.slice(-20000); }
      await writeJsonAtomic(ESTOQUE_FILE, e);
      return { code: 200, obj: it, audit: { acao: 'estoque_' + tipo, codigo: it.codigo, qtd: m.qtd, saldo: it.qtd, selb: m.selb } };
    }
    if (req.method === 'PUT') {
      const novo = sanitizeItemEstoque({ ...it, ...b });
      if (!novo.codigo) return { code: 400, erro: 'Informe o código.' };
      if (e.itens.some((x, k) => k !== i && x.codigo === novo.codigo)) return { code: 409, erro: `O código ${novo.codigo} já está no estoque.` };
      e.itens[i] = { ...it, ...novo, atualizadoEm: agora };
      await writeJsonAtomic(ESTOQUE_FILE, e);
      return { code: 200, obj: e.itens[i], audit: { acao: 'estoque_item_alterado', codigo: novo.codigo } };
    }
    if (req.method === 'DELETE') {
      e.itens.splice(i, 1);
      await writeJsonAtomic(ESTOQUE_FILE, e);
      return { code: 200, obj: { ok: true }, audit: { acao: 'estoque_item_removido', codigo: it.codigo, qtd: it.qtd } };
    }
    return { code: 405, erro: 'Método não permitido.' };
  });
  if (out.audit) await audit({ ...out.audit, ip });
  return json(res, out.code, out.erro ? { erro: out.erro } : out.obj);
}

// ------------------------------------------------------------------ entregas manuais (assinadas no celular)
// Uma entrega manual vira uma "folha" de uma linha (local, SELB, data, itens, quem recebeu) com manual: {...}:
// campos personalizados, assinatura desenhada na tela (PNG) e fotos opcionais (anexos da folha).
const CAMPOS_FILE = path.join(RDIR, 'entrega-campos.json');
const TIPOS_CAMPO_ENTREGA = ['texto', 'texto_longo', 'numero', 'data', 'lista', 'sim_nao'];
const CAMPOS_PADRAO = {
  recebedor: { ativo: true, obrigatorio: true, rotulo: 'Nome de quem recebeu' },
  documento: { ativo: false, obrigatorio: false, rotulo: 'CPF / matrícula' },
  assinatura: { obrigatoria: true },
  fotos: { ativo: true, max: 4 },
  termo: 'Declaro que recebi os itens acima em perfeito estado.',
  campos: [],
};
async function lerCamposEntrega() {
  let c = {};
  try { c = JSON.parse(await fsp.readFile(CAMPOS_FILE, 'utf8')); } catch { /* padrão */ }
  return { ...CAMPOS_PADRAO, ...c, recebedor: { ...CAMPOS_PADRAO.recebedor, ...(c.recebedor || {}) }, documento: { ...CAMPOS_PADRAO.documento, ...(c.documento || {}) },
    assinatura: { ...CAMPOS_PADRAO.assinatura, ...(c.assinatura || {}) }, fotos: { ...CAMPOS_PADRAO.fotos, ...(c.fotos || {}) } };
}
function sanitizeCamposEntrega(b) {
  const lim = (v, n) => txt(v, n).replace(/[\r\n\t]+/g, ' ').trim();
  const fixo = (o, pad) => ({ ativo: o ? !!o.ativo : pad.ativo, obrigatorio: o ? !!o.obrigatorio && !!o.ativo : pad.obrigatorio, rotulo: lim(o && o.rotulo, 60) || pad.rotulo });
  const ids = new Set();
  return {
    recebedor: fixo(b.recebedor, CAMPOS_PADRAO.recebedor), documento: fixo(b.documento, CAMPOS_PADRAO.documento),
    assinatura: { obrigatoria: !!(b.assinatura && b.assinatura.obrigatoria) },
    fotos: { ativo: !!(b.fotos && b.fotos.ativo), max: Math.max(1, Math.min(10, parseInt(b.fotos && b.fotos.max, 10) || 4)) },
    termo: txt(b.termo, 500).trim(),
    campos: (Array.isArray(b.campos) ? b.campos : []).slice(0, 30).map(c => {
      let id = c && typeof c.id === 'string' && /^[a-z0-9]{6,12}$/.test(c.id) ? c.id : crypto.randomBytes(4).toString('hex');
      if (ids.has(id)) id = crypto.randomBytes(4).toString('hex');
      ids.add(id);
      return { id, rotulo: lim(c && c.rotulo, 60), tipo: TIPOS_CAMPO_ENTREGA.includes(c && c.tipo) ? c.tipo : 'texto', obrigatorio: !!(c && c.obrigatorio), ativo: c ? c.ativo !== false : true,
        opcoes: (Array.isArray(c && c.opcoes) ? c.opcoes : []).map(o => lim(o, 60)).filter(Boolean).slice(0, 30) };
    }).filter(c => c.rotulo),
  };
}
async function camposEntregaRoute(req, res, url) {
  if (!canRead(req, url)) { req.resume(); return json(res, 401, { erro: 'Token de leitura necessário.' }); }
  if (req.method === 'GET') return json(res, 200, await lerCamposEntrega());
  if (req.method !== 'PUT') { req.resume(); return json(res, 405, { erro: 'Método não permitido.' }); }
  let b; try { b = await readJsonBody(req, 50000); } catch { return json(res, 400, { erro: 'Dados inválidos.' }); }
  const c = sanitizeCamposEntrega(b || {});
  await writeJsonAtomic(CAMPOS_FILE, c);
  await audit({ acao: 'entrega_campos', campos: c.campos.map(x => x.rotulo), ip: ipOf(req) });
  return json(res, 200, c);
}
// grava uma imagem (data URL) como anexo da folha
async function salvarImagemAnexo(o, dataUrl, nome, legenda, ip) {
  const m = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
  if (!m) return null;
  const buf = Buffer.from(m[2], 'base64');
  if (!buf.length || buf.length > ANX_MAX) return null;
  await fsp.mkdir(o.dir, { recursive: true });
  const aid = crypto.randomBytes(6).toString('hex'), ext = ANX_TYPES[m[1]];
  await fsp.writeFile(path.join(o.dir, aid + ext), buf);
  const meta = { aid, nome: nome + ext, legenda, tipo: m[1], tamanho: buf.length, sha256: crypto.createHash('sha256').update(buf).digest('hex').toUpperCase(),
    modificado: '', capturada: '', enviadoEm: new Date().toISOString(), ip };
  await withLock(o.chave, async () => { const l = await readAnx(o); l.push(meta); await writeAnx(o, l); });
  return meta;
}
async function entregaManualRoute(req, res, url) {
  if (!canRead(req, url)) { req.resume(); return json(res, 401, { erro: 'Token de leitura necessário.' }); }
  if (req.method !== 'POST') { req.resume(); return json(res, 405, { erro: 'Método não permitido.' }); }
  let b; try { b = await readJsonBody(req, 12 * ANX_MAX); } catch { return json(res, 413, { erro: 'Entrega grande demais (fotos). Use menos fotos.' }); }
  const ip = ipOf(req), cfg = await lerCamposEntrega();
  const lim = (v, n) => txt(v, n).replace(/[\r\n\t]+/g, ' ').trim();
  // reenvio da fila offline: a mesma entrega (idCliente) não é gravada duas vezes
  const idCliente = /^[A-Za-z0-9-]{8,64}$/.test(b.idCliente || '') ? b.idCliente : '';
  if (idCliente) for (const f of await listFolhas(false)) if (f.manual) {
    const full = JSON.parse(await fsp.readFile(path.join(RDIR, f.id + '.json'), 'utf8').catch(() => 'null'));
    if (full && full.manual && full.manual.idCliente === idCliente) return json(res, 200, full);
  }
  const local = lim(b.local, 160), selb = RecebOCR.juntarSelbs(RecebOCR.separarSelbs(lim(b.selb, 300)).map(x => x.toUpperCase().slice(0, 40)).slice(0, 30));
  const dataIso = /^\d{4}-\d{2}-\d{2}$/.test(b.dataIso || '') ? b.dataIso : new Date().toISOString().slice(0, 10);
  const recebedor = lim(b.recebedor, 160), documento = lim(b.documento, 40);
  const hora = /^([01]\d|2[0-3]):[0-5]\d$/.test(b.hora || '') ? b.hora : '';
  const erros = [];
  if (!local) erros.push('local');
  if (!selb) erros.push('SELB');
  if (cfg.recebedor.ativo && cfg.recebedor.obrigatorio && !recebedor) erros.push(cfg.recebedor.rotulo);
  if (cfg.documento.ativo && cfg.documento.obrigatorio && !documento) erros.push(cfg.documento.rotulo);
  if (cfg.assinatura.obrigatoria && !/^data:image\/png;base64,/.test(b.assinatura || '')) erros.push('assinatura');
  const campos = {};
  for (const c of cfg.campos.filter(x => x.ativo)) {
    let v = b.campos && b.campos[c.id];
    v = c.tipo === 'sim_nao' ? (v === true || v === 'sim' ? 'sim' : v === false || v === 'nao' ? 'não' : '') : txt(v, c.tipo === 'texto_longo' ? 2000 : 300).trim();
    if (c.tipo === 'lista' && v && c.opcoes.length && !c.opcoes.includes(v)) v = '';
    if (c.obrigatorio && !v) erros.push(c.rotulo);
    if (v) campos[c.id] = { rotulo: c.rotulo, valor: v };
  }
  if (erros.length) return json(res, 400, { erro: 'Preencha: ' + erros.join(', ') + '.' });
  const agora = new Date();
  const nid = agora.toISOString().slice(0, 10).replace(/-/g, '') + '-' + crypto.randomBytes(3).toString('hex');
  const [a, m, d] = dataIso.split('-');
  const linha = sanitizeFolha({ linhas: [{ n: 1, revisado: true, escrita: true, local, selb, data: `${d}/${m}/${a}`, dataIso, nome: recebedor, cpf: documento, itens: b.itens }] }).linhas[0];
  const f = {
    id: nid, revisao: 1, criadoEm: agora.toISOString(), atualizadoEm: agora.toISOString(), criadoPorIp: ip,
    titulo: `Entrega manual · ${local}`, obs: txt(b.obs, 2000), dataFolha: dataIso, linhas: [linha], grade: null,
    manual: { idCliente, recebedor, documento, hora, campos, termo: cfg.termo, feitaEm: /^\d{4}-\d{2}-\d{2}T/.test(b.feitaEm || '') ? b.feitaEm.slice(0, 30) : agora.toISOString(), assinatura: '', fotos: [] },
  };
  await writeJsonAtomic(path.join(RDIR, nid + '.json'), f);
  const o = owner('receb', nid);
  if (b.assinatura) { const s = await salvarImagemAnexo(o, b.assinatura, 'assinatura', 'Assinatura de quem recebeu', ip); if (s) f.manual.assinatura = s.aid; }
  for (const [i, ft] of (Array.isArray(b.fotos) ? b.fotos : []).slice(0, cfg.fotos.ativo ? cfg.fotos.max : 0).entries()) {
    const s = await salvarImagemAnexo(o, ft && ft.dataUrl, `foto-${i + 1}`, lim(ft && ft.legenda, 300) || `Foto da entrega ${i + 1}`, ip);
    if (s) f.manual.fotos.push(s.aid);
  }
  await writeJsonAtomic(path.join(RDIR, nid + '.json'), f);
  await audit({ acao: 'entrega_manual', folha: nid, local, selb, itens: linha.itens.length, fotos: f.manual.fotos.length, assinada: !!f.manual.assinatura, ip });
  return json(res, 201, f);
}

// troca (ou apaga, com para = '') um valor de local/SELB em todas as folhas.
// Opcional: só nas linhas de um SELB (corrigir o local de um SELB).
async function loteRoute(req, res, url) {
  if (!canRead(req, url)) { req.resume(); return json(res, 401, { erro: 'Token de leitura necessário.' }); }
  if (req.method !== 'POST') { req.resume(); return json(res, 405, { erro: 'Método não permitido.' }); }
  let b;
  try { b = await readJsonBody(req, 20000); } catch { return json(res, 400, { erro: 'Dados inválidos.' }); }
  const campo = b.campo === 'selb' ? 'selb' : b.campo === 'local' ? 'local' : '';
  const de = txt(b.de, 160).trim(), para = txt(b.para, campo === 'local' ? 160 : 40).replace(/[\r\n\t]+/g, ' ').trim();
  const soSelb = txt(b.selb, 40).trim();
  if (campo === 'selb' && RecebOCR.separarSelbs(para).length > 1) return json(res, 400, { erro: 'Corrija um SELB por vez.' });
  if (!campo || !de) return json(res, 400, { erro: 'Informe o campo e o valor a corrigir.' });
  const igual = campo === 'selb' ? (x, y) => chaveSelbRec(x) === chaveSelbRec(y) : (x, y) => normRec(x) === normRec(y);
  const novoValor = campo === 'selb' ? para.toUpperCase() : para;
  const names = (await fsp.readdir(RDIR)).filter(n => n.endsWith('.json') && RID_RE.test(n.slice(0, -5)));
  let linhas = 0, folhas = 0;
  for (const n of names) {
    const id = n.slice(0, -5), file = path.join(RDIR, n);
    const mudou = await withLock('receb:' + id, async () => {
      const f = JSON.parse(await fsp.readFile(file, 'utf8').catch(() => 'null'));
      if (!f) return 0;
      let c = 0;
      for (const l of f.linhas || []) {
        if (!l[campo] || (soSelb && !RecebOCR.temSelb(l.selb, soSelb))) continue;
        if (campo === 'selb') {
          // troca/apaga só o SELB indicado dentro da lista da entrega
          const lista = RecebOCR.separarSelbs(l.selb);
          if (!lista.some(x => igual(x, de))) continue;
          const nova = [];
          for (const x of lista) { const v = igual(x, de) ? novoValor : x; if (v && !nova.some(y => igual(y, v))) nova.push(v); }
          l.selb = RecebOCR.juntarSelbs(nova); c++;
          // itens entregues acompanham o SELB (apagado: os itens dele saem da linha)
          if (Array.isArray(l.itens)) l.itens = l.itens.map(it => igual(it.selb, de) ? { ...it, selb: novoValor } : it).filter(it => it.selb);
          if (!l.selb) l.revisado = false;
          if (l.conf) delete l.conf.selb;
          continue;
        }
        if (!igual(l[campo], de)) continue;
        l[campo] = novoValor; c++;
        if (!novoValor) l.revisado = false; // ficou sem valor: volta para conferência
        if (l.conf) delete l.conf[campo];
      }
      if (!c) return 0;
      await fsp.writeFile(path.join(RDIR, `${id}.r${f.revisao}.json.bak`), JSON.stringify(f, null, 2));
      f.revisao++; f.atualizadoEm = new Date().toISOString();
      await writeJsonAtomic(file, f);
      return c;
    });
    if (mudou) { linhas += mudou; folhas++; }
  }
  // SELB corrigido: o cadastro vai junto (se o SELB certo ainda não tiver cadastro)
  if (campo === 'selb' && novoValor) {
    await withLock('receb-selbs', async () => {
      const db = await lerSelbsCad();
      const velho = db.selbs.find(x => igual(x.selb, de));
      if (velho && !db.selbs.some(x => igual(x.selb, novoValor))) { velho.selb = novoValor; velho.atualizadoEm = new Date().toISOString(); await writeJsonAtomic(SELBS_FILE, db); }
    });
  }
  await audit({ acao: 'recebimentos_lote', campo, de, para: novoValor, selb: soSelb, linhas, folhas, ip: ipOf(req) });
  json(res, 200, { linhas, folhas });
}

// ------------------------------------------------------------------ cadastro dos SELBs (impressoras/scanners)
const SELBS_FILE = path.join(RDIR, 'selbs.json');
const TIPOS_EQUIP = ['impressora', 'multifuncional', 'scanner', 'outro'];
async function lerSelbsCad() { try { return JSON.parse(await fsp.readFile(SELBS_FILE, 'utf8')); } catch { return { selbs: [], removidos: [] }; } }
function sanitizeSelbCad(b) {
  const t = (k, max) => txt(b && b[k], max).replace(/[\r\n\t]+/g, ' ').trim();
  const cor = b && b.cor === 'pb' ? 'pb' : 'colorida';
  const suprimento = ['tinta', 'toner', 'nenhum'].includes(b && b.suprimento) ? b.suprimento : 'tinta';
  let cores = (Array.isArray(b && b.cores) ? b.cores : []).filter(c => ['preto', 'azul', 'magenta', 'amarelo'].includes(c));
  if (cor === 'pb') cores = ['preto'];
  if (suprimento === 'nenhum') cores = [];
  return {
    tipo: TIPOS_EQUIP.includes(b && b.tipo) ? b.tipo : 'impressora', marca: t('marca', 80), modelo: t('modelo', 120), serie: t('serie', 80),
    cor, suprimento, cores: [...new Set(cores)],
    // toda impressora usa caixa de manutenção; scanner (sem suprimento) não
    caixa: !(b && b.tipo === 'scanner') && suprimento !== 'nenhum',
    comunidade: t('comunidade', 64), // comunidade SNMP de leitura (vazio = "public")
    local: t('local', 160), // local vinculado no cadastro (vale mesmo sem entrega e prevalece sobre o das folhas)
    ip: /^(\d{1,3}\.){3}\d{1,3}$/.test(t('ip', 15)) && t('ip', 15).split('.').every(n => +n <= 255) ? t('ip', 15) : '',
    obs: txt(b && b.obs, 2000),
  };
}
async function selbsRoute(req, res, url, chave) {
  if (!canRead(req, url)) { req.resume(); return json(res, 401, { erro: 'Token de leitura necessário.' }); }
  const ip = ipOf(req);
  if (!chave) {
    if (req.method === 'GET') return json(res, 200, (await lerSelbsCad()).selbs);
    req.resume(); return json(res, 405, { erro: 'Método não permitido.' });
  }
  let selb;
  try { selb = decodeURIComponent(chave).toUpperCase().trim().slice(0, 40); } catch { selb = ''; }
  if (!selb || RecebOCR.separarSelbs(selb).length !== 1) { req.resume(); return json(res, 400, { erro: 'SELB inválido.' }); }
  let body = {};
  if (req.method === 'PUT') { try { body = await readJsonBody(req, 20000); } catch { return json(res, 400, { erro: 'Dados inválidos.' }); } }
  const out = await withLock('receb-selbs', async () => {
    const db = await lerSelbsCad();
    const i = db.selbs.findIndex(x => chaveSelbRec(x.selb) === chaveSelbRec(selb));
    const agora = new Date().toISOString();
    if (req.method === 'PUT') {
      const novo = { selb, ...sanitizeSelbCad(body), criadoEm: i >= 0 ? db.selbs[i].criadoEm : agora, atualizadoEm: agora };
      // cadastro novo ("Cadastrar SELB") não sobrescreve um SELB que já existe
      if (body.novo && i >= 0) return { code: 409, erro: `O SELB ${db.selbs[i].selb} já tem cadastro. Abra o cadastro dele para alterar.` };
      // IP repetido: bloqueia IP novo/alterado que já é de outro SELB (repetições antigas não travam outras edições)
      const outro = novo.ip && db.selbs.find((x, k) => k !== i && x.ip === novo.ip);
      if (outro && (i < 0 || db.selbs[i].ip !== novo.ip)) return { code: 409, erro: `O IP ${novo.ip} já é do SELB ${outro.selb}.` };
      if (i >= 0) db.selbs[i] = novo; else db.selbs.push(novo);
      await writeJsonAtomic(SELBS_FILE, db);
      setTimeout(() => rodadaMonitor().catch(() => {}), 500); // IP novo/alterado: verifica logo
      return { code: 200, obj: novo, audit: { acao: 'selb_cadastrado', selb } };
    }
    if (req.method === 'DELETE') {
      if (i < 0) return { code: 404, erro: 'SELB sem cadastro.' };
      const [rem] = db.selbs.splice(i, 1);
      db.removidos = [...(db.removidos || []), { ...rem, removidoEm: agora, removidoPorIp: ip }];
      await writeJsonAtomic(SELBS_FILE, db);
      return { code: 200, obj: { ok: true }, audit: { acao: 'selb_cadastro_removido', selb } };
    }
    return { code: 405, erro: 'Método não permitido.' };
  });
  if (out.audit) await audit({ ...out.audit, ip });
  // local vinculado sem cadastro: cadastra na aba Locais
  if (req.method === 'PUT' && out.code === 200 && out.obj.local) {
    const criados = await garantirLocais([out.obj.local]);
    if (criados.length) await audit({ acao: 'local_cadastrado_pelo_selb', selb: out.obj.selb, nome: criados[0], ip });
  }
  return json(res, out.code, out.erro ? { erro: out.erro } : out.obj);
}
// na subida: locais vinculados a SELBs antes desta versão também ganham cadastro
setTimeout(async () => {
  try { const c = await garantirLocais((await lerSelbsCad()).selbs.map(x => x.local)); if (c.length) console.log('locais cadastrados pelos SELBs:', c.join(', ')); } catch (e) { console.error('locais dos SELBs:', e.message); }
}, 1000);

// ------------------------------------------------------------------ monitoramento das impressoras (ping)
// A cada MONITOR_MIN minutos: 1 ping com o MENOR pacote possível (0 bytes de dados = pacote IP de 28 bytes:
// 20 de IP + 8 de ICMP) por impressora com IP cadastrado. Se falhar, confirma com um 2º ping e com as portas
// de impressora (9100/631/515) — impressora que só bloqueia ping não vira alarme falso.
// Histórico: recebimentos/monitor/ping-AAAA-MM-DD.jsonl (cada verificação, MONITOR_DIAS dias) e
// recebimentos/monitor/quedas.json (início, fim e duração de cada queda). Pausa geral ou por SELB.
const { execFile } = require('child_process');
const net = require('net');
const MONITOR_FILE = path.join(RDIR, 'monitor.json');
const MON_DIR = path.join(RDIR, 'monitor');
fs.mkdirSync(MON_DIR, { recursive: true });
const QUEDAS_FILE = path.join(MON_DIR, 'quedas.json');
const IP_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const ipOk = ip => IP_RE.test(ip || '') && ip.split('.').every(n => +n <= 255);
// estados[ip] = { online, desde, verificadoEm, ms, via }; pausa = { geral: {ate, em} | null, selbs: { SELB: {ate, em, motivo} } }
let monitor = { rodada: null, ping: null, estados: {}, pausa: { geral: null, selbs: {} } };
let monitorRodando = null, resumoCache = null;
try { monitor = { ...monitor, ...JSON.parse(fs.readFileSync(MONITOR_FILE, 'utf8')) }; monitor.pausa = { geral: null, selbs: {}, ...(monitor.pausa || {}) }; } catch { /* primeira vez */ }
const salvarMonitor = () => writeJsonAtomic(MONITOR_FILE, monitor).catch(e => console.error('monitor:', e.message));
const diaDe = iso => iso.slice(0, 10);
const arqPing = dia => path.join(MON_DIR, `ping-${dia}.jsonl`);

function pingar(ip) {
  return new Promise(resolve => {
    if (!ipOk(ip)) return resolve({ ok: false, erro: 'ip' });
    const t0 = Date.now();
    // -s 0: sem dados (o ping não consegue medir o tempo sozinho; medimos aqui, aproximado)
    execFile('ping', ['-c', '1', '-W', '2', '-s', '0', ip], { timeout: 6000 }, (err, out) => {
      if (err && err.code === 'ENOENT') return resolve({ ok: false, semPing: true });
      if (err) return resolve({ ok: false });
      const m = String(out).match(/time[=<]\s*([\d.]+)/) || String(out).match(/min\/avg\/max[^=]*=\s*([\d.]+)/);
      resolve({ ok: true, ms: m ? Math.round(+m[1]) : Date.now() - t0 });
    });
  });
}
function portaAberta(ip, porta, ms = 2000) {
  return new Promise(resolve => {
    const sock = net.connect({ host: ip, port: porta });
    const fim = ok => { sock.destroy(); resolve(ok); };
    sock.setTimeout(ms, () => fim(false));
    sock.once('connect', () => fim(true));
    sock.once('error', () => fim(false));
  });
}
async function verificarImpressora(ip) {
  let r = await pingar(ip);
  if (r.semPing) monitor.ping = 'indisponivel';
  else if (monitor.ping !== 'ok') monitor.ping = 'ok';
  if (r.ok) return { online: true, ms: r.ms, via: 'ping' };
  if (!r.semPing) { r = await pingar(ip); if (r.ok) return { online: true, ms: r.ms, via: 'ping' }; }
  // portas próprias de impressora (JetDirect, IPP, LPD). 80/443 não: proxy transparente da rede aceita conexão em qualquer IP
  for (const porta of [9100, 631, 515]) if (await portaAberta(ip, porta)) return { online: true, ms: null, via: 'porta ' + porta };
  return { online: false, ms: null, via: r.semPing ? 'portas' : 'ping' };
}

// ---- pausa
function limparPausasVencidas() {
  const agora = Date.now();
  let mudou = false;
  if (monitor.pausa.geral && monitor.pausa.geral.ate && Date.parse(monitor.pausa.geral.ate) <= agora) { monitor.pausa.geral = null; mudou = true; }
  for (const [k, v] of Object.entries(monitor.pausa.selbs)) if (v.ate && Date.parse(v.ate) <= agora) { delete monitor.pausa.selbs[k]; mudou = true; }
  return mudou;
}
const selbPausado = selb => !!monitor.pausa.selbs[chaveSelbRec(selb)];

// ---- quedas
async function lerQuedas() { try { return JSON.parse(await fsp.readFile(QUEDAS_FILE, 'utf8')); } catch { return []; } }
async function registrarQuedas(mudancas) {
  if (!mudancas.length) return;
  await withLock('monitor-quedas', async () => {
    const q = await lerQuedas();
    for (const m of mudancas) {
      const aberta = q.find(x => x.ip === m.ip && !x.fim);
      if (!m.online && !aberta) q.push({ id: crypto.randomBytes(4).toString('hex'), ip: m.ip, selb: m.selb, inicio: m.quando, fim: null, min: null });
      if (m.online && aberta) { aberta.fim = m.quando; aberta.min = Math.max(0, Math.round((Date.parse(m.quando) - Date.parse(aberta.inicio)) / 60000)); }
    }
    const limite = Date.now() - 400 * 86400000; // ~1 ano de quedas na tela; as mais antigas vão para o arquivo
    const velhas = q.filter(x => x.fim && Date.parse(x.fim) <= limite);
    await arquivar('quedas', velhas, x => x.inicio);
    await writeJsonAtomic(QUEDAS_FILE, q.filter(x => !velhas.includes(x)));
  });
}

// ---- alertas: registro (monitor/alertas.json, últimos 2000) e envio opcional por webhook
const ALERTAS_FILE = path.join(MON_DIR, 'alertas.json');
async function lerAlertas() { try { return JSON.parse(await fsp.readFile(ALERTAS_FILE, 'utf8')); } catch { return []; } }
const TIPO_CFG = { queda: 'alertaQueda', retorno: 'alertaQueda', suprimento: 'alertaSuprimento', troca_antecipada: 'alertaTroca' };
async function enviarWebhook(texto, dados) {
  if (!ALERTA_WEBHOOK) return { enviado: false };
  if (dados && TIPO_CFG[dados.evento] && !CFG[TIPO_CFG[dados.evento]]) return { enviado: false, desligado: true }; // tipo desligado nas Configurações
  try {
    const ntfy = /ntfy/i.test(ALERTA_WEBHOOK);
    const r = await fetch(ALERTA_WEBHOOK, {
      method: 'POST', signal: AbortSignal.timeout(8000),
      headers: { 'Content-Type': ntfy ? 'text/plain; charset=utf-8' : 'application/json', ...(ntfy ? { Title: 'Central diag' } : {}) },
      body: ntfy ? texto : JSON.stringify({ text: texto, content: texto, origem: 'Central diag', ...dados }),
    });
    return { enviado: r.ok, status: r.status };
  } catch (e) { console.error('webhook:', e.message); return { enviado: false, erro: e.message }; }
}
async function registrarAlerta(a) {
  const al = { id: crypto.randomBytes(4).toString('hex'), quando: new Date().toISOString(), ...a };
  const envio = await enviarWebhook(al.texto, { evento: al.tipo, selb: al.selb, item: al.item, pct: al.pct, ip: al.ip });
  al.enviado = envio.enviado;
  await withLock('monitor-alertas', async () => {
    const lista = await lerAlertas(); lista.push(al);
    await arquivar('alertas', lista.slice(0, Math.max(0, lista.length - 2000)), x => x.quando); // os mais antigos vão para o arquivo
    await writeJsonAtomic(ALERTAS_FILE, lista.slice(-2000));
  });
  await audit({ acao: 'alerta_' + al.tipo, selb: al.selb, item: al.item, pct: al.pct, enviado: al.enviado });
  return al;
}
// local de cada SELB: o da última entrega registrada
// nome do local principal de um sublocal (sala) pelo cadastro de locais; '' se não for sublocal
function principalDe(locais) {
  const porNome = new Map(locais.map(l => [normRec(l.nome), l])), porId = new Map(locais.map(l => [l.id, l]));
  return nome => { const l = nome && porNome.get(normRec(nome)); const p = l && l.pai && porId.get(l.pai); return p ? p.nome : ''; };
}
// "Principal › Sala" para mensagens
async function localCompleto(nome) { const p = nome ? principalDe((await lerLocais()).locais)(nome) : ''; return p ? `${p} › ${nome}` : nome || ''; }
async function ultimosLocais() {
  const m = new Map();
  for (const f of await listFolhas(true)) for (const l of f.linhas) {
    if (!l.local) continue;
    for (const sel of RecebOCR.separarSelbs(l.selb)) {
      const k = chaveSelbRec(sel), q = l.dataIso || (f.criadoEm || '').slice(0, 10), u = m.get(k);
      if (!u || q >= u.q) m.set(k, { local: l.local, q });
    }
  }
  // local vinculado no cadastro do SELB prevalece (e vale para SELB sem entrega)
  for (const c of (await lerSelbsCad()).selbs) if (c.local) m.set(chaveSelbRec(c.selb), { local: c.local, q: '9999', vinculado: true });
  return m;
}
const descImp = (c, local) => [c.selb, [c.marca, c.modelo].filter(Boolean).join(' '), local].filter(Boolean).join(' · ');

async function rodadaMonitor({ forcar = false } = {}) {
  if (quem.getStore()) return quem.exit(() => rodadaMonitor({ forcar })); // tarefa automática: não leva o usuário do pedido que a disparou
  if (monitorRodando) return monitorRodando;
  monitorRodando = (async () => {
    if (limparPausasVencidas()) await salvarMonitor();
    if (monitor.pausa.geral && !forcar) return; // monitoramento pausado
    // Só impressoras (cadastro de SELBs). IP de PC/equipamento (fichas) NUNCA é pingado nem consultado:
    // é só informação da ficha — muitos são DHCP e PC desligado não é queda.
    const cads = (await lerSelbsCad()).selbs.filter(c => ipOk(c.ip));
    // IP é verificado se ao menos um SELB dele não estiver pausado
    const porIp = new Map();
    for (const c of cads) (porIp.get(c.ip) || porIp.set(c.ip, []).get(c.ip)).push(c.selb);
    const ips = [...porIp.keys()].filter(ip => porIp.get(ip).some(s => !selbPausado(s)));
    const fila = [...ips], linhas = [], mudancas = [];
    const trabalhar = async () => {
      while (fila.length) {
        const ip = fila.shift();
        const r = await verificarImpressora(ip);
        const quando = new Date().toISOString(), sel = porIp.get(ip).join(', ');
        const ant = monitor.estados[ip];
        const mudou = !ant || ant.online !== r.online;
        monitor.estados[ip] = { online: r.online, desde: mudou ? quando : ant.desde, verificadoEm: quando, ms: r.ms, via: r.via };
        linhas.push(JSON.stringify({ t: quando, ip, s: sel, on: r.online ? 1 : 0, ms: r.ms, v: r.via }));
        if ((ant && mudou) || (!ant && !r.online)) { // queda/retorno; ou já fora do ar na 1ª verificação
          mudancas.push({ ip, selb: sel, online: r.online, quando });
          await audit({ acao: r.online ? 'impressora_voltou' : 'impressora_caiu', ip, selb: sel });
          console.log(`[monitor] ${sel} (${ip}) ${r.online ? 'voltou' : 'FORA DO AR'}`);
          const c0 = cads.find(c => c.ip === ip), loc = c0 ? await localCompleto(((await ultimosLocais()).get(chaveSelbRec(c0.selb)) || {}).local) : '';
          await registrarAlerta({ tipo: r.online ? 'retorno' : 'queda', selb: sel, ip,
            texto: r.online ? `✅ Impressora voltou: ${descImp({ ...c0, selb: sel }, loc)} (${ip})` : `🔴 Impressora fora do ar: ${descImp({ ...c0, selb: sel }, loc)} (${ip})` });
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(16, ips.length) }, trabalhar)); // até 16 ao mesmo tempo
    if (linhas.length) await fsp.appendFile(arqPing(diaDe(new Date().toISOString())), linhas.join('\n') + '\n');
    await registrarQuedas(mudancas);
    for (const ip of Object.keys(monitor.estados)) if (!porIp.has(ip)) delete monitor.estados[ip]; // IP saiu do cadastro
    monitor.rodada = new Date().toISOString();
    resumoCache = null;
    await salvarMonitor();
  })().finally(() => { monitorRodando = null; });
  return monitorRodando;
}

// ---- histórico
async function lerPings(dias, filtro) {
  const out = [], hoje = Date.now();
  for (let d = dias - 1; d >= 0; d--) {
    const dia = new Date(hoje - d * 86400000).toISOString().slice(0, 10);
    const txt0 = await fsp.readFile(arqPing(dia), 'utf8').catch(() => '');
    for (const l of txt0.split('\n')) {
      if (!l) continue;
      try { const o = JSON.parse(l); if (!filtro || filtro(o)) out.push(o); } catch { /* linha incompleta */ }
    }
  }
  return out;
}
const temSelbNoPing = (o, selb) => String(o.s || '').split(', ').some(x => chaveSelbRec(x) === chaveSelbRec(selb));
// resumo por SELB: disponibilidade 24 h / 7 dias, 48 faixas de 30 min das últimas 24 h, quedas em 7 dias
async function resumoMonitor() {
  if (resumoCache) return resumoCache;
  const pings = await lerPings(8, null), agora = Date.now(), quedas = await lerQuedas();
  const por = new Map();
  for (const o of pings) for (const sel of String(o.s || '').split(', ')) {
    const k = chaveSelbRec(sel); if (!k) continue;
    (por.get(k) || por.set(k, []).get(k)).push(o);
  }
  const resumo = {};
  for (const [k, lista] of por) {
    const janela = ms => { const l = lista.filter(o => agora - Date.parse(o.t) <= ms); return l.length ? Math.round(l.filter(o => o.on).length / l.length * 1000) / 10 : null; };
    const faixas = Array.from({ length: 48 }, () => [0, 0]);
    for (const o of lista) {
      const idade = agora - Date.parse(o.t);
      if (idade > 86400000) continue;
      const f = 47 - Math.floor(idade / 1800000);
      if (f >= 0) { faixas[f][1]++; if (o.on) faixas[f][0]++; }
    }
    resumo[k] = { d24: janela(86400000), d7: janela(7 * 86400000), faixas: faixas.map(([on, n]) => n ? Math.round(on / n * 100) / 100 : null) };
  }
  for (const q of quedas) {
    if (agora - Date.parse(q.inicio) > 7 * 86400000 && q.fim) continue;
    for (const sel of String(q.selb).split(', ')) { const k = chaveSelbRec(sel); (resumo[k] = resumo[k] || { d24: null, d7: null, faixas: Array(48).fill(null) }).quedas7 = (resumo[k].quedas7 || 0) + 1; }
  }
  resumoCache = resumo;
  return resumo;
}
// limpeza do histórico antigo (1x por dia)
async function limparHistoricoMonitor() {
  const limite = new Date(Date.now() - MONITOR_DIAS * 86400000).toISOString().slice(0, 10);
  for (const n of await fsp.readdir(MON_DIR).catch(() => [])) {
    const m = n.match(/^ping-(\d{4}-\d{2}-\d{2})\.jsonl$/);
    if (m && m[1] < limite) await ARQ.arquivoInteiro('ping', m[1].slice(0, 7), path.join(MON_DIR, n)); // vai para o arquivo (não apaga)
  }
}

async function monitorRoute(req, res, url, acao) {
  if (!canRead(req, url)) { req.resume(); return json(res, 401, { erro: 'Token de leitura necessário.' }); }
  const ip = ipOf(req);
  if (acao === 'verificar') {
    if (req.method !== 'POST') { req.resume(); return json(res, 405, { erro: 'Método não permitido.' }); }
    req.resume();
    await rodadaMonitor({ forcar: true });
  } else if (acao === 'pausa') {
    // POST {alvo: 'todos' | SELB, horas: número | null (até retomar), motivo}; DELETE ?alvo=... retoma
    let alvo, horas = null, motivo = '';
    if (req.method === 'POST') {
      let b; try { b = await readJsonBody(req); } catch { return json(res, 400, { erro: 'Dados inválidos.' }); }
      alvo = txt(b.alvo, 40).trim(); horas = b.horas == null ? null : Math.max(0.25, Math.min(24 * 90, +b.horas || 1)); motivo = txt(b.motivo, 200);
    } else if (req.method === 'DELETE') { req.resume(); alvo = txt(url.searchParams.get('alvo'), 40).trim(); }
    else { req.resume(); return json(res, 405, { erro: 'Método não permitido.' }); }
    if (!alvo) return json(res, 400, { erro: 'Informe o alvo ("todos" ou um SELB).' });
    const ate = horas ? new Date(Date.now() + horas * 3600000).toISOString() : null, em = new Date().toISOString();
    if (alvo === 'todos') monitor.pausa.geral = req.method === 'POST' ? { ate, em, motivo } : null;
    else if (req.method === 'POST') monitor.pausa.selbs[chaveSelbRec(alvo)] = { selb: alvo.toUpperCase(), ate, em, motivo };
    else delete monitor.pausa.selbs[chaveSelbRec(alvo)];
    resumoCache = null;
    await salvarMonitor();
    await audit({ acao: req.method === 'POST' ? 'monitor_pausado' : 'monitor_retomado', alvo, ate, motivo, ip });
    if (req.method === 'DELETE') setTimeout(() => rodadaMonitor().catch(() => {}), 300); // retomou: verifica logo
  } else if (acao === 'historico') {
    // ?selb=X&dias=7 -> pings e quedas daquele SELB
    const selb = txt(url.searchParams.get('selb'), 40).trim(), dias = Math.max(1, Math.min(MONITOR_DIAS, +url.searchParams.get('dias') || 7));
    if (!selb) return json(res, 400, { erro: 'Informe o SELB.' });
    const pings = (await lerPings(dias, o => temSelbNoPing(o, selb))).map(o => ({ t: o.t, on: o.on, ms: o.ms, v: o.v }));
    const quedas = (await lerQuedas()).filter(q => String(q.selb).split(', ').some(x => chaveSelbRec(x) === chaveSelbRec(selb)) && (!q.fim || Date.now() - Date.parse(q.inicio) <= dias * 86400000));
    return json(res, 200, { selb, dias, intervaloMin: MONITOR_MIN, pings, quedas: quedas.reverse() });
  } else if (acao === 'alertas') {
    const dias = Math.max(1, Math.min(400, +url.searchParams.get('dias') || 30)), desde = Date.now() - dias * 86400000;
    return json(res, 200, { dias, webhook: !!ALERTA_WEBHOOK, alertas: (await lerAlertas()).filter(a => Date.parse(a.quando) >= desde).reverse() });
  } else if (acao === 'alerta-teste') {
    if (req.method !== 'POST') { req.resume(); return json(res, 405, { erro: 'Método não permitido.' }); }
    req.resume();
    if (!ALERTA_WEBHOOK) return json(res, 400, { erro: 'Webhook dos alertas não configurado (Configurações › Alertas).' });
    return json(res, 200, await enviarWebhook('🔔 Teste de alerta da Central diag: o envio está funcionando.', { evento: 'teste' }));
  } else if (acao === 'quedas') {
    const dias = Math.max(1, Math.min(400, +url.searchParams.get('dias') || 30));
    const quedas = (await lerQuedas()).filter(q => !q.fim || Date.now() - Date.parse(q.inicio) <= dias * 86400000).reverse();
    return json(res, 200, { dias, quedas });
  } else if (req.method !== 'GET') { req.resume(); return json(res, 405, { erro: 'Método não permitido.' }); }
  if (limparPausasVencidas()) await salvarMonitor();
  // local de cada SELB: o da última entrega registrada (com o local principal, se for uma sala/sublocal)
  const ultimoLocal = await ultimosLocais(), principal = principalDe((await lerLocais()).locais);
  const resumo = await resumoMonitor();
  const impressoras = (await lerSelbsCad()).selbs.filter(c => ipOk(c.ip)).map(c => {
    const e = monitor.estados[c.ip] || null, k = chaveSelbRec(c.selb), p = monitor.pausa.selbs[k] || null, r = resumo[k] || {};
    return { selb: c.selb, ip: c.ip, tipo: c.tipo, marca: c.marca, modelo: c.modelo, local: (ultimoLocal.get(k) || {}).local || '', localPrincipal: principal((ultimoLocal.get(k) || {}).local),
      online: e ? e.online : null, desde: e ? e.desde : null, verificadoEm: e ? e.verificadoEm : null, ms: e ? e.ms : null, via: e ? e.via : null,
      pausada: p ? { ate: p.ate, em: p.em, motivo: p.motivo } : null,
      d24: r.d24 ?? null, d7: r.d7 ?? null, faixas: r.faixas || Array(48).fill(null), quedas7: r.quedas7 || 0 };
  });
  json(res, 200, { intervaloMin: MONITOR_MIN, dias: MONITOR_DIAS, webhook: !!ALERTA_WEBHOOK, rodada: monitor.rodada, ping: monitor.ping, verificando: !!monitorRodando,
    pausa: monitor.pausa.geral, impressoras });
}
setTimeout(() => rodadaMonitor().catch(e => console.error('monitor:', e.message)), 15000).unref();
ciclo('monitor', () => MONITOR_MIN * 60000, rodadaMonitor);
setTimeout(() => limparHistoricoMonitor().catch(() => {}), 60000).unref();
setInterval(() => limparHistoricoMonitor().catch(() => {}), 86400000).unref();

// ------------------------------------------------------------------ suprimentos das impressoras (SNMP)
// A cada SUPRIMENTOS_HORAS horas (padrão 6) lê, por SNMP, os níveis de tinta/toner e da caixa de manutenção
// de cada SELB com IP (pula as fora do ar e as pausadas). Consulta de ~100 bytes; resposta de poucas centenas.
// Último resultado em recebimentos/monitor/suprimentos.json; histórico em suprimentos-AAAA-MM.jsonl.
const snmp = require('./snmp');
const SUPR_FILE = path.join(MON_DIR, 'suprimentos.json');
let supr = { rodada: null, selbs: {} }, suprRodando = null;
try { supr = { ...supr, ...JSON.parse(fs.readFileSync(SUPR_FILE, 'utf8')) }; } catch { /* primeira vez */ }
// quando a leitura falha, uma sonda pequena separa as causas: SNMP desligado, comunidade errada ou rede
async function diagnosticarSnmp(c, com, e) {
  const opc = { timeout: 2000, repeticoes: 0, porta: SNMP_PORTA };
  if (!/sem resposta/.test(e.message)) return e.message;
  // já respondeu algo na leitura (ou responde à sonda): SNMP ok, problema no meio do caminho
  const r = e.nenhumaResposta ? null : await snmp.sondar(c.ip, com, opc).catch(() => null);
  if (!e.nenhumaResposta || r) return `a impressora responde por SNMP${r ? ` (${r.versao})` : ''}, mas a leitura dos suprimentos não terminou (respostas não chegaram). Tente de novo; se repetir, a rede até ela pode estar descartando pacotes UDP grandes (VPN/firewall)`;
  if (com !== 'public' && await snmp.sondar(c.ip, 'public', opc).catch(() => null)) return `comunidade SNMP "${com}" não aceita; a impressora responde com "public" — corrija no cadastro do SELB`;
  const est = monitor.estados[c.ip];
  if (est && est.online === false) return 'a impressora está fora do ar (não responde ao ping)';
  return `a impressora ${est && est.online ? 'está na rede (responde ao ping), mas ' : ''}não responde por SNMP com a comunidade "${com}". Na página da impressora (pelo IP), confira: SNMPv1/v2c ativado, comunidade de leitura "${com}" e se não há filtro de IP/acesso restrito. Epson: Web Config > Segurança de rede > Protocolo > SNMPv1/v2c`;
}
async function lerUma(c) {
  const com = c.comunidade || SNMP_COMUNIDADE;
  try {
    const r = await snmp.lerSuprimentos(c.ip, com, { timeout: 2500, repeticoes: 1, porta: SNMP_PORTA });
    return { ...r, ip: c.ip };
  } catch (e) { return { ok: false, ip: c.ip, erro: await diagnosticarSnmp(c, com, e), sysDescr: e.sysDescr || '', lidoEm: new Date().toISOString() }; }
}
// lê um SELB e processa (alertas, trocas); devolve a linha do histórico. Leituras do mesmo SELB não se sobrepõem
// (rodada normal e monitoramento intensivo ao mesmo tempo)
const lendoSelb = new Map();
function lerEProcessar(c) {
  const k = chaveSelbRec(c.selb);
  if (lendoSelb.has(k)) return lendoSelb.get(k);
  const p = (async () => {
    const r = await lerUma(c);
    const ant = supr.selbs[k];
    supr.selbs[k] = { selb: c.selb, ...r };
    if (r.ok) await alertasSuprimento(c, ant, r).catch(e => console.error('alertas:', e.message));
    if (r.ok) await registrarTrocas(c, ant, r).catch(e => console.error('trocas:', e.message));
    return { r, linha: r.ok ? JSON.stringify({ t: r.lidoEm, s: c.selb, i: r.itens.map(i => [i.item, i.pct, i.estado, i.desc]) }) : null };
  })().finally(() => lendoSelb.delete(k));
  lendoSelb.set(k, p);
  return p;
}
const gravarHistSup = linhas => linhas.length ? fsp.appendFile(path.join(MON_DIR, `suprimentos-${new Date().toISOString().slice(0, 7)}.jsonl`), linhas.join('\n') + '\n') : null;
async function rodadaSuprimentos({ selb = '', forcar = false } = {}) {
  if (quem.getStore()) return quem.exit(() => rodadaSuprimentos({ selb, forcar })); // tarefa automática: não leva o usuário do pedido que a disparou
  if (suprRodando) return suprRodando;
  suprRodando = (async () => {
    limparPausasVencidas();
    if (monitor.pausa.geral && !forcar) return { pausado: true };
    let cads = (await lerSelbsCad()).selbs.filter(c => ipOk(c.ip));
    if (selb) cads = cads.filter(c => chaveSelbRec(c.selb) === chaveSelbRec(selb));
    // automática: pula pausadas e fora do ar; manual ("Ler suprimentos"): tenta todas as não pausadas
    else cads = cads.filter(c => !selbPausado(c.selb) && (forcar || !(monitor.estados[c.ip] && monitor.estados[c.ip].online === false)));
    const fila = [...cads], linhas = [];
    const trabalhar = async () => {
      while (fila.length) {
        const { linha } = await lerEProcessar(fila.shift());
        if (linha) linhas.push(linha);
      }
    };
    await Promise.all(Array.from({ length: Math.min(8, cads.length) }, trabalhar));
    let erro = null; // problema do servidor (disco cheio, permissão...): conta como falha da rodada
    await Promise.resolve(gravarHistSup(linhas)).catch(e => { erro = 'gravar o histórico: ' + e.message; });
    if (!selb) supr.rodada = new Date().toISOString();
    // SELB que saiu do cadastro (ou ficou sem IP) sai da lista
    const validos = new Set((await lerSelbsCad()).selbs.filter(c => ipOk(c.ip)).map(c => chaveSelbRec(c.selb)));
    for (const k of Object.keys(supr.selbs)) if (!validos.has(k)) delete supr.selbs[k];
    await writeJsonAtomic(SUPR_FILE, supr).catch(e => { console.error('suprimentos:', e.message); erro = erro || 'gravar as leituras: ' + e.message; });
    return { tentadas: cads.length, lidas: linhas.length, erro };
  })().finally(() => { suprRodando = null; });
  return suprRodando;
}
// ---- monitoramento intensivo: impressoras escolhidas lidas a cada 5-60 min até um prazo (ou até parar).
// Cada leitura entra no histórico, nos alertas e nas trocas como as da rodada normal. monitor/intensivo.json
const INT_FILE = path.join(MON_DIR, 'intensivo.json');
let intensivo = { ativos: [], encerrados: [] };
try { intensivo = { ...intensivo, ...JSON.parse(fs.readFileSync(INT_FILE, 'utf8')) }; } catch { /* primeira vez */ }
const salvarIntensivo = () => writeJsonAtomic(INT_FILE, intensivo).catch(e => console.error('intensivo:', e.message));
function encerrarIntensivo(a, motivo) {
  intensivo.ativos = intensivo.ativos.filter(x => x !== a);
  intensivo.encerrados = [{ ...a, fim: new Date().toISOString(), motivo }, ...intensivo.encerrados];
  arquivar('intensivo', intensivo.encerrados.slice(100), x => x.fim);
  intensivo.encerrados = intensivo.encerrados.slice(0, 100);
  audit({ acao: 'monitor_intensivo_fim', selb: a.selb, motivo, leituras: a.leituras || 0 }).catch(() => {});
}
let intRodando = false;
async function rodadaIntensiva() {
  if (quem.getStore()) return quem.exit(() => rodadaIntensiva()); // tarefa automática: não leva o usuário do pedido que a disparou
  if (intRodando) return;
  intRodando = true;
  try {
    const agora = Date.now();
    let mudou = false;
    for (const a of [...intensivo.ativos]) if (Date.parse(a.ate) <= agora) { encerrarIntensivo(a, 'prazo'); mudou = true; }
    // a hora de ler (com 15 s de folga, a verificação é a cada 30 s)
    const devidos = intensivo.ativos.filter(a => !a.ultima || Date.parse(a.ultima) + a.min * 60000 - 15000 <= agora);
    if (devidos.length) {
      const cads = new Map((await lerSelbsCad()).selbs.map(c => [chaveSelbRec(c.selb), c])), linhas = [];
      const fila = [...devidos];
      await Promise.all(Array.from({ length: Math.min(8, fila.length) }, async () => {
        while (fila.length) {
          const a = fila.shift(), c = cads.get(chaveSelbRec(a.selb));
          if (!c || !ipOk(c.ip)) { encerrarIntensivo(a, 'sem IP no cadastro'); continue; }
          a.ultima = new Date().toISOString();
          if (monitor.pausa.geral || selbPausado(c.selb)) { a.pulos = (a.pulos || 0) + 1; continue; } // pausada: não lê
          const { r, linha } = await lerEProcessar(c);
          a.leituras = (a.leituras || 0) + 1;
          if (r.ok) { a.ultimoErro = ''; a.niveis = r.itens.filter(i => i.item !== 'outro').map(i => [i.item, i.pct]); }
          else { a.falhas = (a.falhas || 0) + 1; a.ultimoErro = String(r.erro || '').slice(0, 300); }
          if (linha) linhas.push(linha);
        }
      }));
      await gravarHistSup(linhas);
      await writeJsonAtomic(SUPR_FILE, supr).catch(e => console.error('suprimentos:', e.message));
      mudou = true;
    }
    if (mudou) await salvarIntensivo();
  } finally { intRodando = false; }
}
setInterval(() => rodadaIntensiva().catch(e => console.error('intensivo:', e.message)), 30000).unref();
async function intensivoRoute(req, res) {
  if (req.method === 'GET') { req.resume(); return json(res, 200, { ...intensivo, minutos: INT_MINUTOS, maxDias: INT_MAX_DIAS }); }
  if (req.method !== 'POST') { req.resume(); return json(res, 405, { erro: 'Método não permitido.' }); }
  let b; try { b = await readJsonBody(req, 50000); } catch { return json(res, 400, { erro: 'Dados inválidos.' }); }
  const lista = v => [...new Set((Array.isArray(v) ? v : []).map(x => txt(x, 40).trim()).filter(Boolean))].slice(0, 200);
  // parar: {parar: [SELB...]} ou {parar: 'todas'}
  if (b.parar) {
    const ks = b.parar === 'todas' ? null : new Set(lista(b.parar).map(chaveSelbRec));
    const n = intensivo.ativos.filter(a => !ks || ks.has(chaveSelbRec(a.selb)));
    for (const a of n) encerrarIntensivo(a, 'interrompido');
    await salvarIntensivo();
    return json(res, 200, { ...intensivo, parados: n.length });
  }
  // iniciar (ou mudar): {selbs, min, ate: ISO}
  const min = +b.min, ate = Date.parse(b.ate), agora = Date.now();
  if (!INT_MINUTOS.includes(min)) return json(res, 400, { erro: `Intervalo inválido (${INT_MINUTOS.join(', ')} min).` });
  if (!(ate > agora + 60000)) return json(res, 400, { erro: 'O prazo precisa ser no futuro.' });
  if (ate > agora + INT_MAX_DIAS * 86400000) return json(res, 400, { erro: `Prazo de no máximo ${INT_MAX_DIAS} dias.` });
  const cads = new Map((await lerSelbsCad()).selbs.map(c => [chaveSelbRec(c.selb), c]));
  const selbs = lista(b.selbs), erros = [], iniciados = [];
  if (!selbs.length) return json(res, 400, { erro: 'Escolha ao menos uma impressora.' });
  for (const s of selbs) {
    const c = cads.get(chaveSelbRec(s));
    if (!c || !ipOk(c.ip)) { erros.push(`${s}: sem IP no cadastro`); continue; }
    const ja = intensivo.ativos.find(a => chaveSelbRec(a.selb) === chaveSelbRec(c.selb));
    const novo = { selb: c.selb, min, ate: new Date(ate).toISOString(), inicio: ja ? ja.inicio : new Date().toISOString(), ultima: ja ? ja.ultima : null,
      leituras: ja ? ja.leituras || 0 : 0, falhas: ja ? ja.falhas || 0 : 0, niveis: ja ? ja.niveis : null, ultimoErro: ja ? ja.ultimoErro || '' : '' };
    if (ja) Object.assign(ja, novo); else intensivo.ativos.push(novo);
    iniciados.push(c.selb);
  }
  await salvarIntensivo();
  await audit({ acao: 'monitor_intensivo', selbs: iniciados, min, ate: new Date(ate).toISOString(), ip: ipOf(req) });
  setTimeout(() => rodadaIntensiva().catch(e => console.error('intensivo:', e.message)), 200); // 1ª leitura já
  return json(res, 200, { ...intensivo, iniciados, erros });
}
// alerta quando tinta/toner/caixa cruza 25% (baixo) ou 5% (vazio) — uma vez por cruzamento
const NOME_ITEM = { preto: 'preto', azul: 'azul', magenta: 'magenta', amarelo: 'amarelo' };
async function alertasSuprimento(c, ant, r) {
  const grav = { ok: 0, baixo: 1, vazio: 2 };
  const antes = new Map(((ant && ant.ok && ant.itens) || []).map(i => [i.item + '|' + i.idx, i]));
  // códigos: o anotado no SELB vale mais que o da tabela do modelo (calculado só se houver alerta)
  let cods = null;
  const codsDe = async () => cods || (cods = { ...codsDoModelo(await catalogoCodigos(), modeloDoSelb(c, r)), ...RecebOCR.codigosObs(c.obs, c.cor === 'pb') });
  let local = null;
  for (const i of r.itens) {
    if (i.item === 'outro' || !['baixo', 'vazio'].includes(i.estado)) continue;
    const a = antes.get(i.item + '|' + i.idx);
    if (a && (grav[a.estado] ?? 0) >= grav[i.estado]) continue; // já estava assim (ou pior)
    if (local === null) local = await localCompleto(((await ultimosLocais()).get(chaveSelbRec(c.selb)) || {}).local);
    const toner = c.suprimento === 'toner' || /toner/i.test(i.desc + i.tipoTxt);
    const nome = i.item === 'caixa' ? 'Caixa de manutenção' : `${toner ? 'Toner' : 'Tinta'} ${NOME_ITEM[i.item]}`;
    const codigo = i.codigo || (await codsDe())[i.item] || '';
    const quanto = i.item === 'caixa' ? `${i.pct}% de vida útil` : `${i.pct}%`;
    await registrarAlerta({ tipo: 'suprimento', selb: c.selb, ip: c.ip, item: i.item, pct: i.pct, estado: i.estado, codigo,
      texto: `${i.estado === 'vazio' ? '🔴' : '🟡'} ${nome} ${i.estado === 'vazio' ? (i.item === 'caixa' ? 'precisa ser trocada' : 'acabando') : (i.item === 'caixa' ? 'perto do fim' : toner ? 'baixo' : 'baixa')}: ${quanto} — ${descImp(c, local)}${codigo ? ` · código ${codigo}` : ''}` });
  }
}
async function limparHistoricoSuprimentos() {
  const limite = new Date(Date.now() - SUPR_DIAS * 86400000).toISOString().slice(0, 7);
  for (const n of await fsp.readdir(MON_DIR).catch(() => [])) {
    const m = n.match(/^suprimentos-(\d{4}-\d{2})\.jsonl$/);
    if (m && m[1] < limite) await ARQ.arquivoInteiro('suprimentos', m[1], path.join(MON_DIR, n)); // vai para o arquivo (não apaga)
  }
}
// ---- códigos de tinta/toner/caixa por modelo: a maioria das impressoras não informa o código por SNMP.
// A tabela junta o que qualquer impressora do mesmo modelo informa, os códigos anotados na observação dos
// SELBs desse modelo e o que foi digitado na tabela (manual, prevalece). Vale para todas as do modelo.
const CODIGOS_FILE = path.join(RDIR, 'codigos.json');
const ITENS_COD = ['preto', 'azul', 'magenta', 'amarelo', 'caixa'];
async function lerCodigosManuais() { try { return JSON.parse(await fsp.readFile(CODIGOS_FILE, 'utf8')); } catch { return {}; } }
function modeloDoSelb(c, r) {
  const eq = r && r.ok ? (r.equipamento || snmp.equipamentoDe(r)) : null;
  const marca = (c && c.marca) || (eq && eq.marca) || '', modelo = (c && c.modelo) || (eq && eq.modelo) || '';
  return modelo ? { chave: normRec(`${marca} ${modelo}`), nome: [marca, modelo].filter(Boolean).join(' ') } : null;
}
async function catalogoCodigos() {
  const manual = await lerCodigosManuais(), mod = new Map();
  for (const c of (await lerSelbsCad()).selbs) {
    const r = supr.selbs[chaveSelbRec(c.selb)], m = modeloDoSelb(c, r);
    if (!m) continue;
    const e = mod.get(m.chave) || { chave: m.chave, nome: m.nome, selbs: [], votos: {} };
    e.selbs.push(c.selb);
    const votar = (item, cod, origem) => { if (!cod) return; const v = e.votos[item] = e.votos[item] || {}; v[cod + '|' + origem] = (v[cod + '|' + origem] || 0) + 1; };
    if (r && r.ok) for (const i of r.itens) if (ITENS_COD.includes(i.item)) votar(i.item, i.codigo, 'impressora');
    for (const [item, cod] of Object.entries(RecebOCR.codigosObs(c.obs, c.cor === 'pb'))) if (ITENS_COD.includes(item)) votar(item, cod, 'cadastro');
    mod.set(m.chave, e);
  }
  for (const [chave, v] of Object.entries(manual)) if (!mod.has(chave)) mod.set(chave, { chave, nome: v.nome || chave, selbs: [], votos: {} });
  for (const e of mod.values()) {
    e.codigos = {}; e.manual = {};
    for (const item of ITENS_COD) {
      const man = (manual[e.chave] || {})[item];
      if (man) e.manual[item] = man;
      // o que a impressora informa vale mais que o anotado; entre iguais, o mais comum
      const votos = Object.entries(e.votos[item] || {}).map(([k, n]) => { const [cod, origem] = k.split('|'); return { cod, origem, n: n + (origem === 'impressora' ? 1000 : 0) }; }).sort((a, b) => b.n - a.n);
      if (votos[0]) e.aprendido = { ...(e.aprendido || {}), [item]: { cod: votos[0].cod, origem: votos[0].origem } };
      e.codigos[item] = man ? { cod: man, origem: 'manual' } : votos[0] ? { cod: votos[0].cod, origem: votos[0].origem } : null;
      if (!e.codigos[item]) delete e.codigos[item];
    }
    delete e.votos;
  }
  return mod;
}
const codsDoModelo = (cat, m) => m && cat.get(m.chave) ? Object.fromEntries(Object.entries(cat.get(m.chave).codigos).map(([k, v]) => [k, v.cod])) : {};

// ---- trocas de tinta/toner/caixa: o nível de um item sobe de repente entre duas leituras
// (ex.: 4% -> 100%). Fica em monitor/trocas.json (não expira com o histórico de níveis).
const TROCAS_FILE = path.join(MON_DIR, 'trocas.json');
// troca: subiu pelo menos TROCA_SALTO pontos e foi a TROCA_MIN% ou mais (padrão 25 e 50; configuráveis)
async function lerTrocas() { try { return JSON.parse(await fsp.readFile(TROCAS_FILE, 'utf8')); } catch { return null; } }
const ehTroca = (de, para) => de != null && para != null && para - de >= TROCA_SALTO && para >= TROCA_MIN;
// troca antecipada: tinta/toner (não a caixa) trocado com mais de TROCA_ALERTA_PCT% ainda (0 desliga o alerta)
const ehAntecipada = t => TROCA_ALERTA_PCT > 0 && t.item !== 'caixa' && t.de > TROCA_ALERTA_PCT;
async function registrarTrocas(c, ant, r) {
  if (!ant || !ant.ok || !ant.itens) return;
  const antes = new Map(ant.itens.map(i => [i.item + '|' + i.idx, i]));
  const novas = [];
  for (const i of r.itens) {
    if (i.item === 'outro') continue;
    const a = antes.get(i.item + '|' + i.idx);
    if (a && ehTroca(a.pct, i.pct)) novas.push({ item: i.item, de: a.pct, para: i.pct, desc: i.desc, codigo: i.codigo });
  }
  if (!novas.length) return;
  const cods = { ...codsDoModelo(await catalogoCodigos(), modeloDoSelb(c, r)), ...RecebOCR.codigosObs(c.obs, c.cor === 'pb') };
  const loc = ((await ultimosLocais()).get(chaveSelbRec(c.selb)) || {}).local || '';
  const regs = novas.map(n => ({ id: crypto.randomBytes(5).toString('hex'), t: r.lidoEm, selb: c.selb, item: n.item, de: n.de, para: n.para,
    codigo: n.codigo || cods[n.item] || '', local: loc, modelo: [c.marca, c.modelo].filter(Boolean).join(' ') || r.modelo || '', origem: 'leitura' }));
  for (const t of regs) if (ehAntecipada(t)) t.antecipada = true;
  await withLock('trocas', async () => { const l = (await lerTrocas()) || []; l.push(...regs); await arquivar('trocas', l.slice(0, Math.max(0, l.length - 50000)), x => x.t); await writeJsonAtomic(TROCAS_FILE, l.slice(-50000)); });
  for (const t of regs) await audit({ acao: 'suprimento_trocado', selb: t.selb, item: t.item, de: t.de, para: t.para, codigo: t.codigo });
  for (const t of regs.filter(x => x.antecipada)) {
    const nome = { preto: 'Toner/tinta preto', azul: 'Tinta/toner azul (ciano)', magenta: 'Tinta/toner magenta', amarelo: 'Tinta/toner amarelo' }[t.item] || t.item;
    const onde = [t.modelo, await localCompleto(t.local)].filter(Boolean).join(' · ');
    await registrarAlerta({ tipo: 'troca_antecipada', selb: t.selb, ip: c.ip, item: t.item, pct: t.de, de: t.de, para: t.para, codigo: t.codigo,
      texto: `⚠️ Troca antecipada: ${nome} da ${t.selb} trocado com ${t.de}% ainda (foi a ${t.para}%)${t.codigo ? ' — ' + t.codigo : ''}${onde ? ' — ' + onde : ''}` });
  }
}
// primeira vez: procura trocas no histórico de níveis já guardado (suprimentos-AAAA-MM.jsonl)
async function trocasDoHistorico() {
  if (await lerTrocas()) return;
  const cads = new Map((await lerSelbsCad()).selbs.map(c => [chaveSelbRec(c.selb), c]));
  const ult = new Map(), out = [];
  for (const n of (await fsp.readdir(MON_DIR).catch(() => [])).filter(n => /^suprimentos-\d{4}-\d{2}\.jsonl$/.test(n)).sort()) {
    for (const l of (await fsp.readFile(path.join(MON_DIR, n), 'utf8').catch(() => '')).split('\n')) {
      let o; try { o = l && JSON.parse(l); } catch { o = null; }
      if (!o || !Array.isArray(o.i)) continue;
      for (const [item, pct, , desc] of o.i) {
        if (item === 'outro') continue;
        const k = chaveSelbRec(o.s) + '|' + item + '|' + desc, a = ult.get(k);
        if (a != null && ehTroca(a, pct)) { const c = cads.get(chaveSelbRec(o.s)) || {}; out.push({ id: crypto.randomBytes(5).toString('hex'), t: o.t, selb: o.s, item, de: a, para: pct, codigo: '', local: c.local || '', modelo: [c.marca, c.modelo].filter(Boolean).join(' '), origem: 'historico' }); }
        if (pct != null) ult.set(k, pct);
      }
    }
  }
  await withLock('trocas', async () => { if (!(await lerTrocas())) await writeJsonAtomic(TROCAS_FILE, out); });
  if (out.length) console.log(`trocas encontradas no histórico: ${out.length}`);
}
setTimeout(() => trocasDoHistorico().catch(e => console.error('trocas:', e.message)), 3000).unref();

async function suprimentosRoute(req, res, url, acao) {
  if (!canRead(req, url)) { req.resume(); return json(res, 401, { erro: 'Token de leitura necessário.' }); }
  if (acao === 'intensivo') return intensivoRoute(req, res);
  if (acao === 'testar') {
    // teste avulso (botão "Testar leitura" no cadastro): não grava nada
    if (req.method !== 'POST') { req.resume(); return json(res, 405, { erro: 'Método não permitido.' }); }
    let b; try { b = await readJsonBody(req); } catch { return json(res, 400, { erro: 'Dados inválidos.' }); }
    const ip = txt(b.ip, 15).trim();
    if (!ipOk(ip)) return json(res, 400, { erro: 'IP inválido.' });
    const r = await lerUma({ ip, comunidade: txt(b.comunidade, 64).trim() });
    await audit({ acao: 'suprimentos_teste', ip, ok: r.ok, ipCliente: ipOf(req) });
    // códigos do modelo (pelo que está no formulário ou pelo que a impressora informou)
    if (r.ok) r.modeloCod = codsDoModelo(await catalogoCodigos(), modeloDoSelb({ marca: txt(b.marca, 80).trim(), modelo: txt(b.modelo, 120).trim() }, r));
    return json(res, 200, r);
  }
  if (acao === 'ler') {
    if (req.method !== 'POST') { req.resume(); return json(res, 405, { erro: 'Método não permitido.' }); }
    let b = {}; try { b = await readJsonBody(req); } catch { /* sem corpo = todas */ }
    await rodadaSuprimentos({ selb: txt(b.selb, 40).trim(), forcar: true });
  } else if (acao === 'cadastro') {
    // dados do equipamento lidos pela rede (marca, modelo, série, tipo, cores, tinta/toner) que diferem do cadastro
    const sugestoes = [];
    for (const c of (await lerSelbsCad()).selbs) {
      const r = supr.selbs[chaveSelbRec(c.selb)];
      const eq = r && r.ok ? (r.equipamento || snmp.equipamentoDe(r)) : null;
      if (!eq) continue;
      const dif = {};
      for (const k of ['marca', 'modelo', 'serie']) if (eq[k] && normRec(eq[k]) !== normRec(c[k])) dif[k] = eq[k];
      // tipo: o nome do modelo só indica multifuncional com segurança; não rebaixa nem mexe em scanner
      if (eq.tipo && (eq.tipo === 'multifuncional' ? c.tipo === 'impressora' : !c.modelo && c.tipo !== eq.tipo && c.tipo !== 'scanner')) dif.tipo = eq.tipo;
      if (eq.cor && eq.cor !== c.cor) dif.cor = eq.cor;
      const ordem = a => ['preto', 'azul', 'magenta', 'amarelo'].filter(x => (a || []).includes(x)).join();
      if (eq.cores && ordem(eq.cores) !== ordem(c.cores)) dif.cores = eq.cores;
      if (eq.suprimento && eq.suprimento !== c.suprimento) dif.suprimento = eq.suprimento;
      if (Object.keys(dif).length) sugestoes.push({ selb: c.selb, lidoEm: r.lidoEm, modeloLido: r.modelo, dif });
    }
    return json(res, 200, { sugestoes });
  } else if (acao === 'trocas') {
    if (req.method !== 'GET') { req.resume(); return json(res, 405, { erro: 'Método não permitido.' }); }
    const dias = Math.max(1, Math.min(3650, +url.searchParams.get('dias') || 90));
    // período: últimos N dias, ou de/até (AAAA-MM-DD, dias inteiros no horário do servidor)
    const dataQ = k => { const v = String(url.searchParams.get(k) || ''); return /^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(Date.parse(v)) ? v : ''; };
    const de = dataQ('de'), ate = dataQ('ate');
    const desde = de ? new Date(de + 'T00:00:00').getTime() : Date.now() - dias * 86400000;
    const fim = ate ? new Date(ate + 'T23:59:59.999').getTime() : Infinity;
    const selb = txt(url.searchParams.get('selb'), 40).trim();
    // relatório: várias impressoras (selbs=A,B,C) e só as trocas antecipadas (antecipadas=1)
    const lista = new Set(String(url.searchParams.get('selbs') || '').split(',').map(x => chaveSelbRec(txt(x, 40))).filter(Boolean).slice(0, 1000));
    const soAnt = url.searchParams.get('antecipadas') === '1';
    // código e local atuais para as trocas antigas que não tinham (achadas no histórico)
    const cat = await catalogoCodigos(), cads = new Map((await lerSelbsCad()).selbs.map(c => [chaveSelbRec(c.selb), c]));
    const locs = await ultimosLocais(), principal = principalDe((await lerLocais()).locais);
    const trocas = ((await lerTrocas()) || []).filter(t => { const q = Date.parse(t.t); return q >= desde && q <= fim && (!selb || chaveSelbRec(t.selb) === chaveSelbRec(selb))
      && (!lista.size || lista.has(chaveSelbRec(t.selb))) && (!soAnt || ehAntecipada(t)); }).reverse().map(t => {
      const c = cads.get(chaveSelbRec(t.selb)), local = t.local || ((locs.get(chaveSelbRec(t.selb)) || {}).local || '');
      return { ...t, antecipada: ehAntecipada(t), codigo: t.codigo || (c ? { ...codsDoModelo(cat, modeloDoSelb(c, supr.selbs[chaveSelbRec(t.selb)])), ...RecebOCR.codigosObs(c.obs, c.cor === 'pb') }[t.item] || '' : ''),
        local, localPrincipal: principal(local), modelo: t.modelo || (c ? [c.marca, c.modelo].filter(Boolean).join(' ') : '') };
    });
    if (url.searchParams.get('formato') === 'csv') {
      // planilha (Excel em português: ; e BOM UTF-8)
      const NOMES = { preto: 'Preto', azul: 'Azul (ciano)', magenta: 'Magenta', amarelo: 'Amarelo', caixa: 'Caixa de manutenção' };
      const cel = v => { const x = String(v ?? ''); return /[;"\r\n]/.test(x) || /^[=+\-@]/.test(x) ? '"' + (/^[=+\-@]/.test(x) ? "'" : '') + x.replace(/"/g, '""') + '"' : x; };
      const dt = iso => { const d = new Date(iso), p = n => String(n).padStart(2, '0'); return [`${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()}`, `${p(d.getHours())}:${p(d.getMinutes())}`]; };
      const linhas = [['Data', 'Hora', 'SELB', 'Modelo', 'Local principal', 'Local', 'Item', 'Código', 'Nível antes (%)', 'Nível depois (%)', 'Antecipada'].join(';'),
        ...trocas.map(t => [...dt(t.t), t.selb, t.modelo, t.localPrincipal, t.local, NOMES[t.item] || t.item, t.codigo, t.de, t.para, t.antecipada ? 'sim' : 'não'].map(cel).join(';'))];
      const nome = `trocas${soAnt ? '-antecipadas' : ''}-${de || new Date(desde).toISOString().slice(0, 10)}-a-${ate || new Date().toISOString().slice(0, 10)}.csv`;
      res.writeHead(200, { ...SEC, 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${nome}"`, 'Cache-Control': 'no-store' });
      return res.end('\ufeff' + linhas.join('\r\n') + '\r\n');
    }
    return json(res, 200, { dias, de, ate, maxDias: SUPR_DIAS, trocas, limiteAntecipada: TROCA_ALERTA_PCT });
  } else if (acao === 'codigos') {
    if (req.method === 'PUT') {
      // grava os códigos digitados de um modelo ({chave, nome, codigos: {item: código}}); vazio = volta ao aprendido
      let b; try { b = await readJsonBody(req, 20000); } catch { return json(res, 400, { erro: 'Dados inválidos.' }); }
      const chave = normRec(txt(b.chave, 200));
      if (!chave) return json(res, 400, { erro: 'Modelo inválido.' });
      const limpo = v => txt(v, 30).toUpperCase().replace(/[^A-Z0-9 .\-\/]/g, '').trim();
      await withLock('codigos', async () => {
        const db = await lerCodigosManuais(), e = { nome: txt(b.nome, 200).trim() || chave };
        for (const item of ITENS_COD) { const v = limpo(b.codigos && b.codigos[item]); if (v) e[item] = v; }
        if (ITENS_COD.some(k => e[k])) db[chave] = e; else delete db[chave];
        await writeJsonAtomic(CODIGOS_FILE, db);
      });
      await audit({ acao: 'codigos_modelo', modelo: chave, ip: ipOf(req) });
    } else if (req.method !== 'GET') { req.resume(); return json(res, 405, { erro: 'Método não permitido.' }); }
    const cat = await catalogoCodigos();
    return json(res, 200, { modelos: [...cat.values()].sort((a, b) => b.selbs.length - a.selbs.length || a.nome.localeCompare(b.nome)) });
  } else if (acao === 'historico') {
    const selb = txt(url.searchParams.get('selb'), 40).trim(), dias = Math.max(1, Math.min(SUPR_DIAS, +url.searchParams.get('dias') || 90));
    if (!selb) return json(res, 400, { erro: 'Informe o SELB.' });
    const desde = Date.now() - dias * 86400000, pontos = [];
    for (const n of (await fsp.readdir(MON_DIR).catch(() => [])).filter(n => /^suprimentos-\d{4}-\d{2}\.jsonl$/.test(n)).sort()) {
      if (n.slice(12, 19) < new Date(desde).toISOString().slice(0, 7)) continue;
      for (const l of (await fsp.readFile(path.join(MON_DIR, n), 'utf8').catch(() => '')).split('\n')) {
        if (!l) continue;
        try { const o = JSON.parse(l); if (chaveSelbRec(o.s) === chaveSelbRec(selb) && Date.parse(o.t) >= desde) pontos.push({ t: o.t, itens: o.i }); } catch { /* linha incompleta */ }
      }
    }
    return json(res, 200, { selb, dias, pontos });
  } else if (req.method !== 'GET') { req.resume(); return json(res, 405, { erro: 'Método não permitido.' }); }
  // cada leitura leva os códigos do modelo (para quando a impressora não informa)
  const cat = await catalogoCodigos(), cads = new Map((await lerSelbsCad()).selbs.map(c => [chaveSelbRec(c.selb), c]));
  const selbs = Object.fromEntries(Object.entries(supr.selbs).map(([k, r]) => [k, { ...r, modeloCod: codsDoModelo(cat, modeloDoSelb(cads.get(k), r)) }]));
  // situação (baixo/vazio) pelos limites atuais (podem ter mudado depois da leitura)
  for (const r of Object.values(selbs)) if (r.ok && r.itens) r.itens = r.itens.map(i => i.pct != null ? { ...i, estado: snmp.estadoPct(i.pct) } : i);
  json(res, 200, { horas: SUPR_HORAS, rodada: supr.rodada, lendo: !!suprRodando, inicio: CFG.suprInicio, proxima: SUP_AG.proxima, proximaMotivo: SUP_AG.motivo, falha: SUP_AG.falha, limites: { baixo: CFG.limiteBaixo, vazio: CFG.limiteVazio }, selbs });
}
// ---- agenda da leitura automática: a cada SUPR_HORAS; com horário inicial (ex.: 12:00), nos horários 12:00 + n × intervalo
// do dia (no fuso configurado); sem ele, contando da última rodada. Rodada que falha por problema do SERVIDOR (erro
// interno, disco, ou nenhuma impressora respondeu — rede do servidor) é repetida em suprRetentarMin, até suprTentativas vezes.
const SUP_AG = { t: null, tentativa: 0, proxima: null, motivo: '', falha: null };
// diferença entre o relógio do fuso e o UTC, em ms, no instante ms
function deslocFuso(ms, tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
    .formatToParts(ms).filter(x => x.type !== 'literal').map(x => [x.type, +x.value]));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000;
}
// próximo horário "inicio + k × passo" depois de agora (a sequência recomeça no horário inicial de cada dia)
function proximaAncorada(agora, inicio, passo, tz) {
  const [hh, mm] = inicio.split(':').map(Number), off = deslocFuso(agora, tz), parede = new Date(agora + off);
  const base = Date.UTC(parede.getUTCFullYear(), parede.getUTCMonth(), parede.getUTCDate(), hh, mm) - off;
  const doDia = Math.max(1, Math.ceil(86400000 / passo)); // quantas cabem num dia a partir do horário inicial
  for (let dia = -1; dia <= 1; dia++) for (let k = 0; k < doDia; k++) {
    const t = base + dia * 86400000 + k * passo;
    if (t > agora + 1000 && t < base + (dia + 1) * 86400000) return t;
  }
  return base + 86400000;
}
function proximaSupNormal() {
  const passo = SUPR_HORAS * 3600000;
  if (CFG.suprInicio) return Math.max(5000, proximaAncorada(Date.now(), CFG.suprInicio, passo, CFG.fuso) - Date.now());
  return Math.max(60000, (supr.rodada ? Date.parse(supr.rodada) : Date.now()) + passo - Date.now());
}
function agendarSup(ms, motivo) {
  clearTimeout(SUP_AG.t);
  SUP_AG.proxima = new Date(Date.now() + ms).toISOString(); SUP_AG.motivo = motivo;
  SUP_AG.t = setTimeout(() => quem.exit(rodarSupAgendada), ms); SUP_AG.t.unref();
}
async function rodarSupAgendada() {
  if (quem.getStore()) return quem.exit(() => rodarSupAgendada()); // tarefa automática: não leva o usuário do pedido que a disparou
  let falha = null, r = null;
  try { r = await rodadaSuprimentos(); } catch (e) { falha = 'erro no servidor: ' + e.message; }
  if (!falha && r && r.erro) falha = 'erro no servidor ao ' + r.erro;
  if (!falha && r && r.tentadas >= 2 && r.lidas === 0) falha = `nenhuma das ${r.tentadas} impressoras respondeu — provável problema de rede do servidor`;
  if (falha) {
    SUP_AG.falha = { erro: falha, quando: new Date().toISOString(), tentativa: SUP_AG.tentativa + 1, de: CFG.suprTentativas + 1 };
    console.error('suprimentos: rodada falhou:', falha);
    await audit({ acao: 'suprimentos_rodada_falhou', erro: falha, tentativa: SUP_AG.tentativa + 1 });
    if (SUP_AG.tentativa < CFG.suprTentativas) { SUP_AG.tentativa++; return agendarSup(CFG.suprRetentarMin * 60000, 'nova tentativa'); }
  } else SUP_AG.falha = null;
  SUP_AG.tentativa = 0;
  agendarSup(proximaSupNormal(), 'normal');
}
// mudou intervalo/horário: recalcula (se não estiver no meio das novas tentativas)
const reagendarSup = () => { if (!SUP_AG.tentativa) agendarSup(proximaSupNormal(), 'normal'); };
// ao subir: leitura em 2 min se a última está velha (ou nunca houve); senão, no próximo horário
agendarSup(!supr.rodada || Date.now() - Date.parse(supr.rodada) > SUPR_HORAS * 3600000 ? 120000 : proximaSupNormal(), 'normal');
setTimeout(() => limparHistoricoSuprimentos().catch(() => {}), 90000).unref();
setInterval(() => limparHistoricoSuprimentos().catch(() => {}), 86400000).unref();

// ------------------------------------------------------------------ OCR no servidor (repasse ao diag-ocr)
async function ocrRoute(req, res, url, acao) {
  if (!canRead(req, url)) { req.resume(); return json(res, 401, { erro: 'Token de leitura necessário.' }); }
  if (!OCR_URL) { req.resume(); return json(res, acao === 'saude' ? 200 : 503, { estado: 'desativado', erro: 'OCR do servidor não configurado (OCR_URL).' }); }
  try {
    if (acao === 'saude') {
      const r = await fetch(OCR_URL + '/saude', { signal: AbortSignal.timeout(4000) });
      return json(res, 200, await r.json());
    }
    if (req.method !== 'POST') { req.resume(); return json(res, 405, { erro: 'Método não permitido.' }); }
    const corpo = await lerCorpo(req, 20 * 1048576);
    const r = await fetch(OCR_URL + '/ocr', { method: 'POST', body: corpo, headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(300000) });
    return json(res, r.status, await r.json());
  } catch (e) {
    return json(res, acao === 'saude' ? 200 : 502, { estado: 'indisponivel', erro: 'Serviço de OCR indisponível.', detalhe: String(e.message || e).slice(0, 200) });
  }
}

// ------------------------------------------------------------------ modo treinamento (aprender com as correções)
// Cada célula conferida (Local/SELB/Data: o que o OCR leu, o texto final e, se houver, o recorte da imagem)
// vira um exemplo. Daí saem as estatísticas de acerto e as "regras": leituras que já foram corrigidas
// antes são corrigidas sozinhas. CPF e nome nunca entram (não são lidos).
const TDIR = path.join(DATA, 'treino');
fs.mkdirSync(path.join(TDIR, 'img'), { recursive: true });
const TEX = path.join(TDIR, 'exemplos.json'), TCFG = path.join(TDIR, 'config.json');
const CAMPOS_TREINO = ['local', 'selb', 'data'];
const lerJson = async (f, padrao) => { try { return JSON.parse(await fsp.readFile(f, 'utf8')); } catch { return padrao; } };
const normTreino = (campo, v) => campo === 'selb' ? chaveSelbRec(v) : normRec(v);
function semanaIso(d) {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const dia = t.getUTCDay() || 7; t.setUTCDate(t.getUTCDate() + 4 - dia);
  const ini = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  return `${t.getUTCFullYear()}-S${String(Math.ceil(((t - ini) / 86400000 + 1) / 7)).padStart(2, '0')}`;
}
function resumoTreino(ex, cfg) {
  const lista = Object.values(ex);
  const porCampo = {}, porMotor = {}, porSemana = {}, grupos = new Map();
  for (const e of lista) {
    const certo = normTreino(e.campo, e.lido) === normTreino(e.campo, e.final);
    for (const [obj, k] of [[porCampo, e.campo], [porMotor, e.motor || '?'], [porSemana, semanaIso(new Date(e.quando))]]) {
      const o = obj[k] || (obj[k] = { n: 0, certos: 0 }); o.n++; if (certo) o.certos++;
    }
    if (e.ignorado || !e.lido) continue;
    const g = e.campo + '|' + normTreino(e.campo, e.lido);
    const G = grupos.get(g) || { campo: e.campo, lido: e.lido, total: 0, finais: new Map() };
    G.total++; G.finais.set(e.final, (G.finais.get(e.final) || 0) + 1); grupos.set(g, G);
  }
  // regra: a mesma leitura foi corrigida para o mesmo texto na maioria (60%+) das vezes
  const regras = [];
  for (const G of grupos.values()) {
    const [final, n] = [...G.finais.entries()].sort((a, b) => b[1] - a[1])[0];
    if (normTreino(G.campo, final) === normTreino(G.campo, G.lido) || n / G.total < 0.6) continue;
    regras.push({ campo: G.campo, lido: G.lido, final, n, total: G.total });
  }
  regras.sort((a, b) => b.n - a.n);
  const memoria = {};
  for (const r of regras) (memoria[r.campo] = memoria[r.campo] || {})[normTreino(r.campo, r.lido)] = { final: r.final, n: r.n };
  return {
    ativo: cfg.ativo !== false, total: lista.length, comImagem: lista.filter(e => e.img).length,
    porCampo, porMotor, porSemana: Object.entries(porSemana).sort().map(([semana, v]) => ({ semana, ...v })).slice(-26),
    regras: regras.slice(0, 500), memoria,
  };
}
async function treinoRoute(req, res, url, acao) {
  if (!canRead(req, url)) { req.resume(); return json(res, 401, { erro: 'Token de leitura necessário.' }); }
  const ip = ipOf(req);
  const cfg = await lerJson(TCFG, { ativo: true });
  if (!acao && req.method === 'GET') return json(res, 200, resumoTreino(await lerJson(TEX, {}), cfg));
  if (acao === 'config' && req.method === 'PUT') {
    let b; try { b = await readJsonBody(req); } catch { return json(res, 400, { erro: 'Dados inválidos.' }); }
    await writeJsonAtomic(TCFG, { ...cfg, ativo: !!b.ativo });
    await audit({ acao: 'treino_config', ativo: !!b.ativo, ip });
    return json(res, 200, { ativo: !!b.ativo });
  }
  if (acao === 'exemplos' && req.method === 'POST') {
    let b; try { b = await readJsonBody(req, 8 * 1048576); } catch { return json(res, 400, { erro: 'Dados inválidos.' }); }
    if (cfg.ativo === false) return json(res, 200, { gravados: 0, ignorado: 'modo treinamento desligado' });
    const novos = (Array.isArray(b.exemplos) ? b.exemplos : []).slice(0, 500);
    const gravados = await withLock('treino', async () => {
      const ex = await lerJson(TEX, {});
      let n = 0;
      for (const e of novos) {
        const campo = CAMPOS_TREINO.includes(e && e.campo) ? e.campo : '';
        const chave = txt(e && e.chave, 80).replace(/[^\w:~-]/g, '');
        if (!campo || !chave) continue;
        const atual = ex[chave] || {};
        const reg = {
          chave, campo, lido: txt(e.lido, 300).trim(), final: txt(e.final, 300).trim(), motor: txt(e.motor, 20),
          conf: Math.max(0, Math.min(100, +e.conf || 0)), quando: new Date().toISOString(), img: atual.img || '',
        };
        // recorte da célula (PNG/JPEG pequeno, em base64): guardado para estatística e exportação
        const m = typeof e.img === 'string' && e.img.match(/^data:image\/(png|jpeg);base64,([A-Za-z0-9+/=]+)$/);
        if (m && m[2].length < 400000) {
          const buf = Buffer.from(m[2], 'base64');
          const nome = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 20) + (m[1] === 'png' ? '.png' : '.jpg');
          await fsp.writeFile(path.join(TDIR, 'img', nome), buf);
          reg.img = nome;
        }
        ex[chave] = reg; n++;
      }
      if (n) await writeJsonAtomic(TEX, ex);
      return n;
    });
    return json(res, 200, { gravados });
  }
  if (acao === 'esquecer' && req.method === 'POST') {
    let b; try { b = await readJsonBody(req); } catch { return json(res, 400, { erro: 'Dados inválidos.' }); }
    const campo = CAMPOS_TREINO.includes(b.campo) ? b.campo : '', alvo = normTreino(campo, txt(b.lido, 300));
    if (!campo || !alvo) return json(res, 400, { erro: 'Informe o campo e a leitura.' });
    const n = await withLock('treino', async () => {
      const ex = await lerJson(TEX, {}); let c = 0;
      for (const e of Object.values(ex)) if (e.campo === campo && normTreino(campo, e.lido) === alvo && !e.ignorado) { e.ignorado = true; c++; }
      if (c) await writeJsonAtomic(TEX, ex);
      return c;
    });
    await audit({ acao: 'treino_regra_esquecida', campo, lido: txt(b.lido, 300), exemplos: n, ip });
    return json(res, 200, { exemplos: n });
  }
  if (acao === 'exportar.zip' && req.method === 'GET') {
    // conjunto de dados (imagens + rótulos) para treinar um modelo no futuro
    const ex = Object.values(await lerJson(TEX, {})).filter(e => e.img && e.final);
    const arquivos = [], linhas = ['arquivo\tcampo\ttexto\tlido_pelo_ocr\tmotor'];
    for (const e of ex) {
      const buf = await fsp.readFile(path.join(TDIR, 'img', e.img)).catch(() => null);
      if (!buf) continue;
      arquivos.push({ nome: 'imagens/' + e.img, dados: buf });
      linhas.push([e.img, e.campo, e.final, e.lido, e.motor].map(v => String(v).replace(/[\t\r\n]/g, ' ')).join('\t'));
    }
    arquivos.push({ nome: 'rotulos.tsv', dados: Buffer.from(linhas.join('\n') + '\n', 'utf8') });
    const zip = criarZip(arquivos);
    await audit({ acao: 'treino_exportado', exemplos: arquivos.length - 1, ip });
    res.writeHead(200, { ...SEC, 'Content-Type': 'application/zip', 'Content-Length': zip.length, 'Cache-Control': 'no-store',
      'Content-Disposition': `attachment; filename="treino-ocr-${new Date().toISOString().slice(0, 10)}.zip"` });
    return res.end(zip);
  }
  if (!acao && req.method === 'DELETE') {
    // apaga os exemplos (o arquivo fica como .removido, para auditoria)
    await withLock('treino', async () => { await fsp.rename(TEX, TEX + '.' + Date.now() + '.removido').catch(() => {}); });
    await audit({ acao: 'treino_apagado', ip });
    return json(res, 200, { ok: true });
  }
  req.resume(); json(res, 405, { erro: 'Método não permitido.' });
}

// ------------------------------------------------------------------ modelos de laudo
const MDIR = path.join(DATA, 'modelos');
fs.mkdirSync(MDIR, { recursive: true });
const MID_RE = /^[a-z0-9_-]{2,40}$/;
const SECOES = ['identificacao', 'solicitacao', 'diagnostico', 'testes', 'coleta', 'achados', 'analise', 'servicos', 'pecas', 'conclusao', 'recomendacoes', 'observacoes', 'anexos'];
const SECOES_CAMPO = ['identificacao', 'solicitacao', 'diagnostico', 'servicos', 'conclusao'];
const TIPOS_CAMPO = ['texto', 'textarea', 'data', 'selecao'];
const TEXTOS_MODELO = ['problema', 'diagnostico', 'solucao', 'justificativa', 'recomendacoes', 'observacoes'];

const TESTES_BASE = ['Inicialização (POST / BIOS)', 'Fonte de alimentação', 'Memória RAM', 'Armazenamento (SMART / leitura)', 'Temperatura e ventilação', 'Vídeo / monitor', 'Rede', 'Periféricos (teclado, mouse, USB)', 'Sistema operacional'];
const sec = (on, titulo) => ({ on, titulo });
const SECOES_BASE = () => ({
  identificacao: sec(true, 'Identificação do equipamento'), solicitacao: sec(true, 'Solicitação'),
  diagnostico: sec(true, 'Diagnóstico'), testes: sec(true, 'Testes realizados'), coleta: sec(true, 'Dados coletados automaticamente'),
  achados: sec(true, 'Achados automáticos'), analise: sec(true, 'Análise técnica'),
  servicos: sec(true, 'Serviços executados'), pecas: sec(true, 'Peças'),
  conclusao: sec(true, 'Conclusão'), recomendacoes: sec(true, 'Recomendações'),
  observacoes: sec(true, 'Observações'), anexos: sec(true, 'Anexos'),
});
const MODELOS_PADRAO = [
  {
    id: 'completo', ordem: 1, nome: 'Laudo técnico completo', descricao: 'Diagnóstico completo com testes, dados da coleta, serviços, peças e conclusão.',
    titulo: 'Laudo Técnico', subtitulo: 'Manutenção de equipamento de informática', rotuloNumero: 'Laudo nº',
    secoes: SECOES_BASE(), testes: TESTES_BASE,
    conclusoes: ['reparado', 'aguardando_peca', 'garantia', 'sem_defeito', 'antieconomico', 'baixa'], conclusaoPadrao: '',
    textos: {}, camposExtras: [], encaminhamento: '', assinaturasExtras: [],
  },
  {
    id: 'baixa', ordem: 2, nome: 'Laudo de baixa patrimonial', descricao: 'Fundamenta a inservibilidade ou o reparo antieconômico para baixa do bem.',
    titulo: 'Laudo Técnico de Inservibilidade', subtitulo: 'Subsídio para baixa patrimonial de equipamento de informática', rotuloNumero: 'Laudo nº',
    secoes: { ...SECOES_BASE(), servicos: sec(false, 'Serviços executados'), pecas: sec(true, 'Componentes com defeito'), conclusao: sec(true, 'Parecer técnico') },
    testes: TESTES_BASE,
    conclusoes: ['antieconomico', 'baixa'], conclusaoPadrao: 'baixa',
    textos: {
      justificativa: 'O equipamento de patrimônio nº {patrimonio} apresenta defeito(s) cujo reparo é tecnicamente inviável ou economicamente desvantajoso em relação ao valor de um equipamento equivalente novo, considerando a idade, a obsolescência e a disponibilidade de peças.',
    },
    camposExtras: [
      { id: 'conservacao', rotulo: 'Estado de conservação', tipo: 'selecao', opcoes: ['Bom', 'Regular', 'Ruim', 'Sucata'], secao: 'conclusao', obrigatorio: true },
      { id: 'destinacao', rotulo: 'Destinação sugerida', tipo: 'selecao', opcoes: ['Reaproveitamento de peças', 'Leilão', 'Doação', 'Descarte ambientalmente adequado'], secao: 'conclusao', obrigatorio: true },
      { id: 'aquisicao', rotulo: 'Ano de aquisição (aprox.)', tipo: 'texto', opcoes: [], secao: 'identificacao', obrigatorio: false },
    ],
    encaminhamento: 'Encaminha-se ao Setor de Patrimônio para as providências de baixa do bem, conforme as normas internas aplicáveis.',
    assinaturasExtras: ['Responsável pelo setor de origem'],
  },
  {
    id: 'garantia', ordem: 3, nome: 'Encaminhamento para garantia / assistência', descricao: 'Registra o defeito e os dados da compra para acionar a garantia ou a assistência técnica.',
    titulo: 'Laudo Técnico para Garantia', subtitulo: 'Encaminhamento de equipamento à assistência técnica', rotuloNumero: 'Laudo nº',
    secoes: { ...SECOES_BASE(), servicos: sec(false, 'Serviços executados'), pecas: sec(true, 'Componentes com defeito'), recomendacoes: sec(false, 'Recomendações') },
    testes: TESTES_BASE,
    conclusoes: ['garantia'], conclusaoPadrao: 'garantia',
    textos: { justificativa: 'Defeito constatado em equipamento dentro do prazo de garantia. Não foram realizadas intervenções que comprometam a garantia do fabricante.' },
    camposExtras: [
      { id: 'fornecedor', rotulo: 'Fornecedor / assistência técnica', tipo: 'texto', opcoes: [], secao: 'identificacao', obrigatorio: true },
      { id: 'notafiscal', rotulo: 'Nota fiscal nº', tipo: 'texto', opcoes: [], secao: 'identificacao', obrigatorio: false },
      { id: 'datacompra', rotulo: 'Data da compra', tipo: 'data', opcoes: [], secao: 'identificacao', obrigatorio: false },
      { id: 'garantiaate', rotulo: 'Garantia válida até', tipo: 'data', opcoes: [], secao: 'identificacao', obrigatorio: false },
      { id: 'protocolo', rotulo: 'Protocolo de atendimento do fornecedor', tipo: 'texto', opcoes: [], secao: 'conclusao', obrigatorio: false },
    ],
    encaminhamento: 'Solicita-se o acionamento da garantia junto ao fornecedor indicado.',
    assinaturasExtras: [],
  },
  {
    id: 'atendimento', ordem: 4, nome: 'Registro de atendimento', descricao: 'Versão curta para atendimentos do dia a dia: problema, o que foi feito e situação final.',
    titulo: 'Registro de Atendimento Técnico', subtitulo: 'Suporte e manutenção de informática', rotuloNumero: 'Atendimento nº',
    secoes: { ...SECOES_BASE(), testes: sec(false, 'Testes realizados'), coleta: sec(false, 'Dados coletados automaticamente'), achados: sec(false, 'Achados automáticos'), analise: sec(true, 'Diagnóstico'), diagnostico: sec(false, 'Diagnóstico'), pecas: sec(false, 'Peças'), recomendacoes: sec(false, 'Recomendações'), conclusao: sec(true, 'Situação final') },
    testes: [],
    conclusoes: ['reparado', 'sem_defeito', 'aguardando_peca'], conclusaoPadrao: 'reparado',
    textos: {}, camposExtras: [], encaminhamento: '', assinaturasExtras: ['Usuário / solicitante (ciência)'],
  },
  {
    id: 'pecas', ordem: 5, nome: 'Requisição de peças', descricao: 'Justifica tecnicamente a aquisição de peças ou componentes.',
    titulo: 'Laudo Técnico para Aquisição de Peças', subtitulo: 'Manutenção de equipamento de informática', rotuloNumero: 'Laudo nº',
    secoes: { ...SECOES_BASE(), servicos: sec(false, 'Serviços executados'), pecas: sec(true, 'Peças necessárias'), recomendacoes: sec(false, 'Recomendações') },
    testes: TESTES_BASE,
    conclusoes: ['aguardando_peca'], conclusaoPadrao: 'aguardando_peca',
    textos: { justificativa: 'A substituição das peças relacionadas restabelece o funcionamento do equipamento de patrimônio nº {patrimonio}, sendo o reparo tecnicamente viável e economicamente vantajoso.' },
    camposExtras: [
      { id: 'estimativa', rotulo: 'Estimativa de custo', tipo: 'texto', opcoes: [], secao: 'conclusao', obrigatorio: false },
      { id: 'urgencia', rotulo: 'Urgência', tipo: 'selecao', opcoes: ['Baixa', 'Média', 'Alta – serviço parado'], secao: 'conclusao', obrigatorio: true },
    ],
    encaminhamento: 'Solicita-se a aquisição das peças relacionadas acima.',
    assinaturasExtras: ['Chefia do setor de TI'],
  },
];

function sanitizeModelo(b, base = {}) {
  b = b && typeof b === 'object' ? b : {};
  const sb = b.secoes || {};
  const secoes = {};
  for (const k of SECOES) {
    const s = sb[k] || (base.secoes || {})[k] || {};
    secoes[k] = { on: s.on !== false, titulo: txt(s.titulo, 80) || (SECOES_BASE()[k] || {}).titulo || k };
  }
  const conclusoes = (Array.isArray(b.conclusoes) ? b.conclusoes : []).filter(c => CONCLUSOES.includes(c) && c).filter((c, i, a) => a.indexOf(c) === i);
  if (!conclusoes.length) conclusoes.push(...CONCLUSOES.filter(Boolean));
  const textos = {};
  for (const k of TEXTOS_MODELO) textos[k] = txt((b.textos || {})[k], 4000);
  const ids = new Set();
  const camposExtras = (Array.isArray(b.camposExtras) ? b.camposExtras : []).slice(0, 20).map((c, i) => {
    let id = String((c && c.id) || '').toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 30) || 'campo' + (i + 1);
    while (ids.has(id)) id += '_';
    ids.add(id);
    return {
      id, rotulo: txt(c && c.rotulo, 80) || 'Campo', tipo: pick(c && c.tipo, TIPOS_CAMPO),
      opcoes: (Array.isArray(c && c.opcoes) ? c.opcoes : []).map(o => txt(o, 80)).filter(Boolean).slice(0, 20),
      secao: pick(c && c.secao, SECOES_CAMPO), obrigatorio: !!(c && c.obrigatorio),
    };
  });
  return {
    nome: txt(b.nome, 80) || 'Modelo sem nome', descricao: txt(b.descricao, 200),
    titulo: txt(b.titulo, 80) || 'Laudo Técnico', subtitulo: txt(b.subtitulo, 120), rotuloNumero: txt(b.rotuloNumero, 30) || 'Laudo nº',
    secoes, testes: (Array.isArray(b.testes) ? b.testes : []).map(t => txt(t, 120)).filter(Boolean).slice(0, 30),
    conclusoes, conclusaoPadrao: conclusoes.includes(b.conclusaoPadrao) ? b.conclusaoPadrao : '',
    textos, camposExtras, encaminhamento: txt(b.encaminhamento, 2000),
    assinaturasExtras: (Array.isArray(b.assinaturasExtras) ? b.assinaturasExtras : []).map(t => txt(t, 80)).filter(Boolean).slice(0, 4),
    ativo: b.ativo !== false, ordem: Math.max(0, Math.min(9999, parseInt(b.ordem, 10) || 100)),
  };
}

async function seedModelos() {
  for (const m of MODELOS_PADRAO) {
    const f = path.join(MDIR, m.id + '.json');
    if (!fs.existsSync(f)) await writeJsonAtomic(f, { id: m.id, padrao: true, ...sanitizeModelo(m), criadoEm: new Date().toISOString() });
  }
}
async function listModelos() {
  const out = [];
  for (const n of await fsp.readdir(MDIR)) {
    if (!n.endsWith('.json') || !MID_RE.test(n.slice(0, -5))) continue;
    try { out.push(JSON.parse(await fsp.readFile(path.join(MDIR, n), 'utf8'))); } catch { /* ignora */ }
  }
  return out.sort((a, b) => (a.ordem - b.ordem) || a.nome.localeCompare(b.nome));
}

async function modeloRoute(req, res, url, id, acao) {
  if (!canRead(req, url)) { req.resume(); return json(res, 401, { erro: 'Token de leitura necessário.' }); }
  const ip = ipOf(req);
  if (!id) {
    if (req.method === 'GET') return json(res, 200, await listModelos());
    if (req.method === 'POST') {
      let body;
      try { body = await readJsonBody(req, 200000); } catch { return json(res, 400, { erro: 'Dados inválidos.' }); }
      const nid = 'm' + crypto.randomBytes(4).toString('hex');
      const m = { id: nid, padrao: false, ...sanitizeModelo(body), criadoEm: new Date().toISOString() };
      await writeJsonAtomic(path.join(MDIR, nid + '.json'), m);
      await audit({ acao: 'modelo_criado', modelo: nid, nome: m.nome, ip });
      return json(res, 201, m);
    }
    return json(res, 405, { erro: 'Método não permitido.' });
  }
  if (!MID_RE.test(id)) { req.resume(); return json(res, 400, { erro: 'id de modelo inválido' }); }
  const file = path.join(MDIR, id + '.json');
  const atual = JSON.parse(await fsp.readFile(file, 'utf8').catch(() => 'null'));
  if (!atual) { req.resume(); return json(res, 404, { erro: 'Modelo não encontrado.' }); }
  if (acao === 'restaurar' && req.method === 'POST') {
    const orig = MODELOS_PADRAO.find(m => m.id === id);
    if (!orig) return json(res, 400, { erro: 'Só modelos padrão podem ser restaurados.' });
    const m = { id, padrao: true, ...sanitizeModelo(orig), criadoEm: atual.criadoEm, atualizadoEm: new Date().toISOString() };
    await writeJsonAtomic(file, m);
    await audit({ acao: 'modelo_restaurado', modelo: id, ip });
    return json(res, 200, m);
  }
  if (acao) return json(res, 404, { erro: 'Rota não encontrada.' });
  if (req.method === 'GET') return json(res, 200, atual);
  if (req.method === 'PUT') {
    let body;
    try { body = await readJsonBody(req, 200000); } catch { return json(res, 400, { erro: 'Dados inválidos.' }); }
    const m = { id, padrao: !!atual.padrao, ...sanitizeModelo(body, atual), criadoEm: atual.criadoEm, atualizadoEm: new Date().toISOString() };
    await writeJsonAtomic(file, m);
    await audit({ acao: 'modelo_atualizado', modelo: id, ip });
    return json(res, 200, m);
  }
  if (req.method === 'DELETE') {
    if (atual.padrao) return json(res, 400, { erro: 'Modelos padrão não podem ser excluídos. Desative ou restaure.' });
    await fsp.rename(file, file + '.removido');
    await audit({ acao: 'modelo_removido', modelo: id, nome: atual.nome, ip });
    return json(res, 200, { ok: true });
  }
  json(res, 405, { erro: 'Método não permitido.' });
}

// ------------------------------------------------------------------ assinatura de laudos
// DER minimo para ler a assinatura CMS (PKCS#7) embutida no PDF
function derNode(buf, off) {
  const tag = buf[off];
  let len = buf[off + 1], hdr = 2;
  if (len & 0x80) { const n = len & 0x7f; len = 0; for (let i = 0; i < n; i++) len = len * 256 + buf[off + 2 + i]; hdr = 2 + n; }
  return { tag, off, hdr, len, start: off + hdr, end: off + hdr + len };
}
function derChildren(buf, node) {
  const out = []; let p = node.start;
  while (p < node.end) { const c = derNode(buf, p); out.push(c); p = c.end; }
  return out;
}
function derOid(buf, node) {
  const b = buf.slice(node.start, node.end); const parts = [Math.floor(b[0] / 40), b[0] % 40]; let v = 0;
  for (let i = 1; i < b.length; i++) { v = v * 128 + (b[i] & 0x7f); if (!(b[i] & 0x80)) { parts.push(v); v = 0; } }
  return parts.join('.');
}
const HASH_OID = { '2.16.840.1.101.3.4.2.1': 'sha256', '2.16.840.1.101.3.4.2.2': 'sha384', '2.16.840.1.101.3.4.2.3': 'sha512', '1.3.14.3.2.26': 'sha1' };

function lerCms(der) {
  const ci = derNode(der, 0);
  const [, ctx0] = derChildren(der, ci);
  const sd = derChildren(der, ctx0)[0];
  const ch = derChildren(der, sd);
  const certs = [], signers = [];
  for (const c of ch) {
    if (c.tag === 0xa0) for (const cc of derChildren(der, c)) certs.push(der.slice(cc.off, cc.end));
  }
  const sis = ch[ch.length - 1];
  for (const si of derChildren(der, sis)) {
    const f = derChildren(der, si);
    let i = 1;
    const sid = f[i++];
    let serial = null;
    if (sid.tag === 0x30) { const s = derChildren(der, sid); serial = der.slice(s[1].start, s[1].end).toString('hex').replace(/^(00)+/, '').toUpperCase(); }
    const digAlg = derOid(der, derChildren(der, f[i++])[0]);
    let attrs = null, md = null, signingTime = null;
    if (f[i].tag === 0xa0) {
      attrs = f[i++];
      for (const a of derChildren(der, attrs)) {
        const [oid, set] = derChildren(der, a);
        const o = derOid(der, oid);
        const v = derChildren(der, set)[0];
        if (o === '1.2.840.113549.1.9.4') md = der.slice(v.start, v.end);
        if (o === '1.2.840.113549.1.9.5') signingTime = der.slice(v.start, v.end).toString('latin1');
      }
    }
    const sigAlg = derOid(der, derChildren(der, f[i++])[0]);
    const sigv = f[i++];
    const signedAttrs = attrs ? Buffer.concat([Buffer.from([0x31]), der.slice(attrs.off + 1, attrs.end)]) : null;
    signers.push({ serial, digAlg, md, signedAttrs, sigAlg, signature: der.slice(sigv.start, sigv.end), signingTime });
  }
  return { certs, signers };
}

function cpfDoCertificado(raw, cn) {
  // ICP-Brasil: SAN otherName 2.16.76.1.3.1 = nascimento(8) + CPF(11) + ...
  const oid = Buffer.from([0x06, 0x05, 0x60, 0x4c, 0x01, 0x03, 0x01]);
  const i = raw.indexOf(oid);
  if (i >= 0) {
    const s = raw.slice(i + oid.length, i + oid.length + 60).toString('latin1');
    const m = s.match(/\d{19}/);
    if (m) return m[0].slice(8, 19);
  }
  const m = String(cn || '').match(/:(\d{11})$/);
  return m ? m[1] : '';
}
const mascaraCpf = c => (c && c.length === 11 ? `***.${c.slice(3, 6)}.${c.slice(6, 9)}-**` : '');
const cnDe = dn => { const m = String(dn || '').match(/CN=([^\n]+)/); return m ? m[1].trim() : String(dn || ''); };

function verificarPdf(buf) {
  const s = buf.toString('latin1');
  const re = /\/ByteRange\s*\[\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s*\]/g;
  const out = [];
  let m;
  while ((m = re.exec(s))) {
    const [a, b, c, d] = m.slice(1).map(Number);
    const r = { byteRange: [a, b, c, d], cobreArquivo: c + d === buf.length, integra: false, assinaturaOk: false };
    try {
      if (a !== 0 || b >= c || c + d > buf.length || s[b] !== '<' || s[c - 1] !== '>') throw new Error('ByteRange inválido');
      let der = Buffer.from(s.slice(b + 1, c - 1), 'hex');
      der = der.slice(0, derNode(der, 0).end);
      const cms = lerCms(der);
      const sg = cms.signers[0];
      const alg = HASH_OID[sg.digAlg];
      if (!alg) throw new Error('Algoritmo de resumo não suportado: ' + sg.digAlg);
      const dados = Buffer.concat([buf.slice(a, a + b), buf.slice(c, c + d)]);
      const resumo = crypto.createHash(alg).update(dados).digest();
      const certs = cms.certs.map(x => new crypto.X509Certificate(x));
      const cert = certs.find(x => x.serialNumber.replace(/^0+/, '').toUpperCase() === sg.serial) || certs[0];
      r.integra = sg.md ? resumo.equals(sg.md) : false;
      const assinado = sg.signedAttrs || dados;
      r.assinaturaOk = crypto.verify(alg, assinado, cert.publicKey, sg.signature);
      const cn = cnDe(cert.subject);
      const cpf = cpfDoCertificado(cert.raw, cn);
      r.nome = cn.split(':')[0];
      r.cpf = mascaraCpf(cpf);
      r.emissor = cnDe(cert.issuer);
      r.serial = cert.serialNumber;
      r.validade = [cert.validFrom, cert.validTo];
      r.certValido = new Date(cert.validFrom) <= new Date() && new Date() <= new Date(cert.validTo);
      r.algoritmo = alg;
      const mm = s.slice(Math.max(0, m.index - 3000), m.index + 3000).match(/\/M\s*\(D:(\d{14})([+\-Z])(\d{2})?'?(\d{2})?/);
      if (mm) {
        const t = mm[1];
        r.data = `${t.slice(0, 4)}-${t.slice(4, 6)}-${t.slice(6, 8)}T${t.slice(8, 10)}:${t.slice(10, 12)}:${t.slice(12, 14)}${mm[2] === 'Z' ? 'Z' : `${mm[2]}${mm[3] || '00'}:${mm[4] || '00'}`}`;
      }
    } catch (e) { r.erro = e.message; }
    out.push(r);
  }
  return out;
}

const tickets = new Map(); // ticket -> { id, revisao, expira }
function limparTickets() { const agora = Date.now(); for (const [k, v] of tickets) if (v.expira < agora) tickets.delete(k); }
async function lerCorpo(req, max) {
  const chunks = []; let n = 0;
  for await (const c of req) { n += c.length; if (n > max) throw new Error('LIMITE'); chunks.push(c); }
  return Buffer.concat(chunks);
}
const laudoFile = id => path.join(LDIR, id + '.json');
async function lerLaudo(id) { return JSON.parse(await fsp.readFile(laudoFile(id), 'utf8').catch(() => 'null')); }
const PDF_MAX = 60 * 1048576;

// laudo travado depois de assinado
const laudoAssinado = l => !!(l && (l.assinaturaDigital || l.assinaturaFisica));

async function assinaturaLaudoRoute(req, res, url, id, acao) {
  if (!canRead(req, url)) { req.resume(); return json(res, 401, { erro: 'Token de leitura necessário.' }); }
  if (!LID_RE.test(id)) { req.resume(); return json(res, 400, { erro: 'id de laudo inválido' }); }
  const ip = ipOf(req);
  const L = await lerLaudo(id);
  if (!L) { req.resume(); return json(res, 404, { erro: 'Laudo não encontrado.' }); }

  if (req.method === 'GET' && (acao === 'assinado' || acao === 'digitalizado')) {
    const info = acao === 'assinado' ? L.assinaturaDigital : L.assinaturaFisica;
    if (!info) return json(res, 404, { erro: 'Não há versão assinada.' });
    const file = path.join(LDIR, info.arquivo);
    const st = await fsp.stat(file);
    await audit({ acao: 'download_' + acao, laudo: id, ip });
    res.writeHead(200, { ...SEC, 'Content-Type': info.tipo || 'application/pdf', 'Content-Length': st.size, 'Cache-Control': 'no-store',
      'Content-Disposition': `inline; filename="laudo-${L.numero.replace('/', '-')}-${acao}${path.extname(info.arquivo)}"`, 'X-Sha256': info.sha256 });
    return fs.createReadStream(file).pipe(res);
  }
  if (req.method !== 'POST') { req.resume(); return json(res, 405, { erro: 'Método não permitido.' }); }
  if (laudoAssinado(L)) { req.resume(); return json(res, 409, { erro: 'Este laudo já está assinado.' }); }
  if (+req.headers['x-revisao'] !== L.revisao) { req.resume(); return json(res, 409, { erro: 'O laudo foi alterado depois de gerado. Gere de novo.' }); }
  let body;
  try { body = await lerCorpo(req, PDF_MAX); } catch { return json(res, 413, { erro: 'Arquivo grande demais.' }); }

  if (acao === 'preparar') {
    if (L.status !== 'emitido') return json(res, 400, { erro: 'Emita o laudo antes de assinar.' });
    if (body.slice(0, 5).toString() !== '%PDF-') return json(res, 400, { erro: 'Conteúdo não é PDF.' });
    await fsp.writeFile(path.join(LDIR, `${id}.preparado.pdf`), body);
    limparTickets();
    const ticket = crypto.randomBytes(24).toString('hex');
    tickets.set(ticket, { id, revisao: L.revisao, expira: Date.now() + 15 * 60000 });
    await audit({ acao: 'assinatura_preparada', laudo: id, revisao: L.revisao, ip });
    return json(res, 200, { ticket, expiraEm: new Date(Date.now() + 15 * 60000).toISOString() });
  }
  if (acao === 'digitalizado') {
    const tipo = String(req.headers['content-type'] || '').split(';')[0].toLowerCase();
    const ext = { 'application/pdf': '.pdf', 'image/jpeg': '.jpg', 'image/png': '.png' }[tipo];
    if (!ext) return json(res, 415, { erro: 'Envie PDF, JPG ou PNG.' });
    const sha = crypto.createHash('sha256').update(body).digest('hex').toUpperCase();
    const informado = hdr(req, 'x-sha256', 64).toUpperCase();
    if (informado && informado !== sha) return json(res, 422, { erro: 'Hash diferente do calculado no navegador. Envie de novo.' });
    const arquivo = `${id}.via-assinada${ext}`;
    await fsp.writeFile(path.join(LDIR, arquivo), body);
    const out = await withLock('laudo:' + id, async () => {
      const atual = await lerLaudo(id);
      atual.assinaturaFisica = { arquivo, tipo, nome: hdr(req, 'x-nome', 160) || arquivo, tamanho: body.length, sha256: sha, recebidoEm: new Date().toISOString(), ip, revisao: atual.revisao };
      atual.status = 'emitido';
      await writeJsonAtomic(laudoFile(id), atual);
      return atual;
    });
    await audit({ acao: 'via_fisica_registrada', laudo: id, sha256: sha, ip });
    return json(res, 200, out);
  }
  json(res, 404, { erro: 'Rota não encontrada.' });
}

// rotas usadas pelo assinador local (autenticadas pelo ticket, sem token de leitura)
async function ticketRoute(req, res, ticket, acao) {
  limparTickets();
  const t = tickets.get(ticket);
  if (!t) { req.resume(); return json(res, 404, { erro: 'Pedido de assinatura expirado ou inválido. Gere de novo no sistema.' }); }
  const L = await lerLaudo(t.id);
  const prep = path.join(LDIR, `${t.id}.preparado.pdf`);
  if (!L || !fs.existsSync(prep)) { req.resume(); return json(res, 404, { erro: 'Pedido de assinatura expirado ou inválido. Gere de novo no sistema.' }); }
  const M = L && L.modeloSnap ? L.modeloSnap : { titulo: 'Laudo Técnico', rotuloNumero: 'Laudo nº' };
  if (req.method === 'GET' && acao === 'pdf') {
    const st = await fsp.stat(prep);
    res.writeHead(200, { ...SEC, 'Content-Type': 'application/pdf', 'Content-Length': st.size, 'Cache-Control': 'no-store',
      'X-Laudo': encodeURIComponent(`${M.titulo} - ${M.rotuloNumero} ${L.numero} - patrimônio ${L.patrimonio || '-'}`) });
    return fs.createReadStream(prep).pipe(res);
  }
  if (req.method === 'POST' && !acao) {
    const ip = ipOf(req);
    let body;
    try { body = await lerCorpo(req, PDF_MAX); } catch { return json(res, 413, { erro: 'Arquivo grande demais.' }); }
    if (!L || laudoAssinado(L) || L.revisao !== t.revisao) return json(res, 409, { erro: 'O laudo mudou ou já foi assinado.' });
    const orig = await fsp.readFile(prep);
    // o PDF assinado tem que ser o preparado, mudando só os marcadores do selo e a assinatura
    if (body.length !== orig.length) return json(res, 422, { erro: 'O PDF devolvido não corresponde ao que foi preparado.' });
    const so = orig.toString('latin1');
    const livres = [];
    for (const mk of ['##DIAGNOME', '##DIAGCPF', '##DIAGDATA', '##DIAGEMISSOR', '##DIAGM']) {
      let p = so.indexOf(mk);
      while (p >= 0) { let e = p + mk.length; while (so[e] === '#') e++; livres.push([p, e]); p = so.indexOf(mk, e); }
    }
    const br = so.match(/\/ByteRange\s*\[[^\]]*\]/); if (br) livres.push([br.index, br.index + br[0].length]);
    const ct = so.indexOf('<' + '0'.repeat(64)); if (ct >= 0) { let e = ct + 1; while (so[e] === '0') e++; livres.push([ct, e + 1]); }
    livres.sort((a, b) => a[0] - b[0]);
    let p = 0;
    for (const [a, b] of [...livres, [orig.length, orig.length]]) {
      if (!orig.slice(p, a).equals(body.slice(p, a))) return json(res, 422, { erro: 'O conteúdo do PDF foi alterado fora da área da assinatura.' });
      p = Math.max(p, b);
    }
    const sigs = verificarPdf(body);
    const ultima = sigs[sigs.length - 1];
    if (!ultima || !ultima.integra || !ultima.assinaturaOk || !ultima.cobreArquivo) {
      await audit({ acao: 'assinatura_recusada', laudo: t.id, motivo: ultima ? (ultima.erro || 'verificação falhou') : 'sem assinatura', ip });
      return json(res, 422, { erro: 'Assinatura inválida: ' + (ultima ? ultima.erro || 'integridade/assinatura não conferem' : 'nenhuma assinatura encontrada') });
    }
    if (!ultima.certValido) return json(res, 422, { erro: 'Certificado fora do prazo de validade.' });
    const sha = crypto.createHash('sha256').update(body).digest('hex').toUpperCase();
    const arquivo = `${t.id}.assinado.pdf`;
    await fsp.writeFile(path.join(LDIR, arquivo), body);
    const out = await withLock('laudo:' + t.id, async () => {
      const atual = await lerLaudo(t.id);
      atual.assinaturaDigital = {
        arquivo, tipo: 'application/pdf', sha256: sha, tamanho: body.length, recebidoEm: new Date().toISOString(), ip, revisao: atual.revisao,
        assinaturas: sigs.map(x => ({ nome: x.nome, cpf: x.cpf, emissor: x.emissor, serial: x.serial, validade: x.validade, data: x.data, integra: x.integra, assinaturaOk: x.assinaturaOk, algoritmo: x.algoritmo })),
      };
      await writeJsonAtomic(laudoFile(t.id), atual);
      return atual;
    });
    tickets.delete(ticket);
    await fsp.rm(prep, { force: true });
    await audit({ acao: 'laudo_assinado', laudo: t.id, sha256: sha, assinante: ultima.nome, cpf: ultima.cpf, serial: ultima.serial, ip });
    return json(res, 200, { ok: true, numero: out.numero, assinante: ultima.nome, sha256: sha });
  }
  req.resume(); json(res, 405, { erro: 'Método não permitido.' });
}

// ------------------------------------------------------------------ coleta pelo site
// pacote .zip do script (com diag-servidor.cfg preenchido)
const zlib = require('zlib');
const CRC_TAB = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(buf) { let c = 0xffffffff; for (const b of buf) c = CRC_TAB[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function criarZip(arquivos) {
  const d = new Date();
  const dosTime = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  const dosDate = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  const locais = [], central = []; let off = 0;
  for (const f of arquivos) {
    const nome = Buffer.from(f.nome, 'utf8'), dados = zlib.deflateRawSync(f.dados), crc = crc32(f.dados);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0800, 6); lh.writeUInt16LE(8, 8);
    lh.writeUInt16LE(dosTime, 10); lh.writeUInt16LE(dosDate, 12); lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(dados.length, 18); lh.writeUInt32LE(f.dados.length, 22); lh.writeUInt16LE(nome.length, 26);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x0800, 8); ch.writeUInt16LE(8, 10);
    ch.writeUInt16LE(dosTime, 12); ch.writeUInt16LE(dosDate, 14); ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(dados.length, 20); ch.writeUInt32LE(f.dados.length, 24); ch.writeUInt16LE(nome.length, 28); ch.writeUInt32LE(off, 42);
    locais.push(lh, nome, dados); central.push(ch, nome);
    off += 30 + nome.length + dados.length;
  }
  const cd = Buffer.concat(central), fim = Buffer.alloc(22);
  fim.writeUInt32LE(0x06054b50, 0); fim.writeUInt16LE(arquivos.length, 8); fim.writeUInt16LE(arquivos.length, 10);
  fim.writeUInt32LE(cd.length, 12); fim.writeUInt32LE(off, 16);
  return Buffer.concat([...locais, cd, fim]);
}
const baseUrl = req => `${req.headers['x-forwarded-proto'] || 'http'}://${req.headers['x-forwarded-host'] || req.headers.host}`;
const SCRIPTS_DIR = path.join(WEB, 'coleta');

async function pacoteColeta(req, res, url) {
  const ip = ipOf(req);
  if (req.method === 'GET') {
    if (!canRead(req, url)) return json(res, 401, { erro: 'Token de leitura necessário.' });
    const diag = url.searchParams.get('tipo') === 'diagnostico';
    const cfg = `SERVIDOR=${baseUrl(req)}\r\nTOKEN=${UPLOAD_TOKEN}\r\n`;
    const arquivos = [];
    const lista = diag ? [['diagnostico.bat'], ['diagnostico.ps1'], ['baixar-sensores.ps1'], ['consultar-pc.bat'], ['consultar-pc.ps1'], ['LEIA-ME-diagnostico.txt', 'LEIA-ME.txt']]
                       : [['diag-hardware.bat'], ['diag-hardware.ps1'], ['LEIA-ME.txt']];
    for (const [n, nomeZip] of lista) {
      const f = path.join(SCRIPTS_DIR, n);
      if (fs.existsSync(f)) arquivos.push({ nome: nomeZip || n, dados: await fsp.readFile(f) });
    }
    // LibreHardwareMonitor (tensões, ventoinhas, temperaturas): vai junto se estiver em web/coleta/sensores
    const sens = path.join(SCRIPTS_DIR, 'sensores');
    if (diag && fs.existsSync(sens)) {
      for (const e of await fsp.readdir(sens, { recursive: true, withFileTypes: true })) {
        if (!e.isFile()) continue;
        const f = path.join(e.parentPath || e.path, e.name);
        arquivos.push({ nome: 'sensores/' + path.relative(sens, f).split(path.sep).join('/'), dados: await fsp.readFile(f) });
      }
    }
    arquivos.push({ nome: 'diag-servidor.cfg', dados: Buffer.from(cfg) });
    const zip = criarZip(arquivos);
    const nomeZip = diag ? 'diag-diagnostico.zip' : 'diag-remocao.zip';
    await audit({ acao: 'download_pacote_coleta', tipo: diag ? 'diagnostico' : 'remocao', ip });
    res.writeHead(200, { ...SEC, 'Content-Type': 'application/zip', 'Content-Length': zip.length, 'Cache-Control': 'no-store', 'Content-Disposition': `attachment; filename="${nomeZip}"` });
    return res.end(zip);
  }
  req.resume(); json(res, 404, { erro: 'Não encontrado.' });
}

// ------------------------------------------------------------------ downloads personalizados
// Pacotes enviados pela interface (ex.: instalador do Office que baixa do site oficial): ficam extraídos em
// DATA_DIR/downloads/<id>/arquivos, com meta.json (nome, descrição, trechos editados). Trechos de .bat/.cmd
// (o conteúdo de um rótulo, ex.: ":ativador") podem ser alterados pela interface; o .zip é montado na hora.
const zipler = require('./zipler');
const interfacePs1 = require('./interface-ps1');
// primeiro .ps1 do pacote com a janela em XAML (interface editável)
async function dlInterface(id) {
  for (const a of (await dlListarArquivos(id)).filter(x => /\.ps1$/i.test(x.nome) && x.bytes < 5 * 1048576)) {
    const t = await fsp.readFile(path.join(dlArqs(id), ...a.nome.split('/')), 'utf8');
    const r = interfacePs1.analisar(t);
    if (r) return { arquivo: a.nome, ...r };
  }
  return null;
}
const DL_DIR = path.join(DATA, 'downloads'), DL_ID = /^[0-9a-f]{10}$/;
const dlPasta = id => path.join(DL_DIR, id), dlArqs = id => path.join(DL_DIR, id, 'arquivos');
async function dlMeta(id) { try { return JSON.parse(await fsp.readFile(path.join(dlPasta(id), 'meta.json'), 'utf8')); } catch { return null; } }
const dlGravar = m => writeJsonAtomic(path.join(dlPasta(m.id), 'meta.json'), m);
async function dlListarArquivos(id) {
  const raiz = dlArqs(id), out = [];
  for (const e of await fsp.readdir(raiz, { recursive: true, withFileTypes: true }).catch(() => [])) {
    if (!e.isFile()) continue;
    const f = path.join(e.parentPath || e.path, e.name), st = await fsp.stat(f);
    out.push({ nome: path.relative(raiz, f).split(path.sep).join('/'), bytes: st.size });
  }
  return out.sort((a, b) => a.nome.localeCompare(b.nome));
}
// recebe o corpo cru (arquivo) com limite de tamanho
function receberArquivo(req, limite) {
  return new Promise((ok, erro) => {
    if (+req.headers['content-length'] > limite) { req.resume(); return erro(Object.assign(new Error(`Arquivo maior que ${Math.round(limite / 1048576)} MB.`), { codigo: 413 })); }
    const partes = []; let n = 0;
    req.on('data', c => { n += c.length; if (n > limite) { req.destroy(); erro(Object.assign(new Error(`Arquivo maior que ${Math.round(limite / 1048576)} MB.`), { codigo: 413 })); } else partes.push(c); });
    req.on('end', () => ok(Buffer.concat(partes))); req.on('error', erro);
  });
}
async function dlGravarArquivos(id, arquivos, limpar) {
  const raiz = dlArqs(id);
  if (limpar) await fsp.rm(raiz, { recursive: true, force: true });
  for (const a of arquivos) {
    const f = path.join(raiz, ...a.nome.split('/'));
    if (!f.startsWith(raiz + path.sep)) continue;
    await fsp.mkdir(path.dirname(f), { recursive: true });
    await fsp.writeFile(f, a.dados);
  }
}
// trechos editáveis de todos os .bat/.cmd do pacote, com o texto original e o alterado
async function dlTrechos(m) {
  const out = [];
  for (const a of (await dlListarArquivos(m.id)).filter(x => zipler.ehBat(x.nome))) {
    const txt2 = await fsp.readFile(path.join(dlArqs(m.id), ...a.nome.split('/')), 'latin1');
    for (const t of zipler.trechosBat(txt2)) {
      const alt = ((m.trechos || {})[a.nome] || {})[t.rotulo];
      out.push({ arquivo: a.nome, rotulo: t.rotulo, original: t.texto, texto: alt ?? t.texto, alterado: alt != null, atualizado: alt != null ? ((m.trechosEm || {})[a.nome + ':' + t.rotulo] || null) : null });
    }
  }
  return out;
}
const dlPublico = (m, arquivos) => ({ id: m.id, nome: m.nome, descricao: m.descricao, ativo: m.ativo !== false, criadoEm: m.criadoEm, atualizadoEm: m.atualizadoEm,
  arquivos: arquivos.length, bytes: arquivos.reduce((a, x) => a + x.bytes, 0), alterados: Object.values(m.trechos || {}).reduce((a, x) => a + Object.keys(x).length, 0) });
const nomeArquivoZip = m => (m.nome || 'download').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) + '.zip';
// /api/downloads[/:id[/(pacote|arquivo|trechos|baixar)]]
async function downloadsRoute(req, res, url, id, acao) {
  const ip = ipOf(req), edita = !['GET', 'HEAD'].includes(req.method);
  if (id && !DL_ID.test(id)) { req.resume(); return json(res, 400, { erro: 'id inválido' }); }
  const m = id ? await dlMeta(id) : null;
  if (id && !m) { req.resume(); return json(res, 404, { erro: 'Download não encontrado.' }); }
  // lista (quem pode baixar vê os ativos; quem gerencia vê todos)
  if (!id && req.method === 'GET') {
    req.resume();
    const gerencia = !req.acesso || !req.acesso.usuario || req.acesso.usuario.admin || (!req.acesso.usuario.visitante && (req.acesso.usuario.perm.config || 0) >= 2);
    const lista = [];
    for (const d of await fsp.readdir(DL_DIR).catch(() => [])) {
      if (!DL_ID.test(d)) continue;
      const mm = await dlMeta(d); if (!mm || (!gerencia && mm.ativo === false)) continue;
      if (req.acesso && req.acesso.usuario && req.acesso.usuario.visitante && !req.acesso.usuario.downloads.includes(d)) continue; // visitante: só os liberados
      lista.push(dlPublico(mm, await dlListarArquivos(d)));
    }
    return json(res, 200, { downloads: lista.sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR')), gerencia });
  }
  // baixar: o .zip montado na hora, com os trechos alterados
  if (acao === 'baixar' && req.method === 'GET') {
    req.resume();
    if (m.ativo === false) return json(res, 404, { erro: 'Download desativado.' });
    const arquivos = [];
    for (const a of await dlListarArquivos(id)) {
      let dados = await fsp.readFile(path.join(dlArqs(id), ...a.nome.split('/')));
      const ui = (m.interface || {})[a.nome];
      if (ui && /\.ps1$/i.test(a.nome)) dados = Buffer.from(interfacePs1.aplicar(dados.toString('utf8'), ui), 'utf8'); // textos e cores da janela
      const alt = (m.trechos || {})[a.nome];
      if (alt && zipler.ehBat(a.nome)) {
        let t = dados.toString('latin1');
        for (const [rot, novo] of Object.entries(alt)) { const t2 = zipler.trocarTrecho(t, rot, novo); if (t2 != null) t = t2; }
        dados = Buffer.from(t, 'latin1');
      }
      arquivos.push({ nome: a.nome, dados });
    }
    const zip = criarZip(arquivos);
    await audit({ acao: 'download_personalizado', download: id, nome: m.nome, ip });
    res.writeHead(200, { ...SEC, 'Content-Type': 'application/zip', 'Content-Length': zip.length, 'Cache-Control': 'no-store', 'Content-Disposition': `attachment; filename="${nomeArquivoZip(m)}"` });
    return res.end(zip);
  }
  // interface do instalador (.ps1 com XAML): textos e cores, com prévia no site
  if (acao === 'interface' && req.method === 'GET') {
    req.resume();
    const ui = await dlInterface(id);
    if (!ui) return json(res, 404, { erro: 'O pacote não tem um .ps1 com janela em XAML.' });
    return json(res, 200, { ...ui, personal: (m.interface || {})[ui.arquivo] || { textos: {}, cores: { claro: {}, escuro: {} }, destaqueFixo: false } });
  }
  // um arquivo do pacote (para a prévia: ícones e imagens)
  if (acao === 'arquivo' && req.method === 'GET') {
    req.resume();
    const nome = zipler.limparNome(url.searchParams.get('nome'));
    const f = nome && path.join(dlArqs(id), ...nome.split('/'));
    if (!f || !(await fsp.stat(f).catch(() => null))) return json(res, 404, { erro: 'Arquivo não encontrado.' });
    const tipos = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', ico: 'image/x-icon', svg: 'image/svg+xml' };
    const ext = (nome.split('.').pop() || '').toLowerCase();
    res.writeHead(200, { ...SEC, 'Content-Type': tipos[ext] || 'application/octet-stream', 'Cache-Control': 'no-store', ...(tipos[ext] ? {} : { 'Content-Disposition': 'attachment' }) });
    return fs.createReadStream(f).pipe(res);
  }
  if (acao === 'trechos' && req.method === 'GET') { req.resume(); return json(res, 200, { trechos: await dlTrechos(m), arquivos: await dlListarArquivos(id) }); }
  if (id && !acao && req.method === 'GET') { req.resume(); return json(res, 200, { ...dlPublico(m, await dlListarArquivos(id)), arquivosLista: await dlListarArquivos(id) }); }
  if (!edita) { req.resume(); return json(res, 405, { erro: 'Método não permitido.' }); }
  // ---- alterações (Configurações: vê e altera — conferido pelo porteiro)
  const agora = new Date().toISOString();
  try {
    if (!id && req.method === 'POST') {
      // novo: corpo = .zip; nome e descrição nos cabeçalhos X-Nome / X-Descricao
      const nome = hdr(req, 'x-nome', 80).trim(), descricao = hdr(req, 'x-descricao', 300).trim();
      if (!nome) { req.resume(); return json(res, 400, { erro: 'Informe o nome do download.' }); }
      const arquivos = zipler.lerZip(await receberArquivo(req, MAX_BYTES));
      if (!arquivos.length) return json(res, 400, { erro: 'O .zip está vazio.' });
      const novo = { id: crypto.randomBytes(5).toString('hex'), nome, descricao, ativo: true, criadoEm: agora, atualizadoEm: agora, trechos: {}, trechosEm: {} };
      await fsp.mkdir(dlPasta(novo.id), { recursive: true });
      await dlGravarArquivos(novo.id, arquivos, true); await dlGravar(novo);
      await audit({ acao: 'download_criado', download: novo.id, nome, arquivos: arquivos.length, ip });
      return json(res, 201, dlPublico(novo, await dlListarArquivos(novo.id)));
    }
    if (acao === 'pacote' && req.method === 'PUT') {
      // substitui todos os arquivos (os trechos alterados continuam valendo, se o rótulo ainda existir)
      const arquivos = zipler.lerZip(await receberArquivo(req, MAX_BYTES));
      if (!arquivos.length) return json(res, 400, { erro: 'O .zip está vazio.' });
      await dlGravarArquivos(id, arquivos, true); m.atualizadoEm = agora; await dlGravar(m);
      await audit({ acao: 'download_pacote_trocado', download: id, nome: m.nome, arquivos: arquivos.length, ip });
      return json(res, 200, dlPublico(m, await dlListarArquivos(id)));
    }
    if (acao === 'arquivo' && (req.method === 'PUT' || req.method === 'DELETE')) {
      // um arquivo dentro do pacote (ex.: setup.exe): ?nome=pasta/arquivo
      const nome = zipler.limparNome(url.searchParams.get('nome'));
      if (!nome) { req.resume(); return json(res, 400, { erro: 'Nome de arquivo inválido.' }); }
      if (req.method === 'DELETE') { req.resume(); await fsp.rm(path.join(dlArqs(id), ...nome.split('/')), { force: true }); }
      else await dlGravarArquivos(id, [{ nome, dados: await receberArquivo(req, MAX_BYTES) }], false);
      m.atualizadoEm = agora; await dlGravar(m);
      await audit({ acao: req.method === 'DELETE' ? 'download_arquivo_removido' : 'download_arquivo_enviado', download: id, nome: m.nome, arquivo: nome, ip });
      return json(res, 200, { ...dlPublico(m, await dlListarArquivos(id)), arquivosLista: await dlListarArquivos(id) });
    }
    if (acao === 'interface' && req.method === 'PUT') {
      // {textos: {original: novo}, cores: {claro: {Chave: '#..'}, escuro: {...}}, destaqueFixo} — vazio volta ao original
      const b = await readJsonBody(req, 300000), ui = await dlInterface(id);
      if (!ui) return json(res, 404, { erro: 'O pacote não tem um .ps1 com janela em XAML.' });
      const textos = {};
      for (const [k, v] of Object.entries(b.textos || {})) if (ui.textos.includes(k) && typeof v === 'string' && v !== k) textos[k] = v.replace(/[\r\n]+/g, ' ').slice(0, 300);
      const cores = { claro: {}, escuro: {} };
      for (const t of ['claro', 'escuro']) for (const [k, v] of Object.entries((b.cores || {})[t] || {})) if (ui.temas[t][k] && interfacePs1.okCor(v) && v.toLowerCase() !== ui.temas[t][k].toLowerCase()) cores[t][k] = v.toUpperCase();
      m.interface = m.interface || {};
      m.interface[ui.arquivo] = { textos, cores, destaqueFixo: !!b.destaqueFixo, em: agora };
      m.atualizadoEm = agora; await dlGravar(m);
      await audit({ acao: 'download_interface_alterada', download: id, nome: m.nome, arquivo: ui.arquivo, textos: Object.keys(textos).length, cores: Object.keys(cores.claro).length + Object.keys(cores.escuro).length, destaqueFixo: !!b.destaqueFixo, ip });
      return json(res, 200, { ...ui, personal: m.interface[ui.arquivo] });
    }
    if (acao === 'trechos' && req.method === 'PUT') {
      // {arquivo, rotulo, texto} grava; texto null volta ao original do pacote
      const b = await readJsonBody(req, 200000);
      const arquivo = zipler.limparNome(b.arquivo), rotulo = String(b.rotulo || '').trim();
      const t = (await dlTrechos(m)).find(x => x.arquivo === arquivo && x.rotulo === rotulo);
      if (!t) return json(res, 404, { erro: 'Trecho não encontrado no pacote.' });
      m.trechos = m.trechos || {}; m.trechosEm = m.trechosEm || {};
      m.trechos[arquivo] = m.trechos[arquivo] || {};
      if (b.texto == null || String(b.texto).replace(/\r\n?/g, '\n').replace(/\n+$/, '') === t.original) { delete m.trechos[arquivo][rotulo]; delete m.trechosEm[arquivo + ':' + rotulo]; }
      else { m.trechos[arquivo][rotulo] = String(b.texto).replace(/\r\n?/g, '\n').slice(0, 100000); m.trechosEm[arquivo + ':' + rotulo] = agora; }
      if (!Object.keys(m.trechos[arquivo]).length) delete m.trechos[arquivo];
      m.atualizadoEm = agora; await dlGravar(m);
      // a auditoria guarda o tamanho e um resumo (sha256), não o texto (pode ter chaves de licença)
      await audit({ acao: 'download_trecho_alterado', download: id, nome: m.nome, arquivo, rotulo, original: b.texto == null, linhas: b.texto == null ? 0 : String(b.texto).split('\n').length,
        sha256: b.texto == null ? '' : crypto.createHash('sha256').update(String(b.texto)).digest('hex').slice(0, 16), ip });
      return json(res, 200, { trechos: await dlTrechos(m) });
    }
    if (id && !acao && req.method === 'PUT') {
      const b = await readJsonBody(req, 5000);
      const nome = txt(b.nome, 80).replace(/[\r\n\t]+/g, ' ').trim();
      if (!nome) return json(res, 400, { erro: 'Informe o nome do download.' });
      Object.assign(m, { nome, descricao: txt(b.descricao, 300).replace(/[\r\n\t]+/g, ' ').trim(), ativo: b.ativo !== false, atualizadoEm: agora });
      await dlGravar(m);
      await audit({ acao: 'download_alterado', download: id, nome, ativo: m.ativo, ip });
      return json(res, 200, dlPublico(m, await dlListarArquivos(id)));
    }
    if (id && !acao && req.method === 'DELETE') {
      req.resume();
      await fsp.rm(dlPasta(id), { recursive: true, force: true });
      await audit({ acao: 'download_excluido', download: id, nome: m.nome, ip });
      return json(res, 200, { ok: true });
    }
  } catch (e) { return json(res, e.codigo || 400, { erro: e.codigo ? e.message : 'Pacote inválido: ' + e.message }); }
  req.resume(); return json(res, 405, { erro: 'Método não permitido.' });
}

// ------------------------------------------------------------------ estaticos
async function serveStatic(req, res, url) {
  let rel;
  try { rel = decodeURIComponent(url.pathname); } catch { res.writeHead(400, SEC); return res.end(); }
  if (rel === '/' || rel === '') rel = '/index.html';
  if (rel.endsWith('/')) rel += 'index.html';
  const file = path.normalize(path.join(WEB, rel));
  if (!file.startsWith(WEB + path.sep)) { res.writeHead(403, SEC); return res.end(); }
  try {
    const st = await fsp.stat(file);
    if (!st.isFile()) throw new Error('nf');
    res.writeHead(200, { ...SEC, 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache', 'Content-Length': st.size });
    fs.createReadStream(file).pipe(res);
  } catch {
    res.writeHead(404, { ...SEC, 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Não encontrado');
  }
}

// ------------------------------------------------------------------ roteamento
// ------------------------------------------------------------------ ruas do mapa (OpenStreetMap)
// O navegador pede as imagens do mapa a este servidor, que busca no OpenStreetMap identificando-se (política de
// uso: User-Agent próprio, cache, poucas conexões) e guarda em DATA_DIR/mapa-ruas por 30 dias.
const RUAS_DIR = path.join(DATA, 'mapa-ruas');
const RUAS_VALIDADE = 30 * 86400000;
const ruasBaixando = new Map();
let ruasAtivas = 0;
const ruasFila = [];
const ruasVez = () => new Promise(ok => { if (ruasAtivas < 2) { ruasAtivas++; ok(); } else ruasFila.push(ok); });
const ruasLibera = () => { const prox = ruasFila.shift(); if (prox) prox(); else ruasAtivas--; };
async function ruasMapa(req, res, z, x, y) {
  req.resume();
  if (z > 19 || x >= 2 ** z || y >= 2 ** z) { res.writeHead(404, SEC); return res.end(); }
  const arq = path.join(RUAS_DIR, String(z), String(x), y + '.png');
  const st = await fsp.stat(arq).catch(() => null);
  const enviar = buf => { res.writeHead(200, { ...SEC, 'Content-Type': 'image/png', 'Content-Length': buf.length, 'Cache-Control': 'public, max-age=604800' }); res.end(buf); };
  if (st && Date.now() - st.mtimeMs < RUAS_VALIDADE) return enviar(await fsp.readFile(arq));
  const chave = `${z}/${x}/${y}`;
  if (!ruasBaixando.has(chave)) ruasBaixando.set(chave, (async () => {
    await ruasVez();
    try {
      const r = await fetch(MAPA_RUAS_URL.replace('{z}', z).replace('{x}', x).replace('{y}', y), {
        headers: { 'User-Agent': 'CentralDiag/1.0 (servidor interno de TI; https://github.com/gabrielrleite/diag-toolkit)', Accept: 'image/png' },
        signal: AbortSignal.timeout(15000) });
      if (!r.ok) throw new Error('OpenStreetMap ' + r.status);
      const buf = Buffer.from(await r.arrayBuffer());
      await fsp.mkdir(path.dirname(arq), { recursive: true });
      await fsp.writeFile(arq + '.part', buf); await fsp.rename(arq + '.part', arq);
      return buf;
    } finally { ruasLibera(); ruasBaixando.delete(chave); }
  })());
  try { return enviar(await ruasBaixando.get(chave)); } catch (e) {
    if (st) return enviar(await fsp.readFile(arq)); // sem internet: a imagem antiga serve
    res.writeHead(502, { ...SEC, 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('mapa indisponível: ' + e.message);
  }
}

// ------------------------------------------------------------------ app Android
// O app guarda a interface (web/, sem bibliotecas grandes e downloads) e atualiza sozinho pelo manifesto:
// lista de arquivos com sha256; baixa só o que mudou. O APK é publicado nas releases do GitHub.
const APP_ORIGEM = 'https://appassets.androidplatform.net';
const APP_APK_URL = process.env.APP_APK_URL || 'https://github.com/gabrielrleite/diag-toolkit/releases/latest/download/central-diag.apk';
const APP_FORA = new Set(['vendor', 'coleta', 'download', 'agente', 'assinador', 'sw.js', 'manifest.webmanifest']);
// atualização do APK: o servidor baixa da release mais nova do GitHub (app-android-1.N, N = versionCode) e guarda;
// o app consulta /app/versao.json ao conectar e baixa daqui pela rede local
const APP_REPO = process.env.APP_REPO || 'gabrielrleite/diag-toolkit';
const APP_DIR = path.join(DATA, 'app');
const APP_APK_ARQ = path.join(APP_DIR, 'central-diag.apk'), APP_VERSAO_ARQ = path.join(APP_DIR, 'versao.json');
async function versaoApkLocal() { try { return JSON.parse(await fsp.readFile(APP_VERSAO_ARQ, 'utf8')); } catch { return { versaoCodigo: 0 }; } }
async function atualizarApk() {
  const r = await fetch(`https://api.github.com/repos/${APP_REPO}/releases?per_page=20`, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'central-diag' }, signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error('GitHub ' + r.status);
  let melhor = null;
  for (const rel of await r.json()) {
    const m = /^app-android-1\.(\d+)$/.exec(rel.tag_name || ''), a = (rel.assets || []).find(x => x.name === 'central-diag.apk');
    if (m && a && !rel.draft && (!melhor || +m[1] > melhor.codigo)) melhor = { codigo: +m[1], nome: '1.' + m[1], url: a.browser_download_url, tamanho: a.size };
  }
  const atual = await versaoApkLocal();
  if (!melhor || melhor.codigo <= (atual.versaoCodigo || 0)) return;
  const d = await fetch(melhor.url, { headers: { 'User-Agent': 'central-diag' }, signal: AbortSignal.timeout(300000) });
  if (!d.ok) throw new Error('download ' + d.status);
  const buf = Buffer.from(await d.arrayBuffer());
  if (melhor.tamanho && buf.length !== melhor.tamanho) throw new Error('tamanho diferente');
  await fsp.mkdir(APP_DIR, { recursive: true });
  await fsp.writeFile(APP_APK_ARQ + '.part', buf);
  await fsp.rename(APP_APK_ARQ + '.part', APP_APK_ARQ);
  await writeJsonAtomic(APP_VERSAO_ARQ, { versaoCodigo: melhor.codigo, versaoNome: melhor.nome, sha256: crypto.createHash('sha256').update(buf).digest('hex'), tamanho: buf.length, baixadoEm: new Date().toISOString() });
  console.log(`app Android ${melhor.nome} baixado para atualizar os celulares`);
}
setTimeout(() => atualizarApk().catch(e => console.error('app Android:', e.message)), 30000).unref();
setInterval(() => atualizarApk().catch(e => console.error('app Android:', e.message)), 6 * 3600000).unref();

let manifestoCache = null;
async function manifestoApp() {
  const arquivos = [];
  const andar = async (dir, rel) => {
    for (const d of await fsp.readdir(dir, { withFileTypes: true })) {
      const r = rel ? rel + '/' + d.name : d.name;
      if (!rel && APP_FORA.has(d.name)) continue;
      if (d.isDirectory()) await andar(path.join(dir, d.name), r);
      else if (d.isFile()) { const st = await fsp.stat(path.join(dir, d.name)); arquivos.push({ p: r, t: st.size, m: st.mtimeMs }); }
    }
  };
  await andar(WEB, '');
  // sha só dos arquivos que mudaram desde a última vez (tamanho/data)
  const ant = new Map((manifestoCache || { arquivos: [] }).arquivos.map(a => [a.p, a]));
  for (const a of arquivos) {
    const o = ant.get(a.p);
    a.sha = o && o.t === a.t && o.m === a.m ? o.sha : crypto.createHash('sha256').update(await fsp.readFile(path.join(WEB, a.p))).digest('hex');
  }
  arquivos.sort((x, y) => x.p.localeCompare(y.p));
  manifestoCache = { arquivos };
  return { versao: crypto.createHash('sha256').update(arquivos.map(a => a.p + a.sha).join('|')).digest('hex').slice(0, 16), arquivos: arquivos.map(({ p, t, sha }) => ({ p, t, sha })) };
}

const server = http.createServer(async (req, res) => {
  // caminhos como "//" fazem o new URL() lançar erro: responde 400 em vez de derrubar o servidor
  let url;
  try { url = new URL(req.url, 'http://x'); } catch { res.writeHead(400, SEC); return res.end(); }
  const p = url.pathname;
  quem.enterWith({}); // cada pedido começa sem usuário (conexões reaproveitadas não herdam o anterior)
  // app Android: a interface roda dentro do app (origem https://appassets.androidplatform.net) e chama a API
  // daqui; só essa origem é liberada (CORS), com o pré-voo dos métodos e cabeçalhos usados
  if (req.headers.origin === APP_ORIGEM) {
    res.setHeader('Access-Control-Allow-Origin', APP_ORIGEM);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Expose-Headers', 'X-Sha256, Content-Disposition');
    if (req.method === 'OPTIONS') {
      res.writeHead(204, { 'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS', 'Access-Control-Allow-Private-Network': 'true',
        'Access-Control-Allow-Headers': 'X-Token, Content-Type, X-Nome, X-Descricao, X-Legenda, X-Sha256, X-Modificado, X-Capturada', 'Access-Control-Max-Age': '86400' });
      return res.end();
    }
  }
  try {
    const pcq = p.match(/^\/pc\/([A-Z2-9]{10})(\.zip)?$/);
    if (pcq) return await pcConsultaRoute(req, res, pcq[1], !!pcq[2]);
    if (p === '/app/manifesto.json' && req.method === 'GET') return json(res, 200, await manifestoApp());
    const tl = p.match(/^\/mapa\/ruas\/(\d{1,2})\/(\d{1,7})\/(\d{1,7})\.png$/);
    if (tl && req.method === 'GET') return await ruasMapa(req, res, +tl[1], +tl[2], +tl[3]);
    if (p === '/app/versao.json' && req.method === 'GET') return json(res, 200, await versaoApkLocal());
    // etiqueta QR: /q/i/SELB (impressora), /q/l/ID (local), /q/e/PATRIMONIO (equipamento) -> página na Central.
    // Endereço curto e estável (o QR não muda se as páginas mudarem); a página pede login normalmente.
    const qr = p.match(/^\/q\/([ilen])\/([^/]{1,80})$/);
    if (qr && req.method === 'GET') {
      // a Central escolhe a página conforme a permissão de quem abriu (#qr/tipo/id)
      let id = ''; try { id = decodeURIComponent(qr[2]).trim().slice(0, 60); } catch { /* inválido: vai ao Início */ }
      const destino = qr[1] === 'n' && /^\d{1,6}$/.test(id) ? await linkSecretoEtq(id) : '';
      if (destino) { res.writeHead(302, { ...SEC, Location: destino, 'Cache-Control': 'no-store' }); return res.end(); }
      // Chrome no Android (câmera/Lens): tenta abrir no app Central diag; sem o app, o próprio Chrome segue para a página
      if (id && ehChromeAndroid(req.headers['user-agent']) && !url.searchParams.has('web')) return qrAbrirNoApp(res, qr[1], id);
      res.writeHead(302, { ...SEC, Location: '../../#' + (id ? 'qr/' + qr[1] + '/' + encodeURIComponent(id) : 'inicio'), 'Cache-Control': 'no-store' }); return res.end();
    }
    if (p === '/app/central-diag.apk') {
      // guardado aqui: o celular baixa pela rede local (sem internet); senão, a release do GitHub
      const st = await fsp.stat(APP_APK_ARQ).catch(() => null);
      if (st) { res.writeHead(200, { ...SEC, 'Content-Type': 'application/vnd.android.package-archive', 'Content-Length': st.size, 'Content-Disposition': 'attachment; filename="central-diag.apk"', 'Cache-Control': 'no-cache' }); return fs.createReadStream(APP_APK_ARQ).pipe(res); }
      res.writeHead(302, { ...SEC, Location: APP_APK_URL }); return res.end();
    }
    if (p === '/api/info' && req.method === 'GET') {
      return json(res, 200, { envioAtivo: !!UPLOAD_TOKEN, leituraProtegida: !!READ_TOKEN || USU.temUsuarios(), usuarios: USU.temUsuarios(),
        visitante: USU.visitanteDisponivel() ? { comSenha: USU.visitanteComSenha() } : null, limiteMB: MAX_BYTES / 1048576, ocrServidor: !!OCR_URL });
    }
    if (p === '/api/sessao') return await sessaoRoute(req, res, url);
    // porteiro da API: login (ou token) e permissão do módulo da rota. Ficam de fora o envio das coletas pelos PCs
    // (UPLOAD_TOKEN) e o link de assinatura do Agente diag (código próprio)
    if (p.startsWith('/api/') && !(p === '/api/coletas' && req.method === 'POST') && !p.startsWith('/api/assinatura/')) {
      req.acesso = autenticar(req, url);
      if (!req.acesso.ok) { req.resume(); return json(res, 401, req.acesso.modo === 'usuarios' ? { erro: 'Entre com seu usuário e senha.', login: true } : { erro: 'Token de leitura necessário.' }); }
      if (req.acesso.usuario) quem.getStore().login = req.acesso.usuario.login;
      const regra = contas.regraDaRota(p, req.method);
      // visitante: downloads e pacotes só os liberados; usuários/configurações/auditoria nunca
      const rv = contas.regraVisitante(p, req.method, url, req.acesso.usuario);
      if (rv === false) { req.resume(); return json(res, 403, { erro: 'O acesso de visitante não inclui isto.', semPermissao: true }); }
      if (rv !== true && !podeRegra(req.acesso, regra)) {
        req.resume();
        return json(res, 403, { erro: `Sem permissão para ${regra.nivel >= 2 ? 'alterar' : 'ver'} ${regra.mods.map(nomeMod).join(' / ')}. Peça a um administrador.`, semPermissao: true });
      }
    }
    if (p === '/api/auditoria') return await auditoriaRoute(req, res, url);
    const aq = p.match(/^\/api\/arquivo(?:\/([a-z]+)\/([a-z0-9.-]+))?$/);
    if (aq) return await arquivoRoute(req, res, url, aq[1], aq[2]);
    const ue = p.match(/^\/api\/eu(?:\/(senha))?$/);
    if (ue) return await euRoute(req, res, url, ue[1]);
    const us = p.match(/^\/api\/usuarios(?:\/([^/]+))?$/);
    if (us) return await usuariosRoute(req, res, url, us[1]);
    if (p === '/api/coletas' && req.method === 'POST') return await upload(req, res, url);
    if (p === '/api/coletas' && req.method === 'GET') {
      if (!canRead(req, url)) return json(res, 401, { erro: 'Token de leitura necessário.' });
      return json(res, 200, await listMeta());
    }
    const ma = p.match(/^\/api\/coletas\/([^/]+)\/anexos(?:\/([^/]+))?$/);
    if (ma) return await anexoRoute(req, res, url, owner('coleta', ma[1]), ma[2]);
    const la = p.match(/^\/api\/laudos\/([^/]+)\/anexos(?:\/([^/]+))?$/);
    if (la) return await anexoRoute(req, res, url, owner('laudo', la[1]), la[2]);
    const ra = p.match(/^\/api\/recebimentos\/([^/]+)\/anexos(?:\/([^/]+))?$/);
    if (ra) return await anexoRoute(req, res, url, owner('receb', ra[1]), ra[2]);
    if (p === '/api/recebimentos/lote') return await loteRoute(req, res, url);
    if (p === '/api/recebimentos/manual') return await entregaManualRoute(req, res, url);
    if (p === '/api/receb-entrega-campos') return await camposEntregaRoute(req, res, url);
    const qd = p.match(/^\/api\/qr-destino\/(\d{1,6})$/);
    if (qd && req.method === 'GET') { req.resume(); return json(res, 200, { url: await linkSecretoEtq(qd[1]) || null }); }
    const en = p.match(/^\/api\/etiquetas-num(?:\/(lote)|\/(\d{1,6})(?:\/(servicos)(?:\/([0-9a-f]{10}))?)?)?$/);
    if (en) return await etiquetasNumRoute(req, res, url, en[2], en[1] || en[3], en[4]);
    const eqf = p.match(/^\/api\/equipamentos(?:\/([^/]{1,120})(?:\/(foto|servicos|consulta)(?:\/([0-9a-f]{10}))?)?)?$/);
    if (eqf) return await equipamentosRoute(req, res, url, eqf[1], eqf[2], eqf[3]);
    const es = p.match(/^\/api\/estoque(?:\/([0-9a-f]{10}))?(?:\/(mov))?$/);
    if (es) return await estoqueRoute(req, res, url, es[1], es[2]);
    const oc = p.match(/^\/api\/ocr(?:\/(saude))?$/);
    if (oc) return await ocrRoute(req, res, url, oc[1]);
    const tr = p.match(/^\/api\/treino(?:\/(config|exemplos|esquecer|exportar\.zip))?$/);
    if (tr) return await treinoRoute(req, res, url, tr[1]);
    const su = p.match(/^\/api\/suprimentos(?:\/(ler|testar|historico|cadastro|codigos|trocas|intensivo))?$/);
    if (su) return await suprimentosRoute(req, res, url, su[1]);
    const mo = p.match(/^\/api\/monitor(?:\/(verificar|pausa|historico|quedas|alertas|alerta-teste))?$/);
    if (mo) return await monitorRoute(req, res, url, mo[1]);
    const sc = p.match(/^\/api\/receb-selbs(?:\/([^/]+))?$/);
    if (sc) return await selbsRoute(req, res, url, sc[1]);
    if (p === '/api/receb-textos') return await textosRoute(req, res, url);
    const cp = p.match(/^\/api\/endereco\/cep\/([0-9-]{8,9})$/);
    if (cp) return await cepRoute(req, res, url, cp[1]);
    if (p === '/api/endereco/busca') return await buscaLugarRoute(req, res, url);
    if (p === '/api/config') return await configRoute(req, res, url);
    const lg = p.match(/^\/api\/receb-locais\/([0-9a-f]{10})\/posicao$/);
    if (lg) return await posicaoLocalRoute(req, res, url, lg[1]);
    const lc = p.match(/^\/api\/receb-locais(?:\/([^/]+))?$/);
    if (lc) return await locaisRoute(req, res, url, lc[1]);
    const rr = p.match(/^\/api\/recebimentos(?:\/([^/]+))?$/);
    if (rr) return await recebRoute(req, res, url, rr[1]);
    const mm = p.match(/^\/api\/modelos(?:\/([^/]+))?(?:\/(restaurar))?$/);
    if (mm) return await modeloRoute(req, res, url, mm[1], mm[2]);
    const la2 = p.match(/^\/api\/laudos\/([^/]+)\/(preparar|assinado|digitalizado)$/);
    if (la2) return await assinaturaLaudoRoute(req, res, url, la2[1], la2[2]);
    if (p === '/api/coleta/pacote.zip') return await pacoteColeta(req, res, url);
    const dl = p.match(/^\/api\/downloads(?:\/([^/]+)(?:\/(pacote|arquivo|trechos|baixar|interface))?)?$/);
    if (dl) return await downloadsRoute(req, res, url, dl[1], dl[2]);
    const tk = p.match(/^\/api\/assinatura\/([0-9a-f]{48})(?:\/(pdf))?$/);
    if (tk) return await ticketRoute(req, res, tk[1], tk[2]);
    const ll = p.match(/^\/api\/laudos(?:\/([^/]+))?$/);
    if (ll) return await laudoRoute(req, res, url, ll[1]);
    const m = p.match(/^\/api\/coletas\/([^/]+)\/zip$/);
    if (m && req.method === 'GET') {
      if (!canRead(req, url)) return json(res, 401, { erro: 'Token de leitura necessário.' });
      if (!ID_RE.test(m[1])) return json(res, 400, { erro: 'id inválido' });
      const meta = JSON.parse(await fsp.readFile(path.join(DIR, m[1] + '.json'), 'utf8').catch(() => 'null'));
      if (!meta) return json(res, 404, { erro: 'Coleta não encontrada.' });
      const file = path.join(DIR, m[1] + '.zip');
      const st = await fsp.stat(file);
      await audit({ acao: 'download', id: m[1], ip: ipOf(req) });
      res.writeHead(200, {
        ...SEC, 'Content-Type': 'application/zip', 'Content-Length': st.size, 'Cache-Control': 'no-store',
        'Content-Disposition': `attachment; filename="${meta.arquivo}"`, 'X-Sha256': meta.sha256,
      });
      return fs.createReadStream(file).pipe(res);
    }
    if (p.startsWith('/api/')) return json(res, 404, { erro: 'Rota não encontrada.' });
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, SEC); return res.end(); }
    return await serveStatic(req, res, url);
  } catch (e) {
    console.error(e);
    if (!res.headersSent) json(res, 500, { erro: 'Erro interno.' });
  }
});
server.requestTimeout = 15 * 60 * 1000;
seedModelos().catch(e => console.error('modelos:', e.message));
server.listen(PORT, () => {
  console.log(`Central diag ouvindo na porta ${PORT}. Dados em ${DATA}`);
  if (!UPLOAD_TOKEN) console.warn('AVISO: UPLOAD_TOKEN não definido. O recebimento de coletas está DESATIVADO.');
  if (!READ_TOKEN) console.warn('AVISO: READ_TOKEN não definido. Qualquer um na rede pode listar e baixar as coletas.');
});
