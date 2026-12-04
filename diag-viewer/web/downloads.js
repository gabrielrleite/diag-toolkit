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
    <div class="dl-sec" id="dlUiSec" hidden><h3 class="sr-h3">Interface do instalador</h3>
      <div class="filters" style="margin:0"><button class="btn small" id="dlUi">${IC('monitor')}Editar textos e cores, com prévia</button><small class="muted" id="dlUiInfo"></small></div></div>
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
  // tem .ps1 com janela em XAML? mostra o editor da interface
  api('api/downloads/' + d.id + '/interface').then(async rr => {
    if (!rr || !rr.ok || !$('#dlUiSec')) return;
    const u = await rr.json(), n = Object.keys(u.personal.textos || {}).length + Object.keys((u.personal.cores || {}).claro || {}).length + Object.keys((u.personal.cores || {}).escuro || {}).length;
    $('#dlUiSec').hidden = false;
    $('#dlUiInfo').textContent = `${u.arquivo} · ${u.textos.length} textos · ${n ? n + ' alteração(ões)' : 'original'}${u.personal.destaqueFixo ? ' · cor de destaque fixa' : ''}`;
    $('#dlUi').onclick = () => editorInterface(d);
  }).catch(() => {});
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

// ---------------------------------------------------------------- interface do instalador (.ps1 com XAML), com prévia
const COR_ROTULO = { Base: 'Fundo da janela', Card: 'Cartões', CardHover: 'Cartão com o mouse', Stroke: 'Borda dos cartões', Divider: 'Divisórias', Text: 'Texto', Text2: 'Texto secundário', Text3: 'Texto apagado',
  Control: 'Botões e campos', ControlHover: 'Botão com o mouse', ControlStroke: 'Borda dos botões', NavSel: 'Menu: item escolhido', NavHover: 'Menu: com o mouse', CapHover: 'Barra de título: com o mouse',
  Accent: 'Cor de destaque', OnAccent: 'Texto sobre o destaque', Success: 'Sucesso', Warning: 'Aviso', Error: 'Erro', OnStatus: 'Texto sobre sucesso/erro', WarnBg: 'Fundo de aviso', WarnStroke: 'Borda de aviso',
  ErrBg: 'Fundo de erro', ErrStroke: 'Borda de erro', OkBg: 'Fundo de sucesso', OkStroke: 'Borda de sucesso', Overlay: 'Sombra das janelas', Thumb: 'Barra de rolagem' };
const decAttr = raw => { try { return new DOMParser().parseFromString(`<x a="${raw}"/>`, 'application/xml').documentElement.getAttribute('a'); } catch { return raw; } };
const escAttr = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

