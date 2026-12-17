'use strict';
/*
  Coletores das unidades (impressoras fora da rede da Central): um PC sempre ligado na unidade roda o coletor
  (web/coletor/coletor-impressoras.ps1), que lê por SNMP e ping as impressoras daquela unidade e envia o resultado
  cifrado (coletor-cifra.js). A Central NUNCA chama esses IPs: o mesmo IP pode existir na rede principal e em outras
  unidades, por isso o IP vale só dentro da unidade (selbs.json: campo coletor).
  Caminho dos dados: direto (POST /coletor/:id, quando o PC alcança a Central) ou pela caixa postal ntfy (tópico
  secreto da unidade; a Central lê a cada 2 min). A lista de impressoras volta ao coletor cifrada: na resposta do POST
  direto e no tópico "<tópico>-cfg" (publicado quando muda e a cada 6 h; o ntfy guarda por 12 h).
  Dados em DATA/coletores.json. Rotas: /api/coletores[/:id][/pacote.zip|/chave] (cadastro) e POST /coletor/:id (envio).
*/
const fs = require('fs');
const fsp = require('fs').promises;
const path = require('path');
const crypto = require('crypto');
const { DATA, WEB, audit, baseUrl, criarZip, ipOf, json, lerCorpo, readJsonBody, txt, withLock, writeJsonAtomic } = require('../lib/base');
const { CFG } = require('../lib/config');
const config = require('../lib/config');
const cifra = require('../coletor-cifra');
const snmp = require('../snmp');
const { lerSelbsCad } = require('./selbs');
const mMonitor = () => require('./monitor'); // carregados depois deste (evita ciclo)
const mSup = () => require('./suprimentos');

const ARQ = path.join(DATA, 'coletores.json');
const PASTA_SCRIPTS = path.join(WEB, 'coletor');
let db = { unidades: [] };
try { db = { unidades: [], ...JSON.parse(fs.readFileSync(ARQ, 'utf8')) }; } catch { /* primeira vez */ }
const salvar = () => writeJsonAtomic(ARQ, db);
const vistos = new Map(); // id -> Set de n (envelopes já recebidos, para não processar repetido)
const ntfyBase = () => String(CFG.coletorNtfy || 'https://ntfy.sh').replace(/\/+$/, '');
const intervaloMin = () => CFG.coletorMin || 15;
// sem notícias: passou de 3 intervalos (+5 min de folga da caixa postal) sem envio
const atrasado = u => !u.ultimo || Date.now() - Date.parse(u.ultimo.em) > (3 * intervaloMin() + 5) * 60000;
const publico = (u, selbs) => ({ id: u.id, nome: u.nome, criadoEm: u.criadoEm, ultimo: u.ultimo || null, semNoticias: atrasado(u), erroCaixa: u.erroCaixa || '',
  impressoras: selbs.filter(c => c.coletor === u.id).map(c => ({ selb: c.selb, ip: c.ip })) });
const unidade = id => db.unidades.find(u => u.id === id);
function situacao(id) { const u = unidade(id); return u ? { nome: u.nome, ultimo: u.ultimo ? u.ultimo.em : null, semNoticias: atrasado(u) } : null; }

// lista de impressoras que o coletor deve ler (vai cifrada para ele)
async function configDe(u) {
  const imps = (await lerSelbsCad()).selbs.filter(c => c.coletor === u.id && mMonitor().ipOk(c.ip))
    .map(c => ({ selb: c.selb, ip: c.ip, comunidade: c.comunidade || config.SNMP_COMUNIDADE }));
  return { tipo: 'config', t: new Date().toISOString(), n: crypto.randomBytes(8).toString('hex'), unidade: u.nome, intervaloMin: intervaloMin(), impressoras: imps };
}

