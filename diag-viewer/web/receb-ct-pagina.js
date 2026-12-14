'use strict';
/*
  Impressoras › Contadores › "Capturar página": traz a página de contadores do site da própria impressora e imprime
  como ela é, dentro de uma moldura da Central (SELB, modelo, série, IP, local, contador lido pela rede e páginas no
  período). Uma ou várias impressoras de uma vez (uma folha por impressora).
  Como funciona: o servidor busca a página e cada arquivo dela (só no IP da impressora do cadastro de SELBs:
  GET /api/suprimentos/contadores/pagina?selb=X[&u=/caminho]); aqui a página é lida com DOMParser (nada da impressora
  roda), só as marcações de texto/tabela/imagem passam, quadros (frames) entram no lugar, o CSS e as imagens são
  embutidos (data:) e o resultado vai num shadow DOM (o estilo da impressora não vaza para a Central). Página que monta
  os números por script ou que pede senha não tem como ser capturada: a folha sai com o aviso e o contador da Central.
  Depende de comum.js (esc, IC, $), servidor.js (api) e receb-contadores.js (CT, ctNum, ctQuando, ctDiaBr).
*/
// marcações que passam como são; as de formulário viram texto; o resto (script, svg, object...) fica de fora
const CTP_TAGS = new Set(('div span p br hr b strong i em u s strike small big sub sup font center h1 h2 h3 h4 h5 h6 table thead tbody tfoot tr td th '
  + 'caption col colgroup ul ol li dl dt dd pre code tt blockquote label fieldset legend nobr img abbr address').split(' '));
const CTP_DIV = new Set('form section article header footer main nav aside noscript body html frameset'.split(' '));
const CTP_FORA = new Set('script style link meta base title head template object embed applet svg math canvas video audio iframe frame noframes param source track map area'.split(' '));
const CTP_ATTRS = new Set('class id title colspan rowspan align valign width height bgcolor color border cellpadding cellspacing size face nowrap dir lang alt span'.split(' '));
const CTP_IMG = /^image\/(png|jpe?g|gif|bmp|webp|x-icon|vnd\.microsoft\.icon|svg\+xml)$/i;
const CTP_LIM = { arquivos: 80, bytes: 15 * 1048576, quadros: 8 };

