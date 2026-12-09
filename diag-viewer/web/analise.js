'use strict';
/*
  Módulo "Coletas": abre o .zip do diag-hardware.ps1 / diagnostico.ps1 (do computador ou do servidor) e mostra a análise
  no navegador: máquina, janelas de remoção, linha do tempo, tabelas, integridade e textos. O .zip nunca sai desta máquina.
  Estado da coleta aberta em `state`. Depende de comum.js e servidor.js; o relatório fica em relatorio.js.
*/

const state = {
  files: new Map(), zip: null, shaTxt: null, info: {},
  devices: [], boots: [], pnp: [], logons: [], events: [],
  windows: [], offsetMin: 0, coverage: null, anexos: [],
};

// ------------------------------------------------------------------ carregamento
function showErr(msg) { const e = $('#err'); e.textContent = msg; e.hidden = false; goHome(false); }
function goHome(reload = true) {
  $('#app').hidden = true; $('#home').hidden = false; $('#btnHome').hidden = true; $('#btnPrint').disabled = true;
  if (reload) loadServerList();
}

async function loadFiles(list) {
  $('#err').hidden = true;
  const files = [...list];
  if (!files.length) return;

  // Só o .sha256.txt com uma coleta já aberta: apenas confere
  if (files.every(f => /\.sha256\.txt$/i.test(f.name)) && state.files.size) {
    state.shaTxt = await files[0].text();
    renderIntegridade();
    switchTab('integridade');
    return;
  }

  const map = new Map();
  let zip = null, shaTxt = null;
  try {
    for (const f of files) {
      const lower = f.name.toLowerCase();
      if (lower.endsWith('.zip')) {
        const buf = await f.arrayBuffer();
        for (const [k, v] of await readZip(buf)) map.set(k, v);
        zip = { name: f.name, size: f.size, hash: await sha256Hex(new Uint8Array(buf)) };
      } else if (lower.endsWith('.sha256.txt')) {
        shaTxt = await f.text();
      } else {
        const parts = (f.webkitRelativePath || f.name).replace(/\\/g, '/').split('/');
        if (parts.length > 1) parts.shift();
        map.set(parts.join('/'), new Uint8Array(await f.arrayBuffer()));
      }
    }
    if (!map.size) throw new Error('Nenhum arquivo de coleta encontrado.');
    state.files = map; state.zip = zip; state.shaTxt = shaTxt; state.origin = { tipo: 'local' };
    if (!findFile('02_dispositivos.csv') && !findFile('06_saude.json')) throw new Error('Não encontrei 02_dispositivos.csv nem 06_saude.json. Isso é uma coleta do diag-hardware ou do diagnóstico?');
    build();
  } catch (e) {
    console.error(e);
    showErr(e.message || String(e));
  }
}

function findFile(name) {
  name = name.toLowerCase();
  for (const [k, v] of state.files) if (k.toLowerCase().split('/').pop() === name) return v;
  return null;
}
const readText = n => decodeText(findFile(n));
const readCSV = n => parseCSV(readText(n));

const TABS_REMOCAO = ['analise', 'linha', 'tabelas', 'relatorio'];
function build() {
  state.modo = findFile('02_dispositivos.csv') ? 'remocao' : 'diagnostico';
  // Maquina
  const info = {};
  for (const line of readText('01_maquina.txt').split(/\r?\n/)) {
    if (line.startsWith('---')) break;
    const m = line.match(/^([^:]+?)\s*:\s(.*)$/);
    if (m && !(m[1].trim() in info)) info[m[1].trim()] = m[2].trim();
  }
  state.info = info;

  state.devices = readCSV('02_dispositivos.csv').map(r => ({
    classe: r.Classe || '', nome: r.Nome || '(sem nome)', presente: /^true$/i.test(r.Presente),
    first: parseDate(r.PrimeiraInstalacao), arrival: parseDate(r.UltimaChegada),
    removal: parseDate(r.UltimaRemocao), id: r.InstanceId || '',
  }));
  const byId = new Map(state.devices.map(d => [d.id.toUpperCase(), d]));

  state.boots = readCSV('03_boots.csv').map(r => ({ t: parseDate(r.TimeCreated), id: +r.Id, desc: r.Descricao, det: r.Detalhe })).filter(x => x.t);
  state.pnp = readCSV('04_kernel_pnp.csv').map(r => {
    const dev = byId.get((r.Dispositivo || '').toUpperCase());
    return { t: parseDate(r.TimeCreated), id: +r.Id, evento: r.Evento, disp: r.Dispositivo, nome: dev ? dev.nome : '' };
  }).filter(x => x.t);
  state.saude = readSaudeFrom(state.files);
  state.logons = readCSV('05_logons.csv').map(r => ({ t: parseDate(r.Hora), user: r.Usuario, tipo: r.Tipo, origem: r.Origem })).filter(x => x.t);

  // Linha do tempo unificada
  const ev = [];
  for (const b of state.boots) {
    const tipo = b.id === 6005 ? 'boot' : (b.id === 6006 || b.id === 1074) ? 'desl' : 'falha';
    ev.push({ t: b.t, tipo, code: b.id, titulo: b.desc || `Evento ${b.id}`, det: b.det || '' });
  }
  for (const p of state.pnp)
    ev.push({ t: p.t, tipo: 'pnp', code: p.id, titulo: `PnP ${p.id} · ${p.evento || ''}`, det: p.nome ? `${p.nome} — ${p.disp}` : p.disp });
  for (const l of state.logons)
    ev.push({ t: l.t, tipo: 'logon', code: 4624, titulo: `Logon ${l.tipo || ''}`, det: `${l.user}${l.origem && l.origem !== '-' ? ' · origem ' + l.origem : ''}` });
  for (const d of state.devices) {
    if (!(d.classe === 'Display' || !d.presente)) continue;
    const tag = `${d.nome}${d.presente ? '' : ' (AUSENTE)'}`;
    if (d.first) ev.push({ t: d.first, tipo: 'disp', titulo: 'Primeira instalação do dispositivo', det: tag });
    if (d.arrival) ev.push({ t: d.arrival, tipo: 'disp', titulo: 'Última chegada do dispositivo', det: tag });
    if (d.removal) ev.push({ t: d.removal, tipo: 'disp', titulo: 'Remoção registrada', det: tag });
  }
  ev.sort((a, b) => a.t - b.t);
  state.events = ev;

  const logTimes = [...state.boots, ...state.pnp, ...state.logons].map(x => x.t).sort((a, b) => a - b);
  state.coverage = logTimes.length ? { from: logTimes[0], to: logTimes[logTimes.length - 1] } : null;

  computeWindows();

  $('#home').hidden = true;
  $('#app').hidden = false;
  const diag = state.modo === 'diagnostico';
  $('#btnPrint').disabled = diag;
  $('#btnHome').hidden = !srv.ok;
  document.querySelectorAll('#tabs button').forEach(b => { b.hidden = diag && TABS_REMOCAO.includes(b.dataset.tab); });
  switchTab(diag ? 'saude' : 'analise');
  renderAll();
  renderIntegridade();
  loadAnexos().then(renderRelatorio);
}

