'use strict';
/*
  Recebimentos › "SELBs": cada SELB com seus locais (SELB raramente muda de lugar: mais de um local é destacado),
  corrigir ou apagar o SELB, "usar este local em todas" e o cadastro do equipamento (completado pela rede).
  Depende de receb-locais.js.
*/

// ================================================================== aba SELBs
async function renderSelbs(editar = '') {
  const el = $('#mod-receb');
  el.innerHTML = abasReceb('selbs') + '<div class="panel">Carregando...</div>';
  if (!(await needServer(el, { offline: true }))) return;
  const [regs, , cads] = await Promise.all([carregarEntregas(), carregarLocais(), carregarSelbsCad(), atualizarMonitor(), carregarCatalogoCodigos(), carregarUnidades().catch(() => null)]);
  const idxCod = indiceCodigos(); // busca também pelo código da tinta/toner/caixa
  const mapa = new Map();
  const novoS = sel => ({ selb: sel.toUpperCase(), n: 0, locais: new Map(), ult: null, itens: new Map() });
  // uma entrega com vários SELBs conta para cada um deles
  for (const l of regs) for (const sel of RecebOCR.separarSelbs(l.selb)) {
    const k = kSelb(sel), s = mapa.get(k) || novoS(sel);
    s.n++;
    if (l.local) { const lk = nrm(l.local), o = s.locais.get(lk) || { nome: l.local, n: 0 }; o.n++; s.locais.set(lk, o); }
    if (!s.ult || (l.dataIso || '') > (s.ult.dataIso || '')) s.ult = l;
    for (const it of l.itens || []) if (kSelb(it.selb) === k) { const key = it.item + '|' + it.tipo; s.itens.set(key, (s.itens.get(key) || 0) + it.qtd); }
    mapa.set(k, s);
  }
  for (const c of cads) if (!mapa.has(kSelb(c.selb))) mapa.set(kSelb(c.selb), novoS(c.selb)); // cadastrado, ainda sem entrega
  const selbs = [...mapa.values()].sort((a, b) => a.selb.localeCompare(b.selb, 'pt-BR', { numeric: true }));
  const multi = selbs.filter(s => s.locais.size > 1).length, semCad = selbs.filter(s => !cadSelb(s.selb)).length;
  const totItens = selbs.reduce((a, s) => a + [...s.itens.values()].reduce((b, q) => b + q, 0), 0);
  const nomesSug = [...new Set([...CAD.locais.map(L => L.nome), ...regs.map(l => l.local).filter(Boolean)])].sort();
  const editando = editar ? (cadSelb(editar) || { selb: editar === 'novo' ? '' : editar.toUpperCase(), novo: true }) : null;
  el.innerHTML = abasReceb('selbs') + `
    ${editando ? formSelb(editando, mapa.get(kSelb(editando.selb || ''))) : ''}
    <div class="panel">
      <div class="head-row"><h2>${TX('selbs.titulo')}</h2><div class="filters" style="margin:0">
        <button class="btn ghost" id="sbRede" title="Marca, modelo, nº de série, tipo, cores e tinta/toner lidos das impressoras com IP">${IC('impressora')}Completar pela rede</button>
        <button class="btn ghost" id="sbPing" title="Pinga agora as impressoras com IP">${IC('raio')}Verificar impressoras</button>
        <a class="btn" href="#receb/selbs~novo">${IC('mais')}Cadastrar SELB</a></div></div>
      <div class="stats">
        ${statHtml(selbs.length, 'SELBs', 'tag', '')}
        ${statHtml(selbs.length - semCad, 'com cadastro', 'monitor', 'ok')}
        ${statHtml(totItens, 'tintas, toners e caixas entregues', 'caixa', 'violeta')}
        ${statHtml(multi, 'com mais de um local', 'local', multi ? 'bad' : '')}
      </div>
      <p class="muted">${TX('selbs.ajuda')}</p>
      <div class="filters"><label>Buscar <input type="search" id="sbQ" value="${esc(CAD.qSelb)}" placeholder="SELB, local, marca, modelo, IP, código" style="min-width:260px"></label>
        <label class="chk"><input type="checkbox" id="sbMulti" ${CAD.soMulti ? 'checked' : ''}> só com mais de um local</label>
        <label class="chk"><input type="checkbox" id="sbSemCad" ${CAD.soSemCad ? 'checked' : ''}> só sem cadastro</label>
        <label class="chk" title="Dois ou mais SELBs com o mesmo IP"><input type="checkbox" id="sbIpRep" ${CAD.soIpRep ? 'checked' : ''}> só IP repetido <small class="muted">(${[...RB.selbsCad.values()].filter(x => x.ip && ipsRepetidos().has(chaveImp(x))).length})</small></label>
        <label class="chk" title="Sem local vinculado no cadastro e sem local nas entregas"><input type="checkbox" id="sbSemLocal" ${CAD.soSemLocal ? 'checked' : ''}> só sem local <small class="muted">(${selbs.filter(x => !x.locais.size && !(cadSelb(x.selb) || {}).local).length})</small></label><span class="muted" id="sbN"></span></div>
      <div id="sbLista"></div>
    </div>`;
  const desenhar = () => {
    const q = nrm(CAD.qSelb), qk = kSelb(CAD.qSelb);
    const repetidos = ipsRepetidos();
    const lista = selbs.filter(s => {
      const c = cadSelb(s.selb);
      if (CAD.soMulti && s.locais.size <= 1) return false;
      if (CAD.soSemCad && c) return false;
      if (CAD.soIpRep && !(c && c.ip && repetidos.has(chaveImp(c)))) return false;
      if (CAD.soSemLocal && (s.locais.size || (c && c.local))) return false;
      return !q || kSelb(s.selb).includes(qk) || [...s.locais.values()].some(o => nrm(o.nome).includes(q)) || (c && nrm([c.marca, c.modelo, c.serie, c.ip, c.obs, c.local].join(' ')).includes(q))
        || (normCod(CAD.qSelb).length >= 3 && codigosDoSelb(s.selb, idxCod).some(x => normCod(x).includes(normCod(CAD.qSelb))));
    });
    $('#sbN').textContent = `${lista.length} de ${selbs.length}`;
    $('#sbLista').innerHTML = !lista.length ? vazioHtml('tag', 'Nenhum SELB', 'Os SELBs aparecem aqui conforme as folhas são importadas, ou cadastre um em "Cadastrar SELB".') : `<div class="tablewrap"><table><thead><tr><th class="nosort">SELB / equipamento</th><th class="nosort">Entregas</th><th class="nosort">Itens entregues</th><th class="nosort">Locais</th><th class="nosort">Última entrega</th><th class="nosort"></th></tr></thead><tbody>
      ${lista.slice(0, 1000).map(s => {
        const locs = [...s.locais.values()].sort((a, b) => b.n - a.n), c = cadSelb(s.selb);
        const itens = [...s.itens.entries()].map(([key, qtd]) => { const [item, tipo] = key.split('|'); return { selb: s.selb, item, tipo, qtd }; })
          .sort((a, b) => Object.keys(ITENS).indexOf(a.item) - Object.keys(ITENS).indexOf(b.item));
        return `<tr class="${s.locais.size > 1 ? 'rb-multi' : ''}">
          <td><b>${esc(s.selb)}</b>${s.locais.size > 1 ? ' <span class="badge warn">mais de um local</span>' : ''}${c && c.pendente ? ' <span class="badge" title="Alterado sem conexão: será enviado ao servidor quando ele voltar">aguardando envio</span>' : ''}
            <br>${c ? `<small>${esc(resumoEquip(c, false))}</small>${c.ip ? ` <a class="ip-link" href="http://${esc(c.ip)}" target="_blank" rel="noopener" title="Abrir o painel da impressora">${situacaoHtml(chaveImp(c))}${esc(c.ip)}</a>${c.coletor ? ` <span class="badge un-badge" title="Impressora de outra rede, lida pelo coletor da unidade">${IC('local')}${esc(nomeUnidade(c.coletor) || 'unidade')}</span>` : ''}${repetidos.has(chaveImp(c)) ? ` <span class="badge bad" title="Mesmo IP em: ${esc([...RB.selbsCad.values()].filter(x => chaveImp(x) === chaveImp(c)).map(x => x.selb).join(', '))}">IP repetido</span>` : ''}` : ''}${c.obs ? `<br><small class="it-obs" title="${esc(c.obs)}">${IC('tag')} ${esc(c.obs.slice(0, 70))}${c.obs.length > 70 ? '…' : ''}</small>` : ''}` : '<span class="badge">sem cadastro</span>'}</td>
          <td>${s.n ? `<button class="linklike" data-ver="${esc(s.selb)}">${s.n}</button>` : '0'}</td>
          <td>${itens.length ? itensHtml(itens, false) : '<span class="muted">—</span>'}</td>
          <td>${c && c.local ? `<div class="rb-loc rb-vinc" title="Local vinculado no cadastro do SELB (vale mesmo sem entrega)">${IC('local')}<b>${esc(localComPrincipal(c.local))}</b> <span class="badge ok">vinculado</span>${localCadastrado(c.local) ? '' : ' <span class="badge warn" title="Local sem cadastro">?</span>'}</div>` : ''}
            ${locs.map(o => `<div class="rb-loc">${esc(o.nome)} <small>(${o.n})</small>${localCadastrado(o.nome) ? '' : ' <span class="badge warn" title="Local sem cadastro">?</span>'}
            ${s.locais.size > 1 ? `<button class="linklike" data-todas="${esc(s.selb)}" data-loc="${esc(o.nome)}">usar em todas</button>` : ''}</div>`).join('') || (c && c.local ? '' : '—')}</td>
          <td class="t">${s.ult ? `${esc(s.ult.data || '—')}<br><small>${esc(s.ult.local || '')}</small>` : '—'}</td>
          <td class="acoes"><a class="btn small" href="#receb/selbs~${encodeURIComponent(s.selb)}">${c ? 'Cadastro' : 'Cadastrar'}</a>
            <details class="menu-acoes"><summary class="btn ghost small" title="Mais ações">⋯</summary><div>
              <button class="btn ghost small" data-vinc="${esc(s.selb)}">${c && c.local ? 'Trocar local vinculado…' : 'Vincular local…'}</button>
              ${s.n ? `<button class="btn ghost small" data-corrsel="${esc(s.selb)}">Corrigir SELB…</button>
              <button class="btn ghost small" data-corrloc="${esc(s.selb)}">Trocar local das entregas…</button>
              <button class="btn ghost small perigo" data-apagasel="${esc(s.selb)}">Apagar das entregas</button>` : ''}</div></details></td></tr>`;
      }).join('')}</tbody></table></div>`;
    const box = $('#sbLista');
    box.querySelectorAll('[data-ver]').forEach(b => b.addEventListener('click', () => { RB.fSelb = b.dataset.ver; RB.fLocal = ''; RB.q = ''; location.hash = 'receb'; }));
    box.querySelectorAll('[data-todas]').forEach(b => b.addEventListener('click', async () => {
      const s = mapa.get(kSelb(b.dataset.todas)), certo = b.dataset.loc;
      const outros = [...s.locais.values()].filter(o => nrm(o.nome) !== nrm(certo));
      if (!confirm(`Usar “${certo}” em todas as entregas do SELB ${s.selb}?\nTroca: ${outros.map(o => `${o.nome} (${o.n})`).join(', ')}`)) return;
      let n = 0;
      for (const o of outros) { const r = await corrigirLote('local', o.nome, certo, s.selb); if (!r) return; n += r.linhas; }
      alert(`${n} entrega(s) do SELB ${s.selb} atualizada(s).`); renderSelbs();
    }));
    // vincula um local ao SELB pelo cadastro (cria o cadastro se ainda não existir); vazio = desvincula
    box.querySelectorAll('[data-vinc]').forEach(b => b.addEventListener('click', async () => {
      const s = mapa.get(kSelb(b.dataset.vinc)), c = cadSelb(s.selb);
      const para = await pedirValor({ titulo: `Local do SELB ${s.selb}`, rotulo: 'Local vinculado', permitirVazio: true,
        texto: 'Fica no cadastro do SELB e vale mesmo sem entrega: aparece nas impressoras, suprimentos e alertas e preenche o local na conferência das folhas. As entregas já registradas não mudam. Vazio = desvincular.',
        valor: c && c.local || (s.ult ? s.ult.local || '' : ''), sugestoes: nomesSug });
      if (para === null) return;
      const novo = { ...(c || { selb: s.selb, tipo: 'impressora', cor: 'colorida', suprimento: 'tinta', cores: ['preto', 'azul', 'magenta', 'amarelo'] }), local: para };
      const r = await api('api/receb-selbs/' + encodeURIComponent(s.selb), { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(novo) }).catch(() => null);
      if (!r || !r.ok) return alert('Não foi possível vincular.');
      renderSelbs();
    }));
    box.querySelectorAll('[data-corrloc]').forEach(b => b.addEventListener('click', async () => {
      const s = mapa.get(kSelb(b.dataset.corrloc));
      const para = await pedirValor({ titulo: `Local do SELB ${s.selb}`, rotulo: 'Local certo', texto: 'Coloca este local em todas as entregas deste SELB.', valor: s.ult ? s.ult.local || '' : '', sugestoes: nomesSug });
      if (para === null) return;
      let n = 0;
      for (const o of s.locais.values()) if (nrm(o.nome) !== nrm(para) || o.nome !== para) { const r = await corrigirLote('local', o.nome, para, s.selb); if (!r) return; n += r.linhas; }
      alert(`${n} entrega(s) do SELB ${s.selb} atualizada(s).`); renderSelbs();
    }));
    box.querySelectorAll('[data-corrsel]').forEach(b => b.addEventListener('click', async () => {
      const de = b.dataset.corrsel;
      const para = await pedirValor({ titulo: 'Corrigir SELB', rotulo: 'SELB certo', texto: `Troca o SELB “${esc(de)}” em todas as entregas (os itens e o cadastro vão junto).`, valor: de, sugestoes: selbs.map(s => s.selb).filter(v => kSelb(v) !== kSelb(de)) });
      if (para === null || para.toUpperCase() === de) return;
      const r = await corrigirLote('selb', de, para);
      if (r) { alert(`${r.linhas} entrega(s) corrigida(s).`); renderSelbs(); }
    }));
    box.querySelectorAll('[data-apagasel]').forEach(b => b.addEventListener('click', async () => {
      const de = b.dataset.apagasel;
      if (!confirm(`Apagar o SELB “${de}” de todas as entregas? O campo fica vazio, os itens desse SELB saem e a linha volta para conferência. (O cadastro do SELB não é apagado.)`)) return;
      const r = await corrigirLote('selb', de, '');
      if (r) { alert(`SELB apagado de ${r.linhas} entrega(s).`); renderSelbs(); }
    }));
  };
  $('#sbRede').addEventListener('click', () => completarPelaRede());
  $('#sbPing').addEventListener('click', async e => {
    e.target.disabled = true; e.target.textContent = 'Verificando…';
    await atualizarMonitor(true); renderSelbs();
  });
  $('#sbQ').addEventListener('input', e => { CAD.qSelb = e.target.value; desenhar(); });
  $('#sbMulti').addEventListener('change', e => { CAD.soMulti = e.target.checked; desenhar(); });
  $('#sbSemCad').addEventListener('change', e => { CAD.soSemCad = e.target.checked; desenhar(); });
  $('#sbSemLocal').addEventListener('change', e => { CAD.soSemLocal = e.target.checked; desenhar(); });
  $('#sbIpRep').addEventListener('change', e => { CAD.soIpRep = e.target.checked; desenhar(); });
  if (editando) ligarFormSelb(editando);
  desenhar();
}