// ---- envelope recebido (direto ou da caixa postal)
async function receber(env, via, ipCli) {
  const id = cifra.idDe(env), u = id && unidade(id);
  if (!u) throw Object.assign(new Error('coletor desconhecido'), { codigo: 404 });
  let dados;
  try { dados = cifra.abrir(env, u.chave).dados; } catch (e) { throw Object.assign(new Error(e.message), { codigo: 403 }); }
  const t = Date.parse(dados.t), agora = Date.now();
  if (!(t > agora - 3 * 86400000 && t < agora + 3600000)) throw Object.assign(new Error('envio fora do prazo (relógio do PC errado ou envio antigo)'), { codigo: 422 });
  // envios já recebidos (os últimos 300 ficam gravados: depois de reiniciar, um envio repetido também é recusado)
  const vs = vistos.get(id) || vistos.set(id, new Set(u.vistos || [])).get(id), n = String(dados.n || '');
  if (!/^[0-9a-f]{8,64}$/i.test(n)) throw Object.assign(new Error('envio sem identificação'), { codigo: 400 });
  if (vs.has(n)) return { u, repetido: true };
  vs.add(n); if (vs.size > 300) vs.delete(vs.values().next().value);
  if (dados.tipo === 'leitura') await processarLeitura(u, dados);
  await withLock('coletores', async () => {
    u.vistos = [...vs];
    u.ultimo = { em: new Date().toISOString(), envio: dados.t, via, pc: txt(dados.pc, 60), versao: txt(dados.versao, 20), ipPc: via === 'direto' ? ipCli : '',
      impressoras: Array.isArray(dados.impressoras) ? dados.impressoras.length : 0, parte: dados.parte || null };
    await salvar();
  });
  return { u };
}
// valores SNMP enviados pelo coletor: [[oid, tipo, valor]] (i número, s bytes base64, o OID, n nulo/fim)
function valoresDe(vbs) {
  const m = new Map();
  for (const v of (Array.isArray(vbs) ? vbs : []).slice(0, 3000)) {
    if (!Array.isArray(v) || !/^[0-9.]{3,200}$/.test(String(v[0]))) continue;
    const [o, tipo, x] = v;
    m.set(o, tipo === 'i' ? Number(x) : tipo === 's' ? Buffer.from(String(x || ''), 'base64') : tipo === 'o' ? String(x) : null);
  }
  return m;
}
async function processarLeitura(u, d) {
  const cads = (await lerSelbsCad()).selbs.filter(c => c.coletor === u.id);
  const linhas = [];
  for (const imp of (Array.isArray(d.impressoras) ? d.impressoras : []).slice(0, 200)) {
    const c = cads.find(x => x.ip === imp.ip);
    if (!c) continue; // tirada do cadastro (ou de outra unidade): ignora
    const quando = Date.parse(imp.t) > Date.now() - 3 * 86400000 && Date.parse(imp.t) < Date.now() + 3600000 ? new Date(imp.t).toISOString() : new Date(d.t).toISOString();
    // erros (atolamento, sem papel...) pelo estado/alertas SNMP que o coletor leu (coletor 1.1 ou mais novo)
    const vals = imp.snmp && Array.isArray(imp.snmp.vbs) ? valoresDe(imp.snmp.vbs) : null;
    const erros = vals && [...vals.keys()].some(o => o.startsWith(snmp.EST.devStatus) || o.startsWith(snmp.EST.errState) || o.startsWith('1.3.6.1.2.1.43.18.1.1')) ? snmp.interpretarEstado(vals).erros : null;
    if (typeof imp.online === 'boolean') await mMonitor().estadoDoColetor(c, { online: imp.online, ms: Number.isFinite(imp.ms) ? Math.round(imp.ms) : null, via: txt(imp.via, 20) || 'coletor', quando, erros });
    let r = null;
    if (imp.snmp && Array.isArray(imp.snmp.vbs)) {
      try { r = { ...snmp.interpretar(imp.snmp.versao === 'v1' ? 'v1' : 'v2c', valoresDe(imp.snmp.vbs)), lidoEm: quando, ip: c.ip, via: 'coletor' }; }
      catch (e) { r = { ok: false, ip: c.ip, erro: e.message, sysDescr: e.sysDescr || '', lidoEm: quando, via: 'coletor' }; }
    } else if (imp.erroSnmp) r = { ok: false, ip: c.ip, erro: 'coletor da unidade: ' + txt(imp.erroSnmp, 300), lidoEm: quando, via: 'coletor' };
    if (r) { const { linha } = await mSup().processarLeitura(c, r); if (linha) linhas.push(linha); }
  }
  if (linhas.length || d.impressoras) await mSup().gravarLeiturasColetor(linhas);
}

