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
  ] },
  { g: 'Manutenção de TI', itens: [
    { k: 'coletas', t: () => 'Remoção de hardware', ic: 'chip', href: '#coletas', sub: 'Coletas do diag-hardware: linha do tempo, saúde e relatório técnico' },
    { k: 'laudos', t: () => 'Laudos de manutenção', ic: 'doc', href: '#laudos', sub: 'Laudos numerados, modelos personalizáveis e assinatura digital' },
    { k: 'equip', t: () => 'Equipamentos', ic: 'monitor', href: '#equip', sub: 'Histórico de coletas e laudos por patrimônio' },
  ] },
  { g: '', itens: [
    { k: 'config', t: () => 'Configurações', ic: 'engrenagem', href: '#config', sub: 'Intervalos, limites, alertas, textos, OCR, códigos e mais' },
    { k: 'auditoria', t: () => 'Auditoria', ic: 'escudo', href: '#auditoria', sub: 'Quem fez o quê, e o arquivo com os dados antigos' },
    { k: 'downloads', t: () => 'Downloads', ic: 'download', href: 'download/', ext: true },
  ] },
];
const NAV_ITENS = NAV.flatMap(x => x.itens || [x]);
const valor = v => typeof v === 'function' ? v() : v;
// módulo (permissão) de cada item do menu; sem módulo = todos veem
const NAV_MOD = { impressoras: 'impressoras', suprimentos: 'impressoras', trocas: 'impressoras', intensivo: 'impressoras', estoque: 'estoque',
  entregas: 'entregas', nova: 'entregas', importar: 'entregas', locais: 'cadastros', selbs: 'cadastros', coletas: 'coletas', laudos: 'laudos', equip: 'laudos', config: 'config', auditoria: 'auditoria', downloads: 'coletas' };
const navVisivel = i => {
  if (typeof podeVer !== 'function') return true;
  const u = srv.usuarios && typeof ACESSO !== 'undefined' ? ACESSO.eu : null;
  if (i.k === 'downloads' && u && u.visitante) return !!((u.pacotes || []).length || (u.downloads || []).length); // visitante: se tiver algo liberado
  if (u && u.visitante && i.k === 'config') return false;
  return i.k === 'config' ? podeVer('config') || ehAdminUI() : podeVer(NAV_MOD[i.k]);
};
// barra do celular: os 4 mais usados + Mais (abre o menu completo)
const NAV_CEL = ['inicio', 'impressoras', 'entregas', 'locais'];

