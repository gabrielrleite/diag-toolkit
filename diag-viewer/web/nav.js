'use strict';
/*
  Navegação da Central diag: menu lateral por assunto, título da página, barra do celular (Início, Impressoras,
  Entregas, Locais, Mais) e as páginas Início e Configurações. As rotas antigas (#receb/...) continuam valendo.
*/
const txtAba = (k, padrao) => { try { return Tp('aba.' + k) || padrao; } catch { return padrao; } };
const NAV = [
  { k: 'inicio', t: () => 'Início', ic: 'casa', href: '#inicio', sub: 'Resumo: impressoras, suprimentos, entregas e atalhos' },
  { g: 'Impressoras', itens: [
    { k: 'impressoras', t: () => 'Status e histórico', ic: 'impressora', href: '#receb/impressoras', sub: 'Online/fora do ar, pausas e histórico de cada impressora', alerta: 'sideImp' },
    { k: 'suprimentos', t: () => txtAba('suprimentos', 'Suprimentos'), ic: 'caixa', href: '#receb/suprimentos', sub: 'Níveis de tinta, toner e caixa de manutenção; o que comprar' },
    { k: 'trocas', t: () => 'Trocas e relatórios', ic: 'troca', href: '#receb/trocas', sub: 'Trocas de tinta, toner e caixa; relatório de trocas antecipadas' },
    { k: 'contadores', t: () => 'Contadores', ic: 'doc', href: '#receb/contadores', sub: 'Páginas impressas por período; relatório e página de contadores da impressora' },
    { k: 'unidades', t: () => 'Unidades (coletores)', ic: 'local', href: '#receb/unidades', sub: 'Impressoras de outras redes: coletor no PC da unidade, pela caixa postal cifrada' },
    { k: 'intensivo', t: () => 'Monitoramento intensivo', ic: 'pulso', href: '#receb/intensivo', sub: 'Impressoras lidas com mais frequência até um prazo' },
    { k: 'estoque', t: () => txtAba('estoque', 'Estoque'), ic: 'pasta', href: '#receb/estoque', sub: 'Reserva de tinta, toner e caixa: entradas, saídas e mínimo' },
  ] },
  { g: () => { try { return Tp('modulo.titulo'); } catch { return 'Recebimentos'; } }, itens: [
    { k: 'entregas', t: () => txtAba('entregas', 'Entregas'), ic: 'entrega', href: '#receb', sub: () => { try { return Tp('modulo.sub'); } catch { return ''; } } },
    { k: 'nova', t: () => 'Nova entrega', ic: 'mais', href: '#receb/manual', sub: 'Entrega com assinatura na tela, campos e fotos' },
    { k: 'importar', t: () => 'Importar folhas', ic: 'upload', href: '#receb/importar', sub: 'Folhas de entrega assinadas, lidas por OCR' },
  ] },
  { g: 'Cadastros', itens: [
    { k: 'locais', t: () => txtAba('locais', 'Locais'), ic: 'local', href: '#receb/locais', sub: 'Locais, salas, categorias, endereço e mapa' },
    { k: 'selbs', t: () => txtAba('selbs', 'SELBs'), ic: 'tag', href: '#receb/selbs', sub: 'Impressoras e equipamentos por SELB: IP, modelo, cores e observações' },
    { k: 'etiquetas', t: () => 'Etiquetas QR', ic: 'qr', href: '#etiquetas', sub: 'Etiquetas para impressoras, locais e equipamentos: a câmera do celular abre a página do item' },
  ] },
  { g: 'Manutenção de TI', itens: [
    { k: 'coletas', t: () => 'Remoção de hardware', ic: 'chip', href: '#coletas', sub: 'Coletas do diag-hardware: linha do tempo, saúde e relatório técnico' },
    { k: 'laudos', t: () => 'Laudos de manutenção', ic: 'doc', href: '#laudos', sub: 'Laudos numerados, modelos personalizáveis e assinatura digital' },
    { k: 'equip', t: () => 'Equipamentos', ic: 'monitor', href: '#equip', sub: 'Fichas, atendimentos, coletas e laudos por patrimônio' },
    { k: 'rede', t: () => 'Varredura de rede', ic: 'busca', href: '#rede', sub: 'Quem responde numa faixa de IPs (nmap), só quando pedido; roteadores e os confiáveis' },
  ] },
  { g: '', itens: [
    { k: 'config', t: () => 'Configurações', ic: 'engrenagem', href: '#config', sub: 'Intervalos, limites, alertas, textos, OCR, códigos e mais' },
    { k: 'auditoria', t: () => 'Auditoria', ic: 'escudo', href: '#auditoria', sub: 'Quem fez o quê, e o arquivo com os dados antigos' },
    { k: 'downloads', t: () => 'Downloads', ic: 'download', href: 'download/', ext: true },
  ] },
];
const NAV_ITENS = NAV.flatMap(x => x.itens || [x]);
const valor = v => typeof v === 'function' ? v() : v;
// permissão ("modulo.subseção") de cada item do menu; sem permissão = todos veem
const NAV_MOD = { impressoras: 'impressoras.status', suprimentos: 'impressoras.suprimentos', trocas: 'impressoras.trocas', contadores: 'impressoras.contadores', unidades: ['impressoras.unidades', 'impressoras.status'], intensivo: 'impressoras.intensivo', estoque: 'estoque',
  entregas: 'entregas.lista', nova: 'entregas.nova', importar: 'entregas.importar', locais: 'cadastros.locais', selbs: 'cadastros.selbs', coletas: 'coletas.coletas',
  laudos: 'laudos.laudos', equip: 'laudos.equip', rede: 'rede.varredura', etiquetas: ['impressoras', 'cadastros', 'laudos.equip'], auditoria: ['auditoria.auditoria', 'auditoria.arquivo'], downloads: 'coletas.downloads' };
