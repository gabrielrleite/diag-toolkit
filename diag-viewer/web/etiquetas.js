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
    : x.tipo === 'local' ? [o.local && e.local, o.local && e.endereco]
    : [o.modelo && e.modelo, o.local && e.local, o.ip && e.ip && 'IP ' + e.ip, e.pc];
};
const classeLinha = (x, l) => /^IP /.test(l) ? 'etq-linha etq-ip' : 'etq-linha';
// texto principal menor quando é comprido (nome de local), sem quebrar no meio da palavra
const tamPrincipal = t => { const n = String(t).length; return n > 28 ? ' p3' : n > 16 ? ' p2' : n > 9 ? ' p1' : ''; };
// código curto sem espaço (patrimônio, SELB): numa linha só, com a fonte que cabe na largura do texto
const principalHtml = t => { t = String(t); const curto = t.length <= 16 && !/\s/.test(t);
  return curto ? `<b class="etq-principal etq-1l" style="--n:${t.length}">${esc(t)}</b>` : `<b class="etq-principal${tamPrincipal(t)}">${esc(t)}</b>`; };
async function etiquetaHtml(x, o) {
  const titulo = x.tipo === 'equip' ? 'Patrimônio' : x.tipo === 'local' ? 'Local' : '';
  return `<div class="etq"><div class="etq-qrbox">${await qrSvg(urlEtiqueta(x.qr[0], x.qr[1]))}</div><div class="etq-txt">
    ${titulo ? `<small class="etq-tit">${esc(titulo)}</small>` : ''}${principalHtml(x.et.principal || x.qr[1])}
    ${linhasEtq(x, o).filter(Boolean).map(l => `<span class="${classeLinha(x, l)}">${esc(l)}</span>`).join('')}
    ${o.rodape ? `<small class="etq-rodape">${esc(o.rodape)}</small>` : ''}</div></div>`;
}
// páginas (A4 com grade, ou uma etiqueta por página)
// etiqueta numerada (em branco, para vincular depois): QR e o número embaixo, legível sem escanear
const fmtNumEtq = n => String(n).padStart(6, '0');
// etiqueta numerada já vinculada (reimpressão): QR à esquerda, o número e os dados do que ela identifica (local, impressora, patrimônio)
async function etiquetaNumHtml(n, o, v) {
  if (v) return `<div class="etq etq-numv"><div class="etq-qrbox">${await qrSvg(urlEtiqueta('n', n))}</div><div class="etq-txt">
    <b class="etq-nlin">Nº ${fmtNumEtq(n)}</b>${v.tit ? `<small class="etq-tit">${esc(v.tit)}</small>` : ''}${principalHtml(v.principal)}
    ${(v.linhas || []).filter(Boolean).map(l => `<span class="${classeLinha(null, l)}">${esc(l)}</span>`).join('')}
    ${o.rodape ? `<small class="etq-rodape">${esc(o.rodape)}</small>` : ''}</div></div>`;
  return `<div class="etq etq-num"><div class="etq-qrbox">${await qrSvg(urlEtiqueta('n', n))}</div>
    <b class="etq-numero">${fmtNumEtq(n)}</b>${o.rodape ? `<small class="etq-rodape">${esc(o.rodape)}</small>` : ''}</div>`;
}
async function paginasEtq(itens, o, gerar = etiquetaHtml) {
  const f = ETQ_FORMATOS[o.formato] || ETQ_FORMATOS['a4-3x7'], w = f.custom ? o.w : f.w, h = f.custom ? o.h : f.h;
  const htmls = await Promise.all(itens.map(x => gerar(x, o)));
  const est = `--etq-w:${w}mm;--etq-h:${h}mm;`;
  if (!f.a4) return { css: `@page { size: ${w}mm ${h}mm; margin: 0; }`, paginas: htmls.map(e => `<div class="etq-pag etq-rolo" style="${est}width:${w}mm;height:${h}mm">${e}</div>`) };
  const porPag = f.col * f.lin, celulas = [...Array(Math.min(o.pular, porPag - 1)).fill('<div class="etq etq-vazia"></div>'), ...htmls], paginas = [];
  for (let i = 0; i < celulas.length; i += porPag) paginas.push(`<div class="etq-pag etq-a4" style="${est}padding:${f.my}mm ${f.mx}mm;grid-template-columns:repeat(${f.col}, ${w}mm);grid-auto-rows:${h}mm;column-gap:${f.gx}mm;row-gap:${f.gy}mm">${celulas.slice(i, i + porPag).join('')}</div>`);
  return { css: '@page { size: A4; margin: 0; }', paginas };
}
// imprime as páginas prontas (só elas aparecem na impressão)
function imprimirPaginasEtq({ css, paginas }) {
  let box = document.getElementById('etqPrint'); if (box) box.remove();
  box = document.createElement('div'); box.id = 'etqPrint'; box.innerHTML = `<style>${css}</style>${paginas.join('')}`;
  document.body.appendChild(box); document.body.classList.add('imprimindo-etq');
  // sai depois de imprimir ou ao trocar de página (no app não há "afterprint")
  const fim = () => { document.body.classList.remove('imprimindo-etq'); box.remove(); window.removeEventListener('afterprint', fim); window.removeEventListener('hashchange', fim); };
  if (!(typeof APP !== 'undefined' && APP)) window.addEventListener('afterprint', fim);
  window.addEventListener('hashchange', fim);
  setTimeout(() => window.print(), 80);
}
const faixa = (de, ate) => Array.from({ length: Math.max(0, ate - de + 1) }, (_, i) => de + i);

