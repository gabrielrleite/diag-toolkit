'use strict';
/*
  Recebimentos › leitura da folha: abre PDF (pdf.js sob demanda), ajuste da grade, recorte de cada célula, leitura no
  servidor ou no navegador (motor escolhido), revisão do que foi lido e entrada manual.
  Depende de recebimentos.js, receb-importar.js e receb-ocr.js.
*/

// ---------------------------------------------------------------- PDF (pdf.js, carregado sob demanda)
const ehPdf = f => f.type === 'application/pdf' || /\.pdf$/i.test(f.name);
const nomeItem = it => it.file.name + (it.paginas > 1 ? ` · pág. ${it.pagina} de ${it.paginas}` : '');
const pdfDocs = new WeakMap();
async function abrirPdf(file) {
  if (pdfDocs.has(file)) return pdfDocs.get(file);
  if (typeof pdfjsLib === 'undefined') {
    await carregarScript('vendor/pdfjs/pdf.min.js');
    pdfjsLib.GlobalWorkerOptions.workerSrc = 'vendor/pdfjs/pdf.worker.min.js';
  }
  const p = pdfjsLib.getDocument({ data: new Uint8Array(await file.arrayBuffer()), isEvalSupported: false }).promise;
  pdfDocs.set(file, p);
  return p;
}
// renderiza a página com ~3000 px no lado maior (digitalizações costumam vir a 150–300 dpi)
async function renderizarPagina(file, n) {
  const doc = await abrirPdf(file), pg = await doc.getPage(n);
  const v1 = pg.getViewport({ scale: 1 });
  const vp = pg.getViewport({ scale: Math.min(6, 3000 / Math.max(v1.width, v1.height)) });
  const c = document.createElement('canvas'); c.width = Math.round(vp.width); c.height = Math.round(vp.height);
  const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
  await pg.render({ canvasContext: ctx, viewport: vp }).promise;
  return c;
}

async function carregarImagem(it) {
  if (it.pagina) return renderizarPagina(it.file, it.pagina);
  const url = URL.createObjectURL(it.file);
  try {
    const im = new Image(); im.src = url; await im.decode();
    const k = Math.min(1, 3600 / Math.max(im.naturalWidth, im.naturalHeight));
    const c = document.createElement('canvas'); c.width = Math.round(im.naturalWidth * k); c.height = Math.round(im.naturalHeight * k);
    c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
    return c;
  } finally { URL.revokeObjectURL(url); }
}

// escolhe a rotação: linhas da tabela na horizontal e cabeçalho em cima (pelas larguras das colunas)
function escolherGiro(img, cantos) {
  const pesos = COLS.map(c => c.peso);
  let melhor = null;
  for (const giro of [0, 1, 2, 3]) {
    const R = RecebOCR.retificar(img, cantos, giro, 900, 1);
    if (!R) continue;
    const G = RecebOCR.analisarGrade(R);
    const s = (G.rows.length > G.cols.length ? 100 : 0) + (G.cols.length - 1 === COLS.length ? 10 : 0) + RecebOCR.scoreLarguras(G.cols, pesos);
    if (!melhor || s > melhor.s) melhor = { giro, s };
  }
  return melhor ? melhor.giro : 0;
}

async function prepararFolha() {
  const imp = RB.imp, el = $('#mod-receb'), it = imp.fila[imp.i], file = it.file;
  el.innerHTML = `<div class="panel">Abrindo ${esc(nomeItem(it))}...</div>`;
  let canvas;
  try { canvas = await carregarImagem(it); } catch { el.innerHTML = `<div class="panel"><p class="err">Não foi possível abrir ${esc(nomeItem(it))}.</p>${imp.i + 1 < imp.fila.length ? '<button class="btn" id="rbPular2">Próxima folha</button> ' : ''}<a class="btn ghost" href="#receb">Voltar</a></div>`; if ($('#rbPular2')) $('#rbPular2').addEventListener('click', proximaFolha); return; }
  await new Promise(r => setTimeout(r, 20));
  const img = RecebOCR.cinza(canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height);
  const auto = RecebOCR.detectarCantos(img);
  const m = 0.06;
  const cantos = auto || [[img.w * m, img.h * m], [img.w * (1 - m), img.h * m], [img.w * (1 - m), img.h * (1 - m)], [img.w * m, img.h * (1 - m)]];
  imp.atual = { file, pagina: it.pagina, paginas: it.paginas, nome: nomeItem(it), canvas, img, cantos, auto: !!auto, giro: auto ? escolherGiro(img, cantos) : 0 };
  renderAjuste();
}

