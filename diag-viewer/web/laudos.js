'use strict';
/*
  Módulo "Laudos de manutenção": lista, abrir/novo, modelos aplicados ao laudo, editor (testes, peças, campos extras),
  salvar e anexos. O documento impresso fica em laudo-documento.js e o cadastro de modelos em laudo-modelos.js.
  Depende de comum.js, servidor.js, analise.js (state, coletas), saude.js e modulos.js (needServer, carregado depois,
  mas só usado ao abrir a tela).
*/

const CONCLUSAO_TXT = {
  '': '—',
  reparado: 'Reparado – equipamento em funcionamento',
  aguardando_peca: 'Reparo pendente – aguardando peça',
  garantia: 'Encaminhar à assistência técnica / garantia',
  sem_defeito: 'Sem defeito constatado',
  antieconomico: 'Reparo antieconômico – recomenda-se substituição',
  baixa: 'Inservível – recomenda-se baixa patrimonial',
};
const CONCLUSAO_CLS = { reparado: 'ok', sem_defeito: 'ok', aguardando_peca: 'warn', garantia: 'warn', antieconomico: 'bad', baixa: 'bad' };
const STATUS_TXT = { rascunho: 'Rascunho', emitido: 'Emitido', cancelado: 'Cancelado' };
const STATUS_CLS = { rascunho: 'warn', emitido: 'ok', cancelado: 'bad' };
const RESULTADO_TXT = { '': '—', ok: 'Aprovado', falha: 'Reprovado', na: 'Não aplicável' };
const ACAO_TXT = { '': '—', substituida: 'Substituída', a_substituir: 'A substituir', recuperada: 'Recuperada', removida: 'Removida' };
const TESTES_PADRAO = [
  'Inicialização (POST / BIOS)', 'Fonte de alimentação', 'Memória RAM', 'Armazenamento (SMART / leitura)',
  'Temperatura e ventilação', 'Vídeo / monitor', 'Rede', 'Periféricos (teclado, mouse, USB)', 'Sistema operacional',
];
const novoLaudo = () => ({
  id: '', numero: '', revisao: 0, status: 'rascunho', coletaId: '',
  patrimonio: '', computador: '', setor: '', local: '', solicitante: '', chamado: '', dataAbertura: toLocalInput(new Date()).slice(0, 10),
  problema: '', diagnostico: '', solucao: '', conclusao: '', justificativa: '', recomendacoes: '', observacoes: '',
  testes: TESTES_PADRAO.map(nome => ({ nome, resultado: '', obs: '' })), pecas: [], assinatura: {}, snapshot: null,
});
const LD = { list: [], cur: null, dirty: false, anexos: [], q: '', fStatus: '', fConc: '', timer: null };
const para = t => esc(t || '').replace(/\n/g, '<br>');
const dataBR = iso => { if (!iso) return '—'; const d = parseDate(iso.length === 10 ? iso + ' 00:00:00' : iso) || new Date(iso); return isNaN(d) ? esc(iso) : fmt(d).slice(0, 10); };

