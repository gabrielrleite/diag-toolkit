'use strict';
/*
  Manutenção de TI › "Varredura de rede": quem responde numa faixa de IPs (e, se pedido, as portas comuns abertas),
  cruzado com o cadastro (SELBs e fichas de equipamento). Só roda quando alguém pede, uma por vez, em faixas da rede
  interna e com no máximo 1024 IPs. A faixa vem de um local (sugestões montadas pelos IPs cadastrados naquele local)
  ou é digitada. Rota #rede[/id]. API: /api/rede/varredura[/:id] (rotas/rede.js).
  Depende de comum.js (esc, IC, $), servidor.js (api), acesso.js (podeVer) e modulos.js (needServer).
*/
const RD = { dados: null, timer: null };
const rdQuando = iso => iso ? new Date(iso).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'medium' }) : '';
const rdEstado = j => ({ rodando: `<span class="badge warn">rodando ${j.progresso || 0}%</span>`, concluida: '<span class="badge ok">concluída</span>',
  cancelada: '<span class="badge">cancelada</span>', erro: '<span class="badge bad">erro</span>' }[j.estado] || esc(j.estado));
const rdJson = async (caminho, op) => { const r = await api(caminho, op).catch(() => null); const j = r ? await r.json().catch(() => null) : null; return { ok: !!(r && r.ok), status: r ? r.status : 0, j }; };

async function renderRede(id) {
  clearTimeout(RD.timer);
  const el = $('#mod-rede');
  el.innerHTML = '<div class="panel">Carregando...</div>';
  if (!(await needServer(el))) return;
  const { ok, j } = await rdJson('api/rede/varredura');
  if (!ok || !j) { el.innerHTML = '<div class="panel"><p class="err">Não foi possível carregar (sem conexão com o servidor ou sem permissão).</p></div>'; return; }
  RD.dados = j;
  const altera = podeVer('rede.varredura', 2);
  const locais = j.sugestoes || [];
  let lembrado = {}; try { lembrado = JSON.parse(localStorage.getItem('diagRede') || '{}') || {}; } catch { /* sem armazenamento */ }
  el.innerHTML = `
    <div class="panel">
      <div class="head-row"><h2>${IC('busca')}Varredura de rede</h2></div>
      <p class="muted">Mostra quais IPs respondem numa faixa da rede e o que já está cadastrado em cada um. <b>Só roda quando alguém pede</b>
        (o monitoramento automático continua lendo apenas as impressoras), uma de cada vez, em faixas da rede interna e com no máximo ${j.maxIps} IPs.
        Fica registrada na auditoria.</p>
      <p class="muted"><small>${j.nmap && j.nmap.ok ? `Usando nmap ${esc(j.nmap.versao)}${j.nmap.privilegiado ? '' : ' sem privilégio de rede (só conexões TCP; equipamentos que não aceitam conexão podem não aparecer)'}.`
        : 'nmap não está instalado no servidor: usando uma varredura simples (ping e conexão nas portas comuns), mais lenta e sem fabricante da placa de rede.'}</small></p>
      ${altera ? `<div class="rd-form">
        <label>Local <select id="rdLocal"><option value="">— digitar a faixa —</option>${locais.map(l => `<option value="${esc(l.local)}">${esc(l.local)} (${l.faixas.map(esc).join(', ')})</option>`).join('')}</select></label>
        <label>Faixa <input id="rdAlvo" class="mono" placeholder="192.168.12.0/24 ou 192.168.12.10-80" maxlength="40" value="${esc(lembrado.alvo || '')}"></label>
        <label>Tipo <select id="rdTipo">
          <option value="rapida">Rápida: quem está ligado</option>
          <option value="portas"${lembrado.tipo === 'portas' ? ' selected' : ''}>Com portas: também o que cada um oferece (impressão, compartilhamento, área de trabalho remota...)</option></select></label>
        <button type="button" class="btn" id="rdIniciar"${j.andamento ? ' disabled' : ''}>${IC('busca')}Iniciar varredura</button>
      </div><p class="err" id="rdErro" hidden></p>` : '<p class="muted">Você pode ver as varreduras, mas não iniciar uma.</p>'}
    </div>
    <div id="rdResultado"></div>
    <div class="panel"><h3 style="margin-top:0">Últimas varreduras</h3>
      ${(j.varreduras || []).length ? `<div class="tablewrap"><table><thead><tr><th>Quando</th><th>Faixa</th><th>Local</th><th>Tipo</th><th>Por</th><th>Resultado</th></tr></thead><tbody>
        ${j.varreduras.map(v => `<tr><td><a href="#rede/${esc(v.id)}">${esc(rdQuando(v.inicio))}</a></td><td class="mono">${esc(v.faixa)}</td><td>${esc(v.local || '')}</td><td>${v.tipo === 'portas' ? 'com portas' : 'rápida'}</td>
          <td>${esc(v.por || '')}</td><td>${rdEstado(v)}${v.encontrados != null && v.estado === 'concluida' ? ` ${v.encontrados} de ${v.n}` : ''}</td>
</tr>`).join('')}</tbody></table></div>` : '<p class="muted">Nenhuma varredura ainda.</p>'}
    </div>`;
  if (altera) {
    const sel = $('#rdLocal'), alvo = $('#rdAlvo');
    if (lembrado.local && locais.some(l => l.local === lembrado.local)) sel.value = lembrado.local;
    sel.onchange = () => { const l = locais.find(x => x.local === sel.value); if (l) alvo.value = l.faixas[0]; };
    $('#rdIniciar').onclick = async () => {
      const corpo = { alvo: alvo.value.trim(), tipo: $('#rdTipo').value, local: sel.value };
      try { localStorage.setItem('diagRede', JSON.stringify(corpo)); } catch { /* sem armazenamento */ }
      const r = await rdJson('api/rede/varredura', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo) });
      if (!r.ok) { const e = $('#rdErro'); e.textContent = (r.j && r.j.erro) || 'Não foi possível iniciar.'; e.hidden = false; return; }
      location.hash = '#rede/' + r.j.id;
    };
  }
  const abrir = id || (j.andamento && j.andamento.id);
  if (abrir) mostrarVarredura(abrir);
}

