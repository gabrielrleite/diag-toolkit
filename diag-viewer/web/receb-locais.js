'use strict';
/*
  Recebimentos › "Locais": cadastro com endereço completo e categorias (personalizáveis), lista dos locais usados nas
  entregas com cadastrar / corrigir para outro / apagar das entregas.
  As correções nas entregas usam POST /api/recebimentos/lote (todas as folhas, com revisão e auditoria).
  Depende de comum.js, servidor.js, modulos.js (needServer) e recebimentos.js (RB, RecebOCR).
*/

const CAD = { locais: [], categorias: [], fCat: '', qLocal: '', qSelb: '', soMulti: false, soSemCad: false };
const nrm = t => RecebOCR.normalizar(t);
const kSelb = t => RecebOCR.normalizar(t).replace(/ /g, '');

// as abas de Recebimentos viraram itens do menu lateral (nav.js); fica vazio para as páginas que ainda chamam
function abasReceb() { return ''; }

async function carregarLocais() {
  const [r, rc, rp] = await Promise.all([api('api/receb-locais').catch(() => null), api('api/receb-locais/categorias').catch(() => null), api('api/receb-locais/padroes').catch(() => null)]);
  CAD.locais = r && r.ok ? await r.json() : [];
  CAD.categorias = rc && rc.ok ? await rc.json() : [];
  CAD.padroes = rp && rp.ok ? await rp.json().catch(() => ({})) : (CAD.padroes || {});
  return CAD.locais;
}
// ---------------------------------------------------------------- categorias dos locais (personalizáveis)
const CAT_CORES = ['azul', 'verde', 'ambar', 'vermelho', 'violeta', 'rosa', 'ciano', 'cinza'];
const CAT_SUGESTOES = ['Escola', 'Unidade de saúde', 'Secretaria', 'Administrativo', 'Almoxarifado'];
const catPorId = id => id && CAD.categorias.find(c => c.id === id) || null;
// categoria de um local pelo nome; sala sem categoria usa a do principal
function categoriaDoLocal(nome) {
  const L = nome && localCadastrado(nome);
  if (!L) return null;
  return catPorId(L.categoria) || (L.pai ? catPorId((CAD.locais.find(x => x.id === L.pai) || {}).categoria) : null);
}
const catBadge = (c, herdada = false) => c ? `<span class="cat-tag cat-${esc(c.cor)}" title="Categoria${herdada ? ' (do local principal)' : ''}">${esc(c.nome)}</span>` : '';
// filtro por categoria ('' = todas, '-' = sem categoria)
const casaCategoria = (nome, f) => !f || (f === '-' ? !categoriaDoLocal(nome) : (categoriaDoLocal(nome) || {}).id === f);
const selectCategoria = (id, atual) => `<select id="${id}"><option value="">todas</option>${CAD.categorias.map(c => `<option value="${esc(c.id)}" ${atual === c.id ? 'selected' : ''}>${esc(c.nome)}</option>`).join('')}<option value="-" ${atual === '-' ? 'selected' : ''}>sem categoria</option></select>`;

// janela: endereço padrão (cidade, UF e CEP do município) dos locais novos e das buscas no mapa
const textoPadrao = P => P && P.cidade ? [P.cidade, P.uf].filter(Boolean).join('/') + (P.cep ? ' · ' + P.cep : '') : '';
function enderecoPadrao() {
  return new Promise(resolve => {
    const P = CAD.padroes || {}, d = document.createElement('dialog');
    const ufs = 'AC AL AP AM BA CE DF ES GO MA MT MS MG PA PB PR PE PI RJ RN RS RO RR SC SP SE TO'.split(' ');
    d.className = 'dlg';
    d.innerHTML = `<form><h2>Endereço padrão</h2>
      <p class="muted">Cidade e UF (e o CEP geral do município, se houver) já vêm preenchidos nos locais novos e ajudam a achar os endereços e os nomes no mapa.</p>
      <div class="dlg-row">
        <label>CEP do município <input id="epCep" value="${esc(P.cep || '')}" maxlength="9" inputmode="numeric" placeholder="00000-000"><small class="lf-cep-msg muted" id="epMsg"></small></label>
        <label>UF <select id="epUf"><option value=""></option>${ufs.map(u => `<option ${P.uf === u ? 'selected' : ''}>${u}</option>`).join('')}</select></label>
      </div>
      <label>Cidade <input id="epCidade" value="${esc(P.cidade || '')}" maxlength="120"></label>
      <div class="dlg-actions"><button type="button" class="btn ghost" id="epCancelar">Cancelar</button><button type="submit" class="btn" id="epSalvar">Salvar</button></div></form>`;
    document.body.appendChild(d); d.showModal();
    const q = s => d.querySelector(s);
    q('#epCep').addEventListener('input', async e => {
      const dg = e.target.value.replace(/\D/g, '').slice(0, 8); e.target.value = dg.length > 5 ? dg.slice(0, 5) + '-' + dg.slice(5) : dg;
      if (dg.length !== 8) return;
      q('#epMsg').textContent = 'Buscando o CEP…';
      const r = await api('api/endereco/cep/' + dg).catch(() => null), j = r && r.ok ? await r.json().catch(() => ({})) : null;
      if (!j) { q('#epMsg').textContent = r && r.status === 404 ? 'CEP não encontrado.' : 'Não foi possível consultar o CEP.'; return; }
      if (j.cidade) q('#epCidade').value = j.cidade;
      if (j.uf) q('#epUf').value = j.uf;
      q('#epMsg').textContent = `${j.cidade || ''}${j.uf ? '/' + j.uf : ''}`;
    });
    q('#epCancelar').onclick = () => d.close();
    q('form').onsubmit = async e => {
      e.preventDefault(); const bt = q('#epSalvar'); bt.disabled = true;
      const corpo = { cep: q('#epCep').value.trim(), cidade: q('#epCidade').value.trim(), uf: q('#epUf').value };
      const r = await api('api/receb-locais/padroes', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo) }).catch(() => null);
      if (!r || !r.ok) { bt.disabled = false; const er = r ? (await r.json().catch(() => ({}))).erro : ''; return alert('Não foi possível salvar: ' + (er || 'servidor indisponível.')); }
      CAD.padroes = await r.json(); d.salvou = true; d.close();
    };
    d.addEventListener('close', () => { d.remove(); resolve(!!d.salvou); });
  });
}

