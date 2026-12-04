'use strict';
/*
  Busca global (Ctrl+K, "/" ou o botão do topo): impressoras/SELBs, locais, laudos, equipamentos (patrimônio ou nome do
  PC) e as páginas do menu — só o que a pessoa pode ver. Também lê etiquetas QR (câmera ao vivo quando o navegador
  permite; senão, por foto) e abre a página do item.
  Etiqueta: <servidor>/q/i/SELB, /q/l/ID-do-local, /q/e/PATRIMONIO -> o servidor manda para #qr/tipo/id, e aqui a
  Central escolhe a página conforme a permissão (ex.: sem Impressoras, abre o cadastro do SELB).
*/
const BUSCA = { dados: null, em: 0, sel: 0, itens: [] };
const semAcento = t => String(t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
// endereço da Central para as etiquetas (no app, o servidor configurado)
function baseCentral() {
  const b = typeof APP !== 'undefined' && APP && srv.base ? srv.base : new URL('.', location.href).href;
  return b.replace(/\/?$/, '/');
}
const urlEtiqueta = (tipo, id) => baseCentral() + 'q/' + tipo + '/' + encodeURIComponent(id);

// #qr/tipo/id: página certa para quem abriu
function resolverQr(h) {
  const m = h.match(/^qr\/([ilen])\/(.+)$/);
  let id = ''; try { id = m ? decodeURIComponent(m[2]).trim() : ''; } catch { /* inválido */ }
  const pv = k => typeof podeVer !== 'function' || podeVer(k);
  let destino = 'inicio';
  if (m && id && m[1] === 'i') destino = pv('impressoras.status') ? 'receb/impressoras~' + encodeURIComponent(id.toUpperCase()) : pv('cadastros.selbs') ? 'receb/selbs~' + encodeURIComponent(id.toUpperCase()) : 'inicio';
  if (m && id && m[1] === 'l' && pv('cadastros.locais')) destino = 'receb/locais~' + encodeURIComponent(id);
  if (m && id && m[1] === 'e' && pv('laudos.equip')) destino = 'equip/' + encodeURIComponent('P:' + id);
  if (m && /^\d{1,6}$/.test(id) && m[1] === 'n' && pv('cadastros.etiquetas')) destino = 'etiqueta/' + (+id); // etiqueta numerada
  if (destino === 'inicio' && m) NAV.semPermissao = 'a etiqueta lida';
  history.replaceState(null, '', '#' + destino);
  return route();
}

// ---------------------------------------------------------------- dados (só o que a pessoa pode ver)
async function dadosBusca() {
  if (BUSCA.dados && Date.now() - BUSCA.em < 60000) return BUSCA.dados;
  const pv = k => typeof podeVer !== 'function' || podeVer(k);
  const pega = p => api(p).then(r => r.ok ? r.json() : null).catch(() => null);
  const [selbs, mon, locais, laudos, coletas, etqNum, fichas] = await Promise.all([
    pv(['cadastros', 'impressoras', 'entregas', 'estoque']) ? pega('api/receb-selbs') : null,
    pv(['impressoras', 'estoque', 'cadastros', 'entregas']) ? pega('api/monitor') : null,
    pv(['cadastros', 'impressoras', 'entregas', 'estoque']) ? pega('api/receb-locais') : null,
    pv(['laudos.laudos', 'laudos.equip']) ? pega('api/laudos') : null,
    pv('coletas.coletas') ? pega('api/coletas') : null,
    pv('cadastros.etiquetas') ? pega('api/etiquetas-num') : null,
    pv(['laudos.equip', 'laudos.laudos', 'cadastros.etiquetas']) ? pega('api/equipamentos') : null]);
  const out = [];
  // impressoras/equipamentos por SELB: cadastro + monitor (IP, status, local)
  const porSelb = new Map();
  for (const s of selbs || []) porSelb.set(s.selb, { ...s });
  for (const i of (mon && mon.impressoras) || []) porSelb.set(i.selb, { ...(porSelb.get(i.selb) || {}), ...i, localTxt: localImp(i), online: i.online });
  const verImp = pv('impressoras.status'), verCad = pv('cadastros.selbs');
  for (const s of porSelb.values()) {
    const nome = [s.marca, s.modelo].filter(Boolean).join(' ');
    out.push({ tipo: 'selb', ic: 'impressora', id: s.selb, titulo: s.selb + (nome ? ' · ' + nome : ''), sub: [s.localTxt || s.local, s.ip, s.serie && 'série ' + s.serie].filter(Boolean).join(' · '),
      texto: [s.selb, nome, s.local, s.localTxt, s.ip, s.serie, s.obs].join(' '), chave: s.selb,
      href: verImp ? '#receb/impressoras~' + encodeURIComponent(s.selb) : verCad ? '#receb/selbs~' + encodeURIComponent(s.selb) : '',
      extra: verImp && verCad ? [['Cadastro', '#receb/selbs~' + encodeURIComponent(s.selb)]] : [], qr: ['i', s.selb], status: s.online === false ? 'fora do ar' : '',
      et: { principal: s.selb, modelo: nome, local: s.localTxt || s.local || '', ip: s.ip || '', serie: s.serie || '' } });
  }
  const verLoc = pv('cadastros.locais'), nomesLoc = new Map((locais || []).map(l => [l.id, l.nome]));
  for (const l of locais || []) {
    const end = [l.logradouro && l.logradouro + (l.numero ? ', ' + l.numero : ''), l.bairro, l.cidade].filter(Boolean).join(' · ');
    out.push({ tipo: 'local', ic: 'local', id: l.id, titulo: (l.pai && nomesLoc.get(l.pai) ? nomesLoc.get(l.pai) + ' › ' : '') + l.nome, sub: end || l.referencia || '',
      texto: [l.nome, nomesLoc.get(l.pai), l.logradouro, l.bairro, l.cidade, l.cep, l.referencia].join(' '), chave: l.nome,
      href: verLoc ? '#receb/locais~' + l.id : '', qr: ['l', l.id],
      et: { principal: l.nome, local: l.pai && nomesLoc.get(l.pai) ? nomesLoc.get(l.pai) : '', endereco: end } });
  }
  const verLaudo = pv('laudos.laudos'), verEq = pv('laudos.equip'), equips = new Map();
  for (const l of laudos || []) {
    if (verLaudo) out.push({ tipo: 'laudo', ic: 'doc', id: l.id, titulo: 'Laudo ' + (l.numero || ''), sub: [l.patrimonio && 'patrimônio ' + l.patrimonio, l.computador, l.problema].filter(Boolean).join(' · '),
      texto: [l.numero, l.patrimonio, l.computador, l.problema, l.local, l.setor].join(' '), chave: String(l.numero || ''), href: '#laudo/' + l.id });
    if (verEq) { const k = chaveEquip(l.patrimonio, l.computador); if (!equips.has(k)) equips.set(k, { k, patrimonio: k.startsWith('P:') ? k.slice(2) : '', nomes: new Set() }); if (l.computador) equips.get(k).nomes.add(l.computador); }
  }
  for (const c of coletas || []) {
    const k = chaveEquip(c.patrimonio, c.computador);
    if (!equips.has(k)) equips.set(k, { k, patrimonio: k.startsWith('P:') ? k.slice(2) : '', nomes: new Set() });
    if (c.computador) equips.get(k).nomes.add(c.computador);
  }
  // fichas (cadastro manual): modelo, série, local e setor também acham o equipamento
  for (const f of fichas || []) {
    const k = 'P:' + f.patrimonio;
    if (!equips.has(k)) equips.set(k, { k, patrimonio: f.patrimonio, nomes: new Set() });
    equips.get(k).ficha = f; if (f.nomePc) equips.get(k).nomes.add(f.nomePc);
  }
  for (const e of equips.values()) {
    const nomes = [...e.nomes], f = e.ficha;
    const desc = f ? [[EQ_TIPOS[f.tipo], f.marca, f.modelo].filter(Boolean).join(' '), [f.localNome, f.setor].filter(Boolean).join(' · ')].filter(Boolean).join(' · ') : '';
    out.push({ tipo: 'equip', ic: 'monitor', id: e.k, titulo: e.patrimonio ? 'Patrimônio ' + e.patrimonio : nomes[0] || e.k.slice(2), sub: [desc, nomes.join(', ')].filter(Boolean).join(' · '),
      texto: [e.patrimonio, ...nomes, f && [f.marca, f.modelo, f.serie, f.localNome, f.setor, f.responsavel, EQ_TIPOS[f.tipo]].join(' ')].join(' '), chave: e.patrimonio || nomes[0] || '', href: verEq ? '#equip/' + encodeURIComponent(e.k) : '', qr: e.patrimonio ? ['e', e.patrimonio] : null,
      et: { principal: e.patrimonio, pc: nomes.join(', ') } });
  }
  // etiquetas numeradas: pelo número (com ou sem zeros) e pelo que estão vinculadas; o item vinculado também acha pelo número
  for (const t of (etqNum && etqNum.tags) || []) {
    const v = t.vinculo, num = String(t.n).padStart(6, '0');
    out.push({ tipo: 'etq', ic: 'qr', id: String(t.n), titulo: 'Etiqueta nº ' + num, sub: v ? (v.tipo === 'livre' ? v.texto : [v.id, v.texto].filter(Boolean).join(' · ')) + (t.servicos ? ` · ${t.servicos} registro(s)` : '') : 'não vinculada',
      texto: [num, t.n, v && v.id, v && v.texto, t.ultimo && t.ultimo.texto].join(' '), chave: num, href: '#etiqueta/' + t.n });
    if (v) { const alvo = out.find(x => (v.tipo === 'i' && x.tipo === 'selb' && x.id === v.id) || (v.tipo === 'l' && x.tipo === 'local' && x.id === v.id) || (v.tipo === 'e' && x.tipo === 'equip' && x.id === 'P:' + v.id)); if (alvo) { alvo.texto += ' ' + num + ' ' + t.n; alvo.sub += (alvo.sub ? ' · ' : '') + 'etiqueta ' + num; } }
  }
  // páginas do menu
  for (const i of NAV_ITENS.filter(i => navPermitido(i) && !i.ext)) out.push({ tipo: 'pagina', ic: i.ic, titulo: valor(i.t), sub: valor(i.sub) || '', texto: valor(i.t) + ' ' + (valor(i.sub) || ''), chave: valor(i.t), href: i.href });
  out.forEach(x => { x.n = semAcento(x.texto); x.c = semAcento(x.chave).replace(/\s+/g, ''); });
  BUSCA.todos = out; BUSCA.dados = out.filter(x => x.href); BUSCA.em = Date.now();
  return BUSCA.dados;
}
const podeEtiquetas = () => typeof podeVer !== 'function' || podeVer(['impressoras', 'cadastros', 'laudos.equip']);
const TIPO_BUSCA = { etq: 'Etiquetas numeradas', pagina: 'Páginas', selb: 'Impressoras e equipamentos (SELB)', local: 'Locais', equip: 'Equipamentos (patrimônio)', laudo: 'Laudos' };
function procurar(lista, q) {
  const termos = semAcento(q).split(/\s+/).filter(Boolean), qc = semAcento(q).replace(/\s+/g, '');
  if (!termos.length) return [];
  return lista.filter(x => termos.every(t => x.n.includes(t)))
    .map(x => ({ x, p: (x.c === qc ? 0 : x.c.startsWith(qc) ? 1 : semAcento(x.titulo).includes(termos[0]) ? 2 : 3) + (x.tipo === 'pagina' ? .5 : 0) }))
    .sort((a, b) => a.p - b.p || a.x.titulo.localeCompare(b.x.titulo, 'pt', { numeric: true })).slice(0, 40).map(a => a.x);
}

// ---------------------------------------------------------------- janela
function abrirBusca(texto = '') {
  if (document.querySelector('.dlg-busca')) { document.querySelector('#bgQ').focus(); return; }
  const d = document.createElement('dialog'); d.className = 'dlg dlg-busca';
  const podeQr = typeof podeVer !== 'function' || podeVer(['impressoras', 'cadastros', 'laudos.equip']);
  d.innerHTML = `<div class="bg-cab">${IC('busca')}<input id="bgQ" type="search" placeholder="SELB, IP, local, patrimônio, nº da etiqueta, laudo…" autocomplete="off" spellcheck="false" aria-label="Buscar na Central" value="${esc(texto)}">
      ${podeQr ? `<button type="button" class="btn ghost small" id="bgLer" title="Ler a etiqueta QR com a câmera">${IC('qr')}<span>Ler etiqueta</span></button>` : ''}
      <button type="button" class="btn ghost small" id="bgFechar" aria-label="Fechar">${IC('fechar')}</button></div>
    <div class="bg-res" id="bgRes" role="listbox"><p class="muted bg-dica">Carregando…</p></div>
    <div class="bg-pe muted"><span><kbd>↑</kbd><kbd>↓</kbd> escolher</span><span><kbd>Enter</kbd> abrir</span><span><kbd>Esc</kbd> fechar</span><span class="bg-atalho"><kbd>Ctrl</kbd>+<kbd>K</kbd> abre de qualquer página</span></div>`;
  document.body.appendChild(d); d.showModal();
  const q = d.querySelector('#bgQ'), res = d.querySelector('#bgRes');
  d.addEventListener('close', () => d.remove());
  d.addEventListener('click', e => { if (e.target === d) d.close(); }); // clique fora
  d.querySelector('#bgFechar').onclick = () => d.close();
  if (d.querySelector('#bgLer')) d.querySelector('#bgLer').onclick = () => lerEtiqueta(t => { if (!abrirLido(t)) { q.value = t; desenhar(); } else d.close(); });
  const desenhar = () => {
    const v = q.value.trim();
    if (!BUSCA.dados) return;
    if (!v) { res.innerHTML = `<p class="muted bg-dica">Digite para buscar em ${BUSCA.dados.filter(x => x.tipo === 'selb').length} impressoras/SELBs, ${BUSCA.dados.filter(x => x.tipo === 'local').length} locais, ${BUSCA.dados.filter(x => x.tipo === 'equip').length} equipamentos, ${BUSCA.dados.filter(x => x.tipo === 'laudo').length} laudos e as páginas.</p>`; BUSCA.itens = []; return; }
    BUSCA.itens = procurar(BUSCA.dados, v); BUSCA.sel = 0;
    if (!BUSCA.itens.length) { res.innerHTML = `<p class="muted bg-dica">Nada encontrado para “${esc(v)}”.</p>`; return; }
    let grupo = '';
    res.innerHTML = BUSCA.itens.map((x, i) => {
      const cab = x.tipo !== grupo ? `<div class="bg-grupo">${esc(TIPO_BUSCA[x.tipo])}</div>` : ''; grupo = x.tipo;
      return `${cab}<div class="bg-item" role="option" data-i="${i}"><a href="${esc(x.href)}" class="bg-link" tabindex="-1"><span class="bg-ic">${IC(x.ic)}</span><span class="bg-txt"><span class="bg-tit"><b>${esc(x.titulo)}</b>${x.status ? `<span class="badge bad">${esc(x.status)}</span>` : ''}</span><small class="muted">${esc(x.sub)}</small></span></a>
        <span class="bg-acoes">${(x.extra || []).map(([t, h]) => `<a class="btn ghost small" href="${esc(h)}" tabindex="-1">${esc(t)}</a>`).join('')}${x.qr && podeEtiquetas() ? `<a class="btn ghost small" href="#etiquetas~${esc(x.qr[0] + ':' + encodeURIComponent(x.qr[1]))}" title="Imprimir a etiqueta QR" tabindex="-1">${IC('qr')}</a>` : ''}</span></div>`;
    }).join('');
    marcar();
  };
  const marcar = () => res.querySelectorAll('.bg-item').forEach(el => { const on = +el.dataset.i === BUSCA.sel; el.classList.toggle('on', on); el.setAttribute('aria-selected', String(on)); if (on) el.scrollIntoView({ block: 'nearest' }); });
  res.addEventListener('click', e => { if (e.target.closest('a')) setTimeout(() => d.close(), 0); });
  res.addEventListener('mousemove', e => { const it = e.target.closest('.bg-item'); if (it && +it.dataset.i !== BUSCA.sel) { BUSCA.sel = +it.dataset.i; marcar(); } });
  q.addEventListener('input', desenhar);
  q.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); if (!BUSCA.itens.length) return; BUSCA.sel = (BUSCA.sel + (e.key === 'ArrowDown' ? 1 : -1) + BUSCA.itens.length) % BUSCA.itens.length; marcar(); }
    if (e.key === 'Enter') { e.preventDefault(); const x = BUSCA.itens[BUSCA.sel]; if (x) { d.close(); location.hash = x.href.slice(1); } }
  });
  q.focus();
  dadosBusca().then(() => { if (d.isConnected) desenhar(); }).catch(() => { res.innerHTML = '<p class="err bg-dica">Não foi possível carregar (sem conexão?).</p>'; });
}
document.addEventListener('keydown', e => {
  if ((e.ctrlKey || e.metaKey) && (e.key === 'k' || e.key === 'K')) { if (document.body.classList.contains('com-login')) return; e.preventDefault(); abrirBusca(); return; }
  if (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.target.closest('input, textarea, select, [contenteditable], dialog') && !document.body.classList.contains('com-login')) { e.preventDefault(); abrirBusca(); }
});
// botão no topo
(function botaoBusca() {
  const top = document.querySelector('header.top');
  if (!top || document.getElementById('btnBusca')) return;
  const b = document.createElement('button');
  b.type = 'button'; b.id = 'btnBusca'; b.className = 'btn ghost busca-btn noprint'; b.title = 'Buscar (Ctrl+K)'; b.setAttribute('aria-label', 'Buscar');
  b.innerHTML = `${IC('busca')}<span>Buscar</span><kbd>Ctrl K</kbd>`;
  b.onclick = () => abrirBusca();
  top.querySelector('.pg').after(b);
})();