// ------------------------------------------------------------------ janela de remocao
function isRelevant(d) { return !d.presente && (d.classe === 'Display' || /^PCI\\/i.test(d.id)); }

function computeWindows() {
  const boots6005 = state.boots.filter(b => b.id === 6005).map(b => b.t);
  state.windows = state.devices.filter(isRelevant)
    .sort((a, b) => (a.classe === 'Display' ? 0 : 1) - (b.classe === 'Display' ? 0 : 1) || (b.arrival || 0) - (a.arrival || 0))
    .map((d, i) => {
      const last = d.arrival || d.first;
      const w = { idx: i, dev: d, last, start: last, end: null, shut: null, nextBoot: null, crash: null, before: [], after: [], substitutes: [], basis: '' };
      if (!last) return w;
      // O boot em que a placa "chegou" gera o 6005 alguns segundos/minutos depois; pula ele.
      w.nextBoot = boots6005.find(t => t - last > 3 * 60000) || null;
      w.end = w.nextBoot;
      if (d.removal && d.removal > last && (!w.end || d.removal < w.end)) w.end = d.removal;
      const inRange = t => t > last && (!w.end || t < w.end);
      const shuts = state.boots.filter(b => (b.id === 6006 || b.id === 1074) && inRange(b.t));
      w.shut = shuts.length ? shuts[shuts.length - 1] : null;
      if (w.shut) w.start = w.shut.t;
      w.crash = w.end ? state.boots.find(b => (b.id === 6008 || b.id === 41) && Math.abs(b.t - w.end) < 15 * 60000) || null : null;
      w.before = state.logons.filter(l => l.t >= last && (!w.end || l.t < w.end));
      w.after = w.end ? state.logons.filter(l => l.t >= w.end).slice(0, 5) : [];
      w.substitutes = state.devices.filter(o => o.presente && o.classe === 'Display' && o.first &&
        o.first >= new Date(last.getTime() - 5 * 60000) && (!w.end || o.first <= new Date(w.end.getTime() + 2 * 3600000)));
      w.basis = w.shut ? 'shutdown' : 'arrival';
      return w;
    });
}

// ------------------------------------------------------------------ render
function renderAll() {
  renderMachine();
  renderAnalise();
  renderLinha();
  renderTabelas();
  renderTextos();
  renderSaude();
  renderRelatorio();
}

function renderMachine() {
  const i = state.info;
  const ch = smbiosTxt(i['Intrusao no chassis'] || 'Não informado');
  const chCls = /viola[cç][aã]o|tentativa/i.test(ch) && !/sem viola/i.test(ch) ? 'bad' : /sem viola/i.test(ch) ? 'ok' : '';
  const patr = (i['Patrimonio'] || '—') + (i['Origem patrimonio'] === 'informado manualmente' ? ' (informado manualmente)' : '');
  $('#machine').innerHTML = `
    <div>
      <div class="m-title">${esc(i['Computador'] || 'Computador ?')}</div>
      <div class="m-sub">Patrimônio <b>${esc(patr)}</b> · Serial BIOS <b>${esc(i['Serial (BIOS)'] || '—')}</b> · ${esc(i['Fabricante / Modelo'] || '')}</div>
      <div class="m-sub">Coleta em <b>${esc(i['Hora da coleta'] || '—')}</b> por ${esc(i['Coletado por'] || '—')} · Fuso ${esc(i['Fuso horario'] || '—')}</div>
      <div class="m-sub">SO instalado em ${esc(i['Instalacao do SO'] || '—')} · Intrusão no chassis: <span class="badge ${chCls}">${esc(ch)}</span></div>
    </div>
    ${state.modo === 'diagnostico' ? `<div class="m-dvr"><span class="badge">Diagnóstico de manutenção</span>
      ${state.origin && state.origin.tipo === 'servidor' ? '<button class="btn small" id="btnLaudo" style="margin-top:10px">Criar laudo de manutenção</button>' : '<small>Abra pelo servidor para criar um laudo.</small>'}</div>` : `<div class="m-dvr">
      <label>Diferença do DVR (minutos)
        <input id="dvrOff" type="number" step="1" value="${state.offsetMin}">
      </label>
      <small>Positivo se o DVR está adiantado em relação ao PC.</small>
      <div class="print-only">Diferença DVR aplicada: ${state.offsetMin} min</div>
      ${state.origin && state.origin.tipo === 'servidor' ? '<button class="btn small" id="btnLaudo" style="margin-top:10px">Criar laudo de manutenção</button>' : ''}
    </div>`}`;
  if ($('#btnLaudo')) $('#btnLaudo').addEventListener('click', () => novoLaudoDaColeta());
  if ($('#dvrOff')) $('#dvrOff').addEventListener('change', e => {
    state.offsetMin = parseInt(e.target.value, 10) || 0;
    renderAll();
  });
}