// ---- caixa postal (ntfy): lê os envios e publica a lista de impressoras
async function lerCaixaPostal() {
  for (const u of [...db.unidades]) {
    let txtResp;
    try {
      const r = await fetch(`${ntfyBase()}/${u.topico}/json?poll=1&since=${encodeURIComponent(u.ntfyDesde || '12h')}`, { signal: AbortSignal.timeout(20000), headers: { 'User-Agent': 'CentralDiag/1.0' } });
      if (!r.ok) throw new Error('caixa postal ' + r.status);
      txtResp = await r.text();
    } catch (e) { u.erroCaixa = e.message; continue; }
    u.erroCaixa = '';
    for (const l of txtResp.split('\n')) {
      let m; try { m = JSON.parse(l); } catch { continue; }
      if (m.event !== 'message' || !m.id) continue;
      try { await receber(m.message, 'caixa postal', ''); } catch (e) { if (e.codigo !== 404) console.error(`coletor ${u.nome}:`, e.message); }
      u.ntfyDesde = m.id;
    }
    await publicarConfig(u).catch(e => { u.erroCaixa = 'publicar a lista: ' + e.message; });
  }
  await withLock('coletores', salvar);
}
async function publicarConfig(u, forcar = false) {
  const cfg = await configDe(u), hash = crypto.createHash('sha256').update(JSON.stringify([cfg.intervaloMin, cfg.impressoras, cfg.unidade])).digest('hex').slice(0, 16);
  if (!forcar && hash === u.cfgHash && Date.now() - Date.parse(u.cfgEm || 0) < 6 * 3600000) return;
  const r = await fetch(`${ntfyBase()}/${u.topico}-cfg`, { method: 'POST', body: cifra.fechar(u.id, u.chave, cfg), signal: AbortSignal.timeout(20000), headers: { 'User-Agent': 'CentralDiag/1.0' } });
  if (!r.ok) throw new Error('caixa postal ' + r.status);
  u.cfgHash = hash; u.cfgEm = new Date().toISOString();
}
// a cada 2 min (sem unidades, a cada 10); COLETOR_POLL_S só para os testes automáticos
config.ciclo('coletores', () => (+process.env.COLETOR_POLL_S * 1000) || (db.unidades.length ? 2 : 10) * 60000, lerCaixaPostal);

// ---- envio direto: POST /coletor/:id (sem login: vale a assinatura do envelope). Responde com a lista cifrada.
async function envioDiretoRoute(req, res, id) {
  if (req.method !== 'POST') { req.resume(); return json(res, 405, { erro: 'Método não permitido.' }); }
  let corpo; try { corpo = (await lerCorpo(req, 256 * 1024)).toString('utf8'); } catch { return json(res, 413, { erro: 'Envio grande demais.' }); }
  if (cifra.idDe(corpo) !== id) return json(res, 400, { erro: 'Envelope inválido.' });
  try {
    const { u, repetido } = await receber(corpo, 'direto', ipOf(req));
    return json(res, 200, { ok: true, repetido: !!repetido, config: cifra.fechar(u.id, u.chave, await configDe(u)) });
  } catch (e) { return json(res, e.codigo || 500, { erro: e.message }); }
}