async function editorInterface(d) {
  const r = await api('api/downloads/' + d.id + '/interface').catch(() => null);
  const j = r ? await r.json().catch(() => ({})) : {};
  if (!r || !r.ok) return alert(j.erro || 'Não foi possível abrir a interface (sem conexão?).');
  const E = { tema: 'claro', aba: 'textos', textos: { ...(j.personal.textos || {}) }, cores: { claro: { ...((j.personal.cores || {}).claro || {}) }, escuro: { ...((j.personal.cores || {}).escuro || {}) } }, destaqueFixo: !!j.personal.destaqueFixo, filtro: '' };
  const decod = new Map(j.textos.map(raw => [decAttr(raw), raw])); // texto visível -> como está no arquivo
  // exemplos dos campos preenchidos ao rodar; título/subtítulo da página visível ($Pages)
  const exemplos = { ...(j.exemplos || {}) };
  for (const [pag, [tit, sub]] of Object.entries(j.paginas || {})) {
    const tag = (j.xaml.match(new RegExp(`<\\w+[^>]*x:Name="${pag}"[^>]*>`)) || [''])[0];
    if (tag && !/Visibility="(Collapsed|Hidden)"/.test(tag)) { exemplos.PageTitle = tit; exemplos.PageSub = sub; break; }
  }
  const ov = document.createElement('div');
  ov.className = 'xe'; ov.setAttribute('role', 'dialog'); ov.setAttribute('aria-modal', 'true');
  ov.innerHTML = `<div class="xe-cab"><b>${IC('monitor')}Interface do instalador</b><small class="muted mono">${esc(j.arquivo)}</small>
      <div class="seg2 xe-tema" role="group" aria-label="Tema da prévia"><label class="seg-op"><input type="radio" name="xeTema" value="claro" checked><span>Claro</span></label><label class="seg-op"><input type="radio" name="xeTema" value="escuro"><span>Escuro</span></label></div>
      <span class="xe-esp"></span><button type="button" class="btn ghost small" id="xeDesfazer">Voltar tudo ao original</button><button type="button" class="btn ghost small" id="xeFechar">Cancelar</button><button type="button" class="btn small" id="xeSalvar">${IC('check')}Salvar</button></div>
    <div class="xe-corpo"><aside class="xe-lado">
        <div class="seg2" role="tablist"><label class="seg-op"><input type="radio" name="xeAba" value="textos" checked><span>Textos</span></label><label class="seg-op"><input type="radio" name="xeAba" value="cores"><span>Cores</span></label></div>
        <div id="xeLista"></div></aside>
      <section class="xe-previa"><p class="muted xe-dica">Clique num texto da janela para mudar ali mesmo. Prévia aproximada: o desenho final é feito pelo Windows (no Windows, com as mesmas fontes e ícones).</p><div class="xe-palco" id="xePalco"></div></section></div>`;
  document.body.appendChild(ov); document.body.classList.add('com-editor');
  const q = s => ov.querySelector(s);
  const coresTema = () => ({ ...j.temas[E.tema], ...E.cores[E.tema] });
  function xamlAtual() {
    // textos trocados, guardando o original para a edição na prévia
    return j.xaml.replace(/\b(Text|Title|Content|ToolTip|Header)="([^"]*)"/g, (t, a, v) => Object.prototype.hasOwnProperty.call(E.textos, v) ? `${a}="${escAttr(E.textos[v])}" xpo="${v}"` : t);
  }
  function desenharPrevia() {
    const palco = q('#xePalco'); palco.innerHTML = '';
    let R;
    try {
      R = XP.render(xamlAtual(), { cores: coresTema(), editavel: (t, el) => { const o = el.getAttribute('xpo'); const k = o != null ? o : t; return decod.has(k) ? decod.get(k) : null; },
        imagem: s => /^[\w ./-]+\.(png|jpe?g|gif|ico)$/i.test(s) ? `api/downloads/${d.id}/arquivo?nome=${encodeURIComponent(s)}&token=${encodeURIComponent(srv.token || '')}` : '',
        exemplo: nome => exemplos[nome] || '' });
    } catch (e) { palco.innerHTML = `<p class="err">Não foi possível desenhar a janela: ${esc(e.message)}</p>`; return; }
    const moldura = document.createElement('div'); moldura.className = 'xe-moldura';
    // a janela desenha a própria barra de título (WindowChrome): sem moldura extra
    moldura.appendChild(R.el); palco.appendChild(moldura);
    // escala para caber na área
    const ajustar = () => { const esc2 = Math.min(1, (palco.clientWidth - 8) / R.largura); moldura.style.transform = `scale(${esc2})`; palco.style.height = R.altura * esc2 + 'px'; };
    ajustar(); new ResizeObserver(ajustar).observe(palco);
    // editar na prévia
    palco.querySelectorAll('.xp-txt').forEach(sp => {
      sp.title = 'Clique para editar';
      sp.onclick = ev => { ev.stopPropagation(); if (sp.isContentEditable) return; sp.contentEditable = 'true'; sp.focus(); document.getSelection().selectAllChildren(sp); };
      sp.onkeydown = ev => { if (ev.key === 'Enter') { ev.preventDefault(); sp.blur(); } if (ev.key === 'Escape') { sp.textContent = mostrar(sp.dataset.orig); sp.blur(); } };
      sp.onblur = () => { sp.contentEditable = 'false'; definirTexto(sp.dataset.orig, sp.textContent.replace(/\s+/g, ' ').trim()); };
    });
  }
  const mostrar = raw => Object.prototype.hasOwnProperty.call(E.textos, raw) ? E.textos[raw] : decAttr(raw);
  function definirTexto(raw, novo) {
    if (!novo || novo === decAttr(raw)) delete E.textos[raw]; else E.textos[raw] = novo;
    desenharPrevia(); if (E.aba === 'textos') desenharLista();
  }
  function desenharLista() {
    const box = q('#xeLista');
    if (E.aba === 'textos') {
      const f = nrm(E.filtro);
      const lista = j.textos.filter(raw => !f || nrm(decAttr(raw) + ' ' + (E.textos[raw] || '')).includes(f));
      box.innerHTML = `<input type="search" class="xe-busca" placeholder="Procurar texto…" value="${esc(E.filtro)}">
        <p class="muted"><small>${Object.keys(E.textos).length} alterado(s) de ${j.textos.length}. Vazio = texto original.</small></p>
        ${lista.map(raw => `<label class="xe-txt${E.textos[raw] != null ? ' alterado' : ''}"><small>${esc(decAttr(raw))}</small><input data-raw="${esc(raw)}" value="${esc(E.textos[raw] ?? '')}" placeholder="${esc(decAttr(raw))}"></label>`).join('')}`;
      const b = box.querySelector('.xe-busca');
      b.oninput = () => { E.filtro = b.value; const pos = b.selectionStart; desenharLista(); const nb = q('.xe-busca'); nb.focus(); nb.setSelectionRange(pos, pos); };
      box.querySelectorAll('input[data-raw]').forEach(i => { i.onchange = () => definirTexto(i.dataset.raw, i.value.trim()); });
    } else {
      const base = j.temas[E.tema];
      box.innerHTML = `<p class="muted"><small>Cores do tema <b>${E.tema}</b> (o instalador segue o tema do Windows). Troque o tema da prévia no alto.</small></p>
        <label class="chk xe-fixo"><input type="checkbox" id="xeFixo" ${E.destaqueFixo ? 'checked' : ''}> usar sempre a cor de destaque abaixo (ignorar a do Windows)</label>
        ${Object.keys(base).map(k => { const v = E.cores[E.tema][k] || base[k], seis = v.length === 9 ? '#' + v.slice(3) : v;
          return `<div class="xe-cor${E.cores[E.tema][k] ? ' alterado' : ''}"><input type="color" data-k="${esc(k)}" value="${esc(seis.toLowerCase())}" ${v.length === 9 ? 'disabled title="cor com transparência: edite o código"' : ''} aria-label="${esc(COR_ROTULO[k] || k)}">
            <span><b>${esc(COR_ROTULO[k] || k)}</b><small class="mono muted">${esc(k)}${k === 'Accent' && j.destaqueWindows && !E.destaqueFixo ? ' · quando o Windows não tiver cor de destaque' : ''}</small></span>
            <input class="xe-hex mono" data-k="${esc(k)}" value="${esc(v)}" maxlength="9">${E.cores[E.tema][k] ? `<button type="button" class="linklike" data-volta="${esc(k)}" title="Voltar ao original (${esc(base[k])})">↺</button>` : ''}</div>`; }).join('')}`;
      const definir = (k, v) => { if (!/^#[0-9A-Fa-f]{6}([0-9A-Fa-f]{2})?$/.test(v)) return; if (v.toLowerCase() === base[k].toLowerCase()) delete E.cores[E.tema][k]; else E.cores[E.tema][k] = v.toUpperCase(); desenharPrevia(); desenharLista(); };
      box.querySelectorAll('input[type=color]').forEach(i => { i.oninput = () => { E.cores[E.tema][i.dataset.k] = i.value.toUpperCase(); desenharPrevia(); }; i.onchange = () => definir(i.dataset.k, i.value); });
      box.querySelectorAll('.xe-hex').forEach(i => { i.onchange = () => definir(i.dataset.k, i.value.trim()); });
      box.querySelectorAll('[data-volta]').forEach(b => { b.onclick = () => { delete E.cores[E.tema][b.dataset.volta]; desenharPrevia(); desenharLista(); }; });
      q('#xeFixo').onchange = e => { E.destaqueFixo = e.target.checked; desenharLista(); };
    }
  }
  ov.querySelectorAll('input[name="xeTema"]').forEach(i => i.onchange = () => { E.tema = i.value; desenharPrevia(); desenharLista(); });
  ov.querySelectorAll('input[name="xeAba"]').forEach(i => i.onchange = () => { E.aba = i.value; desenharLista(); });
  const fechar = () => { ov.remove(); document.body.classList.remove('com-editor'); };
  q('#xeFechar').onclick = () => { if (confirm('Fechar sem salvar as mudanças?')) fechar(); };
  q('#xeDesfazer').onclick = () => { if (!confirm('Voltar todos os textos e cores ao original do pacote?')) return; E.textos = {}; E.cores = { claro: {}, escuro: {} }; E.destaqueFixo = false; desenharPrevia(); desenharLista(); };
  q('#xeSalvar').onclick = async e => {
    e.currentTarget.disabled = true;
    const rr = await api('api/downloads/' + d.id + '/interface', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ textos: E.textos, cores: E.cores, destaqueFixo: E.destaqueFixo }) }).catch(() => null);
    const jj = rr ? await rr.json().catch(() => ({})) : {};
    if (!rr || !rr.ok) { e.currentTarget.disabled = false; return alert('Não foi possível salvar: ' + (jj.erro || 'sem conexão.')); }
    fechar(); renderDownloadsConfig();
  };
  desenharPrevia(); desenharLista();
}
