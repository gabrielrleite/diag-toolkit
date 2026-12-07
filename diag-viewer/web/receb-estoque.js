'use strict';
// ================================================================== Recebimentos › Estoque (reserva de tinta, toner e caixa)
// Itens por código: quantidade, mínimo e onde ficam guardados; entradas, saídas e contagens viram
// movimentações. Cada código mostra as impressoras que o usam (busca de impressoras por código) e quantas
// estão com o item baixo agora. Funciona offline (fila do offline.js).
const ES = { dados: null, q: '', filtro: 'todos', diasMov: 90, catalogo: [] };
const normCod = c => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const ITEM_EST_TXT = { preto: 'Preto', azul: 'Azul (ciano)', magenta: 'Magenta', amarelo: 'Amarelo', caixa: 'Caixa de manutenção', outro: 'Outro' };
const idHex = () => [...crypto.getRandomValues(new Uint8Array(5))].map(b => b.toString(16).padStart(2, '0')).join('');

async function carregarEstoque() {
  const r = await api('api/estoque?dias=' + ES.diasMov).catch(() => null);
  ES.dados = r && r.ok ? await r.json() : ES.dados || { itens: [], movs: [] };
  return ES.dados;
}
async function carregarCatalogoCodigos() {
  const r = await api('api/suprimentos/codigos').catch(() => null);
  ES.catalogo = r && r.ok ? (await r.json()).modelos : ES.catalogo;
  return ES.catalogo;
}
// índice código -> { item, tipo, selbs, modelos }: tabela do modelo, observação do SELB e o que a impressora informa
function indiceCodigos() {
  const idx = new Map();
  const add = (cod, item, selb, modelo, tipo) => {
    const k = normCod(cod);
    if (!k || !item || item === 'outro') return;
    const e = idx.get(k) || { cod: String(cod).toUpperCase(), item, tipo: '', selbs: new Set(), modelos: new Set() };
    if (selb) e.selbs.add(selb); if (modelo) e.modelos.add(modelo); if (tipo && !e.tipo) e.tipo = tipo;
    idx.set(k, e);
  };
  for (const m of ES.catalogo || []) for (const [item, c] of Object.entries(m.codigos || {})) {
    const tipo = (m.selbs.map(s => cadSelb(s)).find(c2 => c2 && c2.suprimento !== 'nenhum') || {}).suprimento;
    add(c.cod, item, '', m.nome, item === 'caixa' ? '' : tipo);
    for (const s of m.selbs) add(c.cod, item, s, m.nome, item === 'caixa' ? '' : tipo);
  }
  for (const c of RB.selbsCad.values()) {
    const modelo = [c.marca, c.modelo].filter(Boolean).join(' ');
    for (const [item, cod] of Object.entries(RecebOCR.codigosObs(c.obs, c.cor === 'pb'))) add(cod, item, c.selb, modelo, item === 'caixa' ? '' : c.suprimento);
  }
  // o que a impressora informa: só o SELB (o modelo já vem do cadastro/tabela, sem repetir com outro nome)
  if (SUP.dados) for (const s of Object.values(SUP.dados.selbs)) if (s.ok) for (const i of s.itens) if (i.codigo) add(i.codigo, i.item, s.selb, '', '');
  return idx;
}
// códigos que um SELB usa (para buscar SELBs/impressoras pelo código)
function codigosDoSelb(selb, idx) {
  const k = kSelb(selb);
  return [...idx.values()].filter(e => [...e.selbs].some(s => kSelb(s) === k)).map(e => e.cod);
}
// quantas impressoras com o código estão com o item em 25% ou menos agora
function precisamAgora(e) {
  return [...e.selbs].filter(s => alertasSup(supDe(s)).some(i => i.item === e.item));
}
const estoqueDoCodigo = cod => (ES.dados ? ES.dados.itens : []).find(i => normCod(i.codigo) === normCod(cod)) || null;

