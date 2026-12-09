'use strict';
/*
  Laudos › "Gerenciar modelos": lista, editor de modelo (seções, textos padrão, campos extras) e prévia.
  Depende de laudos.js e laudo-documento.js (prévia).
*/

// ================================================================== gerenciar modelos
const MD = { cur: null, dirty: false, timer: null };

async function renderModelos() {
  const el = $('#mod-laudos');
  el.innerHTML = '<div class="panel">Carregando...</div>';
  if (!(await needServer(el))) return;
  await loadModelos();
  el.innerHTML = `<div class="panel">
    <div class="head-row"><div><a href="#laudos" class="btn small ghost">← Laudos</a> <b class="ld-title">Modelos de laudo</b></div>
      <a href="#modelo/novo" class="btn">Novo modelo</a></div>
    <p class="muted">O modelo define o título do documento, as seções e seus nomes, os testes, as conclusões permitidas, textos pré-preenchidos, campos extras e assinaturas. Cada laudo guarda uma cópia do modelo usado: alterar um modelo não muda laudos já criados.</p>
    <div class="tablewrap"><table class="clickable"><thead><tr><th class="nosort">Modelo</th><th class="nosort">Documento</th><th class="nosort">Conclusões</th><th class="nosort">Campos extras</th><th class="nosort">Situação</th><th class="nosort"></th></tr></thead><tbody>
    ${LD.modelos.map(m => `<tr data-edit-modelo="${esc(m.id)}">
      <td><b>${esc(m.nome)}</b>${m.padrao ? ' <span class="badge">padrão</span>' : ''}<br><small>${esc(m.descricao || '')}</small></td>
      <td>${esc(m.titulo)}<br><small>${esc(m.rotuloNumero)}</small></td>
      <td><small>${m.conclusoes.map(c => esc((CONCLUSAO_TXT[c] || c).split(' –')[0])).join(', ')}</small></td>
      <td>${m.camposExtras.length || '—'}</td>
      <td><span class="badge ${m.ativo !== false ? 'ok' : ''}">${m.ativo !== false ? 'Ativo' : 'Inativo'}</span></td>
      <td><a class="btn small ghost" href="#modelo/dup:${esc(m.id)}" data-stop>Duplicar</a></td></tr>`).join('')}
    </tbody></table></div></div>`;
  el.querySelectorAll('[data-stop]').forEach(a => a.addEventListener('click', e => e.stopPropagation()));
  el.querySelectorAll('[data-edit-modelo]').forEach(tr => tr.addEventListener('click', () => { location.hash = 'modelo/' + tr.dataset.editModelo; }));
}

async function editModelo(id) {
  const el = $('#mod-laudos');
  el.innerHTML = '<div class="panel">Carregando...</div>';
  if (!(await needServer(el))) return;
  await loadModelos();
  const clone = o => JSON.parse(JSON.stringify(o));
  if (id === 'novo') MD.cur = { ...clone(MODELO_FALLBACK), id: '', nome: 'Novo modelo', descricao: '', padrao: false, ativo: true, ordem: 100 };
  else if (id.startsWith('dup:')) {
    const src = LD.modelos.find(m => m.id === id.slice(4));
    if (!src) { el.innerHTML = '<div class="panel"><p class="err">Modelo não encontrado.</p></div>'; return; }
    MD.cur = { ...clone(src), id: '', padrao: false, nome: src.nome + ' (cópia)', ordem: 100 };
  } else {
    const src = LD.modelos.find(m => m.id === id);
    if (!src) { el.innerHTML = '<div class="panel"><p class="err">Modelo não encontrado.</p><a class="btn small ghost" href="#modelos">Voltar</a></div>'; return; }
    MD.cur = clone(src);
  }
  MD.cur.secoes = { ...clone(MODELO_FALLBACK.secoes), ...(MD.cur.secoes || {}) };
  MD.cur.textos = MD.cur.textos || {};
  MD.dirty = id === 'novo' || id.startsWith('dup:');
  renderModeloEditor();
}

