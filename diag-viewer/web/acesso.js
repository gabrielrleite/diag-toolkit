'use strict';
/*
  Acesso por usuário: tela de login, quem está usando (api/eu), menu conforme as permissões, "Minha conta" (trocar
  senha, sair) e a página Configurações › Usuários (administradores). Sem usuários no servidor, nada muda: vale o
  token de leitura de sempre.
*/
const ACESSO = { eu: null, modulos: [], logando: false };
try { ACESSO.eu = JSON.parse(localStorage.getItem('diagEu') || 'null'); } catch { /* sem storage */ }
const NIVEL_TXT = ['não vê', 'só vê', 'vê e altera'];
// "impressoras.intensivo" -> "Impressoras › Monitoramento intensivo"
function nomePerm(chave) {
  const [m, s] = String(chave).split('.'), mo = (ACESSO.modulos || []).find(x => x[0] === m);
  if (!mo) return chave;
  const su = s && (mo[3] || []).find(x => x[0] === s);
  return su ? `${mo[1]} › ${su[1]}` : mo[1];
}
// nível efetivo de "modulo" ou "modulo.sub" (igual ao servidor: a subseção sem nível próprio segue o módulo, nunca passa dele)
function nivelDe(perm, chave) {
  const p = perm || {}, m = String(chave).split('.')[0], base = +p[m] || 0;
  return chave.includes('.') && p[chave] != null ? Math.min(base, +p[chave] || 0) : base;
}
// meu nível em "modulo"/"modulo.sub" (sem usuários, ou administrador: 2)
function meuNivel(chave) {
  const u = srv.usuarios ? ACESSO.eu : null;
  return !chave || !u || u.admin ? 2 : nivelDe(u.perm, chave);
}
// pode ver? chave = "modulo", "modulo.sub" ou lista (basta uma)
function podeVer(mod, nivel = 1) {
  if (Array.isArray(mod)) return !mod.length || mod.some(m => podeVer(m, nivel));
  return meuNivel(mod) >= nivel;
}
const ehAdminUI = () => !srv.usuarios || !!(ACESSO.eu && ACESSO.eu.admin);
function guardarModo(usuarios) {
  srv.usuarios = !!usuarios;
  try { localStorage.setItem('diagModoUsuarios', usuarios ? '1' : '0'); } catch { /* sem storage */ }
}
// resposta de api/eu: guarda (para o menu funcionar offline) e redesenha o menu
function aplicarEu(eu) {
  if (!eu) return;
  srv.link = eu.link || ''; // token de link (downloads e imagens); servidor antigo: fica o da sessão
  ACESSO.verificadoEm = Date.now();
  const antes = ACESSO.eu ? ACESSO.eu.login : null, depois = eu.usuario ? eu.usuario.login : null;
  if (antes !== depois && (antes || depois) && typeof offLimparCache === 'function') offLimparCache(); // outro usuário: sem a cópia offline do anterior
  const permAntes = JSON.stringify(ACESSO.eu && [ACESSO.eu.admin, ACESSO.eu.perm, ACESSO.eu.ocultos]);
  guardarModo(eu.modo === 'usuarios');
  ACESSO.eu = eu.usuario || null; ACESSO.modulos = eu.modulos || ACESSO.modulos;
  try { if (ACESSO.eu) localStorage.setItem('diagEu', JSON.stringify(ACESSO.eu)); else localStorage.removeItem('diagEu'); } catch { /* sem storage */ }
  document.body.classList.toggle('sem-impressoras', !podeVer('impressoras'));
  if (typeof desenharMenu === 'function') desenharMenu();
  desenharUsuarioChip();
  if (ACESSO.eu && ACESSO.eu.trocarSenha && !document.querySelector('.dlg-conta')) setTimeout(() => janelaMinhaConta(true), 300);
  // permissões mudaram com a página aberta: aplica já (a página atual pode ter deixado de ser permitida)
  if (permAntes !== JSON.stringify(ACESSO.eu && [ACESSO.eu.admin, ACESSO.eu.perm, ACESSO.eu.ocultos]) && antes === depois && antes && typeof route === 'function') route();
}
// confere de novo quem é e o que pode (no máximo a cada 15 s; forcar = já)
async function atualizarEu(forcar = false) {
  if (!srv.usuarios || location.protocol === 'file:' || (!forcar && Date.now() - (ACESSO.verificadoEm || 0) < 15000)) return;
  if (typeof OFF !== 'undefined' && !OFF.online) return; // sem conexão: vale o que está guardado
  ACESSO.verificadoEm = Date.now();
  const r = await apiRede('api/eu', { signal: AbortSignal.timeout(6000) }).catch(() => null);
  if (r && r.ok) aplicarEu(await r.json().catch(() => null));
  else if (r && r.status === 401) pedirLogin('Sua sessão terminou.');
}
// "só vê": botões que alteram dados ficam desativados (filtros, exportar, imprimir, verificar e ler continuam)
const ALTERA = /(salvar|excluir|apagar|remover|registrar|cadastrar|pausar|retomar|unificar|definir|aplicar|^\+?\s*novo|^\+?\s*nova|adicionar|iniciar|^parar|mudar|enviar (via|alerta)|importar|marcar|tirar posi|usar minha localiza|buscar pelo endere|localizar \d|vincular|corrigir|^editar|restaurar|trocar local|criar|preencher|movimentar|monitorar de perto|monitoramento intensivo$|ler folha|detectar|girar|pular|digitar manualmente|assinar|esquecer|^usar|descartar|^categorias$|endereço padrão|completar pela rede|kit completo|testar e salvar|^por \d+ (hora|horas|min|dia|dias)$|^até eu retomar|^[−+]$)/i;
function bloquearEdicao(raiz) {
  if (!document.body.classList.contains('somente-leitura') || !raiz || !raiz.querySelectorAll) return;
  const lista = [...raiz.querySelectorAll('button, input[type=submit], summary')];
  if (raiz.matches && raiz.matches('button, input[type=submit], summary')) lista.push(raiz);
  for (const b of lista) {
    if (b.disabled || b.closest('.side, .barra-cel, .top, .tela-login, .dlg-conta, .off-barra, .aviso-leitura, .app-novo')) continue;
    const t = (b.textContent || b.value || '').replace(/\s+/g, ' ').trim();
    if (!ALTERA.test(t)) continue;
    if (b.tagName === 'SUMMARY') { b.classList.add('bloq-leitura'); b.title = 'Você só pode ver este módulo'; b.tabIndex = -1; b.addEventListener('click', e => e.preventDefault()); continue; } // lista suspensa (ex.: Pausar)
    b.disabled = true; b.classList.add('bloq-leitura'); b.title = 'Você só pode ver este módulo';
  }  // marcações que gravam na hora (ex.: "conferida" de cada entrega)
  raiz.querySelectorAll('input[data-rev]').forEach(i => { i.disabled = true; i.title = 'Você só pode ver este módulo'; });
}
new MutationObserver(ms => {
  if (!document.body.classList.contains('somente-leitura')) return;
  for (const m of ms) for (const n of m.addedNodes) if (n.nodeType === 1) bloquearEdicao(n);
}).observe(document.body, { childList: true, subtree: true });
// "só vê" no módulo da página aberta: aviso no topo (o servidor recusa as alterações)
function avisoSoLeitura(mod) {
  const lista = [].concat(mod || []), so = !!(lista.length && srv.usuarios && ACESSO.eu && !ACESSO.eu.admin && Math.max(...lista.map(meuNivel)) === 1);
  mod = lista.find(m => meuNivel(m) === 1) || lista[0];
  document.body.classList.toggle('somente-leitura', so);
  let a = document.getElementById('avisoLeitura');
  if (!so) { if (a) a.remove(); return; }
  if (!a) { a = document.createElement('div'); a.id = 'avisoLeitura'; a.className = 'aviso-leitura noprint'; document.querySelector('.conteudo > .top').after(a); }
  const nome = nomePerm(mod);
  a.innerHTML = `${IC('cadeado')}<span>Você pode <b>só ver</b> ${esc(nome)}: os botões de alterar ficam desativados.</span>`;
  bloquearEdicao(document.querySelector('main'));
}
async function entrarComSenha(login, senha, lembrar) {
  if (!String(login || '').trim() || !senha) return { erro: 'Informe usuário e senha.' };
  const r = await apiRede('api/sessao', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ login: login.trim(), senha, lembrar }) }).catch(() => null);
  const j = r ? await r.json().catch(() => ({})) : {};
  if (!r || !r.ok) return { erro: j.erro || 'Sem conexão com o servidor.' };
  salvarToken(j.token, lembrar);
  aplicarEu({ modo: 'usuarios', usuario: j.usuario, modulos: ACESSO.modulos });
  return { ok: true };
}
// ao abrir: o servidor usa usuários? quem sou eu?
async function iniciarAcesso() {
  if (location.protocol === 'file:') return;
  const antes = srv.usuarios;
  const ri = await apiRede('api/info', { signal: AbortSignal.timeout(8000) }).catch(() => null);
  if (!ri || !ri.ok) return; // offline: fica o que estava guardado
  const info = await ri.json().catch(() => ({}));
  guardarModo(info.usuarios);
  srv.visitante = info.visitante || null; // acesso de visitante ligado? (com senha?)
  if (!srv.usuarios) { ACESSO.eu = null; try { localStorage.removeItem('diagEu'); } catch { /* sem storage */ } if (antes) route(); desenharMenu(); desenharUsuarioChip(); return; }
  const r = await apiRede('api/eu').catch(() => null);
  if (r && r.status === 401) return pedirLogin();
  if (r && r.ok) { aplicarEu(await r.json()); if (!antes) route(); }
}