async function renderEstoque() {
  const el = $('#mod-receb');
  el.innerHTML = abasReceb('estoque') + '<div class="panel">Carregando...</div>';
  if (!(await needServer(el, { offline: true }))) return;
  await Promise.all([carregarEstoque(), carregarCatalogoCodigos(), carregarSelbsCad(), carregarLocais(), atualizarMonitor()]);
  const idx = indiceCodigos();
  const D = ES.dados, itens = D.itens;
  const usoDe = it => idx.get(normCod(it.codigo));
  const baixo = it => it.minimo > 0 && it.qtd < it.minimo;
  const precisa = it => { const u = usoDe(it); return u ? precisamAgora(u) : []; };
  const unidades = itens.reduce((a, i) => a + i.qtd, 0);
  const guardados = [...new Set(itens.map(i => i.guardado).filter(Boolean))].sort();
  el.innerHTML = abasReceb('estoque') + `
    <div class="panel">
      <div class="head-row"><h2>${TX('estoque.titulo')}</h2><div class="filters" style="margin:0">
        <button class="btn ghost" id="esDosCodigos" title="Cria no estoque (com 0 unidades) os códigos usados pelas impressoras que ainda não estão nele">${IC('tag')}Adicionar códigos em uso</button>
        <button class="btn" id="esNovo">${IC('mais')}Novo item</button></div></div>
      <p class="muted">${TX('estoque.ajuda')}</p>
      <div class="stats">
        ${statHtml(itens.length, 'códigos no estoque', 'tag', '')}
        ${statHtml(unidades, 'unidades guardadas', 'caixa', 'violeta')}
        ${statHtml(itens.filter(baixo).length, 'abaixo do mínimo', 'alerta', itens.some(baixo) ? 'warn' : '')}
        ${statHtml(itens.filter(i => precisa(i).length && !i.qtd).length, 'sem estoque e com impressora precisando', 'alerta', itens.some(i => precisa(i).length && !i.qtd) ? 'bad' : '')}
      </div>
      <div class="filters">
        <label>Buscar <input type="search" id="esQ" value="${esc(ES.q)}" placeholder="código, cor, modelo, SELB ou onde está guardado" style="min-width:280px" autocomplete="off"></label>
        <div class="seg2">${[['todos', 'Todos'], ['baixo', 'Abaixo do mínimo'], ['precisa', 'Impressora precisando']].map(([v, t]) => `<label class="seg-op"><input type="radio" name="esF" value="${v}" ${ES.filtro === v ? 'checked' : ''}><span>${t}</span></label>`).join('')}</div>
        <span class="muted" id="esN"></span></div>
      <div id="esBusca"></div>
      <div id="esLista"></div>
    </div>
    <div class="panel" data-recolher="estoque-movs">
      <div class="head-row"><h2>Movimentações</h2><div class="filters" style="margin:0">
        <label>Período <select id="esDiasMov">${PERIODOS_SUP.map(([d, t]) => `<option value="${d}" ${d === ES.diasMov ? 'selected' : ''}>${t}</option>`).join('')}</select></label></div></div>
      <div id="esMovs"></div>
    </div>`;
  // ---- lista
  const desenhar = () => {
    const q = ES.q.trim(), qn = nrm(q), qc = normCod(q);
    const casa = it => {
      if (!q) return true;
      const u = usoDe(it);
      return normCod(it.codigo).includes(qc) && qc.length >= 2 || nrm([it.descricao, it.guardado, ITEM_EST_TXT[it.item], it.obs].join(' ')).includes(qn)
        || (u && ([...u.modelos].some(m => nrm(m).includes(qn)) || [...u.selbs].some(s => kSelb(s).includes(kSelb(q)))));
    };
    const lista = itens.filter(it => casa(it) && (ES.filtro !== 'baixo' || baixo(it)) && (ES.filtro !== 'precisa' || precisa(it).length))
      .sort((a, b) => (precisa(b).length && !b.qtd) - (precisa(a).length && !a.qtd) || baixo(b) - baixo(a) || a.codigo.localeCompare(b.codigo));
    $('#esN').textContent = `${lista.length} de ${itens.length}`;
    // busca de impressoras por código: mostra quem usa o código procurado (esteja ou não no estoque)
    const achados = qc.length >= 3 ? [...idx.values()].filter(e => normCod(e.cod).includes(qc)) : [];
    $('#esBusca').innerHTML = !achados.length ? '' : `<div class="es-busca">${achados.slice(0, 12).map(e => {
      const est = estoqueDoCodigo(e.cod), sel = [...e.selbs].sort((a, b) => a.localeCompare(b, 'pt-BR', { numeric: true }));
      return `<div class="es-achado"><div class="es-achado-cab"><span class="it-bola it-${e.item}">${e.item === 'caixa' ? IC('caixa') : ''}</span><b class="mono">${esc(e.cod)}</b>
        <span class="muted">${esc(ITEM_EST_TXT[e.item])}${e.modelos.size ? ' · ' + esc([...e.modelos].join(', ')) : ''}</span>
        ${est ? `<span class="badge ${est.qtd ? 'ok' : 'warn'}">${est.qtd} no estoque</span>` : `<button class="linklike" data-addcod="${esc(e.cod)}">adicionar ao estoque</button>`}</div>
        <div class="es-selbs">${sel.length ? sel.map(s => { const al = alertasSup(supDe(s)).find(i => i.item === e.item), c = cadSelb(s), im = MON.dados && MON.dados.impressoras.find(i => kSelb(i.selb) === kSelb(s));
          return `<a class="es-selb ${al ? (al.estado === 'vazio' ? 'bad' : 'warn') : ''}" href="#receb/impressoras~${encodeURIComponent(s)}" title="${esc([c && [c.marca, c.modelo].filter(Boolean).join(' '), im && localImp(im)].filter(Boolean).join(' · '))}"><b>${esc(s)}</b>${im && im.local ? ` <small>${esc(localImp(im))}</small>` : ''}${al ? ` <small>${al.pct}%</small>` : ''}</a>`; }).join('') : '<span class="muted">nenhuma impressora cadastrada usa este código</span>'}</div></div>`;
    }).join('')}</div>`;
    $('#esBusca').querySelectorAll('[data-addcod]').forEach(b => { b.onclick = () => formItemEstoque({ codigo: b.dataset.addcod }, idx); });
    $('#esLista').innerHTML = !itens.length ? vazioHtml('caixa', 'Estoque vazio', 'Use "Adicionar códigos em uso" para criar os itens a partir das impressoras, ou "Novo item".')
      : !lista.length ? vazioHtml('busca', 'Nenhum item com esse filtro', '') : `<div class="tablewrap"><table class="es-tab"><thead><tr>
        <th class="nosort">Código</th><th class="nosort">Usado por</th><th class="nosort">Guardado em</th><th class="nosort t">Estoque</th><th class="nosort t">Mínimo</th><th class="nosort"></th></tr></thead><tbody>
      ${lista.map(it => {
        const u = usoDe(it), pr = precisa(it), st = !it.qtd ? (pr.length ? 'bad' : 'warn') : baixo(it) ? 'warn' : 'ok';
        return `<tr data-id="${esc(it.id)}" class="${it.pendente ? 'es-pend' : ''}">
          <td><span class="sup-tag-n"><span class="it-bola it-${esc(it.item)}">${it.item === 'caixa' ? IC('caixa') : ''}</span><b class="mono">${esc(it.codigo)}</b></span>
            <br><small class="muted">${esc([ITEM_EST_TXT[it.item], it.tipo, it.descricao].filter(Boolean).join(' · '))}</small>${it.pendente ? ' <span class="badge">aguardando envio</span>' : ''}</td>
          <td>${u && u.selbs.size ? `<button class="linklike" data-uso="${esc(it.codigo)}">${u.selbs.size} impressora${u.selbs.size > 1 ? 's' : ''}</button><br><small class="muted">${esc([...u.modelos].slice(0, 3).join(', '))}</small>` : '<span class="muted">—</span>'}
            ${pr.length ? `<br><span class="badge ${it.qtd >= pr.length ? 'warn' : 'bad'}" title="${esc(pr.join(', '))}">${pr.length} precisando agora</span>` : ''}</td>
          <td>${esc(it.guardado || '—')}</td>
          <td class="t" data-v="${it.qtd}"><span class="es-qtd"><button type="button" data-q="-1" aria-label="Saída de 1" title="Saída de 1">−</button><b class="es-num ${st}">${it.qtd}</b><button type="button" data-q="1" aria-label="Entrada de 1" title="Entrada de 1">+</button></span></td>
          <td class="t">${it.minimo || '—'}</td>
          <td class="acoes"><button class="btn ghost small" data-mov="${esc(it.id)}">Movimentar…</button>
            <details class="menu-acoes"><summary class="btn ghost small" title="Mais ações">⋯</summary><div>
              <button class="btn ghost small" data-hist="${esc(it.id)}">Histórico</button>
              <button class="btn ghost small" data-editar="${esc(it.id)}">Editar</button>
              <button class="btn ghost small perigo" data-excluir="${esc(it.id)}">Excluir</button></div></details></td></tr>`;
      }).join('')}</tbody></table></div>`;
    const item = id => itens.find(i => i.id === id);
    $('#esLista').querySelectorAll('tr[data-id]').forEach(tr => tr.querySelectorAll('[data-q]').forEach(b => {
      b.onclick = () => { const it = item(tr.dataset.id); if (+b.dataset.q < 0 && !it.qtd) return alert('Não há unidades deste código no estoque.'); moverEstoque(it, +b.dataset.q > 0 ? 'entrada' : 'saida', 1, {}); };
    }));
    $('#esLista').querySelectorAll('[data-mov]').forEach(b => { b.onclick = () => dialogoMov(item(b.dataset.mov), idx); });
    $('#esLista').querySelectorAll('[data-editar]').forEach(b => { b.onclick = () => formItemEstoque(item(b.dataset.editar), idx); });
    $('#esLista').querySelectorAll('[data-hist]').forEach(b => { b.onclick = () => { ES.movItem = b.dataset.hist; desenharMovs(); $('#esMovs').scrollIntoView({ behavior: 'smooth' }); }; });
    $('#esLista').querySelectorAll('[data-uso]').forEach(b => { b.onclick = () => { ES.q = b.dataset.uso; $('#esQ').value = ES.q; desenhar(); }; });
    $('#esLista').querySelectorAll('[data-excluir]').forEach(b => {
      b.onclick = async () => {
        const it = item(b.dataset.excluir);
        if (!confirm(`Excluir ${it.codigo} do estoque${it.qtd ? ` (${it.qtd} unidade(s))` : ''}? O histórico de movimentações fica.`)) return;
        const r = await api('api/estoque/' + it.id, { method: 'DELETE' }).catch(() => null);
        if (!r || !r.ok) return alert('Não foi possível excluir.');
        renderEstoque();
      };
    });
  };
  // ---- movimentações
  const desenharMovs = () => {
    const movs = D.movs.filter(m => !ES.movItem || m.item === ES.movItem);
    const it = ES.movItem && itens.find(i => i.id === ES.movItem);
    $('#esMovs').innerHTML = `${it ? `<p>Só <b class="mono">${esc(it.codigo)}</b> <button class="linklike" id="esTodasMov">mostrar todas</button></p>` : ''}
      ${!movs.length ? `<p class="muted">Nenhuma movimentação em ${esc(periodoTxt(ES.diasMov))}.</p>` : `<div class="tablewrap"><table><thead><tr><th class="nosort">Quando</th><th class="nosort">Código</th><th class="nosort">Movimento</th><th class="nosort t">Saldo</th><th class="nosort">Impressora / obs.</th></tr></thead><tbody>
      ${movs.slice(0, 500).map(m => `<tr><td class="t">${dataHora(m.t)}<br><small class="muted">${new Date(m.t).getFullYear()}</small></td><td class="mono"><b>${esc(m.codigo)}</b></td>
        <td><span class="badge ${m.tipo === 'entrada' ? 'ok' : m.tipo === 'saida' ? 'warn' : ''}">${{ entrada: 'entrada', saida: 'saída', contagem: 'contagem' }[m.tipo]}</span> <b class="t">${m.tipo === 'saida' ? '−' + Math.abs(m.qtd) : (m.qtd > 0 ? '+' : m.qtd < 0 ? '−' : '') + Math.abs(m.qtd)}</b>${m.pendente ? ' <span class="badge">aguardando envio</span>' : ''}</td>
        <td class="t">${m.saldo ?? '—'}</td><td>${m.selb ? `<a href="#receb/impressoras~${encodeURIComponent(m.selb)}"><b>${esc(m.selb)}</b></a> ` : ''}<small>${esc(m.obs || '')}</small></td></tr>`).join('')}</tbody></table></div>`}`;
    if ($('#esTodasMov')) $('#esTodasMov').onclick = () => { ES.movItem = ''; desenharMovs(); };
  };
  desenhar(); desenharMovs();
  $('#esQ').addEventListener('input', e => { ES.q = e.target.value; desenhar(); });
  el.querySelectorAll('input[name="esF"]').forEach(r => r.addEventListener('change', () => { ES.filtro = r.value; desenhar(); }));
  $('#esDiasMov').addEventListener('change', async e => { ES.diasMov = +e.target.value; await carregarEstoque(); renderEstoque(); });
  $('#esNovo').onclick = () => formItemEstoque({}, idx, guardados);
  $('#esDosCodigos').onclick = () => adicionarCodigosEmUso(idx);
  ligarRecolhiveis(el);
}