// janela: criar, renomear, colorir e excluir categorias
function gerenciarCategorias() {
  return new Promise(resolve => {
    const d = document.createElement('dialog');
    d.className = 'dlg dlg-largo';
    let lista = CAD.categorias.map(c => ({ ...c }));
    const linha = (c, i) => `<div class="cat-linha" data-i="${i}">
      <span class="cat-tag cat-${esc(c.cor)}">${esc(c.nome || 'nova')}</span>
      <input class="cat-nome" value="${esc(c.nome)}" maxlength="60" placeholder="nome da categoria" aria-label="Nome">
      <div class="cat-cores" role="radiogroup" aria-label="Cor">${CAT_CORES.map(cor => `<button type="button" class="cat-cor cat-${cor} ${c.cor === cor ? 'on' : ''}" data-cor="${cor}" title="${cor}" aria-label="${cor}"></button>`).join('')}</div>
      <button type="button" class="btn ghost small perigo" data-rem title="Excluir categoria">Excluir</button></div>`;
    const desenhar = () => {
      d.innerHTML = `<h2>Categorias de locais</h2>
        <p class="muted">Agrupe os locais (Escola, Unidade de saúde...). Excluir uma categoria só tira a categoria dos locais.</p>
        <div class="cat-lista">${lista.map(linha).join('') || '<p class="muted">Nenhuma categoria ainda.</p>'}</div>
        <div class="filters" style="margin:0"><button type="button" class="btn ghost small" id="catNova">${IC('mais')}Nova categoria</button>
          ${!lista.length ? `<button type="button" class="btn ghost small" id="catSug">Usar sugestões (${CAT_SUGESTOES.join(', ')})</button>` : ''}</div>
        <div class="dlg-actions"><button type="button" class="btn ghost" id="catCancelar">Cancelar</button><button type="button" class="btn" id="catSalvar">Salvar categorias</button></div>`;
      d.querySelectorAll('.cat-linha').forEach(el => {
        const c = lista[+el.dataset.i];
        el.querySelector('.cat-nome').addEventListener('input', e => { c.nome = e.target.value; el.querySelector('.cat-tag').textContent = c.nome || 'nova'; });
        el.querySelectorAll('.cat-cor').forEach(b => b.addEventListener('click', () => { c.cor = b.dataset.cor; desenhar(); }));
        el.querySelector('[data-rem]').addEventListener('click', () => { lista.splice(+el.dataset.i, 1); desenhar(); });
      });
      d.querySelector('#catNova').onclick = () => { lista.push({ nome: '', cor: CAT_CORES[lista.length % CAT_CORES.length] }); desenhar(); d.querySelector('.cat-linha:last-child .cat-nome').focus(); };
      if (d.querySelector('#catSug')) d.querySelector('#catSug').onclick = () => { lista = CAT_SUGESTOES.map((nome, i) => ({ nome, cor: CAT_CORES[i] })); desenhar(); };
      d.querySelector('#catCancelar').onclick = () => d.close();
      d.querySelector('#catSalvar').onclick = async e => {
        e.target.disabled = true;
        const r = await api('api/receb-locais/categorias', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(lista.filter(c => c.nome.trim())) }).catch(() => null);
        if (!r || !r.ok) { e.target.disabled = false; const er = r ? (await r.json().catch(() => ({}))).erro : ''; return alert('Não foi possível salvar: ' + (er || 'servidor indisponível.')); }
        CAD.categorias = await r.json(); d.salvou = true; d.close();
      };
    };
    document.body.appendChild(d); desenhar(); d.showModal();
    d.addEventListener('close', () => { d.remove(); resolve(!!d.salvou); });
  });
}
// janela: escolher a categoria para os locais marcados
function escolherCategoria(n) {
  return new Promise(resolve => {
    const d = document.createElement('dialog');
    d.className = 'dlg';
    d.innerHTML = `<form method="dialog"><h2>Definir categoria</h2><p>${n} local(is) selecionado(s).</p>
      <div class="lc-esc">${CAD.categorias.map((c, i) => `<label class="chk"><input type="radio" name="catEsc" value="${esc(c.id)}" ${!i ? 'checked' : ''}> ${catBadge(c)}</label>`).join('')}
        <label class="chk"><input type="radio" name="catEsc" value="" ${!CAD.categorias.length ? 'checked' : ''}> <span class="muted">sem categoria</span></label></div>
      <div class="dlg-actions"><button class="btn ghost" value="x" formnovalidate>Cancelar</button><button class="btn" value="ok">Aplicar</button></div></form>`;
    document.body.appendChild(d);
    d.addEventListener('close', () => { const v = d.querySelector('input[name="catEsc"]:checked').value; d.remove(); resolve(d.returnValue === 'ok' ? v : null); });
    d.showModal();
  });
}
const enderecoTxt = L => [
  [L.logradouro, L.numero].filter(Boolean).join(', '), L.complemento, L.bairro,
  [L.cidade, L.uf].filter(Boolean).join('/'), L.cep && 'CEP ' + L.cep,
].filter(Boolean).join(' · ');
const localCadastrado = nome => CAD.locais.find(L => nrm(L.nome) === nrm(nome));
// sublocal (sala, bloco...): o local principal dele, pelo cadastro
const principalDoLocal = nome => { const L = nome && localCadastrado(nome); return L && L.pai ? CAD.locais.find(x => x.id === L.pai) || null : null; };
const localComPrincipal = nome => { const p = principalDoLocal(nome); return p ? `${p.nome} › ${nome}` : nome || ''; };

// todas as entregas (linhas) de todas as folhas
async function carregarEntregas() {
  const r = await api('api/recebimentos?linhas=1').catch(() => null);
  RB.folhas = r && r.ok ? await r.json() : [];
  RB.vocab = null; // recalcula sugestões depois de correções
  return RB.folhas.flatMap(f => f.linhas.map(l => ({ ...l, folha: f })));
}

// janela simples: pergunta um valor (com sugestões); resolve null se cancelar
function pedirValor({ titulo, texto, valor = '', sugestoes = [], rotulo = 'Valor', permitirVazio = false }) {
  return new Promise(resolve => {
    const d = document.createElement('dialog');
    d.className = 'dlg';
    d.innerHTML = `<form method="dialog"><h2>${esc(titulo)}</h2>${texto ? `<p>${texto}</p>` : ''}
      <label>${esc(rotulo)}<input id="pvIn" value="${esc(valor)}" list="pvDl" autocomplete="off"></label>
      <datalist id="pvDl">${sugestoes.map(v => `<option value="${esc(v)}">`).join('')}</datalist>
      <div class="dlg-actions"><button class="btn ghost" value="x" formnovalidate>Cancelar</button><button class="btn" value="ok" id="pvOk">Aplicar</button></div></form>`;
    document.body.appendChild(d);
    d.addEventListener('close', () => {
      const v = d.querySelector('#pvIn').value.trim();
      d.remove();
      resolve(d.returnValue === 'ok' && (v || permitirVazio) ? v : null);
    });
    d.showModal();
    d.querySelector('#pvIn').select();
  });
}