// resumo do que foi lido da impressora: "Epson WF-M5299 · série X · Impressora · Preto · Toner"
function equipLidoHtml(eq) {
  const p = [];
  if (eq.marca || eq.modelo) p.push(`<b>${esc([eq.marca, eq.modelo].filter(Boolean).join(' '))}</b>`);
  if (eq.serie) p.push(`série <span class="mono">${esc(eq.serie)}</span>`);
  if (eq.tipo) p.push(esc(TIPO_EQUIP_TXT[eq.tipo] || eq.tipo));
  if (eq.cor) p.push(eq.cor === 'pb' ? 'Preto' : 'Colorida');
  if (eq.cores) p.push(`<span class="eq-cores">${eq.cores.map(c => `<span class="it-bola it-${c}" title="${esc(ITENS[c])}"></span>`).join('')}</span>`);
  if (eq.suprimento) p.push(eq.suprimento === 'toner' ? 'Toner' : 'Tinta');
  return p.join(' · ') || '<span class="muted">sem dados do equipamento</span>';
}
// completa os cadastros com o que as impressoras informam (última leitura SNMP); mostra antes de gravar
const CAMPO_EQ_TXT = { marca: 'Marca', modelo: 'Modelo', serie: 'Nº de série', tipo: 'Tipo', cor: 'Impressão', cores: 'Cores', suprimento: 'Suprimento' };
const valorCampoTxt = (k, v) => k === 'tipo' ? TIPO_EQUIP_TXT[v] || v : k === 'cor' ? (v === 'pb' ? 'Preto' : v ? 'Colorida' : '') : k === 'suprimento' ? ({ tinta: 'Tinta', toner: 'Toner', nenhum: 'Nenhum' }[v] || '')
  : k === 'cores' ? (v || []).map(c => ITENS[c]).join(', ') : v || '';
