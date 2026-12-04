'use strict';
/*
  Prévia de janelas WPF (XAML) no navegador: converte o XAML do instalador em HTML aproximado — Grid (CSS grid),
  StackPanel/DockPanel/WrapPanel (flex), Border, TextBlock, Button, CheckBox, RadioButton, ProgressBar, Image,
  ScrollViewer — com estilos (Style/BasedOn/estilos implícitos) e as cores do tema (marcadores @Chave@).
  Não executa nada do .ps1. No Windows, usa as mesmas fontes e ícones (Segoe Fluent Icons / Segoe UI).
*/
const XP = {};
XP.cor = v => {
  v = String(v || '').trim();
  const m = v.match(/^#([0-9A-Fa-f]{8})$/); // WPF: #AARRGGBB
  if (m) { const h = m[1]; return `rgba(${parseInt(h.slice(2, 4), 16)},${parseInt(h.slice(4, 6), 16)},${parseInt(h.slice(6, 8), 16)},${(parseInt(h.slice(0, 2), 16) / 255).toFixed(3)})`; }
  if (/^#[0-9A-Fa-f]{3,6}$/.test(v) || /^[A-Za-z]+$/.test(v)) return v;
  return '';
};
// "a" | "h,v" | "l,t,r,b" (WPF) -> CSS "t r b l"
XP.espaco = v => {
  const p = String(v).split(/[ ,]+/).filter(Boolean).map(Number);
  if (p.some(isNaN) || !p.length) return '';
  const [l, t, r, b] = p.length === 1 ? [p[0], p[0], p[0], p[0]] : p.length === 2 ? [p[0], p[1], p[0], p[1]] : p;
  return `${t}px ${r}px ${b}px ${l}px`;
};
XP.raio = v => { const p = String(v).split(/[ ,]+/).filter(Boolean).map(Number); return p.some(isNaN) ? '' : p.map(x => x + 'px').join(' '); };
XP.trilha = v => { v = String(v || '*').trim(); if (/^auto$/i.test(v)) return 'auto'; const e = v.match(/^([\d.]*)\*$/); if (e) return `minmax(0, ${e[1] || 1}fr)`; return isNaN(+v) ? 'auto' : `${+v}px`; };
const PESO = { thin: 100, extralight: 200, light: 300, normal: 400, regular: 400, medium: 500, semibold: 600, bold: 700, extrabold: 800, black: 900 };
const ehGlifoTxt = t => /^[-\s]+$/.test(t) && /[-]/.test(t);

// estilos da janela: por x:Key e implícitos (por tipo)
function lerEstilos(doc) {
  const porChave = {}, porTipo = {};
  for (const st of doc.getElementsByTagName('Style')) {
    const chave = st.getAttribute('x:Key'), tipo = (st.getAttribute('TargetType') || '').replace(/^\{x:Type\s+|\}$/g, '');
    const setters = {};
    for (const s of st.children) {
      if (s.localName !== 'Setter') continue;
      if (s.getAttribute('Value') != null) setters[s.getAttribute('Property')] = s.getAttribute('Value');
      else if (s.getAttribute('Property') === 'Template') { const t = s.getElementsByTagName('ControlTemplate')[0]; if (t) setters.__tpl = t; }
    }
    const base = (st.getAttribute('BasedOn') || '').match(/StaticResource\s+([\w.]+)/);
    const e = { setters, base: base ? base[1] : '', tipo };
    if (chave) porChave[chave] = e; else if (tipo) porTipo[tipo] = e;
  }
  const resolver = (e, visto = new Set()) => { if (!e) return {}; if (!e.base || visto.has(e.base)) return { ...e.setters }; visto.add(e.base); return { ...resolver(porChave[e.base], visto), ...e.setters }; };
  return { estilo: (el) => {
    const k = (el.getAttribute('Style') || '').match(/StaticResource\s+([\w.]+)/);
    return { ...resolver(porTipo[el.localName]), ...(k ? resolver(porChave[k[1]]) : {}) };
  } };
}

// XAML (com @Chave@ já trocados) -> elemento HTML
XP.render = function (xaml, { cores = {}, editavel = () => null, imagem = () => '', exemplo = () => '' } = {}) {
  const src = xaml.replace(/@(\w+)@/g, (t, k) => cores[k] || t);
  const doc = new DOMParser().parseFromString(src, 'application/xml');
  if (doc.querySelector('parsererror')) throw new Error('XAML inválido');
  const win = doc.documentElement, E = lerEstilos(doc);
  const IGNORAR = new Set(['Window.Resources', 'WindowChrome.WindowChrome', 'Style', 'Storyboard', 'Trigger', 'Grid.RowDefinitions', 'Grid.ColumnDefinitions', 'ControlTemplate', 'BeginStoryboard', 'Setter',
    'Style.Triggers', 'Path', 'TranslateTransform', 'ScaleTransform', 'RenderTransform']);
  let CTX = null; // controle cujo template está sendo desenhado
  const val = v => {
    if (typeof v !== 'string' || !CTX) return v;
    const m = v.match(/^\{TemplateBinding\s+(\w+)\}$/) || v.match(/^\{Binding\s+(?:Path=)?(\w+),\s*RelativeSource=\{RelativeSource\s+(?:Mode=)?TemplatedParent\}\}$/);
    if (!m) return v;
    const c = CTX; CTX = c.outer; const r = prop(c.el, c.est, m[1]); CTX = c; return r;
  };
  const prop = (el, est, nome) => val(el.getAttribute(nome) ?? est[nome]);
  // template do controle: cópia com os gatilhos de "marcado" (IsChecked) e "desabilitado" já aplicados
  function prepararTemplate(tpl, ctrl, est) {
    const c = tpl.cloneNode(true), nomes = {}, proprio = {};
    for (const e of c.getElementsByTagName('*')) { const n = e.getAttribute('x:Name') || e.getAttribute('Name'); if (n) nomes[n] = e; }
    const estado = { IsChecked: String(prop(ctrl, est, 'IsChecked') || 'False'), IsEnabled: String(prop(ctrl, est, 'IsEnabled') || 'True') };
    for (const t of c.getElementsByTagName('Trigger')) {
      const pr = t.getAttribute('Property');
      if (!(pr in estado) || estado[pr] !== t.getAttribute('Value')) continue;
      for (const st of t.getElementsByTagName('Setter')) {
        if (st.getAttribute('Value') == null) continue;
        const nomeAlvo = st.getAttribute('TargetName');
        if (!nomeAlvo) proprio[st.getAttribute('Property')] = st.getAttribute('Value'); // sem alvo: vale para o próprio controle
        else if (nomes[nomeAlvo]) nomes[nomeAlvo].setAttribute(st.getAttribute('Property'), st.getAttribute('Value'));
      }
    }
    return { raiz: [...c.children].find(x => !x.localName.includes('.')), proprio };
  }
  function aplicarComuns(el, est, h, pai, soLayout) {
    const s = h.style, P = n => prop(el, est, n);
    const bg = soLayout ? '' : XP.cor(P('Background')); if (bg) s.background = bg;
    const fg = XP.cor(P('Foreground') || P('TextElement.Foreground') || P('TextBlock.Foreground')); if (fg) s.color = fg; // cor herdada pelo conteúdo
    if (P('FontSize')) s.fontSize = (+P('FontSize')) + 'px';
    if (P('FontWeight')) s.fontWeight = PESO[String(P('FontWeight')).toLowerCase()] || 400;
    if (P('FontFamily')) s.fontFamily = P('FontFamily') + ', system-ui, sans-serif';
    for (const [w, c] of [['Width', 'width'], ['Height', 'height'], ['MinWidth', 'minWidth'], ['MinHeight', 'minHeight'], ['MaxWidth', 'maxWidth'], ['MaxHeight', 'maxHeight']]) { const v = P(w); if (v && !isNaN(+v)) s[c] = (+v) + 'px'; }
    if (P('Margin')) s.margin = XP.espaco(P('Margin'));
    if (!soLayout) {
      if (P('Padding')) s.padding = XP.espaco(P('Padding'));
      const bb = XP.cor(P('BorderBrush')), bt = P('BorderThickness');
      if (bt && bb) { s.borderStyle = 'solid'; s.borderColor = bb; s.borderWidth = XP.espaco(bt); }
      if (P('CornerRadius')) s.borderRadius = XP.raio(P('CornerRadius'));
    }
    if (P('Opacity')) s.opacity = P('Opacity');
    if (P('IsEnabled') === 'False') s.opacity = .5;
    const vis = P('Visibility'); if (vis === 'Collapsed') s.display = 'none'; else if (vis === 'Hidden') s.visibility = 'hidden';
    if (P('ToolTip') && !/^\{/.test(P('ToolTip'))) h.title = P('ToolTip');
    // alinhamento (no pai grid/flex)
    const ha = P('HorizontalAlignment'), va = P('VerticalAlignment');
    const mapa = { Left: 'start', Right: 'end', Center: 'center', Stretch: 'stretch', Top: 'start', Bottom: 'end' };
    if (pai === 'grid') { if (ha) s.justifySelf = mapa[ha]; if (va) s.alignSelf = mapa[va]; }
    else if (pai === 'col') { if (ha) s.alignSelf = { Left: 'flex-start', Right: 'flex-end', Center: 'center', Stretch: 'stretch' }[ha]; }
    else if (pai === 'lin') { if (va) s.alignSelf = { Top: 'flex-start', Bottom: 'flex-end', Center: 'center', Stretch: 'stretch' }[va]; }
    // posição no Grid do pai
    const r = +(el.getAttribute('Grid.Row') || 0), c = +(el.getAttribute('Grid.Column') || 0), rs = +(el.getAttribute('Grid.RowSpan') || 1), cs = +(el.getAttribute('Grid.ColumnSpan') || 1);
    if (pai === 'grid') { s.gridRow = `${r + 1} / span ${rs}`; s.gridColumn = `${c + 1} / span ${cs}`; }
    if (s.width && pai === 'grid' && !ha) s.justifySelf = 'center';
  }
  function texto(t, el) {
    const sp = document.createElement('span');
    sp.textContent = t;
    if (ehGlifoTxt(t)) sp.className = 'xp-glifo';
    else { const k = editavel(t, el); if (k != null) { sp.className = 'xp-txt'; sp.dataset.orig = k; } }
    return sp;
  }
  function filhos(el) { return [...el.children].filter(c => !IGNORAR.has(c.localName) && !c.localName.includes('.')); }
  function no(el, pai) {
    const tipo = el.localName, est = E.estilo(el);
    // controle com ControlTemplate (Button, RadioButton, CheckBox...): desenha o template do estilo
    if (est.__tpl && /^(Button|ToggleButton|RadioButton|CheckBox|RepeatButton)$/.test(tipo)) {
      const { raiz: raizTpl, proprio } = prepararTemplate(est.__tpl, el, est);
      const est2 = { ...est, ...proprio };
      const w = document.createElement('div'); w.className = 'xp-ctl xp-' + tipo.toLowerCase(); w.style.display = 'grid';
      const salvo = CTX; CTX = { el, est: est2, outer: salvo };
      if (raizTpl) w.appendChild(no(raizTpl, 'grid'));
      CTX = salvo;
      // gatilhos do próprio controle (ex.: Foreground quando marcado) valem por cima do atributo
      const elEf = Object.keys(proprio).length ? (() => { const x = el.cloneNode(false); for (const k of Object.keys(proprio)) x.removeAttribute(k); return x; })() : el;
      aplicarComuns(elEf, est2, w, pai, true);
      return w;
    }
    if (tipo === 'ContentPresenter' && CTX) {
      const c = CTX, w = document.createElement('div'); w.className = 'xp-conteudo'; w.style.display = 'grid';
      aplicarComuns(el, {}, w, pai);
      CTX = c.outer;
      const conteudo = c.el.getAttribute('Content');
      if (conteudo != null && !/^\{/.test(conteudo)) w.appendChild(texto(conteudo, c.el));
      for (const f of filhos(c.el)) w.appendChild(no(f, 'grid'));
      CTX = c;
      return w;
    }
    let h = document.createElement('div');
    h.className = 'xp-' + tipo.toLowerCase();
    if (tipo === 'Grid' || tipo === 'Window' || tipo === 'UniformGrid') {
      h.style.display = 'grid';
      if (tipo === 'UniformGrid') { const n = +(el.getAttribute('Columns') || 2); h.style.gridTemplateColumns = `repeat(${n}, minmax(0,1fr))`; }
      else {
        const rd = [...el.children].find(c => c.localName === 'Grid.RowDefinitions'), cd = [...el.children].find(c => c.localName === 'Grid.ColumnDefinitions');
        h.style.gridTemplateRows = rd ? [...rd.children].map(d => XP.trilha(d.getAttribute('Height'))).join(' ') : 'minmax(0,1fr)';
        h.style.gridTemplateColumns = cd ? [...cd.children].map(d => XP.trilha(d.getAttribute('Width'))).join(' ') : 'minmax(0,1fr)';
      }
      for (const f of filhos(el)) h.appendChild(no(f, tipo === 'UniformGrid' ? 'uni' : 'grid'));
    } else if (tipo === 'StackPanel' || tipo === 'WrapPanel') {
      const hor = el.getAttribute('Orientation') === 'Horizontal' || tipo === 'WrapPanel';
      h.style.display = 'flex'; h.style.flexDirection = hor ? 'row' : 'column'; if (tipo === 'WrapPanel') h.style.flexWrap = 'wrap';
      if (hor) h.style.alignItems = 'flex-start';
      for (const f of filhos(el)) h.appendChild(no(f, hor ? 'lin' : 'col'));
    } else if (tipo === 'DockPanel') {
      const fs = filhos(el), vertical = fs.some(f => /Top|Bottom/.test(f.getAttribute('DockPanel.Dock') || ''));
      h.style.display = 'flex'; h.style.flexDirection = vertical ? 'column' : 'row';
      // WPF: cada item encaixado ocupa a borda do espaço que sobrou — no fim (Right/Bottom), o mais novo fica mais para dentro
      fs.forEach((f, i) => { const c = no(f, vertical ? 'col' : 'lin'), d = f.getAttribute('DockPanel.Dock') || 'Left';
        if (i === fs.length - 1 && el.getAttribute('LastChildFill') !== 'False') { c.style.flex = '1'; c.style.minHeight = '0'; c.style.minWidth = '0'; }
        else if (d === 'Right' || d === 'Bottom') c.style.order = 1000 - i;
        else c.style.order = -1000 + i;
        h.appendChild(c); });
    } else if (tipo === 'Border' || tipo === 'ScrollViewer' || tipo === 'Viewbox') {
      h.style.display = 'grid';
      if (tipo === 'ScrollViewer') h.style.overflow = 'auto';
      for (const f of filhos(el)) h.appendChild(no(f, 'grid'));
    } else if (tipo === 'TextBlock' || tipo === 'Label') {
      const runs = [...el.children].filter(c => c.localName === 'Run').map(c => c.getAttribute('Text') || c.textContent).join('');
      const t = String(prop(el, {}, 'Text') ?? el.getAttribute('Content') ?? (runs || el.textContent.trim()) ?? '');
      const nome = el.getAttribute('x:Name') || el.getAttribute('Name');
      if (!t && nome && exemplo(nome)) {
        // campo preenchido pelo instalador ao rodar: exemplo tirado do próprio código (não editável aqui)
        const sp = document.createElement('span'); sp.className = 'xp-exemplo'; sp.textContent = exemplo(nome); sp.title = 'Preenchido pelo instalador ao rodar (exemplo)'; h.appendChild(sp);
      } else h.appendChild(texto(t, el));
      const wrap = prop(el, est, 'TextWrapping'); h.style.whiteSpace = wrap === 'Wrap' || wrap === 'WrapWithOverflow' ? 'normal' : 'nowrap';
      if (prop(el, est, 'TextTrimming')) { h.style.overflow = 'hidden'; h.style.textOverflow = 'ellipsis'; }
      const ta = prop(el, est, 'TextAlignment'); if (ta) h.style.textAlign = ta.toLowerCase();
      if (ehGlifoTxt(t) && !prop(el, est, 'FontFamily')) h.style.fontFamily = 'Segoe Fluent Icons, Segoe MDL2 Assets';
    } else if (tipo === 'Button' || tipo === 'ToggleButton' || tipo === 'RepeatButton') {
      h = document.createElement('div'); h.className = 'xp-button';
      const c = el.getAttribute('Content');
      if (c != null && !/^\{/.test(c)) h.appendChild(texto(c, el));
      for (const f of filhos(el)) h.appendChild(no(f, 'lin'));
      if (!prop(el, est, 'Padding')) h.style.padding = '5px 12px';
      if (!prop(el, est, 'CornerRadius')) h.style.borderRadius = '4px';
    } else if (tipo === 'CheckBox' || tipo === 'RadioButton') {
      h.style.display = 'flex'; h.style.alignItems = 'center'; h.style.gap = '8px';
      const caixa = document.createElement('span'); caixa.className = tipo === 'CheckBox' ? 'xp-check' : 'xp-radio';
      if (el.getAttribute('IsChecked') === 'True') caixa.classList.add('on');
      h.appendChild(caixa);
      const c = el.getAttribute('Content'); if (c != null && !/^\{/.test(c)) h.appendChild(texto(c, el));
      for (const f of filhos(el)) h.appendChild(no(f, 'lin'));
    } else if (tipo === 'ProgressBar') {
      h.className = 'xp-progress'; const v = +(el.getAttribute('Value') || 0), mx = +(el.getAttribute('Maximum') || 100);
      const i = document.createElement('i'); i.style.width = Math.max(0, Math.min(100, v / mx * 100)) + '%'; h.appendChild(i);
    } else if (tipo === 'Image') {
      const s = el.getAttribute('Source') || '', url = /^\{/.test(s) ? '' : imagem(s);
      if (url) { h = document.createElement('img'); h.src = url; h.alt = ''; } else h.className = 'xp-imagem';
    } else if (tipo === 'Ellipse' || tipo === 'Rectangle') {
      const f = XP.cor(el.getAttribute('Fill')); if (f) h.style.background = f; if (tipo === 'Ellipse') h.style.borderRadius = '50%';
    } else if (tipo === 'ContentPresenter' || tipo === 'Track' || tipo === 'Thumb') {
      return document.createComment(tipo);
    } else {
      for (const f of filhos(el)) h.appendChild(no(f, 'grid'));
    }
    aplicarComuns(el, est, h, pai);
    return h;
  }
  const raiz = no(win, '');
  raiz.classList.add('xp-janela');
  const w = +(win.getAttribute('Width') || 1000), hh = +(win.getAttribute('Height') || 680);
  raiz.style.width = w + 'px'; raiz.style.height = hh + 'px'; raiz.style.overflow = 'hidden';
  return { el: raiz, largura: w, altura: hh, titulo: win.getAttribute('Title') || '' };
};
