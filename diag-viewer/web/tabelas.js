// Ordenar e filtrar em qualquer lista da Central.
// Toda tabela de lista (dentro de .tablewrap, sem campos de edição) ganha
// cabeçalhos clicáveis: 1º clique ordena crescente, 2º decrescente, 3º volta
// à ordem original. A escolha fica salva por lista (localStorage).
// Acima de cada lista, barra "Organizar por" com as colunas e IP (mesmo quando o IP
// aparece junto do nome/SELB), inverter, faixa de IP (192.168.X.x) e, nas listas
// grandes sem busca própria, "Filtrar nesta lista".
// Para ficar de fora: <table data-sem-ordem> (listas com ordenação própria).
(() => {
  const CHAVE = 'diagTabOrdem';
  let salvos = {};
  try { salvos = JSON.parse(localStorage.getItem(CHAVE) || '{}') || {}; } catch { salvos = {}; }
  const filtros = {};                     // texto do filtro por lista (só nesta sessão)
  let ocupado = false;                    // evita reagir às próprias mudanças

  const guardar = () => { try { localStorage.setItem(CHAVE, JSON.stringify(salvos)); } catch {} };
  const sem = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const vazio = s => !s || /^[—–\-·…]*$/.test(s) || /^(nenhum|nenhuma|sem )/i.test(s);

  function cabecalhos(t) {
    const tr = t.tHead && t.tHead.rows[t.tHead.rows.length - 1];
    return tr ? [...tr.cells] : [];
  }
  function chaveDe(t) {
    const mod = t.closest('[id^="mod-"]');
    const rota = (location.hash.replace(/^#/, '').split('/')[0]) || 'inicio';
    return (mod ? mod.id : '') + '|' + rota + '|' + (t.id || cabecalhos(t).map(th => th.textContent.trim()).join(','));
  }
  function serve(t) {
    if (t.dataset.ordenavel || t.hasAttribute('data-sem-ordem')) return false;
    if (!t.closest('main') || !t.closest('.tablewrap')) return false;
    if (t.matches('.r-kv,.r-meta,.r-table,.cod-tab')) return false;
    if (!t.tHead || !t.tBodies[0] || cabecalhos(t).length < 2) return false;
    if (t.tBodies[0].querySelector('input:not([type=checkbox]),select,textarea')) return false;   // tabela de edição
    return true;
  }
  function linhas(t) { return [...t.tBodies[0].rows]; }
  // Linhas de detalhe/grupo (uma célula ocupando tudo) impedem ordenar sem bagunçar.
  function temGrupos(t) {
    const rs = linhas(t);
    return rs.length > 1 && rs.some(r => r.cells.length === 1 && r.cells[0].colSpan > 1);
  }

  // Valor comparável: IP, data dd/mm/aaaa [hh:mm], número (1.234,5 / 12 GB / 80%), texto.
  function valor(td) {
    if (!td) return null;
    const bruto = (td.dataset.v != null ? td.dataset.v : td.textContent).trim().replace(/\s+/g, ' ');
    if (vazio(bruto)) return null;
    let m = bruto.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\b/);
    if (m) return { n: ((+m[1] * 256 + +m[2]) * 256 + +m[3]) * 256 + +m[4] };
    m = bruto.match(/^(\d{2})\/(\d{2})\/(\d{4})(?:[ ,às]+(\d{2}):(\d{2})(?::(\d{2}))?)?/);
    if (m) return { n: Date.UTC(+m[3], m[2] - 1, +m[1], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0)) };
    m = bruto.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/);
    if (m) return { n: Date.UTC(+m[1], m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0)) };
    // Duração: "2 d 3 h", "1 h 05 min", "45 s"
    if (/^(\d+\s*(d|dias?|h|min|s)\b\s*)+$/i.test(bruto)) {
      const mult = { d: 86400, dia: 86400, dias: 86400, h: 3600, min: 60, s: 1 };
      let n = 0; bruto.replace(/(\d+)\s*(dias?|d|h|min|s)\b/gi, (_, v, u) => { n += v * mult[u.toLowerCase()]; });
      return { n };
    }
    // Tamanho: "512 GB", "1 TB", "8 MB"
    m = bruto.match(/^(\d+(?:[.,]\d+)?)\s*(KB|MB|GB|TB)$/i);
    if (m) return { n: parseFloat(m[1].replace(',', '.')) * { KB: 1, MB: 1e3, GB: 1e6, TB: 1e9 }[m[2].toUpperCase()] };
    m = bruto.match(/^[-+]?(?:\d{1,3}(?:\.\d{3})+|\d+)(?:,\d+)?(?=\s*(?:%|[a-zA-Z]{0,4}\b|$))/);
    if (m && /^[-+]?[\d.,]+\s*(%|[a-zA-Z]{0,4})?$/.test(bruto)) return { n: parseFloat(m[0].replace(/\./g, '').replace(',', '.')) };
    return { s: bruto };
  }
  const COL = new Intl.Collator('pt-BR', { numeric: true, sensitivity: 'base' });
  function comparar(a, b) {
    if (a === null || b === null) return a === b ? 0 : a === null ? 1 : -1;
    if (a.n != null && b.n != null) return a.n - b.n;
    if (a.n != null) return -1;
    if (b.n != null) return 1;
    return COL.compare(a.s, b.s);
  }

  // IP em qualquer parte da linha (muitas listas mostram o IP junto do nome/SELB)
  const IP_RE = /\b(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\b/;
  const ipDe = txt => { const m = IP_RE.exec(txt || ''); return m && m.slice(1).every(x => +x <= 255) ? ((+m[1] * 256 + +m[2]) * 256 + +m[3]) * 256 + +m[4] : null; };
  const temIps = t => linhas(t).some(r => ipDe(r.textContent) != null);
  // faixa: "59" (sub-rede inteira), "59.1-59.100", "192.168.59.10-192.168.59.20"
  function faixaDe(txt) {
    const v = String(txt || '').trim(); if (!v) return null;
    const ponta = (x, fim) => { x = x.trim().replace(/^192\.168\./, ''); if (!/^\d{1,3}(\.\d{1,3})?$/.test(x)) return undefined; const p = x.split('.');
      return ipDe('192.168.' + p[0] + '.' + (p[1] != null ? p[1] : fim ? 255 : 0)); };
    const [x, y] = v.split(/\s*(?:-|–|a|até)\s*/);
    const de = ponta(x, false), ate = ponta(y != null ? y : x, true);
    return de == null || ate == null ? undefined : [Math.min(de, ate), Math.max(de, ate)];
  }

  function aplicar(t) {
    const k = t.dataset.ordenavel, st = salvos[k];
    const ths = cabecalhos(t);
    ths.forEach((th, i) => {
      if (!th.classList.contains('ord-col')) return;
      const ativo = st && st.c === i;
      th.classList.toggle('ord-asc', !!ativo && !st.d);
      th.classList.toggle('ord-desc', !!ativo && !!st.d);
      th.setAttribute('aria-sort', ativo ? (st.d ? 'descending' : 'ascending') : 'none');
    });
    const tb = t.tBodies[0];
    const rs = linhas(t);
    rs.forEach((r, i) => { if (r.dataset.ordOrig == null) r.dataset.ordOrig = i; });
    let nova;
    if (st && (st.c === 'ip' || (typeof st.c === 'number' && st.c < ths.length))) {
      const vs = new Map(rs.map(r => { if (st.c !== 'ip') return [r, valor(r.cells[st.c])]; const n = ipDe(r.textContent); return [r, n == null ? null : { n }]; }));
      nova = rs.slice().sort((x, y) => {
        const a = vs.get(x), b = vs.get(y);
        if (a === null || b === null) return comparar(a, b) || (x.dataset.ordOrig - y.dataset.ordOrig);
        return (st.d ? -comparar(a, b) : comparar(a, b)) || (x.dataset.ordOrig - y.dataset.ordOrig);
      });
    } else nova = rs.slice().sort((x, y) => x.dataset.ordOrig - y.dataset.ordOrig);
    if (nova.some((r, i) => r !== rs[i])) {
      ocupado = true;
      const fr = document.createDocumentFragment();
      nova.forEach(r => fr.appendChild(r));
      tb.appendChild(fr);
      Promise.resolve().then(() => { ocupado = false; });
    }
    sincronizarBarra(t);
    filtrar(t);
  }

  function barraDe(t) { const w = t.closest('.tablewrap'), b = w && w.previousElementSibling; return b && b.classList.contains('ord-barra') && b._tabela === t ? b : null; }

  function filtrar(t) {
    const k = t.dataset.ordenavel;
    const q = sem(filtros[k] || '').trim();
    const palavras = q ? q.split(/\s+/) : [];
    const fx = salvos[k] && salvos[k].f ? faixaDe(salvos[k].f) : null;
    let vistos = 0;
    const rs = linhas(t);
    rs.forEach(r => {
      let ok = !palavras.length || palavras.every(p => sem(r.textContent).includes(p));
      if (ok && fx) { const n = ipDe(r.textContent); ok = n != null && n >= fx[0] && n <= fx[1]; }
      r.classList.toggle('ord-oculta', !ok);
      if (ok) vistos++;
    });
    const b = barraDe(t);
    if (b) {
      b.querySelector('.ord-n').textContent = vistos < rs.length ? `${vistos} de ${rs.length}` : `${rs.length} ${rs.length === 1 ? 'item' : 'itens'}`;
      const fi = b.querySelector('.ord-faixa'); if (fi) fi.classList.toggle('invalido', fx === undefined);
    }
  }

  function sincronizarBarra(t) {
    const b = barraDe(t); if (!b) return;
    const st = salvos[t.dataset.ordenavel];
    const sel = b.querySelector('select');
    sel.value = st && st.c != null ? String(st.c) : '';
    const inv = b.querySelector('.ord-inv');
    inv.disabled = !st || st.c == null;
    inv.textContent = st && st.d ? '↑ invertida' : '↓ normal';
  }

  // Barra "Organizar por" (colunas + IP), inverter, faixa de IP e filtro — em toda lista com 2+ linhas
  function montarBarra(t) {
    const wrap = t.closest('.tablewrap'); if (!wrap) return;
    const velha = wrap.previousElementSibling;
    if (velha && velha.classList.contains('ord-barra')) { if (velha._tabela === t) return; velha.remove(); }
    if (linhas(t).length < 2 || temGrupos(t)) return;
    const k = t.dataset.ordenavel;
    const cols = cabecalhos(t).map((th, i) => th.classList.contains('ord-col') ? [String(i), th.textContent.trim()] : null).filter(Boolean);
    const ips = temIps(t);
    // coluna que é só IP já resolve; senão oferece "IP" extraído da linha
    const colSoIp = cols.some(([i, nome]) => /^ip$/i.test(nome));
    const opcoes = [['', 'Ordem original'], ...cols, ...(ips && !colSoIp ? [['ip', 'IP']] : [])];
    // busca própria visível neste módulo? então não duplica o filtro de texto
    const mod = t.closest('[id^="mod-"]') || t.closest('main');
    const temBusca = [...mod.querySelectorAll('input[type=search]')].some(i => i.offsetParent !== null && !i.closest('.ord-barra'));
    const comFiltro = !temBusca && linhas(t).length >= 8;
    const d = document.createElement('div');
    d.className = 'ord-barra noprint';
    d._tabela = t;
    d.innerHTML = `<label>Organizar por <select aria-label="Organizar por">${opcoes.map(([v, n]) => `<option value="${v}">${n.replace(/[<&]/g, c => c === '<' ? '&lt;' : '&amp;')}</option>`).join('')}</select></label>
      <button type="button" class="btn ghost small ord-inv" title="Inverter a ordem">↓ normal</button>
      ${ips ? `<label>Faixa de IP <input class="ord-faixa" placeholder="ex.: 59 ou 59.1-59.100" autocomplete="off" inputmode="decimal" title="192.168.X.x — só a sub-rede (59) ou de/até (59.1-59.100)"></label>` : ''}
      ${comFiltro ? '<input type="search" class="ord-q" placeholder="Filtrar nesta lista…" aria-label="Filtrar nesta lista" autocomplete="off">' : ''}
      <span class="muted ord-n"></span>`;
    const sel = d.querySelector('select');
    sel.addEventListener('change', () => {
      const f = salvos[k] && salvos[k].f;
      if (!sel.value) { salvos[k] = f ? { f } : undefined; if (!f) delete salvos[k]; }
      else salvos[k] = { c: sel.value === 'ip' ? 'ip' : +sel.value, d: salvos[k] && salvos[k].d || 0, ...(f ? { f } : {}) };
      guardar(); aplicar(t);
    });
    d.querySelector('.ord-inv').addEventListener('click', () => { const st = salvos[k]; if (!st || st.c == null) return; st.d = st.d ? 0 : 1; guardar(); aplicar(t); });
    const fi = d.querySelector('.ord-faixa');
    if (fi) {
      fi.value = (salvos[k] && salvos[k].f) || '';
      fi.addEventListener('input', () => { const st = salvos[k] || (salvos[k] = {}); if (fi.value.trim()) st.f = fi.value.trim(); else delete st.f; if (!Object.keys(st).length) delete salvos[k]; guardar(); filtrar(t); });
    }
    const q = d.querySelector('.ord-q');
    if (q) { q.value = filtros[k] || ''; q.addEventListener('input', () => { filtros[k] = q.value; filtrar(t); }); }
    wrap.parentNode.insertBefore(d, wrap);
    sincronizarBarra(t);
    filtrar(t);
  }

  function preparar(t) {
    if (!serve(t)) return;
    const k = chaveDe(t);
    t.dataset.ordenavel = k;
    const podeOrdenar = !temGrupos(t);
    cabecalhos(t).forEach((th, i) => {
      if (!podeOrdenar || !th.textContent.trim() || th.colSpan > 1 || th.hasAttribute('data-sem-ordem')) return;
      th.classList.add('ord-col');
      th.classList.remove('nosort');
      th.tabIndex = 0;
      th.title = 'Clique para ordenar';
      const clicar = () => {
        const st = salvos[k] || {};
        const f = st.f;
        if (st.c !== i) salvos[k] = { c: i, d: 0 };
        else if (!st.d) salvos[k] = { c: i, d: 1 };
        else salvos[k] = {};
        if (f) salvos[k].f = f;
        if (!Object.keys(salvos[k]).length) delete salvos[k];
        guardar();
        aplicar(t);
      };
      th.addEventListener('click', clicar);
      th.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); clicar(); } });
    });
    aplicar(t);
    requestAnimationFrame(() => { if (t.isConnected) montarBarra(t); });
  }

  // Observa a página: tabelas novas são preparadas; linhas trocadas são reordenadas.
  let fila = new Set(), agendado = false;
  function processar() {
    agendado = false;
    const ts = [...fila]; fila = new Set();
    ts.forEach(t => {
      if (!t.isConnected) return;
      if (t.dataset.ordenavel) {
        // Linhas novas (corpo redesenhado): reinicia a ordem original e reaplica.
        if (linhas(t).some(r => r.dataset.ordOrig == null)) linhas(t).forEach((r, i) => { r.dataset.ordOrig = i; });
        aplicar(t);
        requestAnimationFrame(() => { if (t.isConnected) montarBarra(t); });
      } else preparar(t);
    });
  }
  function enfileirar(t) { fila.add(t); if (!agendado) { agendado = true; Promise.resolve().then(processar); } }
  const obs = new MutationObserver(ms => {
    if (ocupado) return;
    for (const m of ms) {
      const alvo = m.target;
      if (alvo.nodeType === 1 && alvo.closest) {
        const t = alvo.closest('table');
        if (t && (t.dataset.ordenavel || serve(t))) { enfileirar(t); continue; }
      }
      m.addedNodes.forEach(n => {
        if (n.nodeType !== 1) return;
        if (n.tagName === 'TABLE') enfileirar(n);
        else n.querySelectorAll && n.querySelectorAll('table').forEach(enfileirar);
      });
    }
  });
  function iniciar() {
    const main = document.querySelector('main');
    if (!main) return;
    obs.observe(main, { childList: true, subtree: true });
    main.querySelectorAll('table').forEach(enfileirar);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', iniciar); else iniciar();
})();