// ---------------------------------------------------------------- tela de login (por cima de tudo)
function pedirLogin(msg) {
  if (ACESSO.logando) return;
  ACESSO.logando = true;
  const d = document.createElement('div');
  d.className = 'tela-login'; d.setAttribute('role', 'dialog'); d.setAttribute('aria-modal', 'true');
  d.innerHTML = `<form class="login-caixa" autocomplete="on">
    <div class="login-marca"><svg class="logo" viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="9" fill="#4b5fe0"/><path d="M7 17h4l2.2-5 3.6 10 2.4-6.5 1.3 1.5H25" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>
      <div><b>Central diag</b><small>Entre com seu usuário</small></div></div>
    ${msg ? `<p class="login-msg">${esc(msg)}</p>` : ''}
    <label>Usuário <input id="lgLogin" autocomplete="username" autocapitalize="none" spellcheck="false" required></label>
    <label>Senha <input id="lgSenha" type="password" autocomplete="current-password" required></label>
    <label class="chk"><input type="checkbox" id="lgLembrar" checked> lembrar neste aparelho</label>
    <p class="err" id="lgErro" hidden></p>
    <button type="submit" class="btn" id="lgEntrar">Entrar</button>
    <div id="lgVisBox"></div>
    <small class="muted">Esqueceu a senha? Peça a um administrador para definir uma nova.</small></form>`;
  document.body.appendChild(d);
  document.body.classList.add('com-login');
  let login = ''; try { login = localStorage.getItem('diagUltimoLogin') || ''; } catch { /* sem storage */ }
  if (login) d.querySelector('#lgLogin').value = login;
  setTimeout(() => d.querySelector(login ? '#lgSenha' : '#lgLogin').focus(), 50);
  // botão de visitante: aparece se o servidor tiver o acesso ligado (consulta agora, se ainda não souber)
  const ligarVisitante = () => {
    const box = d.querySelector('#lgVisBox'); if (!box || !srv.visitante || box.firstChild) return;
    box.innerHTML = `<div class="login-ou"><span>ou</span></div><button type="button" class="btn ghost" id="lgVisitante">${IC('lista')}Entrar como visitante</button>
      ${srv.visitante.comSenha ? '<small class="muted">O visitante usa a senha de visitante (no campo Senha acima).</small>' : ''}`;
    box.style.display = 'flex'; box.style.flexDirection = 'column'; box.style.gap = '10px';
    ligarBotaoVisitante(d.querySelector('#lgVisitante'));
  };
  if (srv.visitante === undefined) apiRede('api/info').then(r => r.ok ? r.json() : null).then(i => { if (i) { srv.visitante = i.visitante || null; ligarVisitante(); } }).catch(() => {});
  else ligarVisitante();
  function ligarBotaoVisitante(vb) {
  vb.onclick = async () => {
    const er = d.querySelector('#lgErro'), senha = d.querySelector('#lgSenha').value;
    if (srv.visitante.comSenha && !senha) { er.hidden = false; er.textContent = 'Digite a senha de visitante no campo Senha.'; return d.querySelector('#lgSenha').focus(); }
    vb.disabled = true;
    const r = await apiRede('api/sessao', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ visitante: true, senha }) }).catch(() => null);
    const j = r ? await r.json().catch(() => ({})) : {};
    vb.disabled = false;
    if (!r || !r.ok) { er.hidden = false; er.textContent = j.erro || 'Sem conexão com o servidor.'; return; }
    salvarToken(j.token, false); aplicarEu({ modo: 'usuarios', usuario: j.usuario, modulos: ACESSO.modulos });
    d.remove(); document.body.classList.remove('com-login'); ACESSO.logando = false; location.hash = '#inicio'; route();
  };
  }
  d.querySelector('form').onsubmit = async e => {
    e.preventDefault();
    const b = d.querySelector('#lgEntrar'), er = d.querySelector('#lgErro'), l = d.querySelector('#lgLogin').value;
    b.disabled = true; b.textContent = 'Entrando…'; er.hidden = true;
    const r = await entrarComSenha(l, d.querySelector('#lgSenha').value, d.querySelector('#lgLembrar').checked);
    b.disabled = false; b.textContent = 'Entrar';
    if (r.erro) { er.hidden = false; er.textContent = r.erro; d.querySelector('#lgSenha').select(); return; }
    try { localStorage.setItem('diagUltimoLogin', l.trim().toLowerCase()); } catch { /* sem storage */ }
    d.remove(); document.body.classList.remove('com-login'); ACESSO.logando = false;
    route();
  };
}
async function sair() {
  await apiRede('api/sessao', { method: 'DELETE' }).catch(() => null);
  if (typeof offLimparCache === 'function') await offLimparCache();
  salvarToken('', false);
  ACESSO.eu = null; try { localStorage.removeItem('diagEu'); } catch { /* sem storage */ }
  desenharUsuarioChip();
  pedirLogin('Você saiu.');
}