function mdDirty() {
  MD.dirty = true;
  const d = $('#mdDirty'); if (d) d.hidden = false;
  clearTimeout(MD.timer);
  MD.timer = setTimeout(previewModelo, 350);
}

function renderModeloEditor() {
  const M = MD.cur, el = $('#mod-laudos');
  const TX = [['problema', 'Problema relatado'], ['diagnostico', 'Análise técnica'], ['solucao', 'Serviços executados'], ['justificativa', 'Justificativa da conclusão'], ['recomendacoes', 'Recomendações'], ['observacoes', 'Observações']];
  el.innerHTML = `
  <div class="panel noprint ld-bar">
    <div><a href="#modelos" class="btn small ghost">← Modelos</a> <b class="ld-title">${esc(M.nome)}</b>
      ${M.padrao ? '<span class="badge">padrão</span>' : ''} <span id="mdDirty" class="badge warn" ${MD.dirty ? '' : 'hidden'}>não salvo</span></div>
    <div class="filters" style="margin:0">
      ${M.id ? `<a class="btn small ghost" href="#modelo/dup:${esc(M.id)}">Duplicar</a>` : ''}
      ${M.padrao ? '<button class="btn small ghost" id="mdRestore">Restaurar padrão</button>' : ''}
      ${M.id && !M.padrao ? '<button class="btn small ghost" id="mdDel">Excluir</button>' : ''}
      <button class="btn" id="mdSave">Salvar modelo</button>
    </div>
    <p class="err" id="mdErr" hidden style="flex-basis:100%;margin:0"></p>
  </div>

  <div class="panel noprint"><h2>Geral</h2>
    <div class="rep-grid">
      <label>Nome do modelo<input data-m="nome" value="${esc(M.nome)}" maxlength="80"></label>
      <label>Título do documento<input data-m="titulo" value="${esc(M.titulo)}" maxlength="80"></label>
      <label>Subtítulo<input data-m="subtitulo" value="${esc(M.subtitulo || '')}" maxlength="120"></label>
      <label>Rótulo do número<input data-m="rotuloNumero" value="${esc(M.rotuloNumero)}" maxlength="30" placeholder="ex.: Laudo nº, Atendimento nº"></label>
      <label class="full">Descrição (aparece na escolha do modelo)<input data-m="descricao" value="${esc(M.descricao || '')}" maxlength="200"></label>
      <label>Ordem na lista<input data-m="ordem" type="number" min="0" max="9999" value="${esc(M.ordem ?? 100)}"></label>
      <label class="chk"><input type="checkbox" data-mb="ativo" ${M.ativo !== false ? 'checked' : ''}> Ativo (disponível para novos laudos)</label>
    </div>
  </div>

  <div class="panel noprint"><h2>Seções</h2>
    <p class="muted">Desmarque o que não deve aparecer e ajuste o nome de cada seção no documento. "Diagnóstico" agrupa testes, dados da coleta, achados e análise; se ele estiver desmarcado, os itens marcados viram seções próprias.</p>
    <div class="tablewrap"><table><thead><tr><th class="nosort">Exibir</th><th class="nosort">Seção</th><th class="nosort">Título no documento</th></tr></thead><tbody>
    ${SEC_KEYS.map(k => `<tr><td><input type="checkbox" data-son="${k}" ${M.secoes[k].on ? 'checked' : ''}></td><td>${['testes', 'coleta', 'achados', 'analise'].includes(k) ? '&nbsp;&nbsp;↳ ' : ''}${esc(SEC_TITULOS[k])}</td>
      <td><input data-stit="${k}" value="${esc(M.secoes[k].titulo)}" class="w100" maxlength="80"></td></tr>`).join('')}
    </tbody></table></div>
  </div>

  <div class="panel noprint"><h2>Conclusão e testes</h2>
    <div class="rep-grid">
      <div class="full"><div class="lbl">Conclusões permitidas</div>
        <div class="chk-list">${Object.entries(CONCLUSAO_TXT).filter(([k]) => k).map(([k, t]) => `<label class="chk"><input type="checkbox" data-conc="${k}" ${M.conclusoes.includes(k) ? 'checked' : ''}> ${esc(t)}</label>`).join('')}</div></div>
      <label>Conclusão já selecionada<select data-m="conclusaoPadrao"><option value="">— nenhuma —</option>${M.conclusoes.map(k => `<option value="${k}" ${M.conclusaoPadrao === k ? 'selected' : ''}>${esc((CONCLUSAO_TXT[k] || k).split(' –')[0])}</option>`).join('')}</select></label>
      <label class="full">Testes padrão (um por linha)<textarea id="mdTestes" rows="6">${esc((M.testes || []).join('\n'))}</textarea></label>
    </div>
  </div>

  <div class="panel noprint"><h2>Textos pré-preenchidos</h2>
    <p class="muted">Entram no laudo novo quando o campo está vazio. Use {patrimonio}, {computador}, {setor}, {local}, {solicitante}, {chamado} e {data}; eles são substituídos na impressão.</p>
    <div class="rep-grid">${TX.map(([k, l]) => `<label class="full">${l}<textarea data-tx="${k}" rows="2">${esc(M.textos[k] || '')}</textarea></label>`).join('')}</div>
  </div>

  <div class="panel noprint"><h2>Campos extras</h2>
    <p class="muted">Campos próprios deste modelo, como nota fiscal, fornecedor ou estado de conservação. Aparecem na seção escolhida, no formulário e no documento.</p>
    <div id="mdCampos"></div>
  </div>

  <div class="panel noprint"><h2>Encerramento</h2>
    <div class="rep-grid">
      <label class="full">Texto de encaminhamento (antes da assinatura)<textarea data-m="encaminhamento" rows="2" maxlength="2000" placeholder="ex.: Encaminha-se ao Setor de Patrimônio para as providências cabíveis.">${esc(M.encaminhamento || '')}</textarea></label>
      <label class="full">Assinaturas adicionais (uma por linha, até 4)<textarea id="mdAssin" rows="3" placeholder="ex.: Responsável pelo setor de origem">${esc((M.assinaturasExtras || []).join('\n'))}</textarea></label>
    </div>
  </div>

  <h2 class="noprint" style="margin:18px 0 8px">Pré-visualização (dados de exemplo)</h2>
  <div id="ldPaper"></div>`;

  el.querySelectorAll('[data-m]').forEach(i => i.addEventListener('input', () => { M[i.dataset.m] = i.dataset.m === 'ordem' ? parseInt(i.value, 10) || 0 : i.value; mdDirty(); }));
  el.querySelectorAll('[data-mb]').forEach(i => i.addEventListener('change', () => { M[i.dataset.mb] = i.checked; mdDirty(); }));
  el.querySelectorAll('[data-son]').forEach(i => i.addEventListener('change', () => { M.secoes[i.dataset.son].on = i.checked; mdDirty(); }));
  el.querySelectorAll('[data-stit]').forEach(i => i.addEventListener('input', () => { M.secoes[i.dataset.stit].titulo = i.value; mdDirty(); }));
  el.querySelectorAll('[data-tx]').forEach(i => i.addEventListener('input', () => { M.textos[i.dataset.tx] = i.value; mdDirty(); }));
  el.querySelectorAll('[data-conc]').forEach(i => i.addEventListener('change', () => {
    const k = i.dataset.conc;
    M.conclusoes = Object.keys(CONCLUSAO_TXT).filter(c => c && (c === k ? i.checked : M.conclusoes.includes(c)));
    if (!M.conclusoes.includes(M.conclusaoPadrao)) M.conclusaoPadrao = '';
    mdDirty(); renderModeloEditor();
  }));
  $('#mdTestes').addEventListener('input', e => { M.testes = e.target.value.split('\n').map(s => s.trim()).filter(Boolean); mdDirty(); });
  $('#mdAssin').addEventListener('input', e => { M.assinaturasExtras = e.target.value.split('\n').map(s => s.trim()).filter(Boolean).slice(0, 4); mdDirty(); });
  $('#mdSave').addEventListener('click', saveModelo);
  if ($('#mdDel')) $('#mdDel').addEventListener('click', async () => {
    if (!confirm(`Excluir o modelo "${M.nome}"? Laudos já criados com ele não são afetados.`)) return;
    const r = await api('api/modelos/' + encodeURIComponent(M.id), { method: 'DELETE' }).catch(() => null);
    if (r && r.ok) { MD.dirty = false; location.hash = 'modelos'; } else mdErr('Não foi possível excluir.');
  });
  if ($('#mdRestore')) $('#mdRestore').addEventListener('click', async () => {
    if (!confirm('Restaurar este modelo para a configuração original? As alterações feitas nele serão perdidas.')) return;
    const r = await api(`api/modelos/${encodeURIComponent(M.id)}/restaurar`, { method: 'POST' }).catch(() => null);
    if (r && r.ok) { MD.cur = await r.json(); MD.dirty = false; await loadModelos(); renderModeloEditor(); } else mdErr('Não foi possível restaurar.');
  });
  renderCamposExtras();
  previewModelo();
}

