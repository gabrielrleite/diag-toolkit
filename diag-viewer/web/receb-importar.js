'use strict';
/*
  Recebimentos › importar: carrega o Tesseract sob demanda, o vocabulário (locais e SELBs conhecidos), sugere o local
  pelo histórico do SELB e desenha a tela de importação das fotos/PDF. A imagem não sai da máquina até o técnico
  conferir e salvar. Depende de recebimentos.js.
*/

// ================================================================== OCR (Tesseract, carregado sob demanda)
function carregarScript(src) {
  return new Promise((ok, erro) => { const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = () => erro(new Error('Falha ao carregar ' + src)); document.head.appendChild(s); });
}
async function ocrWorker(progresso) {
  if (RB.worker) return RB.worker;
  if (!RB.carregandoOcr) {
    RB.carregandoOcr = (async () => {
      if (typeof Tesseract === 'undefined') await carregarScript('vendor/tesseract/tesseract.min.js');
      const base = new URL('vendor/tesseract/', location.href).href;
      const w = await Tesseract.createWorker('por', 1 /* só LSTM */, {
        workerPath: base + 'worker.min.js', corePath: base + 'core', langPath: base + 'lang',
        workerBlobURL: false, gzip: true,
        logger: m => { if (RB.onOcrLog) RB.onOcrLog(m); },
      });
      RB.worker = w;
      return w;
    })().catch(e => { RB.carregandoOcr = null; throw e; });
  }
  RB.onOcrLog = progresso;
  return RB.carregandoOcr;
}

// ================================================================== importação
// valores já usados (locais e SELB) para autocompletar e corrigir a leitura
async function carregarVocab() {
  if (!RB.folhas.length || !RB.folhas[0].linhas) {
    const r = await api('api/recebimentos?linhas=1').catch(() => null);
    if (r && r.ok) RB.folhas = await r.json();
  }
  const conta = k => { const m = new Map(); for (const f of RB.folhas) for (const l of f.linhas || []) for (const v of k === 'selb' ? selbsDe(l.selb) : l[k] ? [l[k]] : []) m.set(v, (m.get(v) || 0) + 1); return [...m.entries()].sort((a, b) => b[1] - a[1]).map(e => e[0]); };
  // locais cadastrados vêm primeiro (nome oficial), depois os já usados nas folhas
  const cad = await carregarLocais().catch(() => []);
  RB.vocab = { local: [...new Set([...cad.map(L => L.nome), ...conta('local')])], selb: conta('selb') };
  // SELBs cadastrados também valem para o formato e o autocompletar
  await carregarSelbsCad().catch(() => {});
  RB.vocab.selb = [...new Set([...RB.vocab.selb, ...[...RB.selbsCad.values()].map(c => c.selb)])];
  RB.formatoSelb = RecebOCR.formatoSelb(RB.vocab.selb); // ex.: 1 letra + 4 dígitos
  // modo treinamento: regras aprendidas com as correções ("leitura X foi corrigida para Y")
  const tr = await api('api/treino').then(r => r.ok ? r.json() : null).catch(() => null);
  RB.treino = tr; RB.memoria = tr && tr.ativo ? tr.memoria : null;
}