async function corrigirLote(campo, de, para, selb = '') {
  const r = await api('api/recebimentos/lote', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ campo, de, para, selb }) }).catch(() => null);
  if (!r || !r.ok) { const e = r ? (await r.json().catch(() => ({}))).erro : ''; alert('Não foi possível aplicar: ' + (e || 'servidor indisponível.')); return null; }
  return r.json();
}

// ================================================================== aba Locais
async function renderLocais(editarId) {
  const el = $('#mod-receb');
  el.innerHTML = abasReceb('locais') + '<div class="panel">Carregando...</div>';
  if (!(await needServer(el, { offline: true }))) return;
  const [regs] = await Promise.all([carregarEntregas(), carregarLocais(), carregarSelbsCad()]);
  // locais usados nas entregas, agrupados sem diferenciar acento/maiúscula
  const usados = new Map();
  for (const l of regs) {
    if (!l.local) continue;
    const k = nrm(l.local), u = usados.get(k) || { nome: l.local, n: 0, selbs: new Set(), ult: '' };
    u.n++; for (const x of RecebOCR.separarSelbs(l.selb)) u.selbs.add(x);
    if ((l.dataIso || '') > u.ult) u.ult = l.dataIso || '';
    usados.set(k, u);
  }
  const nomesSug = [...new Set([...CAD.locais.map(L => L.nome), ...[...usados.values()].map(u => u.nome)])].sort();
  const editando = editarId === 'novo' ? {} : CAD.locais.find(L => L.id === editarId);
  const sel = CAD.selLocais || (CAD.selLocais = new Set()); // nomes marcados para unificar
  const cb = nome => `<input type="checkbox" class="lc-sel" data-nome="${esc(nome)}" ${sel.has(nrm(nome)) ? 'checked' : ''} aria-label="Selecionar ${esc(nome)}">`;
  el.innerHTML = abasReceb('locais') + `
    ${editando ? formLocal(editando) : ''}
    <div class="panel" data-recolher="locais-cad">
      <div class="head-row"><h2>${TX('locais.titulo')}</h2><div class="filters" style="margin:0">
        <button class="btn ghost" id="lcPadrao" title="Cidade, UF e CEP do município: já vêm nos locais novos e orientam as buscas no mapa">${IC('local')}Endereço padrão${textoPadrao(CAD.padroes) ? `: <small>${esc(textoPadrao(CAD.padroes))}</small>` : ''}</button>
        <button class="btn ghost" id="lcCats" title="Criar, renomear e excluir categorias">${IC('tag')}Categorias</button>
        <button class="btn ghost" id="lcCategorizar" disabled title="Definir a categoria dos locais marcados">${IC('tag')}Definir categoria</button>
        <button class="btn ghost" id="lcUnificar" disabled title="Marque os locais (salas, blocos...) que ficam dentro de um mesmo local principal">${IC('local')}Unificar selecionados</button>
        <button class="btn" id="lcNovo">Novo local</button></div></div>
      <p class="muted">${TX('locais.ajuda')}</p>
      ${!CAD.locais.length ? vazioHtml('local', 'Nenhum local cadastrado', 'Cadastre com "Novo local" ou a partir dos locais usados nas entregas, abaixo.') : `
      <div class="filters"><label>Buscar <input type="search" id="lcQ" value="${esc(CAD.qLocal)}" placeholder="nome, endereço, bairro..." style="min-width:260px"></label>
        <label>Mostrar <select id="lcMostra">${FILTROS_CAD.map(([v, t]) => `<option value="${v}" ${(CAD.fMostra || '') === v ? 'selected' : ''}>${t}</option>`).join('')}</select></label><span class="muted" id="lcN"></span>
        ${CAD.locais.some(L => L.pai) ? `<span class="lc-arvore"><button type="button" class="btn ghost small" id="lcExpandir">Expandir salas</button><button type="button" class="btn ghost small" id="lcRecolher">Minimizar salas</button></span>` : ''}
        ${CAD.categorias.length ? `<div class="cat-filtro" role="group" aria-label="Filtrar por categoria">${[['', 'Todas'], ...CAD.categorias.map(c => [c.id, c.nome, c.cor]), ['-', 'Sem categoria']].map(([id, nome, cor]) => `<button type="button" class="cat-chip ${cor ? 'cat-' + cor : ''} ${CAD.fCat === id ? 'on' : ''}" data-fcat="${esc(id)}">${esc(nome)} <small>${id ? CAD.locais.filter(L => !L.pai || !CAD.locais.some(x => x.id === L.pai)).filter(L => casaCategoria(L.nome, id)).length : ''}</small></button>`).join('')}</div>` : ''}</div>
      <div class="tablewrap"><table><thead><tr><th class="nosort" style="width:28px"></th><th class="nosort">Local</th><th class="nosort">Endereço</th><th class="nosort">Entregas</th><th class="nosort"></th></tr></thead><tbody id="lcLista"></tbody></table></div>`}
    </div>
    ${CAD.locais.length ? `<div class="panel" data-recolher="locais-mapa">
      <div class="head-row"><h2>${IC('local')} Mapa dos locais</h2></div>
      <div id="lcMapa"><p class="muted">Carregando o mapa…</p></div>
    </div>` : ''}
    <div class="panel" data-recolher="locais-usados">
      <div class="head-row"><h2>${TX('locais.usados')}</h2></div>
      <p class="muted">${TX('locais.usadosAjuda')}</p>
      ${!usados.size ? '<p class="muted">Nenhuma entrega com local.</p>' : `
      <div class="filters"><label>Buscar <input type="search" id="luQ" value="${esc(CAD.qUsado || '')}" placeholder="nome do local, SELB..." style="min-width:220px"></label>
        <label>Mostrar <select id="luMostra">${FILTROS_USADOS.map(([v, t, f]) => `<option value="${v}" ${(CAD.fUsado || '') === v ? 'selected' : ''}>${t}${v ? ` (${[...usados.values()].filter(f).length})` : ''}</option>`).join('')}</select></label>
        <span class="muted" id="luN"></span>
        <button class="btn ghost small" id="luCadTodos" hidden>${IC('mais')}Cadastrar os sem cadastro</button></div>
      <div class="tablewrap"><table><thead><tr><th class="nosort" style="width:28px"></th><th class="nosort">Local</th><th class="nosort">Entregas</th><th class="nosort">SELBs</th><th class="nosort">Última</th><th class="nosort"></th></tr></thead><tbody id="lcUsados"></tbody></table></div>`}
    </div>`;
  const contaNome = nome => [...usados.values()].filter(u => nrm(u.nome) === nrm(nome)).reduce((a, u) => a + u.n, 0);
  const vincDe = L => [...RB.selbsCad.values()].filter(c => c.local && nrm(c.local) === nrm(L.nome)).map(c => c.selb);
  const subsDe = L => CAD.locais.filter(x => x.pai === L.id).sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR', { numeric: true }));
  const raiz = L => !L.pai || !CAD.locais.some(x => x.id === L.pai);
  const abertos = CAD.abertos || (CAD.abertos = lerSetLocal('lcAbertos')); // principais com as salas à mostra
  const linhaLocal = (L, P, comSeta = false, aberto = false) => {
    const n = contaNome(L.nome), subs = P ? [] : subsDe(L), nSubs = subs.reduce((a, x) => a + contaNome(x.nome), 0);
    const end = enderecoTxt(L);
    return `<tr class="${P ? 'lc-sub' : subs.length ? 'lc-pai' : ''}"><td>${cb(L.nome)}</td>
      <td>${P ? '<span class="lc-ramo">└</span>' : ''}${comSeta && subs.length ? `<button type="button" class="rc-tog lc-tog" data-tog="${esc(L.id)}" aria-expanded="${aberto}" title="${aberto ? 'Minimizar' : 'Expandir'} as salas" aria-label="${aberto ? 'Minimizar' : 'Expandir'} as salas de ${esc(L.nome)}"></button>` : ''}<b>${esc(L.nome)}</b> ${catBadge(categoriaDoLocal(L.nome), !catPorId(L.categoria))}${subs.length ? ` <span class="badge">${subs.length} ${subs.length === 1 ? 'sala' : 'salas'}</span>` : ''}${L.referencia ? `<br><small>${esc(L.referencia)}</small>` : ''}</td>
      <td>${end ? esc(end) : P && enderecoTxt(P) ? `<span class="muted">${esc(enderecoTxt(P))} (do principal)</span>` : '<span class="muted">sem endereço</span>'}${L.obs ? `<br><small>${esc(L.obs)}</small>` : ''}</td>
      <td>${n ? `<button class="linklike" data-ver="${esc(L.nome)}">${n}</button>` : '0'}${vincDe(L).length ? ` <small class="muted" title="SELBs vinculados: ${esc(vincDe(L).join(', '))}">· ${vincDe(L).length} SELB${vincDe(L).length > 1 ? 's' : ''} vinculado${vincDe(L).length > 1 ? 's' : ''}</small>` : ''}${nSubs ? ` <small class="muted" title="entregas nas salas/sublocais">+${nSubs} nas salas</small>` : ''}</td>
      <td class="acoes">${P ? `<button class="btn ghost small" data-solta="${esc(L.id)}" title="Deixa de ser sala de ${esc(P.nome)}">Desvincular</button>` : ''}
        ${posicaoDoLocal(L) || end || (P && enderecoTxt(P)) ? botaoGps(L.nome) : ''}
        <a class="btn ghost small" href="#receb/locais~${esc(L.id)}">Editar</a>
        <button class="btn ghost small perigo" data-excluir="${esc(L.id)}">Excluir</button></td></tr>`;
  };
  const atualizarSel = () => {
    $('#lcUnificar').disabled = sel.size < 2;
    $('#lcCategorizar').disabled = !sel.size;
    $('#lcCategorizar').innerHTML = `${IC('tag')}Definir categoria${sel.size ? ` (${sel.size})` : ''}`;
    $('#lcUnificar').innerHTML = `${IC('local')}Unificar selecionados${sel.size ? ` (${sel.size})` : ''}`;
    el.querySelectorAll('.lc-sel').forEach(c => { c.checked = sel.has(nrm(c.dataset.nome)); });
  };
  const ligarSel = raizEl => raizEl.querySelectorAll('.lc-sel').forEach(c => c.addEventListener('change', () => {
    if (c.checked) sel.add(nrm(c.dataset.nome)); else sel.delete(nrm(c.dataset.nome));
    CAD.selNomes = { ...(CAD.selNomes || {}), [nrm(c.dataset.nome)]: c.dataset.nome };
    atualizarSel();
  }));
  const desenharCad = () => {
    const box = $('#lcLista'); if (!box) return;
    const q = nrm(CAD.qLocal);
    const casa = L => nrm([L.nome, enderecoTxt(L), L.referencia].join(' ')).includes(q);
    const fm = CAD.fMostra || '';
    const paiDe = L => CAD.locais.find(x => x.id === L.pai) || null;
    const testa = {
      semend: L => !enderecoTxt(L) && !(paiDe(L) && enderecoTxt(paiDe(L))), semcat: L => !categoriaDoLocal(L.nome), comsalas: L => subsDe(L).length > 0,
      sala: L => !raiz(L), sement: L => !contaNome(L.nome), vinc: L => vincDe(L).length > 0, semvinc: L => !vincDe(L).length,
    }[fm];
    let html, n;
    if (testa) {
      // filtro ativo: lista plana (salas mostram o principal)
      const lista = CAD.locais.filter(L => testa(L) && (!q || casa(L)) && casaCategoria(L.nome, CAD.fCat)).sort((a, b) => localComPrincipal(a.nome).localeCompare(localComPrincipal(b.nome), 'pt-BR'));
      n = lista.length;
      html = lista.map(L => linhaLocal(L, raiz(L) ? null : paiDe(L))).join('');
    } else {
      // principal aparece se ele ou alguma sala casar com a busca; as salas logo abaixo dele
      const raizes = CAD.locais.filter(raiz).filter(L => (!q || casa(L) || subsDe(L).some(casa)) && casaCategoria(L.nome, CAD.fCat))
        .sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
      n = raizes.length;
      html = raizes.map(L => {
        // busca que casa com uma sala abre o principal dela
        const aberto = abertos.has(L.id) || (q && !casa(L) && subsDe(L).some(casa));
        return linhaLocal(L, null, true, aberto) + (aberto ? subsDe(L).filter(x => !q || casa(L) || casa(x)).map(x => linhaLocal(x, L)).join('') : '');
      }).join('');
    }
    box.innerHTML = html || `<tr><td colspan="5" class="muted">Nenhum local com esse filtro.</td></tr>`;
    $('#lcN').textContent = `${n} local(is)`;
    box.querySelectorAll('[data-ver]').forEach(b => b.addEventListener('click', () => { RB.fLocal = b.dataset.ver; RB.fSelb = ''; RB.q = ''; location.hash = 'receb'; }));
    box.querySelectorAll('[data-tog]').forEach(b => b.addEventListener('click', () => {
      const id = b.dataset.tog; abertos.has(id) ? abertos.delete(id) : abertos.add(id); gravarSetLocal('lcAbertos', abertos); desenharCad();
    }));
    box.querySelectorAll('[data-excluir]').forEach(b => b.addEventListener('click', async () => {
      const L = CAD.locais.find(x => x.id === b.dataset.excluir);
      const subs = subsDe(L).length;
      if (!confirm(`Excluir o cadastro de "${L.nome}"? As entregas não são alteradas.${subs ? ` As ${subs} sala(s) dele viram locais principais.` : ''}`)) return;
      const r = await api('api/receb-locais/' + L.id, { method: 'DELETE' }).catch(() => null);
      if (!r || !r.ok) return alert('Não foi possível excluir.');
      renderLocais();
    }));
    box.querySelectorAll('[data-solta]').forEach(b => b.addEventListener('click', async () => {
      const L = CAD.locais.find(x => x.id === b.dataset.solta);
      const r = await api('api/receb-locais/' + L.id, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...L, pai: '' }) }).catch(() => null);
      if (!r || !r.ok) return alert('Não foi possível desvincular.');
      renderLocais();
    }));
    ligarSel(box); atualizarSel();
  };
  $('#lcNovo').addEventListener('click', () => { location.hash = 'receb/locais~novo'; });
  $('#lcCats').addEventListener('click', async () => { if (await gerenciarCategorias()) renderLocais(editarId); });
  $('#lcPadrao').addEventListener('click', async () => { if (await enderecoPadrao()) renderLocais(editarId); });
  el.querySelectorAll('[data-fcat]').forEach(b => b.addEventListener('click', () => {
    CAD.fCat = b.dataset.fcat; el.querySelectorAll('[data-fcat]').forEach(x => x.classList.toggle('on', x === b)); desenharCad();
  }));
  $('#lcCategorizar').addEventListener('click', async () => {
    if (!CAD.categorias.length) { if (!(await gerenciarCategorias()) || !CAD.categorias.length) return; }
    const cat = await escolherCategoria(sel.size);
    if (cat === null) return;
    const nomes = [...sel].map(k => (CAD.selNomes || {})[k] || (CAD.locais.find(L => nrm(L.nome) === k) || {}).nome || k);
    const r = await api('api/receb-locais/categorizar', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ nomes, categoria: cat }) }).catch(() => null);
    if (!r || !r.ok) { const er = r ? (await r.json().catch(() => ({}))).erro : ''; return alert('Não foi possível aplicar: ' + (er || 'servidor indisponível.')); }
    sel.clear(); renderLocais(editarId);
  });
  $('#lcUnificar').addEventListener('click', async () => {
    const nomes = [...sel].map(k => (CAD.selNomes || {})[k] || (CAD.locais.find(L => nrm(L.nome) === k) || {}).nome || k);
    const r = await escolherPrincipal(nomes, nomesSug);
    if (!r) return;
    const resp = await api('api/receb-locais/unificar', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(r) }).catch(() => null);
    if (!resp || !resp.ok) { const er = resp ? (await resp.json().catch(() => ({}))).erro : ''; return alert('Não foi possível unificar: ' + (er || 'servidor indisponível.')); }
    const j = await resp.json();
    sel.clear();
    alert(`${j.n} local(is) agora são salas/sublocais de “${j.principal.nome}”.`);
    renderLocais();
  });
  if ($('#lcQ')) $('#lcQ').addEventListener('input', e => { CAD.qLocal = e.target.value; desenharCad(); });
  if ($('#lcMostra')) $('#lcMostra').addEventListener('change', e => { CAD.fMostra = e.target.value; desenharCad(); });
  if ($('#lcExpandir')) {
    $('#lcExpandir').addEventListener('click', () => { CAD.locais.filter(L => CAD.locais.some(x => x.pai === L.id)).forEach(L => abertos.add(L.id)); gravarSetLocal('lcAbertos', abertos); desenharCad(); });
    $('#lcRecolher').addEventListener('click', () => { abertos.clear(); gravarSetLocal('lcAbertos', abertos); desenharCad(); });
  }
  ligarRecolhiveis(el);
  // locais usados nas entregas: busca + filtro "Mostrar"
  const desenharUsados = () => {
    const box = $('#lcUsados'); if (!box) return;
    const q = nrm(CAD.qUsado || ''), f = (FILTROS_USADOS.find(x => x[0] === (CAD.fUsado || '')) || FILTROS_USADOS[0])[2];
    const lista = [...usados.values()].filter(u => f(u) && (!q || nrm([u.nome, localComPrincipal(u.nome), ...u.selbs].join(' ')).includes(q))).sort((a, b) => b.n - a.n);
    $('#luN').textContent = `${lista.length} de ${usados.size}`;
    const semCad = lista.filter(u => !localCadastrado(u.nome));
    $('#luCadTodos').hidden = !semCad.length;
    $('#luCadTodos').innerHTML = `${IC('mais')}Cadastrar os sem cadastro (${semCad.length})`;
    box.innerHTML = lista.map(u => {
      const cad = localCadastrado(u.nome), pr = principalDoLocal(u.nome);
      return `<tr><td>${cb(u.nome)}</td><td><b>${esc(u.nome)}</b> ${catBadge(categoriaDoLocal(u.nome))} ${cad ? '<span class="badge ok">cadastrado</span>' : '<span class="badge warn">sem cadastro</span>'}${pr ? `<br><small class="muted">${IC('local')} sala/sublocal de <b>${esc(pr.nome)}</b></small>` : ''}</td>
        <td>${u.n}</td><td><small>${[...u.selbs].slice(0, 8).map(esc).join(', ')}${u.selbs.size > 8 ? '…' : ''}</small></td>
        <td class="t">${u.ult ? esc(u.ult.split('-').reverse().join('/')) : '—'}</td>
        <td class="acoes">${cad ? '' : `<button class="btn ghost small" data-cad="${esc(u.nome)}">Cadastrar</button>`}
          <button class="btn ghost small" data-corr="${esc(u.nome)}">Corrigir para…</button>
          <button class="btn ghost small perigo" data-apagar="${esc(u.nome)}">Apagar</button></td></tr>`;
    }).join('') || `<tr><td colspan="6" class="muted">Nenhum local com esse filtro.</td></tr>`;
    ligarSel(box); atualizarSel();
    ligarUsados(box);
  };
  if ($('#luQ')) {
    $('#luQ').addEventListener('input', e => { CAD.qUsado = e.target.value; desenharUsados(); });
    $('#luMostra').addEventListener('change', e => { CAD.fUsado = e.target.value; desenharUsados(); });
    $('#luCadTodos').addEventListener('click', async e => {
      const q = nrm(CAD.qUsado || ''), f = (FILTROS_USADOS.find(x => x[0] === (CAD.fUsado || '')) || FILTROS_USADOS[0])[2];
      const nomes = [...usados.values()].filter(u => f(u) && !localCadastrado(u.nome) && (!q || nrm([u.nome, ...u.selbs].join(' ')).includes(q))).map(u => u.nome);
      if (!nomes.length || !confirm(`Cadastrar ${nomes.length} local(is) só com o nome (o endereço pode ser completado depois)?\n\n${nomes.slice(0, 15).join('\n')}${nomes.length > 15 ? '\n…' : ''}`)) return;
      e.currentTarget.disabled = true;
      let ok = 0;
      for (const nome of nomes) {
        const r = await api('api/receb-locais', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ nome }) }).catch(() => null);
        if (r && (r.ok || r.status === 409)) ok++;
      }
      alert(`${ok} local(is) cadastrado(s).`); renderLocais();
    });
  }
  const ligarUsados = raizEl => {
  raizEl.querySelectorAll('[data-cad]').forEach(b => b.addEventListener('click', () => { CAD.novoNome = b.dataset.cad; location.hash = 'receb/locais~novo'; }));
  raizEl.querySelectorAll('[data-corr]').forEach(b => b.addEventListener('click', async () => {
    const de = b.dataset.corr;
    const para = await pedirValor({ titulo: 'Corrigir local', rotulo: 'Trocar por', texto: `Troca “${esc(de)}” em todas as entregas.`, sugestoes: nomesSug.filter(v => nrm(v) !== nrm(de)) });
    if (para === null || nrm(para) === nrm(de) && para === de) return;
    const r = await corrigirLote('local', de, para);
    if (r) { alert(`${r.linhas} entrega(s) corrigida(s) em ${r.folhas} folha(s).`); renderLocais(); }
  }));
  raizEl.querySelectorAll('[data-apagar]').forEach(b => b.addEventListener('click', async () => {
    const de = b.dataset.apagar;
    if (!confirm(`Apagar o local “${de}” de todas as entregas? O campo fica vazio e a linha volta para conferência.`)) return;
    const r = await corrigirLote('local', de, '');
    if (r) { alert(`Local apagado de ${r.linhas} entrega(s).`); renderLocais(); }
  }));
  };
  if (editando) ligarFormLocal(editando);
  desenharCad();
  const desenharMapa = () => { if ($('#lcMapa') && !$('#lcMapa').closest('.panel').classList.contains('recolhido')) painelMapaLocais($('#lcMapa'), L => casaCategoria(L.nome, CAD.fCat)); };
  desenharMapa();
  el.querySelectorAll('[data-fcat]').forEach(b => b.addEventListener('click', desenharMapa));
  const tog = el.querySelector('[data-recolher="locais-mapa"] .rc-tog');
  if (tog) tog.addEventListener('click', () => setTimeout(desenharMapa, 50));
  desenharUsados();
  atualizarSel();
}