function renderAjuste() {
  const imp = RB.imp, A = imp.atual, el = $('#mod-receb');
  el.innerHTML = `<div class="panel">
    <div class="ld-bar"><div><a href="#receb" class="btn small ghost">← Recebimentos</a>
      <b class="ld-title">Folha ${imp.i + 1} de ${imp.fila.length}</b><small>${esc(A.nome)}</small></div>
      <div class="filters" style="margin:0">
        ${imp.fila.length > 1 ? '<button class="btn ghost small" id="rbPular">Pular esta folha</button>' : ''}
        <button class="btn ghost" id="rbGirar" title="Gira a orientação da tabela em 90°">Girar 90°</button>
        <button class="btn ghost" id="rbRedet">Detectar de novo</button>
        <button class="btn ghost" id="rbManual" title="Sem tabela/OCR: digita as linhas olhando a imagem">Digitar manualmente</button>
        <label class="rb-motor" title="Onde o texto é lido">Leitura <select id="rbMotor">
          <option value="servidor">${MOTOR_TXT.servidor}</option><option value="navegador">${MOTOR_TXT.navegador}</option></select></label>
        <button class="btn" id="rbLer">Ler folha (OCR)</button></div></div>
    <p class="muted rb-motor-st" id="rbMotorSt"></p>
    ${A.auto ? '' : '<p class="note">Não encontrei a tabela automaticamente. Arraste os 4 cantos até os cantos da tabela ou use <b>Digitar manualmente</b> para lançar as linhas olhando a imagem.</p>'}
    <p class="muted">Confira se os 4 cantos estão nos cantos externos da tabela (arraste para ajustar). À direita, a folha corrigida:
      <span style="color:var(--ok)">verde</span> = célula vazia, <span style="color:var(--bad)">vermelho</span> = célula com escrita (vai para o OCR).
      O cabeçalho (${COLS.map(c => esc(c.rotulo)).join(', ')}) deve ficar em cima; se não estiver, use <b>Girar 90°</b>.</p>
    <div class="rb-ajuste">
      <div class="rb-foto" id="rbFoto"><canvas id="rbCv"></canvas></div>
      <div class="rb-prev"><canvas id="rbPrev"></canvas><p id="rbInfo" class="muted"></p></div>
    </div></div>`;
  const cv = $('#rbCv'), box = $('#rbFoto');
  const escala = Math.min(1, Math.min(box.clientWidth || 600, 900) / A.canvas.width, 760 / A.canvas.height);
  cv.width = Math.round(A.canvas.width * escala); cv.height = Math.round(A.canvas.height * escala);
  const ctx = cv.getContext('2d');
  const desenhar = () => {
    ctx.drawImage(A.canvas, 0, 0, cv.width, cv.height);
    const p = RecebOCR.cantosGirados(A.cantos, A.giro).map(([x, y]) => [x * escala, y * escala]);
    ctx.lineWidth = 2; ctx.strokeStyle = '#2357d6'; ctx.fillStyle = 'rgba(35,87,214,.10)';
    ctx.beginPath(); p.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); ctx.closePath(); ctx.fill(); ctx.stroke();
    // lado do cabeçalho em destaque
    ctx.strokeStyle = '#d97706'; ctx.lineWidth = 5; ctx.beginPath(); ctx.moveTo(...p[0]); ctx.lineTo(...p[1]); ctx.stroke();
    p.forEach(([x, y], i) => {
      ctx.fillStyle = i === 0 ? '#d97706' : '#2357d6';
      ctx.beginPath(); ctx.arc(x, y, 9, 0, 7); ctx.fill();
      ctx.fillStyle = '#fff'; ctx.font = 'bold 11px system-ui'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(String(i + 1), x, y);
    });
  };
  const previa = () => {
    const R = RecebOCR.retificar(A.img, A.cantos, A.giro);
    if (!R) { $('#rbInfo').textContent = 'Cantos inválidos.'; return; }
    const G = RecebOCR.analisarGrade(R);
    A.R = R; A.G = G;
    const pv = $('#rbPrev'); pv.width = R.w; pv.height = R.h;
    const px = pv.getContext('2d'), id = px.createImageData(R.w, R.h);
    for (let i = 0; i < R.g.length; i++) { const v = R.g[i]; id.data[i * 4] = id.data[i * 4 + 1] = id.data[i * 4 + 2] = v; id.data[i * 4 + 3] = 255; }
    px.putImageData(id, 0, 0);
    let cheias = 0;
    const lw = Math.max(2, Math.round(R.w / 700));
    for (let r = 0; r + 1 < G.rows.length; r++) for (let c = 0; c + 1 < G.cols.length; c++) {
      const q = RecebOCR.celula(G, r, c), t = RecebOCR.tinta(G, R, q), cheia = RecebOCR.temConteudo(t);
      if (cheia && !(FOLHA_MODELO.cabecalho && r === 0)) cheias++;
      px.lineWidth = lw; px.strokeStyle = FOLHA_MODELO.cabecalho && r === 0 ? 'rgba(217,119,6,.9)' : cheia ? 'rgba(192,38,45,.9)' : 'rgba(24,121,78,.55)';
      px.strokeRect(q.x, q.y, q.w, q.h);
    }
    const nLin = G.rows.length - 1 - (FOLHA_MODELO.cabecalho ? 1 : 0), nCol = G.cols.length - 1;
    $('#rbInfo').innerHTML = `${nLin} linhas × ${nCol} colunas · ${cheias} células com escrita` +
      (nCol !== COLS.length ? ` <span class="badge bad">esperado ${COLS.length} colunas — ajuste os cantos ou gire</span>` : '');
    $('#rbLer').disabled = nCol < 1 || nLin < 1;
  };
  // arrastar cantos
  let arr = -1;
  const pos = e => { const r = cv.getBoundingClientRect(); return [(e.clientX - r.left) * cv.width / r.width / escala, (e.clientY - r.top) * cv.height / r.height / escala]; };
  cv.addEventListener('pointerdown', e => {
    const [x, y] = pos(e);
    let best = -1, bd = 30 / escala;
    A.cantos.forEach(([cx, cy], i) => { const d = Math.hypot(cx - x, cy - y); if (d < bd) { bd = d; best = i; } });
    if (best >= 0) { arr = best; cv.setPointerCapture(e.pointerId); e.preventDefault(); }
  });
  cv.addEventListener('pointermove', e => {
    if (arr < 0) return;
    const [x, y] = pos(e);
    A.cantos[arr] = [Math.max(0, Math.min(A.img.w - 1, x)), Math.max(0, Math.min(A.img.h - 1, y))];
    desenhar();
  });
  cv.addEventListener('pointerup', () => { if (arr >= 0) { arr = -1; previa(); } });
  $('#rbGirar').addEventListener('click', () => { A.giro = (A.giro + 1) % 4; desenhar(); previa(); });
  $('#rbRedet').addEventListener('click', () => {
    const c = RecebOCR.detectarCantos(A.img);
    if (!c) return alert('Não encontrei a tabela. Ajuste os cantos manualmente.');
    A.cantos = c; A.auto = true; A.giro = escolherGiro(A.img, c); desenhar(); previa();
  });
  if ($('#rbPular')) $('#rbPular').addEventListener('click', proximaFolha);
  $('#rbLer').addEventListener('click', () => lerFolha());
  // motor de leitura: servidor (TrOCR) quando estiver pronto; senão o navegador
  const selM = $('#rbMotor');
  A.motorEscolhido = A.motorEscolhido || motorPreferido();
  selM.value = A.motorEscolhido;
  selM.addEventListener('change', () => { A.motorEscolhido = selM.value; try { localStorage.setItem('diagOcrMotor', selM.value); } catch { /* só agora */ } mostrarEstadoMotor(); });
  const mostrarEstadoMotor = async () => {
    const st = await estadoOcrServidor();
    if (!$('#rbMotorSt')) return;
    const pronto = st.estado === 'pronto';
    selM.querySelector('option[value="servidor"]').textContent = MOTOR_TXT.servidor + (pronto ? '' : ` — ${ESTADO_OCR_TXT[st.estado] || st.estado}`);
    if (st.estado === 'desativado') { selM.querySelector('option[value="servidor"]').disabled = true; if (selM.value === 'servidor') { selM.value = 'navegador'; A.motorEscolhido = 'navegador'; } }
    $('#rbMotorSt').textContent = A.motorEscolhido === 'servidor' && !pronto
      ? `OCR do servidor ${ESTADO_OCR_TXT[st.estado] || st.estado}${st.detalhe ? ' (' + st.detalhe + ')' : ''}. Enquanto isso, a leitura usa o navegador.` : '';
    if (A.motorEscolhido === 'servidor' && !pronto && st.estado !== 'desativado') A.motorAguardando = setTimeout(mostrarEstadoMotor, 5000);
  };
  clearTimeout(A.motorAguardando);
  mostrarEstadoMotor();
  $('#rbManual').addEventListener('click', montarManual);
  desenhar(); previa();
}

