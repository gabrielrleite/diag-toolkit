'use strict';
/*
  Configurações do sistema (Configurações › Sistema na interface).
  Cada item tem valor da interface (DATA/config.json) > variável de ambiente da stack > padrão (CFG_DEF).
  Os valores ficam em CFG e nas variáveis exportadas (MAX_BYTES, MONITOR_MIN, SNMP_PORTA...), que mudam na hora
  quando alguém salva: quem usa deve ler config.NOME no momento (não copiar o valor ao carregar o módulo).
  ciclo()/reagendar(): tarefas periódicas cujo intervalo vem da configuração (ping, suprimentos...).
  Rota: GET/PUT /api/config.
*/
const fs = require('fs');
const path = require('path');
const {
  DATA, OCR_URL, PORT, READ_TOKEN, UPLOAD_TOKEN, audit, ipOf, json, quem, readJsonBody, rotacionarAuditoria, writeJsonAtomic,
} = require('./base');
const mAcesso = () => require('./acesso'); // carregado depois deste (evita ciclo): canRead
const mSuprimentos = () => require('../rotas/suprimentos'); // carregado depois deste (evita ciclo): reagendarSup
const mApp = () => require('../rotas/app'); // carregado depois deste (evita ciclo): APP_APK_URL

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
  { k: 'alertaErro', tipo: 'bool', padrao: true, grupo: 'alertas', rotulo: 'Enviar erro da impressora (atolamento, sem papel, tampa aberta...) e quando resolve' },
  // monitoramento intensivo
  // erros das impressoras (o que o painel mostra): SNMP a cada verificação; painel web a cada erroPainelMin
  { k: 'erroAtivo', env: 'ERROS', tipo: 'bool', padrao: true, grupo: 'impressoras', rotulo: 'Identificar erros das impressoras (atolamento, sem papel, tampa aberta...) a cada verificação, pela rede (SNMP)' },
  { k: 'erroPainel', env: 'ERROS_PAINEL', tipo: 'bool', padrao: true, grupo: 'impressoras', rotulo: 'Conferir também o painel web da impressora (página de status da marca)' },
  { k: 'erroPainelMin', tipo: 'int', min: 5, max: 1440, padrao: 15, grupo: 'impressoras', un: 'min', rotulo: 'Painel web: conferir a cada' },
  // coletores das unidades (impressoras de outras redes: rotas/coletores.js)
  { k: 'coletorMin', env: 'COLETOR_MIN', tipo: 'int', min: 5, max: 240, padrao: 15, grupo: 'impressoras', un: 'min', rotulo: 'Coletores das unidades: ler as impressoras a cada', ajuda: 'O coletor recebe o valor no próximo envio.' },
  { k: 'coletorNtfy', env: 'COLETOR_NTFY', tipo: 'url', max: 300, padrao: 'https://ntfy.sh', grupo: 'impressoras', rotulo: 'Caixa postal dos coletores (ntfy)', ajuda: 'Onde os coletores sem caminho até a Central deixam os envios cifrados. Mudar exige baixar e instalar o pacote de novo nas unidades.' },
  { k: 'intMinutos', tipo: 'lista', min: 1, max: 1440, padrao: [5, 10, 15, 30, 60], grupo: 'intensivo', un: 'min', rotulo: 'Intervalos oferecidos', ajuda: 'Separados por vírgula (ex.: 5, 10, 15, 30, 60).' },
  { k: 'intMaxDias', tipo: 'int', min: 1, max: 365, padrao: 31, grupo: 'intensivo', un: 'dias', rotulo: 'Prazo máximo' },
  // mapa e endereços
  { k: 'geocodificar', env: 'GEOCODIFICAR', tipo: 'bool', padrao: true, grupo: 'mapa', rotulo: 'Procurar a posição dos locais pelo endereço (OpenStreetMap)' },
  { k: 'geocoderUrl', env: 'GEOCODER_URL', tipo: 'url', max: 300, padrao: 'https://nominatim.openstreetmap.org/search', grupo: 'mapa', rotulo: 'Serviço de busca de endereços (Nominatim)' },
  { k: 'cepUrl', env: 'CEP_URL', tipo: 'url', max: 300, padrao: 'https://viacep.com.br/ws/{cep}/json/', grupo: 'mapa', marcas: ['{cep}'], rotulo: 'Serviço de CEP', ajuda: 'Use {cep} no lugar do número.' },
  { k: 'mapaRuasUrl', env: 'MAPA_RUAS_URL', tipo: 'url', max: 300, padrao: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png', grupo: 'mapa', marcas: ['{z}', '{x}', '{y}'], rotulo: 'Imagens das ruas do mapa', ajuda: 'Use {z}, {x} e {y}.' },
  // envios
  { k: 'maxMb', env: 'MAX_MB', tipo: 'int', min: 1, max: 4096, padrao: 500, grupo: 'envios', un: 'MB', rotulo: 'Tamanho máximo de uma coleta enviada pelos PCs' },
  // backup automático (rotas/backup.js)
  { k: 'backupAtivo', env: 'BACKUP', tipo: 'bool', padrao: true, grupo: 'backup', rotulo: 'Fazer backup automático todo dia' },
  { k: 'backupHora', env: 'BACKUP_HORA', tipo: 'hora', padrao: '02:30', grupo: 'backup', rotulo: 'Horário do backup', ajuda: 'Se o servidor estiver desligado nesse horário, o backup sai assim que ele voltar.' },
  { k: 'backupDias', env: 'BACKUP_DIAS', tipo: 'int', min: 1, max: 365, padrao: 14, grupo: 'backup', un: 'dias', rotulo: 'Guardar os backups dos últimos', ajuda: 'O mais recente fica sempre, mesmo mais antigo que isso.' },
  { k: 'backupPasta', env: 'BACKUP_PASTA', tipo: 'pasta', max: 300, padrao: '', grupo: 'backup', rotulo: 'Copiar também para a pasta', ajuda: 'Caminho no servidor de um volume montado em outro disco ou no NAS (ex.: /backup). Um backup só no mesmo disco dos dados não protege se o disco falhar. Vazio = só na pasta de dados.' },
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
  if (d.tipo === 'pasta' && t && !/^\/[^\0]*$/.test(t)) throw new Error(`${d.rotulo}: use um caminho completo no servidor, começando com / (ex.: /backup).`);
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
  require('../snmp').definirLimites(CFG.limiteBaixo, CFG.limiteVazio);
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
    sistema: { porta: PORT, dados: DATA, envioAtivo: !!UPLOAD_TOKEN, leituraProtegida: !!READ_TOKEN, ocr: OCR_URL || '', apk: mApp().APP_APK_URL },
  };
}
// GET: valores, padrões e origem; PUT {valores: {chave: valor}, restaurar: [chave]}
async function configRoute(req, res, url) {
  if (!mAcesso().canRead(req, url)) { req.resume(); return json(res, 401, { erro: 'Token de leitura necessário.' }); }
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
  reagendar('monitor'); mSuprimentos().reagendarSup();
  await audit({ acao: 'configuracoes', mudou: [...new Set(mudou)], ip: ipOf(req) });
  return json(res, 200, configPayload());
}
setTimeout(() => rotacionarAuditoria().catch(e => console.error('auditoria:', e.message)), 30000).unref();
setInterval(() => rotacionarAuditoria().catch(e => console.error('auditoria:', e.message)), 6 * 3600000).unref();