// ---------------------------------------------------------------- recolher/expandir (lembra no navegador)
function lerSetLocal(chave) { try { return new Set(JSON.parse(localStorage.getItem(chave) || '[]')); } catch { return new Set(); } }
function gravarSetLocal(chave, set) { try { localStorage.setItem(chave, JSON.stringify([...set])); } catch { /* sem storage */ } }
// painéis com data-recolher="chave": botão de seta no título recolhe o conteúdo (fica só o título)
function ligarRecolhiveis(raiz) {
  const recolhidos = lerSetLocal('painelRecolhido');
  raiz.querySelectorAll('[data-recolher]').forEach(p => {
    const k = p.dataset.recolher, cab = p.querySelector(':scope > .head-row, :scope > legend');
    if (!cab || cab.querySelector('.rc-tog')) return;
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'rc-tog';
    const aplicar = () => { const fechado = recolhidos.has(k); p.classList.toggle('recolhido', fechado); b.setAttribute('aria-expanded', String(!fechado)); b.title = fechado ? 'Expandir' : 'Minimizar'; b.setAttribute('aria-label', b.title); };
    b.addEventListener('click', e => { e.preventDefault(); recolhidos.has(k) ? recolhidos.delete(k) : recolhidos.add(k); gravarSetLocal('painelRecolhido', recolhidos); aplicar(); });
    cab.prepend(b); aplicar();
  });
}