// ---------------------------------------------------------------- quem está usando (rodapé do menu)
function desenharUsuarioChip() {
  const pe = document.querySelector('.side-pe');
  if (!pe) return;
  let c = document.getElementById('usuarioChip');
  if (!srv.usuarios || !ACESSO.eu) { if (c) c.remove(); return; }
  if (!c) { c = document.createElement('button'); c.type = 'button'; c.id = 'usuarioChip'; c.className = 'usuario-chip'; pe.parentNode.insertBefore(c, pe); c.onclick = () => janelaMinhaConta(); }
  const u = ACESSO.eu, ini = (u.nome || u.login).split(/\s+/).map(x => x[0]).slice(0, 2).join('').toUpperCase();
  c.innerHTML = `<span class="usuario-ini">${esc(ini)}</span><span class="usuario-nome"><b>${esc(u.nome)}</b><small>${u.admin ? 'acesso geral' : u.visitante ? 'acesso limitado' : esc(u.login)}</small></span>`;
  c.title = 'Minha conta: trocar senha ou sair';
}
function janelaMinhaConta(obrigatorio = false) {
  const u = ACESSO.eu; if (!u) return;
  if (u.visitante) { if (confirm('Você está como visitante. Sair?')) sair(); return; }
  const d = document.createElement('dialog');
  d.className = 'dlg dlg-conta';
  const mods = (ACESSO.modulos || []).map(([id, nome]) => [nome, u.admin ? 2 : (u.perm || {})[id] || 0]).filter(([, n]) => n);
  d.innerHTML = `<form><h2>${esc(u.nome)}</h2>
    <p class="muted">Usuário <b>${esc(u.login)}</b> · ${u.admin ? 'acesso geral (administrador)' : mods.length ? mods.map(([n, v]) => `${esc(n)}: ${NIVEL_TXT[v]}`).join(' · ') : 'sem módulos liberados'}</p>
    ${obrigatorio ? '<p class="inst-alerta">Defina uma senha nova para continuar.</p>' : ''}
    <h3 class="sr-h3">Trocar a senha</h3>
    <label>Senha atual <input type="password" id="mcAtual" autocomplete="current-password"></label>
    <div class="dlg-row"><label>Senha nova <input type="password" id="mcNova" autocomplete="new-password" minlength="6"></label>
      <label>Repita a senha nova <input type="password" id="mcNova2" autocomplete="new-password"></label></div>
    <p class="err" id="mcErro" hidden></p>
    <div class="dlg-actions">${obrigatorio ? '' : '<button type="button" class="btn ghost perigo" id="mcSair">Sair</button><button type="button" class="btn ghost" id="mcFechar">Fechar</button>'}<button type="submit" class="btn">Trocar senha</button></div></form>`;
  document.body.appendChild(d); d.showModal();
  if (obrigatorio) d.addEventListener('cancel', e => e.preventDefault());
  const q = s => d.querySelector(s), erro = t => { q('#mcErro').hidden = !t; q('#mcErro').textContent = t || ''; };
  if (q('#mcFechar')) q('#mcFechar').onclick = () => d.close();
  if (q('#mcSair')) q('#mcSair').onclick = () => { d.close(); sair(); };
  q('form').onsubmit = async e => {
    e.preventDefault();
    if (q('#mcNova').value.length < 6) return erro('A senha nova precisa de pelo menos 6 caracteres.');
    if (q('#mcNova').value !== q('#mcNova2').value) return erro('As duas senhas novas não são iguais.');
    const r = await api('api/eu/senha', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ atual: q('#mcAtual').value, nova: q('#mcNova').value }) }).catch(() => null);
    const j = r ? await r.json().catch(() => ({})) : {};
    if (!r || !r.ok) return erro(j.erro || 'Sem conexão com o servidor.');
    if (ACESSO.eu) ACESSO.eu.trocarSenha = false;
    d.close(); alert('Senha trocada. As outras sessões deste usuário foram encerradas.');
  };
  d.addEventListener('close', () => d.remove());
}

