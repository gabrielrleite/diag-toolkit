'use strict';
// Configurações › Downloads personalizados (#config/downloads): pacotes .zip enviados pela interface (ex.: instalador
// do Office que baixa do site oficial), arquivos avulsos (ex.: setup.exe) e os trechos editáveis dos .bat/.cmd
// (ex.: ":ativador"). Quem tem Remoção de hardware baixa na página Downloads.
const DLP = { aberto: '' };
const tamDl = b => b < 1024 ? b + ' B' : b < 1048576 ? (b / 1024).toFixed(0) + ' KB' : (b / 1048576).toFixed(1) + ' MB';

async function renderDownloadsConfig() {
  const el = $('#mod-config');
  el.innerHTML = '<div class="panel">Carregando...</div>';
  const r = await api('api/downloads').catch(() => null);
  const j = r && r.ok ? await r.json() : null;
  if (!j) { el.innerHTML = `<div class="panel"><p class="err">${r && r.status === 403 ? 'Sem permissão para ver os downloads.' : 'Não foi possível carregar (sem conexão com o servidor?).'}</p></div>`; return; }
  el.innerHTML = `<div class="panel">
      <div class="head-row"><h2>${IC('download')}Downloads personalizados</h2><div class="filters" style="margin:0"><a class="btn ghost small" href="#config">Voltar</a>
        <button class="btn" id="dlNovo">${IC('mais')}Novo download</button></div></div>
      <p class="muted">Pacotes .zip que aparecem na página <a href="download/" target="_blank" rel="noopener">Downloads</a> para quem tem o módulo Remoção de hardware. Os trechos de arquivos <b>.bat/.cmd</b> (o conteúdo de um rótulo, como <code>:ativador</code>) podem ser alterados aqui; o pacote original fica guardado e o .zip é montado na hora do download.</p>
      ${!j.downloads.length ? vazioHtml('download', 'Nenhum download personalizado', 'Envie um .zip com "Novo download".') : `<div class="dl-lista">${j.downloads.map(d => `
        <div class="dl-item${DLP.aberto === d.id ? ' aberto' : ''}" data-dl="${esc(d.id)}">
          <div class="dl-cab"><span class="atalho-ic">${IC('download')}</span><div class="dl-tit"><b>${esc(d.nome)}</b>${d.ativo ? '' : ' <span class="badge">desativado</span>'}${d.alterados ? ` <span class="badge ok">${d.alterados} trecho(s) alterado(s)</span>` : ''}
            <small class="muted">${esc(d.descricao || '')}${d.descricao ? ' · ' : ''}${d.arquivos} arquivo(s) · ${tamDl(d.bytes)} · atualizado ${new Date(d.atualizadoEm).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}</small></div>
            <div class="dl-acoes"><button class="btn ghost small" data-dl-baixar="${esc(d.id)}">${IC('download')}Baixar</button><button class="btn ghost small" data-dl-abrir="${esc(d.id)}">${DLP.aberto === d.id ? 'Fechar' : 'Gerenciar'}</button></div></div>
          ${DLP.aberto === d.id ? '<div class="dl-corpo" id="dlCorpo"><p class="muted">Carregando…</p></div>' : ''}
        </div>`).join('')}</div>`}
    </div>`;
  $('#dlNovo').onclick = () => janelaNovoDownload();
  el.querySelectorAll('[data-dl-abrir]').forEach(b => b.onclick = () => { DLP.aberto = DLP.aberto === b.dataset.dlAbrir ? '' : b.dataset.dlAbrir; renderDownloadsConfig(); });
  el.querySelectorAll('[data-dl-baixar]').forEach(b => b.onclick = () => { const d = j.downloads.find(x => x.id === b.dataset.dlBaixar); baixarApi('api/downloads/' + d.id + '/baixar', d.nome.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '') + '.zip'); });
  if (DLP.aberto && $('#dlCorpo')) desenharDownload(j.downloads.find(x => x.id === DLP.aberto));
}

