'use strict';
/*
  Busca global (Ctrl+K, "/" ou o botão do topo): impressoras/SELBs, locais, laudos, equipamentos (patrimônio ou nome do
  PC) e as páginas do menu — só o que a pessoa pode ver. Também lê etiquetas QR (câmera ao vivo quando o navegador
  permite; senão, por foto) e abre a página do item.
  Etiqueta: <servidor>/q/i/SELB, /q/l/ID-do-local, /q/e/PATRIMONIO -> o servidor manda para #qr/tipo/id, e aqui a
  Central escolhe a página conforme a permissão (ex.: sem Impressoras, abre o cadastro do SELB).
*/
// IP que vai na etiqueta do patrimônio: só o fixo (DHCP muda, então não imprime)
const ipEtqFicha = f => { const ip = String(f.ip || '').trim(), rede = typeof redeDe === 'function' ? redeDe(f) : f.rede || '';
  return rede === 'dhcp' || !/^\d{1,3}(\.\d{1,3}){3}$/.test(ip) ? '' : ip; };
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
  if (m && id && m[1] === 'e' && pv('laudos.equip')) destino = 'equip/' + encodeURIComponent(chaveEquip(id));
  // etiqueta numerada com link secreto (lida pelo leitor da Central): abre o link, como a câmera do celular faria
  if (m && /^\d{1,6}$/.test(id) && m[1] === 'n' && !NAV.qrConferido) {
    const seguir = () => { NAV.qrConferido = true; try { resolverQr(h); } finally { NAV.qrConferido = false; } };
    api('api/qr-destino/' + (+id)).then(r => r.ok ? r.json() : null).then(j => {
      if (!j || !j.url) return seguir();
      if (typeof APP !== 'undefined' && APP && window.DiagApp) { DiagApp.abrirNoNavegador(j.url); if (history.length > 1) history.back(); else { history.replaceState(null, '', '#inicio'); route(); } }
      else location.href = j.url;
    }).catch(seguir);
    return;
  }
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
  if (fichas && typeof registrarAliasEquip === 'function') registrarAliasEquip(fichas); // patrimônio trocado: número antigo -> ficha atual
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
      texto: [e.patrimonio, ...nomes, f && (f.antigos || []).join(' '), f && [f.marca, f.modelo, f.serie, f.localNome, f.setor, f.responsavel, EQ_TIPOS[f.tipo]].join(' ')].join(' '), chave: e.patrimonio || nomes[0] || '', href: verEq ? '#equip/' + encodeURIComponent(e.k) : '', qr: e.patrimonio ? ['e', e.patrimonio] : null,
      et: { principal: e.patrimonio, pc: nomes.join(', '), modelo: f ? [f.marca, f.modelo].filter(Boolean).join(' ') : '', local: f ? [f.localNome, f.setor].filter(Boolean).join(' · ') : '', ip: f ? ipEtqFicha(f) : '' } });
  }
  // etiquetas numeradas: pelo número (com ou sem zeros) e pelo que estão vinculadas; o item vinculado também acha pelo número
  for (const t of (etqNum && etqNum.tags) || []) {
    const v = t.vinculo, num = String(t.n).padStart(6, '0');
    out.push({ tipo: 'etq', ic: 'qr', id: String(t.n), titulo: 'Etiqueta nº ' + num, sub: v ? (v.tipo === 'livre' ? v.texto : [v.id, v.texto].filter(Boolean).join(' · ')) + (t.servicos ? ` · ${t.servicos} registro(s)` : '') : 'não vinculada',
      texto: [num, t.n, v && v.id, v && v.texto, t.ultimo && t.ultimo.texto].join(' '), chave: num, href: '#etiqueta/' + t.n });
    if (v) { const alvo = out.find(x => (v.tipo === 'i' && x.tipo === 'selb' && x.id === v.id) || (v.tipo === 'l' && x.tipo === 'local' && x.id === v.id) || (v.tipo === 'e' && x.tipo === 'equip' && x.id === chaveEquip(v.id))); if (alvo) { alvo.texto += ' ' + num + ' ' + t.n; alvo.sub += (alvo.sub ? ' · ' : '') + 'etiqueta ' + num; } }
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
  // celular: botão direto para o leitor de etiqueta, ao lado da busca
  const q = document.createElement('button');
  q.type = 'button'; q.id = 'btnLerQr'; q.className = 'btn ghost busca-btn ler-qr-btn noprint'; q.title = 'Ler etiqueta QR'; q.setAttribute('aria-label', 'Ler etiqueta QR');
  q.innerHTML = IC('qr');
  q.onclick = () => lerEtiqueta(t => { if (!abrirLido(t)) abrirBusca(t); });
  b.after(q);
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
// ---- decodificação: BarcodeDetector (nativo, rápido) quando existe; senão jsQR num recorte do centro e no quadro todo
const LEITOR = { det: undefined, cv: null };
async function detectorNativo() {
  if (LEITOR.det !== undefined) return LEITOR.det;
  LEITOR.det = null;
  try { if ('BarcodeDetector' in window && (await BarcodeDetector.getSupportedFormats()).includes('qr_code')) LEITOR.det = new BarcodeDetector({ formats: ['qr_code'] }); } catch { /* sem suporte */ }
  return LEITOR.det;
}
// frac: lado do recorte central (fração do menor lado); max: maior lado depois de reduzir
function jsqrEm(fonte, w, h, frac, max) {
  const lado = Math.min(w, h) * frac, sx = frac < 1 ? (w - lado) / 2 : 0, sy = frac < 1 ? (h - lado) / 2 : 0, sw = frac < 1 ? lado : w, sh = frac < 1 ? lado : h;
  const k = Math.min(1, max / Math.max(sw, sh));
  const c = LEITOR.cv || (LEITOR.cv = document.createElement('canvas'));
  c.width = Math.round(sw * k); c.height = Math.round(sh * k);
  const ctx = c.getContext('2d', { willReadFrequently: true }); ctx.drawImage(fonte, sx, sy, sw, sh, 0, 0, c.width, c.height);
  const r = jsQR(ctx.getImageData(0, 0, c.width, c.height).data, c.width, c.height, { inversionAttempts: 'attemptBoth' });
  return r ? r.data : '';
}
// tentativas: [[frac, max]...] — ao vivo, só o centro (rápido); na foto, várias escalas
async function decodificar(fonte, w, h, tentativas = [[1, 1200], [0.6, 1000], [1, 700]]) {
  const det = await detectorNativo();
  if (det) { try { const r = await det.detect(fonte); if (r.length) return r[0].rawValue; } catch { /* cai no jsQR */ } if (tentativas.length < 3) return ''; }
  if (typeof jsQR !== 'function') await carregarScript('vendor/jsQR.js');
  for (const [f, m] of tentativas) { const t = jsqrEm(fonte, w, h, f, m); if (t) return t; }
  return '';
}

// ---- leitor: tela cheia com mira, lanterna e zoom (quando a câmera tem), número digitado e foto como alternativa.
// Câmera ao vivo: app Android (a página é https dentro do app) e site em https/localhost; no site em http, só foto.
function lerEtiqueta(achou) {
  const aoVivo = window.isSecureContext && navigator.mediaDevices && navigator.mediaDevices.getUserMedia;
  const d = document.createElement('dialog'); d.className = 'leitor' + (aoVivo ? '' : ' sem-video');
  d.innerHTML = `<div class="leitor-topo"><b>Ler etiqueta</b><button type="button" class="leitor-x" data-l="fechar" aria-label="Fechar">${IC('fechar')}</button></div>
    <div class="leitor-cena">${aoVivo ? '<video playsinline muted autoplay></video>' : ''}<div class="leitor-mira"><i></i><i></i><i></i><i></i></div></div>
    <div class="leitor-baixo">
      <p class="leitor-msg" data-l="msg">${aoVivo ? 'Abrindo a câmera…' : 'A câmera ao vivo só funciona no app ou com o site em https. Tire uma foto da etiqueta ou digite o número.'}</p>
      <div class="leitor-ctl"><input type="range" data-l="zoom" min="1" max="1" step="0.1" value="1" aria-label="Zoom" hidden>
        <button type="button" class="leitor-bt" data-l="luz" hidden>${IC('lampada')}<span>Lanterna</span></button>
        <button type="button" class="leitor-bt${aoVivo ? '' : ' forte'}" data-l="foto">${IC('camera')}<span>${aoVivo ? 'Foto' : 'Tirar foto'}</span></button></div>
      <form class="leitor-num" data-l="num"><input inputmode="numeric" autocomplete="off" placeholder="nº da etiqueta (ex.: 123)" aria-label="Número da etiqueta"><button class="btn" type="submit">Abrir</button></form>
    </div>`;
  document.body.appendChild(d); d.showModal();
  const $l = k => d.querySelector(`[data-l="${k}"]`), msg = t => { $l('msg').textContent = t; };
  let fluxo = null, parar = false, faixa = null;
  const fim = () => { parar = true; if (fluxo) fluxo.getTracks().forEach(t => t.stop()); };
  const pronto = t => { if (parar) return; fim(); try { navigator.vibrate && navigator.vibrate(60); } catch { /* sem vibração */ } d.classList.add('leu'); setTimeout(() => { d.close(); achou(t); }, 180); };
  d.addEventListener('close', () => { fim(); d.remove(); });
  d.addEventListener('cancel', () => fim());
  $l('fechar').onclick = () => d.close();
  $l('foto').onclick = () => lerPorFoto(t => pronto(t));
  $l('num').onsubmit = e => {
    e.preventDefault(); const v = e.target.querySelector('input').value.trim(); if (!v) return;
    pronto(/^\d{1,6}$/.test(v) ? '#etiqueta/' + (+v) : v); // número: a etiqueta; outro texto: vira busca
  };
  if (!aoVivo) return;
  navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } } }).then(async s => {
    if (parar) { s.getTracks().forEach(t => t.stop()); return; }
    fluxo = s; faixa = s.getVideoTracks()[0];
    const v = d.querySelector('video'); v.srcObject = s;
    try { await v.play(); } catch { /* autoplay: segue */ }
    const caps = faixa.getCapabilities ? faixa.getCapabilities() : {};
    try { if (caps.focusMode && caps.focusMode.includes('continuous')) await faixa.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }); } catch { /* sem foco contínuo */ }
    if (caps.torch) { let on = false; const b = $l('luz'); b.hidden = false; b.onclick = async () => { on = !on; try { await faixa.applyConstraints({ advanced: [{ torch: on }] }); b.classList.toggle('on', on); } catch { b.hidden = true; } }; }
    if (caps.zoom && caps.zoom.max > caps.zoom.min) {
      const z = $l('zoom'); z.min = caps.zoom.min; z.max = Math.min(caps.zoom.max, 8); z.step = caps.zoom.step || 0.1; z.value = (faixa.getSettings().zoom || caps.zoom.min); z.hidden = false;
      z.oninput = () => faixa.applyConstraints({ advanced: [{ zoom: +z.value }] }).catch(() => {});
    }
    msg('Aponte para o QR da etiqueta, dentro do quadro.');
    // ao vivo: o centro (onde fica a mira) a cada ~120 ms; de vez em quando, o quadro todo
    let n = 0;
    while (!parar) {
      if (v.videoWidth && !document.hidden) {
        const t = await decodificar(v, v.videoWidth, v.videoHeight, n++ % 4 === 3 ? [[1, 900]] : [[0.7, 640]]).catch(() => '');
        if (t) return pronto(t);
      }
      await new Promise(r => setTimeout(r, 120));
    }
  }).catch(e => {
    msg(e && e.name === 'NotAllowedError' ? 'Sem permissão para a câmera. Libere nas configurações do navegador/app, ou use a foto ou o número.' : 'Não consegui abrir a câmera. Use a foto ou digite o número.');
    $l('foto').classList.add('forte');
  });
}
function lerPorFoto(achou) {
  const i = document.createElement('input'); i.type = 'file'; i.accept = 'image/*'; i.setAttribute('capture', 'environment');
  i.onchange = async () => {
    const f = i.files && i.files[0]; if (!f) return;
    const img = new Image(), url = URL.createObjectURL(f);
    img.onload = async () => { const t = await decodificar(img, img.naturalWidth, img.naturalHeight, [[1, 1600], [0.6, 1200], [0.4, 900], [1, 800]]).catch(() => ''); URL.revokeObjectURL(url); if (t) achou(t); else alert('Não achei um QR na foto. Tente de mais perto (a etiqueta ocupando boa parte da foto), sem reflexo, ou digite o número.'); };
    img.onerror = () => { URL.revokeObjectURL(url); alert('Não consegui abrir a foto.'); };
    img.src = url;
  };
  i.click();
}