// "Organizar por" da lista de itens das etiquetas (lembrado no aparelho); sem IP vai para o fim
const etqOrdem = () => { try { return localStorage.getItem('diagEtqOrdem') || 'nome'; } catch { return 'nome'; } };
const etqIp = x => { const m = /\b(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\b/.exec([x.ip, x.sub, x.titulo].filter(Boolean).join(' ')); return m ? ((+m[1] * 256 + +m[2]) * 256 + +m[3]) * 256 + +m[4] : null; };
function ordenarEtq(a, b) {
  const o = etqOrdem(), nome = a.titulo.localeCompare(b.titulo, 'pt', { numeric: true });
  if (o === 'ip') { const x = etqIp(a), y = etqIp(b); return x == null || y == null ? (x == null) - (y == null) || nome : x - y || nome; }
  if (o === 'detalhe') return String(a.sub || '~').localeCompare(String(b.sub || '~'), 'pt', { numeric: true }) || nome;
  return nome;
}
async function renderEtiquetas(arg) {
  const el = $('#mod-etiquetas');
  el.innerHTML = '<div class="panel">Carregando...</div>';
  if (!(await needServer(el, { offline: true }))) return;
  await dadosBusca();
  const todos = (BUSCA.todos || []).filter(x => x.qr && x.et);
  // itens vindos do link (busca, página da impressora...)
  const podeNum = typeof podeVer !== 'function' || podeVer('cadastros.etiquetas');
  const num = podeNum ? await api('api/etiquetas-num').then(r => r.ok ? r.json() : null).catch(() => null) : null;
  const mNum = (arg || '').match(/^n:(\d+)(?:-(\d+))?$/);
  if (mNum && num) { ETQ.tipo = 'n'; ETQ.numDe = +mNum[1]; ETQ.numAte = +(mNum[2] || mNum[1]); ETQ.numModo = 'reimprimir'; arg = ''; }
  if (ETQ.tipo === 'n' && !num) ETQ.tipo = 'i';
  if (arg) { ETQ.sel = new Set(arg.split(',').map(s => { const [t, ...id] = s.split(':'); try { return t + ':' + decodeURIComponent(id.join(':')); } catch { return ''; } }).filter(k => /^[ile]:./.test(k))); const t0 = [...ETQ.sel][0]; if (t0) ETQ.tipo = t0[0]; }
  const o = etqOpcoes(), chave = x => x.qr[0] + ':' + x.qr[1];
  el.innerHTML = `<div class="panel noprint">
      <div class="head-row"><h2>${IC('qr')}Etiquetas QR</h2><span class="muted" id="etqN"></span></div>
      <p class="muted">Cole a etiqueta no equipamento ou na porta do local: a câmera do celular abre a página dele na Central (ou use <b>Buscar › Ler etiqueta</b>). O QR leva a <code>${esc(baseCentral())}q/…</code>.</p>
      <div class="etq-abas" role="tablist">${Object.entries(ETQ_TIPOS).map(([t, [n]]) => `<button type="button" class="${ETQ.tipo === t ? 'on' : ''}" data-etq-tipo="${t}">${esc(n)} <small>(${todos.filter(x => x.qr[0] === t).length})</small></button>`).join('')}${num ? `<button type="button" class="${ETQ.tipo === 'n' ? 'on' : ''}" data-etq-tipo="n">Numeradas (em branco) <small>(${num.tags.length})</small></button>` : ''}</div>
      ${num ? `<div id="etqNumBox" class="etq-num-box">
        <p class="muted">Etiquetas <b>sem dono</b>, com número sequencial: imprima um lote, cole no equipamento e <b>escaneie</b> para vincular (impressora, local, patrimônio ou descrição). Depois, escaneando ou buscando o número, abre a ficha com o histórico de reparos e serviços. Próximo número: <b>${fmtNumEtq(num.prox)}</b> · ${num.tags.filter(t => t.vinculo).length} de ${num.tags.length} vinculadas.</p>
        <div class="seg2" role="radiogroup"><label class="seg-op"><input type="radio" name="etqNumModo" value="novo" ${ETQ.numModo !== 'reimprimir' ? 'checked' : ''}><span>Novo lote</span></label><label class="seg-op"><input type="radio" name="etqNumModo" value="reimprimir" ${ETQ.numModo === 'reimprimir' ? 'checked' : ''}${num.tags.length ? '' : ' disabled'}><span>Reimprimir números</span></label></div>
        <div class="etq-opcoes" style="margin-top:10px">
          <label data-modo="novo">Quantidade <input type="number" id="etqQtd" min="1" max="1000" value="${ETQ.numQtd || 21}"></label>
          <label data-modo="reimprimir">Do número <input type="number" id="etqDe" min="1" max="${Math.max(1, num.prox - 1)}" value="${ETQ.numDe || 1}"></label>
          <label data-modo="reimprimir">Até <input type="number" id="etqAte" min="1" max="${Math.max(1, num.prox - 1)}" value="${ETQ.numAte || Math.max(1, num.prox - 1)}"></label></div>
        <div class="etq-campos" data-modo="reimprimir"><span class="lbl">Junto do número, imprimir o vínculo de</span>
          ${[['l', 'local'], ['i', 'impressora / SELB'], ['e', 'patrimônio'], ['livre', 'descrição livre']].map(([k, t]) => `<label class="chk"><input type="checkbox" data-etq-vinc="${k}" ${(o.vinc || {})[k] !== false ? 'checked' : ''}> ${t}</label>`).join('')}
          <small class="muted">desmarcado = só o QR e o número (ex.: patrimônio). Modelo, local e IP seguem <i>Mostrar</i>.</small></div>
        ${num.lotes.length ? `<details class="etq-lotes"><summary>Lotes gerados (${num.lotes.length})</summary><ul>${num.lotes.slice(0, 30).map(l => `<li>${fmtNumEtq(l.de)} a ${fmtNumEtq(l.ate)} · ${l.qtd} etiqueta(s) · ${new Date(l.criadoEm).toLocaleDateString('pt-BR')}${l.por ? ' · ' + esc(l.por) : ''} <button type="button" class="btn ghost small" data-relote="${l.de}-${l.ate}">Reimprimir</button></li>`).join('')}</ul></details>` : ''}
      </div>` : ''}
      <div id="etqItensBox"><div class="filters"><input type="search" id="etqFiltro" placeholder="Filtrar: SELB, local, IP, patrimônio…" value="${esc(ETQ.filtro)}">
        <label>Organizar por <select id="etqOrdem">${[['nome', 'nome / SELB'], ['ip', 'IP'], ['detalhe', 'local / detalhe']].map(([v, t]) => `<option value="${v}" ${etqOrdem() === v ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
        <button type="button" class="btn ghost small" id="etqTodos">Marcar os mostrados</button><button type="button" class="btn ghost small" id="etqNenhum">Desmarcar todos</button></div>
      <div class="etq-lista" id="etqLista"></div></div>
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
    rodape: $('#etqRodape').value.trim(), vinc: Object.fromEntries([...el.querySelectorAll('[data-etq-vinc]')].map(c => [c.dataset.etqVinc, c.checked])), local: $('#etqLocal').checked, ip: $('#etqIp').checked, modelo: $('#etqModelo').checked });
  const escolhidos = () => todos.filter(x => ETQ.sel.has(chave(x)));
  // reimpressão: dados do item a que a etiqueta numerada está vinculada (o que estiver marcado em Mostrar)
  const tagsN = new Map(((num && num.tags) || []).map(t => [t.n, t]));
  const ETQ_TIT = { i: '', l: 'Local', e: 'Patrimônio' };
  const vincNum = (n, o2) => {
    const v = modoNum() === 'reimprimir' && (tagsN.get(n) || {}).vinculo;
    if (!v || (o2.vinc || {})[v.tipo] === false) return null;
    if (v.tipo === 'livre') return v.texto ? { principal: v.texto } : null;
    const x = todos.find(y => y.qr && y.qr[0] === v.tipo && String(y.qr[1]) === String(v.id));
    if (!x) return { tit: ETQ_TIT[v.tipo], principal: v.id || v.texto, linhas: [v.id && v.texto && v.texto !== v.id ? v.texto : ''] };
    return { tit: ETQ_TIT[v.tipo], principal: x.et.principal || x.qr[1], linhas: linhasEtq(x, o2) };
  };
  const gerarNum = (n, o2) => etiquetaNumHtml(n, o2, vincNum(n, o2));
  const lista = () => {
    const f = semAcento(ETQ.filtro).split(/\s+/).filter(Boolean);
    const vis = todos.filter(x => x.qr[0] === ETQ.tipo && f.every(t => x.n.includes(t))).sort(ordenarEtq);
    $('#etqLista').innerHTML = vis.length ? vis.slice(0, 500).map(x => `<label class="chk etq-item"><input type="checkbox" data-etq="${esc(chave(x))}" ${ETQ.sel.has(chave(x)) ? 'checked' : ''}><span><b>${esc(x.titulo)}</b><small class="muted">${esc(x.sub)}</small></span></label>`).join('')
      + (vis.length > 500 ? `<p class="muted">Mostrando 500 de ${vis.length}: use o filtro.</p>` : '') : '<p class="muted">Nada aqui.</p>';
    $('#etqLista').querySelectorAll('[data-etq]').forEach(c => c.onchange = () => { if (c.checked) ETQ.sel.add(c.dataset.etq); else ETQ.sel.delete(c.dataset.etq); previa(); });
    return vis;
  };
  // numeradas: os números a imprimir (novo lote = os próximos, reservados só ao imprimir)
  const modoNum = () => (el.querySelector('input[name="etqNumModo"]:checked') || {}).value || 'novo';
  const numeros = () => {
    if (modoNum() === 'novo') { const q = Math.max(1, Math.min(1000, +$('#etqQtd').value || 1)); ETQ.numQtd = q; return faixa(num.prox, num.prox + q - 1); }
    const de = Math.max(1, +$('#etqDe').value || 1), ate = Math.min(num.prox - 1, Math.max(de, +$('#etqAte').value || de)); ETQ.numDe = de; ETQ.numAte = ate; return faixa(de, Math.min(ate, de + 999));
  };
  const mostrarModo = () => { if (!num) return; const n = ETQ.tipo === 'n'; $('#etqNumBox').hidden = !n; $('#etqItensBox').hidden = n; el.querySelectorAll('[data-modo]').forEach(x => x.hidden = x.dataset.modo !== modoNum()); ETQ.numModo = modoNum(); $('#etqImprimir').lastChild.textContent = n && modoNum() === 'novo' ? 'Gerar lote e imprimir' : 'Imprimir'; };
  let vez = 0;
  const previa = async () => {
    const o2 = lerOpc(), f = ETQ_FORMATOS[o2.formato];
    $('#etqTamBox').hidden = !f.custom; $('#etqPularBox').hidden = !f.a4;
    etqGuardar(o2); mostrarModo();
    if (ETQ.tipo === 'n') {
      const ns = numeros(), minha = ++vez;
      $('#etqN').textContent = `${ns.length} etiqueta(s) numerada(s)`;
      const { paginas } = await paginasEtq(ns.slice(0, f.a4 ? f.col * f.lin : 6), o2, gerarNum);
      if (minha !== vez) return;
      const nPag = f.a4 ? Math.ceil((ns.length + Math.min(o2.pular, f.col * f.lin - 1)) / (f.col * f.lin)) : ns.length;
      $('#etqPrevN').textContent = `${fmtNumEtq(ns[0])} a ${fmtNumEtq(ns[ns.length - 1])} · ` + (f.a4 ? `${nPag} folha(s) — mostrando a primeira` : `${ns.length} etiqueta(s)${ns.length > 6 ? ' — mostrando 6' : ''}`);
      $('#etqPrevia').innerHTML = `<div class="etq-prev-pags${f.a4 ? ' a4' : ''}">${paginas.join('')}</div>`;
      return;
    }
    const its = escolhidos(), minha = ++vez;
    $('#etqN').textContent = `${its.length} escolhida(s)`;
    if (!its.length) { $('#etqPrevia').innerHTML = '<p class="muted">Marque os itens na lista acima.</p>'; $('#etqPrevN').textContent = ''; return; }
    const { paginas } = await paginasEtq(its.slice(0, f.a4 ? f.col * f.lin : 6), o2);
    if (minha !== vez) return;
    const nPag = f.a4 ? Math.ceil((its.length + Math.min(o2.pular, f.col * f.lin - 1)) / (f.col * f.lin)) : its.length;
    $('#etqPrevN').textContent = f.a4 ? `${nPag} folha(s) — mostrando a primeira` : `${its.length} etiqueta(s)${its.length > 6 ? ' — mostrando 6' : ''}`;
    $('#etqPrevia').innerHTML = `<div class="etq-prev-pags${f.a4 ? ' a4' : ''}">${paginas.join('')}</div>`;
  };
  el.querySelectorAll('[data-etq-tipo]').forEach(b => b.onclick = () => { ETQ.tipo = b.dataset.etqTipo; el.querySelectorAll('[data-etq-tipo]').forEach(x => x.classList.toggle('on', x === b)); if (ETQ.tipo !== 'n') lista(); previa(); });
  el.querySelectorAll('input[name="etqNumModo"], #etqQtd, #etqDe, #etqAte, [data-etq-vinc]').forEach(i => i.addEventListener(i.type === 'radio' ? 'change' : 'input', previa));
  el.querySelectorAll('[data-relote]').forEach(b => b.onclick = () => { const [de, ate] = b.dataset.relote.split('-'); el.querySelector('input[name="etqNumModo"][value="reimprimir"]').checked = true; $('#etqDe').value = de; $('#etqAte').value = ate; previa(); $('#etqPrevia').scrollIntoView({ behavior: 'smooth' }); });
  let t = null;
  $('#etqOrdem').onchange = e => { try { localStorage.setItem('diagEtqOrdem', e.target.value); } catch { /* sem armazenamento */ } lista(); };
  $('#etqFiltro').oninput = () => { clearTimeout(t); t = setTimeout(() => { ETQ.filtro = $('#etqFiltro').value; lista(); }, 200); };
  $('#etqTodos').onclick = () => { lista().slice(0, 500).forEach(x => ETQ.sel.add(chave(x))); lista(); previa(); };
  $('#etqNenhum').onclick = () => { ETQ.sel.clear(); lista(); previa(); };
  el.querySelectorAll('.etq-opcoes input, .etq-opcoes select, .etq-campos input').forEach(i => i.addEventListener(i.tagName === 'SELECT' || i.type === 'checkbox' ? 'change' : 'input', previa));
  $('#etqImprimir').onclick = async () => {
    if (ETQ.tipo === 'n') {
      let ns = numeros();
      if (modoNum() === 'novo') {
        if (!confirm(`Gerar ${ns.length} etiqueta(s) nova(s), de ${fmtNumEtq(ns[0])} a ${fmtNumEtq(ns[ns.length - 1])}? Os números ficam reservados (dá para reimprimir depois).`)) return;
        const r = await api('api/etiquetas-num/lote', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ qtd: ns.length }) }).catch(() => null);
        const j = r ? await r.json().catch(() => ({})) : {};
        if (!r || !r.ok) return alert('Não foi possível gerar o lote: ' + (j.erro || 'sem conexão.'));
        ns = faixa(j.de, j.ate); // os números de fato reservados (outra pessoa pode ter gerado antes)
        imprimirPaginasEtq(await paginasEtq(ns, lerOpc(), etiquetaNumHtml));
        setTimeout(() => renderEtiquetas(''), 1500);
        return;
      }
      return imprimirPaginasEtq(await paginasEtq(ns, lerOpc(), gerarNum));
    }
    const its = escolhidos(); if (!its.length) return alert('Marque pelo menos um item.');
    imprimirPaginasEtq(await paginasEtq(its, lerOpc()));
  };
  if (ETQ.tipo !== 'n') lista(); previa();
}

