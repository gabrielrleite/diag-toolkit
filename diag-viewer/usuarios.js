'use strict';
/*
  Usuários da Central diag: login com senha, sessões e permissões por módulo.
  - Sem nenhum usuário cadastrado, vale o modo antigo (READ_TOKEN da stack, ou aberto).
  - Com usuários, o acesso é por login; o READ_TOKEN deixa de dar acesso (quem tinha o token antigo precisa entrar).
    Recuperação: apagar DATA_DIR/usuarios.json volta ao modo antigo.
  - Senhas com scrypt (sal por usuário); a sessão é um código aleatório guardado só como sha256.
  Permissões: administrador (tudo, inclusive usuários) ou por módulo: 0 = não vê, 1 = só vê, 2 = vê e altera.
*/
const fs = require('fs'), fsp = fs.promises, path = require('path'), crypto = require('crypto');

const MODULOS = [
  ['impressoras', 'Impressoras', 'Status, suprimentos, trocas, monitoramento intensivo e alertas'],
  ['estoque', 'Estoque', 'Reserva de tinta, toner e caixa'],
  ['entregas', 'Recebimentos', 'Entregas, nova entrega, importar folhas e treinamento do OCR'],
  ['cadastros', 'Cadastros', 'Locais e SELBs'],
  ['coletas', 'Remoção de hardware', 'Coletas dos PCs e downloads dos scripts'],
  ['laudos', 'Laudos e equipamentos', 'Laudos, modelos de laudo e equipamentos'],
  ['config', 'Configurações', 'Sistema (intervalos, alertas...), textos e códigos por modelo'],
  ['auditoria', 'Auditoria e arquivo', 'Quem fez o quê, e dados antigos arquivados (ping, níveis, alertas, trocas...)'],
];
const MOD_IDS = MODULOS.map(m => m[0]);
// pacotes fixos da página Downloads (o visitante vê só os escolhidos)
const PACOTES = [['app', 'App Android'], ['diagnostico', 'Diagnóstico do computador'], ['remocao', 'Remoção de hardware'], ['agente', 'Agente diag (assinatura)']];
const LOGIN_RE = /^[a-z0-9][a-z0-9._-]{1,39}$/;
const SESSAO_CURTA = 12 * 3600e3, SESSAO_LONGA = 30 * 86400e3;