function renderAnalise() {
  const removed = state.devices.filter(d => !d.presente);
  const gpusRemoved = removed.filter(d => d.classe === 'Display');
  const del420 = state.pnp.filter(p => p.id === 420);
  const cov = state.coverage;
  let h = `
  <div class="stats">
    ${statHtml(state.devices.length, 'dispositivos listados', 'chip', '')}
    ${statHtml(removed.length, 'não presentes', 'alerta', removed.length ? 'bad' : '')}
    ${statHtml(gpusRemoved.length, 'placas de vídeo ausentes', 'monitor', gpusRemoved.length ? 'bad' : '')}
    ${statHtml(state.boots.filter(b => b.id === 6005).length, 'boots no período', 'raio', '')}
    ${statHtml(del420.length, 'dispositivos excluídos (420)', 'chip', del420.length ? 'bad' : '')}
  </div>
  <div class="note info">Os logs desta coleta cobrem de <b>${fmt(cov && cov.from)}</b> até <b>${fmt(cov && cov.to)}</b>.
  As datas dos dispositivos vêm do registro e não dependem desse período.</div>`;

  if (!state.windows.length) {
    h += `<div class="panel"><h2>Nenhuma placa de vídeo ou dispositivo PCI ausente</h2>
      <p>Se uma GPU foi removida e não aparece aqui, o histórico pode não estar mais disponível (por exemplo, após reinstalação do Windows, limpeza de dispositivos ou reinstalação de drivers durante manutenção).</p>
      <p>Confira a data de instalação do SO acima e os eventos 420 abaixo.</p></div>`;
  }

  for (const w of state.windows) h += windowCard(w);

  if (del420.length) {
    h += `<div class="panel"><h2>Dispositivos excluídos (evento 420)</h2>
      <p class="muted">Registra que o dispositivo foi desinstalado no Windows. Isso acontece em manutenções comuns (troca ou reinstalação de driver, limpeza de dispositivos antigos) e ajuda a explicar ausências no histórico.</p>
      ${simpleTable(['Data', 'Dispositivo'], del420.map(p => [fmt(p.t) + dvrTxt(p.t), esc(p.nome ? p.nome + ' — ' : '') + `<span class="mono">${esc(p.disp)}</span>`]), true)}</div>`;
  }

  const others = removed.filter(d => !isRelevant(d));
  if (others.length) {
    h += `<div class="panel"><h2>Outros dispositivos ausentes (${others.length})</h2>
      <p class="muted">Normalmente pendrives, periféricos USB e monitores desconectados. Em geral não são relevantes para este diagnóstico.</p>
      ${simpleTable(['Classe', 'Nome', 'Última chegada', 'Remoção'], others.map(d => [esc(d.classe), esc(d.nome), fmt(d.arrival), fmt(d.removal)]), true)}</div>`;
  }
  $('#tab-analise').innerHTML = h;
  $('#tab-analise').querySelectorAll('[data-win]').forEach(b =>
    b.addEventListener('click', () => { focusWindow(+b.dataset.win); }));
}

