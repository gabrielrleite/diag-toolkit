// Monitoramento intensivo: impressoras escolhidas lidas a cada 5-60 min até um prazo (ou até parar).
// Painel na aba Suprimentos e botão "Monitorar de perto" no detalhe da impressora.
const INT = { sel: [], dados: null, timer: null };
const PRAZOS_INT = [[1, '1 hora'], [4, '4 horas'], [8, '8 horas'], [24, '1 dia'], [72, '3 dias'], [168, '7 dias'], ['x', 'até data e hora…']];
const fmtQuando = iso => new Date(iso).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const faltaTxt = iso => { const m = Math.max(0, Math.round((Date.parse(iso) - Date.now()) / 60000)); return m < 60 ? `${m} min` : m < 2880 ? `${Math.floor(m / 60)} h${m % 60 ? ' ' + (m % 60) + ' min' : ''}` : `${Math.round(m / 1440)} dias`; };

async function carregarIntensivo() {
  const r = await api('api/suprimentos/intensivo').catch(() => null);
  INT.dados = r && r.ok ? await r.json().catch(() => null) : null;
  return INT.dados;
}
const intensivoDe = selb => ((INT.dados || {}).ativos || []).find(a => kSelb(a.selb) === kSelb(selb));

// intervalo e prazo (usado no painel e na janela do detalhe)
function camposIntensivo(px, atual) {
  const mins = (INT.dados && INT.dados.minutos) || [5, 10, 15, 30, 60];
  return `<label>Ler a cada <select id="${px}Min">${mins.map(m => `<option value="${m}" ${(atual ? atual.min : 10) === m ? 'selected' : ''}>${m} min</option>`).join('')}</select></label>
    <label>Por <select id="${px}Prazo">${PRAZOS_INT.map(([v, t]) => `<option value="${v}" ${v === 24 ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
    <label id="${px}AteL" hidden>Até <input type="datetime-local" id="${px}Ate"></label>`;
}
function ligarCamposIntensivo(root, px) {
  const sel = root.querySelector('#' + px + 'Prazo'), ateL = root.querySelector('#' + px + 'AteL'), ate = root.querySelector('#' + px + 'Ate');
  sel.addEventListener('change', () => {
    ateL.hidden = sel.value !== 'x';
    if (sel.value === 'x' && !ate.value) { const d = new Date(Date.now() + 2 * 86400000); d.setMinutes(0, 0, 0); ate.value = new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16); }
  });
  return () => {
    const ateMs = sel.value === 'x' ? (ate.value ? new Date(ate.value).getTime() : NaN) : Date.now() + +sel.value * 3600000;
    if (!(ateMs > Date.now() + 60000)) { alert('Escolha um prazo no futuro.'); return null; }
    return { min: +root.querySelector('#' + px + 'Min').value, ate: new Date(ateMs).toISOString() };
  };
}
async function iniciarIntensivo(selbs, cfg) {
  const r = await api('api/suprimentos/intensivo', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ selbs, ...cfg }) }).catch(() => null);
  const j = r ? await r.json().catch(() => ({})) : {};
  if (!r || !r.ok) { alert('Não foi possível iniciar: ' + (j.erro || 'sem conexão com o servidor.')); return false; }
  INT.dados = { ...INT.dados, ...j };
  if (j.erros && j.erros.length) alert('Não iniciado para:\n' + j.erros.join('\n'));
  return true;
}
async function pararIntensivo(parar) {
  const r = await api('api/suprimentos/intensivo', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ parar }) }).catch(() => null);
  if (!r || !r.ok) { alert('Não foi possível parar (sem conexão com o servidor?).'); return false; }
  INT.dados = { ...INT.dados, ...(await r.json()) };
  return true;
}
const niveisTxt = n => (n || []).filter(([it]) => ORDEM_SUP.includes(it)).sort((a, b) => ORDEM_SUP.indexOf(a[0]) - ORDEM_SUP.indexOf(b[0]))
  .map(([it, p]) => `<span class="sup-tag-n" title="${esc(SUP_NOME[it] || it)}"><span class="it-bola it-${esc(it)}">${it === 'caixa' ? IC('caixa') : ''}</span>${p == null ? '?' : p + '%'}</span>`).join(' ');

// ---------------------------------------------------------------- painel da aba Suprimentos
const painelIntensivoHtml = () => `<div class="panel" data-recolher="sup-intensivo" id="srIntP">
  <div class="head-row"><h2>${IC('pulso')}Monitoramento intensivo</h2><span class="muted" id="srIntN"></span></div>
  <p class="muted">Para acompanhar de perto: as impressoras escolhidas são lidas com mais frequência (a cada 5 a 60 min) até o prazo, ou até você parar. Cada leitura entra no histórico dos níveis, nos alertas e nas trocas; as outras continuam na leitura normal.</p>
  <div id="srInt"><p class="muted">Carregando…</p></div></div>`;

async function desenharIntensivo(imps) {
  const box = $('#srInt'); if (!box) return;
  if (!INT.dados) await carregarIntensivo();
  if (!INT.dados) { box.innerHTML = '<p class="muted">Indisponível sem conexão com o servidor.</p>'; return; }
  const porK = new Map(imps.map(i => [kSelb(i.selb), i]));
  const { ativos, encerrados } = INT.dados;
  $('#srIntN').textContent = ativos.length ? `${ativos.length} em monitoramento` : '';
  const desc = selb => { const i = porK.get(kSelb(selb)); return i ? `${esc(nomeImp(i))}${localImp(i) ? `<br><small class="muted">${esc(localImp(i))}</small>` : ''}` : ''; };
  const MOTIVO = { prazo: 'prazo terminou', interrompido: 'parado', 'sem IP no cadastro': 'sem IP no cadastro' };
  box.innerHTML = `
    <div class="int-novo">
      <div class="rel-bloco"><span class="lbl">Impressoras</span><div class="rel-chips" id="intChips"></div>
        <div class="filters" style="margin:0"><input id="intSelb" list="intLista" placeholder="SELB (ex.: F400)" autocomplete="off" style="max-width:200px">
          <datalist id="intLista">${imps.map(i => `<option value="${esc(i.selb)}">${esc([nomeImp(i), localImp(i)].filter(Boolean).join(' · '))}</option>`).join('')}</datalist>
          <button type="button" class="btn ghost small" id="intAdd">${IC('mais')}Adicionar</button></div></div>
      <div class="filters" style="margin:0">${camposIntensivo('int')}<button type="button" class="btn" id="intIniciar">${IC('pulso')}Iniciar</button></div>
    </div>
    ${ativos.length ? `<div class="tablewrap"><table><thead><tr><th class="nosort">SELB</th><th class="nosort">Impressora</th><th class="nosort">A cada</th><th class="nosort">Até</th><th class="nosort t">Leituras</th><th class="nosort">Última leitura</th><th class="nosort"></th></tr></thead><tbody>
      ${ativos.slice().sort((a, b) => a.selb.localeCompare(b.selb, 'pt', { numeric: true })).map(a => `<tr>
        <td><a href="#receb/impressoras~${encodeURIComponent(a.selb)}"><b>${esc(a.selb)}</b></a></td><td>${desc(a.selb)}</td>
        <td>${a.min} min</td><td>${fmtQuando(a.ate)}<br><small class="muted">faltam ${faltaTxt(a.ate)}</small></td>
        <td class="t">${a.leituras || 0}${a.falhas ? `<br><small class="badge bad" title="${esc(a.ultimoErro || '')}">${a.falhas} falha${a.falhas > 1 ? 's' : ''}</small>` : ''}</td>
        <td>${a.ultima ? `${haQuanto(a.ultima)}<br>${a.ultimoErro ? `<small class="err" title="${esc(a.ultimoErro)}">falhou</small>` : niveisTxt(a.niveis)}` : '<small class="muted">na fila…</small>'}</td>
        <td><button type="button" class="btn ghost small perigo" data-int-parar="${esc(a.selb)}">Parar</button></td></tr>`).join('')}
    </tbody></table></div>
    <div class="filters" style="margin:8px 0 0">${ativos.length > 1 ? '<button type="button" class="btn ghost small perigo" id="intPararTodas">Parar todas</button>' : ''}</div>`
    : vazioHtml('pulso', 'Nenhuma impressora em monitoramento intensivo', 'Escolha as impressoras, o intervalo e o prazo acima.')}
    ${encerrados.length ? `<details class="int-fim"><summary>Encerrados recentemente (${Math.min(encerrados.length, 20)})</summary><ul>
      ${encerrados.slice(0, 20).map(a => `<li><b>${esc(a.selb)}</b> · a cada ${a.min} min · ${fmtQuando(a.inicio)} → ${fmtQuando(a.fim)} · ${a.leituras || 0} leituras · <span class="muted">${esc(MOTIVO[a.motivo] || a.motivo)}</span></li>`).join('')}</ul></details>` : ''}`;
  const chips = () => {
    $('#intChips').innerHTML = !INT.sel.length ? '<span class="muted">nenhuma escolhida</span>'
      : INT.sel.map(s => `<span class="rel-chip"><b>${esc(s)}</b>${porK.has(kSelb(s)) ? '' : ' <small>sem IP</small>'}<button type="button" data-int-tira="${esc(s)}" aria-label="Tirar ${esc(s)}">×</button></span>`).join('');
    $('#intChips').querySelectorAll('[data-int-tira]').forEach(b => b.onclick = () => { INT.sel = INT.sel.filter(x => x !== b.dataset.intTira); chips(); });
  };
  chips();
  const add = () => { for (const s of RecebOCR.separarSelbs($('#intSelb').value.toUpperCase())) if (!INT.sel.some(x => kSelb(x) === kSelb(s))) INT.sel.push(s); $('#intSelb').value = ''; chips(); };
  $('#intAdd').onclick = add;
  $('#intSelb').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); add(); } });
  const lerCfg = ligarCamposIntensivo(box, 'int');
  $('#intIniciar').onclick = async e => {
    if ($('#intSelb').value.trim()) add();
    if (!INT.sel.length) { alert('Escolha ao menos uma impressora.'); return $('#intSelb').focus(); }
    const cfg = lerCfg(); if (!cfg) return;
    e.currentTarget.disabled = true;
    if (await iniciarIntensivo(INT.sel, cfg)) INT.sel = [];
    desenharIntensivo(imps);
  };
  box.querySelectorAll('[data-int-parar]').forEach(b => b.onclick = async () => { if (confirm(`Parar o monitoramento intensivo da ${b.dataset.intParar}?`) && await pararIntensivo([b.dataset.intParar])) desenharIntensivo(imps); });
  if ($('#intPararTodas')) $('#intPararTodas').onclick = async () => { if (confirm('Parar o monitoramento intensivo de todas?') && await pararIntensivo('todas')) desenharIntensivo(imps); };
  // atualiza a tabela enquanto o painel estiver na tela (sem atrapalhar quem está escolhendo)
  clearInterval(INT.timer);
  if (ativos.length) INT.timer = setInterval(async () => {
    if (!document.body.contains(box)) return clearInterval(INT.timer);
    if (box.contains(document.activeElement) && document.activeElement.matches('input, select')) return;
    if (await carregarIntensivo()) desenharIntensivo(imps);
  }, 60000);
}

// ---------------------------------------------------------------- detalhe da impressora
const badgeIntensivo = selb => { const a = intensivoDe(selb); return a ? `<span class="badge ok" title="Monitoramento intensivo até ${esc(fmtQuando(a.ate))}">${IC('pulso')}a cada ${a.min} min · até ${esc(fmtQuando(a.ate))}</span>` : ''; };
function janelaIntensivo(selb) {
  return new Promise(resolve => {
    const a = intensivoDe(selb), d = document.createElement('dialog');
    d.className = 'dlg';
    d.innerHTML = `<form><h2>Monitorar de perto — ${esc(selb)}</h2>
      <p class="muted">Lê os níveis de tinta/toner desta impressora com mais frequência até o prazo. Cada leitura entra no histórico, nos alertas e nas trocas.</p>
      ${a ? `<p>${IC('pulso')} Em monitoramento: a cada <b>${a.min} min</b> até <b>${esc(fmtQuando(a.ate))}</b> · ${a.leituras || 0} leituras.</p>` : ''}
      <div class="dlg-row">${camposIntensivo('ji', a)}</div>
      <div class="dlg-actions">${a ? '<button type="button" class="btn ghost perigo" id="jiParar">Parar</button>' : ''}<button type="button" class="btn ghost" id="jiCancelar">Cancelar</button><button type="submit" class="btn">${a ? 'Mudar' : 'Iniciar'}</button></div></form>`;
    document.body.appendChild(d); d.showModal();
    const lerCfg = ligarCamposIntensivo(d, 'ji');
    d.querySelector('#jiCancelar').onclick = () => d.close();
    if (d.querySelector('#jiParar')) d.querySelector('#jiParar').onclick = async () => { if (await pararIntensivo([selb])) { d.mudou = true; d.close(); } };
    d.querySelector('form').onsubmit = async e => {
      e.preventDefault(); const cfg = lerCfg(); if (!cfg) return;
      if (await iniciarIntensivo([selb], cfg)) { d.mudou = true; d.close(); }
    };
    d.addEventListener('close', () => { d.remove(); resolve(!!d.mudou); });
  });
}
