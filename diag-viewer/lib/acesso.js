'use strict';
/*
  Login, permissões, usuários, visitante e auditoria (a parte de servidor de usuarios.js).
  - autenticar(): sessão do usuário (X-Token ou ?token=) ou, sem usuários, o READ_TOKEN antigo / modo aberto.
  - podeRegra()/canRead()/ehAdmin(): conferem o nível exigido pela rota (usuarios.js › regraDaRota).
  Rotas: /api/sessao (entrar/sair), /api/eu (+ /senha), /api/usuarios (+ /visitante), /api/auditoria
  (consulta e CSV) e /api/arquivo (meses arquivados).
*/
const fs = require('fs');
const fsp = require('fs').promises;
const {
  ARQ, AUDIT_FILE, DATA, READ_TOKEN, SEC, arquivo, audit, ipOf, json, normRec, readJsonBody, safeEq, tokenOf, txt,
  writeJsonAtomic,
} = require('./base');
const mDownloads = () => require('../rotas/downloads'); // carregado depois deste (evita ciclo): DL_DIR, DL_ID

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
// ---- acesso: com usuários cadastrados, pela sessão (login); senão, pelo READ_TOKEN da stack (ou aberto)
const contas = require('../usuarios');
const USU = contas.criar(DATA, (f, d) => writeJsonAtomic(f, d));
// Token de link: o que vai no endereço dos downloads e imagens (?token=), no lugar da sessão. Só serve para baixar
// (GET), vale 24 h e aponta para a sessão de quem pediu (sair da conta derruba os links). Fica na memória: depois de
// reiniciar o servidor, a página pega outro na próxima navegação (/api/eu).
const LINKS = new Map(), LINK_DA_SESSAO = new Map(), LINK_VALIDADE = 24 * 3600000;
function linkDaSessao(tok) {
  const agora = Date.now();
  let l = LINK_DA_SESSAO.get(tok), e = l && LINKS.get(l);
  if (!e || e.expira - agora < LINK_VALIDADE / 2) {
    for (const [k, v] of LINKS) if (v.expira < agora) { LINKS.delete(k); if (LINK_DA_SESSAO.get(v.tok) === k) LINK_DA_SESSAO.delete(v.tok); }
    l = 'L.' + require('crypto').randomBytes(24).toString('hex');
    LINKS.set(l, { tok, expira: agora + LINK_VALIDADE }); LINK_DA_SESSAO.set(tok, l);
  }
  return l;
}
function autenticar(req, url) {
  let tok = tokenOf(req, url);
  if (tok.startsWith('L.')) {
    const e = LINKS.get(tok);
    const ok = e && e.expira > Date.now() && (req.method === 'GET' || req.method === 'HEAD');
    if (!ok) return { ok: false, modo: USU.temUsuarios() ? 'usuarios' : READ_TOKEN ? 'token' : 'aberto' };
    tok = e.tok;
  }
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
  const tok = tokenOf(req, url);
  return json(res, 200, { modo: a.modo, usuario: a.usuario || null, modulos: contas.MODULOS, pacotes: contas.PACOTES,
    ...(a.usuario && tok && !tok.startsWith('L.') ? { link: linkDaSessao(tok) } : {}) });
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
    const idsDl = (await fsp.readdir(mDownloads().DL_DIR).catch(() => [])).filter(d => mDownloads().DL_ID.test(d));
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

Object.assign(module.exports, {
  USU, arquivoRoute, auditoriaRoute, autenticar, canRead, contas, ehAdmin, euRoute, nomeMod, podeRegra, sessaoRoute,
  usuariosRoute,
});