// ---------------------------------------------------------------- editor de permissões (módulos e subseções)
// Cada módulo: nível + subseções (recolhíveis) com "igual ao módulo" ou nível próprio, nunca acima do módulo.
// limite: quem edita não é administrador — nada acima do próprio nível fica escolhível.
function editorPerm(modulos, perm, { excluir = [], ocultos = [] } = {}) {
  perm = perm || {};
  const olho = (k, nome) => `<label class="perm-ocultar" title="Oculto por padrão: some do menu e do Início, mas o acesso continua (mostra pelo botão Mostrar ocultos do menu ou pelo link)"><input type="checkbox" data-oculto="${esc(k)}" ${ocultos.includes(k) ? 'checked' : ''} aria-label="Ocultar por padrão: ${esc(nome)}"> ocultar</label>`;
  const limite = ehAdminUI() ? null : chave => meuNivel(chave);
  const opcoes = (chave, atual, herda) => (herda ? `<option value="" ${atual == null ? 'selected' : ''}>igual ao módulo</option>` : '')
    + NIVEL_TXT.map((t, n) => `<option value="${n}" ${atual === n ? 'selected' : ''}${limite && n > limite(chave) ? ' disabled' : ''}>${t}${limite && n > limite(chave) ? ' (acima do seu)' : ''}</option>`).join('');
  return `<div class="perm-ferr"><button type="button" class="btn ghost small" data-perm-tudo="1">Expandir subseções</button><button type="button" class="btn ghost small" data-perm-tudo="0">Minimizar subseções</button></div>
    ${modulos.filter(([id]) => !excluir.includes(id)).map(([id, nome, desc, subs = []]) => {
      const proprios = subs.filter(([sid]) => perm[id + '.' + sid] != null || ocultos.includes(id + '.' + sid)).length;
      return `<div class="perm-mod${proprios ? ' aberto' : ''}" data-perm-mod="${esc(id)}">
        <div class="us-mod"><button type="button" class="perm-abrir" aria-expanded="${!!proprios}" title="Subseções de ${esc(nome)}"${subs.length ? '' : ' hidden'}><span class="rec-seta" aria-hidden="true"></span></button>
          <span><b>${esc(nome)}</b><small class="muted">${esc(desc || '')}</small><small class="perm-resumo"></small></span>
          ${olho(id, nome)}<select data-perm="${esc(id)}" aria-label="${esc(nome)}">${opcoes(id, +perm[id] || 0, false)}</select></div>
        <div class="perm-subs">${subs.map(([sid, snome, sdesc]) => { const k = id + '.' + sid; return `<div class="us-mod perm-sub"><span><b>${esc(snome)}</b><small class="muted">${esc(sdesc || '')}</small></span>
          ${olho(k, nome + ' › ' + snome)}<select data-perm="${esc(k)}" aria-label="${esc(nome + ' › ' + snome)}">${opcoes(k, perm[k] == null ? null : +perm[k], true)}</select></div>`; }).join('')}</div></div>`;
    }).join('')}`;
}
// liga o editor: abrir/fechar, resumo e subseções acima do módulo desativadas
function ligarEditorPerm(raiz) {
  const atualizar = m => {
    const nm = +m.querySelector(':scope > .us-mod select').value, subs = [...m.querySelectorAll('.perm-sub select')];
    subs.forEach(s => { [...s.options].forEach(o => { if (o.value !== '' && !o.dataset.lim) o.dataset.lim = o.disabled ? '1' : '0'; if (o.value !== '') o.disabled = o.dataset.lim === '1' || +o.value > nm; }); if (s.value !== '' && +s.value > nm) s.value = ''; s.disabled = nm === 0; });
    const proprios = subs.filter(s => s.value !== '').map(s => `${s.getAttribute('aria-label').split(' › ')[1]}: ${NIVEL_TXT[+s.value]}`);
    const ocMod = m.querySelector(':scope > .us-mod [data-oculto]'), ocSubs = [...m.querySelectorAll('.perm-sub [data-oculto]')];
    ocSubs.forEach(c => { c.disabled = ocMod.checked; c.closest('.perm-ocultar').classList.toggle('herdado', ocMod.checked); });
    const ocTxt = ocMod.checked ? 'oculto no menu' : ocSubs.filter(c => c.checked).map(c => c.closest('.perm-sub').querySelector('b').textContent).join(', ');
    m.querySelector('.perm-resumo').textContent = [nm && proprios.length ? 'exceto ' + proprios.join(' · ') : '', ocTxt && !ocMod.checked ? 'ocultos: ' + ocTxt : ocTxt].filter(Boolean).join(' — ');
  };
  raiz.querySelectorAll('.perm-mod').forEach(m => {
    m.querySelectorAll('select, [data-oculto]').forEach(s => s.addEventListener('change', () => atualizar(m)));
    const b = m.querySelector('.perm-abrir');
    b.onclick = () => { const ab = !m.classList.contains('aberto'); m.classList.toggle('aberto', ab); b.setAttribute('aria-expanded', String(ab)); };
    atualizar(m);
  });
  raiz.querySelectorAll('[data-perm-tudo]').forEach(x => x.onclick = () => raiz.querySelectorAll('.perm-mod').forEach(m => { if (!m.querySelector('.perm-abrir').hidden) { m.classList.toggle('aberto', x.dataset.permTudo === '1'); m.querySelector('.perm-abrir').setAttribute('aria-expanded', x.dataset.permTudo); } }));
}
// ocultos por padrão (subseções de um módulo oculto não precisam ser listadas)
function lerOcultos(raiz) {
  const mods = new Set([...raiz.querySelectorAll('.perm-mod > .us-mod [data-oculto]:checked')].map(c => c.dataset.oculto));
  return [...raiz.querySelectorAll('[data-oculto]:checked')].map(c => c.dataset.oculto).filter(k => !k.includes('.') || !mods.has(k.split('.')[0]));
}
function lerEditorPerm(raiz) {
  const o = {};
  raiz.querySelectorAll('select[data-perm]').forEach(s => { if (s.value !== '' && !(s.disabled && s.dataset.perm.includes('.'))) o[s.dataset.perm] = +s.value; });
  return o;
}
// o que passa do meu acesso (para avisar antes de enviar); vazio = cabe
function acimaDoMeu(perm, modulos) {
  if (ehAdminUI()) return [];
  const chaves = modulos.flatMap(([id, , , subs = []]) => [id, ...subs.map(([s]) => id + '.' + s)]);
  return chaves.filter(k => nivelDe(perm, k) > meuNivel(k)).map(nomePerm);
}