// IP: o campo já vem com o começo da rede; repetidos são bloqueados
const IP_PREFIXO = '192.168.';
// IP repetido só conta na mesma rede: a da Central, ou a mesma unidade (coletor)
const donoDoIp = (ip, exceto = '', coletor = '') => ip ? [...RB.selbsCad.values()].find(x => x.ip === ip && (x.coletor || '') === (coletor || '') && kSelb(x.selb) !== kSelb(exceto || '')) || null : null;
const ipsRepetidos = () => { const n = new Map(); for (const x of RB.selbsCad.values()) if (x.ip) n.set(chaveImp(x), (n.get(chaveImp(x)) || 0) + 1); return new Set([...n].filter(([, q]) => q > 1).map(([ip]) => ip)); };

// filtros "Mostrar" da aba Locais: [valor, rótulo, teste]
const FILTROS_USADOS = [
  ['', 'todos', () => true],
  ['semcad', 'sem cadastro', u => !localCadastrado(u.nome)],
  ['cad', 'cadastrados', u => !!localCadastrado(u.nome)],
  ['semcat', 'sem categoria', u => !categoriaDoLocal(u.nome)],
  ['semend', 'sem endereço', u => { const L = localCadastrado(u.nome), P = principalDoLocal(u.nome); return !(L && enderecoTxt(L)) && !(P && enderecoTxt(P)); }],
  ['sala', 'salas (sublocais)', u => !!principalDoLocal(u.nome)],
  ['naosala', 'não são salas', u => !principalDoLocal(u.nome)],
];
const FILTROS_CAD = [
  ['', 'todos'], ['semend', 'sem endereço'], ['semcat', 'sem categoria'], ['comsalas', 'com salas'], ['sala', 'salas (sublocais)'],
  ['sement', 'sem entregas'], ['vinc', 'com SELB vinculado'], ['semvinc', 'sem SELB vinculado'],
];