Object.assign(module.exports, {
  CFG, ciclo, configRoute,
});
// valores que mudam (configuração, estado): lidos na hora por quem usa
Object.defineProperties(module.exports, {
  ALERTA_WEBHOOK: { enumerable: true, get: () => ALERTA_WEBHOOK },
  ANX_MAX: { enumerable: true, get: () => ANX_MAX },
  CEP_URL: { enumerable: true, get: () => CEP_URL },
  GEOCODER_URL: { enumerable: true, get: () => GEOCODER_URL },
  GEOCODIFICAR: { enumerable: true, get: () => GEOCODIFICAR },
  INT_MAX_DIAS: { enumerable: true, get: () => INT_MAX_DIAS },
  INT_MINUTOS: { enumerable: true, get: () => INT_MINUTOS },
  MAPA_RUAS_URL: { enumerable: true, get: () => MAPA_RUAS_URL },
  MAX_BYTES: { enumerable: true, get: () => MAX_BYTES },
  MONITOR_DIAS: { enumerable: true, get: () => MONITOR_DIAS },
  MONITOR_MIN: { enumerable: true, get: () => MONITOR_MIN },
  SNMP_COMUNIDADE: { enumerable: true, get: () => SNMP_COMUNIDADE },
  SNMP_PORTA: { enumerable: true, get: () => SNMP_PORTA },
  SUPR_DIAS: { enumerable: true, get: () => SUPR_DIAS },
  SUPR_HORAS: { enumerable: true, get: () => SUPR_HORAS },
  TROCA_ALERTA_PCT: { enumerable: true, get: () => TROCA_ALERTA_PCT },
  TROCA_MIN: { enumerable: true, get: () => TROCA_MIN },
  TROCA_SALTO: { enumerable: true, get: () => TROCA_SALTO },
});