// ---- cadastro das unidades (Impressoras › Unidades): ver = impressoras 1; alterar e baixar o pacote = impressoras 2
const novaChave = () => crypto.randomBytes(32).toString('base64');
async function coletoresRoute(req, res, url, id, acao) {
  const ip = ipOf(req);
  if (req.method === 'GET' && !id) { req.resume(); const selbs = (await lerSelbsCad()).selbs; return json(res, 200, { intervaloMin: intervaloMin(), caixaPostal: ntfyBase(), unidades: db.unidades.map(u => publico(u, selbs)) }); }
  if (id && !cifra.ID_RE.test(id)) { req.resume(); return json(res, 400, { erro: 'id inválido' }); }
  const u = id && unidade(id);
  if (id && !u) { req.resume(); return json(res, 404, { erro: 'Unidade não encontrada.' }); }
  if (acao === 'pacote.zip' && req.method === 'GET') {
    req.resume();
    const cfg = [`ID=${u.id}`, `CHAVE=${u.chave}`, `TOPICO=${u.topico}`, `CAIXA=${ntfyBase()}`, `SERVIDOR=${baseUrl(req)}`, `UNIDADE=${u.nome.replace(/[\r\n]/g, ' ')}`, ''].join('\r\n');
    const arquivos = [];
    for (const n of ['coletor-impressoras.ps1', 'instalar-coletor.bat', 'desinstalar-coletor.bat', 'LEIA-ME.txt']) {
      const f = path.join(PASTA_SCRIPTS, n);
      if (fs.existsSync(f)) arquivos.push({ nome: n, dados: await fsp.readFile(f) });
    }
    arquivos.push({ nome: 'coletor.cfg', dados: Buffer.from(cfg) });
    await audit({ acao: 'coletor_pacote', unidade: u.nome, id: u.id, ip });
    const zip = criarZip(arquivos), nome = 'coletor-' + u.nome.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).toLowerCase() + '.zip';
    res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': zip.length, 'Cache-Control': 'no-store', 'Content-Disposition': `attachment; filename="${nome}"`, 'X-Content-Type-Options': 'nosniff' });
    return res.end(zip);
  }
  if (req.method === 'GET') { req.resume(); return json(res, 200, publico(u, (await lerSelbsCad()).selbs)); }
  let b = {};
  if (req.method !== 'DELETE') { try { b = await readJsonBody(req, 5000); } catch { return json(res, 400, { erro: 'Dados inválidos.' }); } } else req.resume();
  const nome = txt(b.nome, 80).replace(/[\r\n\t]+/g, ' ').trim();
  const out = await withLock('coletores', async () => {
    if (!id && req.method === 'POST') {
      if (!nome) return { code: 400, erro: 'Informe o nome da unidade.' };
      if (db.unidades.some(x => x.nome.toLowerCase() === nome.toLowerCase())) return { code: 409, erro: 'Já existe uma unidade com esse nome.' };
      const n = { id: crypto.randomBytes(5).toString('hex'), nome, chave: novaChave(), topico: 'cd-' + crypto.randomBytes(12).toString('hex'), criadoEm: new Date().toISOString() };
      db.unidades.push(n); await salvar();
      return { code: 201, obj: n, audit: { acao: 'coletor_criado', unidade: nome, id: n.id } };
    }
    if (u && !acao && req.method === 'PUT') {
      if (!nome) return { code: 400, erro: 'Informe o nome da unidade.' };
      u.nome = nome; await salvar();
      return { code: 200, obj: u, audit: { acao: 'coletor_renomeado', unidade: nome, id: u.id } };
    }
    if (u && acao === 'chave' && req.method === 'POST') {
      // chave nova (pacote perdido ou PC trocado): o pacote antigo deixa de valer; baixe e instale o novo
      u.chave = novaChave(); u.topico = 'cd-' + crypto.randomBytes(12).toString('hex'); u.ntfyDesde = ''; u.cfgHash = ''; await salvar();
      return { code: 200, obj: u, audit: { acao: 'coletor_chave_nova', unidade: u.nome, id: u.id } };
    }
    if (u && !acao && req.method === 'DELETE') {
      const n = (await lerSelbsCad()).selbs.filter(c => c.coletor === u.id).length;
      if (n) return { code: 409, erro: `A unidade tem ${n} impressora(s) no cadastro. Tire-as da unidade antes de apagar.` };
      db.unidades = db.unidades.filter(x => x !== u); await salvar();
      return { code: 200, obj: { ok: true }, audit: { acao: 'coletor_apagado', unidade: u.nome, id: u.id } };
    }
    return { code: 405, erro: 'Método não permitido.' };
  });
  if (out.audit) await audit({ ...out.audit, ip });
  if (out.erro) return json(res, out.code, { erro: out.erro });
  if (out.obj && out.obj.chave) { const selbs = (await lerSelbsCad()).selbs; return json(res, out.code, publico(out.obj, selbs)); }
  return json(res, out.code, out.obj);
}
// impressora entrou/saiu de uma unidade: a lista nova vai logo para a caixa postal
function cadastroMudou() { setTimeout(() => quemFora(() => Promise.all(db.unidades.map(u => publicarConfig(u).catch(() => {}))).then(() => withLock('coletores', salvar))), 1000); }
const quemFora = fn => require('../lib/base').quem.exit(fn);

Object.assign(module.exports, {
  coletoresRoute, envioDiretoRoute, situacao, cadastroMudou, lerCaixaPostal, receber, unidade,
});