// ---------------------------------------------------------------- Configurações › Usuários
// Administradores: tudo. Com a permissão Usuários: só quem não tem mais acesso que você, nunca administradores
async function renderUsuarios() {
  const el = $('#mod-config');
  el.innerHTML = '<div class="panel">Carregando...</div>';
  const verUs = podeVer('usuarios.usuarios'), verVis = podeVer('usuarios.visitante');
  const altUs = ehAdminUI() || podeVer('usuarios.usuarios', 2), altVis = ehAdminUI() || podeVer('usuarios.visitante', 2);
  if (!verUs && !verVis) { el.innerHTML = '<div class="panel"><h2>Usuários</h2><p>Sem permissão para ver os usuários.</p></div>'; return; }
  const r = verUs ? await api('api/usuarios').catch(() => null) : null;
  const j = r && r.ok ? await r.json() : null;
  if (verUs && !j) { el.innerHTML = `<div class="panel"><p class="err">${r && r.status === 403 ? 'Sem permissão para ver os usuários.' : 'Não foi possível carregar os usuários (sem conexão?).'}</p></div>`; return; }
  if (j) ACESSO.modulos = j.modulos;
  const lista = j ? j.usuarios.sort((a, b) => (b.ativo - a.ativo) || a.nome.localeCompare(b.nome, 'pt-BR')) : [];
  const ocTxt = u => (u.ocultos || []).length ? ` <span class="badge" title="Ocultos por padrão (acesso mantido): ${esc(u.ocultos.map(nomePerm).join(', '))}">${u.ocultos.length} oculto(s)</span>` : '';
  const acessoTxt = u => (u.admin ? '<span class="badge ok">acesso geral</span>'
    : j.modulos.filter(([id]) => u.perm[id]).map(([id, nome, , subs = []]) => { const ex = subs.filter(([s]) => u.perm[id + '.' + s] != null).length;
      return `<span class="badge ${u.perm[id] === 2 ? 'ok' : ''}" title="${NIVEL_TXT[u.perm[id]]}${ex ? ` · ${ex} subseção(ões) com nível próprio` : ''}">${esc(nome)}${u.perm[id] === 1 ? ' (só vê)' : ''}${ex ? ' *' : ''}</span>`; }).join(' ') || '<span class="muted">nenhum módulo</span>') + ocTxt(u);
  const souAdm = ehAdminUI();
  el.innerHTML = `<div class="filters cfg-rec"><a class="btn ghost small" href="#config">Voltar</a><button type="button" class="btn ghost small" id="usMinTudo">Minimizar tudo</button><button type="button" class="btn ghost small" id="usMaxTudo">Mostrar tudo</button></div>
    ${verUs ? `<div class="panel" id="usPainel">
      <div class="head-row"><h2>${IC('cadeado')}Usuários e permissões</h2><div class="filters" style="margin:0">${lista.length && altUs ? '<button class="btn" id="usNovo">' + IC('mais') + 'Novo usuário</button>' : ''}</div></div>
      ${!lista.length ? `<div class="us-vazio"><p><b>Ainda não há usuários:</b> hoje o acesso é ${srv.token ? 'pelo token de leitura da stack' : 'livre (sem token)'}.</p>
        <p>Crie o primeiro usuário — ele terá <b>acesso geral</b> (administrador) e você já entra com ele. A partir daí, cada pessoa entra com o próprio usuário e senha, e o token de leitura antigo <b>deixa de dar acesso</b> (avise quem usa o app ou o navegador com o token).</p>
        <button class="btn" id="usPrimeiro">${IC('mais')}Criar o primeiro administrador</button></div>`
      : `<p class="muted">Acesso geral = tudo. Por módulo: <b>só vê</b> ou <b>vê e altera</b>, e cada subseção pode ter um nível menor (marcado com *). Desativar encerra as sessões na hora.${souAdm ? '' : ' <b>Você</b> só altera quem não tem mais acesso do que você, e não dá a ninguém mais do que o seu acesso.'}</p>
      <div class="tablewrap"><table><thead><tr><th class="nosort">Nome</th><th class="nosort">Usuário</th><th class="nosort">Acesso</th><th class="nosort">Último acesso</th><th class="nosort"></th></tr></thead><tbody>
        ${lista.map(u => `<tr${u.ativo ? '' : ' class="us-inativo"'}><td><b>${esc(u.nome)}</b>${u.ativo ? '' : ' <span class="badge">desativado</span>'}${ACESSO.eu && ACESSO.eu.id === u.id ? ' <span class="badge">você</span>' : ''}</td>
          <td class="mono">${esc(u.login)}</td><td>${acessoTxt(u)}</td>
          <td><small>${u.ultimoAcesso ? new Date(u.ultimoAcesso).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : 'nunca'}${u.sessoes ? ` · ${u.sessoes} sessão(ões)` : ''}</small></td>
          <td class="us-acoes">${altUs && u.podeAlterar !== false ? `<button class="btn ghost small" data-us-edit="${esc(u.id)}">Editar</button>${ACESSO.eu && ACESSO.eu.id === u.id ? '' : `<button class="btn ghost small perigo" data-us-del="${esc(u.id)}">Excluir</button>`}` : (altUs ? `<small class="muted">${ACESSO.eu && ACESSO.eu.id === u.id ? 'outra pessoa altera' : u.admin ? 'administrador' : 'tem mais acesso que você'}</small>` : '')}</td></tr>`).join('')}
      </tbody></table></div>`}
    </div>` : ''}`;
  const recarregar = () => renderUsuarios();
  // acesso de visitante (só com usuários ativados)
  if ((lista.length || !verUs) && verVis) {
    const rv = await api('api/usuarios/visitante').catch(() => null), jv = rv && rv.ok ? await rv.json() : null;
    if (jv) {
      ACESSO.modulos = jv.modulos;
      const v = jv.visitante, mods = jv.modulos.filter(([id]) => v.perm[id]).map(([id, nome]) => `${nome}${v.perm[id] === 1 ? ' (só vê)' : ''}`);
      const p = document.createElement('div'); p.className = 'panel'; p.id = 'visPainel';
      p.innerHTML = `<div class="head-row"><h2>${IC('lista')}Acesso de visitante</h2>${altVis ? '<button class="btn ghost" id="visCfg">Configurar</button>' : ''}</div>
        <p class="muted">Sem conta própria: na tela de login aparece <b>Entrar como visitante</b>${v.comSenha ? ' (com a senha de visitante)' : ''}. Vê só o que for liberado aqui.</p>
        <div class="vis-resumo">${v.ativo ? '<span class="badge ok">ligado</span>' : '<span class="badge">desligado</span>'}
          <span>Módulos: <b>${mods.length ? esc(mods.join(', ')) : 'nenhum'}</b>${(v.ocultos || []).length ? ` · ${v.ocultos.length} oculto(s)` : ''}</span>
          <span>Downloads: <b>${v.downloads.length}</b> personalizado(s) · <b>${v.pacotes.length}</b> fixo(s)</span>
          <span>Sessão: <b>${v.horas} h</b>${v.sessoes ? ` · ${v.sessoes} aberta(s)` : ''}</span></div>`;
      el.appendChild(p);
      if ($('#visCfg')) $('#visCfg').onclick = () => janelaVisitante(jv, recarregar);
    }
  }
  tornarRecolhivel(el, 'usuarios');
  const tudo = botoesRecolherTudo(el); $('#usMinTudo').onclick = tudo.minimizar; $('#usMaxTudo').onclick = tudo.mostrar;
  if (!j) return;
  if ($('#usPrimeiro')) $('#usPrimeiro').onclick = () => janelaUsuario(null, j.modulos, true, recarregar);
  if ($('#usNovo')) $('#usNovo').onclick = () => janelaUsuario(null, j.modulos, false, recarregar);
  el.querySelectorAll('[data-us-edit]').forEach(b => b.onclick = () => janelaUsuario(lista.find(u => u.id === b.dataset.usEdit), j.modulos, false, recarregar));
  el.querySelectorAll('[data-us-del]').forEach(b => b.onclick = async () => {
    const u = lista.find(x => x.id === b.dataset.usDel);
    if (!confirm(`Excluir o usuário "${u.login}" (${u.nome})? Para só tirar o acesso, use Editar › desativado.`)) return;
    const rr = await api('api/usuarios/' + u.id, { method: 'DELETE' }).catch(() => null);
    const jj = rr ? await rr.json().catch(() => ({})) : {};
    if (!rr || !rr.ok) return alert('Não foi possível excluir: ' + (jj.erro || 'sem conexão.'));
    recarregar();
  });
}
async function janelaVisitante(jv, depois) {
  const v = jv.visitante, rd = await api('api/downloads').catch(() => null), dls = rd && rd.ok ? (await rd.json()).downloads : [];
  const d = document.createElement('dialog'); d.className = 'dlg dlg-largo';
  d.innerHTML = `<form><h2>Acesso de visitante</h2>
    <label class="chk"><input type="checkbox" id="vjAtivo" ${v.ativo ? 'checked' : ''}> <b>Ligado</b> — mostra "Entrar como visitante" na tela de login</label>
    <div class="dlg-row"><label>Senha de visitante <input id="vjSenha" type="password" autocomplete="new-password" placeholder="${v.comSenha ? 'deixe vazio para manter' : 'vazio = sem senha'}"></label>
      <label>Sessão dura <span class="cfg-in"><input id="vjHoras" type="number" min="1" max="720" value="${v.horas}"><span class="cfg-un">horas</span></span></label></div>
    ${v.comSenha ? '<label class="chk"><input type="checkbox" id="vjSemSenha"> tirar a senha (qualquer um na rede entra como visitante)</label>' : ''}
    <fieldset class="us-acesso"><legend>Downloads que o visitante vê</legend>
      <div class="vis-dl">${jv.pacotes.map(([id, nome]) => `<label class="chk"><input type="checkbox" data-pac="${esc(id)}" ${v.pacotes.includes(id) ? 'checked' : ''}> ${esc(nome)}</label>`).join('')}</div>
      ${dls.length ? `<div class="vis-dl">${dls.map(x => `<label class="chk"><input type="checkbox" data-dl="${esc(x.id)}" ${v.downloads.includes(x.id) ? 'checked' : ''}> ${esc(x.nome)}${x.ativo ? '' : ' <small class="muted">(desativado)</small>'}</label>`).join('')}</div>` : '<p class="muted"><small>Nenhum download personalizado ainda (Configurações › Downloads personalizados).</small></p>'}
    </fieldset>
    <fieldset class="us-acesso"><legend>Módulos</legend>
      <div class="us-mods" id="vjMods">${editorPerm(jv.modulos, v.perm, { excluir: ['config', 'auditoria', 'usuarios'], ocultos: v.ocultos || [] })}</div>
      <small class="muted">Usuários, Configurações e Auditoria nunca ficam disponíveis para o visitante.</small></fieldset>
    <p class="err" id="vjErro" hidden></p>
    <div class="dlg-actions"><button type="button" class="btn ghost" id="vjCancelar">Cancelar</button><button type="submit" class="btn">Salvar</button></div></form>`;
  document.body.appendChild(d); d.showModal();
  const q = s => d.querySelector(s);
  ligarEditorPerm(q('#vjMods'));
  q('#vjCancelar').onclick = () => d.close();
  q('form').onsubmit = async e => {
    e.preventDefault();
    const erro = t => { q('#vjErro').hidden = false; q('#vjErro').textContent = t; };
    const corpo = { ativo: q('#vjAtivo').checked, horas: +q('#vjHoras').value, perm: lerEditorPerm(q('#vjMods')), ocultos: lerOcultos(q('#vjMods')),
      pacotes: [...d.querySelectorAll('[data-pac]:checked')].map(c => c.dataset.pac), downloads: [...d.querySelectorAll('[data-dl]:checked')].map(c => c.dataset.dl) };
    const acima = acimaDoMeu(corpo.perm, jv.modulos);
    if (acima.length) return erro('Acima do seu acesso: ' + acima.join(', ') + '.');
    if (q('#vjSenha').value) corpo.senha = q('#vjSenha').value; else if (q('#vjSemSenha') && q('#vjSemSenha').checked) corpo.senha = '';
    const r = await api('api/usuarios/visitante', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo) }).catch(() => null);
    const j = r ? await r.json().catch(() => ({})) : {};
    if (!r || !r.ok) return erro(j.erro || 'Sem conexão com o servidor.');
    d.close(); depois();
  };
  d.addEventListener('close', () => d.remove());
}
function janelaUsuario(u, modulos, primeiro, depois) {
  const novo = !u, d = document.createElement('dialog');
  d.className = 'dlg dlg-largo';
  const perm = (u && u.perm) || {}, souAdm = ehAdminUI();
  d.innerHTML = `<form><h2>${primeiro ? 'Primeiro administrador' : novo ? 'Novo usuário' : 'Editar ' + esc(u.login)}</h2>
    <div class="dlg-row"><label>Nome <input id="ujNome" value="${esc(u ? u.nome : '')}" maxlength="80" required></label>
      <label>Usuário (para entrar) <input id="ujLogin" value="${esc(u ? u.login : '')}" maxlength="40" autocapitalize="none" spellcheck="false" required placeholder="ex.: maria.silva"></label></div>
    <div class="dlg-row"><label>${novo ? 'Senha' : 'Senha nova'} <input id="ujSenha" type="password" autocomplete="new-password" minlength="6" ${novo ? 'required' : 'placeholder="deixe vazio para manter"'}></label>
      ${primeiro ? '' : `<label class="chk us-chk"><input type="checkbox" id="ujTrocar" ${u && u.trocarSenha ? 'checked' : novo ? 'checked' : ''}> pedir para trocar a senha no próximo acesso</label>`}</div>
    ${primeiro ? '<p class="inst-alerta">Este usuário terá acesso geral. Guarde a senha: sem nenhum administrador, só apagando <code>usuarios.json</code> na pasta de dados do servidor.</p>' : `
    <fieldset class="us-acesso"><legend>Acesso</legend>
      ${souAdm ? `<label class="chk"><input type="radio" name="ujTipo" value="geral" ${u && u.admin ? 'checked' : ''}> <b>Geral</b> — tudo, inclusive usuários e configurações</label>` : ''}
      <label class="chk"><input type="radio" name="ujTipo" value="mod" ${!u || !u.admin ? 'checked' : ''}> <b>Por módulo</b>${souAdm ? '' : ' <small class="muted">(no máximo o seu próprio acesso)</small>'}</label>
      <div class="us-mods" id="ujMods">${editorPerm(modulos, perm, { ocultos: (u && u.ocultos) || [] })}</div>
      <small class="muted">Marque <b>ocultar</b> para tirar do menu e do Início sem tirar o acesso (também vale com acesso geral). A pessoa mostra os ocultos pelo botão no fim do menu.</small>
      ${u ? `<label class="chk"><input type="checkbox" id="ujAtivo" ${u.ativo ? 'checked' : ''}> ativo (desmarcado: não entra mais e as sessões abertas caem)</label>` : ''}
    </fieldset>`}
    <p class="err" id="ujErro" hidden></p>
    <div class="dlg-actions"><button type="button" class="btn ghost" id="ujCancelar">Cancelar</button><button type="submit" class="btn">${primeiro ? 'Criar e entrar' : 'Salvar'}</button></div></form>`;
  document.body.appendChild(d); d.showModal();
  const q = s => d.querySelector(s);
  if (q('#ujMods')) ligarEditorPerm(q('#ujMods'));
  const mods = () => { const m = q('#ujMods'); if (m) m.classList.toggle('desligado', q('input[name="ujTipo"]:checked').value === 'geral'); };
  d.querySelectorAll('input[name="ujTipo"]').forEach(x => x.onchange = mods); if (q('#ujMods')) mods();
  q('#ujCancelar').onclick = () => d.close();
  q('form').onsubmit = async e => {
    e.preventDefault();
    const erro = t => { q('#ujErro').hidden = false; q('#ujErro').textContent = t; };
    const corpo = { nome: q('#ujNome').value.trim(), login: q('#ujLogin').value.trim().toLowerCase() };
    if (q('#ujSenha').value) corpo.senha = q('#ujSenha').value;
    if (!primeiro) {
      corpo.admin = q('input[name="ujTipo"]:checked').value === 'geral';
      corpo.perm = lerEditorPerm(q('#ujMods')); corpo.ocultos = lerOcultos(q('#ujMods'));
      if (q('#ujTrocar')) corpo.trocarSenha = q('#ujTrocar').checked;
      if (q('#ujAtivo')) corpo.ativo = q('#ujAtivo').checked;
      const acima = corpo.admin ? [] : acimaDoMeu(corpo.perm, modulos);
      if (acima.length) return erro('Acima do seu acesso: ' + acima.join(', ') + '.');
      if (!corpo.admin && !Object.entries(corpo.perm).some(([k, v]) => !k.includes('.') && v) && !confirm('Nenhum módulo liberado: o usuário só verá a página Início. Salvar mesmo assim?')) return;
    }
    const r = await api('api/usuarios' + (u ? '/' + u.id : ''), { method: u ? 'PUT' : 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo) }).catch(() => null);
    const j = r ? await r.json().catch(() => ({})) : {};
    if (!r || !r.ok) return erro(j.erro || 'Sem conexão com o servidor.');
    d.close();
    if (j.token) { salvarToken(j.token, true); try { localStorage.setItem('diagUltimoLogin', j.usuario.login); } catch { /* sem storage */ } aplicarEu({ modo: 'usuarios', usuario: j.usuario, modulos }); alert('Pronto: usuários ativados e você já entrou como ' + j.usuario.login + '.'); }
    else if (ACESSO.eu && j.usuario && ACESSO.eu.id === j.usuario.id) aplicarEu({ modo: 'usuarios', usuario: j.usuario, modulos });
    depois();
  };
  d.addEventListener('close', () => d.remove());
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => { desenharUsuarioChip(); iniciarAcesso(); });
else setTimeout(() => { desenharUsuarioChip(); iniciarAcesso(); }, 0);