async function mostrarVarredura(id) {
  clearTimeout(RD.timer);
  const box = $('#rdResultado');
  if (!box) return;
  const { ok, j } = await rdJson('api/rede/varredura/' + encodeURIComponent(id));
  if (!$('#rdResultado')) return; // saiu da página
  if (!ok || !j) { box.innerHTML = '<div class="panel"><p class="err">Varredura não encontrada.</p></div>'; return; }
  if (j.estado === 'rodando') {
    box.innerHTML = `<div class="panel"><div class="head-row"><h3 style="margin:0">Varrendo ${esc(j.faixa)} (${j.n} IPs)</h3>
      ${podeVer('rede.varredura', 2) ? '<button type="button" class="btn ghost small" id="rdCancelar">Cancelar</button>' : ''}</div>
      <div class="rd-barra"><span style="width:${j.progresso || 0}%"></span></div><p class="muted"><small>${esc(j.metodo)} · iniciada ${esc(rdQuando(j.inicio))}${j.por ? ' por ' + esc(j.por) : ''}</small></p></div>`;
    const c = $('#rdCancelar');
    if (c) c.onclick = async () => { c.disabled = true; await rdJson('api/rede/varredura/' + encodeURIComponent(id), { method: 'DELETE' }); };
    RD.timer = setTimeout(() => (location.hash.startsWith('#rede') ? mostrarVarredura(id) : null), 2000);
    const b = $('#rdIniciar'); if (b) b.disabled = true;
    return;
  }
  const b = $('#rdIniciar'); if (b) b.disabled = false;
  const hosts = j.hosts || [];
  const cad = h => (h.cadastro || []).map(c => c.tipo === 'selb'
    ? `<a class="chip" href="#receb/impressoras~${encodeURIComponent(c.id)}">${IC('impressora')}${esc(c.id)}${c.texto ? ' <small>' + esc(c.texto) + '</small>' : ''}</a>`
    : `<a class="chip" href="#equip/${encodeURIComponent(c.id)}">${IC('monitor')}${esc(c.id)}${c.texto ? ' <small>' + esc(c.texto) + '</small>' : ''}</a>`).join(' ');
  const semCad = hosts.filter(h => !(h.cadastro || []).length).length;
  box.innerHTML = `<div class="panel">
    <div class="head-row"><div><h3 style="margin:0">${esc(j.faixa)}${j.local ? ' · ' + esc(j.local) : ''}</h3>
      <p class="muted" style="margin:4px 0 0">${rdEstado(j)} ${hosts.length} de ${j.n} IPs responderam · ${semCad} sem cadastro · ${esc(j.metodo)} ·
        ${esc(rdQuando(j.inicio))}${j.por ? ' por ' + esc(j.por) : ''}</p></div>
      ${hosts.length ? `<div class="filters" style="margin:0"><label class="chk"><input type="checkbox" id="rdSoSem"> só sem cadastro</label>
        <button type="button" class="btn ghost small" id="rdCsv">${IC('download')}Planilha (CSV)</button></div>` : ''}</div>
    ${j.erro ? `<p class="err">${esc(j.erro)}</p>` : ''}
    ${hosts.length ? `<div class="tablewrap"><table id="rdTab"><thead><tr><th>IP</th><th>Nome</th><th>Placa de rede</th>${j.tipo === 'portas' ? '<th>Portas abertas</th>' : ''}<th>Provável</th><th>No cadastro</th></tr></thead><tbody>
      ${hosts.map(h => `<tr data-sem="${(h.cadastro || []).length ? 0 : 1}"><td class="mono">${esc(h.ip)}</td><td>${esc(h.nome || '')}</td>
        <td>${h.mac ? `<span class="mono">${esc(h.mac)}</span>${h.fabricante ? '<br><small class="muted">' + esc(h.fabricante) + '</small>' : ''}` : ''}</td>
        ${j.tipo === 'portas' ? `<td class="mono">${h.portas.map(p => esc(String(p.porta))).join(', ')}</td>` : ''}
        <td>${esc(h.provavel || '')}</td><td>${cad(h) || '<span class="muted">—</span>'}</td></tr>`).join('')}</tbody></table></div>`
      : j.estado === 'concluida' ? '<p class="muted">Nenhum IP respondeu nessa faixa.</p>' : ''}
    ${j.tipo !== 'portas' && hosts.length ? '<p class="muted"><small>"Provável" e o nome do PC ficam mais completos na varredura com portas.</small></p>' : ''}
  </div>`;
  const so = $('#rdSoSem');
  if (so) so.onchange = () => { for (const tr of $('#rdTab').tBodies[0].rows) tr.hidden = so.checked && tr.dataset.sem !== '1'; };
  const csv = $('#rdCsv');
  if (csv) csv.onclick = () => {
    const q = v => `"${String(v == null ? '' : v).replace(/"/g, '""')}"`;
    const linhas = [['IP', 'Nome', 'MAC', 'Fabricante', 'Portas abertas', 'Provável', 'No cadastro'].map(q).join(';'),
      ...hosts.map(h => [h.ip, h.nome, h.mac, h.fabricante, (h.portas || []).map(p => p.porta).join(' '), h.provavel,
        (h.cadastro || []).map(c => (c.tipo === 'selb' ? 'SELB ' : 'Patrimônio ') + c.id).join(' / ')].map(q).join(';'))];
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['\ufeff' + linhas.join('\r\n')], { type: 'text/csv;charset=utf-8' }));
    a.download = `varredura-${j.faixa.replace(/[^\d.-]+/g, '_')}-${(j.inicio || '').slice(0, 10)}.csv`;
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  };
}