// janela "Unificar": escolhe qual dos marcados é o principal (ou outro nome); os demais viram salas dele
function escolherPrincipal(nomes, sugestoes) {
  return new Promise(resolve => {
    const d = document.createElement('dialog');
    d.className = 'dlg';
    // sugestão: o nome mais curto costuma ser o principal ("ESCOLA X" de "ESCOLA X SALA 3")
    const pre = [...nomes].sort((a, b) => a.length - b.length)[0];
    d.innerHTML = `<form method="dialog"><h2>Unificar locais</h2>
      <p>Qual é o <b>local principal</b>? Os outros viram salas/sublocais dele.</p>
      <div class="lc-esc">${nomes.map(n => `<label class="chk"><input type="radio" name="lcP" value="${esc(n)}" ${n === pre ? 'checked' : ''}> ${esc(n)}</label>`).join('')}
        <label class="chk"><input type="radio" name="lcP" value=""> outro local: <input id="lcPOutro" list="lcPDl" placeholder="nome do local principal" autocomplete="off"></label></div>
      <datalist id="lcPDl">${sugestoes.filter(v => !nomes.some(n => nrm(n) === nrm(v))).map(v => `<option value="${esc(v)}">`).join('')}</datalist>
      <div class="dlg-actions"><button class="btn ghost" value="x" formnovalidate>Cancelar</button><button class="btn" value="ok">Unificar</button></div></form>`;
    document.body.appendChild(d);
    d.querySelector('#lcPOutro').addEventListener('focus', () => { d.querySelector('input[name="lcP"][value=""]').checked = true; });
    d.addEventListener('close', () => {
      const v = d.querySelector('input[name="lcP"]:checked').value || d.querySelector('#lcPOutro').value.trim();
      d.remove();
      resolve(d.returnValue === 'ok' && v ? { principal: v, sublocais: nomes.filter(n => nrm(n) !== nrm(v)) } : null);
    });
    d.showModal();
  });
}