async function completarPelaRede(lerAntes = false) {
  const d = document.createElement('dialog');
  d.className = 'dlg dlg-largo';
  d.innerHTML = `<h2>Completar cadastros pela rede</h2><p class="muted">${IC('relogio')} ${lerAntes ? 'Lendo todas as impressoras (pode levar alguns minutos)…' : 'Buscando…'}</p>`;
  document.body.appendChild(d); d.showModal();
  d.addEventListener('close', () => d.remove());
  if (lerAntes) await api('api/suprimentos/ler', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }).catch(() => null);
  const r = await api('api/suprimentos/cadastro').catch(() => null);
  const sug = r && r.ok ? (await r.json()).sugestoes : null;
  await carregarSelbsCad();
  if (!sug) { d.innerHTML = `<h2>Completar cadastros pela rede</h2><p class="err">Não foi possível buscar.</p><div class="dlg-actions"><button class="btn" id="cpFechar">Fechar</button></div>`; d.querySelector('#cpFechar').onclick = () => d.close(); return; }
  d.innerHTML = `<h2>Completar cadastros pela rede</h2>
    <p class="muted">Dados informados pelas próprias impressoras (última leitura SNMP) que estão diferentes ou faltando no cadastro. Impressora só preto entra como <b>toner</b>. Confira e desmarque o que não quiser.</p>
    ${!sug.length ? vazioHtml('check', 'Nada a completar', 'Os cadastros já batem com o que as impressoras informam (ou ainda não há leitura).') : `
    <div class="filters" style="margin:0 0 8px"><label class="chk"><input type="checkbox" id="cpTodos" checked> marcar todos</label><span class="muted">${sug.length} SELB(s)</span></div>
    <div class="tablewrap cp-lista"><table><thead><tr><th class="nosort" style="width:28px"></th><th class="nosort">SELB</th><th class="nosort">O que muda</th><th class="nosort">Lido</th></tr></thead><tbody>
    ${sug.map((x, i) => { const c = cadSelb(x.selb) || {}; return `<tr><td><input type="checkbox" class="cp-sel" data-i="${i}" checked aria-label="Aplicar em ${esc(x.selb)}"></td>
      <td><b>${esc(x.selb)}</b><br><small class="muted">${esc(x.modeloLido || '')}</small></td>
      <td><ul class="cp-dif">${Object.entries(x.dif).map(([k, v]) => `<li><span class="muted">${CAMPO_EQ_TXT[k]}:</span> ${valorCampoTxt(k, c[k]) ? `<s>${esc(valorCampoTxt(k, c[k]))}</s> → ` : ''}<b>${esc(valorCampoTxt(k, v))}</b></li>`).join('')}</ul></td>
      <td class="t"><small>${esc(haQuanto(x.lidoEm))}</small></td></tr>`; }).join('')}</tbody></table></div>`}
    <div class="dlg-actions"><button class="btn ghost" id="cpLer" title="Lê todas as impressoras agora antes de comparar">${IC('raio')}Ler todas agora</button>
      <button class="btn ghost" id="cpFechar">Fechar</button>${sug.length ? '<button class="btn" id="cpAplicar">Aplicar selecionados</button>' : ''}</div>`;
  d.querySelector('#cpFechar').onclick = () => d.close();
  d.querySelector('#cpLer').onclick = () => { d.close(); completarPelaRede(true); };
  if (!sug.length) return;
  const cbs = [...d.querySelectorAll('.cp-sel')];
  d.querySelector('#cpTodos').onchange = e => cbs.forEach(c => { c.checked = e.target.checked; });
  d.querySelector('#cpAplicar').onclick = async e => {
    const escolhidos = cbs.filter(c => c.checked).map(c => sug[+c.dataset.i]);
    if (!escolhidos.length) return;
    e.target.disabled = true;
    let ok = 0;
    for (const x of escolhidos) {
      e.target.textContent = `Gravando ${ok + 1} de ${escolhidos.length}…`;
      const atual = cadSelb(x.selb) || {}, novo = { ...atual, ...x.dif };
      if (novo.cor === 'pb') novo.cores = ['preto'];
      const rr = await api('api/receb-selbs/' + encodeURIComponent(x.selb), { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(novo) }).catch(() => null);
      if (rr && rr.ok) ok++;
    }
    d.close();
    alert(`${ok} cadastro(s) atualizado(s)${ok < escolhidos.length ? `; ${escolhidos.length - ok} falharam` : ''}.`);
    renderSelbs();
  };
}