function proximaFolha() {
  const imp = RB.imp;
  if (!imp) return;
  imp.i++;
  if (imp.i < imp.fila.length) prepararFolha();
  else { RB.imp = null; location.hash = 'receb'; }
}

// recorte de uma área da imagem retificada, com contraste esticado, num canvas (para o OCR ou para exibir)
function recorte(R, q, alturaAlvo, contraste = true) {
  const k = alturaAlvo ? Math.max(1, Math.min(4, alturaAlvo / q.h)) : 1, pad = alturaAlvo ? 12 : 0;
  const c = document.createElement('canvas');
  c.width = Math.round(q.w * k) + pad * 2; c.height = Math.round(q.h * k) + pad * 2;
  const x = c.getContext('2d');
  x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
  const src = document.createElement('canvas'); src.width = q.w; src.height = q.h;
  const sx = src.getContext('2d'), id = sx.createImageData(q.w, q.h);
  let lo = 255, hist = new Uint32Array(256);
  for (let y = 0; y < q.h; y++) for (let xx = 0; xx < q.w; xx++) { const v = R.g[(q.y + y) * R.w + q.x + xx]; hist[v]++; if (v < lo) lo = v; }
  let acc = 0, hi = 255;
  for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= q.w * q.h * 0.6) { hi = v; break; } }
  const amp = Math.max(1, hi - lo);
  for (let y = 0; y < q.h; y++) for (let xx = 0; xx < q.w; xx++) {
    let v = R.g[(q.y + y) * R.w + q.x + xx];
    if (contraste) v = Math.max(0, Math.min(255, (v - lo) * 255 / amp));
    const o = (y * q.w + xx) * 4; id.data[o] = id.data[o + 1] = id.data[o + 2] = v; id.data[o + 3] = 255;
  }
  sx.putImageData(id, 0, 0);
  x.imageSmoothingQuality = 'high';
  x.drawImage(src, pad, pad, c.width - pad * 2, c.height - pad * 2);
  return c;
}