function renderCamposExtras() {
  const M = MD.cur, box = $('#mdCampos');
  box.innerHTML = `${M.camposExtras.length ? `<div class="tablewrap"><table><thead><tr><th class="nosort">Rótulo</th><th class="nosort">Tipo</th><th class="nosort">Opções (separadas por ;)</th><th class="nosort">Seção</th><th class="nosort">Obrigatório</th><th class="nosort"></th></tr></thead><tbody>
    ${M.camposExtras.map((c, i) => `<tr>
      <td><input data-ce="${i}:rotulo" value="${esc(c.rotulo)}" class="w100" maxlength="80"></td>
      <td><select data-ce="${i}:tipo">${Object.entries(TIPO_CAMPO_TXT).map(([k, t]) => `<option value="${k}" ${c.tipo === k ? 'selected' : ''}>${t}</option>`).join('')}</select></td>
      <td><input data-ce="${i}:opcoes" value="${esc((c.opcoes || []).join('; '))}" class="w100" ${c.tipo === 'selecao' ? '' : 'disabled placeholder="só para lista"'}></td>
      <td><select data-ce="${i}:secao">${Object.entries(SEC_CAMPO_TXT).map(([k, t]) => `<option value="${k}" ${c.secao === k ? 'selected' : ''}>${t}</option>`).join('')}</select></td>
      <td style="text-align:center"><input type="checkbox" data-ceob="${i}" ${c.obrigatorio ? 'checked' : ''}></td>
      <td><button class="btn small ghost" data-cedel="${i}">×</button></td></tr>`).join('')}
    </tbody></table></div>` : '<p class="muted">Nenhum campo extra.</p>'}
    <button class="btn small ghost" id="mdCAdd" style="margin-top:6px">+ Campo</button>
    <p class="muted" style="margin:6px 0 0">Campos obrigatórios precisam estar preenchidos para emitir o laudo.</p>`;
  box.querySelectorAll('[data-ce]').forEach(i => i.addEventListener(i.tagName === 'SELECT' ? 'change' : 'input', () => {
    const [n, k] = i.dataset.ce.split(':');
    M.camposExtras[n][k] = k === 'opcoes' ? i.value.split(';').map(s => s.trim()).filter(Boolean) : i.value;
    if (!M.camposExtras[n].id) M.camposExtras[n].id = slugCampo(M.camposExtras[n].rotulo, n);
    mdDirty();
    if (k === 'tipo') renderCamposExtras();
  }));
  box.querySelectorAll('[data-ceob]').forEach(i => i.addEventListener('change', () => { M.camposExtras[i.dataset.ceob].obrigatorio = i.checked; mdDirty(); }));
  box.querySelectorAll('[data-cedel]').forEach(b => b.addEventListener('click', () => { M.camposExtras.splice(+b.dataset.cedel, 1); mdDirty(); renderCamposExtras(); }));
  $('#mdCAdd').addEventListener('click', () => {
    if (M.camposExtras.length >= 20) return;
    M.camposExtras.push({ id: '', rotulo: 'Novo campo', tipo: 'texto', opcoes: [], secao: 'identificacao', obrigatorio: false });
    M.camposExtras[M.camposExtras.length - 1].id = slugCampo('campo', M.camposExtras.length + Date.now() % 1000);
    mdDirty(); renderCamposExtras();
  });
}
function slugCampo(t, n) {
  return (String(t || 'campo').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 24) || 'campo') + '_' + n;
}