// formulário do cadastro de um SELB (impressora/scanner)
function formSelb(c, uso) {
  const cores = c.cores || ['preto', 'azul', 'magenta', 'amarelo'], cor = c.cor || 'colorida', sup = c.suprimento || 'tinta';
  const radio = (nome, valor, rot, atual) => `<label class="seg-op"><input type="radio" name="${nome}" value="${valor}" ${atual === valor ? 'checked' : ''}><span>${rot}</span></label>`;
  return `<div class="panel" id="sbForm">
    <div class="head-row"><h2>${c.novo ? 'Cadastrar SELB' : 'Cadastro do SELB ' + esc(c.selb)}</h2>
      ${uso && uso.n ? `<span class="muted">${uso.n} entrega(s) registrada(s)</span>` : ''}</div>
    <div class="rep-grid">
      <label>SELB <input id="sfSelb" value="${esc(c.selb)}" maxlength="40" ${c.novo ? '' : 'readonly'} placeholder="ex.: A1234"><small class="sf-aviso" id="sfSelbAviso" hidden></small></label>
      <label>Tipo <select id="sfTipo">${Object.entries(TIPO_EQUIP_TXT).map(([k, t]) => `<option value="${k}" ${c.tipo === k ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
      <label>Marca <input id="sfMarca" value="${esc(c.marca || '')}" maxlength="80" placeholder="ex.: Epson"></label>
      <label>Modelo <input id="sfModelo" value="${esc(c.modelo || '')}" maxlength="120" placeholder="ex.: L6270"></label>
      <label>Nº de série <input id="sfSerie" value="${esc(c.serie || '')}" maxlength="80"></label>
      <label class="sf-local">Local vinculado <input id="sfLocal" value="${esc(c.local || '')}" maxlength="160" list="sfDlLocal" placeholder="${uso && uso.ult && uso.ult.local ? 'pelas entregas: ' + esc(uso.ult.local) : 'ex.: Escola X › Sala 3'}" autocomplete="off"></label>
      <datalist id="sfDlLocal">${[...new Set([...CAD.locais.map(L => L.nome), ...(uso ? [...uso.locais.values()].map(o => o.nome) : [])])].sort().map(v => `<option value="${esc(v)}">`).join('')}</datalist>
      <label>IP da impressora <input id="sfIp" value="${esc(c.ip || IP_PREFIXO)}" maxlength="31" inputmode="decimal" placeholder="ex.: 192.168.0.50" autocomplete="off"><small class="sf-aviso" id="sfIpAviso" hidden></small></label>
      <label>Rede <select id="sfColetor" title="Impressora de outra rede (unidade remota): lida pelo coletor da unidade, nunca pela Central">
        <option value="">Rede da Central</option>${((UN.dados && UN.dados.unidades) || []).map(u => `<option value="${esc(u.id)}" ${c.coletor === u.id ? 'selected' : ''}>Unidade: ${esc(u.nome)}</option>`).join('')}
        ${c.coletor && !nomeUnidade(c.coletor) ? `<option value="${esc(c.coletor)}" selected>Unidade (sem acesso à lista)</option>` : ''}</select>
        <small class="sf-aviso sf-info" id="sfColetorAviso" hidden>${IC('local')} lida pelo coletor da unidade: o IP é o da rede de lá, e a Central não acessa este IP</small></label>
      <label>Comunidade SNMP <input id="sfCom" value="${esc(c.comunidade || '')}" maxlength="64" placeholder="public" autocomplete="off"></label>
      <div class="sf-testar"><span class="lbl">Níveis e dados da impressora</span><button type="button" class="btn ghost" id="sfTestar">${IC('raio')}Testar leitura</button></div>
    </div>
    <div class="sf-grupos">
      <div><span class="lbl">Impressão</span><div class="seg2">${radio('sfCor', 'colorida', 'Colorida', cor)}${radio('sfCor', 'pb', 'Preto', cor)}</div></div>
      <div><span class="lbl">Suprimento</span><div class="seg2">${radio('sfSup', 'tinta', 'Tinta', sup)}${radio('sfSup', 'toner', 'Toner', sup)}${radio('sfSup', 'nenhum', 'Nenhum (scanner)', sup)}</div></div>
      <div><span class="lbl">Cores usadas</span><div class="it-chips" id="sfCores">
        ${['preto', 'azul', 'magenta', 'amarelo'].map(k => `<label class="it-chip ${cores.includes(k) ? 'on' : ''}"><input type="checkbox" value="${k}" ${cores.includes(k) ? 'checked' : ''}><span class="it-bola it-${k}"></span>${ITENS[k]}</label>`).join('')}</div></div>
      <div><span class="lbl">Manutenção</span><p class="sf-nota"><span class="it-bola it-caixa">${IC('caixa')}</span>Toda impressora usa caixa de manutenção: ela entra sozinha nos itens (scanner não).</p></div>
    </div>
    <div id="sfSnmp" class="sf-snmp" hidden></div>
    <label class="full">Observação — códigos das tintas/toners e da caixa
      <textarea id="sfObs" rows="3" maxlength="2000" placeholder="ex.: Tinta T544120 (preto), T544220 (azul), T544320 (magenta), T544420 (amarelo) · Caixa C9345">${esc(c.obs || '')}</textarea></label>
    <div class="dlg-actions">${c.novo ? '' : '<button class="btn ghost perigo" id="sfExcluir">Excluir cadastro</button>'}<a class="btn ghost" href="#receb/selbs">Cancelar</a><button class="btn" id="sfSalvar">Salvar cadastro</button></div>
  </div>`;
}
function ligarFormSelb(c) {
  const f = $('#sbForm');
  f.scrollIntoView({ block: 'start' });
  const atualizar = () => {
    const pb = f.querySelector('input[name="sfCor"]:checked').value === 'pb', nenhum = f.querySelector('input[name="sfSup"]:checked').value === 'nenhum';
    f.querySelectorAll('#sfCores input').forEach(cb => {
      if (pb) cb.checked = cb.value === 'preto';
      if (nenhum) cb.checked = false;
      cb.disabled = nenhum || (pb && cb.value !== 'preto');
      cb.closest('.it-chip').classList.toggle('on', cb.checked);
      cb.closest('.it-chip').classList.toggle('off', cb.disabled);
    });
  };
  f.querySelectorAll('input[name="sfCor"], input[name="sfSup"]').forEach(r => r.addEventListener('change', () => {
    // voltou para colorida: marca as 4 cores
    if (r.name === 'sfCor' && r.value === 'colorida') f.querySelectorAll('#sfCores input').forEach(cb => { cb.checked = true; });
    atualizar();
  }));
  f.querySelectorAll('.it-chip input[type="checkbox"]').forEach(cb => cb.addEventListener('change', () => cb.closest('.it-chip').classList.toggle('on', cb.checked)));
  atualizar();
  // lê agora, pela rede, os níveis da impressora (SNMP) sem gravar nada
  $('#sfTestar').addEventListener('click', async e => {
    const ip = ipDoForm(), box = $('#sfSnmp');
    if (!ipValido(ip)) { alert('Informe um IP válido para testar.'); return $('#sfIp').focus(); }
    e.currentTarget.disabled = true; box.hidden = false; box.innerHTML = `<p class="muted">${IC('relogio')} Lendo ${esc(ip)} por SNMP…</p>`;
    const r = await api('api/suprimentos/testar', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ip, comunidade: $('#sfCom').value.trim(), marca: $('#sfMarca').value.trim(), modelo: $('#sfModelo').value.trim() }) })
      .then(x => x.json()).catch(() => ({ ok: false, erro: 'servidor indisponível' }));
    $('#sfTestar').disabled = false;
    box.innerHTML = r.ok
      ? `<div class="sf-snmp-cab"><span class="badge ok">leitura ok</span> <b>${esc(r.modelo || 'modelo não informado')}</b>${r.serie ? ` <small class="mono">série ${esc(r.serie)}</small>` : ''} <small class="muted">SNMP ${esc(r.versao)} · ${r.ms} ms</small></div>${suprimentosHtml(r.itens, { modeloCod: r.modeloCod, tipo: $('#sfTipo').value, obs: $('#sfObs').value, cor: (f.querySelector('input[name="sfCor"]:checked') || {}).value, suprimento: (f.querySelector('input[name="sfSup"]:checked') || {}).value })}`
      : `<p class="err">${IC('alerta')} Não foi possível ler: ${esc(r.erro || 'erro')}</p>${r.sysDescr ? `<p class="muted">O equipamento respondeu: ${esc(r.sysDescr)}</p>` : ''}`;
    // dados do equipamento lidos: oferece preencher o cadastro
    if (r.ok && r.equipamento) {
      const eq = r.equipamento, div = document.createElement('div');
      div.className = 'sf-equip';
      div.innerHTML = `<div><span class="lbl">Lido da impressora</span><p>${equipLidoHtml(eq)}</p></div>
        <button type="button" class="btn" id="sfPreencher">${IC('check')}Preencher o cadastro</button>`;
      box.prepend(div);
      $('#sfPreencher').addEventListener('click', ev => {
        if (eq.marca) $('#sfMarca').value = eq.marca;
        if (eq.modelo) $('#sfModelo').value = eq.modelo;
        if (eq.serie) $('#sfSerie').value = eq.serie;
        if (eq.tipo) $('#sfTipo').value = eq.tipo;
        if (eq.cor) f.querySelector(`input[name="sfCor"][value="${eq.cor}"]`).checked = true;
        if (eq.suprimento) f.querySelector(`input[name="sfSup"][value="${eq.suprimento}"]`).checked = true;
        if (eq.cores) f.querySelectorAll('#sfCores input').forEach(cb => { cb.checked = eq.cores.includes(cb.value); });
        atualizar();
        ['#sfMarca', '#sfModelo', '#sfSerie', '#sfTipo'].forEach(q => { $(q).classList.remove('sf-preenchido'); void $(q).offsetWidth; $(q).classList.add('sf-preenchido'); });
        ev.currentTarget.outerHTML = `<span class="badge ok">${IC('check')} preenchido — confira e salve</span>`;
      });
    }
  });
  // avisos ao digitar: SELB já cadastrado (cadastro novo) e IP de outro SELB
  const ipDoForm = () => { const v = $('#sfIp').value.trim(); return v === IP_PREFIXO || v === IP_PREFIXO.slice(0, -1) ? '' : v; };
  const checarSelb = () => {
    const v = $('#sfSelb').value.trim(), ja = c.novo && v && cadSelb(v), av = $('#sfSelbAviso');
    av.hidden = !ja;
    if (ja) av.innerHTML = `${IC('alerta')} já cadastrado — <a href="#receb/selbs~${encodeURIComponent(ja.selb)}">abrir o cadastro de ${esc(ja.selb)}</a>`;
    return !ja;
  };
  const checarIp = () => {
    const ip = ipDoForm(), dono = ip && ipValido(ip) && donoDoIp(ip, c.novo ? '' : c.selb, $('#sfColetor').value), av = $('#sfIpAviso');
    av.hidden = !dono;
    if (dono) av.innerHTML = `${IC('alerta')} IP já usado pelo SELB <a href="#receb/selbs~${encodeURIComponent(dono.selb)}">${esc(dono.selb)}</a>`;
    return !dono || (dono.ip === c.ip && (c.coletor || '') === $('#sfColetor').value); // repetição antiga (já salva assim) não trava a edição
  };
  // impressora de unidade: a Central não lê nem testa o IP (é de outra rede); quem lê é o coletor de lá
  const redeMudou = () => {
    const un = !!$('#sfColetor').value;
    $('#sfColetorAviso').hidden = !un; $('#sfTestar').hidden = un;
    checarIp();
  };
  $('#sfColetor').addEventListener('change', redeMudou);
  $('#sfSelb').addEventListener('input', checarSelb);
  // colou/digitou o IP inteiro por cima do "192.168." já escrito: fica só o IP
  $('#sfIp').addEventListener('input', e => {
    const t = e.target, m = t.value.trim().match(/^192\.168\.((?:\d{1,3}\.){3}\d{1,3})$/);
    if (m) t.value = m[1];
    checarIp();
  });
  // começa com "192.168.": o cursor vai para o fim
  $('#sfIp').addEventListener('focus', e => { const t = e.target; if (t.value === IP_PREFIXO) setTimeout(() => t.setSelectionRange(t.value.length, t.value.length)); });
  redeMudou();
  $('#sfSalvar').addEventListener('click', async e => {
    const selb = $('#sfSelb').value.trim().toUpperCase();
    if (!selb || RecebOCR.separarSelbs(selb).length !== 1) { alert('Informe um SELB (um só).'); return $('#sfSelb').focus(); }
    if (!checarSelb()) { alert(`O SELB ${selb} já tem cadastro. Abra o cadastro dele para alterar.`); return $('#sfSelb').focus(); }
    const ip = ipDoForm();
    if (ip && !ipValido(ip)) { alert('IP inválido. Use o formato 192.168.0.50.'); return $('#sfIp').focus(); }
    if (!checarIp()) { alert(`O IP ${ip} já é do SELB ${donoDoIp(ip, c.selb, $('#sfColetor').value).selb} nesta rede. Cada impressora precisa de um IP próprio.`); return $('#sfIp').focus(); }
    const corpo = {
      tipo: $('#sfTipo').value, marca: $('#sfMarca').value, modelo: $('#sfModelo').value, serie: $('#sfSerie').value,
      cor: f.querySelector('input[name="sfCor"]:checked').value, suprimento: f.querySelector('input[name="sfSup"]:checked').value,
      cores: [...f.querySelectorAll('#sfCores input:checked')].map(cb => cb.value), ip, coletor: $('#sfColetor').value, novo: !!c.novo, comunidade: $('#sfCom').value.trim(), obs: $('#sfObs').value, local: $('#sfLocal').value.trim(),
    };
    e.target.disabled = true;
    const r = await api('api/receb-selbs/' + encodeURIComponent(selb), { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo) }).catch(() => null);
    e.target.disabled = false;
    if (!r || !r.ok) { const er = r ? (await r.json().catch(() => ({}))).erro : ''; return alert('Não foi possível salvar: ' + (er || 'servidor indisponível.')); }
    RB.vocab = null;
    location.hash = 'receb/selbs';
  });
  if ($('#sfExcluir')) $('#sfExcluir').addEventListener('click', async () => {
    if (!confirm(`Excluir o cadastro do SELB ${c.selb}? As entregas não são alteradas.`)) return;
    const r = await api('api/receb-selbs/' + encodeURIComponent(c.selb), { method: 'DELETE' }).catch(() => null);
    if (!r || !r.ok) return alert('Não foi possível excluir.');
    RB.vocab = null; location.hash = 'receb/selbs';
  });
}