// ---------------------------------------------------------------- leitura de uma célula
// Versões da imagem da célula para o OCR:
//   cinza  : tons de cinza com contraste esticado (preserva traço fraco)
//   limpa  : só a tinta, preta sobre branco (tira sombra, granulado e sobras da grade)
//   grossa : "limpa" com o traço engrossado 1 px (caneta fina / letra corrida)
function imagemCelula(R, G, q, tipo, alturaAlvo) {
  if (tipo === 'cinza') return recorte(R, q, alturaAlvo);
  const m = RecebOCR.mascaraTinta(G, R, q);
  let t = m;
  if (tipo === 'grossa') {
    t = new Uint8Array(m.length);
    for (let y = 0; y < q.h; y++) for (let x = 0; x < q.w; x++) {
      if (!m[y * q.w + x]) continue;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const yy = y + dy, xx = x + dx;
        if (yy >= 0 && yy < q.h && xx >= 0 && xx < q.w) t[yy * q.w + xx] = 1;
      }
    }
  }
  const k = Math.max(1, Math.min(4, alturaAlvo / q.h)), pad = 14;
  const src = document.createElement('canvas'); src.width = q.w; src.height = q.h;
  const sx = src.getContext('2d'), id = sx.createImageData(q.w, q.h);
  for (let i = 0; i < t.length; i++) { const v = t[i] ? 0 : 255; id.data[i * 4] = id.data[i * 4 + 1] = id.data[i * 4 + 2] = v; id.data[i * 4 + 3] = 255; }
  sx.putImageData(id, 0, 0);
  const c = document.createElement('canvas');
  c.width = Math.round(q.w * k) + pad * 2; c.height = Math.round(q.h * k) + pad * 2;
  const x = c.getContext('2d');
  x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
  x.imageSmoothingQuality = 'high';
  x.drawImage(src, pad, pad, c.width - pad * 2, c.height - pad * 2);
  return c;
}

// pontua uma leitura: confiança do OCR + bônus quando o texto "faz sentido" para a coluna
function pontuarLeitura(k, texto, conf) {
  const t = (texto || '').trim();
  if (!t) return -1;
  let p = conf;
  if (k === 'data') p += RecebOCR.limparData(t).ok ? 40 : -20;
  if (k === 'selb') {
    const itens = selbsDe(t.toUpperCase()).map(x => RecebOCR.ajustarAoFormato(x, RB.formatoSelb));
    if (itens.length && itens.every(x => /\d/.test(x) && x.replace(/[^A-Z0-9]/g, '').length >= 2)) p += 15;
    const voc = (RB.vocab && RB.vocab.selb) || [];
    if (itens.some(x => voc.some(v => RecebOCR.chaveSelb(v) === RecebOCR.chaveSelb(x)))) p += 25;
  }
  if (k === 'local') {
    const voc = (RB.vocab && RB.vocab.local) || [];
    const sg = voc.length && RecebOCR.sugerir(RecebOCR.limparTexto(t), voc, 0.7);
    if (sg) p += 25 * sg.sim;
    if (/[A-Za-zÀ-ú]{3}/.test(t)) p += 5;
  }
  return p;
}

