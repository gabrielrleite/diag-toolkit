// Relatório de trocas antecipadas (tinta/toner trocado antes de acabar) das impressoras escolhidas:
// resumo por impressora, lista das trocas, impressão/PDF e planilha (CSV). Rota #receb/relatorio-trocas[~SELB,SELB]
const REL = { selbs: [], de: '', ate: '', soAnt: true };
const isoDia = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const diaBr = s => s ? s.split('-').reverse().join('/') : '';
const diasAtras = n => isoDia(new Date(Date.now() - n * 86400000));

async function renderRelatorioTrocas(arg) {
  const el = $('#mod-receb');
  el.innerHTML = abasReceb('suprimentos') + '<div class="panel">Carregando...</div>';
  if (!(await needServer(el, { offline: true }))) return;
  await Promise.all([atualizarMonitor(), carregarLocais(), carregarSelbsCad()]);
  const imps = ((MON.dados || {}).impressoras || []).slice().sort((a, b) => a.selb.localeCompare(b.selb, 'pt', { numeric: true }));
  const porChave = new Map(imps.map(i => [kSelb(i.selb), i]));
  // SELBs vindos do link (detalhe da impressora): substituem a escolha
  if (arg) REL.selbs = [...new Set(arg.split(',').map(x => decodeURIComponent(x).trim().toUpperCase()).filter(Boolean))];
  if (!REL.de) { REL.de = diasAtras(90); REL.ate = isoDia(new Date()); }
  const locais = [...new Set(imps.map(localImp).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'pt'));
  el.innerHTML = abasReceb('suprimentos') + `
    <div class="panel noprint">
      <div class="head-row"><h2>Relatório de trocas antecipadas</h2><a class="btn ghost small" href="#receb/suprimentos">Voltar a Suprimentos</a></div>
      <p class="muted">Escolha as impressoras (SELBs) e o período. <b>Antecipada</b> = tinta ou toner trocado ainda com bastante (acima do limite do alerta), o que pode ser desperdício ou cartucho desviado.</p>
      <div class="rel-filtros">
        <div class="rel-bloco"><span class="lbl">Impressoras</span>
          <div class="rel-chips" id="relChips"></div>
          <div class="filters" style="margin:0">
            <input id="relSelb" list="relSelbsLista" placeholder="SELB (ex.: F400)" autocomplete="off" style="max-width:220px">
            <datalist id="relSelbsLista">${imps.map(i => `<option value="${esc(i.selb)}">${esc([nomeImp(i), localImp(i)].filter(Boolean).join(' · '))}</option>`).join('')}</datalist>
            <button type="button" class="btn ghost small" id="relAdd">${IC('mais')}Adicionar</button>
            ${locais.length ? `<select id="relLocal" aria-label="Adicionar as impressoras de um local"><option value="">+ todas de um local…</option>${locais.map(l => `<option>${esc(l)}</option>`).join('')}</select>` : ''}
            ${CAD.categorias.length ? `<select id="relCat" aria-label="Adicionar as impressoras de uma categoria"><option value="">+ todas de uma categoria…</option>${CAD.categorias.map(c => `<option value="${esc(c.id)}">${esc(c.nome)}</option>`).join('')}</select>` : ''}
            <button type="button" class="btn ghost small" id="relLimpar">Limpar</button></div>
          <small class="muted">Sem nenhuma escolhida, o relatório inclui todas as impressoras.</small></div>
        <div class="rel-bloco"><span class="lbl">Período</span>
          <div class="filters" style="margin:0">
            <label>De <input type="date" id="relDe" value="${esc(REL.de)}"></label>
            <label>Até <input type="date" id="relAte" value="${esc(REL.ate)}"></label>
            ${[[30, '30 dias'], [90, '90 dias'], [180, '6 meses'], [365, '1 ano']].map(([d, t]) => `<button type="button" class="btn ghost small" data-rel-dias="${d}">${t}</button>`).join('')}</div></div>
        <label class="rel-check"><input type="checkbox" id="relSoAnt" ${REL.soAnt ? 'checked' : ''}> Só as trocas antecipadas <small class="muted">(desmarcado: todas as trocas, com as antecipadas destacadas)</small></label>
      </div>
      <div class="dlg-actions"><button type="button" class="btn" id="relGerar">${IC('check')}Gerar relatório</button></div>
    </div>
    <div id="relSaida"></div>`;
  const chips = () => {
    $('#relChips').innerHTML = !REL.selbs.length ? '<span class="muted">todas as impressoras</span>'
      : REL.selbs.map(s => { const i = porChave.get(kSelb(s)); return `<span class="rel-chip" title="${esc(i ? [nomeImp(i), localImp(i)].filter(Boolean).join(' · ') : 'sem IP cadastrado: não tem leitura de níveis')}"><b>${esc(s)}</b>${i ? '' : ' <small>sem leitura</small>'}<button type="button" data-rel-tira="${esc(s)}" aria-label="Tirar ${esc(s)}">×</button></span>`; }).join('');
    $('#relChips').querySelectorAll('[data-rel-tira]').forEach(b => b.onclick = () => { REL.selbs = REL.selbs.filter(x => x !== b.dataset.relTira); chips(); });
  };
  const adicionar = lista => { for (const s of lista) if (s && !REL.selbs.some(x => kSelb(x) === kSelb(s))) REL.selbs.push(s.toUpperCase()); chips(); };
  chips();
  const addCampo = () => { const v = $('#relSelb').value; adicionar(RecebOCR.separarSelbs(v.toUpperCase())); $('#relSelb').value = ''; $('#relSelb').focus(); };
  $('#relAdd').onclick = addCampo;
  $('#relSelb').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); addCampo(); } });
  if ($('#relLocal')) $('#relLocal').onchange = e => { const l = e.target.value; if (l) adicionar(imps.filter(i => localImp(i) === l).map(i => i.selb)); e.target.value = ''; };
  if ($('#relCat')) $('#relCat').onchange = e => { const c = e.target.value; if (c) adicionar(imps.filter(i => casaCategoria(i.local, c)).map(i => i.selb)); e.target.value = ''; };
  $('#relLimpar').onclick = () => { REL.selbs = []; chips(); };
  el.querySelectorAll('[data-rel-dias]').forEach(b => b.onclick = () => { $('#relDe').value = diasAtras(+b.dataset.relDias); $('#relAte').value = isoDia(new Date()); });
  $('#relGerar').onclick = () => {
    REL.de = $('#relDe').value; REL.ate = $('#relAte').value; REL.soAnt = $('#relSoAnt').checked;
    if (REL.de && REL.ate && REL.de > REL.ate) return alert('A data inicial é depois da final.');
    gerarRelatorioTrocas(porChave);
  };
  if (arg) gerarRelatorioTrocas(porChave);
}

