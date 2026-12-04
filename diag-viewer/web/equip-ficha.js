/* =====================================================================
  Ficha do equipamento (cadastro manual, sem rodar script no PC)
  Preenchida pelo celular, normalmente escaneando a etiqueta numerada: patrimônio, tipo, marca/modelo, série,
  local, setor, configuração e foto da plaqueta. Usada na página da etiqueta (#etiqueta/N) e na do equipamento.
===================================================================== */
const EQ_TIPOS = { desktop: 'Desktop', notebook: 'Notebook', allinone: 'All-in-one', monitor: 'Monitor', impressora: 'Impressora/scanner', nobreak: 'Nobreak',
  estabilizador: 'Estabilizador', rede: 'Rede (switch, roteador, AP)', projetor: 'Projetor', tablet: 'Tablet/celular', outro: 'Outro' };
const EQ_SIT = { uso: 'Em uso', reserva: 'Reserva', manutencao: 'Em manutenção', baixa: 'Baixado' };
const EQ_SIT_CLS = { uso: 'ok', reserva: '', manutencao: 'warn', baixa: 'err' };
const EQ_COMPUTADOR = ['desktop', 'notebook', 'allinone'];
const podeFicha = () => typeof podeVer !== 'function' || podeVer('laudos.equip', 2);
const tituloFicha = f => [EQ_TIPOS[f.tipo] || '', [f.marca, f.modelo].filter(Boolean).join(' ')].filter(Boolean).join(' · ');

async function lerFicha(patr) {
  const r = await api('api/equipamentos/' + encodeURIComponent(patr)).catch(() => null);
  return r && r.ok ? r.json() : null;
}
// a foto precisa do login (cabeçalho), então vem por api() e vira um blob
async function mostrarFotoFicha(raiz) {
  for (const img of raiz.querySelectorAll('img[data-eq-foto]')) {
    const r = await api('api/equipamentos/' + encodeURIComponent(img.dataset.eqFoto) + '/foto').catch(() => null);
    if (r && r.ok) { img.src = URL.createObjectURL(await r.blob()); img.hidden = false; }
  }
}

function fichaResumoHtml(f, { editar = true } = {}) {
  const lin = (rot, v) => v ? `<div><dt>${rot}</dt><dd>${esc(v)}</dd></div>` : '';
  const config = [f.processador, f.memoria && f.memoria + ' RAM', f.armazenamento, f.sistema].filter(Boolean).join(' · ');
  return `<div class="eqf-resumo">
    ${f.foto ? `<a class="eqf-foto" href="#" data-eq-ampliar title="Ampliar foto"><img data-eq-foto="${esc(f.patrimonio)}" alt="Foto do equipamento" hidden></a>` : ''}
    <div class="eqf-dados">
      <div class="eqf-tit"><b>${esc(tituloFicha(f) || 'Equipamento')}</b> <span class="badge ${EQ_SIT_CLS[f.situacao] || ''}">${EQ_SIT[f.situacao] || ''}</span>
        ${editar && podeFicha() ? '<button type="button" class="btn ghost small" data-eq-editar>Editar ficha</button>' : ''}</div>
      <dl>${lin('Patrimônio', f.patrimonio)}${lin('Nº de série', f.serie)}${lin('Nome do PC', f.nomePc)}${lin('Local', f.localNome)}${lin('Setor/sala', f.setor)}
        ${lin('Responsável', f.responsavel)}${lin('Configuração', config)}${lin('Observação', f.obs)}</dl>
      <small class="muted">ficha ${f.criadoPor ? 'criada por ' + esc(f.criadoPor) + ' em ' : 'de '}${new Date(f.criadoEm).toLocaleDateString('pt-BR')}${f.atualizadoEm !== f.criadoEm ? ` · alterada em ${new Date(f.atualizadoEm).toLocaleDateString('pt-BR')}${f.atualizadoPor ? ' por ' + esc(f.atualizadoPor) : ''}` : ''}</small>
    </div></div>`;
}