// lê uma célula: modo "base" = uma imagem; "multi" = várias versões e fica com a melhor leitura
// (para cedo quando a primeira já é boa). Retorna { texto, conf, versao }.
async function lerCelula(w, R, G, tk, k, modo = 'multi') {
  const cx = tk.t.caixa, f = 6;
  const q = { x: Math.max(tk.q.x, cx.x - f), y: Math.max(tk.q.y, cx.y - f) };
  q.w = Math.min(tk.q.x + tk.q.w, cx.x + cx.w + f) - q.x; q.h = Math.min(tk.q.y + tk.q.h, cx.y + cx.h + f) - q.y;
  const versoes = modo === 'base' ? [['cinza', 64]] : [['cinza', 64], ['limpa', 56], ['grossa', 56]];
  let melhor = { texto: '', conf: 0, versao: '', p: -Infinity };
  for (const [tipo, alvo] of versoes) {
    let texto = '', conf = 0;
    try {
      const { data } = await w.recognize(imagemCelula(R, G, q, tipo, alvo));
      texto = (data.text || '').trim(); conf = Math.round(data.confidence || 0);
    } catch { continue; }
    const p = pontuarLeitura(k, texto, conf);
    if (p > melhor.p) melhor = { texto, conf, versao: tipo, p };
    // primeira leitura já confiável e coerente: não precisa das outras versões
    if (modo !== 'base' && conf >= 88 && p >= conf) break;
  }
  return { texto: melhor.texto, conf: melhor.conf, versao: melhor.versao };
}

// SELB que já tem cara de código completo (pelo formato aprendido; sem ele, letras + 2+ dígitos)
const selbBemFormado = x => RB.formatoSelb
  ? new RegExp(`^[A-Z]{${RB.formatoSelb.letras}}\\d{${RB.formatoSelb.digitos}}$`).test(RecebOCR.chaveSelb(x))
  : /^[A-Z]{0,4}\d{2,}$/.test(RecebOCR.chaveSelb(x));

// ---------------------------------------------------------------- motor de leitura
// "servidor": TrOCR (manuscrito) no serviço diag-ocr do container; "navegador": Tesseract.
// Preferência guardada no navegador; sem servidor pronto, usa o navegador.
const MOTOR_TXT = { servidor: 'Servidor (TrOCR, manuscrito)', navegador: 'Navegador (Tesseract)' };
function motorPreferido() { try { return localStorage.getItem('diagOcrMotor') || 'servidor'; } catch { return 'servidor'; } }
async function estadoOcrServidor() {
  const r = await api('api/ocr/saude').catch(() => null);
  return r && r.ok ? r.json() : { estado: 'indisponivel' };
}
const ESTADO_OCR_TXT = {
  pronto: 'pronto', baixando: 'baixando o modelo (só na 1ª vez)', carregando: 'carregando o modelo', iniciando: 'iniciando',
  erro: 'com erro', indisponivel: 'indisponível', desativado: 'não instalado neste servidor',
};

// recorte pequeno da célula (para o OCR do servidor e para o treinamento)
function recorteCelula(R, tk, altura) {
  const cx = tk.t.caixa, f = 6;
  const q = { x: Math.max(tk.q.x, cx.x - f), y: Math.max(tk.q.y, cx.y - f) };
  q.w = Math.min(tk.q.x + tk.q.w, cx.x + cx.w + f) - q.x; q.h = Math.min(tk.q.y + tk.q.h, cx.y + cx.h + f) - q.y;
  return recorte(R, q, altura);
}

async function lerNoServidor(R, tarefas, progresso, cancelado) {
  const lidos = {}, LOTE = 16;
  for (let i = 0; i < tarefas.length; i += LOTE) {
    if (cancelado()) return null;
    const lote = tarefas.slice(i, i + LOTE);
    const r = await api('api/ocr', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ imagens: lote.map(tk => recorteCelula(R, tk, 64).toDataURL('image/png')) }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !Array.isArray(j.textos)) throw new Error(j.erro || `HTTP ${r.status}`);
    lote.forEach((tk, k) => { (lidos[tk.r] = lidos[tk.r] || {})[COLS[tk.c].k] = { texto: j.textos[k].texto || '', conf: j.textos[k].conf || 0 }; });
    progresso(Math.min(tarefas.length, i + LOTE));
  }
  return lidos;
}

