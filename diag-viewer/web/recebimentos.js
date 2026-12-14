'use strict';
/*
  Módulo "Recebimentos" (folhas de entrega assinadas: SELB, DATA, LOCAL, CPF, NOME): modelo da folha, itens entregues,
  lista/controle das folhas e o editor de uma folha (nova ou existente), com salvar e envio de exemplos para o OCR.
  A importação fica em receb-importar.js e a leitura (OCR) em receb-leitura.js.
  Depende de comum.js, servidor.js, modulos.js (showModule, needServer) e receb-ocr.js.
*/

// Modelo da folha: colunas na ordem impressa. "peso" = largura relativa (ajuda a saber se a foto está de cabeça para baixo).
// "ler": coluna digitada (OCR + ajuste manual). As demais (CPF, nome/assinatura) ficam só na imagem da folha.
const FOLHA_MODELO = {
  colunas: [
    { k: 'selb', rotulo: 'SELB', peso: 198, ler: true, wl: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-/., ;+' },
    { k: 'data', rotulo: 'Data', peso: 254, ler: true, wl: '0123456789/.-' },
    { k: 'local', rotulo: 'Local', peso: 786, ler: true, wl: '' },
    { k: 'cpf', rotulo: 'CPF', peso: 340, ler: false },
    { k: 'nome', rotulo: 'Nome', peso: 616, ler: false },
  ],
  cabecalho: true, // primeira linha da grade é o cabeçalho
};
const RB = { folhas: [], q: '', fSelb: '', fLocal: '', cur: null, dirty: false, imp: null, worker: null, carregandoOcr: null, selbsCad: new Map() };

// ---------------------------------------------------------------- itens entregues (suprimentos de impressoras)
// cada SELB é uma impressora/scanner; numa entrega vão tintas/toners por cor e caixa de manutenção
const ITENS = { preto: 'Preto', azul: 'Azul (ciano)', magenta: 'Magenta', amarelo: 'Amarelo', caixa: 'Caixa de manutenção' };
const ITENS_CURTO = { preto: 'P', azul: 'A', magenta: 'M', amarelo: 'Am', caixa: 'Caixa' };
const SUPRIMENTO_TXT = { tinta: 'tinta', toner: 'toner', nenhum: 'sem suprimento' };
const TIPO_EQUIP_TXT = { impressora: 'Impressora', multifuncional: 'Multifuncional', scanner: 'Scanner', outro: 'Outro' };
const cadSelb = selb => RB.selbsCad.get(RecebOCR.chaveSelb(selb)) || null;
// toda impressora usa caixa de manutenção; scanner (sem suprimento) não
const usaCaixa = c => !c || (c.tipo !== 'scanner' && c.suprimento !== 'nenhum');
const ipValido = ip => /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.test(ip) && ip.split('.').every(n => +n <= 255);
// suprimentos que o SELB usa (pelo cadastro; sem cadastro, todas as opções)
function suprimentosDe(selb) {
  const c = cadSelb(selb);
  if (!c) return ['preto', 'azul', 'magenta', 'amarelo', 'caixa'];
  return [...c.cores, ...(usaCaixa(c) ? ['caixa'] : [])];
}
const nomeSuprimento = (item, tipo) => item === 'caixa' ? ITENS.caixa : `${tipo === 'toner' ? 'Toner' : 'Tinta'} ${ITENS[item].toLowerCase()}`;
const resumoEquip = (c, comIp = true) => !c ? '' : [TIPO_EQUIP_TXT[c.tipo], [c.marca, c.modelo].filter(Boolean).join(' '), c.suprimento === 'nenhum' ? '' : c.cor === 'pb' ? 'preto' : 'colorida', SUPRIMENTO_TXT[c.suprimento], comIp && c.ip ? 'IP ' + c.ip : ''].filter(Boolean).join(' · ');
// bolinhas coloridas com quantidade (lista, aba SELBs)
function itensHtml(itens, porSelb = true) {
  if (!itens || !itens.length) return '<span class="muted">—</span>';
  const bola = it => `<span class="it-bola it-${it.item}" title="${esc(nomeSuprimento(it.item, it.tipo))}${it.qtd > 1 ? ' × ' + it.qtd : ''}">${it.item === 'caixa' ? IC('caixa') : ''}${it.qtd > 1 ? `<i>${it.qtd}</i>` : ''}</span>`;
  if (!porSelb) return `<span class="it-bolas">${itens.map(bola).join('')}</span>`;
  const g = new Map();
  for (const it of itens) (g.get(it.selb) || g.set(it.selb, []).get(it.selb)).push(it);
  return [...g.entries()].map(([sel, l]) => `<span class="it-grupo">${g.size > 1 ? `<small>${esc(sel)}</small>` : ''}<span class="it-bolas">${l.map(bola).join('')}</span></span>`).join('');
}
const itensTexto = itens => (itens || []).map(it => `${it.selb}: ${nomeSuprimento(it.item, it.tipo)}${it.qtd > 1 ? ' x' + it.qtd : ''}`).join('; ');
async function carregarSelbsCad() {
  const r = await api('api/receb-selbs').catch(() => null);
  const lista = r && r.ok ? await r.json() : [];
  RB.selbsCad = new Map(lista.map(c => [RecebOCR.chaveSelb(c.selb), c]));
  return lista;
}
const COLS = FOLHA_MODELO.colunas;
// o que aparece na tela e é digitado, na ordem de exibição
// SELB: uma entrega pode ter vários ("A123, A124")
const selbsDe = v => RecebOCR.separarSelbs(v);
const normSelbs = v => RecebOCR.juntarSelbs(selbsDe(String(v || '').toUpperCase()));
const CAMPOS = ['local', 'selb', 'data'].map(k => COLS.find(c => c.k === k)).filter(c => c && c.ler);
const NA_IMAGEM = COLS.filter(c => !c.ler).map(c => c.rotulo).join(' e ');
const dataOk = v => !v || RecebOCR.limparData(v).ok;

// ================================================================== lista / controle
async function renderReceb(arg) {
  const el = $('#mod-receb');
  if (RB.dirty && RB.cur && (arg || '').split('~')[0] !== RB.cur.id && !confirm('Há alterações não salvas na folha. Sair mesmo assim?')) {
    history.replaceState(null, '', '#receb/' + (RB.cur.id || 'importar')); return;
  }
  RB.dirty = false; RB.cur = null;
  if (arg === 'importar') return renderImportar();
  if (arg === 'manual') return renderEntregaManual();
  if (arg && arg.split('~')[0] === 'selbs') return renderSelbs(arg.split('~').slice(1).join('~'));
  if (arg === 'treino') return renderTreino();
  if (arg === 'textos') return renderTextosReceb();
  if (arg === 'suprimentos') return renderSuprimentosResumo();
  if (arg === 'trocas') return renderTrocasPagina();
  if (arg === 'intensivo') return renderIntensivoPagina();
  if (arg === 'contadores') return renderContadoresPagina();
  if (arg === 'unidades') return renderUnidades();
  if (arg === 'codigos') return renderCodigosPagina();
  if (arg && arg.split('~')[0] === 'relatorio-trocas') return renderRelatorioTrocas(arg.split('~').slice(1).join('~'));
  if (arg === 'estoque') return renderEstoque();
  if (arg && arg.split('~')[0] === 'impressoras') return renderImpressoras(arg.split('~').slice(1).join('~'));
  if (arg && arg.split('~')[0] === 'locais') return renderLocais(arg.split('~')[1] || '');
  if (arg) { const [fid, n] = arg.split('~'); return abrirFolha(fid, +n || 0); }
  RB.imp = null;
  el.innerHTML = abasReceb('entregas') + '<div class="panel">Carregando...</div>';
  if (!(await needServer(el, { offline: true }))) return; // a lista de entregas abre com a cópia guardada
  const [r] = await Promise.all([api('api/recebimentos?linhas=1').catch(() => null), carregarLocais(), carregarSelbsCad()]);
  RB.folhas = r && r.ok ? await r.json() : [];
  const regs = RB.folhas.flatMap(f => f.linhas.map(l => ({ ...l, folha: f })));
  const pend = regs.filter(l => !l.revisado).length;
  // entregas manuais (assinadas no celular) não são folhas: entram só na lista de recebimentos
  const folhasOcr = RB.folhas.filter(f => !f.manual), nManuais = RB.folhas.length - folhasOcr.length;
  el.innerHTML = abasReceb('entregas') + `
    <div class="panel">
      <div class="head-row"><h2>${TX('entregas.folhas')}</h2><div class="filters" style="margin:0"><a class="btn ghost" href="#receb/manual">${IC('mais')}${TX('entregas.manual')}</a><a class="btn" href="#receb/importar">${TX('entregas.importar')}</a></div></div>
      <div class="stats">
        ${statHtml(folhasOcr.length, 'folhas', 'arquivo', '')}
        ${nManuais ? statHtml(nManuais, 'entregas manuais', 'check', 'ok') : ''}
        ${statHtml(regs.length, 'recebimentos registrados', 'lista', 'violeta')}
        ${statHtml(regs.reduce((a, l) => a + selbsDe(l.selb).length, 0), 'SELBs entregues', 'tag', 'ok')}
        ${statHtml(regs.reduce((a, l) => a + (l.itens || []).reduce((b, it) => b + it.qtd, 0), 0), 'tintas, toners e caixas', 'caixa', 'violeta')}
        ${statHtml(pend, 'linhas não conferidas', 'alerta', pend ? 'bad' : '')}
      </div>
      ${!folhasOcr.length ? vazioHtml('caixa', 'Nenhuma folha ainda', 'Clique em "Importar folhas", escolha as fotos, digitalizações ou PDFs e confira o que o OCR leu. Para registrar uma entrega na hora, com assinatura no celular, use "Nova entrega manual".') : `
      <div class="tablewrap" style="max-height:34vh"><table class="clickable"><thead><tr><th class="nosort">Folha</th><th class="nosort">Data</th><th class="nosort">Linhas</th><th class="nosort">Conferência</th><th class="nosort">Importada em</th></tr></thead><tbody>
      ${folhasOcr.map(f => `<tr data-folha="${esc(f.id)}"><td><b>${esc(f.titulo || f.id)}</b><br><small class="mono">${esc(f.id)}</small></td>
        <td class="t">${f.dataFolha ? esc(f.dataFolha.split('-').reverse().join('/')) : '—'}</td><td>${f.total}</td>
        <td>${f.pendentes ? `<span class="badge warn">${f.pendentes} a conferir</span>` : '<span class="badge ok">conferida</span>'}</td>
        <td class="t">${fmt(new Date(f.criadoEm)).slice(0, 16)}</td></tr>`).join('')}
      </tbody></table></div>`}
    </div>
    ${regs.length ? `<div class="panel">
      <div class="head-row"><h2>${TX('entregas.lista')}</h2><button class="btn ghost small" id="rbCsv">Exportar CSV</button></div>
      <div class="filters">
        <label>SELB <input type="search" id="rbFSelb" value="${esc(RB.fSelb)}" list="rbDlFSelb" placeholder="todos" style="width:130px" autocomplete="off"></label>
        <label>Local <input type="search" id="rbFLocal" value="${esc(RB.fLocal)}" list="rbDlFLocal" placeholder="todos" style="min-width:220px" autocomplete="off"></label>
        ${CAD.categorias.length ? `<label>Categoria ${selectCategoria('rbFCat', RB.fCat || '')}</label>` : ''}
        <label>Buscar <input type="search" id="rbQ" value="${esc(RB.q)}" placeholder="data, folha..." style="min-width:180px"></label>
        <label class="chk"><input type="checkbox" id="rbPend"> só não conferidos</label>
        <button class="btn ghost small" id="rbLimpar">Limpar filtros</button><span class="muted" id="rbN"></span></div>
      <datalist id="rbDlFSelb">${[...new Set(regs.flatMap(l => selbsDe(l.selb)))].sort().map(v => `<option value="${esc(v)}">`).join('')}</datalist>
      <datalist id="rbDlFLocal">${[...new Set([...regs.map(l => l.local), ...regs.map(l => (principalDoLocal(l.local) || {}).nome)].filter(Boolean))].sort().map(v => `<option value="${esc(v)}">`).join('')}</datalist>
      <p class="muted" id="rbResumo" style="margin:0 0 8px"></p>
      <div id="rbRegs"></div></div>` : ''}`;
  el.querySelectorAll('[data-folha]').forEach(tr => tr.addEventListener('click', () => { location.hash = 'receb/' + tr.dataset.folha; }));
  if (!regs.length) return;
  let filtrados = regs;
  // filtros sem diferenciar acento/maiúscula; SELB ignora espaços e pontuação
  const N = RecebOCR.normalizar, chave = v => N(v).replace(/ /g, '');
  for (const l of regs) { l._busca = N([l.selb, l.data, l.local, l.folha.titulo].join(' ')); l._local = N(localComPrincipal(l.local)); }
  regs.sort((a, b) => String(b.dataIso || b.folha.criadoEm).localeCompare(String(a.dataIso || a.folha.criadoEm)) || a.n - b.n);
  const draw = () => {
    const q = N(RB.q), fs = chave(RB.fSelb), fl = N(RB.fLocal), so = $('#rbPend').checked;
    filtrados = regs.filter(l => (!so || !l.revisado) && (!fs || selbsDe(l.selb).some(x => chave(x).includes(fs))) && (!fl || l._local.includes(fl)) && casaCategoria(l.local, RB.fCat) && (!q || l._busca.includes(q)));
    $('#rbN').textContent = `${filtrados.length} de ${regs.length}`;
    // resumo do filtro: por SELB mostra os locais por onde passou; por local, quantos SELB diferentes
    let resumo = '';
    if ((fs || fl) && filtrados.length) {
      const conta = k => { const m = new Map(); for (const l of filtrados) for (const v of k === 'selb' ? selbsDe(l.selb) : l[k] ? [l[k]] : []) m.set(v, (m.get(v) || 0) + 1); return [...m.entries()].sort((a, b) => b[1] - a[1]); };
      const ult = filtrados[0];
      resumo = fs ? `${filtrados.length} entrega(s) · locais: ${conta('local').map(([v, n]) => `${esc(v)} (${n})`).join(', ') || '—'} · última: ${esc(ult.data || '—')} em ${esc(ult.local || '—')}`
        : `${filtrados.length} entrega(s) · ${conta('selb').length} SELB diferente(s)`;
    }
    $('#rbResumo').innerHTML = resumo;
    $('#rbRegs').innerHTML = `<div class="tablewrap"><table class="clickable"><thead><tr><th class="nosort">Local</th><th class="nosort">SELB</th><th class="nosort">Itens entregues</th><th class="nosort">Data</th><th class="nosort">Folha</th></tr></thead><tbody>
      ${filtrados.slice(0, 1000).map(l => `<tr data-folha="${esc(l.folha.id)}~${l.n}">
        <td>${l.local ? `<button class="linklike" data-filtro="local" data-v="${esc(l.local)}" title="${esc((localCadastrado(l.local) ? enderecoTxt(localCadastrado(l.local)) + ' — ' : '') + 'clique para filtrar por este local')}">${esc(l.local)}</button>${principalDoLocal(l.local) ? `<br><button class="linklike sub-principal" data-filtro="local" data-v="${esc(principalDoLocal(l.local).nome)}" title="Local principal: filtrar por ele e todas as salas">${IC('local')}${esc(principalDoLocal(l.local).nome)}</button>` : ''}` : '—'}</td>
        <td>${selbsDe(l.selb).map(x => `<button class="linklike" data-filtro="selb" data-v="${esc(x)}" title="Filtrar por este SELB">${esc(x)}</button>`).join(', ') || '—'}</td>
        <td>${itensHtml(l.itens)}</td>
        <td class="t">${esc(l.data || '—')}${l.folha.manual && l.folha.manual.hora ? `<br><small>${esc(l.folha.manual.hora)}</small>` : ''}</td>
        <td>${l.folha.manual ? `<span class="badge ok" title="Entrega manual, assinada na tela">${IC('check')} manual</span>${l.nome ? ` <small>${esc(l.nome)}</small>` : ''}${l.folha.pendente ? ' <span class="badge">aguardando envio</span>' : ''}` : `<small>${esc(l.folha.titulo || l.folha.id)} · linha ${l.n}</small>`}${l.revisado ? '' : ' <span class="badge warn">conferir</span>'}</td></tr>`).join('')}
      </tbody></table></div>${filtrados.length > 1000 ? '<p class="muted">Mostrando os primeiros 1000. Refine a busca.</p>' : ''}`;
    $('#rbRegs').querySelectorAll('[data-folha]').forEach(tr => tr.addEventListener('click', () => { location.hash = 'receb/' + tr.dataset.folha; }));
    // clicar no SELB ou no local filtra por ele (em vez de abrir a folha)
    $('#rbRegs').querySelectorAll('[data-filtro]').forEach(b => b.addEventListener('click', e => {
      e.stopPropagation();
      if (b.dataset.filtro === 'selb') { RB.fSelb = b.dataset.v; $('#rbFSelb').value = RB.fSelb; } else { RB.fLocal = b.dataset.v; $('#rbFLocal').value = RB.fLocal; }
      draw();
    }));
  };
  $('#rbQ').addEventListener('input', e => { RB.q = e.target.value; draw(); });
  $('#rbFSelb').addEventListener('input', e => { RB.fSelb = e.target.value; draw(); });
  $('#rbFLocal').addEventListener('input', e => { RB.fLocal = e.target.value; draw(); });
  if ($('#rbFCat')) $('#rbFCat').addEventListener('change', e => { RB.fCat = e.target.value; draw(); });
  $('#rbLimpar').addEventListener('click', () => { RB.q = RB.fSelb = RB.fLocal = RB.fCat = ''; if ($('#rbFCat')) $('#rbFCat').value = ''; $('#rbQ').value = $('#rbFSelb').value = $('#rbFLocal').value = ''; $('#rbPend').checked = false; draw(); });
  $('#rbPend').addEventListener('change', draw);
  $('#rbCsv').addEventListener('click', () => {
    const cel = v => /[";\n]/.test(v) ? `"${String(v).replace(/"/g, '""')}"` : String(v);
    const linhas = [['Local', 'SELB', 'Qtd SELB', 'Itens entregues', 'Qtd itens', 'Data', 'Folha', 'Linha', 'Conferido'].join(';'),
      ...filtrados.map(l => [l.local, l.selb, selbsDe(l.selb).length, itensTexto(l.itens), (l.itens || []).reduce((a, it) => a + it.qtd, 0), l.data, l.folha.titulo || l.folha.id, l.n, l.revisado ? 'sim' : 'não'].map(cel).join(';'))];
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['﻿' + linhas.join('\r\n')], { type: 'text/csv;charset=utf-8' }));
    a.download = `recebimentos${RB.fSelb ? '-selb-' + chave(RB.fSelb) : ''}-${new Date().toISOString().slice(0, 10)}.csv`; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  });
  draw();
}

// ================================================================== editor (nova folha ou existente)
function renderFolhaEditor(F, imgs, opt = {}) {
  const el = $('#mod-receb');
  const imp = RB.imp;
  el.innerHTML = `
    <div class="panel ld-bar">
      <div>${opt.nova ? '<a href="#receb" class="btn small ghost">← Recebimentos</a>' : '<a href="#receb" class="btn small ghost">← Recebimentos</a>'}
        <b class="ld-title">${opt.nova ? `Conferir folha${imp && imp.fila.length > 1 ? ` ${imp.i + 1} de ${imp.fila.length}` : ''}` : esc(F.titulo || F.id)}</b>
        ${opt.nova ? '<span class="badge warn">ainda não salva</span>' : `<small class="mono">${esc(F.id)} · rev. ${F.revisao}</small>`}</div>
      <div class="filters" style="margin:0">
        ${opt.nova ? `<button class="btn ghost" id="rbVoltarAj">${opt.manual ? 'Voltar ao ajuste' : 'Ajustar cantos'}</button>` : `<button class="btn ghost small" id="rbExcluir">Excluir folha</button>`}${opt.fotoOriginal ? `<a class="btn ghost small" href="${opt.fotoOriginal}" target="_blank" rel="noopener">${/#page=/.test(opt.fotoOriginal) ? 'PDF original' : 'Foto original'}</a>` : ''}
        <button class="btn ghost" id="rbTodas">Marcar todas como conferidas</button>
        <button class="btn" id="rbSalvar">${opt.nova ? 'Salvar folha' : 'Salvar'}</button></div>
    </div>
    <div class="panel">
      <div class="rep-grid">
        <label>Identificação da folha <input id="rbTit" value="${esc(F.titulo)}" maxlength="160" placeholder="ex.: Entrega notebooks lote 3"></label>
        <label>Data da folha <input type="date" id="rbData" value="${esc(F.dataFolha)}"></label>
        <label class="full">Observações <textarea id="rbObs" rows="2" maxlength="2000">${esc(F.obs)}</textarea></label>
      </div>
      ${opt.manual ? `<p class="note info">Lançamento manual: digite ${CAMPOS.map(c => c.rotulo).join(', ')} de cada entrega olhando a imagem abaixo. Linhas sem nada preenchido são descartadas ao salvar.</p>` : ''}
      ${opt.nova && !opt.manual && RB.imp && RB.imp.atual && RB.imp.atual.avisoMotor ? `<p class="note">${esc(RB.imp.atual.avisoMotor)}</p>` : ''}
      ${opt.nova && !opt.manual ? `<p class="note info">Lido por: <b>${esc(MOTOR_TXT[RB.imp.atual.motor] || '')}</b>${RB.treino && RB.treino.ativo ? ' · modo treinamento ligado: as linhas conferidas ensinam o sistema' : ''}.<br>${F.linhas.length} linha(s) com escrita de ${opt.nLinhas}. O OCR leu ${CAMPOS.map(c => c.rotulo).join(', ')}: confira com a foto da linha e corrija o que for preciso.
        ${esc(NA_IMAGEM)} não são digitados: ficam na foto da folha. Campos em <span class="bad-txt">vermelho</span> têm baixa confiança ou formato inválido.</p>` : ''}
    </div>
    ${opt.imagem ? `<div class="panel"><div class="head-row"><h2>Folha</h2><small class="muted">clique na imagem para ampliar</small></div>
      <figure class="rb-fig rb-folha"><img class="rb-strip" src="${opt.imagem}" alt="Imagem da folha"></figure></div>` : ''}
    <div class="panel"><div class="head-row"><h2>Linhas</h2><div class="filters" style="margin:0">
        <button class="btn ghost small" id="rbDatas" title="Usa a data da folha nas linhas sem data">Preencher datas vazias</button>
        <button class="btn ghost small" id="rbAdd">Adicionar linha</button></div></div>
      <div id="rbLinhas" class="rb-linhas"></div>
      <datalist id="rbDlLocal"></datalist><datalist id="rbDlSelb"></datalist></div>`;
  const opcoes = k => [...new Set([...F.linhas.map(l => l[k]).filter(Boolean), ...((RB.vocab && RB.vocab[k]) || [])])].slice(0, 500).map(v => `<option value="${esc(v)}">`).join('');
  const listas = () => { $('#rbDlLocal').innerHTML = opcoes('local'); $('#rbDlSelb').innerHTML = opcoes('selb'); };
  if (!RB.vocab) carregarVocab().then(() => { listas(); desenhar(); }).catch(() => {}); // cadastro dos SELBs: redesenha os itens
  const marcarSujo = () => { RB.dirty = true; };
  const desenhar = () => {
    const box = $('#rbLinhas');
    if (!F.linhas.length) { box.innerHTML = '<p class="muted">Nenhuma linha preenchida. Use "Adicionar linha" para digitar.</p>'; return; }
    F.linhas.sort((a, b) => a.n - b.n);
    box.innerHTML = F.linhas.map((l, i) => {
      const campo = c => {
        const v = l[c.k] || '', conf = l.conf && l.conf[c.k], dica = l.dica && l.dica[c.k];
        const ruim = (c.k === 'data' && v && !dataOk(v)) || (conf != null && conf < 60 && !l.revisado) || (dica && dica.tipo !== 'historico' && dica.tipo !== 'histSug' && !l.revisado);
        const lista = c.k === 'local' ? 'rbDlLocal' : c.k === 'selb' ? 'rbDlSelb' : '';
        const quando = dica && dataCurta(dica.quando) ? `, última em ${dataCurta(dica.quando)}` : '';
        const txtDica = !dica ? '' : dica.tipo === 'memoria'
          ? `corrigido pelo treinamento: “${esc(dica.texto)}” já foi corrigido ${dica.n} vez${dica.n > 1 ? 'es' : ''} <button type="button" class="linklike" data-usar="${i}" data-k="${c.k}">usar o lido</button>`
          : dica.tipo === 'corrigida'
          ? `OCR leu “${esc(dica.texto)}” (data impossível) → corrigida; confira <button type="button" class="linklike" data-usar="${i}" data-k="${c.k}">usar o lido</button>`
          : dica.tipo === 'lista'
          ? `OCR leu “${esc(dica.texto)}” → corrigido pela lista <button type="button" class="linklike" data-usar="${i}" data-k="${c.k}">usar “${esc(dica.texto)}”</button>`
          : dica.tipo === 'historico'
          ? `${dica.cadastro ? `preenchido pelo local vinculado ao SELB ${esc(dica.selb)} (cadastro)` : `preenchido pelo histórico do SELB ${esc(dica.selb)} (${dica.vezes} entrega${dica.vezes > 1 ? 's' : ''}${quando})`} — corrija se mudou${dica.texto ? ` <button type="button" class="linklike" data-usar="${i}" data-k="${c.k}">usar o lido “${esc(dica.texto)}”</button>` : ''}`
          : dica.tipo === 'histSug'
          ? `${dica.cadastro ? `local vinculado ao SELB ${esc(dica.selb)}: “${esc(dica.valor)}”` : `histórico do SELB ${esc(dica.selb)}: “${esc(dica.valor)}”${quando}`} <button type="button" class="linklike" data-hist="${i}">usar</button>`
          : `ilegível para o OCR${dica.texto ? ` (leu “${esc(dica.texto)}”)` : ''}: digite olhando a foto`;
        const nSel = c.k === 'selb' ? selbsDe(v).length : 0;
        return `<label class="rb-c rb-${c.k}">${esc(c.rotulo)}${nSel > 1 ? ` <span class="badge" data-nsel>${nSel} SELBs</span>` : ''}${conf != null ? ` <small title="confiança do OCR">${conf}%</small>` : ''}
          <input data-i="${i}" data-k="${c.k}" value="${esc(v)}" class="${ruim ? 'rb-ruim' : ''}" maxlength="${c.k === 'local' ? 160 : c.k === 'selb' ? 300 : 40}" ${lista ? `list="${lista}"` : ''} ${c.k === 'data' ? 'placeholder="dd/mm/aaaa"' : c.k === 'selb' ? 'placeholder="vários: A123, A124"' : ''} autocomplete="off">
          ${txtDica ? `<small class="rb-dica">${txtDica}</small>` : ''}</label>`;
      };
      const src = imgs && imgs[l.n];
      return `<div class="rb-linha ${l.revisado ? 'ok' : ''} ${opt.linha === l.n ? 'rb-alvo' : ''}" data-n="${l.n}">
        <div class="rb-lh"><b>Linha ${l.n}</b>
          <label class="chk"><input type="checkbox" data-rev="${i}" ${l.revisado ? 'checked' : ''}> conferida</label>
          <button class="btn ghost small" data-del="${i}">Remover</button></div>
        <div class="rb-campos">${CAMPOS.map(campo).join('')}</div>
        ${itensEditor(l, i)}
        ${src ? `<figure class="rb-fig"><img class="rb-strip" src="${src}" alt="Foto da linha ${l.n}" title="Clique para ampliar">
          <figcaption>Foto da linha na folha${NA_IMAGEM ? ` (${esc(NA_IMAGEM)})` : ''} · clique para ampliar</figcaption></figure>` : ''}</div>`;
    }).join('');
    box.querySelectorAll('input[data-k]').forEach(inp => inp.addEventListener('input', () => {
      const l = F.linhas[+inp.dataset.i], k = inp.dataset.k;
      l[k] = inp.value; marcarSujo();
      if (l.conf) delete l.conf[k]; // corrigido à mão
      if (l.dica) delete l.dica[k];
      const dc = inp.parentElement.querySelector('.rb-dica'); if (dc) dc.remove(); // corrigido: some o aviso
      inp.classList.remove('rb-ruim');
      if (k === 'data') { const d = RecebOCR.limparData(inp.value); l.dataIso = d.iso; inp.classList.toggle('rb-ruim', !!inp.value && !d.ok); }
    }));
    // Enter vai para o próximo campo (digitação rápida)
    const todos = [...box.querySelectorAll('input[data-k]')];
    todos.forEach((inp, j) => inp.addEventListener('keydown', e => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      if (todos[j + 1]) todos[j + 1].focus(); else $('#rbAdd').click(); // no último campo, Enter cria nova linha
    }));
    box.querySelectorAll('[data-usar]').forEach(b => b.addEventListener('click', e => {
      e.preventDefault();
      const l = F.linhas[+b.dataset.usar], k = b.dataset.k;
      l[k] = l.dica[k].texto; delete l.dica[k]; marcarSujo(); desenhar();
    }));
    box.querySelectorAll('[data-hist]').forEach(b => b.addEventListener('click', e => {
      e.preventDefault();
      const l = F.linhas[+b.dataset.hist], d = l.dica.local;
      l.dica.local = { ...d, tipo: 'historico', texto: l.local }; l.local = d.valor; marcarSujo(); desenhar();
    }));
    // SELB digitado/alterado: busca o local no histórico (sem perder o foco de quem estava digitando)
    // itens entregues: marcar/desmarcar, quantidade, kit completo
    box.querySelectorAll('input[data-it]').forEach(cb => cb.addEventListener('change', () => {
      const l = F.linhas[+cb.dataset.i], { selb, item } = cb.dataset;
      l.itens = (l.itens || []).filter(it => !(it.selb === selb && it.item === item));
      if (cb.checked) {
        const qtd = Math.max(1, Math.min(99, +cb.closest('.it-chip').querySelector('.it-qtd').value || 1));
        l.itens.push({ selb, item, qtd, tipo: item === 'caixa' ? '' : (cadSelb(selb) || {}).suprimento === 'toner' ? 'toner' : 'tinta' });
      }
      cb.closest('.it-chip').classList.toggle('on', cb.checked); marcarSujo();
    }));
    box.querySelectorAll('.it-qtd').forEach(q => q.addEventListener('input', () => {
      const cb = q.closest('.it-chip').querySelector('input[data-it]'), l = F.linhas[+cb.dataset.i];
      const it = (l.itens || []).find(x => x.selb === cb.dataset.selb && x.item === cb.dataset.item);
      if (it) { it.qtd = Math.max(1, Math.min(99, +q.value || 1)); marcarSujo(); }
    }));
    box.querySelectorAll('[data-kit]').forEach(b => b.addEventListener('click', e => {
      e.preventDefault();
      const l = F.linhas[+b.dataset.i], selb = b.dataset.kit, tipo = (cadSelb(selb) || {}).suprimento === 'toner' ? 'toner' : 'tinta';
      const tem = new Set((l.itens || []).filter(it => it.selb === selb).map(it => it.item));
      l.itens = l.itens || [];
      for (const item of suprimentosDe(selb)) if (!tem.has(item)) l.itens.push({ selb, item, qtd: 1, tipo: item === 'caixa' ? '' : tipo });
      marcarSujo(); desenhar();
    }));
    box.querySelectorAll('input[data-k="selb"]').forEach(inp => inp.addEventListener('change', () => {
      const l = F.linhas[+inp.dataset.i];
      const selbAntes = l.selb;
      l.selb = inp.value = normSelbs(inp.value);
      // itens de SELB que saiu da linha deixam de valer
      const meus = new Set(selbsDe(l.selb).map(x => x.toUpperCase()));
      if (l.itens) l.itens = l.itens.filter(it => meus.has(it.selb));
      const lab = inp.closest('label'), nb = lab.querySelector('[data-nsel]'), n = selbsDe(l.selb).length;
      if (nb) nb.remove();
      if (n > 1) { const bd = document.createElement('span'); bd.className = 'badge'; bd.textContent = `${n} SELBs`; bd.setAttribute('data-nsel', ''); lab.firstChild.after(' ', bd); }
      const antes = JSON.stringify([l.local, l.dica && l.dica.local]);
      aplicarHistorico(l, F);
      // redesenha se o local mudou pelo histórico ou se mudaram os SELBs (seção de itens)
      if (JSON.stringify([l.local, l.dica && l.dica.local]) === antes && selbAntes === l.selb) return;
      marcarSujo();
      // "change" dispara no meio da troca de foco: redesenha depois, devolvendo o foco ao campo para onde o usuário foi
      setTimeout(() => {
        const ativo = document.activeElement, foco = ativo && ativo.dataset && ativo.dataset.k ? [ativo.dataset.i, ativo.dataset.k, ativo.selectionStart] : null;
        desenhar();
        if (foco) { const el = box.querySelector(`input[data-i="${foco[0]}"][data-k="${foco[1]}"]`); if (el) { el.focus(); try { el.setSelectionRange(foco[2], foco[2]); } catch { /* sem cursor */ } } }
      }, 0);
    }));
    box.querySelectorAll('input[data-k="data"]').forEach(inp => inp.addEventListener('blur', () => {
      const d = RecebOCR.limparData(inp.value); if (d.ok) { inp.value = d.valor; F.linhas[+inp.dataset.i].data = d.valor; }
    }));
    box.querySelectorAll('.rb-strip').forEach(im => im.addEventListener('click', () => im.closest('.rb-fig').classList.toggle('zoom')));
    const alvo = opt.linha && box.querySelector(`.rb-linha[data-n="${opt.linha}"]`);
    if (alvo) { alvo.scrollIntoView({ block: 'center' }); opt.linha = 0; }
    box.querySelectorAll('[data-rev]').forEach(cb => cb.addEventListener('change', () => {
      F.linhas[+cb.dataset.rev].revisado = cb.checked; cb.closest('.rb-linha').classList.toggle('ok', cb.checked); marcarSujo();
    }));
    box.querySelectorAll('[data-del]').forEach(b => b.addEventListener('click', () => {
      if (!confirm('Remover esta linha?')) return;
      F.linhas.splice(+b.dataset.del, 1); marcarSujo(); desenhar();
    }));
  };
  $('#rbTit').addEventListener('input', e => { F.titulo = e.target.value; marcarSujo(); });
  $('#rbData').addEventListener('input', e => { F.dataFolha = e.target.value; marcarSujo(); });
  $('#rbObs').addEventListener('input', e => { F.obs = e.target.value; marcarSujo(); });
  // adiciona a próxima linha livre e já coloca o cursor nela
  $('#rbAdd').addEventListener('click', () => {
    const usados = new Set(F.linhas.map(l => l.n));
    let n = 1; while (usados.has(n)) n++;
    F.linhas.push(novaLinha(n));
    marcarSujo(); desenhar();
    const inp = $(`#rbLinhas .rb-linha[data-n="${n}"] input[data-k]`); if (inp) { inp.scrollIntoView({ block: 'center' }); inp.focus(); }
  });
  if ($('.rb-folha .rb-strip')) $('.rb-folha .rb-strip').addEventListener('click', e => e.target.closest('.rb-fig').classList.toggle('zoom'));
  $('#rbDatas').addEventListener('click', () => {
    if (!F.dataFolha) return alert('Preencha a "Data da folha" primeiro.');
    const d = RecebOCR.limparData(F.dataFolha.split('-').reverse().join('/'));
    let n = 0;
    F.linhas.forEach(l => { if (!l.data) { l.data = d.valor; l.dataIso = d.iso; if (l.dica) delete l.dica.data; n++; } });
    if (!n) return alert('Nenhuma linha sem data.');
    marcarSujo(); desenhar();
  });
  $('#rbTodas').addEventListener('click', () => { F.linhas.forEach(l => { l.revisado = true; }); marcarSujo(); desenhar(); });
  if ($('#rbVoltarAj')) $('#rbVoltarAj').addEventListener('click', () => { if (confirm('Voltar ao ajuste descarta as correções desta folha. Continuar?')) { RB.dirty = false; RB.cur = null; renderAjuste(); } });
  if ($('#rbExcluir')) $('#rbExcluir').addEventListener('click', async () => {
    if (!confirm('Excluir esta folha e seus registros? (o servidor guarda uma cópia para auditoria)')) return;
    const r = await api('api/recebimentos/' + F.id, { method: 'DELETE' }).catch(() => null);
    if (!r || !r.ok) return alert('Não foi possível excluir.');
    RB.dirty = false; RB.cur = null; location.hash = 'receb';
  });
  $('#rbSalvar').addEventListener('click', async e => {
    const btn = e.target; btn.disabled = true;
    try { opt.nova ? await salvarNova(F) : await salvarExistente(F); } finally { if (document.body.contains(btn)) btn.disabled = false; }
  });
  desenhar(); listas();
}

// modo treinamento: cada campo lido pelo OCR em linha CONFERIDA vira exemplo (leitura original x texto final)
async function enviarExemplos(folhaId, F, recortes) {
  if (!RB.treino || !RB.treino.ativo) return;
  const exemplos = [];
  for (const l of F.linhas) {
    if (!l.revisado || !l.lido) continue;
    for (const c of CAMPOS) {
      if (l.lido[c.k] == null) continue;
      exemplos.push({ chave: `${folhaId}~${l.n}~${c.k}`, campo: c.k, lido: l.lido[c.k], final: l[c.k] || '', motor: l.motor || '',
        conf: l.confLida ? l.confLida[c.k] : (l.conf || {})[c.k], img: recortes && recortes[l.n] ? recortes[l.n][c.k] : undefined });
    }
  }
  if (!exemplos.length) return;
  await api('api/treino/exemplos', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ exemplos }) }).catch(() => null);
}

async function enviarAnexo(id, blob, nome, legenda) {
  const u8 = new Uint8Array(await blob.arrayBuffer());
  const r = await api(`api/recebimentos/${id}/anexos`, { method: 'POST', body: u8, headers: {
    'Content-Type': blob.type, 'X-Nome': encodeURIComponent(nome), 'X-Legenda': encodeURIComponent(legenda), 'X-Sha256': await sha256Hex(u8) } }).catch(() => null);
  return !!(r && r.ok);
}

async function salvarNova(F) {
  const A = RB.imp.atual;
  F.linhas = F.linhas.filter(l => l.escrita || CAMPOS.some(c => (l[c.k] || '').trim()));
  const r = await api('api/recebimentos', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(F) }).catch(() => null);
  if (!r || !r.ok) { const e = r ? (await r.json().catch(() => ({}))).erro : ''; return alert('Não foi possível salvar: ' + (e || 'servidor indisponível.')); }
  const salvo = await r.json();
  // treinamento: recortes por número da linha na folha
  const r0 = FOLHA_MODELO.cabecalho ? 1 : 0, recs = {};
  for (const [row, v] of Object.entries(A.recortes || {})) recs[+row - r0 + 1] = v;
  await enviarExemplos(salvo.id, F, recs);
  // imagem retificada (usada para mostrar os recortes das linhas) + foto original
  // manual: sem retificada; guarda a imagem da folha (útil para PDF, que o navegador não mostra inline)
  const ret = A.manual ? imagemReduzida(A.canvas, 2400) : recorte(A.R, { x: 0, y: 0, w: A.R.w, h: A.R.h }, 0, false);
  const blobRet = await new Promise(ok => ret.toBlob(ok, 'image/jpeg', 0.82));
  const okRet = A.manual ? await enviarAnexo(salvo.id, blobRet, 'folha.jpg', 'Folha (imagem)') : await enviarAnexo(salvo.id, blobRet, 'folha-retificada.jpg', 'Folha retificada');
  // PDF: guarda o arquivo inteiro e a página da folha na legenda
  const legOrig = A.pagina ? `Arquivo original (pág. ${A.pagina}${A.paginas > 1 ? ` de ${A.paginas}` : ''})` : 'Foto original';
  const arq = A.pagina && !A.file.type ? new Blob([A.file], { type: 'application/pdf' }) : A.file;
  const okOrig = A.file.size <= 25 * 1048576 ? await enviarAnexo(salvo.id, arq, A.file.name, legOrig) : false;
  if (!okRet || !okOrig) alert('A folha foi salva, mas ' + (!okRet ? 'a imagem retificada' : 'a foto original') + ' não foi enviada (tamanho ou conexão).');
  RB.dirty = false; RB.cur = null;
  if (RB.imp && RB.imp.i + 1 < RB.imp.fila.length) proximaFolha();
  else { RB.imp = null; location.hash = 'receb/' + salvo.id; }
}

