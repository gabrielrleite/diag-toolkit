'use strict';
/*
  Etiquetas QR (#etiquetas, ou #etiquetas~i:SELB,l:ID,e:PATRIMONIO já com itens marcados): impressoras/SELBs, locais e
  equipamentos (patrimônio). O QR leva a <servidor>/q/tipo/id, que abre a página do item na Central (a câmera do
  celular, ou "Ler etiqueta" na busca). Folha A4 com várias etiquetas (pular as já usadas) ou impressora de etiquetas
  (uma por página, no tamanho exato).
*/
const ETQ = { tipo: 'i', sel: new Set(), filtro: '' };
const ETQ_FORMATOS = {
  'a4-3x7': { nome: 'Folha A4 · 3 × 7 (63,5 × 38,1 mm)', a4: true, w: 63.5, h: 38.1, col: 3, lin: 7, mx: 7.2, my: 15.1, gx: 2.5, gy: 0 },
  'a4-2x7': { nome: 'Folha A4 · 2 × 7 (99,1 × 38,1 mm)', a4: true, w: 99.1, h: 38.1, col: 2, lin: 7, mx: 4.7, my: 15.1, gx: 2.5, gy: 0 },
  'a4-4x10': { nome: 'Folha A4 · 4 × 10 (48,5 × 25,4 mm)', a4: true, w: 48.5, h: 25.4, col: 4, lin: 10, mx: 8, my: 21.5, gx: 0, gy: 0 },
  'rolo-50x30': { nome: 'Impressora de etiquetas · 50 × 30 mm', w: 50, h: 30 },
  'rolo-62x29': { nome: 'Impressora de etiquetas · 62 × 29 mm', w: 62, h: 29 },
  'rolo-custom': { nome: 'Impressora de etiquetas · outro tamanho', w: 60, h: 40, custom: true },
};
const ETQ_TIPOS = { i: ['Impressoras e SELBs', 'selb'], l: ['Locais', 'local'], e: ['Equipamentos (patrimônio)', 'equip'] };
function etqOpcoes() {
  let o = {}; try { o = JSON.parse(localStorage.getItem('diagEtiquetas') || '{}') || {}; } catch { /* sem storage */ }
  return { formato: 'a4-3x7', pular: 0, w: 60, h: 40, local: true, ip: true, modelo: true, rodape: '', ...o };
}
const etqGuardar = o => { try { localStorage.setItem('diagEtiquetas', JSON.stringify({ ...o, pular: 0 })); } catch { /* sem storage */ } };