function windowCard(w) {
  const d = w.dev;
  let body;
  if (!w.last) {
    body = `<div class="note">O registro não tem data de chegada nem de instalação desta placa. Use a linha do tempo dos boots para estimar.</div>`;
  } else {
    const endTxt = w.end ? fmt(w.end) + dvrTxt(w.end) : 'sem boot posterior nos logs (limite: hora da coleta)';
    const how = w.basis === 'shutdown'
      ? `Último desligamento registrado com a placa: <b>${fmt(w.start)}</b>${dvrTxt(w.start)}`
      : `Sem desligamento normal registrado depois da última chegada. Janela contada a partir da última chegada.`;
    body = `
      <div class="window">
        <div class="big">Removida entre ${fmt(w.start)} e ${w.end ? fmt(w.end) : '—'}</div>
        ${state.offsetMin ? `<div class="dvr">No relógio do DVR: ${fmt(toDvr(w.start))} → ${w.end ? fmt(toDvr(w.end)) : '—'}</div>` : ''}
        <div class="dvr">Duração da janela: ${w.end ? dur(w.end - w.start) : '—'}</div>
      </div>
      <div class="kv">
        <div>Última vez vista pelo Windows</div><div>${fmt(w.last)}${dvrTxt(w.last)}</div>
        <div>Desligamento</div><div>${how}${w.shut && w.shut.det ? `<br><small>${esc(w.shut.det)}</small>` : ''}</div>
        <div>Primeiro boot sem a placa</div><div>${endTxt}</div>
        <div>Remoção registrada (registro)</div><div>${d.removal ? fmt(d.removal) + dvrTxt(d.removal) : 'não preenchida'}</div>
        <div>Primeira instalação</div><div>${fmt(d.first)}</div>
        ${w.crash ? `<div>Desligamento anormal</div><div><span class="badge warn">${esc(w.crash.desc || 'Evento ' + w.crash.id)}</span> ${fmt(w.crash.t)} — o Windows não registrou um desligamento normal (ex.: queda de energia, botão de desligar pressionado ou travamento)</div>` : ''}
        ${w.substitutes.length ? `<div>Vídeo que assumiu</div><div>${w.substitutes.map(s => `${esc(s.nome)} <small>(1ª instalação ${fmt(s.first)})</small>`).join('<br>')}</div>` : ''}
      </div>
      <h3>Logons com a placa ainda instalada (sessão antes da remoção)</h3>
      ${w.before.length ? simpleTable(['Hora', 'Usuário', 'Tipo'], w.before.slice(-10).map(l => [fmt(l.t) + dvrTxt(l.t), esc(l.user), esc(l.tipo)]), true) : '<p class="muted">Nenhum logon registrado nesse intervalo (ou log de Segurança já sobrescrito).</p>'}
      <h3>Primeiros logons depois da remoção</h3>
      ${w.after.length ? simpleTable(['Hora', 'Usuário', 'Tipo'], w.after.map(l => [fmt(l.t) + dvrTxt(l.t), esc(l.user), esc(l.tipo)]), true) : '<p class="muted">Nenhum.</p>'}`;
    if (state.coverage && w.last < state.coverage.from)
      body += `<div class="note">A última chegada é anterior ao início dos logs desta coleta. Boots e logons dessa época já foram sobrescritos; a janela pode estar incompleta.</div>`;
  }
  return `<div class="panel card">
    <div class="head">
      <div><span class="badge bad">AUSENTE</span> <span class="badge">${esc(d.classe || 'sem classe')}</span>
      <div class="name">${esc(d.nome)}</div><div class="mono muted">${esc(d.id)}</div></div>
      ${w.last ? `<button class="btn small ghost noprint" data-win="${w.idx}">Ver na linha do tempo</button>` : ''}
    </div>${body}</div>`;
}

