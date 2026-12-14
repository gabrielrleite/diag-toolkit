'use strict';
/*
  Impressoras › "Unidades (coletores)": impressoras de redes que não alcançam a Central (outro provedor, unidade
  remota). Cada unidade tem um coletor (PC da unidade com coletor-impressoras.ps1) que lê as impressoras de lá e
  envia cifrado, direto ou pela caixa postal (ntfy). Aqui: criar a unidade, baixar o pacote do coletor, ver o último
  envio, gerar chave nova e apagar. As impressoras entram na unidade pelo cadastro do SELB (campo Unidade).
  Rota #receb/unidades. API: /api/coletores[/:id][/pacote.zip|/chave] (rotas/coletores.js).
  Depende de comum.js (esc, IC, $), servidor.js (api, tokUrl), acesso.js (podeVer) e modulos.js (needServer).
*/
const UN = { dados: null };
const unQuando = iso => iso ? new Date(iso).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : '';
async function carregarUnidades() {
  const r = await api('api/coletores').catch(() => null);
  UN.dados = r && r.ok ? await r.json().catch(() => null) : null;
  return UN.dados;
}
// nome da unidade pelo id (para o cadastro do SELB, o status e os contadores)
const nomeUnidade = id => ((UN.dados && UN.dados.unidades) || []).find(u => u.id === id)?.nome || '';