async function lerNoNavegador(R, G, tarefas, progresso, cancelado) {
  const w = await ocrWorker(m => progresso(0, m));
  // com locais/SELBs já registrados, testa várias versões da imagem e escolhe a leitura que bate com eles
  // (no teste de precisão em test/ocr-bench.js isso reduziu os erros; sem lista não fez diferença)
  const modo = RB.vocab && RB.vocab.local.length + RB.vocab.selb.length >= 5 ? 'multi' : 'base';
  const lidos = {};
  let colAtual = -1, feitas = 0;
  for (const tk of tarefas) {
    if (cancelado()) return null;
    if (tk.c !== colAtual) {
      colAtual = tk.c;
      await w.setParameters({ tessedit_pageseg_mode: '7', tessedit_char_whitelist: COLS[tk.c].wl, preserve_interword_spaces: '1' });
    }
    const { texto, conf } = await lerCelula(w, R, G, tk, COLS[tk.c].k, modo);
    (lidos[tk.r] = lidos[tk.r] || {})[COLS[tk.c].k] = { texto, conf };
    progresso(++feitas);
  }
  return lidos;
}

async function lerFolha() {
  const A = RB.imp.atual, R = A.R, G = A.G, el = $('#mod-receb');
  const nCol = Math.min(COLS.length, G.cols.length - 1), r0 = FOLHA_MODELO.cabecalho ? 1 : 0;
  // células a ler; linha com escrita em qualquer coluna (inclusive só nome/assinatura) entra na conferência
  const tarefas = [], comEscrita = new Set();
  for (let c = 0; c < nCol; c++) for (let r = r0; r + 1 < G.rows.length; r++) {
    const q = RecebOCR.celula(G, r, c), t = RecebOCR.tinta(G, R, q);
    if (!RecebOCR.temConteudo(t)) continue;
    comEscrita.add(r);
    if (COLS[c].ler) tarefas.push({ r, c, q, t });
  }
  A.comEscrita = comEscrita;
  // recortes guardados para o modo treinamento (só Local/SELB/Data)
  A.recortes = {};
  for (const tk of tarefas) (A.recortes[tk.r] = A.recortes[tk.r] || {})[COLS[tk.c].k] = recorteCelula(R, tk, 40).toDataURL('image/png');
  el.innerHTML = `<div class="panel"><h2>Lendo a folha…</h2>
    <p id="rbSt" class="muted">Preparando…</p>
    <div class="vol-bar" style="max-width:520px"><div id="rbBar" style="width:0%"></div></div>
    <p><button class="btn ghost small" id="rbCancel">Cancelar</button></p></div>`;
  let cancelou = false;
  const cancelado = () => cancelou;
  $('#rbCancel').addEventListener('click', () => { cancelou = true; renderAjuste(); });
  const progresso = (n, m) => {
    if (!$('#rbBar')) return;
    if (m && m.status && !n) { $('#rbSt').textContent = `Carregando o OCR: ${m.status} ${m.progress ? Math.round(m.progress * 100) + '%' : ''}`; return; }
    $('#rbBar').style.width = Math.round(n / Math.max(1, tarefas.length) * 100) + '%';
    $('#rbSt').textContent = `${MOTOR_TXT[A.motor]}: célula ${n} de ${tarefas.length}…`;
  };
  if (!RB.vocab) await carregarVocab().catch(() => {});
  let lidos = null;
  A.motor = A.motorEscolhido || 'navegador';
  if (A.motor === 'servidor' && (await estadoOcrServidor()).estado !== 'pronto') { A.motor = 'navegador'; A.avisoMotor = 'O OCR do servidor ainda não está pronto; a folha foi lida no navegador.'; }
  if (A.motor === 'servidor') {
    try { lidos = await lerNoServidor(R, tarefas, progresso, cancelado); }
    catch (e) {
      if (cancelou) return;
      A.avisoMotor = `O OCR do servidor falhou (${e.message}); a folha foi lida no navegador.`;
      A.motor = 'navegador';
    }
  }
  if (!lidos && !cancelou) {
    try { lidos = await lerNoNavegador(R, G, tarefas, progresso, cancelado); }
    catch (e) {
      el.innerHTML = `<div class="panel"><p class="err">Não foi possível iniciar o OCR: ${esc(e.message)}</p><p>Você ainda pode digitar os dados manualmente.</p><button class="btn" id="rbMan">Preencher manualmente</button></div>`;
      $('#rbMan').addEventListener('click', () => montarRevisao({}));
      return;
    }
  }
  if (!cancelou && lidos) montarRevisao(lidos);
}

