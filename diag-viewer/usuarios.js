'use strict';
/*
  Usuários da Central diag: login com senha, sessões e permissões por módulo.
  - Sem nenhum usuário cadastrado, vale o modo antigo (READ_TOKEN da stack, ou aberto).
  - Com usuários, o acesso é por login; o READ_TOKEN deixa de dar acesso (quem tinha o token antigo precisa entrar).
    Recuperação: apagar DATA_DIR/usuarios.json volta ao modo antigo.
  - Senhas com scrypt (sal por usuário); a sessão é um código aleatório guardado só como sha256.
  Permissões: administrador (tudo) ou por módulo e subseção: 0 = não vê, 1 = só vê, 2 = vê e altera.
*/
const fs = require('fs'), fsp = fs.promises, path = require('path'), crypto = require('crypto');

// [id, nome, descrição, subseções [id, nome, descrição]]. Permissão de cada subseção: "igual ao módulo" (sem chave)
// ou um nível próprio guardado como "modulo.sub" (nunca passa do nível do módulo).
const MODULOS = [
  ['impressoras', 'Impressoras', 'Status, suprimentos, trocas, contadores, monitoramento intensivo e alertas', [
    ['status', 'Status e histórico', 'online/fora do ar, pausas, alertas e teste de alerta'],
    ['suprimentos', 'Suprimentos', 'níveis de tinta/toner/caixa, leitura e cadastro dos cartuchos'],
    ['trocas', 'Trocas e relatórios', 'trocas registradas e relatório de trocas antecipadas'],
    ['intensivo', 'Monitoramento intensivo', 'leitura mais frequente até um prazo'],
    ['contadores', 'Contadores', 'páginas impressas por período, relatório e página da impressora'],
    ['unidades', 'Unidades (coletores)', 'impressoras de outras redes: unidades, pacote do coletor e chave']]],
  ['estoque', 'Estoque', 'Reserva de tinta, toner e caixa', [
    ['itens', 'Itens e mínimo', 'cadastrar itens, códigos e quantidade mínima'],
    ['mov', 'Entradas e saídas', 'registrar movimentações']]],
  ['entregas', 'Recebimentos', 'Entregas, nova entrega, importar folhas e treinamento do OCR', [
    ['lista', 'Entregas', 'ver, conferir e corrigir as entregas'],
    ['nova', 'Nova entrega', 'entrega com assinatura na tela'],
    ['importar', 'Importar folhas', 'folhas assinadas lidas por OCR'],
    ['treino', 'Treinamento do OCR', 'exemplos de folhas para melhorar a leitura']]],
  ['cadastros', 'Cadastros', 'Locais, SELBs e etiquetas numeradas', [
    ['locais', 'Locais', 'locais, salas, categorias, endereço e mapa'],
    ['selbs', 'SELBs', 'impressoras e equipamentos por SELB'],
    ['etiquetas', 'Etiquetas numeradas', 'imprimir lotes, vincular etiquetas e registrar reparos/serviços']]],
  ['coletas', 'Remoção de hardware', 'Coletas dos PCs e downloads dos scripts', [
    ['coletas', 'Coletas', 'coletas dos PCs, saúde e relatório técnico'],
    ['downloads', 'Página Downloads', 'scripts, app e downloads personalizados']]],
  ['laudos', 'Laudos e equipamentos', 'Laudos, modelos de laudo e equipamentos', [
    ['laudos', 'Laudos', 'laudos numerados e assinatura digital'],
    ['modelos', 'Modelos de laudo', 'campos, textos e numeração'],
    ['equip', 'Equipamentos', 'ficha (cadastro pelo celular) e histórico por patrimônio']]],
  ['rede', 'Rede', 'Varredura de IPs (nmap), só quando alguém pede, e roteadores confiáveis', [
    ['varredura', 'Varredura de IPs', 'ver as varreduras e iniciar uma numa faixa da rede interna'],
    ['roteadores', 'Roteadores confiáveis', 'cadastrar os roteadores conhecidos (pelo MAC ou IP)']]],
  ['config', 'Configurações', 'Sistema (intervalos, alertas...), textos e códigos por modelo', [
    ['sistema', 'Sistema', 'intervalos, limites, alertas, mapa e envios'],
    ['textos', 'Textos', 'nomes das abas, ajudas e campos da entrega manual'],
    ['codigos', 'Códigos por modelo', 'código do cartucho de cada modelo e cor'],
    ['downloads', 'Downloads personalizados', 'criar e editar pacotes e trechos dos .bat']]],
  ['auditoria', 'Auditoria e arquivo', 'Quem fez o quê, e dados antigos arquivados (ping, níveis, alertas, trocas...)', [
    ['auditoria', 'Auditoria', 'quem fez o quê'],
    ['arquivo', 'Arquivo', 'dados antigos arquivados']]],
  ['usuarios', 'Usuários', 'Gerenciar usuários e o visitante — nunca dá mais acesso do que o próprio, nem mexe em administradores', [
    ['usuarios', 'Usuários', 'criar, editar, desativar e excluir'],
    ['visitante', 'Acesso de visitante', 'ligar, senha, módulos e downloads do visitante']]],
];
const MOD_IDS = MODULOS.map(m => m[0]);
const SUB_IDS = MODULOS.flatMap(m => m[3].map(x => m[0] + '.' + x[0]));
// nível efetivo de "modulo" ou "modulo.sub" (a subseção sem nível próprio segue o módulo; nunca passa dele)
function nivelDe(perm, chave) {
  const p = perm || {}, [m] = String(chave).split('.'), base = +p[m] || 0;
  return chave.includes('.') && p[chave] != null ? Math.min(base, +p[chave] || 0) : base;
}
// a cabe em b: nenhum módulo/subseção de a com nível maior que em b (b === true: administrador)
const cabeEm = (a, b) => b === true || [...MOD_IDS, ...SUB_IDS].every(k => nivelDe(a, k) <= nivelDe(b, k));
// pacotes fixos da página Downloads (o visitante vê só os escolhidos)
const PACOTES = [['app', 'App Android'], ['diagnostico', 'Diagnóstico do computador'], ['remocao', 'Remoção de hardware'], ['agente', 'Agente diag (assinatura)'], ['migrar', 'Migrar Perfil']];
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
    crypto.scrypt(String(senha), Buffer.from(sal, 'hex'), 64, { N: +N, r: 8, p: 1 }, (e, x) => {
      // hash com tamanho diferente (arquivo editado à mão): timingSafeEqual lançaria erro aqui dentro e derrubaria o servidor
      const y = Buffer.from(h, 'hex');
      ok(!e && x.length === y.length && crypto.timingSafeEqual(x, y));
    });
  });
  const senhaOk = s => typeof s === 'string' && s.length >= 6 && s.length <= 200;
  const publico = u => u && { id: u.id, login: u.login, nome: u.nome, admin: !!u.admin, perm: u.admin ? Object.fromEntries(MOD_IDS.map(m => [m, 2])) : { ...u.perm },
    ocultos: limparOcultos(u.ocultos), ativo: u.ativo !== false, criadoEm: u.criadoEm, ultimoAcesso: u.ultimoAcesso || null, trocarSenha: !!u.trocarSenha };
  // ocultos por padrão: some do menu e do Início, mas o acesso continua (dá para mostrar pelo menu ou abrir o link)
  const limparOcultos = o => [...new Set((Array.isArray(o) ? o : []).filter(k => MOD_IDS.includes(k) || SUB_IDS.includes(k)))];
  const nv = v => [0, 1, 2].includes(+v) && v !== null && v !== '' ? +v : null;
  const limparPerm = p => {
    const o = Object.fromEntries(MOD_IDS.map(m => [m, nv((p || {})[m]) ?? 0]));
    for (const k of SUB_IDS) { const v = nv((p || {})[k]); if (v != null && v < o[k.split('.')[0]]) o[k] = v; } // igual ao módulo = sem chave
    return o;
  };
  // visitante: nunca usuários, configurações nem auditoria
  const permVis = p => ({ ...limparPerm(p), usuarios: 0, config: 0, auditoria: 0 });
  const ativos = () => db.usuarios.filter(u => u.ativo !== false);
  // ---- visitante: entra sem conta própria (com senha opcional); vê só o que foi liberado (módulos, downloads, pacotes)
  const vis = () => ({ ativo: false, perm: {}, downloads: [], pacotes: [], horas: 8, ...(db.visitante || {}) });
  const publicoVis = () => { const v = vis(); return { id: 'visitante', login: 'visitante', nome: 'Visitante', admin: false, visitante: true, perm: permVis(v.perm), ocultos: limparOcultos(v.ocultos), downloads: [...v.downloads], pacotes: [...v.pacotes], ativo: v.ativo, trocarSenha: false }; };
  const admins = () => ativos().filter(u => u.admin);

  // ---- tentativas erradas: 5 por login+IP em 15 min bloqueiam por 15 min; 30 por IP
  const falhas = new Map();
  const bloqueado = chave => { const f = falhas.get(chave); return f && f.n >= (chave.startsWith('ip:') ? 30 : 5) && Date.now() - f.t < 15 * 60e3; };
  const falhou = chave => {
    // tentativas antigas saem da lista (cada login digitado errado vira uma chave; sem isto a lista só cresce)
    if (falhas.size > 5000) for (const [k, v] of falhas) if (Date.now() - v.t >= 15 * 60e3) falhas.delete(k);
    const f = falhas.get(chave); falhas.set(chave, f && Date.now() - f.t < 15 * 60e3 ? { n: f.n + 1, t: f.t } : { n: 1, t: Date.now() });
  };

  return {
    MODULOS, MOD_IDS,
    usuario: id => publico(db.usuarios.find(x => x.id === id)),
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
    visitanteConfig: () => { const v = vis(); return { ativo: v.ativo, comSenha: !!v.hash, perm: permVis(v.perm), ocultos: limparOcultos(v.ocultos), downloads: v.downloads, pacotes: v.pacotes, horas: v.horas,
      sessoes: sessoes.filter(x => x.uid === 'visitante' && x.expira > Date.now()).length }; },
    // {ativo, senha ('' tira; undefined mantém), perm, downloads: [ids], pacotes: [ids], horas}
    async salvarVisitante(b, idsDownloads) {
      const v = vis();
      const horas = Math.max(1, Math.min(720, Math.round(+b.horas || v.horas || 8)));
      const novo = { ativo: !!b.ativo, perm: permVis(b.perm), ocultos: limparOcultos(b.ocultos), horas,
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
      const l = String(login || '').trim().toLowerCase().slice(0, 100), k1 = 'l:' + l + '|' + ip, k2 = 'ip:' + ip;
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
      Object.assign(u, { login, nome, admin, perm: limparPerm(b.perm ?? u.perm), ocultos: limparOcultos(b.ocultos ?? u.ocultos), ativo, trocarSenha: b.senha ? !!b.trocarSenha : !!u.trocarSenha, atualizadoEm: new Date().toISOString() });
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

// ---- de que módulo (ou "modulo.subseção") é cada rota da API, e o nível exigido (GET = ver; o resto = alterar).
// Várias chaves: a rota serve a vários lugares (ex.: a lista de SELBs aparece em Impressoras e Entregas): basta uma.
// Chave só com o módulo: vale o nível do módulo (leituras compartilhadas).
function regraDaRota(p, metodo) {
  const ver = metodo === 'GET' || metodo === 'HEAD';
  const r = (mods, nivel = ver ? 1 : 2) => ({ mods: [].concat(mods), nivel });
  if (/^\/api\/usuarios\/visitante$/.test(p)) return r('usuarios.visitante');
  if (/^\/api\/usuarios(\/|$)/.test(p)) return ver ? r(['usuarios.usuarios', 'usuarios.visitante']) : r('usuarios.usuarios');
  if (p === '/api/coleta/pacote.zip') return r('coletas.downloads');
  if (/^\/api\/(coletas|coleta\/)/.test(p)) return r('coletas.coletas');
  if (/^\/api\/modelos(\/|$)/.test(p)) return ver ? r(['laudos.modelos', 'laudos.laudos']) : r('laudos.modelos');
  if (/^\/api\/laudos(\/|$)/.test(p)) return ver ? r(['laudos.laudos', 'laudos.equip']) : r('laudos.laudos');
  if (/^\/api\/estoque(\/|$)/.test(p)) return ver ? r('estoque') : r(/\/mov$/.test(p) ? 'estoque.mov' : 'estoque.itens');
  if (/^\/api\/coletores\/[^/]+\/pacote\.zip$/.test(p)) return r('impressoras.unidades', 2); // o pacote leva a chave da unidade
  if (/^\/api\/coletores(\/|$)/.test(p)) return ver ? r(['impressoras', 'cadastros']) : r('impressoras.unidades');
  if (/^\/api\/suprimentos\/intensivo$/.test(p)) return r('impressoras.intensivo');
  if (/^\/api\/suprimentos\/contadores(\/pagina)?$/.test(p)) return r('impressoras.contadores');
  if (/^\/api\/monitor\/(pausa|alerta-teste)$/.test(p)) return r('impressoras.status');
  if (/^\/api\/monitor\/status-paginas$/.test(p) && !ver) return r('impressoras.status');
  if (/^\/api\/monitor\/verificar$/.test(p)) return r('impressoras.status', 1); // só dispara uma verificação
  if (/^\/api\/suprimentos\/ler$/.test(p)) return r(['impressoras.suprimentos', 'impressoras.intensivo'], 1);
  if (/^\/api\/suprimentos\/codigos$/.test(p) && !ver) return r(['config.codigos', 'impressoras.suprimentos', 'estoque.itens']);
  if (/^\/api\/suprimentos\/trocas$/.test(p) && !ver) return r('impressoras.trocas');
  if (/^\/api\/(suprimentos|monitor)(\/|$)/.test(p)) return ver ? r(['impressoras', 'estoque', 'cadastros', 'entregas']) : r(/^\/api\/monitor/.test(p) ? 'impressoras.status' : 'impressoras.suprimentos');
  if (/^\/api\/(receb-selbs|receb-locais|endereco)(\/|$)/.test(p)) return ver ? r(['cadastros', 'impressoras', 'entregas', 'estoque']) : r(/^\/api\/receb-selbs/.test(p) ? 'cadastros.selbs' : 'cadastros.locais');
  if (p === '/api/receb-entrega-campos') return ver ? r('entregas') : r(['entregas.nova', 'config.textos']);
  if (p === '/api/recebimentos/manual') return r('entregas.nova');
  if (p === '/api/recebimentos/lote') return r('entregas.lista');
  if (/^\/api\/ocr(\/|$)/.test(p)) return r(['entregas.importar', 'entregas.treino'], 1);
  if (/^\/api\/treino(\/|$)/.test(p)) return ver ? r(['entregas.treino', 'entregas.importar']) : r(['entregas.treino']);
  if (/^\/api\/recebimentos\/[^/]+\/anexos/.test(p)) return ver ? r('entregas') : r(['entregas.lista', 'entregas.importar']);
  if (p === '/api/recebimentos') return ver ? r('entregas') : r('entregas.importar');
  if (/^\/api\/recebimentos\//.test(p)) return ver ? r('entregas') : r('entregas.lista');
  if (p === '/api/receb-textos') return ver ? { mods: [], nivel: 0 } : r('config.textos'); // textos da interface: todos leem
  if (p === '/api/config') return r('config.sistema');
  if (/^\/api\/rede\/varredura(\/|$)/.test(p)) return r('rede.varredura');
  if (p === '/api/rede/snmp-teste') return r('rede.varredura', 2);
  if (/^\/api\/rede\/roteadores(\/|$)/.test(p)) return ver ? r(['rede.varredura', 'rede.roteadores']) : r('rede.roteadores');
  if (/^\/api\/backup(\/|$)/.test(p)) return r('config.sistema', 2); // e só administrador (rotas/backup.js)
  if (/^\/api\/etiquetas-num(\/|$)/.test(p)) return r('cadastros.etiquetas');
  if (/^\/api\/equipamentos(\/|$)/.test(p)) return ver ? r(['laudos.equip', 'laudos.laudos', 'cadastros.etiquetas']) : r('laudos.equip');
  // downloads personalizados: baixar = página Downloads; criar/editar = Configurações; a lista também serve à janela do visitante
  if (p === '/api/downloads' && ver) return r(['coletas.downloads', 'config.downloads', 'usuarios.visitante']);
  if (/^\/api\/downloads(\/|$)/.test(p)) return ver ? r(['coletas.downloads', 'config.downloads']) : r('config.downloads');
  if (p === '/api/auditoria') return r('auditoria.auditoria');
  if (/^\/api\/arquivo(\/|$)/.test(p)) return r('auditoria.arquivo');
  return null; // sem regra: só precisa estar logado
}

// visitante: downloads só os liberados (lista e baixar), pacotes fixos só os escolhidos; o resto segue os módulos.
// true = pode, false = não pode, null = segue a regra normal do módulo
function regraVisitante(p, metodo, url, u) {
  if (!u || !u.visitante) return null;
  if (/^\/api\/(usuarios|config|auditoria|arquivo|backup)(\/|$)/.test(p)) return false;
  const dl = p.match(/^\/api\/downloads(?:\/([0-9a-f]{10})(?:\/(baixar))?)?$/);
  if (/^\/api\/downloads(\/|$)/.test(p)) {
    if (metodo !== 'GET' || !dl) return false;
    if (!dl[1]) return true; // a lista já vem filtrada
    return dl[2] === 'baixar' && u.downloads.includes(dl[1]);
  }
  if (p === '/api/coleta/pacote.zip') return u.pacotes.includes(url.searchParams.get('tipo') === 'diagnostico' ? 'diagnostico' : 'remocao');
  return null;
}

module.exports = { criar, regraDaRota, regraVisitante, nivelDe, cabeEm, MODULOS, MOD_IDS, SUB_IDS, PACOTES };
