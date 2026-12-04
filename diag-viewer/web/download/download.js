(function () {
  let tok = '', pendente = null;
  try { tok = sessionStorage.getItem('diagReadToken') || ''; } catch (e) { /* sem storage */ }
  const box = document.getElementById('tokBox'), inp = document.getElementById('tok'), msg = document.getElementById('msg');
  const err = t => { msg.textContent = t; msg.hidden = !t; };

  // token: o da Central (sessão do usuário ou token de leitura), também o "lembrado" no aparelho
  if (!tok) { try { tok = localStorage.getItem('diagReadToken') || ''; } catch (e) { /* sem storage */ } }
  const esc = t => String(t == null ? '' : t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const tam = b => b < 1048576 ? Math.round(b / 1024) + ' KB' : (b / 1048576).toFixed(1) + ' MB';
  // downloads personalizados (Configurações › Downloads personalizados)
  async function extras() {
    try {
      const r = await fetch('../api/downloads', { headers: tok ? { 'X-Token': tok } : {}, cache: 'no-store' });
      if (!r.ok) return;
      const lista = (await r.json()).downloads.filter(d => d.ativo);
      if (!lista.length) return;
      const box = document.getElementById('dlExtras');
      box.innerHTML = lista.map(d => `<section class="dl-card"><span class="dl-ic"><svg class="ic" aria-hidden="true"><use href="../icones.svg#i-download"/></svg></span>
        <h3>${esc(d.nome)}</h3><p class="muted" style="margin:0">${esc(d.descricao || '')}</p><p class="muted" style="margin:0"><small>${d.arquivos} arquivo(s) · ${tam(d.bytes)}</small></p>
        <a class="btn" href="../api/downloads/${esc(d.id)}/baixar" data-extra="${esc(d.id)}" data-nome="${esc(d.nome)}">Baixar</a></section>`).join('');
      box.hidden = false; document.getElementById('dlExtrasTit').hidden = false;
      box.querySelectorAll('[data-extra]').forEach(a => a.addEventListener('click', async e => {
        e.preventDefault(); err('');
        const rr = await fetch(a.href, { headers: tok ? { 'X-Token': tok } : {}, cache: 'no-store' }).catch(() => null);
        if (!rr || !rr.ok) { err(rr && rr.status === 403 ? 'Sem permissão para baixar este pacote.' : 'Não foi possível baixar (entre na Central e volte aqui).'); return; }
        const obj = URL.createObjectURL(await rr.blob()), l = document.createElement('a');
        l.href = obj; l.download = a.dataset.nome.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '') + '.zip';
        document.body.appendChild(l); l.click(); l.remove(); setTimeout(() => URL.revokeObjectURL(obj), 5000);
      }));
    } catch (e) { /* sem servidor: só os pacotes fixos */ }
  }
  extras();
  // visitante: só os pacotes fixos liberados para ele
  fetch('../api/eu', { headers: tok ? { 'X-Token': tok } : {}, cache: 'no-store' }).then(r => r.ok ? r.json() : null).then(j => {
    const u = j && j.usuario; if (!u || !u.visitante) return;
    document.querySelectorAll('[data-pacote-card]').forEach(c => { if (!u.pacotes.includes(c.dataset.pacoteCard)) c.remove(); });
  }).catch(() => {});

  async function baixar(tipo) {
    err('');
    const url = '../api/coleta/pacote.zip' + (tipo === 'diagnostico' ? '?tipo=diagnostico' : '');
    const nome = tipo === 'diagnostico' ? 'diag-diagnostico.zip' : 'diag-remocao.zip';
    try {
      const r = await fetch(url, { headers: tok ? { 'X-Token': tok } : {}, cache: 'no-store' });
      if (r.status === 401) {
        pendente = tipo; box.hidden = false; inp.focus();
        err(tok ? 'Token recusado.' : 'Informe o token de leitura do servidor.');
        return;
      }
      if (!r.ok) { err('Não foi possível gerar o pacote (' + r.status + ').'); return; }
      const obj = URL.createObjectURL(await r.blob());
      const a = document.createElement('a'); a.href = obj; a.download = nome;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(obj), 5000);
      box.hidden = true; pendente = null;
    } catch (e) { err('Servidor indisponível. Abra esta página pelo endereço do servidor.'); }
  }
  document.querySelectorAll('[data-pacote]').forEach(b => b.addEventListener('click', e => { e.preventDefault(); baixar(b.dataset.pacote); }));
  const ok = () => { tok = inp.value.trim(); try { sessionStorage.setItem('diagReadToken', tok); } catch (e) {} baixar(pendente || 'diagnostico'); };
  document.getElementById('tokOk').addEventListener('click', ok);
  inp.addEventListener('keydown', e => { if (e.key === 'Enter') ok(); });
})();
