'use strict';
// Auditoria: quem fez o quê (filtros por período, usuário, ação e texto; CSV) e o Arquivo (dados antigos que
// passaram do prazo: baixar em CSV ou no original .jsonl.gz). Rota #auditoria.
const AUD = { de: '', ate: '', usuario: '', acao: '', q: '', regs: [], total: 0 };
const AUD_ACAO_TXT = {
  login: 'Entrou', login_falhou: 'Tentativa de login errada', senha_trocada: 'Trocou a própria senha', usuario_criado: 'Usuário criado', usuario_alterado: 'Usuário alterado', usuario_excluido: 'Usuário excluído',
  configuracoes: 'Configurações alteradas', recebimentos_textos: 'Textos personalizados', arquivo_baixado: 'Arquivo baixado',
  envio_recebido: 'Coleta recebida de um PC', envio_recusado: 'Coleta recusada', envio_duplicado: 'Coleta repetida', envio_interrompido: 'Envio interrompido', download: 'Coleta baixada', download_pacote_coleta: 'Scripts baixados',
  laudo_criado: 'Laudo criado', laudo_atualizado: 'Laudo alterado', laudo_assinado: 'Laudo assinado', via_fisica_registrada: 'Via assinada enviada', assinatura_preparada: 'Assinatura preparada', assinatura_recusada: 'Assinatura recusada',
  modelo_criado: 'Modelo de laudo criado', modelo_atualizado: 'Modelo de laudo alterado', modelo_removido: 'Modelo de laudo removido', modelo_restaurado: 'Modelo de laudo restaurado',
  anexo_adicionado: 'Anexo adicionado', anexo_removido: 'Anexo removido', anexo_legenda: 'Legenda de anexo',
  folha_recebimento_criada: 'Folha de entrega criada', folha_recebimento_atualizada: 'Folha de entrega alterada', folha_recebimento_removida: 'Folha de entrega removida', entrega_manual: 'Entrega manual', entrega_campos: 'Campos da entrega manual', recebimentos_lote: 'Correção em lote',
  local_cadastrado: 'Local cadastrado', local_alterado: 'Local alterado', local_removido: 'Local removido', local_posicao: 'Posição do local', local_cadastrado_pelo_selb: 'Local cadastrado pelo SELB', locais_unificados: 'Locais unificados', locais_categorias: 'Categorias de locais', locais_categorizados: 'Locais categorizados', locais_padroes: 'Endereço padrão',
  selb_cadastrado: 'SELB cadastrado/alterado', selb_cadastro_removido: 'SELB removido', codigos_modelo: 'Códigos por modelo',
  estoque_item_criado: 'Item de estoque criado', estoque_item_alterado: 'Item de estoque alterado', estoque_item_removido: 'Item de estoque removido',
  impressora_caiu: 'Impressora caiu', impressora_voltou: 'Impressora voltou', suprimento_trocado: 'Troca de tinta/toner', suprimentos_teste: 'Teste de leitura', suprimentos_rodada_falhou: 'Leitura automática falhou', monitor_intensivo: 'Monitoramento intensivo iniciado', monitor_intensivo_fim: 'Monitoramento intensivo encerrado',
  alerta_queda: 'Alerta: impressora caiu', alerta_retorno: 'Alerta: impressora voltou', alerta_suprimento: 'Alerta: suprimento baixo', alerta_troca_antecipada: 'Alerta: troca antecipada',
  treino_config: 'Treinamento do OCR', treino_apagado: 'Exemplo de treino apagado', treino_exportado: 'Treino exportado', treino_regra_esquecida: 'Regra do OCR esquecida',
};
const acaoTxt = a => AUD_ACAO_TXT[a] || (/^estoque_/.test(a) ? 'Estoque: ' + a.slice(8).replace(/_/g, ' ') : String(a || '').replace(/_/g, ' '));
const detalhesAud = r => Object.entries(r).filter(([k]) => !['quando', 'usuario', 'acao', 'ip'].includes(k))
  .map(([k, v]) => `<span class="aud-kv"><b>${esc(k)}</b> ${esc(typeof v === 'object' ? JSON.stringify(v) : String(v)).slice(0, 160)}</span>`).join(' ');
const tamTxt = b => b < 1024 ? b + ' B' : b < 1048576 ? (b / 1024).toFixed(0) + ' KB' : (b / 1048576).toFixed(1) + ' MB';
const diaIso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