function montarRevisao(lidos) {
  const A = RB.imp.atual, R = A.R, G = A.G, r0 = FOLHA_MODELO.cabecalho ? 1 : 0;
  const anoPadrao = new Date().getFullYear();
  const linhas = [];
  for (let r = r0; r + 1 < G.rows.length; r++) {
    const L = lidos[r] || {};
    if (!lidos[r] && !(A.comEscrita && A.comEscrita.has(r))) continue;
    const l = { n: r - r0 + 1, revisado: false, escrita: true, conf: {}, dataIso: '', lido: {}, motor: A.motor || '' };
    l.dica = {};
    for (const c of CAMPOS) {
      const v = L[c.k];
      l[c.k] = '';
      if (!v) continue;
      l.conf[c.k] = v.conf;
      l.lido[c.k] = v.texto; // leitura original: vai para o modo treinamento quando a linha for conferida
      // modo treinamento: esta mesma leitura já foi corrigida antes (SELB bem formado nunca é trocado)
      const regra = RB.memoria && RB.memoria[c.k] && RB.memoria[c.k][c.k === 'selb' ? RecebOCR.chaveSelb(v.texto) : RecebOCR.normalizar(v.texto)];
      if (regra && !(c.k === 'selb' && selbBemFormado(v.texto))) {
        if (c.k === 'data') { const d = RecebOCR.limparData(regra.final, anoPadrao); l.data = d.valor; l.dataIso = d.iso; }
        else l[c.k] = c.k === 'selb' ? normSelbs(regra.final) : regra.final;
        l.dica[c.k] = { tipo: 'memoria', texto: v.texto.trim(), n: regra.n };
        continue;
      }
      if (c.k === 'data') {
        const d = RecebOCR.limparData(v.texto, anoPadrao);
        // leitura ruim e inválida: melhor vazio (com a leitura como dica) do que lixo no campo
        if (!d.ok && v.conf < 50) { l.dica.data = { tipo: 'incerto', texto: v.texto.trim() }; continue; }
        l.data = d.valor; l.dataIso = d.iso;
        if (d.corrigida) l.dica.data = { tipo: 'corrigida', texto: v.texto.trim() }; // dígito parecido trocado: conferir
        continue;
      }
      const t = RecebOCR.limparTexto(v.texto).toUpperCase();
      if (c.k === 'selb') {
        // vários SELBs: corrige cada um pela lista dos já registrados
        // formato aprendido dos SELBs já registrados corrige letra/dígito trocados ("A2A17" -> "A2417")
        const itens = selbsDe(t).map(x => RecebOCR.ajustarAoFormato(x, RB.formatoSelb)), voc = (RB.vocab && RB.vocab.selb) || [];
        // SELB costuma ser sequencial (A1234, A1235...): um código bem formado NUNCA é trocado pelo "mais parecido";
        // a lista só ajuda quando a leitura está estragada (sobrou letra/sinal fora do formato)
        const bemFormado = selbBemFormado;
        const corrigir = x => { if (bemFormado(x)) return x; const sg = RecebOCR.sugerir(x, voc, 0.8); return sg ? sg.valor : x; };
        const corr = itens.map(corrigir);
        const conhecidos = itens.filter(x => bemFormado(x) || RecebOCR.sugerir(x, voc, 0.8)).length;
        if (!itens.length || (v.conf < 40 && !conhecidos)) { if (t) l.dica.selb = { tipo: 'incerto', texto: t }; continue; }
        l.selb = RecebOCR.juntarSelbs(corr);
        const lidoSelb = RecebOCR.juntarSelbs(selbsDe(t));
        if (RecebOCR.chaveSelb(l.selb) !== RecebOCR.chaveSelb(lidoSelb)) l.dica.selb = { tipo: 'lista', texto: lidoSelb };
        continue;
      }
      // compara com o que já foi cadastrado (cursiva costuma sair "parecida")
      const sug = t && RecebOCR.sugerir(t, (RB.vocab && RB.vocab[c.k]) || [], c.k === 'selb' ? 0.8 : 0.7);
      if (sug && RecebOCR.normalizar(sug.valor) !== RecebOCR.normalizar(t)) { l[c.k] = sug.valor; l.dica[c.k] = { tipo: 'lista', texto: t, sim: sug.sim }; }
      else if (sug) l[c.k] = sug.valor;
      else if (v.conf < 40) l.dica[c.k] = { tipo: 'incerto', texto: t };
      else l[c.k] = t;
    }
    l.confLida = { ...l.conf };
    linhas.push(l);
  }
  // local pelo histórico do SELB (outras folhas e linhas anteriores desta)
  const tmp = { linhas };
  for (const l of linhas) aplicarHistorico(l, tmp);
  // recorte de cada linha (para conferir lado a lado)
  const imgs = {};
  for (let r = r0; r + 1 < G.rows.length; r++) {
    const y0 = Math.max(0, G.rows[r] - 4), y1 = Math.min(R.h, G.rows[r + 1] + 4);
    imgs[r - r0 + 1] = recorte(R, { x: 0, y: y0, w: R.w, h: y1 - y0 }, 0, false).toDataURL('image/jpeg', 0.75);
  }
  const datas = linhas.map(l => l.dataIso).filter(Boolean).sort();
  const folha = {
    titulo: A.file.name.replace(/\.[^.]+$/, '') + (A.paginas > 1 ? ` – pág. ${A.pagina}` : ''), obs: '', dataFolha: datas.length ? datas[datas.length - 1] : '',
    linhas, grade: { w: R.w, h: R.h, linhas: G.rows.slice(r0), colunas: G.cols },
  };
  RB.cur = folha; RB.dirty = true;
  renderFolhaEditor(folha, imgs, { nova: true, nLinhas: G.rows.length - 1 - r0, fotoOriginal: URL.createObjectURL(A.file) + (A.pagina ? '#page=' + A.pagina : '') });
}