function simpleTable(head, rows, timeFirst) {
  return `<div class="tablewrap"><table><thead><tr>${head.map(x => `<th class="nosort">${esc(x)}</th>`).join('')}</tr></thead>
    <tbody>${rows.map(r => `<tr>${r.map((c, i) => `<td class="${timeFirst && i === 0 ? 't' : ''}">${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
}

// ------------------------------------------------------------------ linha do tempo
const TIPOS = {
  boot: { label: 'Boot', color: 'var(--c-boot)' },
  desl: { label: 'Desligamento', color: 'var(--c-desl)' },
  falha: { label: 'Desligamento anormal', color: 'var(--c-falha)' },
  pnp: { label: 'Kernel-PnP', color: 'var(--c-pnp)' },
  logon: { label: 'Logon', color: 'var(--c-logon)' },
  disp: { label: 'Datas do dispositivo', color: 'var(--c-disp)' },
};
const tl = { tipos: new Set(['boot', 'desl', 'falha', 'pnp', 'logon', 'disp']), from: null, to: null, q: '', win: null, onlyPci: true };

function focusWindow(idx) {
  const w = state.windows[idx];
  if (!w || !w.last) return;
  tl.win = w;
  tl.from = new Date(w.last.getTime() - 2 * 3600000);
  tl.to = new Date((w.end || state.coverage?.to || w.last).getTime() + 2 * 3600000);
  renderLinha();
  switchTab('linha');
}

function renderLinha() {
  const el = $('#tab-linha');
  el.innerHTML = `
    <div class="panel">
      <div class="chart" id="chart"></div>
      <div class="filters" style="margin-top:10px">
        ${Object.entries(TIPOS).map(([k, v]) => `<label><input type="checkbox" data-tipo="${k}" ${tl.tipos.has(k) ? 'checked' : ''}><span class="dot" style="background:${v.color}"></span>${v.label}</label>`).join('')}
      </div>
      <div class="filters">
        <label>De <input type="datetime-local" id="tlFrom" value="${toLocalInput(tl.from)}"></label>
        <label>Até <input type="datetime-local" id="tlTo" value="${toLocalInput(tl.to)}"></label>
        <label>Janela <select id="tlWin"><option value="">—</option>${state.windows.filter(w => w.last).map(w => `<option value="${w.idx}" ${tl.win === w ? 'selected' : ''}>${esc(w.dev.nome)}</option>`).join('')}</select></label>
        <label>Buscar <input type="search" id="tlQ" value="${esc(tl.q)}" placeholder="usuário, dispositivo..."></label>
        <label title="Esconde eventos PnP de USB, software e afins"><input type="checkbox" id="tlPci" ${tl.onlyPci ? 'checked' : ''}> PnP só PCI/vídeo</label>
        <button class="btn small ghost" id="tlClear">Limpar filtros</button>
      </div>
      <div id="tlCount" class="muted"></div>
    </div>
    <div class="tablewrap" id="tlTable"></div>`;

  el.querySelectorAll('[data-tipo]').forEach(c => c.addEventListener('change', () => {
    c.checked ? tl.tipos.add(c.dataset.tipo) : tl.tipos.delete(c.dataset.tipo); drawTimeline();
  }));
  const parseInput = v => v ? new Date(v) : null;
  $('#tlFrom').addEventListener('change', e => { tl.from = parseInput(e.target.value); drawTimeline(); });
  $('#tlTo').addEventListener('change', e => { tl.to = parseInput(e.target.value); drawTimeline(); });
  $('#tlQ').addEventListener('input', e => { tl.q = e.target.value; drawTimeline(); });
  $('#tlPci').addEventListener('change', e => { tl.onlyPci = e.target.checked; drawTimeline(); });
  $('#tlWin').addEventListener('change', e => {
    if (e.target.value === '') { tl.win = null; drawTimeline(); } else focusWindow(+e.target.value);
  });
  $('#tlClear').addEventListener('click', () => {
    tl.from = tl.to = tl.win = null; tl.q = ''; tl.onlyPci = true;
    Object.keys(TIPOS).forEach(k => tl.tipos.add(k));
    renderLinha();
  });
  drawTimeline();
}

function filteredEvents() {
  const q = tl.q.trim().toLowerCase();
  return state.events.filter(e =>
    tl.tipos.has(e.tipo) &&
    (!tl.from || e.t >= tl.from) && (!tl.to || e.t <= tl.to) &&
    (!tl.onlyPci || e.tipo !== 'pnp' || /PCI\\|DISPLAY/i.test(e.det)) &&
    (!q || (e.titulo + ' ' + e.det).toLowerCase().includes(q)));
}

function drawTimeline() {
  const evs = filteredEvents();
  const inWin = e => tl.win && tl.win.last && e.t >= tl.win.start && (!tl.win.end || e.t <= tl.win.end);
  const showDvr = !!state.offsetMin;
  $('#tlCount').textContent = `${evs.length} eventos${evs.length > 3000 ? ' (mostrando os 3000 primeiros)' : ''}`;
  $('#tlTable').innerHTML = `<table><thead><tr><th class="nosort">Data/hora PC</th>${showDvr ? '<th class="nosort">Hora DVR</th>' : ''}<th class="nosort">Tipo</th><th class="nosort">Evento</th><th class="nosort">Detalhe</th></tr></thead><tbody>
    ${evs.slice(0, 3000).map(e => `<tr class="${inWin(e) ? 'inwin' : ''}"><td class="t">${fmt(e.t)}</td>${showDvr ? `<td class="t">${fmt(toDvr(e.t))}</td>` : ''}
      <td><span class="dot" style="background:${TIPOS[e.tipo].color}"></span> ${TIPOS[e.tipo].label}</td><td>${esc(e.titulo)}</td><td class="${e.tipo === 'pnp' ? 'id' : ''}">${esc(e.det)}</td></tr>`).join('')}
    </tbody></table>`;
  drawChart(evs);
}

function drawChart(evs) {
  const box = $('#chart');
  if (!box) return;
  const W = Math.max(320, box.clientWidth || 900), lanes = Object.keys(TIPOS), laneH = 22, top = 8, left = 150, right = 12;
  const H = top + lanes.length * laneH + 26;
  if (!evs.length) { box.innerHTML = '<p class="muted">Nenhum evento com esses filtros.</p>'; return; }
  let t0 = (tl.from || evs[0].t).getTime(), t1 = (tl.to || evs[evs.length - 1].t).getTime();
  if (t1 - t0 < 60000) { t0 -= 1800000; t1 += 1800000; }
  const x = t => left + ((t - t0) / (t1 - t0)) * (W - left - right);
  let s = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Linha do tempo de eventos">`;
  for (const w of state.windows) {
    if (!w.last) continue;
    const a = Math.max(t0, w.start.getTime()), b = Math.min(t1, (w.end || new Date(t1)).getTime());
    if (b > a) s += `<rect x="${x(a)}" y="${top - 4}" width="${Math.max(2, x(b) - x(a))}" height="${lanes.length * laneH + 4}" fill="var(--win)"><title>Janela de remoção: ${esc(w.dev.nome)}</title></rect>`;
  }
  lanes.forEach((k, i) => {
    const y = top + i * laneH + laneH / 2;
    s += `<text x="0" y="${y + 4}">${TIPOS[k].label}</text><line x1="${left}" x2="${W - right}" y1="${y}" y2="${y}" stroke="var(--line)"/>`;
  });
  for (const e of evs.slice(0, 5000)) {
    const y = top + lanes.indexOf(e.tipo) * laneH + laneH / 2;
    s += `<circle cx="${x(e.t.getTime()).toFixed(1)}" cy="${y}" r="3.5" fill="${TIPOS[e.tipo].color}" fill-opacity=".8"><title>${esc(fmt(e.t) + ' — ' + e.titulo + (e.det ? ' — ' + e.det : ''))}</title></circle>`;
  }
  const ticks = Math.min(8, Math.max(2, Math.floor((W - left) / 110)));
  const span = t1 - t0;
  for (let i = 0; i <= ticks; i++) {
    const t = new Date(t0 + span * i / ticks);
    const label = span < 2 * 86400000 ? `${fmtDay(t)} ${pad(t.getHours())}:${pad(t.getMinutes())}` : `${fmtDay(t)}/${String(t.getFullYear()).slice(2)}`;
    s += `<text x="${x(t.getTime())}" y="${H - 6}" text-anchor="${i === 0 ? 'start' : i === ticks ? 'end' : 'middle'}">${label}</text>`;
  }
  box.innerHTML = s + '</svg>';
}
window.addEventListener('resize', () => { if (!$('#app').hidden && $('#tab-linha').classList.contains('on')) drawChart(filteredEvents()); });

// ------------------------------------------------------------------ tabelas
const TABLES = {
  dispositivos: {
    label: 'Dispositivos', rows: () => state.devices,
    cols: [['classe', 'Classe'], ['nome', 'Nome'], ['presente', 'Presente', v => v ? '<span class="badge ok">Sim</span>' : '<span class="badge bad">Não</span>'],
      ['first', 'Primeira instalação', fmt], ['arrival', 'Última chegada', fmt], ['removal', 'Última remoção', fmt], ['id', 'InstanceId', null, 'id']],
  },
  boots: { label: 'Boots e desligamentos', rows: () => state.boots, cols: [['t', 'Data/hora', fmt, 't'], ['id', 'Evento'], ['desc', 'Descrição'], ['det', 'Detalhe']] },
  pnp: { label: 'Kernel-PnP', rows: () => state.pnp, cols: [['t', 'Data/hora', fmt, 't'], ['id', 'Evento'], ['evento', 'Tipo'], ['nome', 'Nome'], ['disp', 'Dispositivo', null, 'id']] },
  logons: { label: 'Logons', rows: () => state.logons, cols: [['t', 'Data/hora', fmt, 't'], ['user', 'Usuário'], ['tipo', 'Tipo'], ['origem', 'Origem']] },
};
const tb = { name: 'dispositivos', q: '', sort: null, dir: 1, onlyAbsent: false };

function renderTabelas() {
  $('#tab-tabelas').innerHTML = `
    <div class="filters">
      <label>Tabela <select id="tbName">${Object.entries(TABLES).map(([k, v]) => `<option value="${k}" ${tb.name === k ? 'selected' : ''}>${v.label} (${v.rows().length})</option>`).join('')}</select></label>
      <label>Buscar <input type="search" id="tbQ" value="${esc(tb.q)}"></label>
      <label id="tbAbsWrap"><input type="checkbox" id="tbAbs" ${tb.onlyAbsent ? 'checked' : ''}> só ausentes</label>
      <span class="muted" id="tbCount"></span>
    </div>
    <div class="tablewrap" id="tbTable"></div>`;
  $('#tbName').addEventListener('change', e => { tb.name = e.target.value; tb.sort = null; drawTable(); });
  $('#tbQ').addEventListener('input', e => { tb.q = e.target.value; drawTable(); });
  $('#tbAbs').addEventListener('change', e => { tb.onlyAbsent = e.target.checked; drawTable(); });
  drawTable();
}

function drawTable() {
  const def = TABLES[tb.name];
  $('#tbAbsWrap').style.display = tb.name === 'dispositivos' ? '' : 'none';
  const q = tb.q.trim().toLowerCase();
  let rows = def.rows().filter(r =>
    (!tb.onlyAbsent || tb.name !== 'dispositivos' || !r.presente) &&
    (!q || def.cols.some(([k, , f]) => String(f && r[k] instanceof Date ? f(r[k]) : r[k] ?? '').toLowerCase().includes(q))));
  if (tb.sort) {
    const k = tb.sort;
    rows = [...rows].sort((a, b) => {
      const va = a[k], vb = b[k];
      if (va == null || va === '') return 1;
      if (vb == null || vb === '') return -1;
      return (va > vb ? 1 : va < vb ? -1 : 0) * tb.dir;
    });
  }
  $('#tbCount').textContent = `${rows.length} linhas`;
  $('#tbTable').innerHTML = `<table data-sem-ordem><thead><tr>${def.cols.map(([k, l]) => `<th data-k="${k}">${esc(l)}${tb.sort === k ? (tb.dir > 0 ? ' ▲' : ' ▼') : ''}</th>`).join('')}</tr></thead>
    <tbody>${rows.slice(0, 5000).map(r => `<tr class="${tb.name === 'dispositivos' && !r.presente ? 'inwin' : ''}">${def.cols.map(([k, , f, cls]) => `<td class="${cls || ''}">${f ? f(r[k]) : esc(r[k])}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
  $('#tbTable').querySelectorAll('th[data-k]').forEach(th => th.addEventListener('click', () => {
    if (tb.sort === th.dataset.k) tb.dir = -tb.dir; else { tb.sort = th.dataset.k; tb.dir = 1; }
    drawTable();
  }));
}

// ------------------------------------------------------------------ integridade
async function renderIntegridade() {
  const el = $('#tab-integridade');
  el.innerHTML = '<div class="panel">Calculando hashes...</div>';
  const list = readCSV('hashes_sha256.csv');
  const norm = s => s.replace(/\\/g, '/').toLowerCase();
  const keys = [...state.files.keys()];
  const results = [];
  for (const r of list) {
    const want = norm(r.Arquivo || '');
    const key = keys.find(k => norm(k) === want || norm(k).endsWith('/' + want));
    if (!key) { results.push({ arq: r.Arquivo, exp: r.Hash, got: null, st: 'falta' }); continue; }
    const got = await sha256Hex(state.files.get(key));
    results.push({ arq: r.Arquivo, exp: r.Hash, got, st: got === String(r.Hash).toUpperCase() ? 'ok' : 'diff' });
  }
  const listed = new Set(list.map(r => norm(r.Arquivo || '')));
  const extra = keys.filter(k => !/hashes_sha256\.csv$/i.test(k) && ![...listed].some(l => norm(k) === l || norm(k).endsWith('/' + l)));

  const ok = results.filter(r => r.st === 'ok').length;
  const bad = results.length - ok;
  const shaM = (state.shaTxt || '').match(/[A-Fa-f0-9]{64}/);
  const srvMeta = state.origin && state.origin.tipo === 'servidor' ? state.origin.meta : null;
  state.integ = { results, extra, ok, bad, shaTxt: shaM ? shaM[0].toUpperCase() : null, srvMeta };
  let zipBlock = '';
  if (state.zip) {
    const m = (state.shaTxt || '').match(/[A-Fa-f0-9]{64}/);
    const exp = m ? m[0].toUpperCase() : null;
    zipBlock = `<h3>Pacote .zip</h3>
      <div class="kv"><div>Arquivo</div><div>${esc(state.zip.name)} (${(state.zip.size / 1048576).toFixed(2)} MB)</div>
      <div>SHA256 calculado</div><div class="mono">${state.zip.hash}</div>
      <div>SHA256 do .sha256.txt</div><div>${exp ? `<span class="mono">${exp}</span> ${exp === state.zip.hash ? '<span class="badge ok">confere</span>' : '<span class="badge bad">NÃO confere</span>'}` : '<span class="muted">não carregado (arraste o .zip.sha256.txt para conferir)</span>'}</div>
      ${srvMeta ? `<div>SHA256 registrado no recebimento</div><div><span class="mono">${esc(srvMeta.sha256)}</span> ${srvMeta.sha256 === state.zip.hash ? '<span class="badge ok">confere</span>' : '<span class="badge bad">NÃO confere</span>'}</div>
      <div>Recebido pelo servidor</div><div>${fmt(new Date(srvMeta.recebidoEm))} · de ${esc(srvMeta.ip)} · enviado por ${esc(srvMeta.usuario || '—')}${srvMeta.hashConferido ? ' · <span class="badge ok">hash conferido na chegada</span>' : ''}</div>` : ''}
      <div class="noprint">Conferir com hash anotado</div><div class="noprint"><input id="hashCheck" class="mono" style="width:100%;max-width:560px" placeholder="cole aqui o SHA256 anotado no memorando"> <span id="hashRes"></span></div></div>`;
  } else {
    zipBlock = `<div class="note">Coleta aberta como pasta. O hash do .zip só pode ser conferido abrindo o .zip.</div>`;
  }

  el.innerHTML = `<div class="panel">
    <h2>Integridade da coleta</h2>
    <p>${!results.length ? '<span class="badge warn">hashes_sha256.csv não encontrado</span>' :
      bad ? `<span class="badge bad">${bad} arquivo(s) com problema</span>` : `<span class="badge ok">Todos os ${ok} arquivos conferem</span>`}
      ${extra.length ? ` <span class="badge warn">${extra.length} arquivo(s) fora da lista de hashes</span>` : ''}</p>
    ${zipBlock}
    <h3>Arquivos</h3>
    ${simpleTable(['Arquivo', 'Situação', 'SHA256'], [
      ...results.map(r => [esc(r.arq), r.st === 'ok' ? '<span class="badge ok">confere</span>' : r.st === 'falta' ? '<span class="badge bad">ausente</span>' : '<span class="badge bad">ALTERADO</span>', `<span class="mono">${esc(r.got || r.exp)}</span>`]),
      ...extra.map(k => [esc(k), '<span class="badge warn">não listado</span>', '']),
    ])}
  </div>`;
  const hc = $('#hashCheck');
  if (hc) hc.addEventListener('input', () => {
    const v = hc.value.replace(/\s/g, '').toUpperCase();
    $('#hashRes').innerHTML = !v ? '' : v === state.zip.hash ? '<span class="badge ok">confere</span>' : '<span class="badge bad">não confere</span>';
  });
  renderRelatorio();
}

// ------------------------------------------------------------------ textos
function renderTextos() {
  const names = [...state.files.keys()].filter(k => /\.(txt|log)$/i.test(k)).sort();
  $('#tab-textos').innerHTML = `<div class="filters"><label>Arquivo <select id="txSel">${names.map(n => `<option>${esc(n)}</option>`).join('')}</select></label></div><pre class="raw" id="txPre"></pre>`;
  const show = () => { $('#txPre').textContent = decodeText(state.files.get($('#txSel').value)); };
  $('#txSel').addEventListener('change', show);
  if (names.length) {
    const i = names.findIndex(n => /00_RESUMO/i.test(n));
    if (i >= 0) $('#txSel').selectedIndex = i;
    show();
  }
}

// ------------------------------------------------------------------ abas, arquivos, impressao
function switchTab(name) {
  document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === name));
  document.querySelectorAll('.tab').forEach(t => t.classList.toggle('on', t.id === 'tab-' + name));
  if (name === 'linha') drawChart(filteredEvents());
  if (name === 'relatorio') renderRelatorio();
}
$('#tabs').addEventListener('click', e => { const b = e.target.closest('button'); if (b) switchTab(b.dataset.tab); });

$('#inZip').addEventListener('change', e => { loadFiles(e.target.files); e.target.value = ''; });
$('#inDir').addEventListener('change', e => { loadFiles(e.target.files); e.target.value = ''; });
$('#btnPrint').addEventListener('click', () => { switchTab('relatorio'); askPrint(); });
$('#btnHome').addEventListener('click', () => goHome());
window.addEventListener('beforeprint', () => { if (state.modo !== 'diagnostico' && !$('#mod-coletas').hidden && !$('#app').hidden && !$('#tab-relatorio').classList.contains('on')) switchTab('relatorio'); });

let dragDepth = 0;
window.addEventListener('dragenter', e => { e.preventDefault(); dragDepth++; $('#dropOverlay').hidden = false; });
window.addEventListener('dragleave', e => { e.preventDefault(); if (--dragDepth <= 0) { dragDepth = 0; $('#dropOverlay').hidden = true; } });
window.addEventListener('dragover', e => e.preventDefault());
window.addEventListener('drop', e => {
  e.preventDefault(); dragDepth = 0; $('#dropOverlay').hidden = true;
  // na tela de importação de recebimentos, as imagens vão para lá
  if (e.dataTransfer.files.length && typeof recebSoltar === 'function' && recebSoltar(e.dataTransfer.files)) return;
  if (e.dataTransfer.files.length) { if (typeof showModule === 'function') { history.replaceState(null, '', location.pathname + '#coletas'); showModule('coletas'); } loadFiles(e.dataTransfer.files); }
});

// Cancelar/Fechar/Depois/Voltar dentro de um formulário nunca exige os campos obrigatórios (senão o navegador
// valida antes de fechar o diálogo)
document.addEventListener('click', e => {
  const b = e.target.closest && e.target.closest('button');
  if (b && b.form && b.type === 'submit' && (b.value === 'x' || /^(cancelar|fechar|depois|voltar|agora não)$/i.test(b.textContent.trim()))) b.formNoValidate = true;
}, true);

async function loadServerList() {
  const box = $('#server');
  if (typeof atualizarMonitor === 'function') atualizarMonitor(); // situação das impressoras (tela inicial)
  if (typeof carregarTextosReceb === 'function') carregarTextosReceb(); // nome do módulo personalizado no menu
  if (location.protocol === 'file:') return;
  try {
    const ri = await api('api/info');
    if (!ri.ok) return;
    srv.info = await ri.json();
    srv.ok = true;
  } catch { return; }
  box.hidden = false;
  const r = await api('api/coletas');
  if (r.status === 401) {
    box.innerHTML = `<h2>Coletas recebidas pelo servidor</h2>
      <p>Este servidor exige o token de leitura.</p>
      ${campoTokenHtml('rtok', !!srv.token)}`;
    ligarCampoToken('rtok', loadServerList);
    return;
  }
  srv.list = r.ok ? await r.json() : [];
  drawServerList();
}

function drawServerList() {
  const q = srv.q.trim().toLowerCase();
  const rows = srv.list.filter(m => !q || [m.computador, m.patrimonio, m.usuario, m.arquivo, m.ip, m.tipo === 'diagnostico' ? 'diagnóstico' : 'remoção'].join(' ').toLowerCase().includes(q));
  const box = $('#server');
  box.innerHTML = `<div class="head-row"><h2>Coletas recebidas pelo servidor</h2>
      <div class="filters" style="margin:0"><input type="search" id="srvQ" placeholder="computador, patrimônio, usuário..." value="${esc(srv.q)}">
      <button class="btn small ghost" id="srvRe">Atualizar</button></div></div>
    ${!srv.info.envioAtivo ? '<div class="note">Recebimento desativado: defina UPLOAD_TOKEN no servidor.</div>' : ''}
    ${!srv.list.length ? vazioHtml('arquivo', 'Nenhuma coleta recebida ainda', 'Baixe os scripts em <a href="download/">Downloads</a>; com o diag-servidor.cfg, o envio já vem ativado.') :
      `<div class="tablewrap" style="max-height:50vh"><table><thead><tr>
        <th class="nosort">Recebida em</th><th class="nosort">Tipo</th><th class="nosort">Computador</th><th class="nosort">Patrimônio</th><th class="nosort">Enviada por</th><th class="nosort">Tamanho</th><th class="nosort">SHA256</th><th class="nosort"></th></tr></thead>
      <tbody>${rows.map(m => `<tr>
        <td class="t">${fmt(new Date(m.recebidoEm))}</td><td>${m.tipo === 'diagnostico' ? '<span class="badge ok">Diagnóstico</span>' : '<span class="badge">Remoção</span>'}</td><td><b>${esc(m.computador)}</b></td><td>${esc(m.patrimonio)}</td>
        <td>${esc(m.usuario)}<br><small>${esc(m.ip)}</small></td><td>${(m.tamanho / 1048576).toFixed(2)} MB</td>
        <td class="id" title="${esc(m.sha256)}">${esc(m.sha256.slice(0, 16))}…</td>
        <td style="white-space:nowrap"><button class="btn small" data-open="${esc(m.id)}">Abrir</button>
          <a class="btn small ghost" href="api/coletas/${encodeURIComponent(m.id)}/zip${srv.token ? '?token=' + encodeURIComponent(srv.token) : ''}">Baixar</a></td></tr>`).join('')}
      </tbody></table></div>`}`;
  const qi = $('#srvQ');
  qi.addEventListener('input', () => { srv.q = qi.value; drawServerList(); const n = $('#srvQ'); n.focus(); n.setSelectionRange(n.value.length, n.value.length); });
  $('#srvRe').addEventListener('click', loadServerList);
  box.querySelectorAll('[data-open]').forEach(b => b.addEventListener('click', () => openFromServer(b.dataset.open, b)));
}

async function openFromServer(id, btn) {
  const meta = srv.list.find(m => m.id === id);
  $('#err').hidden = true;
  if (btn) { btn.disabled = true; btn.textContent = 'Abrindo...'; }
  try {
    const r = await api(`api/coletas/${encodeURIComponent(id)}/zip`);
    if (!r.ok) throw new Error(`Servidor respondeu ${r.status}.`);
    const buf = await r.arrayBuffer();
    const map = new Map(await readZip(buf));
    state.files = map;
    state.zip = { name: meta.arquivo, size: buf.byteLength, hash: await sha256Hex(new Uint8Array(buf)) };
    state.shaTxt = null;
    state.origin = { tipo: 'servidor', meta };
    if (!findFile('02_dispositivos.csv') && !findFile('06_saude.json')) throw new Error('O .zip não contém dados de coleta (02_dispositivos.csv ou 06_saude.json).');
    build();
  } catch (e) {
    console.error(e); showErr(e.message || String(e));
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Abrir'; }
  }
}