function formLocal(L) {
  // local novo: cidade, UF e CEP do endereço padrão
  const P = !L.id ? CAD.padroes || {} : {};
  const v = k => esc(L[k] || (k === 'nome' && !L.id ? CAD.novoNome || '' : '') || (['cidade', 'cep'].includes(k) && P[k]) || '');
  const uf = L.uf || (!L.id && P.uf) || '';
  const ufs = 'AC AL AP AM BA CE DF ES GO MA MT MS MG PA PB PR PE PI RJ RN RS RO RR SC SP SE TO'.split(' ');
  return `<div class="panel" id="lcForm">
    <div class="head-row"><h2>${L.id ? 'Editar local' : 'Novo local'}</h2>${L.id ? `<a class="btn ghost small" href="#etiquetas~l:${esc(L.id)}" title="Etiqueta QR para a porta do local">${IC('qr')}Etiqueta QR</a>` : ''}</div>
    <div class="rep-grid">
      <label class="full">Nome do local (como aparece nas folhas) <input id="lfNome" value="${v('nome')}" maxlength="160" required></label>
      <div class="full lf-busca"><button type="button" class="btn ghost small" id="lfBuscaNome" title="Procura o nome no mapa, na cidade do formulário (vazia: na do endereço padrão)">${IC('busca')}Buscar endereço pelo nome</button>
        <small class="muted" id="lfBuscaMsg"></small><div id="lfBuscaRes" class="lf-busca-res"></div></div>
      <label>Categoria <select id="lfCategoria"><option value="">— sem categoria${L.pai ? ' (usa a do principal)' : ''} —</option>
        ${CAD.categorias.map(c => `<option value="${esc(c.id)}" ${L.categoria === c.id ? 'selected' : ''}>${esc(c.nome)}</option>`).join('')}</select></label>
      <label>Sala / sublocal de <select id="lfPai"><option value="">— nenhum: é um local principal —</option>
        ${CAD.locais.filter(x => !x.pai && x.id !== L.id).sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR')).map(x => `<option value="${esc(x.id)}" ${L.pai === x.id ? 'selected' : ''}>${esc(x.nome)}</option>`).join('')}</select></label>
      <label>CEP <input id="lfCep" value="${v('cep')}" maxlength="9" inputmode="numeric" placeholder="00000-000"><small class="lf-cep-msg muted" id="lfCepMsg"></small></label>
      <label class="full">Logradouro <input id="lfLogradouro" value="${v('logradouro')}" maxlength="200" placeholder="Rua, avenida..."></label>
      <label>Número <input id="lfNumero" value="${v('numero')}" maxlength="20"></label>
      <label>Complemento <input id="lfComplemento" value="${v('complemento')}" maxlength="120" placeholder="sala, andar, bloco..."></label>
      <label>Bairro <input id="lfBairro" value="${v('bairro')}" maxlength="120"></label>
      <label>Cidade <input id="lfCidade" value="${v('cidade')}" maxlength="120"></label>
      <label>UF <select id="lfUf"><option value=""></option>${ufs.map(u => `<option ${uf === u ? 'selected' : ''}>${u}</option>`).join('')}</select></label>
      <label class="full">Ponto de referência <input id="lfReferencia" value="${v('referencia')}" maxlength="300"></label>
      <label class="full">Observações <textarea id="lfObs" rows="2" maxlength="1000">${v('obs')}</textarea></label>
    </div>
    ${L.id ? '<div id="lfMapa" class="lf-mapa"></div>' : '<p class="muted"><small>Depois de salvar, a posição no mapa é procurada pelo endereço (dá para ajustar aqui).</small></p>'}
    <div class="dlg-actions"><a class="btn ghost" href="#receb/locais">Cancelar</a><button class="btn" id="lfSalvar">Salvar local</button></div>
  </div>`;
}
// preenche no formulário do local os campos de endereço que estão vazios; devolve os nomes preenchidos
const CAMPO_END_TXT = { logradouro: 'rua', numero: 'número', bairro: 'bairro', cidade: 'cidade', uf: 'UF', cep: 'CEP' };
function preencherEndereco(partes, forcar = []) {
  const feitos = [];
  for (const [k, txt] of Object.entries(CAMPO_END_TXT)) {
    const el = document.getElementById('lf' + k[0].toUpperCase() + k.slice(1)), v = partes && partes[k];
    if (!el || !v || (el.value.trim() && !forcar.includes(k))) continue;
    el.value = v; feitos.push(txt);
    el.classList.remove('sf-preenchido'); void el.offsetWidth; el.classList.add('sf-preenchido');
  }
  return feitos;
}
function ligarFormLocal(L) {
  if (L.id && $('#lfMapa')) previaMapaLocal($('#lfMapa'), L);
  CAD.novoNome = '';
  $('#lcForm').scrollIntoView({ block: 'start' });
  $('#lfNome').focus();
  ligarBuscaNome(L);
  // CEP completo: busca rua, bairro, cidade e UF (só preenche o que estiver vazio)
  let ultimoCep = '';
  $('#lfCep').addEventListener('input', async e => {
    const d = e.target.value.replace(/\D/g, '').slice(0, 8); e.target.value = d.length > 5 ? d.slice(0, 5) + '-' + d.slice(5) : d;
    const msg = $('#lfCepMsg');
    if (d.length !== 8 || d === ultimoCep) { if (d.length !== 8) msg.textContent = ''; return; }
    ultimoCep = d; msg.textContent = 'Buscando o CEP…';
    const r = await api('api/endereco/cep/' + d).catch(() => null);
    const j = r ? await r.json().catch(() => ({})) : {};
    if (!r || !r.ok) { msg.textContent = r && r.status === 404 ? 'CEP não encontrado.' : 'Não foi possível consultar o CEP' + (r ? '' : ' (sem conexão)') + '.'; return; }
    const feitos = preencherEndereco(j);
    msg.textContent = feitos.length ? `Preenchido pelo CEP: ${feitos.join(', ')}.` : 'CEP encontrado (os campos já estavam preenchidos).';
  });
  $('#lfSalvar').addEventListener('click', async e => {
    const corpo = {};
    for (const k of ['nome', 'cep', 'logradouro', 'numero', 'complemento', 'bairro', 'cidade', 'uf', 'referencia', 'obs', 'pai', 'categoria']) corpo[k] = $('#lf' + k[0].toUpperCase() + k.slice(1)).value.trim();
    if (!corpo.nome) { alert('Informe o nome do local.'); return $('#lfNome').focus(); }
    e.target.disabled = true;
    const r = await api('api/receb-locais' + (L.id ? '/' + L.id : ''), { method: L.id ? 'PUT' : 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo) }).catch(() => null);
    e.target.disabled = false;
    if (!r || !r.ok) { const er = r ? (await r.json().catch(() => ({}))).erro : ''; return alert('Não foi possível salvar: ' + (er || 'servidor indisponível.')); }
    // local novo com lugar escolhido na busca pelo nome: grava a posição achada
    const pos = CAD.posNova; CAD.posNova = null;
    if (!L.id && pos) { const novo = await r.json().catch(() => null); if (novo && novo.id) await api(`api/receb-locais/${novo.id}/posicao`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(pos) }).catch(() => null); }
    // renomeou um local cadastrado: oferece atualizar as entregas com o nome antigo
    if (L.id && L.nome && nrm(L.nome) !== nrm(corpo.nome) && confirm(`Trocar também “${L.nome}” por “${corpo.nome}” nas entregas já registradas?`)) await corrigirLote('local', L.nome, corpo.nome);
    location.hash = 'receb/locais';
  });
}