// ---------------------------------------------------------------- leitura da etiqueta
// texto lido -> abre a página (true) ou não reconheceu (false: vira busca)
function abrirLido(t) {
  const s = String(t || '').trim();
  const m = s.match(/\/q\/([ilen])\/([^/?#\s]+)/);
  if (m) { location.hash = 'qr/' + m[1] + '/' + m[2]; return true; }
  const h = s.match(/#(qr\/[ilen]\/[^\s]+|etiqueta\/\d+|receb\/[^\s]+|equip\/[^\s]+|laudo\/[^\s]+)/);
  if (h) { location.hash = h[1]; return true; }
  return false;
}
async function decodificar(fonte, w, h) {
  if ('BarcodeDetector' in window) {
    try { const r = await new BarcodeDetector({ formats: ['qr_code'] }).detect(fonte); if (r.length) return r[0].rawValue; } catch { /* sem suporte: jsQR */ }
  }
  if (typeof jsQR !== 'function') await carregarScript('vendor/jsQR.js');
  const c = document.createElement('canvas'), esc2 = Math.min(1, 1200 / Math.max(w, h));
  c.width = Math.round(w * esc2); c.height = Math.round(h * esc2);
  const ctx = c.getContext('2d', { willReadFrequently: true }); ctx.drawImage(fonte, 0, 0, c.width, c.height);
  const r = jsQR(ctx.getImageData(0, 0, c.width, c.height).data, c.width, c.height, { inversionAttempts: 'attemptBoth' });
  return r ? r.data : '';
}
// câmera ao vivo (só em https/localhost) ou foto (funciona em qualquer endereço e no app)
function lerEtiqueta(achou) {
  const aoVivo = window.isSecureContext && navigator.mediaDevices && navigator.mediaDevices.getUserMedia && !(typeof APP !== 'undefined' && APP);
  if (!aoVivo) return lerPorFoto(achou);
  const d = document.createElement('dialog'); d.className = 'dlg dlg-camera';
  d.innerHTML = `<h2>Aponte para a etiqueta QR</h2><video playsinline muted></video><p class="muted" id="camMsg">Abrindo a câmera…</p>
    <div class="dlg-actions"><button type="button" class="btn ghost" id="camFoto">Tirar foto</button><button type="button" class="btn ghost" id="camFechar">Fechar</button></div>`;
  document.body.appendChild(d); d.showModal();
  const v = d.querySelector('video'); let fluxo = null, parar = false;
  const fim = () => { parar = true; if (fluxo) fluxo.getTracks().forEach(t => t.stop()); };
  d.addEventListener('close', () => { fim(); d.remove(); });
  d.querySelector('#camFechar').onclick = () => d.close();
  d.querySelector('#camFoto').onclick = () => { d.close(); lerPorFoto(achou); };
  navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } }).then(async s => {
    fluxo = s; v.srcObject = s; await v.play(); d.querySelector('#camMsg').textContent = 'Procurando o QR…';
    while (!parar) {
      if (v.videoWidth) { const t = await decodificar(v, v.videoWidth, v.videoHeight).catch(() => ''); if (t && !parar) { d.close(); achou(t); return; } }
      await new Promise(r => setTimeout(r, 250));
    }
  }).catch(() => { d.querySelector('#camMsg').textContent = 'Sem acesso à câmera. Use "Tirar foto".'; });
}
function lerPorFoto(achou) {
  const i = document.createElement('input'); i.type = 'file'; i.accept = 'image/*'; i.setAttribute('capture', 'environment');
  i.onchange = async () => {
    const f = i.files && i.files[0]; if (!f) return;
    const img = new Image(), url = URL.createObjectURL(f);
    img.onload = async () => { const t = await decodificar(img, img.naturalWidth, img.naturalHeight).catch(() => ''); URL.revokeObjectURL(url); if (t) achou(t); else alert('Não achei um QR na foto. Tente de mais perto, com a etiqueta inteira e sem reflexo.'); };
    img.onerror = () => { URL.revokeObjectURL(url); alert('Não consegui abrir a foto.'); };
    img.src = url;
  };
  i.click();
}