async function renderAuditoria() {
  const el = $('#mod-auditoria');
  if (!AUD.de) { AUD.de = diaIso(new Date(Date.now() - 6 * 86400000)); AUD.ate = diaIso(new Date()); }
  const pv = k => typeof podeVer !== 'function' || podeVer(k), verAud = pv('auditoria.auditoria'), verArq = pv('auditoria.arquivo');
  el.innerHTML = `<div class="panel"${verAud ? '' : ' hidden'}>
      <div class="head-row"><h2>${IC('escudo')}Quem fez o quê</h2><div class="filters" style="margin:0"><button class="btn ghost small" id="audCsv">${IC('download')}Planilha (CSV)</button></div></div>
      <div class="filters aud-filtros">
        <label>De <input type="date" id="audDe" value="${esc(AUD.de)}"></label><label>Até <input type="date" id="audAte" value="${esc(AUD.ate)}"></label>
        <label>Usuário <select id="audUsu"><option value="">todos</option></select></label>
        <label>Ação <select id="audAcao"><option value="">todas</option></select></label>
        <label>Buscar <input type="search" id="audQ" value="${esc(AUD.q)}" placeholder="SELB, local, IP, nome…"></label>
        <span class="muted" id="audN"></span></div>
      <div id="audTab"><p class="muted">Carregando…</p></div>
    </div>
    <div class="panel"${verArq ? '' : ' hidden'}><div class="head-row"><h2>${IC('pasta')}Arquivo</h2></div>
      <p class="muted">Dados que passaram do prazo de guarda não são apagados: vão para o arquivo do servidor (<code>arquivo/</code> na pasta de dados), um arquivo por tipo e mês. A auditoria fica aqui no mês corrente e vai para o arquivo nos meses seguintes (a busca acima já inclui os meses arquivados).</p>
      <div id="audArq"><p class="muted">Carregando…</p></div></div>`;
  const ler = () => { AUD.de = $('#audDe').value; AUD.ate = $('#audAte').value; AUD.usuario = $('#audUsu').value; AUD.acao = $('#audAcao').value; AUD.q = $('#audQ').value.trim(); };
  let t = null;
  ['audDe', 'audAte', 'audUsu', 'audAcao'].forEach(id => $('#' + id).addEventListener('change', () => { ler(); buscarAuditoria(); }));
  $('#audQ').addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => { ler(); buscarAuditoria(); }, 350); });
  $('#audCsv').onclick = () => baixarApi('api/auditoria?' + qsAud() + '&formato=csv', `auditoria-${AUD.de}-a-${AUD.ate}.csv`);
  if (typeof tornarRecolhivel === 'function') tornarRecolhivel(el, 'auditoria');
  if (verAud) buscarAuditoria(); if (verArq) listarArquivo();
}
const qsAud = () => new URLSearchParams({ de: AUD.de, ate: AUD.ate, ...(AUD.usuario ? { usuario: AUD.usuario } : {}), ...(AUD.acao ? { acao: AUD.acao } : {}), ...(AUD.q ? { q: AUD.q } : {}) }).toString();
async function buscarAuditoria(mais = false) {
  const box = $('#audTab'); if (!box) return;
  if (!mais) box.innerHTML = '<p class="muted">Carregando…</p>';
  const r = await api('api/auditoria?' + qsAud() + (mais ? '&pular=' + AUD.regs.length : '')).catch(() => null);
  const j = r && r.ok ? await r.json() : null;
  if (!j) { box.innerHTML = `<p class="err">${r && r.status === 403 ? 'Sem permissão para ver a auditoria.' : 'Não foi possível carregar (sem conexão com o servidor?).'}</p>`; return; }
  AUD.regs = mais ? AUD.regs.concat(j.registros) : j.registros; AUD.total = j.total;
  // opções dos filtros = o que existe no período
  const su = $('#audUsu'), sa = $('#audAcao');
  su.innerHTML = `<option value="">todos</option><option value="-" ${AUD.usuario === '-' ? 'selected' : ''}>(sem usuário: sistema, PCs, token)</option>` + j.usuarios.map(u => `<option ${AUD.usuario === u ? 'selected' : ''}>${esc(u)}</option>`).join('');
  sa.innerHTML = '<option value="">todas</option>' + j.acoes.map(([a, n]) => `<option value="${esc(a)}" ${AUD.acao === a ? 'selected' : ''}>${esc(acaoTxt(a))} (${n})</option>`).join('');
  $('#audN').textContent = `${AUD.total} registro(s)`;
  box.innerHTML = !AUD.regs.length ? vazioHtml('escudo', 'Nenhum registro no período', 'Mude o período ou os filtros.') : `<div class="tablewrap"><table class="aud-tab"><thead><tr><th class="nosort">Quando</th><th class="nosort">Usuário</th><th class="nosort">Ação</th><th class="nosort">Detalhes</th><th class="nosort">IP</th></tr></thead><tbody>
    ${AUD.regs.map(r => `<tr${/falhou|recusad/.test(r.acao) ? ' class="aud-ruim"' : ''}><td class="t">${new Date(r.quando).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'medium' })}</td>
      <td>${r.usuario ? `<b>${esc(r.usuario)}</b>` : r.sistema ? '<span class="badge" title="Evento automático do servidor">sistema</span>' : '<span class="muted">—</span>'}</td><td>${esc(acaoTxt(r.acao))}<br><small class="muted mono">${esc(r.acao)}</small></td>
      <td class="aud-det">${detalhesAud(r)}</td><td class="mono"><small>${esc(r.ip || '')}</small></td></tr>`).join('')}</tbody></table></div>
    ${AUD.regs.length < AUD.total ? `<div class="dlg-actions"><button class="btn ghost" id="audMais">Mostrar mais (${AUD.total - AUD.regs.length} restantes)</button></div>` : ''}`;
  if ($('#audMais')) $('#audMais').onclick = () => buscarAuditoria(true);
}
async function listarArquivo() {
  const box = $('#audArq'); if (!box) return;
  const r = await api('api/arquivo').catch(() => null);
  const j = r && r.ok ? await r.json() : null;
  if (!j) { box.innerHTML = '<p class="muted">Indisponível sem conexão com o servidor.</p>'; return; }
  if (!j.arquivos.length) { box.innerHTML = vazioHtml('pasta', 'Nada arquivado ainda', 'Os arquivos aparecem quando algum histórico passa do prazo de guarda (Configurações › Sistema).'); return; }
  const porTipo = Object.keys(j.tipos).map(t => [t, j.arquivos.filter(a => a.tipo === t)]).filter(([, l]) => l.length);
  const mesTxt = m => new Date(m + '-15').toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });
  box.innerHTML = porTipo.map(([t, l]) => `<h3 class="sr-h3">${esc(j.tipos[t])}</h3><div class="tablewrap"><table><tbody>
    ${l.map(a => `<tr><td>${esc(mesTxt(a.mes))}</td><td class="mono"><small>${esc(a.nome)}</small></td><td class="t"><small>${tamTxt(a.bytes)}</small></td>
      <td class="us-acoes"><button class="btn ghost small" data-arq-csv="${esc(t + '/' + a.nome)}">${IC('download')}CSV</button><button class="btn ghost small" data-arq-gz="${esc(t + '/' + a.nome)}">original</button></td></tr>`).join('')}
  </tbody></table></div>`).join('');
  box.querySelectorAll('[data-arq-csv]').forEach(b => b.onclick = () => baixarApi('api/arquivo/' + b.dataset.arqCsv + '?formato=csv', b.dataset.arqCsv.split('/')[1].replace('.jsonl.gz', '.csv')));
  box.querySelectorAll('[data-arq-gz]').forEach(b => b.onclick = () => baixarApi('api/arquivo/' + b.dataset.arqGz, b.dataset.arqGz.split('/')[1]));
}
// baixa um arquivo da API (com a sessão); no app Android, pelo navegador do celular (sessão no endereço)
async function baixarApi(caminho, nome) {
  if (APP) return DiagApp.abrirNoNavegador(srv.base + caminho + (caminho.includes('?') ? '&' : '?') + 'token=' + encodeURIComponent(srv.token || ''));
  const r = await api(caminho).catch(() => null);
  if (!r || !r.ok) return alert('Não foi possível baixar (sem permissão ou sem conexão).');
  const a = document.createElement('a'); a.href = URL.createObjectURL(await r.blob()); a.download = nome;
  document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}