// QR em SVG (vendor/qrcode.js, carregado na primeira vez)
async function qrSvg(texto) {
  if (typeof qrcode !== 'function') await carregarScript('vendor/qrcode.js');
  const q = qrcode(0, 'M'); q.addData(texto); q.make();
  const n = q.getModuleCount(), m = 2; let d = '';
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (q.isDark(y, x)) d += `M${x + m} ${y + m}h1v1h-1z`;
  return `<svg class="etq-qr" viewBox="0 0 ${n + 2 * m} ${n + 2 * m}" shape-rendering="crispEdges" aria-hidden="true"><rect width="100%" height="100%" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
}
const linhasEtq = (x, o) => {
  const e = x.et || {};
  return x.tipo === 'selb' ? [o.modelo && e.modelo, o.local && e.local, o.ip && e.ip && 'IP ' + e.ip]
    : x.tipo === 'local' ? [o.local && e.local, o.local && e.endereco] : [e.pc];
};
const classeLinha = (x, l) => /^IP /.test(l) ? 'etq-linha etq-ip' : 'etq-linha';
// texto principal menor quando é comprido (nome de local), sem quebrar no meio da palavra
const tamPrincipal = t => { const n = String(t).length; return n > 28 ? ' p3' : n > 16 ? ' p2' : n > 9 ? ' p1' : ''; };
async function etiquetaHtml(x, o) {
  const titulo = x.tipo === 'equip' ? 'Patrimônio' : x.tipo === 'local' ? 'Local' : '';
  return `<div class="etq"><div class="etq-qrbox">${await qrSvg(urlEtiqueta(x.qr[0], x.qr[1]))}</div><div class="etq-txt">
    ${titulo ? `<small class="etq-tit">${esc(titulo)}</small>` : ''}<b class="etq-principal${tamPrincipal(x.et.principal || x.qr[1])}">${esc(x.et.principal || x.qr[1])}</b>
    ${linhasEtq(x, o).filter(Boolean).map(l => `<span class="${classeLinha(x, l)}">${esc(l)}</span>`).join('')}
    ${o.rodape ? `<small class="etq-rodape">${esc(o.rodape)}</small>` : ''}</div></div>`;
}
// páginas (A4 com grade, ou uma etiqueta por página)
async function paginasEtq(itens, o) {
  const f = ETQ_FORMATOS[o.formato] || ETQ_FORMATOS['a4-3x7'], w = f.custom ? o.w : f.w, h = f.custom ? o.h : f.h;
  const htmls = await Promise.all(itens.map(x => etiquetaHtml(x, o)));
  const est = `--etq-w:${w}mm;--etq-h:${h}mm;`;
  if (!f.a4) return { css: `@page { size: ${w}mm ${h}mm; margin: 0; }`, paginas: htmls.map(e => `<div class="etq-pag etq-rolo" style="${est}width:${w}mm;height:${h}mm">${e}</div>`) };
  const porPag = f.col * f.lin, celulas = [...Array(Math.min(o.pular, porPag - 1)).fill('<div class="etq etq-vazia"></div>'), ...htmls], paginas = [];
  for (let i = 0; i < celulas.length; i += porPag) paginas.push(`<div class="etq-pag etq-a4" style="${est}padding:${f.my}mm ${f.mx}mm;grid-template-columns:repeat(${f.col}, ${w}mm);grid-auto-rows:${h}mm;column-gap:${f.gx}mm;row-gap:${f.gy}mm">${celulas.slice(i, i + porPag).join('')}</div>`);
  return { css: '@page { size: A4; margin: 0; }', paginas };
}

async function renderEtiquetas(arg) {
  const el = $('#mod-etiquetas');
  el.innerHTML = '<div class="panel">Carregando...</div>';
  if (!(await needServer(el, { offline: true }))) return;
  await dadosBusca();
  const todos = (BUSCA.todos || []).filter(x => x.qr && x.et);
  // itens vindos do link (busca, página da impressora...)
  if (arg) { ETQ.sel = new Set(arg.split(',').map(s => { const [t, ...id] = s.split(':'); try { return t + ':' + decodeURIComponent(id.join(':')); } catch { return ''; } }).filter(k => /^[ile]:./.test(k))); const t0 = [...ETQ.sel][0]; if (t0) ETQ.tipo = t0[0]; }
  const o = etqOpcoes(), chave = x => x.qr[0] + ':' + x.qr[1];
  el.innerHTML = `<div class="panel noprint">
      <div class="head-row"><h2>${IC('qr')}Etiquetas QR</h2><span class="muted" id="etqN"></span></div>
      <p class="muted">Cole a etiqueta no equipamento ou na porta do local: a câmera do celular abre a página dele na Central (ou use <b>Buscar › Ler etiqueta</b>). O QR leva a <code>${esc(baseCentral())}q/…</code>.</p>
      <div class="etq-abas" role="tablist">${Object.entries(ETQ_TIPOS).map(([t, [n]]) => `<button type="button" class="${ETQ.tipo === t ? 'on' : ''}" data-etq-tipo="${t}">${esc(n)} <small>(${todos.filter(x => x.qr[0] === t).length})</small></button>`).join('')}</div>
      <div class="filters"><input type="search" id="etqFiltro" placeholder="Filtrar: SELB, local, IP, patrimônio…" value="${esc(ETQ.filtro)}">
        <button type="button" class="btn ghost small" id="etqTodos">Marcar os mostrados</button><button type="button" class="btn ghost small" id="etqNenhum">Desmarcar todos</button></div>
      <div class="etq-lista" id="etqLista"></div>
    </div>
    <div class="panel noprint"><div class="head-row"><h2>Formato</h2></div>
      <div class="etq-opcoes">
        <label>Papel <select id="etqFormato">${Object.entries(ETQ_FORMATOS).map(([k, f]) => `<option value="${k}" ${o.formato === k ? 'selected' : ''}>${esc(f.nome)}</option>`).join('')}</select></label>
        <label id="etqTamBox">Tamanho (mm) <span class="etq-tam"><input type="number" id="etqW" min="20" max="150" step="0.5" value="${o.w}"> × <input type="number" id="etqH" min="15" max="150" step="0.5" value="${o.h}"></span></label>
        <label id="etqPularBox">Pular etiquetas já usadas <input type="number" id="etqPular" min="0" max="60" value="0"></label>
        <label>Texto no rodapé <input id="etqRodape" maxlength="60" placeholder="ex.: Suporte TI · ramal 1234" value="${esc(o.rodape)}"></label>
      </div>
      <div class="etq-campos"><span class="lbl">Mostrar</span>
        <label class="chk"><input type="checkbox" id="etqModelo" ${o.modelo ? 'checked' : ''}> modelo</label>
        <label class="chk"><input type="checkbox" id="etqLocal" ${o.local ? 'checked' : ''}> local / endereço</label>
        <label class="chk"><input type="checkbox" id="etqIp" ${o.ip ? 'checked' : ''}> IP</label></div>
      <div class="dlg-actions"><small class="muted">Na impressão, escala 100% (sem "ajustar à página") e sem margens.</small><button type="button" class="btn" id="etqImprimir">${IC('impressora')}Imprimir</button></div>
    </div>
    <div class="panel noprint"><div class="head-row"><h2>Prévia</h2><span class="muted" id="etqPrevN"></span></div><div class="etq-previa" id="etqPrevia"></div></div>`;
  const lerOpc = () => ({ formato: $('#etqFormato').value, w: +$('#etqW').value || 60, h: +$('#etqH').value || 40, pular: Math.max(0, +$('#etqPular').value || 0),
    rodape: $('#etqRodape').value.trim(), local: $('#etqLocal').checked, ip: $('#etqIp').checked, modelo: $('#etqModelo').checked });
  const escolhidos = () => todos.filter(x => ETQ.sel.has(chave(x)));
  const lista = () => {
    const f = semAcento(ETQ.filtro).split(/\s+/).filter(Boolean);
    const vis = todos.filter(x => x.qr[0] === ETQ.tipo && f.every(t => x.n.includes(t))).sort((a, b) => a.titulo.localeCompare(b.titulo, 'pt', { numeric: true }));
    $('#etqLista').innerHTML = vis.length ? vis.slice(0, 500).map(x => `<label class="chk etq-item"><input type="checkbox" data-etq="${esc(chave(x))}" ${ETQ.sel.has(chave(x)) ? 'checked' : ''}><span><b>${esc(x.titulo)}</b><small class="muted">${esc(x.sub)}</small></span></label>`).join('')
      + (vis.length > 500 ? `<p class="muted">Mostrando 500 de ${vis.length}: use o filtro.</p>` : '') : '<p class="muted">Nada aqui.</p>';
    $('#etqLista').querySelectorAll('[data-etq]').forEach(c => c.onchange = () => { if (c.checked) ETQ.sel.add(c.dataset.etq); else ETQ.sel.delete(c.dataset.etq); previa(); });
    return vis;
  };
  let vez = 0;
  const previa = async () => {
    const o2 = lerOpc(), f = ETQ_FORMATOS[o2.formato];
    $('#etqTamBox').hidden = !f.custom; $('#etqPularBox').hidden = !f.a4;
    etqGuardar(o2);
    const its = escolhidos(), minha = ++vez;
    $('#etqN').textContent = `${its.length} escolhida(s)`;
    if (!its.length) { $('#etqPrevia').innerHTML = '<p class="muted">Marque os itens na lista acima.</p>'; $('#etqPrevN').textContent = ''; return; }
    const { paginas } = await paginasEtq(its.slice(0, f.a4 ? f.col * f.lin : 6), o2);
    if (minha !== vez) return;
    const nPag = f.a4 ? Math.ceil((its.length + Math.min(o2.pular, f.col * f.lin - 1)) / (f.col * f.lin)) : its.length;
    $('#etqPrevN').textContent = f.a4 ? `${nPag} folha(s) — mostrando a primeira` : `${its.length} etiqueta(s)${its.length > 6 ? ' — mostrando 6' : ''}`;
    $('#etqPrevia').innerHTML = `<div class="etq-prev-pags${f.a4 ? ' a4' : ''}">${paginas.join('')}</div>`;
  };
  el.querySelectorAll('[data-etq-tipo]').forEach(b => b.onclick = () => { ETQ.tipo = b.dataset.etqTipo; el.querySelectorAll('[data-etq-tipo]').forEach(x => x.classList.toggle('on', x === b)); lista(); });
  let t = null;
  $('#etqFiltro').oninput = () => { clearTimeout(t); t = setTimeout(() => { ETQ.filtro = $('#etqFiltro').value; lista(); }, 200); };
  $('#etqTodos').onclick = () => { lista().slice(0, 500).forEach(x => ETQ.sel.add(chave(x))); lista(); previa(); };
  $('#etqNenhum').onclick = () => { ETQ.sel.clear(); lista(); previa(); };
  el.querySelectorAll('.etq-opcoes input, .etq-opcoes select, .etq-campos input').forEach(i => i.addEventListener(i.tagName === 'SELECT' || i.type === 'checkbox' ? 'change' : 'input', previa));
  $('#etqImprimir').onclick = async () => {
    const its = escolhidos(); if (!its.length) return alert('Marque pelo menos um item.');
    const { css, paginas } = await paginasEtq(its, lerOpc());
    let box = document.getElementById('etqPrint'); if (box) box.remove();
    box = document.createElement('div'); box.id = 'etqPrint'; box.innerHTML = `<style>${css}</style>${paginas.join('')}`;
    document.body.appendChild(box); document.body.classList.add('imprimindo-etq');
    // só aparece na impressão (CSS @media print); sai depois de imprimir ou ao trocar de página (no app não há "afterprint")
    const fim = () => { document.body.classList.remove('imprimindo-etq'); box.remove(); window.removeEventListener('afterprint', fim); window.removeEventListener('hashchange', fim); };
    if (!(typeof APP !== 'undefined' && APP)) window.addEventListener('afterprint', fim);
    window.addEventListener('hashchange', fim);
    setTimeout(() => window.print(), 80);
  };
  lista(); previa();
}