// Configurações: aparece com qualquer parte liberada (sistema, textos, códigos, downloads, OCR, modelos, usuários)
const CFG_PERMS = ['config', 'entregas.treino', 'laudos.modelos', 'usuarios.usuarios', 'usuarios.visitante'];
// ocultos por padrão (definido em Usuários): some do menu/Início, mas o acesso continua; "Mostrar ocultos" no fim do menu
const mostrandoOcultos = () => { try { return localStorage.getItem('diagMostrarOcultos') === '1'; } catch { return false; } };
function ehOculto(chave) {
  const u = srv.usuarios && typeof ACESSO !== 'undefined' ? ACESSO.eu : null, oc = (u && u.ocultos) || [];
  if (!oc.length || !chave) return false;
  if (Array.isArray(chave)) return chave.length > 0 && chave.every(ehOculto);
  return oc.includes(chave) || oc.includes(String(chave).split('.')[0]);
}
const ocultoAgora = chave => !mostrandoOcultos() && ehOculto(chave);
const navChaveItem = i => i.k === 'config' ? 'config' : NAV_MOD[i.k];
const navPermitido = i => {
  if (typeof podeVer !== 'function') return true;
  const u = srv.usuarios && typeof ACESSO !== 'undefined' ? ACESSO.eu : null;
  if (i.k === 'downloads' && u && u.visitante) return !!((u.pacotes || []).length || (u.downloads || []).length); // visitante: se tiver algo liberado
  if (u && u.visitante && i.k === 'config') return false;
  return i.k === 'config' ? podeVer(CFG_PERMS) : podeVer(NAV_MOD[i.k]);
};
const navVisivel = i => navPermitido(i) && !ocultoAgora(navChaveItem(i));
// barra do celular: os 4 mais usados + Mais (abre o menu completo)
const NAV_CEL = ['inicio', 'impressoras', 'entregas', 'locais'];