const relQuery = () => new URLSearchParams({ ...(REL.selbs.length ? { selbs: REL.selbs.join(',') } : {}), ...(REL.de ? { de: REL.de } : { dias: '3650' }), ...(REL.ate ? { ate: REL.ate } : {}), ...(REL.soAnt ? { antecipadas: '1' } : {}) }).toString();

async function gerarRelatorioTrocas(porChave) {
  const box = $('#relSaida');
  box.innerHTML = '<div class="panel"><p class="muted">Gerando…</p></div>';
  const r = await api('api/suprimentos/trocas?' + relQuery()).catch(() => null);
  const j = r && r.ok ? await r.json().catch(() => null) : null;
  if (!j) { box.innerHTML = '<div class="panel"><p class="err">Não foi possível gerar o relatório (sem conexão com o servidor?).</p></div>'; return; }
  const trocas = j.trocas.slice().sort((a, b) => Date.parse(b.t) - Date.parse(a.t)), ant = trocas.filter(t => t.antecipada), lim = j.limiteAntecipada;
  // por impressora: trocas, antecipadas, média do que sobrava e "cartuchos desperdiçados" (soma do que sobrava / 100)
  const por = new Map();
  for (const s of REL.selbs) por.set(kSelb(s), { selb: s, trocas: [], ant: [] });
  for (const t of trocas) { const k = kSelb(t.selb), g = por.get(k) || { selb: t.selb, trocas: [], ant: [] }; g.trocas.push(t); if (t.antecipada) g.ant.push(t); g.ult = g.ult || t; por.set(k, g); }
  const grupos = [...por.values()].sort((a, b) => b.ant.length - a.ant.length || a.selb.localeCompare(b.selb, 'pt', { numeric: true }));
  const sobra = l => l.reduce((a, t) => a + (t.de || 0), 0);
  const fmtCart = v => (v / 100).toLocaleString('pt-BR', { maximumFractionDigits: 1 });
  const media = l => l.length ? Math.round(sobra(l) / l.length) + '%' : '—';
  const desc = g => { const i = porChave.get(kSelb(g.selb)) || {}, t = g.ult || {}; return { modelo: nomeImp(i) !== 'Equipamento' ? nomeImp(i) : t.modelo || '', local: localImp(i) || (t.localPrincipal ? t.localPrincipal + ' › ' + t.local : t.local || '') }; };
  const itensTxt = l => ['preto', 'azul', 'magenta', 'amarelo', 'caixa'].map(k => [k, l.filter(t => t.item === k).length]).filter(([, n]) => n)
    .map(([k, n]) => `<span class="sup-tag-n"><span class="it-bola it-${k}">${k === 'caixa' ? IC('caixa') : ''}</span>${SUP_NOME[k]} <b>${n}</b></span>`).join(' ');
  const periodo = `${REL.de ? diaBr(REL.de) : 'início'} a ${REL.ate ? diaBr(REL.ate) : 'hoje'}`;
  const quem = REL.selbs.length ? REL.selbs.join(', ') : 'todas as impressoras';
  box.innerHTML = `<div class="panel rel-doc">
    <div class="head-row"><div><h2>${REL.soAnt ? 'Trocas antecipadas de tinta e toner' : 'Trocas de tinta, toner e caixa'}</h2>
      <p class="muted" style="margin:2px 0 0">${esc(periodo)} · ${esc(quem)}</p></div>
      <div class="filters noprint" style="margin:0"><button type="button" class="btn ghost small" id="relImprimir">${IC('impressora')}Imprimir / PDF</button>
        <button type="button" class="btn ghost small" id="relCsv">${IC('download')}Planilha (CSV)</button></div></div>
    <div class="stats">
      ${statHtml(ant.length, `troca${ant.length === 1 ? '' : 's'} antecipada${ant.length === 1 ? '' : 's'}`, 'alerta', ant.length ? 'warn' : 'ok')}
      ${(n => statHtml(n, n === 1 ? 'impressora com troca antecipada' : 'impressoras com troca antecipada', 'impressora', ''))(grupos.filter(g => g.ant.length).length)}
      ${statHtml(fmtCart(sobra(ant)), 'cartuchos desperdiçados (soma do que sobrava)', 'caixa', ant.length ? 'warn' : '')}
      ${REL.soAnt ? '' : statHtml(trocas.length, 'trocas no total', 'check', '')}
    </div>
    <h3 class="sr-h3">Por impressora</h3>
    ${!grupos.length ? `<p class="muted">${IC('check')} Nenhuma troca ${REL.soAnt ? 'antecipada ' : ''}no período.</p>` : `
    <div class="tablewrap"><table class="rel-tab"><thead><tr><th class="nosort">SELB</th><th class="nosort">Impressora / local</th><th class="nosort t">Antecipadas</th>${REL.soAnt ? '' : '<th class="nosort t">Trocas</th>'}<th class="nosort t">Sobrava em média</th><th class="nosort t">Desperdício</th><th class="nosort">Itens trocados antes</th></tr></thead><tbody>
      ${grupos.map(g => { const d = desc(g); return `<tr><td><b>${esc(g.selb)}</b></td><td>${esc(d.modelo)}${d.local ? `<br><small class="muted">${esc(d.local)}</small>` : ''}</td>
        <td class="t">${g.ant.length ? `<span class="badge warn">${g.ant.length}</span>` : '0'}</td>${REL.soAnt ? '' : `<td class="t">${g.trocas.length}</td>`}
        <td class="t">${media(g.ant)}</td><td class="t">${g.ant.length ? '≈ ' + fmtCart(sobra(g.ant)) + ' cart.' : '—'}</td><td>${itensTxt(g.ant) || '<small class="muted">—</small>'}</td></tr>`; }).join('')}
    </tbody></table></div>`}
    ${trocas.length ? `<h3 class="sr-h3">${REL.soAnt ? 'Trocas antecipadas' : 'Todas as trocas'} (${trocas.length})</h3>
    <div class="tablewrap"><table class="rel-tab"><thead><tr><th class="nosort">Quando</th><th class="nosort">SELB</th><th class="nosort">Item</th><th class="nosort t">Nível</th><th class="nosort">Código</th><th class="nosort">Local</th></tr></thead><tbody>
      ${trocas.map(t => `<tr${t.antecipada && !REL.soAnt ? ' class="rel-ant"' : ''}><td class="t">${new Date(t.t).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}</td><td><b>${esc(t.selb)}</b></td>
        <td><span class="sup-tag-n"><span class="it-bola it-${esc(t.item)}">${t.item === 'caixa' ? IC('caixa') : ''}</span>${esc(SUP_NOME[t.item] || t.item)}</span></td>
        <td class="t">${t.de}% → <b>${t.para}%</b>${t.antecipada && !REL.soAnt ? ' <span class="badge warn">antecipada</span>' : ''}</td><td class="mono">${esc(t.codigo || '—')}</td>
        <td><small>${esc(t.localPrincipal ? t.localPrincipal + ' › ' + t.local : t.local || '')}</small></td></tr>`).join('')}
    </tbody></table></div>` : ''}
    <p class="muted"><small>Antecipada = tinta ou toner (não a caixa de manutenção) trocado com mais de ${lim}% ainda. Desperdício = soma do nível que sobrava em cada cartucho trocado antes (100% = 1 cartucho). Troca = o nível subiu de repente entre duas leituras da impressora pela rede. Gerado em ${new Date().toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}.</small></p>
  </div>`;
  $('#relImprimir').onclick = () => { setPageFooter('Central diag – relatório de trocas antecipadas'); window.print(); };
  $('#relCsv').onclick = async e => {
    const q = relQuery() + '&formato=csv', nome = `trocas${REL.soAnt ? '-antecipadas' : ''}-${REL.de || 'inicio'}-a-${REL.ate || isoDia(new Date())}.csv`;
    // app Android: o navegador do celular baixa o arquivo (com o token de leitura no endereço)
    if (APP) return DiagApp.abrirNoNavegador(srv.base + 'api/suprimentos/trocas?' + q + (srv.token ? '&token=' + encodeURIComponent(srv.token) : ''));
    const b = e.currentTarget; b.disabled = true;
    const rr = await api('api/suprimentos/trocas?' + q).catch(() => null);
    b.disabled = false;
    if (!rr || !rr.ok) return alert('Não foi possível baixar a planilha.');
    const a = document.createElement('a'); a.href = URL.createObjectURL(await rr.blob()); a.download = nome;
    document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  };
  box.scrollIntoView({ block: 'start', behavior: 'smooth' });
}