async function desenharDownload(d) {
  const box = $('#dlCorpo'); if (!box || !d) return;
  const r = await api('api/downloads/' + d.id + '/trechos').catch(() => null);
  const j = r && r.ok ? await r.json() : null;
  if (!j) { box.innerHTML = '<p class="err">Não foi possível carregar o pacote.</p>'; return; }
  const trechos = j.trechos;
  box.innerHTML = `
    <div class="dl-sec"><h3 class="sr-h3">Trechos editáveis (.bat/.cmd)</h3>
      ${!trechos.length ? '<p class="muted">Nenhum arquivo .bat/.cmd com rótulos (<code>:nome</code>) no pacote.</p>' : `
      <p class="muted"><small>O conteúdo entre o rótulo e o próximo rótulo (ou <code>goto end</code>). Use só texto sem acentos: o .bat roda no Prompt de Comando do Windows.</small></p>
      ${trechos.map((t, i) => `<div class="dl-trecho${t.alterado ? ' alterado' : ''}" data-i="${i}">
        <div class="dl-trecho-cab"><code>${esc(t.arquivo)}</code> › <b class="mono">:${esc(t.rotulo)}</b>${t.alterado ? ` <span class="badge ok">alterado${t.atualizado ? ' ' + new Date(t.atualizado).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : ''}</span>` : ' <span class="badge">original do pacote</span>'}</div>
        <textarea class="dl-cod" rows="${Math.min(18, Math.max(3, t.texto.split('\n').length + 1))}" spellcheck="false" aria-label="Conteúdo de :${esc(t.rotulo)}">${esc(t.texto)}</textarea>
        <div class="dl-trecho-acoes"><small class="muted dl-msg"></small>${t.alterado ? '<button class="btn ghost small" data-voltar>Voltar ao original</button>' : ''}<button class="btn small" data-salvar>Salvar trecho</button></div></div>`).join('')}`}
    </div>
    <div class="dl-sec"><h3 class="sr-h3">Arquivos do pacote (${j.arquivos.length})</h3>
      <div class="filters" style="margin:0 0 8px"><label class="btn ghost small">${IC('upload')}Enviar arquivo (ex.: setup.exe)<input type="file" id="dlArqIn" hidden></label>
        <label>na pasta <input id="dlArqPasta" placeholder="(raiz do pacote)" style="max-width:180px"></label>
        <label class="btn ghost small">${IC('upload')}Trocar o pacote inteiro (.zip)<input type="file" id="dlZipIn" accept=".zip" hidden></label></div>
      <div class="tablewrap"><table><tbody>${j.arquivos.map(a => `<tr><td class="mono"><small>${esc(a.nome)}</small></td><td class="t"><small>${tamDl(a.bytes)}</small></td><td class="us-acoes"><button class="btn ghost small perigo" data-rm-arq="${esc(a.nome)}">Remover</button></td></tr>`).join('')}</tbody></table></div>
    </div>
    <div class="dl-sec"><h3 class="sr-h3">Dados</h3>
      <div class="dlg-row"><label>Nome <input id="dlNome" value="${esc(d.nome)}" maxlength="80"></label><label>Descrição <input id="dlDesc" value="${esc(d.descricao || '')}" maxlength="300"></label></div>
      <div class="dlg-actions"><label class="chk" style="margin-right:auto"><input type="checkbox" id="dlAtivo" ${d.ativo ? 'checked' : ''}> aparece na página Downloads</label>
        <button class="btn ghost small perigo" id="dlExcluir">Excluir download</button><button class="btn small" id="dlSalvar">Salvar dados</button></div></div>`;
  const recarregar = () => renderDownloadsConfig();
  box.querySelectorAll('.dl-trecho').forEach(div => {
    const t = trechos[+div.dataset.i], msg = div.querySelector('.dl-msg');
    const enviar = async texto => {
      const rr = await api('api/downloads/' + d.id + '/trechos', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ arquivo: t.arquivo, rotulo: t.rotulo, texto }) }).catch(() => null);
      const jj = rr ? await rr.json().catch(() => ({})) : {};
      if (!rr || !rr.ok) return alert('Não foi possível salvar: ' + (jj.erro || 'sem conexão.'));
      recarregar();
    };
    div.querySelector('[data-salvar]').onclick = () => { msg.textContent = 'Salvando…'; enviar(div.querySelector('textarea').value); };
    const v = div.querySelector('[data-voltar]');
    if (v) v.onclick = () => { if (confirm(`Voltar :${t.rotulo} ao texto original do pacote?`)) enviar(null); };
  });
  const enviarArquivo = async (caminho, arquivo, metodo = 'PUT') => {
    const rr = await api(caminho, { method: metodo, body: arquivo }).catch(() => null);
    const jj = rr ? await rr.json().catch(() => ({})) : {};
    if (!rr || !rr.ok) return alert('Não foi possível enviar: ' + (jj.erro || 'sem conexão.'));
    recarregar();
  };
  $('#dlArqIn').onchange = e => { const f = e.target.files[0]; if (!f) return; const pasta = $('#dlArqPasta').value.trim().replace(/^\/+|\/+$/g, ''); enviarArquivo(`api/downloads/${d.id}/arquivo?nome=${encodeURIComponent((pasta ? pasta + '/' : '') + f.name)}`, f); };
  $('#dlZipIn').onchange = e => { const f = e.target.files[0]; if (f && confirm(`Trocar todos os arquivos de "${d.nome}" pelos de ${f.name}? Os trechos alterados continuam valendo.`)) enviarArquivo(`api/downloads/${d.id}/pacote`, f); };
  box.querySelectorAll('[data-rm-arq]').forEach(b => b.onclick = () => { if (confirm(`Remover ${b.dataset.rmArq} do pacote?`)) enviarArquivo(`api/downloads/${d.id}/arquivo?nome=${encodeURIComponent(b.dataset.rmArq)}`, undefined, 'DELETE'); });
  $('#dlSalvar').onclick = async () => {
    const rr = await api('api/downloads/' + d.id, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ nome: $('#dlNome').value, descricao: $('#dlDesc').value, ativo: $('#dlAtivo').checked }) }).catch(() => null);
    const jj = rr ? await rr.json().catch(() => ({})) : {};
    if (!rr || !rr.ok) return alert('Não foi possível salvar: ' + (jj.erro || 'sem conexão.'));
    recarregar();
  };
  $('#dlExcluir').onclick = async () => {
    if (!confirm(`Excluir o download "${d.nome}" e todos os arquivos dele?`)) return;
    const rr = await api('api/downloads/' + d.id, { method: 'DELETE' }).catch(() => null);
    if (!rr || !rr.ok) return alert('Não foi possível excluir.');
    DLP.aberto = ''; recarregar();
  };
}