// rota (#...) -> item do menu
function navChave(hash = location.hash) {
  const h = decodeURIComponent(hash.replace(/^#\/?/, ''));
  const [mod, ...resto] = h.split('/'), arg = resto.join('/'), sub = arg.split('~')[0];
  if (!mod || mod === 'inicio') return 'inicio';
  if (['laudos', 'laudo', 'modelos', 'modelo'].includes(mod)) return 'laudos';
  if (['coletas', 'equip', 'config', 'auditoria', 'rede'].includes(mod)) return mod;
  if (mod.split('~')[0] === 'etiquetas' || mod === 'etiqueta') return 'etiquetas';
  if (mod !== 'receb') return 'inicio';
  return { '': 'entregas', manual: 'nova', importar: 'importar', 'relatorio-trocas': 'trocas', textos: 'config', treino: 'config', codigos: 'config' }[sub]
    ?? (NAV_ITENS.some(i => i.k === sub) ? sub : 'entregas'); // id de folha -> Entregas
}

// permissão exigida pela página aberta ("modulo.sub" ou lista: basta uma)
function modDaRota(hash = location.hash) {
  if (/^#receb\/treino/.test(hash)) return 'entregas.treino';
  if (/^#receb\/codigos/.test(hash)) return ['config.codigos', 'impressoras.suprimentos'];
  if (/^#receb\/textos/.test(hash)) return 'config.textos';
  if (/^#receb\/relatorio-trocas/.test(hash)) return 'impressoras.trocas';
  if (/^#modelos?(\/|$)/.test(hash)) return 'laudos.modelos';
  if (/^#config\/usuarios/.test(hash)) return ['usuarios.usuarios', 'usuarios.visitante'];
  if (/^#config\/downloads/.test(hash)) return 'config.downloads';
  if (/^#etiqueta\//.test(hash)) return 'cadastros.etiquetas';
  const k = navChave(hash);
  return k === 'config' ? CFG_PERMS : NAV_MOD[k] || '';
}
// páginas de criação exigem "vê e altera" (as demais, só ver)
function nivelDaRota(hash = location.hash) { return /^#(receb\/(manual|importar)|receb\/locais~novo|receb\/selbs~novo|laudo\/novo|modelo\/novo)/.test(hash) ? 2 : 1; }
// seções do menu recolhidas (por aparelho)
function navRecolhidos() { try { const r = JSON.parse(localStorage.getItem('diagNavRecolhido') || '[]'); return Array.isArray(r) ? r : []; } catch { return []; } }
function desenharMenu() {
  const nav = document.getElementById('menuMods');
  if (!nav) return;
  const link = i => `<a href="${i.href}" data-nav="${i.k}"${i.ext ? ' class="ext"' : ''}>${IC(i.ic)}<span>${esc(valor(i.t))}</span>${i.alerta ? `<span class="side-alerta" id="${i.alerta}" hidden></span>` : ''}</a>`;
  // guarda o contador (preenchido pelo monitor) ao redesenhar
  const alerta = document.getElementById('sideImp'), cont = alerta && !alerta.hidden ? alerta.textContent : '';
  const rec = navRecolhidos();
  nav.innerHTML = NAV.map((x, gi) => {
    if (!x.itens) return link(x);
    const its = x.itens.filter(navVisivel); if (!its.length) return '';
    if (!valor(x.g)) return `<span class="mods-sep"></span>${its.map(link).join('')}`;
    const fechado = rec.includes(gi);
    // seção recolhível: recolhida, mostra só o item aberto (e o de impressoras com alerta)
    return `<div class="mods-grupo${fechado ? ' recolhido' : ''}" data-grupo="${gi}"><button type="button" class="mods-tit" aria-expanded="${!fechado}" title="${fechado ? 'Mostrar' : 'Recolher'} esta seção">${esc(valor(x.g))}<span class="mods-seta" aria-hidden="true"></span></button>${its.map(link).join('')}</div>`;
  }).join('');
  const nOcultos = NAV_ITENS.filter(i => navPermitido(i) && ehOculto(navChaveItem(i))).length;
  if (nOcultos) {
    nav.insertAdjacentHTML('beforeend', `<button type="button" class="mods-ocultos" id="navOcultos" aria-pressed="${mostrandoOcultos()}">${mostrandoOcultos() ? 'Esconder' : 'Mostrar'} ${nOcultos} oculto(s)</button>`);
    nav.querySelector('#navOcultos').onclick = () => { try { localStorage.setItem('diagMostrarOcultos', mostrandoOcultos() ? '0' : '1'); } catch { /* sem storage */ } desenharMenu(); if (document.body.dataset.pagina === 'inicio' && typeof renderInicio === 'function') renderInicio(); };
  }
  nav.querySelectorAll('.mods-grupo > .mods-tit').forEach(b => b.onclick = () => {
    const g = b.parentElement, gi = +g.dataset.grupo, fechar = !g.classList.contains('recolhido');
    g.classList.toggle('recolhido', fechar); b.setAttribute('aria-expanded', String(!fechar)); b.title = (fechar ? 'Mostrar' : 'Recolher') + ' esta seção';
    const r = navRecolhidos().filter(x => x !== gi); if (fechar) r.push(gi);
    try { localStorage.setItem('diagNavRecolhido', JSON.stringify(r)); } catch { /* sem storage */ }
  });
  if (cont) { const a = document.getElementById('sideImp'); if (a) { a.hidden = false; a.textContent = cont; } } // sem o item (sem permissão): não há contador
  const cel = document.getElementById('barraCel');
  if (cel) cel.innerHTML = NAV_CEL.map(k => NAV_ITENS.find(i => i.k === k)).filter(navVisivel).map(i => `<a href="${i.href}" data-nav="${i.k}">${IC(i.ic)}<span>${esc(i.k === 'impressoras' ? 'Impressoras' : valor(i.t))}</span>${i.k === 'impressoras' ? '<span class="cel-alerta" id="celImp" hidden></span>' : ''}</a>`).join('')
    + `<button type="button" id="celMais" aria-label="Mais opções">${IC('menu')}<span>Mais</span></button>`;
  const mais = document.getElementById('celMais');
  if (mais) mais.onclick = () => abrirMenuCel(!document.body.classList.contains('menu-aberto'));
  marcarNav();
}
function abrirMenuCel(abrir) {
  document.body.classList.toggle('menu-aberto', abrir);
  const m = document.getElementById('celMais'); if (m) m.setAttribute('aria-expanded', abrir ? 'true' : 'false');
}
// item ativo, título da página e aba do navegador
function marcarNav() {
  const k = navChave(), it = NAV_ITENS.find(i => i.k === k) || NAV_ITENS[0];
  document.querySelectorAll('[data-nav]').forEach(a => a.classList.toggle('on', a.dataset.nav === k));
  // "Mais" acende quando a página não está na barra
  const mais = document.getElementById('celMais'); if (mais) mais.classList.toggle('on', !NAV_CEL.includes(k));
  const t = valor(it.t);
  $('#pgTitulo').textContent = t; $('#pgSub').textContent = valor(it.sub) || ''; $('#pgIcone').innerHTML = IC(it.ic);
  document.title = t + ' · Central diag';
  abrirMenuCel(false);
}
// o contador de impressoras fora do ar também aparece na barra do celular
function copiarAlertaCel() {
  const a = document.getElementById('sideImp'), c = document.getElementById('celImp');
  if (a && c) { c.hidden = a.hidden; c.textContent = a.textContent; }
}

// ================================================================== Início
async function renderInicio() {
  const el = $('#inicioConteudo');
  if (!el) return;
  const atalhos = [['#receb/manual', 'mais', 'Nova entrega', 'assinatura na tela', 'entregas.nova'], ['#receb/importar', 'upload', 'Importar folhas', 'OCR das folhas assinadas', 'entregas.importar'],
    ['#receb/suprimentos', 'caixa', 'Suprimentos', 'níveis e o que comprar', 'impressoras.suprimentos'], ['#receb/relatorio-trocas', 'doc', 'Relatório de antecipadas', 'imprimir ou planilha', 'impressoras.trocas'],
    ['#receb/locais', 'local', 'Locais e mapa', 'endereço e GPS', 'cadastros.locais'], ['#coletas', 'chip', 'Abrir coleta', 'remoção de hardware', 'coletas.coletas']].filter(a => (typeof podeVer !== 'function' || podeVer(a[4])) && !ocultoAgora(a[4]));
  const visitante = typeof ACESSO !== 'undefined' && srv.usuarios && ACESSO.eu && ACESSO.eu.visitante;
  el.innerHTML = `${visitante ? '<div class="panel" id="inicioDownloads"><div class="head-row"><h2>Downloads disponíveis</h2><a class="btn ghost small" href="download/" target="_blank" rel="noopener">Abrir a página Downloads</a></div><div class="atalhos" id="inicioDlLista"><p class="muted">Carregando…</p></div></div>' : ''}
    ${NAV.semPermissao ? `<div class="panel sem-perm"><b>Sem permissão para abrir “${esc(NAV.semPermissao)}”.</b> Peça a um administrador para liberar o módulo.</div>` : ''}
    ${atalhos.length ? `<div class="panel"><div class="head-row"><h2>Atalhos</h2></div>
      <div class="atalhos">${atalhos.map(([h, ic, t, s]) => `<a class="atalho" href="${h}"><span class="atalho-ic">${IC(ic)}</span><span><b>${esc(t)}</b><small>${esc(s)}</small></span></a>`).join('')}</div></div>` : ''}
    <div class="panel"><div class="head-row"><h2>Pendências</h2></div><div class="stats" id="inicioStats"><p class="muted">Carregando…</p></div></div>
    <div class="panel" id="inicioAlertas" hidden></div>`;
  if (visitante) desenharDownloadsVisitante();
  if (location.protocol === 'file:') { $('#inicioStats').innerHTML = '<p class="muted">Abra pelo endereço do servidor para ver as pendências.</p>'; return; }
  const pega = p => api(p).then(r => r.ok ? r.json() : null).catch(() => null);
  const pode = m => typeof podeVer !== 'function' || podeVer(m);
  const [folhas, al, int, est] = await Promise.all([pode('entregas') ? pega('api/recebimentos?linhas=1') : null, pode('impressoras') ? pega('api/monitor/alertas?dias=7') : null,
    pode('impressoras.intensivo') ? pega('api/suprimentos/intensivo') : null, pode('estoque') ? pega('api/estoque?dias=30') : null]);
  if (!document.body.contains(el) || !$('#inicioStats')) return;
  const conferir = folhas ? folhas.reduce((a, f) => a + f.linhas.filter(l => !l.revisado).length, 0) : null;
  const baixo = est ? (est.itens || []).filter(it => it.minimo > 0 && it.qtd < it.minimo).length : null;
  const alertas = al ? al.alertas || [] : null, ativos = int ? int.ativos.length : null;
  const tile = (v, l, ic, tom, href, mod) => (typeof podeVer === 'function' && !podeVer(mod)) || ocultoAgora(mod) ? '' : `<a class="stat-link" href="${href}">${statHtml(v ?? '—', l, ic, v ? tom : '')}</a>`;
  $('#inicioStats').innerHTML = (tile(conferir, 'entregas para conferir', 'lista', 'warn', '#receb', 'entregas.lista')
    + tile(alertas && alertas.length, 'alertas nos últimos 7 dias', 'alerta', 'bad', '#receb/impressoras', 'impressoras.status')
    + tile(ativos, 'em monitoramento intensivo', 'pulso', 'ok', '#receb/intensivo', 'impressoras.intensivo')
    + tile(baixo, 'itens do estoque abaixo do mínimo', 'pasta', 'warn', '#receb/estoque', 'estoque')) || '<p class="muted">Nada pendente nos módulos liberados para você.</p>';
  if (alertas && alertas.length) {
    const box = $('#inicioAlertas'); box.hidden = false;
    box.innerHTML = `<div class="head-row"><h2>Últimos alertas</h2><a class="btn ghost small" href="#receb/impressoras">Ver todos</a></div>
      <ul class="inicio-alertas">${alertas.slice(0, 6).map(a => `<li><small class="muted">${esc(new Date(a.quando).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }))}</small> ${esc(a.texto)}</li>`).join('')}</ul>`;
  }
}

// visitante: os downloads liberados para ele, direto no Início
async function desenharDownloadsVisitante() {
  const box = $('#inicioDlLista'); if (!box) return;
  const u = ACESSO.eu, PAC = { app: ['App Android', 'app/central-diag.apk'], diagnostico: ['Diagnóstico do computador', 'api/coleta/pacote.zip?tipo=diagnostico'], remocao: ['Remoção de hardware', 'api/coleta/pacote.zip'], agente: ['Agente diag', 'agente/agente-diag.zip'] };
  const r = await api('api/downloads').catch(() => null), dls = r && r.ok ? (await r.json()).downloads.filter(d => d.ativo) : [];
  const itens = [...u.pacotes.filter(p => PAC[p]).map(p => ({ nome: PAC[p][0], caminho: PAC[p][1], arquivo: PAC[p][1].split('/').pop().replace(/\?.*/, '') })),
    ...dls.map(d => ({ nome: d.nome, desc: d.descricao, caminho: `api/downloads/${d.id}/baixar`, arquivo: d.nome.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '') + '.zip' }))];
  box.innerHTML = !itens.length ? '<p class="muted">Nenhum download liberado.</p>' : itens.map((x, i) => `<button type="button" class="atalho" data-dl-i="${i}"><span class="atalho-ic">${IC('download')}</span><span><b>${esc(x.nome)}</b><small>${esc(x.desc || 'baixar')}</small></span></button>`).join('');
  box.querySelectorAll('[data-dl-i]').forEach(b => b.onclick = () => { const x = itens[+b.dataset.dlI]; if (/^api\//.test(x.caminho)) baixarApi(x.caminho, x.arquivo); else location.href = x.caminho; });
}

// ================================================================== seções recolhíveis
// painéis com título (.head-row h2) ganham um botão para recolher; o estado fica guardado no aparelho por "chave"
function lerRecolhidos() { try { return JSON.parse(localStorage.getItem('diagPainelRecolhido') || '{}') || {}; } catch { return {}; } }
function tornarRecolhivel(raiz, prefixo) {
  if (!raiz) return;
  const est = lerRecolhidos();
  raiz.querySelectorAll('.panel').forEach((p, i) => {
    const hr = p.querySelector(':scope > .head-row'), h2 = hr && hr.querySelector('h2');
    if (!h2 || p.querySelector(':scope > .head-row > .rec-btn')) return;
    const chave = prefixo + ':' + (p.dataset.grupo || p.id || h2.textContent.trim().slice(0, 40) || i);
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'rec-btn'; b.innerHTML = '<span class="rec-seta" aria-hidden="true"></span>';
    const aplicar = fechado => { p.classList.toggle('recolhido', fechado); b.setAttribute('aria-expanded', String(!fechado)); b.title = fechado ? 'Mostrar esta seção' : 'Minimizar esta seção'; b.setAttribute('aria-label', b.title + ': ' + h2.textContent.trim()); };
    aplicar(!!est[chave]);
    p.classList.add('recolhivel');
    b.onclick = () => { const f = !p.classList.contains('recolhido'); aplicar(f); const e = lerRecolhidos(); if (f) e[chave] = 1; else delete e[chave]; try { localStorage.setItem('diagPainelRecolhido', JSON.stringify(e)); } catch { /* sem storage */ } };
    h2.addEventListener('click', e => { if (!e.target.closest('a, button, input, select')) b.click(); });
    hr.prepend(b);
  });
}
// "Minimizar tudo" / "Mostrar tudo" de uma página
function botoesRecolherTudo(raiz) {
  const ps = () => [...raiz.querySelectorAll('.panel.recolhivel')];
  const set = f => ps().forEach(p => { if (p.classList.contains('recolhido') !== f) p.querySelector(':scope > .head-row > .rec-btn').click(); });
  return { minimizar: () => set(true), mostrar: () => set(false) };
}

// ================================================================== Configurações
function renderConfig() {
  const el = $('#mod-config');
  const card = (href, ic, t, s, perm) => (typeof podeVer === 'function' && perm && !podeVer(perm)) || (perm && ocultoAgora(perm)) ? '' : `<a class="atalho" href="${href}"><span class="atalho-ic">${IC(ic)}</span><span><b>${esc(t)}</b><small>${esc(s)}</small></span></a>`;
  const painel = (id, t, cards) => cards.trim() ? `<div class="panel" id="${id}"><div class="head-row"><h2>${esc(t)}</h2></div><div class="atalhos">${cards}</div></div>` : '';
  const sistema = typeof podeVer !== 'function' || podeVer('config.sistema');
  el.innerHTML = `<div class="filters cfg-rec"><button type="button" class="btn ghost small" id="cfgMinTudo">Minimizar tudo</button><button type="button" class="btn ghost small" id="cfgMaxTudo">Mostrar tudo</button></div>
    ${painel('cfgAcesso', 'Acesso', card('#config/usuarios', 'cadeado', 'Usuários e permissões', srv.usuarios ? 'quem entra e o que cada um vê ou altera' : 'hoje o acesso é pelo token: crie usuários com login', ['usuarios.usuarios', 'usuarios.visitante']))}
    ${painel('cfgReceb', 'Recebimentos e impressoras', card('#receb/textos', 'doc', txtAba('textos', 'Personalizar') + ' textos', 'nomes das abas, títulos, ajudas e campos da entrega manual', 'config.textos')
      + card('#receb/treino', 'cerebro', txtAba('treino', 'Treinamento') + ' do OCR', 'exemplos de folhas para melhorar a leitura', 'entregas.treino')
      + card('#receb/codigos', 'tag', 'Códigos por modelo', 'código do cartucho de cada modelo e cor', ['config.codigos', 'impressoras.suprimentos'])
      + card('#receb/locais', 'local', 'Categorias e endereço padrão', 'na página Locais: botões Categorias e Endereço padrão', 'cadastros.locais'))}
    ${painel('cfgDl', 'Downloads', card('#config/downloads', 'download', 'Downloads personalizados', 'pacotes .zip para os PCs (ex.: instalador do Office) e trechos editáveis dos .bat', 'config.downloads'))}
    ${painel('cfgLaudos', 'Laudos', card('#modelos', 'doc', 'Modelos de laudo', 'campos, textos e numeração dos laudos', 'laudos.modelos'))}
    <div class="panel" id="cfgEsteAparelho"><div class="head-row"><h2>Este aparelho</h2></div><div class="atalhos" id="cfgAparelho">
      <button type="button" class="atalho" data-tema-btn-cfg><span class="atalho-ic">${IC('raio')}</span><span><b>Tema claro / escuro</b><small>alterna a aparência</small></span></button>
      ${typeof APP !== 'undefined' && APP ? `<button type="button" class="atalho" id="cfgServidor"><span class="atalho-ic">${IC('raio')}</span><span><b>Servidor do app</b><small>endereço e versão do app</small></span></button>` : ''}
      <a class="atalho" href="download/"><span class="atalho-ic">${IC('download')}</span><span><b>Downloads</b><small>scripts e app Android</small></span></a></div></div>
    ${sistema ? `<h2 class="cfg-secao">Sistema</h2><p class="muted cfg-secao-sub">Intervalos, limites, alertas, mapa e envios. Vale na hora, para todos; o salvo aqui passa por cima da variável da stack.</p>
    <div id="cfgSistema"></div>` : ''}`;
  tornarRecolhivel(el, 'config');
  const tudo = botoesRecolherTudo(el);
  el.querySelector('#cfgMinTudo').onclick = tudo.minimizar; el.querySelector('#cfgMaxTudo').onclick = tudo.mostrar;
  if (sistema && typeof renderConfigSistema === 'function') renderConfigSistema(el.querySelector('#cfgSistema'));
  const tb = el.querySelector('[data-tema-btn-cfg]');
  if (tb) tb.onclick = () => { const b = document.querySelector('.side [data-tema-btn]'); if (b) b.click(); };
  const sv = el.querySelector('#cfgServidor');
  if (sv) sv.onclick = () => configurarServidorApp();
}

document.addEventListener('click', e => {
  // toque fora do menu aberto (celular) fecha
  if (document.body.classList.contains('menu-aberto') && e.target.classList && e.target.classList.contains('nav-fundo')) abrirMenuCel(false);
});
document.addEventListener('keydown', e => { if (e.key === 'Escape') abrirMenuCel(false); });

desenharMenu();
if (location.protocol !== 'file:') setTimeout(() => carregarTextosReceb().catch(() => {}), 0); // nomes personalizados no menu