// ---------------------------------------------------------------- local pelo histórico do SELB
const chaveSelb = v => RecebOCR.normalizar(v).replace(/ /g, '');
// última entrega registrada desse SELB (outras folhas + outras linhas desta folha) e quantas vezes o local se repete
function historicoSelb(selb, F, linhaAtual) {
  const meus = selbsDe(selb);
  if (!meus.length) return null;
  // local vinculado no cadastro do SELB (um SELB só na linha): vale mais que o histórico
  const vinc = meus.length === 1 && (cadSelb(meus[0]) || {}).local;
  if (vinc) return { local: vinc, quando: '', vezes: 0, cadastro: true };
  const casa = campo => meus.some(x => RecebOCR.temSelb(campo, x));
  const regs = [];
  for (const f of RB.folhas || []) {
    if (F.id && f.id === F.id) continue; // a folha aberta entra pelas linhas atuais (podem ter mudado)
    for (const l of f.linhas || []) if (l.local && casa(l.selb)) regs.push({ local: l.local, quando: l.dataIso || (f.criadoEm || '').slice(0, 10) });
  }
  for (const l of F.linhas || []) if (l !== linhaAtual && l.local && casa(l.selb) && !(l.dica && l.dica.local && l.dica.local.tipo === 'historico'))
    regs.push({ local: l.local, quando: l.dataIso || F.dataFolha || '9999' });
  if (!regs.length) return null;
  regs.sort((a, b) => String(b.quando).localeCompare(String(a.quando)));
  const ult = regs[0];
  return { local: ult.local, quando: ult.quando, vezes: regs.filter(r => RecebOCR.normalizar(r.local) === RecebOCR.normalizar(ult.local)).length };
}
// preenche o local pelo histórico quando ele está vazio ou a leitura é duvidosa; senão só sugere
function aplicarHistorico(l, F) {
  if (!l.selb) return;
  const h = historicoSelb(l.selb, F, l);
  l.dica = l.dica || {};
  const d = l.dica.local;
  if (d && (d.tipo === 'historico' || d.tipo === 'histSug')) { delete l.dica.local; if (d.tipo === 'historico') l.local = d.texto || ''; }
  if (!h || RecebOCR.normalizar(h.local) === RecebOCR.normalizar(l.local)) return;
  const conf = l.conf && l.conf.local;
  const duvidoso = !l.local || (d && (d.tipo === 'incerto' || d.tipo === 'lista')) || (conf != null && conf < 60);
  if (duvidoso) {
    const lido = d && d.tipo !== 'historico' && d.tipo !== 'histSug' ? d.texto : (d && d.tipo === 'historico' ? d.texto : l.local);
    l.dica.local = { tipo: 'historico', selb: l.selb, quando: h.quando, vezes: h.vezes, cadastro: !!h.cadastro, texto: lido || '' };
    l.local = h.local;
  } else l.dica.local = { tipo: 'histSug', selb: l.selb, quando: h.quando, vezes: h.vezes, cadastro: !!h.cadastro, valor: h.local };
}
const dataCurta = iso => /^\d{4}-\d{2}-\d{2}$/.test(iso || '') ? iso.split('-').reverse().join('/') : '';

async function renderImportar() {
  const el = $('#mod-receb');
  if (!(await needServer(el))) return;
  carregarVocab().catch(() => {});
  RB.imp = { fila: [], i: 0 };
  el.innerHTML = `<div class="panel">
    <div class="head-row"><div><a href="#receb" class="btn small ghost">← Recebimentos</a> <b class="ld-title">Importar folhas</b></div></div>
    <div class="drop" id="rbDrop" style="padding:28px">
      <h1 style="font-size:18px">Escolha as fotos ou digitalizações das folhas</h1>
      <p>JPG, PNG, WEBP ou PDF (pode arrastar para cá). Pode escolher vários; cada página do PDF vira uma folha. Cada folha é conferida antes de salvar.</p>
      <label class="btn">Escolher arquivos<input type="file" id="rbFiles" accept="image/jpeg,image/png,image/webp,application/pdf,.pdf" multiple hidden></label>
      <p class="muted" style="margin-top:12px">Dicas: folha inteira na foto, sem cortar a tabela; luz uniforme; caneta escura.
      O OCR acerta bem letra de forma e números; letra cursiva quase sempre precisa de correção manual.
      A leitura acontece neste navegador.</p>
    </div></div>`;
  // cada item da fila é uma folha: uma imagem ou uma página de PDF
  const pegar = async files => {
    const fila = [];
    for (const f of files) {
      if (ehPdf(f)) {
        $('#rbDrop h1').textContent = `Abrindo ${f.name}…`;
        try {
          const doc = await abrirPdf(f);
          for (let p = 1; p <= doc.numPages; p++) fila.push({ file: f, pagina: p, paginas: doc.numPages });
        } catch (e) { alert(`Não foi possível abrir o PDF ${f.name}: ${e.message || e}`); }
      } else if (/^image\/(jpeg|png|webp)$/.test(f.type)) fila.push({ file: f, pagina: 0, paginas: 0 });
    }
    if (!fila.length) { $('#rbDrop h1').textContent = 'Escolha as fotos ou digitalizações das folhas'; return alert('Escolha imagens JPG, PNG, WEBP ou PDF.'); }
    RB.imp.fila = fila; RB.imp.i = 0; prepararFolha();
  };
  $('#rbFiles').addEventListener('change', e => pegar(e.target.files));
  RB.pegar = pegar;
  ocrWorker().catch(() => {}); // já começa a carregar o OCR
}