// sem tabela detectada (ou sem OCR): folha vazia para digitar, com a imagem inteira para consulta
function imagemReduzida(canvas, max = 1800) {
  const k = Math.min(1, max / Math.max(canvas.width, canvas.height));
  const c = document.createElement('canvas'); c.width = Math.round(canvas.width * k); c.height = Math.round(canvas.height * k);
  c.getContext('2d').drawImage(canvas, 0, 0, c.width, c.height);
  return c;
}
function montarManual() {
  const A = RB.imp.atual;
  A.manual = true;
  const folha = {
    titulo: A.file.name.replace(/\.[^.]+$/, '') + (A.paginas > 1 ? ` – pág. ${A.pagina}` : ''), obs: '', dataFolha: '',
    linhas: [novaLinha(1)], grade: null,
  };
  RB.cur = folha; RB.dirty = true;
  renderFolhaEditor(folha, {}, { nova: true, manual: true, imagem: imagemReduzida(A.canvas).toDataURL('image/jpeg', 0.85),
    fotoOriginal: URL.createObjectURL(A.file) + (A.pagina ? '#page=' + A.pagina : '') });
}
const novaLinha = n => ({ n, revisado: false, conf: {}, selb: '', data: '', dataIso: '', local: '', escrita: false });

// seção "Itens entregues" de uma linha: para cada SELB, as cores/caixa que ele usa
function itensEditor(l, i) {
  const sels = selbsDe(l.selb).map(x => x.toUpperCase());
  if (!sels.length) return `<div class="it-ed it-vazio">${IC('caixa')} Informe o SELB para marcar as tintas/toners e caixas entregues.</div>`;
  return `<div class="it-ed">${sels.map(sel => {
    const c = cadSelb(sel), tipo = c && c.suprimento === 'toner' ? 'toner' : 'tinta';
    const chips = c && !suprimentosDe(sel).length ? '<span class="muted">sem suprimentos (scanner)</span>' : suprimentosDe(sel).map(item => {
      const it = (l.itens || []).find(x => x.selb === sel && x.item === item);
      return `<label class="it-chip ${it ? 'on' : ''}" title="${esc(nomeSuprimento(item, tipo))}"><input type="checkbox" data-it data-i="${i}" data-selb="${esc(sel)}" data-item="${item}" ${it ? 'checked' : ''}>
        <span class="it-bola it-${item}">${item === 'caixa' ? IC('caixa') : ''}</span>${item === 'caixa' ? 'Caixa' : ITENS[item].replace(' (ciano)', '')}
        <input type="number" class="it-qtd" min="1" max="99" value="${it ? it.qtd : 1}" aria-label="quantidade"></label>`;
    }).join('');
    return `<div class="it-selb"><div class="it-cab"><b>${esc(sel)}</b> <small>${c ? esc(resumoEquip(c)) : 'sem cadastro'}</small>
        ${c ? '' : `<a class="linklike" href="#receb/selbs~${encodeURIComponent(sel)}" target="_blank" rel="noopener">cadastrar</a>`}
        <button type="button" class="linklike" data-kit="${esc(sel)}" data-i="${i}">kit completo</button>
        ${c && c.obs ? `<small class="it-obs" title="${esc(c.obs)}">${IC('tag')} ${esc(c.obs.slice(0, 80))}${c.obs.length > 80 ? '…' : ''}</small>` : ''}</div>
      <div class="it-chips">${chips}</div></div>`;
  }).join('')}</div>`;
}