// busca pelo nome do local no mapa (escola, UBS...): mostra os lugares achados; escolher um preenche o endereço e a posição
function ligarBuscaNome(L) {
  CAD.posNova = null;
  const msg = $('#lfBuscaMsg'), box = $('#lfBuscaRes');
  const buscar = async (b, todo) => {
    const q = $('#lfNome').value.trim();
    if (q.length < 3) { alert('Digite o nome do local (ao menos 3 letras).'); return $('#lfNome').focus(); }
    // procura na cidade do formulário; vazia, na do endereço padrão (o servidor decide)
    const cidade = $('#lfCidade').value.trim(), uf = $('#lfUf').value;
    b.disabled = true; msg.textContent = 'Procurando no mapa…'; box.innerHTML = '';
    const r = await api('api/endereco/busca?' + new URLSearchParams({ q, ...(cidade ? { cidade, uf } : {}), ...(todo ? { todo: '1' } : {}) })).catch(() => null);
    const j = r ? await r.json().catch(() => ({})) : {};
    b.disabled = false;
    if (!r || !r.ok) { msg.textContent = j.erro || 'Sem conexão com o servidor.'; return; }
    const lista = j.resultados || [], onde = j.cidade ? j.cidade + (j.uf ? '/' + j.uf : '') : '';
    msg.textContent = !lista.length ? `Nada encontrado para “${q}”${onde ? ' em ' + onde : ''}.${j.restrito ? '' : ' Tente outro nome ou preencha o endereço.'}`
      : `${lista.length === 1 ? '1 lugar encontrado' : lista.length + ' lugares encontrados'}${onde ? ' em ' + onde : todo ? ' no Brasil' : ''}. Escolha o certo:`;
    // restrito à cidade: dá para procurar no Brasil todo
    const todoBtn = j.restrito ? `<button type="button" class="btn ghost small" id="lfBuscaTodo">${IC('busca')}Buscar em todo o Brasil</button>` : '';
    box.innerHTML = lista.map((x, i) => `<button type="button" class="lf-res" data-i="${i}"><b>${esc(x.nome || x.endereco.split(',')[0])}</b><small class="muted">${esc(x.endereco)}</small></button>`).join('')
      + (lista.length || todoBtn ? `<div class="filters" style="margin:0">${lista.length ? '<button type="button" class="btn ghost small" id="lfBuscaFechar">Nenhum destes</button>' : ''}${todoBtn}</div>` : '');
    if ($('#lfBuscaFechar')) $('#lfBuscaFechar').onclick = () => { box.innerHTML = ''; msg.textContent = ''; };
    if ($('#lfBuscaTodo')) $('#lfBuscaTodo').onclick = e2 => buscar(e2.currentTarget, true);
    box.querySelectorAll('.lf-res').forEach(el => el.addEventListener('click', async () => {
      const x = lista[+el.dataset.i], p = x.partes || {};
      // campos já digitados e diferentes: pergunta antes de trocar
      const diferentes = Object.keys(CAMPO_END_TXT).filter(k => { const c = document.getElementById('lf' + k[0].toUpperCase() + k.slice(1)); return p[k] && c && c.value.trim() && nrm(c.value) !== nrm(p[k]); });
      const forcar = diferentes.length && confirm(`Trocar ${diferentes.map(k => CAMPO_END_TXT[k]).join(', ')} pelo endereço encontrado?\n\n${x.endereco}`) ? diferentes : [];
      // o endereço digitado não é do lugar: o ponto do mapa pode não bater; troca o número também
      if (forcar.includes('logradouro') && !p.numero && $('#lfNumero').value.trim()) $('#lfNumero').value = '';
      const feitos = preencherEndereco(p, forcar);
      box.innerHTML = '';
      msg.innerHTML = `${IC('check')} <b>${esc(x.nome)}</b> — ${feitos.length ? 'preenchido: ' + esc(feitos.join(', ')) : 'o endereço já estava preenchido'}. Posição no mapa marcada${L.id ? '' : ' ao salvar'}.`;
      const pos = { lat: x.lat, lon: x.lon, fonte: 'manual', achado: x.endereco, partes: p };
      if (L.id && $('#lfMapa') && $('#lfMapa').gravarPosicao) await $('#lfMapa').gravarPosicao(pos);
      else CAD.posNova = pos;
    }));
  };
  $('#lfBuscaNome').addEventListener('click', e => buscar(e.currentTarget, false));
}
