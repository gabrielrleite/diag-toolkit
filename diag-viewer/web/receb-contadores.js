'use strict';
/*
  Impressoras › "Contadores": páginas impressas por impressora num período, pelo contador que a impressora informa pela
  rede (Printer MIB, lido junto com os suprimentos). Mostra o contador no início e no fim do período e a diferença,
  imprime o relatório (ou salva em PDF) e baixa a planilha. A página de contadores da própria impressora é capturada e
  impressa com a moldura da Central por receb-ct-pagina.js (uma ou várias); "Contadores na impressora" abre
  http://IP/<caminho da marca> no navegador de quem usa.
  Rota #receb/contadores. API: GET/PUT /api/suprimentos/contadores.
  Depende de comum.js, servidor.js, relatorio.js (setPageFooter), modulos.js (needServer) e receb-locais.js (categorias, nrm).
*/
const CT = { de: '', ate: '', cat: '', q: '', dados: null, sel: new Set() }; // sel: SELBs marcados para capturar a página
const ctIso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const ctDiaBr = s => s ? s.split('-').reverse().join('/') : '';
const ctNum = n => n == null ? '—' : Number(n).toLocaleString('pt-BR');
const ctQuando = iso => iso ? new Date(iso).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : '';
// períodos prontos: [rótulo, () => [de, até]]
const CT_PERIODOS = [
  ['Este mês', () => { const h = new Date(); return [ctIso(new Date(h.getFullYear(), h.getMonth(), 1)), ctIso(h)]; }],
  ['Mês passado', () => { const h = new Date(); return [ctIso(new Date(h.getFullYear(), h.getMonth() - 1, 1)), ctIso(new Date(h.getFullYear(), h.getMonth(), 0))]; }],
  ['3 meses', () => { const h = new Date(); return [ctIso(new Date(h.getFullYear(), h.getMonth() - 2, 1)), ctIso(h)]; }],
  ['Este ano', () => { const h = new Date(); return [ctIso(new Date(h.getFullYear(), 0, 1)), ctIso(h)]; }],
];
// endereço da página da impressora (sempre pelo IP, no navegador de quem usa)
const ctUrl = (i, caminho = '') => `http://${i.ip}${caminho || '/'}`;
const ctCaminho = i => (CT.dados && CT.dados.paginas && i.marca && CT.dados.paginas[i.marca]) || '';

async function renderContadoresPagina() {
  const el = $('#mod-receb');
  el.innerHTML = abasReceb('suprimentos') + '<div class="panel">Carregando...</div>';
  if (!(await needServer(el))) return;
  await carregarLocais();
  if (!CT.de) [CT.de, CT.ate] = CT_PERIODOS[0][1]();
  el.innerHTML = abasReceb('suprimentos') + `
    <div class="panel noprint">
      <div class="head-row"><h2>Período e impressoras</h2>
        <div class="filters" style="margin:0"><button type="button" class="btn ghost small" id="ctLer" title="Lê agora, pela rede, os suprimentos e o contador de todas as impressoras">${IC('relogio')}Ler agora</button></div></div>
      <p class="muted">O contador é o total de páginas que a própria impressora informa pela rede, lido junto com os suprimentos.
        As páginas do período são a diferença entre a leitura de antes do início e a última até o fim.
        Para imprimir a página da própria impressora, use <b>Capturar e imprimir</b> na linha, ou marque várias e use <b>Páginas das impressoras</b>:
        a Central traz a página de contadores de cada uma e imprime como ela é, numa moldura com o SELB, o local e o contador.</p>
      <div class="filters" style="margin:6px 0 0">
        <label>De <input type="date" id="ctDe" value="${esc(CT.de)}"></label>
        <label>Até <input type="date" id="ctAte" value="${esc(CT.ate)}"></label>
        ${CT_PERIODOS.map(([t], k) => `<button type="button" class="btn ghost small" data-ct-per="${k}">${t}</button>`).join('')}
        ${CAD.categorias.length ? `<label>Categoria ${selectCategoria('ctCat', CT.cat)}</label>` : ''}
        <input id="ctBusca" type="search" placeholder="Buscar SELB, modelo, local…" value="${esc(CT.q)}" style="max-width:240px">
      </div>
    </div>
    <div id="ctSaida"><div class="panel"><p class="muted">Carregando…</p></div></div>`;
  const periodo = () => {
    CT.de = $('#ctDe').value; CT.ate = $('#ctAte').value;
    if (CT.de && CT.ate && CT.de > CT.ate) return alert('A data inicial é depois da final.');
    carregarContadores();
  };
  $('#ctDe').onchange = periodo; $('#ctAte').onchange = periodo;
  el.querySelectorAll('[data-ct-per]').forEach(b => b.onclick = () => { [CT.de, CT.ate] = CT_PERIODOS[+b.dataset.ctPer][1](); $('#ctDe').value = CT.de; $('#ctAte').value = CT.ate; carregarContadores(); });
  if ($('#ctCat')) $('#ctCat').onchange = e => { CT.cat = e.target.value; desenharContadores(); };
  $('#ctBusca').oninput = e => { CT.q = e.target.value; desenharContadores(); };
  $('#ctLer').onclick = async e => {
    const b = e.currentTarget; b.disabled = true; b.textContent = 'Lendo…';
    const r = await api('api/suprimentos/ler', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }).catch(() => null);
    b.disabled = false; b.innerHTML = IC('relogio') + 'Ler agora';
    if (!r || !r.ok) return alert('Não foi possível ler agora.');
    carregarContadores();
  };
  carregarContadores();
}