function janelaNovoDownload() {
  const d = document.createElement('dialog');
  d.className = 'dlg';
  d.innerHTML = `<form><h2>Novo download</h2>
    <p class="muted">Envie um .zip com o que vai para os PCs (ex.: <b>Office2019_Install.zip</b>). Arquivos que faltarem (como o <code>setup.exe</code>) podem ser enviados depois, um a um.</p>
    <label>Nome <input id="ndNome" maxlength="80" required placeholder="ex.: Office 2019 (instalador)"></label>
    <label>Descrição <input id="ndDesc" maxlength="300" placeholder="ex.: baixa do site oficial da Microsoft"></label>
    <label>Pacote (.zip) <input id="ndZip" type="file" accept=".zip" required></label>
    <p class="err" id="ndErro" hidden></p>
    <div class="dlg-actions"><button type="button" class="btn ghost" id="ndCancelar">Cancelar</button><button type="submit" class="btn">Enviar</button></div></form>`;
  document.body.appendChild(d); d.showModal();
  d.querySelector('#ndCancelar').onclick = () => d.close();
  d.querySelector('form').onsubmit = async e => {
    e.preventDefault();
    const f = d.querySelector('#ndZip').files[0], bt = d.querySelector('button[type=submit]');
    bt.disabled = true; bt.textContent = 'Enviando…';
    const r = await api('api/downloads', { method: 'POST', headers: { 'X-Nome': encodeURIComponent(d.querySelector('#ndNome').value.trim()), 'X-Descricao': encodeURIComponent(d.querySelector('#ndDesc').value.trim()) }, body: f }).catch(() => null);
    const j = r ? await r.json().catch(() => ({})) : {};
    bt.disabled = false; bt.textContent = 'Enviar';
    if (!r || !r.ok) { d.querySelector('#ndErro').hidden = false; d.querySelector('#ndErro').textContent = j.erro || 'Sem conexão com o servidor.'; return; }
    DLP.aberto = j.id; d.close(); renderDownloadsConfig();
  };
  d.addEventListener('close', () => d.remove());
}