async function salvarExistente(F) {
  const r = await api('api/recebimentos/' + F.id, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(F) }).catch(() => null);
  if (!r || !r.ok) { const e = r ? (await r.json().catch(() => ({}))).erro : ''; return alert('Não foi possível salvar: ' + (e || 'servidor indisponível.')); }
  const novo = await r.json();
  Object.assign(F, { revisao: novo.revisao, atualizadoEm: novo.atualizadoEm });
  await enviarExemplos(F.id, F, null); // conferências feitas depois também ensinam (sem imagem nova)
  RB.dirty = false;
  const t = document.querySelector('#mod-receb .ld-bar small.mono'); if (t) t.textContent = `${F.id} · rev. ${F.revisao} · salvo`;
}

// folha/entrega aberta sem conexão: resumo das linhas guardadas (sem imagens nem edição)
function resumoOffline(f, linha) {
  const el = $('#mod-receb');
  el.innerHTML = abasReceb('entregas') + `<div class="panel">
    <div class="head-row"><div><a href="#receb" class="btn small ghost">← ${esc(Tp('aba.entregas'))}</a> <b class="ld-title">${esc(f.titulo || f.id)}</b></div>${f.manual ? '<span class="badge ok">manual</span>' : ''}</div>
    <p class="muted">${IC('alerta')} Sem conexão com o servidor: mostrando o resumo salvo neste aparelho. ${f.manual ? 'Assinatura, fotos e campos aparecem' : 'A imagem da folha e a conferência ficam disponíveis'} quando a conexão voltar.</p>
    <div class="tablewrap"><table><thead><tr><th class="nosort">Linha</th><th class="nosort">Local</th><th class="nosort">SELB</th><th class="nosort">Itens</th><th class="nosort">Data</th></tr></thead><tbody>
    ${f.linhas.map(l => `<tr class="${l.n === linha ? 'rb-multi' : ''}"><td>${l.n}</td><td>${esc(l.local || '—')}</td><td>${esc(l.selb || '—')}</td><td>${itensHtml(l.itens)}</td>
      <td class="t">${esc(l.data || '—')}${f.manual && f.manual.hora ? ` ${esc(f.manual.hora)}` : ''}${l.nome && f.manual ? `<br><small>${esc(l.nome)}</small>` : ''}</td></tr>`).join('')}</tbody></table></div></div>`;
}
async function abrirFolha(id, linha = 0) {
  const el = $('#mod-receb');
  // entrega manual feita sem conexão (ainda na fila do aparelho)
  if (String(id).startsWith('pendente-')) { const f = (RB.folhas || []).find(x => x.id === id); if (f) return verEntregaManual(f); }
  el.innerHTML = '<div class="panel">Carregando...</div>';
  if (!(await needServer(el, { offline: true }))) return;
  const r = await api('api/recebimentos/' + encodeURIComponent(id)).catch(() => null);
  // sem conexão e sem cópia desta folha: mostra o que a lista de entregas guardou (sem imagens)
  if ((!r || r.headers.get('X-Offline')) && !(r && r.ok)) {
    if (!RB.folhas || !RB.folhas.length) { const c = await api('api/recebimentos?linhas=1').catch(() => null); RB.folhas = c && c.ok ? await c.json() : []; }
    const f = RB.folhas.find(x => x.id === id);
    if (f) return resumoOffline(f, linha);
  }
  if (!r || !r.ok) { el.innerHTML = '<div class="panel"><p>Folha não encontrada.</p><a class="btn small ghost" href="#receb">Voltar</a></div>'; return; }
  const F = await r.json();
  if (F.manual) return verEntregaManual(F);
  RB.cur = F; RB.dirty = false;
  const anx = await api(`api/recebimentos/${F.id}/anexos`).then(x => x.ok ? x.json() : []).catch(() => []);
  const url = a => `api/recebimentos/${F.id}/anexos/${a.aid}${tokUrl()}`;
  const ret = anx.find(a => a.legenda === 'Folha retificada'), orig = anx.find(a => /^(Foto|Arquivo) original/.test(a.legenda));
  const pag = orig && (orig.legenda.match(/pág\. (\d+)/) || [])[1];
  const imgs = {};
  let imagem = '';
  const inteira = anx.find(a => a.legenda === 'Folha (imagem)') || (!(F.grade && F.grade.linhas.length > 1) && (ret || (orig && /^image\//.test(orig.tipo) && orig)));
  if (inteira) imagem = await api(url(inteira)).then(x => x.ok ? x.blob() : null).then(b => b ? URL.createObjectURL(b) : '').catch(() => '');
  if (ret && F.grade && F.grade.linhas.length > 1) {
    try {
      const b = await api(url(ret)).then(x => x.blob());
      const u = URL.createObjectURL(b), im = new Image(); im.src = u; await im.decode();
      const k = im.naturalHeight / (F.grade.h || im.naturalHeight), L = F.grade.linhas;
      for (let n = 1; n < L.length; n++) {
        const y0 = Math.max(0, (L[n - 1] - 4) * k), y1 = Math.min(im.naturalHeight, (L[n] + 4) * k);
        const c = document.createElement('canvas'); c.width = Math.min(1400, im.naturalWidth); c.height = Math.max(1, Math.round((y1 - y0) * c.width / im.naturalWidth));
        c.getContext('2d').drawImage(im, 0, y0, im.naturalWidth, y1 - y0, 0, 0, c.width, c.height);
        imgs[n] = c.toDataURL('image/jpeg', 0.75);
      }
      URL.revokeObjectURL(u);
    } catch { /* sem recortes */ }
  }
  renderFolhaEditor(F, imgs, { fotoOriginal: orig ? url(orig) + (pag ? '#page=' + pag : '') : '', linha, imagem });
}

// arrastar imagens para a tela de importação (chamado pelo tratador de "soltar" do analise.js)
function recebSoltar(files) {
  if ($('#mod-receb').hidden || !$('#rbDrop') || !RB.pegar) return false;
  RB.pegar(files); return true;
}

window.addEventListener('beforeunload', e => { if (RB.dirty) { e.preventDefault(); e.returnValue = ''; } });