async function carregarContadores() {
  const box = $('#ctSaida');
  if (!box) return;
  const r = await api('api/suprimentos/contadores?' + new URLSearchParams({ de: CT.de, ate: CT.ate })).catch(() => null);
  const j = r && r.ok ? await r.json().catch(() => null) : null;
  if (!j) { box.innerHTML = '<div class="panel"><p class="err">Não foi possível carregar os contadores (sem conexão com o servidor?).</p></div>'; return; }
  CT.dados = j;
  desenharContadores();
}

function ctFiltradas() {
  const q = nrm(CT.q || '');
  return (CT.dados.impressoras || []).filter(i => (!CT.cat || casaCategoria(i.local, CT.cat))
    && (!q || nrm([i.selb, i.marca, i.modelo, i.serie, i.ip, i.local, i.localPrincipal].join(' ')).includes(q)));
}

function desenharContadores() {
  const box = $('#ctSaida');
  if (!box || !CT.dados) return;
  const j = CT.dados, imps = ctFiltradas();
  const com = imps.filter(i => i.paginas != null), total = com.reduce((a, i) => a + i.paginas, 0);
  const semLeitura = imps.filter(i => !i.inicio);
  const local = i => i.localPrincipal ? `${i.localPrincipal} › ${i.local}` : i.local || '';
  const nome = i => [i.marca, i.modelo].filter(Boolean).join(' ') || 'Impressora';
  const unid = i => i.unidade && i.unidade !== 'impressões' ? ` <small class="muted">${esc(i.unidade)}</small>` : '';
  const obs = i => {
    if (i.reiniciado) return '<span class="badge warn" title="O contador do fim é menor que o do início: placa trocada ou contador zerado">contador reiniciado</span>';
    if (!i.inicio) {
      const u = i.ultimaLeitura;
      if (u && !u.ok) return `<span class="badge warn" title="${esc(u.erro)}">sem leitura pela rede</span>`;
      if (u && u.semContador) return '<span class="badge" title="A impressora responde pela rede, mas não informa o contador (Printer MIB)">não informa contador</span>';
      return '<span class="badge" title="Ainda não há leitura com contador neste período">sem leitura no período</span>';
    }
    if (i.parcial) return `<span class="badge" title="Não há leitura antes do início do período: conta a partir da primeira leitura">desde ${esc(ctQuando(i.inicio.t))}</span>`;
    return '';
  };
  const pontoHtml = p => p ? `<b>${ctNum(p.v)}</b><br><small class="muted">${esc(ctQuando(p.t))}</small>` : '<span class="muted">—</span>';
  box.innerHTML = `<div class="panel rel-doc">
    <div class="head-row"><div><h2>Contadores de páginas</h2>
      <p class="muted" style="margin:2px 0 0">${esc(ctDiaBr(j.de))} a ${esc(ctDiaBr(j.ate))}${CT.cat ? ' · ' + esc((catPorId(CT.cat) || {}).nome || '') : ''}${CT.q ? ' · busca: ' + esc(CT.q) : ''}</p></div>
      <div class="filters noprint" style="margin:0"><button type="button" class="btn small" id="ctCapturar" title="Traz a página de contadores de cada impressora marcada e imprime como ela é, com a moldura da Central">${IC('doc')}Páginas das impressoras</button>
        <button type="button" class="btn ghost small" id="ctImprimir">${IC('impressora')}Imprimir / PDF</button>
        <button type="button" class="btn ghost small" id="ctCsv">${IC('download')}Planilha (CSV)</button></div></div>
    <div class="stats">
      ${statHtml(ctNum(total), 'páginas no período', 'doc', '')}
      ${statHtml(com.length, com.length === 1 ? 'impressora com leitura' : 'impressoras com leitura', 'impressora', '')}
      ${semLeitura.length ? statHtml(semLeitura.length, 'sem leitura do contador', 'alerta', 'warn') : ''}
    </div>
    ${!imps.length ? `<p class="muted">${IC('impressora')} Nenhuma impressora com IP no cadastro${CT.q || CT.cat ? ' com esse filtro' : ''}.</p>` : `
    <div class="tablewrap"><table class="rel-tab ct-tab"><thead><tr><th class="nosort noprint ct-sel"><input type="checkbox" id="ctSelTodas" title="Marcar todas (para capturar as páginas)"></th><th class="nosort">SELB</th><th class="nosort">Impressora / local</th>
      <th class="nosort t">Início</th><th class="nosort t">Fim</th><th class="nosort t">Páginas</th><th class="nosort noprint">Página da impressora</th></tr></thead><tbody>
      ${imps.map(i => `<tr><td class="noprint ct-sel">${i.coletor ? '' : `<input type="checkbox" data-ct-sel="${esc(i.selb)}"${CT.sel.has(i.selb) ? ' checked' : ''} aria-label="Marcar ${esc(i.selb)}">`}</td><td><b>${esc(i.selb)}</b><br><small class="muted mono">${esc(i.ip)}</small></td>
        <td>${esc(nome(i))}${i.serie ? ` <small class="muted">· série ${esc(i.serie)}</small>` : ''}${local(i) ? `<br><small class="muted">${esc(local(i))}</small>` : ''}${obs(i) ? '<br>' + obs(i) : ''}</td>
        <td class="t">${pontoHtml(i.inicio)}</td><td class="t">${pontoHtml(i.fim)}</td>
        <td class="t ct-pag">${i.paginas != null ? `<b>${ctNum(i.paginas)}</b>${unid(i)}` : '—'}</td>
        <td class="noprint"><div class="ct-links">
          ${i.coletor ? '<small class="muted" title="A Central não acessa impressoras de outra rede: abra a página dela pela rede da unidade">impressora de unidade: página só pela rede de lá</small>' : `<button type="button" class="btn ghost small" data-ct-capturar="${esc(i.selb)}" title="Traz a página de contadores desta impressora e imprime com a moldura da Central">${IC('impressora')}Capturar e imprimir</button>`}
          ${ctCaminho(i) ? `<a class="btn ghost small" href="${esc(ctUrl(i, ctCaminho(i)))}" target="_blank" rel="noopener" data-ct-abrir title="Abre a página de contadores da impressora (${esc(i.marca)}) para imprimir por lá">${IC('doc')}Contadores na impressora</a>` : ''}
          <a class="btn ghost small" href="${esc(ctUrl(i))}" target="_blank" rel="noopener" data-ct-abrir title="Abre a página inicial da impressora (http://${esc(i.ip)})">${IC('impressora')}Página inicial</a></div></td></tr>`).join('')}
    </tbody></table></div>`}
    <p class="muted"><small>Contador lido pela rede a cada ${esc(String(j.horas))} h com os suprimentos${j.rodada ? ' (última leitura geral: ' + esc(ctQuando(j.rodada)) + ')' : ''}.
      Páginas = contador no fim − contador no início. Gerado em ${esc(ctQuando(new Date().toISOString()))} pela Central diag.</small></p>
  </div>
  ${paginasMarcaHtml(j)}`;
  $('#ctImprimir').onclick = () => { setPageFooter('Central diag – contadores de páginas'); window.print(); };
  // captura da página da própria impressora (receb-ct-pagina.js): uma pelo botão da linha, ou as marcadas
  const porSelb = s => imps.find(i => i.selb === s);
  const capturaveis = imps.filter(i => !i.coletor); // as de unidade ficam de fora (outra rede)
  const marcadas = () => capturaveis.filter(i => CT.sel.has(i.selb));
  const atualizarSel = () => {
    const b = $('#ctCapturar'), n = marcadas().length, t = $('#ctSelTodas');
    if (b) b.innerHTML = IC('doc') + (n ? `Páginas das impressoras (${n})` : 'Páginas das impressoras');
    if (t) { t.checked = !!capturaveis.length && n === capturaveis.length; t.indeterminate = n > 0 && n < capturaveis.length; }
  };
  box.querySelectorAll('[data-ct-sel]').forEach(c => c.onchange = () => { if (c.checked) CT.sel.add(c.dataset.ctSel); else CT.sel.delete(c.dataset.ctSel); atualizarSel(); });
  if ($('#ctSelTodas')) $('#ctSelTodas').onchange = e => { for (const i of capturaveis) if (e.target.checked) CT.sel.add(i.selb); else CT.sel.delete(i.selb); desenharContadores(); };
  box.querySelectorAll('[data-ct-capturar]').forEach(b => b.onclick = () => ctpImprimir([porSelb(b.dataset.ctCapturar)].filter(Boolean)));
  $('#ctCapturar').onclick = () => { const l = marcadas(); if (!l.length) return alert('Marque na lista as impressoras (a caixa à esquerda do SELB) ou use "Capturar e imprimir" numa linha.'); ctpImprimir(l); };
  atualizarSel();
  $('#ctCsv').onclick = async e => {
    const q = new URLSearchParams({ de: j.de, ate: j.ate, formato: 'csv' }).toString(), nomeArq = `contadores-${j.de}-a-${j.ate}.csv`;
    if (APP) return DiagApp.abrirNoNavegador(srv.base + 'api/suprimentos/contadores?' + q + tokUrl('&'));
    const b = e.currentTarget; b.disabled = true;
    const rr = await api('api/suprimentos/contadores?' + q).catch(() => null);
    b.disabled = false;
    if (!rr || !rr.ok) return alert('Não foi possível baixar a planilha.');
    const a = document.createElement('a'); a.href = URL.createObjectURL(await rr.blob()); a.download = nomeArq;
    document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  };
  // app Android: a página da impressora abre no navegador do celular
  if (APP) box.querySelectorAll('[data-ct-abrir]').forEach(a => a.onclick = e => { e.preventDefault(); DiagApp.abrirNoNavegador(a.href); });
  ligarPaginasMarca(box);
}

