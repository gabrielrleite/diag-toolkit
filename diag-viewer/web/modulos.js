'use strict';
/*
  Navegação entre módulos: mostra o módulo certo (showModule) conforme o endereço (#coletas, #laudo/..., #receb/...,
  #equip/..., #etiquetas, #config...) e needServer(), que avisa quando a tela precisa do servidor.
  Carregado depois dos módulos que ele abre e termina chamando route() para abrir a tela do endereço atual.
*/

// ================================================================== navegação
const MODS = ['inicio', 'coletas', 'laudos', 'equip', 'receb', 'config', 'auditoria', 'etiquetas', 'rede'];
function showModule(mod) {
  if (!MODS.includes(mod)) mod = 'inicio';
  for (const m of MODS) $('#mod-' + m).hidden = m !== mod;
  $('#act-coletas').hidden = mod !== 'coletas';
  document.body.dataset.pagina = mod;
  // menu, título da página e aba do navegador (nav.js)
  if (typeof marcarNav === 'function') marcarNav();
}

async function route() {
  const h = decodeURIComponent(location.hash.replace(/^#\/?/, ''));
  const [mod, arg] = h.split('/');
  if (MD.dirty && MD.cur && !(mod === 'modelo' && (arg === MD.cur.id || !MD.cur.id)) && !confirm('Há alterações não salvas no modelo. Sair mesmo assim?')) {
    history.replaceState(null, '', '#modelo/' + (MD.cur.id || 'novo')); return;
  }
  if (mod !== 'modelo') { MD.dirty = false; MD.cur = null; }
  if (mod === 'qr' && typeof resolverQr === 'function') return resolverQr(h); // etiqueta QR lida
  // sem permissão para o módulo: volta ao Início com o aviso (permissões conferidas de novo no servidor)
  if (typeof atualizarEu === 'function') await atualizarEu();
  NAV.semPermissao = '';
  if (typeof avisoSoLeitura === 'function') avisoSoLeitura(modDaRota());
  if (typeof podeVer === 'function' && !podeVer(modDaRota(), nivelDaRota())) {
    const it = NAV_ITENS.find(i => i.k === navChave()); NAV.semPermissao = it ? valor(it.t) : 'esta página';
    history.replaceState(null, '', '#inicio'); showModule('inicio'); return renderInicio();
  }
  if (['laudos', 'laudo', 'modelos', 'modelo'].includes(mod)) {
    if (LD.dirty && LD.cur && !(mod === 'laudo' && arg === LD.cur.id) && !confirm('Há alterações não salvas no laudo. Sair mesmo assim?')) {
      history.replaceState(null, '', '#laudo/' + (LD.cur.id || 'novo')); return;
    }
    showModule('laudos');
    if (mod === 'modelos') { LD.dirty = false; LD.cur = null; return renderModelos(); }
    if (mod === 'modelo') { LD.dirty = false; LD.cur = null; return editModelo(arg || 'novo'); }
    if (mod === 'laudo' && arg) return openLaudo(arg);
    LD.dirty = false; LD.cur = null;
    return renderLaudoList();
  }
  if (mod === 'equip') { showModule('equip'); return renderEquip(arg || ''); }
  if (mod === 'receb') { await carregarTextosReceb(); showModule('receb'); return renderReceb(h.split('/').slice(1).join('/') || ''); }
  if (mod === 'coletas') return showModule('coletas');
  if (mod === 'auditoria') { showModule('auditoria'); return renderAuditoria(); }
  if (mod === 'rede') { showModule('rede'); return renderRede(arg || ''); }
  if (mod === 'etiqueta' && /^\d{1,6}$/.test(arg || '')) { showModule('etiquetas'); return renderEtiquetaNum(+arg); }
  if (mod.split('~')[0] === 'etiquetas') { showModule('etiquetas'); return renderEtiquetas(h.split('~').slice(1).join('~')); }
  if (mod === 'config') { await carregarTextosReceb(); showModule('config'); return arg === 'usuarios' ? renderUsuarios() : arg === 'downloads' ? renderDownloadsConfig() : renderConfig(); }
  showModule('inicio');
  renderInicio();
}
window.addEventListener('hashchange', route);
document.addEventListener('click', e => {
  const b = e.target.closest('[data-mod]');
  if (b) { e.preventDefault(); location.hash = b.dataset.mod; }
});
window.addEventListener('beforeunload', e => { if (LD.dirty || MD.dirty) { e.preventDefault(); e.returnValue = ''; } });

// ================================================================== acesso ao servidor
async function needServer(el, opc = {}) {
  if (location.protocol === 'file:') {
    el.innerHTML = '<div class="panel"><h2>Requer o servidor</h2><p>Este módulo guarda os dados no servidor. Abra a interface pelo endereço do servidor (ex.: http://IP-DO-SERVIDOR).</p></div>';
    return false;
  }
  // sem servidor, não espera o tempo todo da rede (no 4G/5G o IP da rede local não responde nada)
  const sabidoOffline = typeof OFF !== 'undefined' && !OFF.online;
  // conferência neutra (qualquer usuário logado pode): o módulo carrega os próprios dados depois
  const r = await api('api/eu', { signal: AbortSignal.timeout(sabidoOffline ? 3000 : 10000) }).catch(() => null);
  // Recebimentos (entregas, locais, SELBs, impressoras, suprimentos) funcionam offline com a cópia guardada
  if ((!r || r.status >= 502) && opc.offline && typeof offTemDados === 'function') {
    if (await offTemDados()) return true;
    el.innerHTML = `<div class="panel"><h2>Sem conexão com o servidor</h2><p>Ainda não há cópia dos dados neste aparelho. Abra a Central uma vez com conexão (na rede do servidor${srv.token ? '' : ', com o token de leitura'}); a cópia é feita sozinha e depois esta tela funciona offline.</p></div>`;
    return false;
  }
  if (!r) { el.innerHTML = '<div class="panel"><p class="err">Servidor indisponível.</p></div>'; return false; }
  if (r.status === 401) {
    el.innerHTML = `<div class="panel"><h2>Token de leitura</h2><p>Este servidor exige o token de leitura.</p>${campoTokenHtml('mtok', !!srv.token)}</div>`;
    ligarCampoToken('mtok', route);
    return false;
  }
  if (r.ok) { const eu = await r.json().catch(() => null); if (eu && typeof aplicarEu === 'function') aplicarEu(eu); }
  // laudos e equipamentos usam a lista de laudos
  if (opc.laudos) { const rl = await api('api/laudos').catch(() => null); LD.list = rl && rl.ok ? await rl.json() : []; }
  return true;
}
async function loadColetasList() {
  const r = await api('api/coletas').catch(() => null);
  if (r && r.ok) srv.list = await r.json();
  return srv.list || [];
}

route();