// rota (#...) -> item do menu
function navChave(hash = location.hash) {
  const h = decodeURIComponent(hash.replace(/^#\/?/, ''));
  const [mod, ...resto] = h.split('/'), arg = resto.join('/'), sub = arg.split('~')[0];
  if (!mod || mod === 'inicio') return 'inicio';
  if (['laudos', 'laudo', 'modelos', 'modelo'].includes(mod)) return 'laudos';
  if (['coletas', 'equip', 'config', 'auditoria'].includes(mod)) return mod;
  if (mod !== 'receb') return 'inicio';
  return { '': 'entregas', manual: 'nova', importar: 'importar', 'relatorio-trocas': 'trocas', textos: 'config', treino: 'config', codigos: 'config' }[sub]
    ?? (NAV_ITENS.some(i => i.k === sub) ? sub : 'entregas'); // id de folha -> Entregas
}

// permissão exigida pela página aberta (treinamento do OCR é de Recebimentos; códigos por modelo, de Impressoras)
function modDaRota(hash = location.hash) {
  if (/^#receb\/treino/.test(hash)) return 'entregas';
  if (/^#receb\/codigos/.test(hash)) return 'impressoras';
  if (/^#config\/usuarios/.test(hash)) return '';
  const k = navChave(hash);
  return k === 'config' ? (typeof ehAdminUI === 'function' && ehAdminUI() ? '' : 'config') : NAV_MOD[k] || '';
}
// páginas de criação exigem "vê e altera" (as demais, só ver)
function nivelDaRota(hash = location.hash) { return /^#(receb\/(manual|importar)|receb\/locais~novo|receb\/selbs~novo|laudo\/novo|modelo\/novo)/.test(hash) ? 2 : 1; }
function desenharMenu() {
  const nav = document.getElementById('menuMods');
  if (!nav) return;
  const link = i => `<a href="${i.href}" data-nav="${i.k}"${i.ext ? ' class="ext"' : ''}>${IC(i.ic)}<span>${esc(valor(i.t))}</span>${i.alerta ? `<span class="side-alerta" id="${i.alerta}" hidden></span>` : ''}</a>`;
  // guarda o contador (preenchido pelo monitor) ao redesenhar
  const alerta = document.getElementById('sideImp'), cont = alerta && !alerta.hidden ? alerta.textContent : '';
  nav.innerHTML = NAV.map(x => { if (!x.itens) return link(x); const its = x.itens.filter(navVisivel); return !its.length ? '' : `${valor(x.g) ? `<span class="mods-tit">${esc(valor(x.g))}</span>` : '<span class="mods-sep"></span>'}${its.map(link).join('')}`; }).join('');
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
  const atalhos = [['#receb/manual', 'mais', 'Nova entrega', 'assinatura na tela', 'entregas'], ['#receb/importar', 'upload', 'Importar folhas', 'OCR das folhas assinadas', 'entregas'],
    ['#receb/suprimentos', 'caixa', 'Suprimentos', 'níveis e o que comprar', 'impressoras'], ['#receb/relatorio-trocas', 'doc', 'Relatório de antecipadas', 'imprimir ou planilha', 'impressoras'],
    ['#receb/locais', 'local', 'Locais e mapa', 'endereço e GPS', 'cadastros'], ['#coletas', 'chip', 'Abrir coleta', 'remoção de hardware', 'coletas']].filter(a => typeof podeVer !== 'function' || podeVer(a[4]));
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
    pode('impressoras') ? pega('api/suprimentos/intensivo') : null, pode('estoque') ? pega('api/estoque?dias=30') : null]);
  if (!document.body.contains(el) || !$('#inicioStats')) return;
  const conferir = folhas ? folhas.reduce((a, f) => a + f.linhas.filter(l => !l.revisado).length, 0) : null;
  const baixo = est ? (est.itens || []).filter(it => it.minimo > 0 && it.qtd < it.minimo).length : null;
  const alertas = al ? al.alertas || [] : null, ativos = int ? int.ativos.length : null;
  const tile = (v, l, ic, tom, href, mod) => typeof podeVer === 'function' && !podeVer(mod) ? '' : `<a class="stat-link" href="${href}">${statHtml(v ?? '—', l, ic, v ? tom : '')}</a>`;
  $('#inicioStats').innerHTML = (tile(conferir, 'entregas para conferir', 'lista', 'warn', '#receb', 'entregas')
    + tile(alertas && alertas.length, 'alertas nos últimos 7 dias', 'alerta', 'bad', '#receb/impressoras', 'impressoras')
    + tile(ativos, 'em monitoramento intensivo', 'pulso', 'ok', '#receb/intensivo', 'impressoras')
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

// ================================================================== Configurações
function renderConfig() {
  const el = $('#mod-config');
  const card = (href, ic, t, s) => `<a class="atalho" href="${href}"><span class="atalho-ic">${IC(ic)}</span><span><b>${esc(t)}</b><small>${esc(s)}</small></span></a>`;
  const adm = typeof ehAdminUI !== 'function' || ehAdminUI();
  el.innerHTML = `${adm ? `<div class="panel"><div class="head-row"><h2>Acesso</h2></div><div class="atalhos">
      ${card('#config/usuarios', 'cadeado', 'Usuários e permissões', srv.usuarios ? 'quem entra e o que cada um vê ou altera' : 'hoje o acesso é pelo token: crie usuários com login')}</div></div>` : ''}
    <div class="panel"><div class="head-row"><h2>Recebimentos e impressoras</h2></div><div class="atalhos">
      ${card('#receb/textos', 'doc', txtAba('textos', 'Personalizar') + ' textos', 'nomes das abas, títulos, ajudas e campos da entrega manual')}
      ${card('#receb/treino', 'cerebro', txtAba('treino', 'Treinamento') + ' do OCR', 'exemplos de folhas para melhorar a leitura')}
      ${card('#receb/codigos', 'tag', 'Códigos por modelo', 'código do cartucho de cada modelo e cor')}
      ${card('#receb/locais', 'local', 'Categorias e endereço padrão', 'na página Locais: botões Categorias e Endereço padrão')}</div></div>
    <div class="panel"><div class="head-row"><h2>Downloads</h2></div><div class="atalhos">
      ${card('#config/downloads', 'download', 'Downloads personalizados', 'pacotes .zip para os PCs (ex.: instalador do Office) e trechos editáveis dos .bat')}</div></div>
    <div class="panel"><div class="head-row"><h2>Laudos</h2></div><div class="atalhos">
      ${card('#modelos', 'doc', 'Modelos de laudo', 'campos, textos e numeração dos laudos')}</div></div>
    <div class="panel"><div class="head-row"><h2>Este aparelho</h2></div><div class="atalhos" id="cfgAparelho">
      <button type="button" class="atalho" data-tema-btn-cfg><span class="atalho-ic">${IC('raio')}</span><span><b>Tema claro / escuro</b><small>alterna a aparência</small></span></button>
      ${typeof APP !== 'undefined' && APP ? `<button type="button" class="atalho" id="cfgServidor"><span class="atalho-ic">${IC('raio')}</span><span><b>Servidor do app</b><small>endereço e versão do app</small></span></button>` : ''}
      <a class="atalho" href="download/"><span class="atalho-ic">${IC('download')}</span><span><b>Downloads</b><small>scripts e app Android</small></span></a></div></div>
    <h2 class="cfg-secao">Sistema</h2><p class="muted cfg-secao-sub">Intervalos, limites, alertas, mapa e envios. Vale na hora, para todos; o salvo aqui passa por cima da variável da stack.</p>
    <div id="cfgSistema"></div>`;
  if (typeof renderConfigSistema === 'function') renderConfigSistema(el.querySelector('#cfgSistema'));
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