// formulário; patrFixo: editando uma ficha existente (o patrimônio é a chave e não muda)
function fichaFormHtml(f = {}, { patrFixo = false, semPatr = '', cancelar = true } = {}) {
  const v = k => esc(f[k] || ''), sel = (o, atual) => Object.entries(o).map(([k, t]) => `<option value="${k}" ${k === atual ? 'selected' : ''}>${t}</option>`).join('');
  const locais = ((typeof BUSCA !== 'undefined' && BUSCA.todos) || []).filter(x => x.tipo === 'local');
  return `<form class="eqf-form" novalidate>
    <div class="eqf-grade">
      <label>Patrimônio ${patrFixo ? `<input name="patrimonio" value="${v('patrimonio')}" readonly>` : `<input name="patrimonio" value="${v('patrimonio')}" maxlength="40" autocomplete="off" inputmode="text" placeholder="nº da plaqueta de patrimônio">`}</label>
      ${!patrFixo && semPatr ? `<label class="eqf-check"><input type="checkbox" name="semPatr"> Sem patrimônio (usar ${esc(semPatr)})</label>` : '<span></span>'}
      <label>Tipo <select name="tipo">${sel(EQ_TIPOS, f.tipo || 'desktop')}</select></label>
      <label>Situação <select name="situacao">${sel(EQ_SIT, f.situacao || 'uso')}</select></label>
      <label>Marca <input name="marca" value="${v('marca')}" maxlength="60" list="eqfMarcas" placeholder="ex.: Dell, Lenovo, Positivo"></label>
      <label>Modelo <input name="modelo" value="${v('modelo')}" maxlength="80" placeholder="ex.: OptiPlex 3080"></label>
      <label>Nº de série / service tag <input name="serie" value="${v('serie')}" maxlength="60" autocomplete="off"></label>
      <label class="eqf-pc">Nome do PC <input name="nomePc" value="${v('nomePc')}" maxlength="40" autocomplete="off" placeholder="ex.: ESC-SEC-01"></label>
      <label>Local <input name="localNome" value="${v('localNome')}" maxlength="160" list="eqfLocais" autocomplete="off" placeholder="escola, unidade..."></label>
      <label>Setor / sala <input name="setor" value="${v('setor')}" maxlength="80" placeholder="ex.: Secretaria"></label>
      <label>Responsável <input name="responsavel" value="${v('responsavel')}" maxlength="80"></label>
      <label class="eqf-foto-in">Foto (plaqueta ou equipamento) <input type="file" name="foto" accept="image/*" capture="environment"></label>
    </div>
    <details class="eqf-config" ${f.processador || f.memoria || f.armazenamento || f.sistema ? 'open' : ''}><summary>Configuração (opcional)</summary>
      <div class="eqf-grade">
        <label>Processador <input name="processador" value="${v('processador')}" maxlength="80" placeholder="ex.: i5-10400"></label>
        <label>Memória <input name="memoria" value="${v('memoria')}" maxlength="40" placeholder="ex.: 8 GB"></label>
        <label>Armazenamento <input name="armazenamento" value="${v('armazenamento')}" maxlength="60" placeholder="ex.: SSD 256 GB"></label>
        <label>Sistema <input name="sistema" value="${v('sistema')}" maxlength="60" list="eqfSistemas" placeholder="ex.: Windows 11 Pro"></label>
      </div></details>
    <label class="eqf-obs">Observação <textarea name="obs" rows="2" maxlength="1000">${v('obs')}</textarea></label>
    <datalist id="eqfLocais">${locais.map(l => `<option value="${esc(l.titulo)}"></option>`).join('')}</datalist>
    <datalist id="eqfMarcas">${['Dell', 'Lenovo', 'HP', 'Positivo', 'Daten', 'Multilaser', 'Acer', 'Samsung', 'LG', 'AOC', 'SMS', 'APC', 'Intelbras', 'Epson'].map(m => `<option value="${m}"></option>`).join('')}</datalist>
    <datalist id="eqfSistemas">${['Windows 11 Pro', 'Windows 10 Pro', 'Windows 7', 'Linux'].map(m => `<option value="${m}"></option>`).join('')}</datalist>
    <p class="err" data-eqf-erro hidden></p>
    <div class="dlg-actions">${cancelar ? '<button type="button" class="btn ghost" data-eqf-cancelar>Cancelar</button>' : ''}<button type="submit" class="btn">Salvar ficha</button></div>
  </form>`;
}

// reduz a foto do celular (12 MP) para ~1600 px em JPG antes de enviar
async function fotoParaJpeg(arq, max = 1600) {
  const img = new Image(); const url = URL.createObjectURL(arq);
  try { img.src = url; await img.decode(); } finally { setTimeout(() => URL.revokeObjectURL(url), 1000); }
  const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
  const cv = document.createElement('canvas'); cv.width = Math.round(img.naturalWidth * k); cv.height = Math.round(img.naturalHeight * k);
  cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
  return cv.toDataURL('image/jpeg', 0.82);
}