async function ctpBuscar(selb, u) {
  const q = new URLSearchParams({ selb }); if (u != null) q.set('u', u);
  const r = await api('api/suprimentos/contadores/pagina?' + q).catch(() => null);
  const j = r ? await r.json().catch(() => null) : null;
  if (!r || !r.ok || !j) throw new Error((j && j.erro) || 'sem resposta do servidor');
  j.tipoBase = String(j.tipo || '').split(';')[0].trim().toLowerCase();
  return j;
}
const ctpBytes = b64 => Uint8Array.from(atob(b64 || ''), c => c.charCodeAt(0));
// texto na codificação da página (cabeçalho, <meta charset> ou utf-8); impressoras antigas usam latin1/shift_jis
function ctpTexto(j) {
  const b = ctpBytes(j.dados);
  let cs = (/charset=["']?([\w-]+)/i.exec(j.tipo || '') || [])[1];
  if (!cs) { const ini = new TextDecoder('latin1').decode(b.slice(0, 4096)); cs = (/<meta[^>]+charset=["']?([\w-]+)/i.exec(ini) || [])[1]; }
  try { return new TextDecoder(cs || 'utf-8').decode(b); } catch { return new TextDecoder('utf-8').decode(b); }
}
// endereço dentro da impressora (relativo à página, ou absoluto no mesmo IP); de fora = null (não é buscado)
function ctpCaminho(ctx, href, base) {
  const h = String(href || '').trim();
  if (!h || /^(data|javascript|mailto|about|blob):/i.test(h) || h.startsWith('#')) return null;
  try {
    const u = new URL(h, 'http://impressora' + (base || '/'));
    if (u.hostname !== 'impressora' && u.hostname !== ctx.ip) return null;
    return u.pathname + u.search;
  } catch { return null; }
}
// arquivo da impressora (com cache por captura e limites de quantidade e tamanho)
function ctpArquivo(ctx, caminho) {
  if (ctx.cache.has(caminho)) return ctx.cache.get(caminho);
  const p = (async () => {
    if (ctx.n >= CTP_LIM.arquivos || ctx.bytes >= CTP_LIM.bytes) return null;
    ctx.n++;
    const j = await ctpBuscar(ctx.selb, caminho).catch(() => null);
    if (!j || j.status >= 400) return null;
    ctx.bytes += (j.dados || '').length * 0.75;
    return j;
  })();
  ctx.cache.set(caminho, p);
  return p;
}
async function ctpImagem(ctx, href, base) {
  const c = ctpCaminho(ctx, href, base); if (c == null) return '';
  const j = await ctpArquivo(ctx, c);
  if (!j || !CTP_IMG.test(j.tipoBase)) return '';
  return `data:${j.tipoBase};base64,${j.dados}`;
}
// CSS: @import embutido, url(...) das imagens vira data:, html/body passam a ser a raiz da captura
async function ctpCss(ctx, css, base, nivel = 0) {
  let t = String(css || '').replace(/\/\*[\s\S]*?\*\//g, '');
  const imports = [...t.matchAll(/@import\s+(?:url\()?\s*["']?([^"')\s;]+)["']?\s*\)?[^;]*;/gi)];
  for (const m of imports) {
    const c = nivel < 2 && ctpCaminho(ctx, m[1], base), j = c && await ctpArquivo(ctx, c);
    t = t.replace(m[0], j && /css/.test(j.tipoBase) ? await ctpCss(ctx, ctpTexto(j), j.final, nivel + 1) : '');
  }
  const urls = [...new Set([...t.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/gi)].map(m => m[0]))];
  for (const u of urls) {
    const href = /url\(\s*["']?([^"')]+)/i.exec(u)[1], d = await ctpImagem(ctx, href, base);
    t = t.split(u).join(d ? `url("${d}")` : 'none');
  }
  return t.replace(/(^|[\s,{}>+~(])(html|body)(?=[\s,{.#:[>+~)])/gi, '$1.ctp-raiz').replace(/@charset[^;]*;/gi, '');
}
async function ctpEstilo(ctx, style, base) { return style ? (await ctpCss(ctx, `x{${style}}`, base)).replace(/^\s*x\{|\}\s*$/g, '') : ''; }

// uma página (documento HTML) da impressora -> CSS + nós limpos
async function ctpDocumento(ctx, j, nivel) {
  // atributos de evento (onload, onclick...) saem antes da leitura: nunca rodariam (CSP), mas o navegador avisaria no console
  let html = ctpTexto(j);
  for (let k = 0, ant = ''; k < 5 && ant !== html; k++) { ant = html; html = html.replace(/(<[^>]*?)\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '$1'); }
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const baseEl = doc.querySelector('base[href]'), base = (baseEl && ctpCaminho(ctx, baseEl.getAttribute('href'), j.final)) || j.final;
  if (doc.querySelector('script')) ctx.scripts = true;
  for (const el of doc.querySelectorAll('link[href], style')) {
    if (el.tagName === 'STYLE') ctx.css.push(await ctpCss(ctx, el.textContent, base));
    else if (/\bstylesheet\b/i.test(el.getAttribute('rel') || '')) {
      const c = ctpCaminho(ctx, el.getAttribute('href'), base), a = c && await ctpArquivo(ctx, c);
      if (a && /css|text\/plain/.test(a.tipoBase)) ctx.css.push(await ctpCss(ctx, ctpTexto(a), a.final));
    }
  }
  return ctpNo(ctx, doc.body || doc.documentElement, base, nivel);
}
// quadro (frame/iframe): a página dele entra no lugar
async function ctpQuadro(ctx, src, base, nivel) {
  const caixa = ctx.doc.createElement('div'); caixa.className = 'ctp-quadro';
  const c = ctpCaminho(ctx, src, base);
  if (c == null || nivel >= 2 || ctx.quadros >= CTP_LIM.quadros) return caixa;
  ctx.quadros++;
  const j = await ctpArquivo(ctx, c);
  if (j && /html/.test(j.tipoBase)) caixa.appendChild(await ctpDocumento(ctx, j, nivel + 1));
  return caixa;
}
async function ctpNo(ctx, no, base, nivel) {
  const D = ctx.doc;
  if (no.nodeType === 3) return D.createTextNode(no.nodeValue);
  if (no.nodeType !== 1) return D.createTextNode('');
  const tag = no.tagName.toLowerCase();
  if (tag === 'frame' || tag === 'iframe') return ctpQuadro(ctx, no.getAttribute('src'), base, nivel);
  if (CTP_FORA.has(tag)) return D.createTextNode('');
  // formulário: o valor aparece como texto (páginas de contadores costumam mostrar números em campos desativados)
  if (tag === 'input') {
    const tipo = (no.getAttribute('type') || 'text').toLowerCase();
    if (['hidden', 'password', 'file', 'image', 'reset'].includes(tipo)) return D.createTextNode('');
    const s = D.createElement('span'); s.className = 'ctp-campo';
    s.textContent = ['checkbox', 'radio'].includes(tipo) ? (no.hasAttribute('checked') ? '☑' : '☐') : no.getAttribute('value') || '';
    if (['submit', 'button'].includes(tipo)) s.className = 'ctp-botao';
    return s;
  }
  if (tag === 'select') { const o = no.querySelector('option[selected]') || no.querySelector('option'); const s = D.createElement('span'); s.className = 'ctp-campo'; s.textContent = o ? o.textContent.trim() : ''; return s; }
  if (tag === 'textarea' || tag === 'button') { const s = D.createElement('span'); s.className = tag === 'button' ? 'ctp-botao' : 'ctp-campo'; s.textContent = no.textContent.trim(); return s; }
  let el;
  if (CTP_TAGS.has(tag)) el = D.createElement(tag);
  else if (CTP_DIV.has(tag)) el = D.createElement('div');
  else el = D.createElement('span'); // link e marcações desconhecidas: só o conteúdo
  for (const a of no.attributes) {
    const n = a.name.toLowerCase();
    if (CTP_ATTRS.has(n)) el.setAttribute(n, a.value.slice(0, 300));
  }
  if (tag === 'body' || tag === 'html' || tag === 'frameset') el.classList.add('ctp-corpo');
  const st = no.getAttribute('style');
  if (st) { const v = await ctpEstilo(ctx, st, base); if (v) el.setAttribute('style', v); }
  const fundo = no.getAttribute('background');
  if (fundo) { const d = await ctpImagem(ctx, fundo, base); if (d) el.style.backgroundImage = `url("${d}")`; }
  if (tag === 'img') { const d = await ctpImagem(ctx, no.getAttribute('src'), base); if (!d) return D.createTextNode(''); el.setAttribute('src', d); }
  for (const f of await Promise.all([...no.childNodes].map(f => ctpNo(ctx, f, base, nivel)))) el.appendChild(f); // em paralelo, na ordem
  return el;
}

// captura completa de uma impressora: { ok, css, frag, texto, aviso, url }
async function ctpCapturar(i) {
  const ctx = { selb: i.selb, ip: i.ip, cache: new Map(), n: 0, bytes: 0, quadros: 0, css: [], scripts: false, doc: document.implementation.createHTMLDocument('') };
  let j;
  try { j = await ctpBuscar(i.selb); } catch (e) { return { ok: false, aviso: e.message }; }
  const url = `${j.https ? 'https' : 'http'}://${i.ip}${j.final}`;
  if (j.status === 401 || j.status === 403) return { ok: false, url, aviso: 'A página pede usuário e senha. A Central não guarda senhas de impressoras: abra a página pela rede e imprima por lá.' };
  if (j.status >= 400) return { ok: false, url, aviso: `A impressora respondeu com o erro ${j.status} para ${j.caminho}. Ajuste o endereço da marca em "Página de contadores por marca" (no fim desta aba).` };
  if (CTP_IMG.test(j.tipoBase)) { const im = ctx.doc.createElement('img'); im.src = `data:${j.tipoBase};base64,${j.dados}`; const f = ctx.doc.createDocumentFragment(); f.appendChild(im); return { ok: true, url, css: '', frag: f, texto: 1 }; }
  if (!/html|xml|text\/plain/.test(j.tipoBase)) return { ok: false, url, aviso: `A página da impressora não é uma página web (${j.tipoBase || 'tipo desconhecido'}).` };
  const frag = ctx.doc.createDocumentFragment();
  frag.appendChild(await ctpDocumento(ctx, j, 0));
  const texto = (frag.textContent || '').replace(/\s+/g, '').length;
  const aviso = texto < 10 ? (ctx.scripts ? 'Esta página monta os números por script (comum nos modelos mais novos): a captura veio sem eles. Use o contador lido pela rede (acima) ou abra a página da impressora.'
    : 'A página da impressora veio quase vazia. Confira o endereço da marca em "Página de contadores por marca".') : '';
  return { ok: true, url, css: ctx.css.join('\n'), frag, texto, aviso, cortada: ctx.n >= CTP_LIM.arquivos || ctx.bytes >= CTP_LIM.bytes };
}

// ---- folhas para imprimir
const CTP_BASE_CSS = `:host { display: block; }
.ctp-raiz { contain: layout; background: #fff; color: #000; font: 12px Arial, Helvetica, sans-serif; box-sizing: border-box; }
.ctp-raiz .ctp-corpo { margin: 0; }
.ctp-quadro { border-top: 1px dashed #bbb; padding-top: 6px; margin-top: 6px; }
.ctp-campo { border: 1px solid #bbb; padding: 0 4px; border-radius: 2px; }
.ctp-botao { display: none; }
img { max-width: 100%; }`;
function ctpFolhaHtml(i, k) {
  const loc = i.localPrincipal ? `${i.localPrincipal} › ${i.local}` : i.local || '';
  const d = (r, v) => v ? `<div><small>${r}</small><b>${v}</b></div>` : '';
  const per = CT.dados ? `${ctDiaBr(CT.dados.de)} a ${ctDiaBr(CT.dados.ate)}` : '';
  return `<section class="ct-folha" data-ctp="${k}"><div class="ct-moldura">
    <header class="ct-cab"><div class="ct-cab-tit">${IC('impressora')}<b>${esc(i.selb)}</b><span>${esc([i.marca, i.modelo].filter(Boolean).join(' ') || 'Impressora')}</span>
      <small>Central diag · página de contadores da impressora</small></div>
      <div class="ct-cab-dados">${d('Nº de série', esc(i.serie))}${d('IP', esc(i.ip))}${d('Local', esc(loc))}
        ${d('Contador lido pela rede', i.fim ? `${ctNum(i.fim.v)} <small>(${esc(ctQuando(i.fim.t))})</small>` : '')}
        ${d('Páginas no período' + (per ? ' ' + esc(per) : ''), i.paginas != null ? ctNum(i.paginas) : '')}</div></header>
    <div class="ct-conteudo"><p class="muted">Capturando a página da impressora…</p></div>
    <footer class="ct-rodape"></footer></div></section>`;
}
// cabe a página da impressora na folha (uma página A4; nada passa para a seguinte). A página ocupa a largura toda da folha,
// como no site da impressora (barras e tabelas de 100% continuam largas); só a altura é limitada: se passar da folha, a
// página é reduzida e, para não estreitar, a largura de trabalho cresce na mesma proporção (fica larga como a folha).
// Só reduz pela largura o que não cabe nela de jeito nenhum (tabela de largura fixa maior que a folha).
// Devolve a redução usada (z: 1 = tamanho real) e se o fim da página ficou de fora (cortada: longa demais mesmo reduzida).
function ctpAjustar(host, raiz) {
  const mw = host.clientWidth, mh = host.clientHeight;
  if (!(mw > 0 && mh > 0)) return 1;
  // tamanho visual (na tela), com o que transborda: independe de como o navegador conta o zoom
  const medir = z => {
    Object.assign(raiz.style, { zoom: z < 1 ? String(z) : '', width: (mw / z) + 'px' });
    const r = raiz.getBoundingClientRect();
    return { w: r.width * Math.max(1, raiz.scrollWidth / Math.max(1, raiz.clientWidth)), h: r.height * Math.max(1, raiz.scrollHeight / Math.max(1, raiz.clientHeight)) };
  };
  // largura: sobra de até 3% não conta (elemento de 100% com respiro lateral passa alguns pixels; reduzir não resolve)
  const larguraOk = m => m.w <= mw * 1.03;
  const alvo = (z, m) => Math.max(0.2, Math.min(1, larguraOk(m) ? 1 : z * mw / m.w, z * mh / m.h)); // menos de 20% não dá para ler
  let z = 1;
  for (let k = 0; k < 8; k++) {
    const zn = alvo(z, medir(z));
    if (Math.abs(zn - z) < 0.005) break;
    // reduzindo, a largura de trabalho cresce e o texto se espalha (a página fica mais baixa): converge em poucos passos
    z = zn < z ? zn : z + (zn - z) / 2;
  }
  // garante que cabe: o texto não diminui de forma exata (arredondamento das letras), então confere e reduz mais um pouco
  const cabe = m => larguraOk(m) && m.h <= mh + 1;
  let m = medir(z);
  for (let k = 0; k < 40 && !cabe(m) && z > 0.2; k++) { z = Math.max(0.2, Math.min(z * 0.98, alvo(z, m))); m = medir(z); }
  return { z, cortada: !cabe(m) };
}
function ctpPreencher(folha, i, cap) {
  const cont = folha.querySelector('.ct-conteudo'), rod = folha.querySelector('.ct-rodape');
  cont.innerHTML = cap.aviso ? `<p class="ct-aviso">${IC('alerta')}${esc(cap.aviso)}</p>` : '';
  if (cap.ok) {
    const host = document.createElement('div'); host.className = 'ct-pagina-imp';
    const sh = host.attachShadow({ mode: 'open' }), st = document.createElement('style'), raiz = document.createElement('div');
    st.textContent = CTP_BASE_CSS + '\n' + cap.css; raiz.className = 'ctp-raiz';
    raiz.appendChild(document.importNode(cap.frag, true));
    sh.append(st, raiz); cont.appendChild(host);
    // página mais larga que a folha: reduz para caber (como "ajustar à página")
    Promise.all([...raiz.querySelectorAll('img')].map(im => im.decode().catch(() => {}))).then(() => requestAnimationFrame(() => {
      const aj = ctpAjustar(host, raiz);
      if (aj.cortada) folha.querySelector('.ct-rodape').insertAdjacentText('beforeend', ' A página da impressora é muito longa: o fim dela ficou de fora da folha.');
    }));
  }
  rod.innerHTML = `${cap.url ? `Capturada de <span class="mono">${esc(cap.url)}</span>` : 'Página da impressora não capturada'} em ${esc(new Date().toLocaleString('pt-BR'))}.
    ${cap.ok ? 'Conteúdo da própria impressora (sem os scripts dela); a moldura e os dados acima são da Central diag.' : ''}${cap.cortada ? ' Alguns arquivos da página ficaram de fora (limite de tamanho).' : ''}`;
}
// abre a prévia (folhas na ordem pedida), captura até 3 ao mesmo tempo e deixa imprimir
async function ctpImprimir(lista) {
  if (!lista.length) return;
  let box = document.getElementById('ctPrint'); if (box) box.remove();
  box = document.createElement('div'); box.id = 'ctPrint';
  box.innerHTML = `<div class="ct-barra noprint"><b>${lista.length === 1 ? 'Página da impressora' : `Páginas de ${lista.length} impressoras`}</b>
      <span class="muted" id="ctpProg"></span><span class="ct-barra-acoes"><button type="button" class="btn" id="ctpImp" disabled>${IC('impressora')}Imprimir / PDF</button>
      <button type="button" class="btn ghost" id="ctpFechar">Fechar</button></span></div>
    <div class="ct-folhas">${lista.map(ctpFolhaHtml).join('')}</div>`;
  document.body.appendChild(box); document.body.classList.add('vendo-ct');
  const fechar = () => { box.remove(); document.body.classList.remove('vendo-ct', 'imprimindo-ct'); window.removeEventListener('hashchange', fechar); };
  window.addEventListener('hashchange', fechar);
  $('#ctpFechar').onclick = fechar;
  $('#ctpImp').onclick = () => {
    document.body.classList.add('imprimindo-ct'); setPageFooter('Central diag – páginas de contadores das impressoras');
    const fim = () => { document.body.classList.remove('imprimindo-ct'); window.removeEventListener('afterprint', fim); };
    if (!(typeof APP !== 'undefined' && APP)) window.addEventListener('afterprint', fim); else setTimeout(fim, 3000);
    setTimeout(() => window.print(), 80);
  };
  const fila = lista.map((i, k) => [i, k]);
  let feitas = 0, falhas = 0;
  const prog = () => { const p = $('#ctpProg'); if (p) p.textContent = feitas < lista.length ? `Capturando ${feitas + 1} de ${lista.length}…` : falhas ? `${falhas} sem captura (veja o aviso na folha)` : 'Pronto'; };
  prog();
  await Promise.all(Array.from({ length: Math.min(3, fila.length) }, async () => {
    while (fila.length) {
      const [i, k] = fila.shift();
      const cap = await ctpCapturar(i).catch(e => ({ ok: false, aviso: 'Erro na captura: ' + e.message }));
      if (!document.body.contains(box)) return; // fechou no meio
      if (!cap.ok) falhas++;
      ctpPreencher(box.querySelector(`[data-ctp="${k}"]`), i, cap);
      feitas++; prog();
    }
  }));
  const b = $('#ctpImp'); if (b) b.disabled = false;
}