function criar(DATA, writeJsonAtomic) {
  const ARQ = path.join(DATA, 'usuarios.json'), ARQ_SES = path.join(DATA, 'sessoes.json');
  let db = { usuarios: [] }, sessoes = [];
  try { db = { usuarios: [], ...JSON.parse(fs.readFileSync(ARQ, 'utf8')) }; } catch { /* sem usuários: modo antigo */ }
  try { sessoes = JSON.parse(fs.readFileSync(ARQ_SES, 'utf8')) || []; } catch { /* nenhuma */ }
  const sha = t => crypto.createHash('sha256').update(String(t)).digest('hex');
  const salvar = () => writeJsonAtomic(ARQ, db);
  let gravarSes = null;
  // sessões: gravadas no máximo a cada 5 s (o "último uso" muda a cada pedido)
  const salvarSes = () => { if (gravarSes) return; gravarSes = setTimeout(() => { gravarSes = null; writeJsonAtomic(ARQ_SES, sessoes).catch(e => console.error('sessões:', e.message)); }, 5000); gravarSes.unref(); };

  const hashSenha = senha => new Promise((ok, erro) => {
    const sal = crypto.randomBytes(16);
    crypto.scrypt(String(senha), sal, 64, { N: 16384, r: 8, p: 1 }, (e, h) => e ? erro(e) : ok(`scrypt$16384$${sal.toString('hex')}$${h.toString('hex')}`));
  });
  const conferir = (senha, guardado) => new Promise(ok => {
    const [alg, N, sal, h] = String(guardado || '').split('$');
    if (alg !== 'scrypt' || !sal || !h) return ok(false);
    crypto.scrypt(String(senha), Buffer.from(sal, 'hex'), 64, { N: +N, r: 8, p: 1 }, (e, x) => ok(!e && crypto.timingSafeEqual(x, Buffer.from(h, 'hex'))));
  });
  const senhaOk = s => typeof s === 'string' && s.length >= 6 && s.length <= 200;
  const publico = u => u && { id: u.id, login: u.login, nome: u.nome, admin: !!u.admin, perm: u.admin ? Object.fromEntries(MOD_IDS.map(m => [m, 2])) : { ...u.perm },
    ativo: u.ativo !== false, criadoEm: u.criadoEm, ultimoAcesso: u.ultimoAcesso || null, trocarSenha: !!u.trocarSenha };
  const limparPerm = p => Object.fromEntries(MOD_IDS.map(m => [m, [0, 1, 2].includes(+(p || {})[m]) ? +(p || {})[m] : 0]));
  const ativos = () => db.usuarios.filter(u => u.ativo !== false);
  // ---- visitante: entra sem conta própria (com senha opcional); vê só o que foi liberado (módulos, downloads, pacotes)
  const vis = () => ({ ativo: false, perm: {}, downloads: [], pacotes: [], horas: 8, ...(db.visitante || {}) });
  const publicoVis = () => { const v = vis(); return { id: 'visitante', login: 'visitante', nome: 'Visitante', admin: false, visitante: true, perm: limparPerm(v.perm), downloads: [...v.downloads], pacotes: [...v.pacotes], ativo: v.ativo, trocarSenha: false }; };
  const admins = () => ativos().filter(u => u.admin);

  // ---- tentativas erradas: 5 por login+IP em 15 min bloqueiam por 15 min; 30 por IP
  const falhas = new Map();
  const bloqueado = chave => { const f = falhas.get(chave); return f && f.n >= (chave.startsWith('ip:') ? 30 : 5) && Date.now() - f.t < 15 * 60e3; };
  const falhou = chave => { const f = falhas.get(chave); falhas.set(chave, f && Date.now() - f.t < 15 * 60e3 ? { n: f.n + 1, t: f.t } : { n: 1, t: Date.now() }); };

  return {
    MODULOS, MOD_IDS,
    temUsuarios: () => ativos().length > 0,
    lista: () => db.usuarios.map(publico),
    // sessão pelo código enviado (X-Token ou ?token=); renova o prazo de quem marcou "lembrar"
    daSessao(token) {
      if (!token || token.length < 40) return null;
      const h = sha(token), s = sessoes.find(x => x.h === h);
      if (!s) return null;
      const agora = Date.now();
      if (s.expira < agora) { sessoes = sessoes.filter(x => x !== s); salvarSes(); return null; }
      if (s.uid === 'visitante') { // desativar o visitante encerra essas sessões
        if (!vis().ativo) return null;
        if (agora - (s.ultimo || 0) > 60e3) { s.ultimo = agora; salvarSes(); } // sem renovar: dura o tempo definido
        return publicoVis();
      }
      const u = db.usuarios.find(x => x.id === s.uid && x.ativo !== false);
      if (!u) return null;
      if (agora - (s.ultimo || 0) > 60e3) { s.ultimo = agora; s.expira = agora + (s.lembrar ? SESSAO_LONGA : SESSAO_CURTA); u.ultimoAcesso = new Date(agora).toISOString(); salvarSes(); }
      return publico(u);
    },
    visitanteDisponivel: () => vis().ativo && ativos().length > 0,
    visitanteComSenha: () => !!vis().hash,
    visitanteConfig: () => { const v = vis(); return { ativo: v.ativo, comSenha: !!v.hash, perm: limparPerm(v.perm), downloads: v.downloads, pacotes: v.pacotes, horas: v.horas,
      sessoes: sessoes.filter(x => x.uid === 'visitante' && x.expira > Date.now()).length }; },
    // {ativo, senha ('' tira; undefined mantém), perm, downloads: [ids], pacotes: [ids], horas}
    async salvarVisitante(b, idsDownloads) {
      const v = vis();
      const horas = Math.max(1, Math.min(720, Math.round(+b.horas || v.horas || 8)));
      const novo = { ativo: !!b.ativo, perm: limparPerm(b.perm), horas,
        downloads: [...new Set((Array.isArray(b.downloads) ? b.downloads : []).filter(id => idsDownloads.includes(id)))],
        pacotes: [...new Set((Array.isArray(b.pacotes) ? b.pacotes : []).filter(id => PACOTES.some(p => p[0] === id)))], hash: v.hash };
      if (typeof b.senha === 'string') { if (!b.senha) delete novo.hash; else if (!senhaOk(b.senha)) return { erro: 'Senha do visitante: pelo menos 6 caracteres (ou vazia, sem senha).' }; else novo.hash = await hashSenha(b.senha); }
      // mudou o que pode, a senha ou desativou: as sessões de visitante abertas caem
      sessoes = sessoes.filter(x => x.uid !== 'visitante'); await writeJsonAtomic(ARQ_SES, sessoes);
      db.visitante = novo; await salvar();
      return { visitante: this.visitanteConfig() };
    },
    async entrarVisitante(senha, ip, ua) {
      const v = vis(), k = 'visitante|' + ip;
      if (!v.ativo || !ativos().length) return { erro: 'O acesso de visitante está desligado.', codigo: 403 };
      if (bloqueado(k)) return { erro: 'Muitas tentativas erradas. Aguarde 15 minutos.', codigo: 429 };
      if (v.hash && !(await conferir(senha, v.hash))) { falhou(k); return { erro: 'Senha de visitante incorreta.', codigo: 401 }; }
      const token = crypto.randomBytes(32).toString('hex'), agora = Date.now();
      sessoes.push({ h: sha(token), uid: 'visitante', criada: agora, ultimo: agora, expira: agora + v.horas * 3600e3, lembrar: false, ip, ua: String(ua || '').slice(0, 120) });
      sessoes = sessoes.filter(s => s.expira > agora).slice(-2000);
      await writeJsonAtomic(ARQ_SES, sessoes);
      return { token, usuario: publicoVis() };
    },
    async entrar(login, senha, lembrar, ip, ua) {
      const l = String(login || '').trim().toLowerCase(), k1 = 'l:' + l + '|' + ip, k2 = 'ip:' + ip;
      if (bloqueado(k1) || bloqueado(k2)) return { erro: 'Muitas tentativas erradas. Aguarde 15 minutos.', codigo: 429 };
      if (l === 'visitante') return this.entrarVisitante(senha, ip, ua); // "visitante" no campo de usuário também entra
      const u = db.usuarios.find(x => x.login === l && x.ativo !== false);
      // confere a senha mesmo sem usuário (mesmo tempo de resposta)
      const ok = await conferir(senha, u ? u.hash : 'scrypt$16384$' + '00'.repeat(16) + '$' + '00'.repeat(64));
      if (!u || !ok) { falhou(k1); falhou(k2); return { erro: 'Usuário ou senha incorretos.', codigo: 401 }; }
      falhas.delete(k1);
      const token = crypto.randomBytes(32).toString('hex'), agora = Date.now();
      sessoes.push({ h: sha(token), uid: u.id, criada: agora, ultimo: agora, expira: agora + (lembrar ? SESSAO_LONGA : SESSAO_CURTA), lembrar: !!lembrar, ip, ua: String(ua || '').slice(0, 120) });
      sessoes = sessoes.filter(s => s.expira > agora).slice(-2000);
      u.ultimoAcesso = new Date(agora).toISOString();
      await writeJsonAtomic(ARQ_SES, sessoes); await salvar();
      return { token, usuario: publico(u) };
    },
    async sair(token) { const h = sha(token); sessoes = sessoes.filter(s => s.h !== h); await writeJsonAtomic(ARQ_SES, sessoes); },
    // cria/altera: {login, nome, senha?, admin, perm, ativo, trocarSenha}
    async salvarUsuario(id, b) {
      const novo = !id, u = novo ? { id: crypto.randomBytes(6).toString('hex'), criadoEm: new Date().toISOString() } : db.usuarios.find(x => x.id === id);
      if (!u) return { erro: 'Usuário não encontrado.', codigo: 404 };
      const login = String(b.login ?? u.login ?? '').trim().toLowerCase(), nome = String(b.nome ?? u.nome ?? '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 80);
      if (!LOGIN_RE.test(login)) return { erro: 'Usuário: 2 a 40 letras minúsculas, números, ponto, traço ou sublinhado (sem espaço).' };
      if (db.usuarios.some(x => x.login === login && x.id !== u.id)) return { erro: `Já existe o usuário "${login}".` };
      if (login === 'visitante') return { erro: '"visitante" é reservado para o acesso de visitante.' };
      if (!nome) return { erro: 'Informe o nome.' };
      if (novo && !senhaOk(b.senha)) return { erro: 'Senha de pelo menos 6 caracteres.' };
      if (!novo && b.senha && !senhaOk(b.senha)) return { erro: 'Senha de pelo menos 6 caracteres.' };
      const admin = !!(b.admin ?? u.admin), ativo = b.ativo === undefined ? u.ativo !== false : !!b.ativo;
      // não deixa o sistema sem administrador ativo
      if (!novo && u.admin && u.ativo !== false && (!admin || !ativo) && admins().length <= 1) return { erro: 'É o único administrador ativo: crie outro antes de tirar o acesso geral ou desativar.' };
      Object.assign(u, { login, nome, admin, perm: limparPerm(b.perm ?? u.perm), ativo, trocarSenha: b.senha ? !!b.trocarSenha : !!u.trocarSenha, atualizadoEm: new Date().toISOString() });
      if (b.senha) { u.hash = await hashSenha(b.senha); if (!novo) sessoes = sessoes.filter(s => s.uid !== u.id); } // senha nova encerra as sessões
      if (!ativo) sessoes = sessoes.filter(s => s.uid !== u.id);
      if (novo) db.usuarios.push(u);
      await salvar(); await writeJsonAtomic(ARQ_SES, sessoes);
      return { usuario: publico(u) };
    },
    async excluir(id) {
      const u = db.usuarios.find(x => x.id === id);
      if (!u) return { erro: 'Usuário não encontrado.', codigo: 404 };
      if (u.admin && u.ativo !== false && admins().length <= 1) return { erro: 'É o único administrador ativo: não dá para excluir.' };
      db.usuarios = db.usuarios.filter(x => x !== u); sessoes = sessoes.filter(s => s.uid !== id);
      await salvar(); await writeJsonAtomic(ARQ_SES, sessoes);
      return { ok: true, login: u.login };
    },
    // o próprio usuário troca a senha (confere a atual)
    async trocarSenha(id, atual, nova, tokenAtual) {
      const u = db.usuarios.find(x => x.id === id);
      if (!u || !(await conferir(atual, u.hash))) return { erro: 'Senha atual incorreta.', codigo: 400 };
      if (!senhaOk(nova)) return { erro: 'Senha nova de pelo menos 6 caracteres.' };
      u.hash = await hashSenha(nova); u.trocarSenha = false; u.atualizadoEm = new Date().toISOString();
      const h = sha(tokenAtual); sessoes = sessoes.filter(s => s.uid !== id || s.h === h); // outras sessões saem
      await salvar(); await writeJsonAtomic(ARQ_SES, sessoes);
      return { ok: true };
    },
    sessoesDe: id => sessoes.filter(s => s.uid === id && s.expira > Date.now()).length,
  };
}

// ---- de que módulo é cada rota da API, e o nível exigido (GET = ver; o resto = alterar)
// "de": a rota serve a vários módulos (ex.: a lista de SELBs aparece em Impressoras e Entregas): basta um deles
function regraDaRota(p, metodo) {
  const ver = metodo === 'GET' || metodo === 'HEAD';
  const r = (mods, nivel = ver ? 1 : 2) => ({ mods: [].concat(mods), nivel });
  if (/^\/api\/(coletas|coleta\/)/.test(p)) return r('coletas');
  if (/^\/api\/(laudos|modelos)(\/|$)/.test(p)) return r('laudos');
  if (/^\/api\/estoque(\/|$)/.test(p)) return r('estoque');
  if (/^\/api\/suprimentos\/intensivo$/.test(p) || /^\/api\/monitor\/(pausa|alerta-teste)$/.test(p)) return r('impressoras');
  if (/^\/api\/monitor\/verificar$/.test(p) || /^\/api\/suprimentos\/ler$/.test(p)) return r('impressoras', 1); // só dispara uma verificação
  if (/^\/api\/suprimentos\/codigos$/.test(p) && !ver) return r(['impressoras', 'estoque']);
  if (/^\/api\/(suprimentos|monitor)(\/|$)/.test(p)) return ver ? r(['impressoras', 'estoque', 'cadastros', 'entregas']) : r('impressoras');
  if (/^\/api\/(receb-selbs|receb-locais|endereco)(\/|$)/.test(p)) return ver ? r(['cadastros', 'impressoras', 'entregas', 'estoque']) : r('cadastros');
  if (/^\/api\/(recebimentos|receb-entrega-campos|ocr|treino)(\/|$)/.test(p)) {
    if (p === '/api/receb-entrega-campos' && !ver) return r(['entregas', 'config']);
    return r('entregas');
  }
  if (p === '/api/receb-textos') return ver ? { mods: [], nivel: 0 } : r('config'); // textos da interface: todos leem
  if (p === '/api/config') return r('config');
  // downloads personalizados: baixar = Remoção de hardware (página Downloads); criar/editar = Configurações
  if (/^\/api\/downloads(\/|$)/.test(p)) return ver ? r(['coletas', 'config']) : r('config');
  if (p === '/api/auditoria' || /^\/api\/arquivo(\/|$)/.test(p)) return r('auditoria');
  return null; // sem regra: só precisa estar logado
}

// visitante: downloads só os liberados (lista e baixar), pacotes fixos só os escolhidos; o resto segue os módulos.
// true = pode, false = não pode, null = segue a regra normal do módulo
function regraVisitante(p, metodo, url, u) {
  if (!u || !u.visitante) return null;
  if (/^\/api\/(usuarios|config|auditoria|arquivo)(\/|$)/.test(p)) return false;
  const dl = p.match(/^\/api\/downloads(?:\/([0-9a-f]{10})(?:\/(baixar))?)?$/);
  if (/^\/api\/downloads(\/|$)/.test(p)) {
    if (metodo !== 'GET' || !dl) return false;
    if (!dl[1]) return true; // a lista já vem filtrada
    return dl[2] === 'baixar' && u.downloads.includes(dl[1]);
  }
  if (p === '/api/coleta/pacote.zip') return u.pacotes.includes(url.searchParams.get('tipo') === 'diagnostico' ? 'diagnostico' : 'remocao');
  return null;
}

module.exports = { criar, regraDaRota, regraVisitante, MODULOS, MOD_IDS, PACOTES };
