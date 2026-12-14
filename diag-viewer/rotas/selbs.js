'use strict';
/*
  Cadastro dos SELBs (impressoras, multifuncionais e scanners): modelo, cores, tipo de suprimento, IP e
  comunidade SNMP. IP novo ou alterado dispara uma verificação do monitoramento.
  Dados em DATA/recebimentos/selbs.json. Rotas: GET /api/receb-selbs, PUT/DELETE /api/receb-selbs/:selb.
*/
const fsp = require('fs').promises;
const path = require('path');
const { RDIR, audit, chaveSelbRec, ipOf, json, readJsonBody, txt, withLock, writeJsonAtomic } = require('../lib/base');
const { canRead } = require('../lib/acesso');
const { RecebOCR } = require('./recebimentos');
const { garantirLocais } = require('./locais');
const mMonitor = () => require('./monitor'); // carregado depois deste (evita ciclo): rodadaMonitor
const mColetores = () => require('./coletores'); // idem: unidade, cadastroMudou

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
    // impressora de outra rede (unidade com coletor): o IP vale só lá; a Central nunca chama esse IP
    coletor: /^[0-9a-f]{10}$/.test(t('coletor', 10)) ? t('coletor', 10) : '',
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
      // IP repetido só conta na mesma rede (rede principal, ou a mesma unidade)
      if (novo.coletor && !mColetores().unidade(novo.coletor)) return { code: 400, erro: 'Unidade (coletor) não encontrada.' };
      const outro = novo.ip && db.selbs.find((x, k) => k !== i && x.ip === novo.ip && (x.coletor || '') === novo.coletor);
      if (outro && (i < 0 || db.selbs[i].ip !== novo.ip || (db.selbs[i].coletor || '') !== novo.coletor)) return { code: 409, erro: `O IP ${novo.ip} já é do SELB ${outro.selb}${novo.coletor ? ' nesta unidade' : ''}.` };
      const mudouUnidade = i < 0 ? !!novo.coletor : (db.selbs[i].coletor || '') !== novo.coletor || (novo.coletor && db.selbs[i].ip !== novo.ip);
      if (i >= 0) db.selbs[i] = novo; else db.selbs.push(novo);
      await writeJsonAtomic(SELBS_FILE, db);
      if (!novo.coletor) setTimeout(() => mMonitor().rodadaMonitor().catch(() => {}), 500); // IP novo/alterado: verifica logo
      if (mudouUnidade || (i >= 0 && db.selbs[i].coletor)) mColetores().cadastroMudou(); // lista nova para o coletor da unidade
      return { code: 200, obj: novo, audit: { acao: 'selb_cadastrado', selb } };
    }
    if (req.method === 'DELETE') {
      if (i < 0) return { code: 404, erro: 'SELB sem cadastro.' };
      const [rem] = db.selbs.splice(i, 1);
      if (rem.coletor) mColetores().cadastroMudou();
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

Object.assign(module.exports, {
  SELBS_FILE, lerSelbsCad, selbsRoute,
});