// entrada/saída/contagem (o + e − da lista são entrada/saída de 1)
async function moverEstoque(it, tipo, qtd, extra) {
  const corpo = { tipo, qtd, idMov: idHex(), quando: new Date().toISOString(), ...extra };
  const r = await api(`api/estoque/${it.id}/mov`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo) }).catch(() => null);
  if (!r || !r.ok) { const j = r ? await r.json().catch(() => ({})) : {}; alert('Não foi possível registrar: ' + (j.erro || 'servidor indisponível.')); return false; }
  await carregarEstoque(); renderEstoque();
  return true;
}
function dialogoMov(it, idx) {
  const u = idx.get(normCod(it.codigo)), selbs = u ? [...u.selbs].sort() : [], pr = u ? precisamAgora(u) : [];
  const d = document.createElement('dialog');
  d.className = 'dlg';
  d.innerHTML = `<form method="dialog"><h2>Movimentar <span class="mono">${esc(it.codigo)}</span></h2><p class="muted">Em estoque: <b>${it.qtd}</b>${it.guardado ? ` · ${esc(it.guardado)}` : ''}</p>
    <div class="seg2" id="emvTipo">${[['saida', 'Saída'], ['entrada', 'Entrada'], ['contagem', 'Contagem']].map(([v, t], i) => `<label class="seg-op"><input type="radio" name="emvT" value="${v}" ${!i ? 'checked' : ''}><span>${t}</span></label>`).join('')}</div>
    <label><span id="emvRot">Quantidade que saiu</span><input id="emvQtd" type="number" min="0" max="99999" value="1" inputmode="numeric"></label>
    <label id="emvSelbL">Para a impressora (SELB) <input id="emvSelb" list="emvDl" autocomplete="off" placeholder="opcional" value="${pr.length === 1 ? esc(pr[0]) : ''}" autocapitalize="characters">
      <datalist id="emvDl">${selbs.map(s => `<option value="${esc(s)}">${pr.includes(s) ? 'precisando agora' : ''}</option>`).join('')}</datalist></label>
    <label>Observação <input id="emvObs" maxlength="300" placeholder="ex.: nota fiscal 123, entregue ao João"></label>
    <div class="dlg-actions"><button class="btn ghost" value="x" formnovalidate>Cancelar</button><button class="btn" value="ok" id="emvOk">Registrar</button></div></form>`;
  document.body.appendChild(d);
  const tipo = () => d.querySelector('input[name="emvT"]:checked').value;
  d.querySelectorAll('input[name="emvT"]').forEach(r => r.addEventListener('change', () => {
    d.querySelector('#emvRot').textContent = { saida: 'Quantidade que saiu', entrada: 'Quantidade que entrou', contagem: 'Quantidade contada agora (fica este número)' }[tipo()];
    d.querySelector('#emvSelbL').hidden = tipo() !== 'saida';
    if (tipo() === 'contagem') d.querySelector('#emvQtd').value = it.qtd;
  }));
  d.addEventListener('close', async () => {
    const ok = d.returnValue === 'ok', t = tipo(), q = parseInt(d.querySelector('#emvQtd').value, 10) || 0;
    const extra = { selb: t === 'saida' ? d.querySelector('#emvSelb').value.trim() : '', obs: d.querySelector('#emvObs').value.trim() };
    d.remove();
    if (!ok) return;
    if (t !== 'contagem' && !q) return alert('Informe a quantidade.');
    if (t === 'saida' && q > it.qtd) return alert(`Só há ${it.qtd} no estoque. Se o número estiver errado, faça uma contagem.`);
    moverEstoque(it, t, q, extra);
  });
  d.showModal();
}
function formItemEstoque(it, idx, guardados = []) {
  const novo = !it.id, u = it.codigo ? idx.get(normCod(it.codigo)) : null;
  const sug = [...idx.values()].filter(e => !estoqueDoCodigo(e.cod)).sort((a, b) => a.cod.localeCompare(b.cod));
  const d = document.createElement('dialog');
  d.className = 'dlg';
  d.innerHTML = `<form method="dialog"><h2>${novo ? 'Novo item do estoque' : 'Editar ' + esc(it.codigo)}</h2>
    <label>Código <input id="eiCod" value="${esc(it.codigo || '')}" maxlength="30" list="eiDl" autocapitalize="characters" autocomplete="off" required placeholder="ex.: T944120, TN-3472, C9382">
      <datalist id="eiDl">${sug.map(e => `<option value="${esc(e.cod)}">${esc(ITEM_EST_TXT[e.item])} · ${e.selbs.size} impressora(s)</option>`).join('')}</datalist></label>
    <div class="ei-grade"><label>Item <select id="eiItem">${Object.entries(ITEM_EST_TXT).map(([k, t]) => `<option value="${k}" ${(it.item || (u && u.item)) === k ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
      <label>Tipo <select id="eiTipo"><option value="">—</option>${['tinta', 'toner'].map(t => `<option ${(it.tipo || (u && u.tipo)) === t ? 'selected' : ''}>${t}</option>`).join('')}</select></label></div>
    <label>Descrição <input id="eiDesc" value="${esc(it.descricao || '')}" maxlength="160" placeholder="opcional, ex.: XL 10.000 páginas"></label>
    <label>Guardado em <input id="eiGuard" value="${esc(it.guardado || '')}" maxlength="160" list="eiDlG" placeholder="ex.: Almoxarifado TI, armário 2"><datalist id="eiDlG">${guardados.map(g => `<option value="${esc(g)}">`).join('')}</datalist></label>
    <div class="ei-grade">${novo ? `<label>Quantidade agora <input id="eiQtd" type="number" min="0" value="0" inputmode="numeric"></label>` : ''}
      <label>Mínimo <input id="eiMin" type="number" min="0" value="${it.minimo || 0}" inputmode="numeric" title="Abaixo disso o item aparece como 'abaixo do mínimo'"></label></div>
    <div class="dlg-actions"><button class="btn ghost" value="x" formnovalidate>Cancelar</button><button class="btn" value="ok">Salvar</button></div></form>`;
  document.body.appendChild(d);
  d.querySelector('#eiCod').addEventListener('input', e => { const x = idx.get(normCod(e.target.value)); if (x) { d.querySelector('#eiItem').value = x.item; if (x.tipo) d.querySelector('#eiTipo').value = x.tipo; } });
  d.addEventListener('close', async () => {
    if (d.returnValue !== 'ok') return d.remove();
    const v = q => d.querySelector(q) ? d.querySelector(q).value.trim() : '';
    const corpo = { codigo: v('#eiCod').toUpperCase(), item: v('#eiItem'), tipo: v('#eiTipo'), descricao: v('#eiDesc'), guardado: v('#eiGuard'), minimo: +v('#eiMin') || 0 };
    d.remove();
    if (!corpo.codigo) return alert('Informe o código.');
    if (novo) { corpo.id = idHex(); corpo.qtd = Math.max(0, parseInt(v('#eiQtd') || '0', 10) || 0); }
    const r = await api('api/estoque' + (novo ? '' : '/' + it.id), { method: novo ? 'POST' : 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo) }).catch(() => null);
    if (!r || !r.ok) { const j = r ? await r.json().catch(() => ({})) : {}; return alert('Não foi possível salvar: ' + (j.erro || 'servidor indisponível.')); }
    await carregarEstoque(); renderEstoque();
  });
  d.showModal();
}
// cria no estoque (com 0) os códigos que as impressoras usam e ainda não estão nele
async function adicionarCodigosEmUso(idx) {
  const faltam = [...idx.values()].filter(e => e.selbs.size && !estoqueDoCodigo(e.cod)).sort((a, b) => b.selbs.size - a.selbs.size);
  if (!faltam.length) return alert('Todos os códigos usados pelas impressoras já estão no estoque.');
  if (!confirm(`Adicionar ${faltam.length} código(s) ao estoque, com 0 unidades?\n\n${faltam.slice(0, 20).map(e => `${e.cod} — ${ITEM_EST_TXT[e.item]} (${e.selbs.size} impressora(s))`).join('\n')}${faltam.length > 20 ? '\n…' : ''}`)) return;
  for (const e of faltam) await api('api/estoque', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: idHex(), codigo: e.cod, item: e.item, tipo: e.tipo, qtd: 0, minimo: 0 }) }).catch(() => null);
  await carregarEstoque(); renderEstoque();
}