// liga o formulário; resolve com a ficha salva (ou null se cancelar)
function ligarFichaForm(form, { semPatr = '', onCancelar } = {}) {
  const campo = n => form.elements[n];
  const tipoPc = () => { const pc = form.querySelector('.eqf-pc'); if (pc) pc.hidden = !EQ_COMPUTADOR.includes(campo('tipo').value); };
  campo('tipo').addEventListener('change', tipoPc); tipoPc();
  if (campo('semPatr')) campo('semPatr').addEventListener('change', e => { campo('patrimonio').disabled = e.target.checked; if (e.target.checked) campo('patrimonio').value = semPatr; else campo('patrimonio').value = ''; });
  const cancelar = form.querySelector('[data-eqf-cancelar]');
  if (cancelar) cancelar.onclick = () => onCancelar && onCancelar();
  return new Promise(resolve => {
    form.onsubmit = async e => {
      e.preventDefault();
      const erro = m => { const p = form.querySelector('[data-eqf-erro]'); p.hidden = !m; p.textContent = m || ''; };
      const patr = (campo('semPatr') && campo('semPatr').checked ? semPatr : campo('patrimonio').value).trim();
      if (!patr) return erro(semPatr ? 'Informe o patrimônio ou marque "Sem patrimônio".' : 'Informe o patrimônio.');
      const corpo = {};
      for (const n of ['tipo', 'situacao', 'marca', 'modelo', 'serie', 'nomePc', 'localNome', 'setor', 'responsavel', 'processador', 'memoria', 'armazenamento', 'sistema', 'obs']) corpo[n] = campo(n).value.trim();
      if (!EQ_COMPUTADOR.includes(corpo.tipo)) corpo.nomePc = '';
      const L = ((typeof BUSCA !== 'undefined' && BUSCA.todos) || []).find(x => x.tipo === 'local' && semAcento(x.titulo) === semAcento(corpo.localNome));
      corpo.local = L ? L.id : '';
      const btn = form.querySelector('button[type=submit]'); btn.disabled = true; erro('');
      try {
        if (!form.dataset.editando) {
          const ja = await lerFicha(patr);
          if (ja && !confirm(`O patrimônio ${patr} já tem ficha (${tituloFicha(ja) || 'sem descrição'}). Substituir pelos dados deste formulário?`)) return;
        }
        const r = await api('api/equipamentos/' + encodeURIComponent(patr), { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo) }).catch(() => null);
        const j = r ? await r.json().catch(() => ({})) : {};
        if (!r || !r.ok) return erro(j.erro || 'Sem conexão com o servidor.');
        let ficha = j;
        const arq = campo('foto').files[0];
        if (arq) {
          btn.textContent = 'Enviando foto...';
          const rf = await api('api/equipamentos/' + encodeURIComponent(patr) + '/foto', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ foto: await fotoParaJpeg(arq) }) }).catch(() => null);
          if (rf && rf.ok) ficha = await rf.json(); else alert('A ficha foi salva, mas a foto não foi enviada. Tente de novo em Editar ficha.');
        }
        if (typeof BUSCA !== 'undefined') BUSCA.em = 0;
        resolve(ficha);
      } finally { btn.disabled = false; btn.textContent = 'Salvar ficha'; }
    };
  });
}

// foto ampliada
function ligarAmpliarFoto(raiz) {
  raiz.querySelectorAll('[data-eq-ampliar]').forEach(a => a.onclick = e => {
    e.preventDefault(); const img = a.querySelector('img'); if (!img || !img.src) return;
    const d = document.createElement('dialog'); d.className = 'dlg eqf-zoom';
    d.innerHTML = `<img src="${img.src}" alt="Foto do equipamento"><div class="dlg-actions"><button class="btn" value="ok" formmethod="dialog">Fechar</button></div>`;
    document.body.appendChild(d); d.addEventListener('close', () => d.remove()); d.querySelector('button').onclick = () => d.close(); d.showModal();
  });
}

// bloco completo (resumo + editar) dentro de um elemento; usado na etiqueta e na página do equipamento
async function blocoFicha(box, patr, { aoSalvar } = {}) {
  const f = await lerFicha(patr);
  const mostrar = ficha => {
    if (!ficha) {
      box.innerHTML = podeFicha() ? `<div class="eqf-vazia"><span class="muted">Este equipamento ainda não tem ficha (tipo, modelo, série, local, foto).</span> <button type="button" class="btn small" data-eq-editar>${IC('mais')}Preencher ficha</button></div>` : '';
    } else { box.innerHTML = fichaResumoHtml(ficha); mostrarFotoFicha(box); ligarAmpliarFoto(box); }
    const ed = box.querySelector('[data-eq-editar]');
    if (ed) ed.onclick = () => editar(ficha);
  };
  const editar = async ficha => {
    box.innerHTML = fichaFormHtml(ficha || { patrimonio: patr }, { patrFixo: true });
    const form = box.querySelector('form'); form.dataset.editando = ficha ? '1' : '';
    const nova = await ligarFichaForm(form, { onCancelar: () => mostrar(ficha) });
    mostrar(nova); if (aoSalvar) aoSalvar(nova);
  };
  mostrar(f);
  return f;
}