// ---------------------------------------------------------------- ficha da etiqueta numerada (#etiqueta/123)
const ETQ_SERV_TXT = { reparo: 'Reparo', servico: 'Serviço', manutencao: 'Manutenção', obs: 'Observação', vinculo: 'Vínculo' };
const ETQ_VINC_TXT = { i: 'Impressora / SELB', l: 'Local', e: 'Patrimônio', livre: 'Descrição livre' };
const ETQ_VINC_OPC = () => ({ ...(typeof podeFicha === 'function' && podeFicha() ? { ficha: 'Cadastrar equipamento' } : {}), e: 'Patrimônio já cadastrado', i: 'Impressora / SELB', l: 'Local', livre: 'Descrição livre' });
// página do item vinculado (conforme a permissão)
function hrefVinculo(v) {
  if (!v) return '';
  const pv = k => typeof podeVer !== 'function' || podeVer(k);
  if (v.tipo === 'i') return pv('impressoras.status') ? '#receb/impressoras~' + encodeURIComponent(v.id) : pv('cadastros.selbs') ? '#receb/selbs~' + encodeURIComponent(v.id) : '';
  if (v.tipo === 'l') return pv('cadastros.locais') ? '#receb/locais~' + encodeURIComponent(v.id) : '';
  if (v.tipo === 'e') return pv('laudos.equip') ? '#equip/' + encodeURIComponent(chaveEquip(v.id)) : '';
  return '';
}
const nomeVinculo = v => !v ? '' : v.tipo === 'livre' ? v.texto : v.tipo === 'l' ? (v.texto || v.id) : v.id + (v.texto ? ' · ' + v.texto : '');
async function renderEtiquetaNum(n) {
  const el = $('#mod-etiquetas');
  el.innerHTML = '<div class="panel">Carregando...</div>';
  if (!(await needServer(el, { offline: true }))) return;
  const [r] = await Promise.all([api('api/etiquetas-num/' + n).catch(() => null), dadosBusca().catch(() => null)]);
  const t = r && r.ok ? await r.json() : null;
  if (!t) { const j = r ? await r.json().catch(() => ({})) : {}; el.innerHTML = `<div class="panel"><h2>Etiqueta nº ${fmtNumEtq(n)}</h2><p class="err">${esc(j.erro || 'Não foi possível abrir (sem conexão?).')}</p><a class="btn ghost" href="#etiquetas">Etiquetas QR</a></div>`; return; }
  const alt = typeof podeVer !== 'function' || podeVer('cadastros.etiquetas', 2);
  const v = t.vinculo, href = hrefVinculo(v);
  // vinculada a um patrimônio com ficha: o histórico é o do equipamento (atendimentos completos)
  const fichaV = v && v.tipo === 'e' && typeof lerFicha === 'function' ? await lerFicha(v.id) : null;
  const todos = (BUSCA.todos || []);
  const opc = { i: todos.filter(x => x.tipo === 'selb').map(x => [x.id, x.et.modelo || '', x.titulo]), l: todos.filter(x => x.tipo === 'local').map(x => [x.id, x.titulo, x.titulo]),
    e: todos.filter(x => x.tipo === 'equip' && x.et.principal).map(x => [x.et.principal, x.et.pc || '', x.titulo]) };
  const hoje = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  el.innerHTML = `<div class="panel">
      <div class="head-row"><div class="etqn-tit"><span class="etqn-num">${fmtNumEtq(t.n)}</span><div><h2>Etiqueta nº ${fmtNumEtq(t.n)}</h2><small class="muted">impressa em ${new Date(t.criadoEm).toLocaleDateString('pt-BR')}</small></div></div>
        <div class="filters" style="margin:0"><a class="btn ghost small" href="#etiquetas">Etiquetas QR</a><a class="btn ghost small" href="#etiquetas~n:${t.n}">${IC('impressora')}Reimprimir</a></div></div>
      <div class="etqn-vinc">${v ? `<span class="badge ok">${esc(ETQ_VINC_TXT[v.tipo])}</span> <b>${esc(nomeVinculo(v))}</b>${href ? ` <a class="btn small" href="${href}">Abrir</a>` : ''}
          <small class="muted">vinculada em ${new Date(t.vinculadoEm).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}${t.vinculadoPor ? ' por ' + esc(t.vinculadoPor) : ''}</small>
          ${alt ? '<span class="etqn-vinc-acoes"><button type="button" class="btn ghost small" id="etqnTrocar">Trocar vínculo</button><button type="button" class="btn ghost small perigo" id="etqnDesv">Desvincular</button></span>' : ''}`
        : `<span class="badge warn">não vinculada</span> <span class="muted">Escolha abaixo a que esta etiqueta pertence.</span>`}</div>
      ${v && v.tipo === 'e' ? '<div id="etqnFicha" class="etqn-ficha"></div>' : ''}
      ${alt ? `<form class="etqn-form" id="etqnForm" ${v ? 'hidden' : ''}>
        <div class="seg2" role="radiogroup">${Object.entries(ETQ_VINC_OPC()).map(([k, txt], i) => `<label class="seg-op"><input type="radio" name="etqnTipo" value="${k}" ${(v ? v.tipo === k : i === 0) ? 'checked' : ''}><span>${txt}</span></label>`).join('')}</div>
        <div class="dlg-row" id="etqnLinha"><label id="etqnIdBox"><span id="etqnIdLbl">Patrimônio</span> <input id="etqnId" list="etqnLista" autocomplete="off" value="${esc(v && v.tipo !== 'livre' ? (v.tipo === 'l' ? v.texto : v.id) : '')}"><datalist id="etqnLista"></datalist></label>
          <label>Descrição <input id="etqnTexto" maxlength="200" placeholder="ex.: Notebook Dell da recepção" value="${esc(v && v.tipo === 'livre' ? v.texto : '')}"></label></div>
        <p class="err" id="etqnErro" hidden></p>
        <div class="dlg-actions" id="etqnAcoes">${v ? '<button type="button" class="btn ghost" id="etqnCancelar" formnovalidate>Cancelar</button>' : ''}<button type="submit" class="btn">Vincular</button></div></form>
        <div id="etqnFichaNova" class="etqn-ficha-nova" hidden></div>` : ''}
    </div>
    ${typeof ehAdminUI === 'function' && ehAdminUI() ? `<div class="panel etqn-secreto" id="etqnSecreto" ${t.redireciona ? '' : 'hidden'}>
      <div class="head-row"><h2>${IC('cadeado')}Opção secreta</h2><span class="muted">só administradores veem</span></div>
      <p class="muted">Com um link aqui, quem escanear esta etiqueta (câmera do celular ou leitor da Central) vai direto para ele — por exemplo, um vídeo. O QR impresso não muda e esta página continua acessível pela busca ou pelo endereço #etiqueta/${t.n}.</p>
      <form id="etqnSecForm" class="etqn-sec-form"><input type="url" id="etqnSecUrl" maxlength="500" placeholder="https://www.youtube.com/watch?v=..." value="${esc(t.redireciona || '')}">
        <button type="submit" class="btn">Salvar</button>${t.redireciona ? '<button type="button" class="btn ghost perigo" id="etqnSecTirar">Remover</button>' : ''}</form>
      ${t.redireciona ? `<p><span class="badge warn">ativo</span> ao escanear, abre <a href="${esc(t.redireciona)}" target="_blank" rel="noopener noreferrer">${esc(t.redireciona)}</a></p>` : ''}
    </div>` : ''}
    ${fichaV ? '<div class="panel" id="etqnAtd"></div>' : `<div class="panel"><div class="head-row"><h2>${IC('relogio')}Histórico de reparos e serviços</h2><span class="muted">${t.servicos.filter(s => s.tipo !== 'vinculo').length} registro(s)</span></div>
      ${alt ? `<form class="etqn-serv" id="etqnServ">
        <select id="etqnSTipo" aria-label="Tipo">${['reparo', 'servico', 'manutencao', 'obs'].map(k => `<option value="${k}">${ETQ_SERV_TXT[k]}</option>`).join('')}</select>
        <input type="date" id="etqnSData" value="${hoje}" max="${hoje}" aria-label="Data">
        <input id="etqnSTexto" maxlength="2000" placeholder="O que foi feito (ex.: troca da fonte, limpeza do rolo, formatação)" required>
        <button type="submit" class="btn">${IC('mais')}Registrar</button></form>` : ''}
      ${t.servicos.length ? `<ul class="etqn-hist">${t.servicos.slice().reverse().map(s => `<li class="${s.tipo === 'vinculo' ? 'etqn-sis' : ''}"><span class="etqn-data">${new Date(s.t).toLocaleDateString('pt-BR')}</span>
          <span class="badge${s.tipo === 'reparo' ? ' warn' : s.tipo === 'vinculo' ? '' : ' ok'}">${ETQ_SERV_TXT[s.tipo] || s.tipo}</span><span class="etqn-txt">${esc(s.texto)}${s.por ? ` <small class="muted">· ${esc(s.por)}</small>` : ''}</span>
          ${alt && s.tipo !== 'vinculo' ? `<button type="button" class="btn ghost small" data-serv-del="${esc(s.id)}" title="Apagar este registro" aria-label="Apagar">${IC('fechar')}</button>` : ''}</li>`).join('')}</ul>`
        : '<p class="muted">Nenhum registro ainda.</p>'}</div>`}`;
  const recarregar = () => renderEtiquetaNum(n);
  const enviar = async (url, opts) => { const rr = await api(url, { headers: { 'Content-Type': 'application/json' }, ...opts }).catch(() => null); const j = rr ? await rr.json().catch(() => ({})) : {}; if (!rr || !rr.ok) { alert(j.erro || 'Sem conexão com o servidor.'); return null; } return j; };
  // opção secreta: tocar 5 vezes no número da etiqueta mostra o painel (só administrador)
  if ($('#etqnSecreto')) {
    let toques = 0, zera = 0;
    el.querySelector('.etqn-num').addEventListener('click', () => { clearTimeout(zera); zera = setTimeout(() => { toques = 0; }, 2500); if (++toques >= 5) { $('#etqnSecreto').hidden = false; $('#etqnSecUrl').focus(); } });
    const salvarSec = async valor => { const rr = await api('api/etiquetas-num/' + n, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ redireciona: valor }) }).catch(() => null);
      const j = rr ? await rr.json().catch(() => ({})) : {}; if (!rr || !rr.ok) return alert(j.erro || 'Sem conexão com o servidor.'); renderEtiquetaNum(n); };
    $('#etqnSecForm').onsubmit = e => { e.preventDefault(); const u = $('#etqnSecUrl').value.trim(); if (u) salvarSec(u); };
    if ($('#etqnSecTirar')) $('#etqnSecTirar').onclick = () => { if (confirm('Remover o link? A etiqueta volta a abrir a página na Central.')) salvarSec(null); };
  }
  if ($('#etqnFicha')) blocoFicha($('#etqnFicha'), v.id, { ficha: fichaV, aoSalvar: recarregar });
  if (fichaV) blocoAtendimentos($('#etqnAtd'), fichaV, { outros: t.servicos.map(sv => ({ s: { ...sv, sistema: sv.tipo === 'vinculo' }, extra: ' <small class="muted">· registrado na etiqueta</small>' })) });
  if (!alt) return;
  const form = $('#etqnForm'), tipo = () => form.querySelector('input[name="etqnTipo"]:checked').value;
  const ajustar = () => {
    const tp = tipo(); $('#etqnIdBox').hidden = tp === 'livre';
    // cadastrar equipamento: a ficha completa no lugar do campo; salvar a ficha já vincula a etiqueta
    const ficha = tp === 'ficha', box = $('#etqnFichaNova');
    $('#etqnLinha').hidden = $('#etqnAcoes').hidden = ficha; box.hidden = !ficha || form.hidden;
    if (ficha && !box.firstChild) {
      box.innerHTML = fichaFormHtml({}, { semPatr: 'ETQ-' + fmtNumEtq(n), cancelar: !!v });
      ligarFichaForm(box.querySelector('form'), { semPatr: 'ETQ-' + fmtNumEtq(n), onCancelar: () => { form.hidden = true; box.hidden = true; } }).then(async f => {
        if (f && await enviar('api/etiquetas-num/' + n, { method: 'PUT', body: JSON.stringify({ vinculo: { tipo: 'e', id: f.patrimonio, texto: tituloFicha(f) } }) })) { BUSCA.em = 0; recarregar(); }
      });
      setTimeout(() => { const p = box.querySelector('[name=patrimonio]'); if (p && matchMedia('(pointer: fine)').matches) p.focus(); });
    }
    if (ficha) return;
    $('#etqnIdLbl').textContent = { i: 'SELB', l: 'Local', e: 'Patrimônio' }[tp] || '';
    $('#etqnTexto').placeholder = tp === 'livre' ? 'ex.: Notebook Dell da recepção' : 'opcional: observação do item';
    $('#etqnLista').innerHTML = (opc[tp] || []).map(([id, , rot]) => `<option value="${esc(tp === 'l' ? rot : id)}">${esc(rot)}</option>`).join('');
  };
  form.querySelectorAll('input[name="etqnTipo"]').forEach(x => x.onchange = () => { $('#etqnId').value = ''; ajustar(); });
  ajustar();
  if ($('#etqnTrocar')) $('#etqnTrocar').onclick = () => { form.hidden = false; ajustar(); if (tipo() !== 'ficha') $('#etqnId').focus(); };
  if ($('#etqnCancelar')) $('#etqnCancelar').onclick = () => { form.hidden = true; $('#etqnFichaNova').hidden = true; };
  if ($('#etqnDesv')) $('#etqnDesv').onclick = async () => { if (confirm('Tirar o vínculo desta etiqueta? O histórico continua.') && await enviar('api/etiquetas-num/' + n, { method: 'PUT', body: JSON.stringify({ vinculo: null }) })) recarregar(); };
  form.onsubmit = async e => {
    e.preventDefault();
    const tp = tipo(), val = $('#etqnId').value.trim(), texto = $('#etqnTexto').value.trim(), erro = m => { $('#etqnErro').hidden = false; $('#etqnErro').textContent = m; };
    let vinculo;
    if (tp === 'livre') { if (!texto) return erro('Escreva a descrição.'); vinculo = { tipo: 'livre', texto }; }
    else if (tp === 'l') { const L = opc.l.find(x => semAcento(x[2]) === semAcento(val) || x[0] === val); if (!L) return erro('Escolha um local da lista.'); vinculo = { tipo: 'l', id: L[0], texto: L[2] }; }
    else if (tp === 'i') { if (!val) return erro('Informe o SELB.'); const S = opc.i.find(x => x[0].toUpperCase() === val.toUpperCase()); if (!S && !confirm(`O SELB ${val.toUpperCase()} não está cadastrado. Vincular mesmo assim?`)) return; vinculo = { tipo: 'i', id: val.toUpperCase(), texto: texto || (S ? S[1] : '') }; }
    else { if (!val) return erro('Informe o patrimônio.'); const E = opc.e.find(x => x[0] === val); vinculo = { tipo: 'e', id: val, texto: texto || (E ? E[1] : '') }; }
    if (await enviar('api/etiquetas-num/' + n, { method: 'PUT', body: JSON.stringify({ vinculo }) })) { BUSCA.em = 0; recarregar(); }
  };
  if ($('#etqnServ')) $('#etqnServ').onsubmit = async e => {
    e.preventDefault();
    const corpo = { tipo: $('#etqnSTipo').value, texto: $('#etqnSTexto').value.trim(), quando: $('#etqnSData').value + 'T12:00:00' };
    if (corpo.texto && await enviar('api/etiquetas-num/' + n + '/servicos', { method: 'POST', body: JSON.stringify(corpo) })) recarregar();
  };
  el.querySelectorAll('[data-serv-del]').forEach(b => b.onclick = async () => { if (confirm('Apagar este registro do histórico?') && await enviar('api/etiquetas-num/' + n + '/servicos/' + b.dataset.servDel, { method: 'DELETE' })) recarregar(); });
}