// endereço da página de contadores de cada marca (o caminho depois do IP); vale para todas as impressoras da marca
function paginasMarcaHtml(j) {
  const marcas = [...new Set([...Object.keys(j.padrao || {}), ...(j.impressoras || []).map(i => i.marca).filter(Boolean), ...Object.keys(j.paginas || {})])].sort((a, b) => a.localeCompare(b, 'pt'));
  return `<details class="panel noprint ct-marcas"><summary><b>Página de contadores por marca</b> <small class="muted">ajustar o endereço</small></summary>
    <p class="muted">Caminho da página de contadores dentro da impressora, depois do IP (ex.: <span class="mono">/contadores.html</span>). O endereço varia entre modelos:
      se o botão abrir uma página errada, abra a <b>Página inicial</b> da impressora, entre na página de contadores (uso, informações da impressora, manutenção…) e copie aqui o que vem depois do IP.
      Vazio = sem atalho (fica só a página inicial).</p>
    <div class="tablewrap"><table class="rel-tab"><thead><tr><th class="nosort">Marca</th><th class="nosort">Caminho</th><th class="nosort"></th></tr></thead><tbody>
      ${marcas.map(m => `<tr><td><b>${esc(m)}</b>${j.padrao && j.padrao[m] ? '' : ' <small class="muted">(sem padrão)</small>'}</td>
        <td><input class="mono" data-ct-marca="${esc(m)}" value="${esc((j.paginas || {})[m] || '')}" placeholder="${esc((j.padrao || {})[m] || '/…')}" style="width:100%"></td>
        <td style="white-space:nowrap"><button type="button" class="btn ghost small" data-ct-salvar="${esc(m)}">Salvar</button>
          ${j.padrao && j.padrao[m] && (j.paginas || {})[m] !== j.padrao[m] ? `<button type="button" class="btn ghost small" data-ct-padrao="${esc(m)}" title="${esc(j.padrao[m])}">Padrão</button>` : ''}</td></tr>`).join('')}
    </tbody></table></div></details>`;
}
function ligarPaginasMarca(box) {
  const det = box.querySelector('.ct-marcas');
  if (det && CT.marcasAberto) det.open = true;
  if (det) det.addEventListener('toggle', () => { CT.marcasAberto = det.open; });
  const enviar = async corpo => {
    const r = await api('api/suprimentos/contadores', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo) }).catch(() => null);
    const j = r ? await r.json().catch(() => null) : null;
    if (!r || !r.ok) return alert((j && j.erro) || 'Não foi possível salvar.');
    CT.dados.paginas = j.paginas; desenharContadores();
  };
  box.querySelectorAll('[data-ct-salvar]').forEach(b => b.onclick = () => {
    const m = b.dataset.ctSalvar, inp = [...box.querySelectorAll('[data-ct-marca]')].find(x => x.dataset.ctMarca === m);
    enviar({ marca: m, caminho: inp ? inp.value.trim() : '' });
  });
  box.querySelectorAll('[data-ct-padrao]').forEach(b => b.onclick = () => enviar({ marca: b.dataset.ctPadrao, caminho: '', padrao: true }));
}