async function renderUnidades() {
  const el = $('#mod-receb');
  el.innerHTML = abasReceb('impressoras') + '<div class="panel">Carregando...</div>';
  if (!(await needServer(el))) return;
  const j = await carregarUnidades();
  if (!j) { el.innerHTML = '<div class="panel"><p class="err">Não foi possível carregar as unidades (sem conexão com o servidor?).</p></div>'; return; }
  const altera = podeVer('impressoras.unidades', 2);
  const sit = u => !u.ultimo ? '<span class="badge">nunca enviou</span>'
    : u.semNoticias ? `<span class="badge warn" title="Sem envio há mais de 3 intervalos: PC desligado, coletor parado ou sem internet">sem notícias desde ${esc(unQuando(u.ultimo.em))}</span>`
      : `<span class="badge ok">enviou ${esc(unQuando(u.ultimo.em))}</span>`;
  el.innerHTML = abasReceb('impressoras') + `
    <div class="panel">
      <div class="head-row"><h2>${IC('local')}Unidades (coletores)</h2>
        ${altera ? `<div class="filters" style="margin:0"><input id="unNome" placeholder="Nome da unidade (ex.: UBS Vila Nova)" maxlength="80" style="min-width:240px">
          <button type="button" class="btn small" id="unNova">${IC('mais')}Nova unidade</button></div>` : ''}</div>
      <p class="muted">Para impressoras em redes que não alcançam a Central (outro provedor, unidade remota). Um PC da unidade que fica ligado roda o
        <b>coletor</b>: lê por ping e SNMP só as impressoras cadastradas para a unidade e envia cifrado — direto, se alcançar a Central, ou pela
        caixa postal (${esc(j.caixaPostal)}), onde só passa texto ilegível. A Central nunca acessa os IPs da unidade: o mesmo IP pode existir na rede principal.</p>
      <ol class="muted un-passos">
        <li>Crie a unidade e baixe o <b>pacote do coletor</b> (leva a chave da unidade: não compartilhe).</li>
        <li>No PC da unidade: extraia e rode <b>instalar-coletor.bat</b> como administrador (tarefa agendada, sem instalar programas).</li>
        <li>Em <a href="#receb/selbs">Cadastros › SELBs</a>, escolha a unidade em cada impressora de lá (o IP é o da rede da unidade).</li>
      </ol>
      <p class="muted"><small>O coletor lê a cada ${esc(String(j.intervaloMin))} min (Configurações › Impressoras). Recomendado: IP fixo (ou reserva no roteador) nas impressoras da unidade.</small></p>
    </div>
    ${!j.unidades.length ? '<div class="panel"><p class="muted">Nenhuma unidade cadastrada.</p></div>' : j.unidades.map(u => `
    <div class="panel un-card" data-un="${esc(u.id)}">
      <div class="head-row"><div><h3 style="margin:0">${esc(u.nome)}</h3>
        <p class="muted" style="margin:4px 0 0">${sit(u)}${u.ultimo ? ` · ${esc(u.ultimo.via)}${u.ultimo.pc ? ' · PC ' + esc(u.ultimo.pc) : ''}${u.ultimo.versao ? ' · coletor ' + esc(u.ultimo.versao) : ''}` : ''}</p></div>
        ${altera ? `<div class="filters" style="margin:0">
          <button type="button" class="btn small" data-un-pacote>${IC('download')}Pacote do coletor</button>
          <button type="button" class="btn ghost small" data-un-renomear>Renomear</button>
          <button type="button" class="btn ghost small" data-un-chave title="O pacote antigo deixa de valer (use se o pacote vazou ou o PC foi trocado)">Chave nova</button>
          <button type="button" class="btn ghost small" data-un-apagar>Apagar</button></div>` : ''}</div>
      ${u.erroCaixa ? `<p class="err"><small>Caixa postal: ${esc(u.erroCaixa)}</small></p>` : ''}
      ${u.impressoras.length ? `<p style="margin:8px 0 0">${u.impressoras.map(i => `<a class="chip" href="#receb/impressoras~${encodeURIComponent(i.selb)}">${esc(i.selb)} <small class="mono">${esc(i.ip || 'sem IP')}</small></a>`).join(' ')}</p>`
        : '<p class="muted" style="margin:8px 0 0">Nenhuma impressora nesta unidade ainda: escolha a unidade no cadastro do SELB.</p>'}
    </div>`).join('')}`;
  if (!altera) return;
  const enviar = async (metodo, caminho, corpo) => {
    const r = await api(caminho, { method: metodo, headers: { 'Content-Type': 'application/json' }, body: corpo ? JSON.stringify(corpo) : undefined }).catch(() => null);
    const jj = r ? await r.json().catch(() => ({})) : {};
    if (!r || !r.ok) { alert(jj.erro || 'Não foi possível (sem conexão com o servidor?).'); return null; }
    return jj;
  };
  $('#unNova').onclick = async () => { const nome = $('#unNome').value.trim(); if (!nome) return alert('Informe o nome da unidade.'); if (await enviar('POST', 'api/coletores', { nome })) renderUnidades(); };
  el.querySelectorAll('.un-card').forEach(card => {
    const id = card.dataset.un, u = j.unidades.find(x => x.id === id);
    card.querySelector('[data-un-pacote]').onclick = async e => {
      const caminho = `api/coletores/${id}/pacote.zip`;
      if (APP) return DiagApp.abrirNoNavegador(srv.base + caminho + tokUrl());
      const b = e.currentTarget; b.disabled = true;
      const r = await api(caminho).catch(() => null);
      b.disabled = false;
      if (!r || !r.ok) return alert('Não foi possível baixar o pacote.');
      const nome = (/filename="([^"]+)"/.exec(r.headers.get('Content-Disposition') || '') || [])[1] || 'coletor.zip';
      const a = document.createElement('a'); a.href = URL.createObjectURL(await r.blob()); a.download = nome;
      document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
    };
    card.querySelector('[data-un-renomear]').onclick = async () => { const nome = prompt('Nome da unidade:', u.nome); if (nome && nome.trim() && await enviar('PUT', 'api/coletores/' + id, { nome: nome.trim() })) renderUnidades(); };
    card.querySelector('[data-un-chave]').onclick = async () => {
      if (!confirm(`Gerar chave nova para "${u.nome}"?\n\nO coletor instalado deixa de funcionar até você baixar o pacote novo e rodar instalar-coletor.bat de novo no PC da unidade.`)) return;
      if (await enviar('POST', `api/coletores/${id}/chave`)) { alert('Chave nova gerada. Baixe o pacote do coletor e instale de novo no PC da unidade.'); renderUnidades(); }
    };
    card.querySelector('[data-un-apagar]').onclick = async () => { if (confirm(`Apagar a unidade "${u.nome}"?`) && await enviar('DELETE', 'api/coletores/' + id)) renderUnidades(); };
  });
}