// ================================================================== lista de laudos
async function renderLaudoList() {
  const el = $('#mod-laudos');
  el.innerHTML = '<div class="panel">Carregando...</div>';
  if (!(await needServer(el, { laudos: true }))) return;
  el.innerHTML = `
    <div class="panel">
      <div class="head-row"><h2>Todos os laudos</h2><div class="filters" style="margin:0"><a href="#modelos" class="btn ghost">Modelos</a><button class="btn" id="ldNovo">Novo laudo</button></div></div>
      <div class="filters">
        <label>Buscar <input type="search" id="ldQ" value="${esc(LD.q)}" placeholder="nº, patrimônio, setor, problema..."></label>
        <label>Situação <select id="ldSt"><option value="">Todas</option>${Object.entries(STATUS_TXT).map(([k, t]) => `<option value="${k}" ${LD.fStatus === k ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
        <label>Conclusão <select id="ldCo"><option value="">Todas</option>${Object.entries(CONCLUSAO_TXT).filter(([k]) => k).map(([k, t]) => `<option value="${k}" ${LD.fConc === k ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
      </div>
      <div id="ldTable"></div>
    </div>`;
  const draw = () => {
    const q = LD.q.trim().toLowerCase();
    const rows = LD.list.filter(l => (!LD.fStatus || l.status === LD.fStatus) && (!LD.fConc || l.conclusao === LD.fConc) &&
      (!q || [l.numero, l.patrimonio, l.computador, l.setor, l.problema, l.chamado, l.modeloNome].join(' ').toLowerCase().includes(q)));
    $('#ldTable').innerHTML = !LD.list.length ? vazioHtml('doc', 'Nenhum laudo ainda', 'Clique em "Novo laudo" ou crie a partir de uma coleta de diagnóstico.') :
      `<div class="tablewrap"><table class="clickable"><thead><tr><th class="nosort">Nº</th><th class="nosort">Modelo</th><th class="nosort">Aberto em</th><th class="nosort">Equipamento</th><th class="nosort">Setor</th><th class="nosort">Problema</th><th class="nosort">Conclusão</th><th class="nosort">Situação</th></tr></thead><tbody>
      ${rows.map(l => `<tr data-open-laudo="${esc(l.id)}">
        <td><b>${esc(l.numero)}</b>${l.revisao > 1 ? `<br><small>rev. ${l.revisao}</small>` : ''}</td>
        <td><small>${esc(l.modeloNome || '—')}</small></td>
        <td class="t">${fmt(new Date(l.criadoEm)).slice(0, 10)}</td>
        <td>${esc(l.patrimonio || '—')}<br><small>${esc(l.computador || '')}</small></td>
        <td>${esc(l.setor || '—')}</td>
        <td>${esc(l.problema || '')}${l.anexos ? ` <small>· ${l.anexos} anexo(s)</small>` : ''}</td>
        <td>${l.conclusao ? `<span class="badge ${CONCLUSAO_CLS[l.conclusao] || ''}">${esc(CONCLUSAO_TXT[l.conclusao].split(' –')[0])}</span>` : '—'}</td>
        <td><span class="badge ${STATUS_CLS[l.status]}">${STATUS_TXT[l.status]}</span>${l.assinado ? `<br><span class="badge ok" style="margin-top:3px">✓ assinado ${l.assinado === 'digital' ? 'digitalmente' : '(via física)'}</span>` : ''}</td></tr>`).join('')}
      </tbody></table></div>`;
    $('#ldTable').querySelectorAll('[data-open-laudo]').forEach(tr => tr.addEventListener('click', () => { location.hash = 'laudo/' + tr.dataset.openLaudo; }));
  };
  $('#ldNovo').addEventListener('click', () => { location.hash = 'laudo/novo'; });
  $('#ldQ').addEventListener('input', e => { LD.q = e.target.value; draw(); });
  $('#ldSt').addEventListener('change', e => { LD.fStatus = e.target.value; draw(); });
  $('#ldCo').addEventListener('change', e => { LD.fConc = e.target.value; draw(); });
  draw();
}

// ================================================================== abrir / novo
let pendingNovo = null; // dados para pré-preencher um laudo novo (vindo de coleta/equipamento)

async function openLaudo(id) {
  const el = $('#mod-laudos');
  if (LD.cur && (LD.cur.id === id || (id === 'novo' && !LD.cur.id))) return; // já aberto
  el.innerHTML = '<div class="panel">Carregando...</div>';
  if (!(await needServer(el, { laudos: true }))) return;
  await Promise.all([loadColetasList(), loadModelos()]);
  LD.anexos = [];
  if (id === 'novo') {
    LD.cur = novoLaudo();
    const pre = pendingNovo; pendingNovo = null;
    if (pre) {
      Object.assign(LD.cur, pre.campos || {});
      if (pre.coletaId) await vincularColeta(pre.coletaId, true);
    }
    LD.dirty = false;
    return renderModelPicker();
  } else {
    const r = await api('api/laudos/' + encodeURIComponent(id));
    if (!r.ok) { el.innerHTML = `<div class="panel"><p class="err">Laudo ${esc(id)} não encontrado.</p><a class="btn small ghost" href="#laudos">Voltar</a></div>`; return; }
    LD.cur = await r.json();
    await loadLaudoAnexos();
  }
  LD.dirty = false;
  renderEditor();
}

async function vincularColeta(cid, silencioso) {
  const L = LD.cur;
  if (!cid) { L.coletaId = ''; L.snapshot = null; return; }
  const meta = (srv.list || []).find(m => m.id === cid);
  try {
    const r = await api(`api/coletas/${encodeURIComponent(cid)}/zip`);
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const buf = await r.arrayBuffer();
    const files = await readZip(buf);
    let infoTxt = '';
    for (const [k, b] of files) if (/(^|\/)01_maquina\.txt$/i.test(k)) infoTxt = decodeText(b);
    const info = parseInfoText(infoTxt);
    const saude = readSaudeFrom(files);
    L.coletaId = cid;
    L.snapshot = snapshotColeta({ id: cid, info, saude, zipHash: await sha256Hex(new Uint8Array(buf)), recebidoEm: meta ? meta.recebidoEm : '' });
    if (!L.patrimonio || /^NAO /.test(L.patrimonio)) L.patrimonio = /^NAO /.test(L.snapshot.patrimonio) ? '' : L.snapshot.patrimonio;
    if (!L.computador) L.computador = L.snapshot.computador;
    markDirty();
  } catch (e) {
    if (!silencioso) alert('Não foi possível carregar a coleta: ' + e.message);
  }
}

// ================================================================== modelos (uso no laudo)
const SEC_KEYS = ['identificacao', 'solicitacao', 'diagnostico', 'testes', 'coleta', 'achados', 'analise', 'servicos', 'pecas', 'conclusao', 'recomendacoes', 'observacoes', 'anexos'];
const SEC_TITULOS = {
  identificacao: 'Identificação do equipamento', solicitacao: 'Solicitação', diagnostico: 'Diagnóstico', testes: 'Testes realizados',
  coleta: 'Dados coletados automaticamente', achados: 'Achados automáticos', analise: 'Análise técnica', servicos: 'Serviços executados',
  pecas: 'Peças', conclusao: 'Conclusão', recomendacoes: 'Recomendações', observacoes: 'Observações', anexos: 'Anexos',
};
const SEC_CAMPO_TXT = { identificacao: 'Identificação', solicitacao: 'Solicitação', diagnostico: 'Diagnóstico', servicos: 'Serviços', conclusao: 'Conclusão' };
const TIPO_CAMPO_TXT = { texto: 'Texto curto', textarea: 'Texto longo', data: 'Data', selecao: 'Lista de opções' };
const MODELO_FALLBACK = {
  id: '', nome: 'Laudo técnico completo', titulo: 'Laudo Técnico', subtitulo: 'Manutenção de equipamento de informática', rotuloNumero: 'Laudo nº',
  secoes: Object.fromEntries(SEC_KEYS.map(k => [k, { on: true, titulo: SEC_TITULOS[k] }])), testes: TESTES_PADRAO,
  conclusoes: Object.keys(CONCLUSAO_TXT).filter(Boolean), conclusaoPadrao: '', textos: {}, camposExtras: [], encaminhamento: '', assinaturasExtras: [],
};
LD.modelos = [];
async function loadModelos() {
  const r = await api('api/modelos').catch(() => null);
  if (r && r.ok) LD.modelos = await r.json();
  return LD.modelos;
}
function modeloDe(L) {
  const m = (L && L.modeloSnap) || LD.modelos.find(x => x.id === (L && L.modeloId)) || MODELO_FALLBACK;
  return { ...MODELO_FALLBACK, ...m, secoes: { ...MODELO_FALLBACK.secoes, ...(m.secoes || {}) } };
}
const secOn = (M, k) => !!(M.secoes[k] && M.secoes[k].on);
const secTit = (M, k) => (M.secoes[k] && M.secoes[k].titulo) || SEC_TITULOS[k];
const copiaModelo = M => JSON.parse(JSON.stringify({ id: M.id, nome: M.nome, descricao: M.descricao, titulo: M.titulo, subtitulo: M.subtitulo, rotuloNumero: M.rotuloNumero, secoes: M.secoes, testes: M.testes, conclusoes: M.conclusoes, conclusaoPadrao: M.conclusaoPadrao, textos: M.textos, camposExtras: M.camposExtras, encaminhamento: M.encaminhamento, assinaturasExtras: M.assinaturasExtras }));

// Substitui {patrimonio}, {computador}, {setor}, {local}, {data} no texto impresso
function subst(t, L) {
  const hoje = fmt(new Date()).slice(0, 10);
  return String(t || '').replace(/\{(patrimonio|computador|setor|local|solicitante|chamado|data)\}/g, (_, k) =>
    k === 'data' ? hoje : (L[k] || `{${k}}`));
}

function aplicarModelo(L, M, novo) {
  L.modeloId = M.id;
  L.modeloSnap = copiaModelo(M);
  const temResultado = (L.testes || []).some(t => t.resultado || t.obs);
  if (novo || !temResultado) L.testes = (M.testes || []).map(nome => ({ nome, resultado: '', obs: '' }));
  else for (const nome of M.testes || []) if (!L.testes.some(t => t.nome === nome)) L.testes.push({ nome, resultado: '', obs: '' });
  if (!L.conclusao || !M.conclusoes.includes(L.conclusao)) L.conclusao = M.conclusaoPadrao || '';
  for (const [k, t] of Object.entries(M.textos || {})) if (t && !String(L[k] || '').trim()) L[k] = t;
  L.campos = L.campos || {};
  for (const c of M.camposExtras || []) if (!(c.id in L.campos)) L.campos[c.id] = '';
}

function renderModelPicker() {
  const el = $('#mod-laudos');
  const ativos = LD.modelos.filter(m => m.ativo !== false);
  el.innerHTML = `<div class="panel">
    <div class="head-row"><div><a href="#laudos" class="btn small ghost">← Laudos</a> <b class="ld-title">Novo laudo: escolha o modelo</b></div>
      <a href="#modelos" class="btn small ghost">Gerenciar modelos</a></div>
    ${LD.cur.snapshot ? `<p class="muted">Coleta vinculada: ${esc(LD.cur.snapshot.computador)} · ${esc(LD.cur.snapshot.horaColeta)}</p>` : ''}
    <div class="model-grid">${(ativos.length ? ativos : [MODELO_FALLBACK]).map(m => `<button class="model-card" data-pick="${esc(m.id)}">
      <b>${esc(m.nome)}</b><span>${esc(m.descricao || '')}</span>
      <small>${esc(m.titulo)} · ${m.conclusoes.map(c => esc((CONCLUSAO_TXT[c] || c).split(' –')[0])).join(', ')}</small></button>`).join('')}</div>
  </div>`;
  el.querySelectorAll('[data-pick]').forEach(b => b.addEventListener('click', () => {
    const M = LD.modelos.find(m => m.id === b.dataset.pick) || MODELO_FALLBACK;
    aplicarModelo(LD.cur, M, true);
    LD.dirty = true;
    renderEditor();
  }));
}

// ================================================================== editor
function coletaOptions(sel) {
  const list = srv.list || [];
  return `<option value="">— sem coleta vinculada —</option>` + list.map(m =>
    `<option value="${esc(m.id)}" ${m.id === sel ? 'selected' : ''}>${esc(m.patrimonio && !/^NAO /.test(m.patrimonio) ? m.patrimonio + ' · ' : '')}${esc(m.computador)} · ${fmt(new Date(m.recebidoEm)).slice(0, 16)}</option>`).join('');
}
const fld = (k, label, attrs = '') => `<label>${label}<input data-f="${k}" value="${esc(LD.cur[k] || '')}" ${attrs}></label>`;
const area = (k, label, rows = 3, ph = '') => `<label class="full">${label}<textarea data-f="${k}" rows="${rows}" placeholder="${esc(ph)}">${esc(LD.cur[k] || '')}</textarea></label>`;

function extrasForm(M, secao) {
  const L = LD.cur;
  return (M.camposExtras || []).filter(c => c.secao === secao).map(c => {
    const val = (L.campos || {})[c.id] || '';
    const lab = esc(c.rotulo) + (c.obrigatorio ? ' *' : '');
    if (c.tipo === 'textarea') return `<label class="full">${lab}<textarea data-c="${esc(c.id)}" rows="3">${esc(val)}</textarea></label>`;
    if (c.tipo === 'selecao') return `<label>${lab}<select data-c="${esc(c.id)}"><option value="">— selecione —</option>${(c.opcoes || []).map(o => `<option ${o === val ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select></label>`;
    return `<label>${lab}<input data-c="${esc(c.id)}" value="${esc(val)}" ${c.tipo === 'data' ? 'type="date"' : ''}></label>`;
  }).join('');
}

function renderEditor() {
  const L = LD.cur, el = $('#mod-laudos'), M = modeloDe(L);
  const rasc = L.status === 'rascunho';
  const assinado = !!(L.assinaturaDigital || L.assinaturaFisica);
  const diagOn = ['testes', 'coleta', 'achados', 'analise'].some(k => secOn(M, k)) || M.camposExtras.some(c => c.secao === 'diagnostico');
  const servOn = secOn(M, 'servicos') || secOn(M, 'pecas') || M.camposExtras.some(c => c.secao === 'servicos');
  el.innerHTML = `
  <div class="panel noprint ld-bar">
    <div><a href="#laudos" class="btn small ghost">← Laudos</a>
      <b class="ld-title">${L.id ? `${esc(M.rotuloNumero)} ${esc(L.numero)}` : 'Novo laudo'}</b>
      ${L.revisao ? `<small>revisão ${L.revisao}${L.atualizadoEm ? ' · salvo em ' + fmt(new Date(L.atualizadoEm)) : ''}</small>` : ''}
      <span id="ldDirty" class="badge warn" ${LD.dirty ? '' : 'hidden'}>não salvo</span></div>
    <div class="filters" style="margin:0">
      <label>Modelo <select id="ldModelo" ${rasc ? '' : 'disabled title="Só é possível trocar o modelo em rascunho"'}>
        ${(LD.modelos.length ? LD.modelos : [MODELO_FALLBACK]).filter(m => m.ativo !== false || m.id === L.modeloId).map(m => `<option value="${esc(m.id)}" ${m.id === L.modeloId ? 'selected' : ''}>${esc(m.nome)}</option>`).join('')}
        ${L.modeloId && !LD.modelos.some(m => m.id === L.modeloId) ? `<option selected>${esc(M.nome)} (removido)</option>` : ''}</select></label>
      <label>Situação <select data-f="status">${Object.entries(STATUS_TXT).map(([k, t]) => `<option value="${k}" ${L.status === k ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
      ${assinado ? '' : '<button class="btn" id="ldSave">Salvar</button>'}
      <button class="btn ghost" id="ldPdf">Baixar PDF</button>
      ${assinado ? '' : `<button class="btn" id="ldSign" ${L.id ? '' : 'disabled title="Salve o laudo primeiro"'}>Assinar…</button>`}
      ${!assinado && L.id && L.status === 'emitido' ? '<button class="btn ghost" id="ldVia" title="Registrar a digitalização da via assinada à mão">Enviar via assinada</button>' : ''}
    </div>
    <p class="err" id="ldErr" hidden style="flex-basis:100%;margin:0"></p>
  </div>
  ${faixaAssinatura(L)}

  <div class="panel noprint">
    <h2>${esc(secTit(M, 'identificacao'))}</h2>
    <div class="rep-grid">
      <label class="full">Coleta do diag-hardware vinculada <select id="ldColeta">${coletaOptions(L.coletaId)}</select></label>
      ${fld('patrimonio', 'Patrimônio')}${fld('computador', 'Nome do computador')}${fld('setor', 'Setor')}${fld('local', 'Local')}
      ${extrasForm(M, 'identificacao')}
    </div>
    ${L.snapshot ? `<p class="muted" style="margin:8px 0 0">Coleta de ${esc(L.snapshot.horaColeta)} · ${esc(L.snapshot.fabricanteModelo)} · ${esc(L.snapshot.cpu || '')}${L.snapshot.memoriaGB ? ' · ' + L.snapshot.memoriaGB + ' GB RAM' : ''}${L.snapshot.temSaude ? '' : ' · <b>coleta sem dados de saúde (script antigo)</b>'}</p>` : '<p class="muted" style="margin:8px 0 0">Sem coleta vinculada, o laudo não terá dados técnicos automáticos.</p>'}
  </div>

  ${secOn(M, 'solicitacao') ? `<div class="panel noprint">
    <h2>${esc(secTit(M, 'solicitacao'))}</h2>
    <div class="rep-grid">
      ${fld('solicitante', 'Solicitante')}${fld('chamado', 'Nº do chamado / OS')}${fld('dataAbertura', 'Data de abertura', 'type="date"')}
      ${extrasForm(M, 'solicitacao')}
      ${area('problema', 'Problema relatado', 3, 'Descrição do problema conforme o usuário/solicitante')}
    </div>
  </div>` : ''}

  ${diagOn ? `<div class="panel noprint">
    <h2>${esc(secOn(M, 'diagnostico') ? secTit(M, 'diagnostico') : 'Diagnóstico')}</h2>
    ${(secOn(M, 'achados') || secOn(M, 'coleta')) && L.snapshot ? `<h3>${esc(secTit(M, 'achados'))}</h3>${achadosHtml(L.snapshot.achados || [], L.snapshot.temSaude ? undefined : 'Coleta sem dados de saúde.')}` : ''}
    ${secOn(M, 'testes') ? `<h3>${esc(secTit(M, 'testes'))}</h3><div id="ldTestes"></div>` : ''}
    <div class="rep-grid">${extrasForm(M, 'diagnostico')}
    ${secOn(M, 'analise') ? area('diagnostico', secTit(M, 'analise'), 5, 'O que foi verificado, como e o que foi constatado') : ''}</div>
  </div>` : ''}

  ${servOn ? `<div class="panel noprint">
    <h2>${esc(secOn(M, 'servicos') ? secTit(M, 'servicos') : secTit(M, 'pecas'))}</h2>
    <div class="rep-grid">${secOn(M, 'servicos') ? area('solucao', 'Serviços / procedimentos realizados', 4, 'Ex.: substituição da fonte, limpeza interna, reinstalação do sistema...') : ''}
    ${extrasForm(M, 'servicos')}</div>
    ${secOn(M, 'pecas') ? `${secOn(M, 'servicos') ? `<h3>${esc(secTit(M, 'pecas'))}</h3>` : ''}<div id="ldPecas"></div>` : ''}
  </div>` : ''}

  ${secOn(M, 'conclusao') || secOn(M, 'recomendacoes') || secOn(M, 'observacoes') ? `<div class="panel noprint">
    <h2>${esc(secOn(M, 'conclusao') ? secTit(M, 'conclusao') : 'Encerramento')}</h2>
    <div class="rep-grid">
      ${secOn(M, 'conclusao') ? `<label class="full">Conclusão <select data-f="conclusao"><option value="">— selecione —</option>${M.conclusoes.map(k => `<option value="${k}" ${L.conclusao === k ? 'selected' : ''}>${esc(CONCLUSAO_TXT[k] || k)}</option>`).join('')}</select></label>
      ${area('justificativa', 'Justificativa técnica', 3)}` : ''}
      ${extrasForm(M, 'conclusao')}
      ${secOn(M, 'recomendacoes') ? area('recomendacoes', secTit(M, 'recomendacoes'), 2) : ''}
      ${secOn(M, 'observacoes') ? area('observacoes', secTit(M, 'observacoes'), 2) : ''}
    </div>
    ${M.encaminhamento ? `<p class="muted" style="margin:10px 0 0">Texto de encaminhamento do modelo: “${esc(M.encaminhamento)}”</p>` : ''}
  </div>` : ''}

  ${secOn(M, 'anexos') ? '<div class="panel noprint" id="ldAnexos"></div>' : ''}
  <p class="muted noprint" style="margin:-4px 0 12px">Nos textos, {patrimonio}, {computador}, {setor}, {local}, {solicitante}, {chamado} e {data} são substituídos na impressão.</p>
  <div id="ldPaper"></div>`;

  el.querySelectorAll('[data-f]').forEach(i => i.addEventListener('input', () => { L[i.dataset.f] = i.value; markDirty(); }));
  el.querySelectorAll('[data-c]').forEach(i => i.addEventListener('input', () => { L.campos = L.campos || {}; L.campos[i.dataset.c] = i.value; markDirty(); }));
  $('#ldColeta').addEventListener('change', async e => { await vincularColeta(e.target.value); renderEditor(); });
  $('#ldModelo').addEventListener('change', e => {
    const N = LD.modelos.find(m => m.id === e.target.value);
    if (!N) return;
    if (!confirm(`Aplicar o modelo "${N.nome}"? Os campos já preenchidos são mantidos.`)) { e.target.value = L.modeloId; return; }
    aplicarModelo(L, N, false); markDirty(); renderEditor();
  });
  if ($('#ldSave')) $('#ldSave').addEventListener('click', () => saveLaudo());
  $('#ldPdf').addEventListener('click', baixarPdfLaudo);
  if ($('#ldSign')) $('#ldSign').addEventListener('click', abrirAssinatura);
  if ($('#ldVia')) $('#ldVia').addEventListener('click', enviarDigitalizada);
  if (secOn(M, 'testes')) renderTestes();
  if (secOn(M, 'pecas')) renderPecas();
  if (secOn(M, 'anexos')) renderLaudoAnexos();
  renderLaudoPaper();
  if (assinado) { // laudo assinado: somente leitura
    el.querySelectorAll('.panel:not(.ld-bar):not(.sig-ok) :is(input, select, textarea, button), #ldModelo, .ld-bar [data-f="status"]').forEach(x => { x.disabled = true; });
    el.querySelectorAll('.panel:not(.ld-bar) label.btn').forEach(x => x.classList.add('is-disabled'));
  }
}

function markDirty() {
  LD.dirty = true;
  const d = $('#ldDirty'); if (d) d.hidden = false;
  clearTimeout(LD.timer);
  LD.timer = setTimeout(renderLaudoPaper, 350);
}

function renderTestes() {
  const L = LD.cur, box = $('#ldTestes');
  if (!box) return;
  box.innerHTML = `<div class="tablewrap"><table><thead><tr><th class="nosort">Teste</th><th class="nosort">Resultado</th><th class="nosort">Observação</th><th class="nosort"></th></tr></thead><tbody>
    ${L.testes.map((t, i) => `<tr>
      <td><input data-t="${i}:nome" value="${esc(t.nome)}" class="w100"></td>
      <td><select data-t="${i}:resultado">${Object.entries(RESULTADO_TXT).map(([k, x]) => `<option value="${k}" ${t.resultado === k ? 'selected' : ''}>${k ? x : 'não realizado'}</option>`).join('')}</select></td>
      <td><input data-t="${i}:obs" value="${esc(t.obs)}" class="w100"></td>
      <td><button class="btn small ghost" data-tdel="${i}" title="Remover">×</button></td></tr>`).join('')}
    </tbody></table></div><button class="btn small ghost" id="ldTAdd" style="margin-top:6px">+ Teste</button>`;
  box.querySelectorAll('[data-t]').forEach(i => i.addEventListener('input', () => { const [n, k] = i.dataset.t.split(':'); L.testes[n][k] = i.value; markDirty(); }));
  box.querySelectorAll('[data-tdel]').forEach(b => b.addEventListener('click', () => { L.testes.splice(+b.dataset.tdel, 1); markDirty(); renderTestes(); }));
  $('#ldTAdd').addEventListener('click', () => { L.testes.push({ nome: '', resultado: '', obs: '' }); markDirty(); renderTestes(); });
}

function renderPecas() {
  const L = LD.cur, box = $('#ldPecas');
  if (!box) return;
  box.innerHTML = `${L.pecas.length ? `<div class="tablewrap"><table><thead><tr><th class="nosort">Item</th><th class="nosort">Qtd</th><th class="nosort">Situação</th><th class="nosort">Observação</th><th class="nosort"></th></tr></thead><tbody>
    ${L.pecas.map((p, i) => `<tr>
      <td><input data-p="${i}:item" value="${esc(p.item)}" class="w100" placeholder="ex.: Fonte ATX 500 W"></td>
      <td><input data-p="${i}:qtd" type="number" min="0" max="999" value="${esc(p.qtd)}" style="width:70px"></td>
      <td><select data-p="${i}:acao">${Object.entries(ACAO_TXT).map(([k, x]) => `<option value="${k}" ${p.acao === k ? 'selected' : ''}>${x}</option>`).join('')}</select></td>
      <td><input data-p="${i}:obs" value="${esc(p.obs)}" class="w100"></td>
      <td><button class="btn small ghost" data-pdel="${i}" title="Remover">×</button></td></tr>`).join('')}
    </tbody></table></div>` : '<p class="muted">Nenhuma peça informada.</p>'}<button class="btn small ghost" id="ldPAdd" style="margin-top:6px">+ Peça</button>`;
  box.querySelectorAll('[data-p]').forEach(i => i.addEventListener('input', () => { const [n, k] = i.dataset.p.split(':'); L.pecas[n][k] = k === 'qtd' ? (parseInt(i.value, 10) || 0) : i.value; markDirty(); }));
  box.querySelectorAll('[data-pdel]').forEach(b => b.addEventListener('click', () => { L.pecas.splice(+b.dataset.pdel, 1); markDirty(); renderPecas(); }));
  $('#ldPAdd').addEventListener('click', () => { L.pecas.push({ item: '', qtd: 1, acao: '', obs: '' }); markDirty(); renderPecas(); });
}

function ldErr(msg) { const e = $('#ldErr'); if (e) { e.textContent = msg || ''; e.hidden = !msg; } }

async function saveLaudo({ silent = false } = {}) {
  const L = LD.cur, M = modeloDe(L);
  if (L.status === 'emitido') {
    const falta = [];
    if (secOn(M, 'solicitacao') && !String(L.problema || '').trim()) falta.push('problema relatado');
    if (secOn(M, 'analise') && !String(L.diagnostico || '').trim()) falta.push(secTit(M, 'analise').toLowerCase());
    if (secOn(M, 'servicos') && !secOn(M, 'analise') && !String(L.solucao || '').trim()) falta.push('serviços executados');
    if (secOn(M, 'conclusao') && !L.conclusao) falta.push('conclusão');
    for (const c of M.camposExtras || []) if (c.obrigatorio && !String((L.campos || {})[c.id] || '').trim()) falta.push(c.rotulo.toLowerCase());
    if (falta.length) { ldErr('Para emitir, preencha: ' + falta.join(', ') + '.'); return false; }
  }
  ldErr('');
  const body = JSON.stringify({ ...L, revisao: L.revisao || undefined });
  const r = await api(L.id ? 'api/laudos/' + encodeURIComponent(L.id) : 'api/laudos', { method: L.id ? 'PUT' : 'POST', body, headers: { 'Content-Type': 'application/json' } }).catch(() => null);
  const j = r ? await r.json().catch(() => ({})) : {};
  if (!r || !r.ok) { ldErr(j.erro || 'Falha ao salvar no servidor.'); return false; }
  const novo = !L.id;
  LD.cur = j; LD.dirty = false;
  if (novo) history.replaceState(null, '', '#laudo/' + j.id);
  if (!silent) renderEditor(); else { const d = $('#ldDirty'); if (d) d.hidden = true; }
  return true;
}

function printLaudo() {
  askPrint(() => {
    const M = modeloDe(LD.cur);
    LD.cur.assinatura = { responsavel: rep.responsavel, cargo: rep.cargo, matricula: rep.matricula, cidade: rep.cidade, data: rep.data };
    setPageFooter(`${M.titulo} – ${M.rotuloNumero} ${LD.cur.numero || '(não salvo)'}`);
    renderLaudoPaper();
    if (LD.cur.id) saveLaudo({ silent: true });
  });
}

// ================================================================== anexos do laudo
const ldAnxBase = () => `api/laudos/${encodeURIComponent(LD.cur.id)}/anexos`;
const ldAnxUrl = aid => `${ldAnxBase()}/${aid}${srv.token ? '?token=' + encodeURIComponent(srv.token) : ''}`;
async function loadLaudoAnexos() {
  LD.anexos = [];
  if (!LD.cur || !LD.cur.id) return;
  const r = await api(ldAnxBase()).catch(() => null);
  if (r && r.ok) LD.anexos = (await r.json()).map(a => ({ ...a, url: ldAnxUrl(a.aid) }));
}

function renderLaudoAnexos() {
  const box = $('#ldAnexos');
  if (!box) return;
  box.innerHTML = `<div class="head-row"><h2 style="margin:0">Anexos (${LD.anexos.length})</h2>
      <label class="btn small">Adicionar fotos / PDF<input id="ldAnxIn" type="file" accept="image/jpeg,image/png,image/webp,image/gif,application/pdf" multiple hidden></label></div>
    ${LD.cur.id ? '' : '<p class="muted">O laudo será salvo automaticamente ao adicionar o primeiro anexo.</p>'}
    <p class="err" id="ldAnxMsg" hidden></p>
    <div class="anx-list">${LD.anexos.map((a, n) => `<div class="anx-item">
      <div class="anx-thumb">${a.tipo.startsWith('image/') ? `<img src="${esc(a.url)}" alt="">` : '<span>PDF</span>'}</div>
      <div class="anx-info"><div><b>Anexo ${n + 1}</b> · ${esc(a.nome)} · ${tamanhoTxt(a.tamanho)} · <span class="muted">${anexoDataTxt(a)}</span></div>
        <div class="mono anx-hash">SHA-256 ${esc(a.sha256)}</div>
        <input data-ldanx="${esc(a.aid)}" value="${esc(a.legenda || '')}" maxlength="300" placeholder="Descrição do anexo"></div>
      <button class="btn small ghost" data-ldanxdel="${esc(a.aid)}">Remover</button></div>`).join('')}</div>`;
  const msg = t => { const m = $('#ldAnxMsg'); m.textContent = t; m.hidden = !t; };
  $('#ldAnxIn').addEventListener('change', async e => {
    const files = [...e.target.files]; e.target.value = '';
    if (!LD.cur.id && !(await saveLaudo({ silent: true }))) { msg('Salve o laudo antes de anexar.'); return; }
    const erros = [];
    for (const f of files) {
      const tipo = (f.type || '').toLowerCase();
      if (!ANX_OK.test(tipo)) { erros.push(`${f.name}: tipo não suportado.`); continue; }
      const u8 = new Uint8Array(await f.arrayBuffer());
      const sha = await sha256Hex(u8);
      const r = await api(ldAnxBase(), { method: 'POST', body: u8, headers: {
        'Content-Type': tipo, 'X-Nome': encodeURIComponent(f.name), 'X-Sha256': sha,
        'X-Modificado': new Date(f.lastModified).toISOString(), 'X-Capturada': tipo === 'image/jpeg' ? exifDate(u8) || '' : '' } }).catch(() => null);
      const j = r ? await r.json().catch(() => ({})) : {};
      if (!r || !r.ok) { erros.push(`${f.name}: ${j.erro || 'falha no envio'}`); continue; }
      LD.anexos.push({ ...j, url: ldAnxUrl(j.aid) });
    }
    renderEditor();
    if (erros.length) { const m = $('#ldAnxMsg'); m.textContent = erros.join(' '); m.hidden = false; }
  });
  box.querySelectorAll('[data-ldanx]').forEach(i => i.addEventListener('change', async () => {
    const a = LD.anexos.find(x => x.aid === i.dataset.ldanx); if (!a) return;
    const r = await api(`${ldAnxBase()}/${a.aid}`, { method: 'PUT', body: JSON.stringify({ legenda: i.value }), headers: { 'Content-Type': 'application/json' } }).catch(() => null);
    if (r && r.ok) { a.legenda = i.value; renderLaudoPaper(); } else msg('Não foi possível salvar a descrição.');
  }));
  box.querySelectorAll('[data-ldanxdel]').forEach(b => b.addEventListener('click', async () => {
    const a = LD.anexos.find(x => x.aid === b.dataset.ldanxdel);
    if (!a || !confirm(`Remover o anexo "${a.nome}"?`)) return;
    const r = await api(`${ldAnxBase()}/${a.aid}`, { method: 'DELETE' }).catch(() => null);
    if (!r || !r.ok) { msg('Não foi possível remover.'); return; }
    LD.anexos = LD.anexos.filter(x => x !== a); renderLaudoAnexos(); renderLaudoPaper();
  }));
}

// laudo a partir da coleta aberta no módulo de remoção
function novoLaudoDaColeta() {
  if (!state.origin || state.origin.tipo !== 'servidor') return;
  const m = state.origin.meta;
  pendingNovo = { coletaId: m.id, campos: {} };
  LD.cur = null;
  location.hash = 'laudo/novo';
}