function mdErr(msg) { const e = $('#mdErr'); if (e) { e.textContent = msg || ''; e.hidden = !msg; } }

async function saveModelo() {
  const M = MD.cur;
  if (!String(M.nome || '').trim()) return mdErr('Informe o nome do modelo.');
  if (!M.conclusoes.length && M.secoes.conclusao.on) return mdErr('Marque pelo menos uma conclusão permitida.');
  mdErr('');
  const r = await api(M.id ? 'api/modelos/' + encodeURIComponent(M.id) : 'api/modelos', { method: M.id ? 'PUT' : 'POST', body: JSON.stringify(M), headers: { 'Content-Type': 'application/json' } }).catch(() => null);
  const j = r ? await r.json().catch(() => ({})) : {};
  if (!r || !r.ok) return mdErr(j.erro || 'Falha ao salvar o modelo.');
  MD.cur = j; MD.dirty = false;
  await loadModelos();
  history.replaceState(null, '', '#modelo/' + j.id);
  renderModeloEditor();
}

function previewModelo() {
  const M = MD.cur;
  if (!M || !$('#ldPaper')) return;
  const hoje = toLocalInput(new Date()).slice(0, 10);
  const exemplo = {
    numero: '0000/' + new Date().getFullYear(), revisao: 1, status: 'emitido', patrimonio: '000000', computador: 'PC000000',
    setor: 'Setor de exemplo', local: 'Sala 1', solicitante: 'Solicitante de exemplo', chamado: 'CH-0000', dataAbertura: hoje,
    problema: M.textos.problema || 'Descrição do problema relatado pelo usuário.',
    diagnostico: M.textos.diagnostico || 'Descrição técnica do que foi verificado e constatado.',
    solucao: M.textos.solucao || 'Descrição dos serviços executados.',
    conclusao: M.conclusaoPadrao || M.conclusoes[0] || '', justificativa: M.textos.justificativa || 'Justificativa técnica da conclusão.',
    recomendacoes: M.textos.recomendacoes || 'Recomendações ao setor.', observacoes: M.textos.observacoes || '',
    testes: (M.testes || []).slice(0, 4).map((nome, i) => ({ nome, resultado: i === 2 ? 'falha' : 'ok', obs: '' })),
    pecas: [{ item: 'Peça de exemplo', qtd: 1, acao: 'a_substituir', obs: '' }],
    campos: Object.fromEntries((M.camposExtras || []).map(c => [c.id, c.tipo === 'selecao' ? (c.opcoes[0] || '') : c.tipo === 'data' ? hoje : 'Exemplo'])),
    assinatura: { responsavel: rep.responsavel, cargo: rep.cargo, matricula: rep.matricula, cidade: rep.cidade, data: hoje },
    snapshot: null, modeloSnap: copiaModelo(M),
  };
  const salvo = LD.cur, anx = LD.anexos;
  LD.cur = exemplo; LD.anexos = [];
  try { renderLaudoPaper(); } finally { LD.cur = salvo; LD.anexos = anx; }
}
