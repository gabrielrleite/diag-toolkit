'use strict';
/*
  Conversa com o servidor: token/sessão (srv, salvarToken, campo do token), api() e o caminho pelo app Android
  (viaApp), que faz as chamadas pela ponte nativa quando a página roda dentro do app.
  api() desvia para offline.js (apiOffline) sem rede e pede login (acesso.js) quando a sessão expira.
  Depende de comum.js.
*/

// ------------------------------------------------------------------ servidor
const srv = { ok: false, info: null, list: [], q: '', token: '' };
// token de leitura: na sessão e, se "lembrar neste aparelho", também no localStorage (o app instalado e o
// modo offline continuam funcionando depois de fechar o navegador)
try { srv.token = sessionStorage.getItem('diagReadToken') || localStorage.getItem('diagReadToken') || ''; } catch { /* sem storage */ }
// token para pôr no endereço de downloads e imagens (?token=): o "token de link" (só baixa, 24 h, vem de /api/eu) quando
// há usuários; senão o próprio token. sep: '?' ou '&'
const tokUrl = (sep = '?') => { const t = srv.link || srv.token; return t ? sep + 'token=' + encodeURIComponent(t) : ''; };
function salvarToken(t, lembrar = true) {
  srv.token = String(t || '').trim(); srv.link = '';
  try { sessionStorage.setItem('diagReadToken', srv.token); } catch { /* sem storage */ }
  try { if (lembrar && srv.token) localStorage.setItem('diagReadToken', srv.token); else localStorage.removeItem('diagReadToken'); } catch { /* sem storage */ }
  if (typeof offTokenSalvo === 'function') offTokenSalvo();
}
// servidor com usuários (login e senha) em vez do token único: guardado para já desenhar certo ao abrir
try { srv.usuarios = localStorage.getItem('diagModoUsuarios') === '1'; } catch { srv.usuarios = false; }
// campo do token (ou usuário e senha, com usuários) com "lembrar neste aparelho" (marcado por padrão)
const campoTokenHtml = (id, recusado) => srv.usuarios ? `<div class="filters login-campos"><input id="${id}Login" placeholder="usuário" autocomplete="username" autocapitalize="none" spellcheck="false">
  <input id="${id}" type="password" placeholder="senha" autocomplete="current-password">
  <label class="chk"><input type="checkbox" id="${id}Lembrar" checked> lembrar neste aparelho</label>
  <button class="btn small" id="${id}Ok">Entrar</button><span class="badge bad" id="${id}Msg" hidden></span></div>` : `<div class="filters"><input id="${id}" type="password" placeholder="token de leitura" style="min-width:240px" autocomplete="current-password">
  <label class="chk"><input type="checkbox" id="${id}Lembrar" checked> lembrar neste aparelho</label>
  <button class="btn small" id="${id}Ok">Entrar</button>${recusado ? '<span class="badge bad">token recusado</span>' : ''}</div>`;
function ligarCampoToken(id, depois) {
  const go = async () => {
    if (srv.usuarios && $('#' + id + 'Login')) {
      const r = await entrarComSenha($('#' + id + 'Login').value, $('#' + id).value, $('#' + id + 'Lembrar').checked);
      const m = $('#' + id + 'Msg');
      if (r.erro) { if (m) { m.hidden = false; m.textContent = r.erro; } return; }
      return depois();
    }
    salvarToken($('#' + id).value, $('#' + id + 'Lembrar').checked); depois();
  };
  $('#' + id + 'Ok').addEventListener('click', go);
  $('#' + id).addEventListener('keydown', e => { if (e.key === 'Enter') go(); });
}

// app Android (DiagApp): a interface vem de dentro do app e a API é chamada no endereço do servidor salvo no app
const APP = typeof window.DiagApp === 'object' && window.DiagApp !== null;
srv.base = APP ? String(DiagApp.servidor() || '') : '';
if (APP) {
  document.documentElement.classList.add('no-app');
  window.print = () => DiagApp.imprimir(); // impressão pelo Android
}
async function apiRede(path, opts = {}) {
  const headers = { ...(opts.headers || {}) };
  if (srv.token) headers['X-Token'] = srv.token;
  // no app sem servidor configurado: como sem conexão (vale a cópia guardada)
  if (APP && !srv.base) throw new TypeError('servidor não configurado');
  if (APP && typeof DiagApp.http === 'function') return viaApp(srv.base + path, { ...opts, headers });
  return fetch(srv.base + path, { ...opts, headers, cache: 'no-store' });
}
// no app, a requisição é feita pelo Android (sem CORS nem bloqueio de rede local do WebView): ida e volta em
// base64; o Android responde chamando window.__diagResp(id, status, cabeçalhos, corpo, erro)
const APPREQ = { seq: 0, pend: new Map() };
const b64DeBytes = u8 => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
window.__diagResp = (id, status, cab, corpo, erro) => {
  const p = APPREQ.pend.get(id);
  if (!p) return;
  APPREQ.pend.delete(id); clearTimeout(p.t);
  if (erro || !status) return p.falha(new TypeError(erro || 'sem resposta do servidor'));
  const bin = atob(corpo || ''), u8 = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
  p.ok(new Response([204, 304].includes(status) ? null : u8, { status, headers: JSON.parse(cab || '{}') }));
};
async function viaApp(url, opts) {
  let corpo = '';
  const b = opts.body;
  if (b != null) corpo = b64DeBytes(new Uint8Array(typeof b === 'string' ? new TextEncoder().encode(b) : b instanceof ArrayBuffer ? b : await new Response(b).arrayBuffer()));
  const sinal = opts.signal, espera = 60000;
  return new Promise((ok, falha) => {
    const id = ++APPREQ.seq;
    const t = setTimeout(() => { APPREQ.pend.delete(id); falha(new DOMException('tempo esgotado', 'TimeoutError')); }, espera);
    APPREQ.pend.set(id, { ok, falha, t });
    if (sinal) { if (sinal.aborted) { APPREQ.pend.delete(id); clearTimeout(t); return falha(sinal.reason || new DOMException('cancelado', 'AbortError')); }
      sinal.addEventListener('abort', () => { if (APPREQ.pend.delete(id)) { clearTimeout(t); falha(sinal.reason || new DOMException('cancelado', 'AbortError')); } }, { once: true }); }
    DiagApp.http(id, (opts.method || 'GET').toUpperCase(), url, JSON.stringify(opts.headers || {}), corpo);
  });
}
// com offline.js carregado, as impressoras funcionam sem o servidor (cópia guardada + fila de alterações)
async function api(path, opts = {}) {
  const r = await (typeof apiOffline === 'function' ? apiOffline(path, opts) : apiRede(path, opts));
  // sessão vencida ou sem login (servidor com usuários): pede usuário e senha por cima da tela
  if (r && r.status === 401 && typeof pedirLogin === 'function' && !/^api\/(sessao|info)/.test(path)) {
    const j = await r.clone().json().catch(() => ({}));
    if (j.login) pedirLogin();
  }
  if (r && r.status === 403 && typeof atualizarEu === 'function') atualizarEu(true);
  return r;
}
