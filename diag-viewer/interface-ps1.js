'use strict';
/*
  Interface de instaladores em PowerShell + WPF (ex.: OfficeInstaller.ps1): o XAML fica numa here-string
  ($x = @' <Window ...> '@) com cores em marcadores @Chave@, que vêm das tabelas de tema ($theme = @{ Chave = '#RRGGBB' },
  a 1ª clara e a 2ª escura). Aqui: achar o XAML, os textos e as cores, e aplicar as mudanças feitas na Central
  (textos dos atributos do XAML e cores das tabelas). O arquivo original não é alterado no servidor.
*/
const XAML_RE = /(\$\w+\s*=\s*@'\r?\n)(<Window[\s\S]*?)(\r?\n'@)/;
const ATTR_TEXTO = /\b(Text|Title|Content|ToolTip|Header)="([^"]*)"/g;
const COR_RE = /(\b[A-Za-z]\w*\s*=\s*')(#[0-9A-Fa-f]{6}(?:[0-9A-Fa-f]{2})?)(')/g;
const DESTAQUE_RE = /(\bAccent\s*=\s*)\$\(if \(\$accent\) \{ \$accent \} else \{ '(#[0-9A-Fa-f]{6})' \}\)/;

// tabelas de tema: blocos "$theme = @{ ... }" (ou qualquer "$x = @{" com cores), na ordem do arquivo
function blocosTema(txt) {
  const out = [], re = /\$\w+\s*=\s*@\{/g;
  for (let m; (m = re.exec(txt));) {
    let i = m.index + m[0].length, nivel = 1;
    while (i < txt.length && nivel) { if (txt[i] === '{') nivel++; else if (txt[i] === '}') nivel--; i++; }
    const corpo = txt.slice(m.index, i), cores = {};
    for (const c of corpo.matchAll(COR_RE)) cores[c[1].replace(/\s*=\s*'$/, '').trim()] = c[2];
    const dest = corpo.match(DESTAQUE_RE);
    if (dest) cores.Accent = dest[2];
    if (Object.keys(cores).length >= 5) out.push({ ini: m.index, fim: i, cores, destaqueWindows: !!dest });
  }
  return out;
}
const ehGlifo = v => /^(&#x[0-9A-Fa-f]+;)+$/.test(v) || /^\{/.test(v) || !v.trim();
// textos que o código põe nos campos ao rodar ($ui.Nome.Text = '...'), para a prévia não ficar vazia;
// variáveis do PC viram exemplos. E o título/subtítulo das páginas ($Pages = @{ PageX = @('Título', 'Sub') }).
const AMBIENTE = { COMPUTERNAME: 'PC-EXEMPLO', USERDOMAIN: 'EMPRESA', USERNAME: 'usuario' };
function exemplosDoCodigo(txt) {
  const ops = {};
  for (const m of txt.matchAll(/\$ui\.(\w+)\.(?:Text|Content)\s*=\s*([^\r\n]*)/g)) {
    const resto = m[2], lits = [];
    for (const l of resto.matchAll(/'((?:[^']|'')*)'|"((?:[^"`]|`.)*)"/g)) lits.push(l[1] != null ? l[1].replace(/''/g, "'") : l[2]);
    const env = resto.match(/^\$env:(\w+)\s*$/); if (env) lits.push('$env:' + env[1]);
    for (let v of lits) {
      v = v.replace(/\$env:(\w+)/g, (t, k) => AMBIENTE[k.toUpperCase()] || k).replace(/\$\(?[\w.:]+\)?/g, '…').replace(/`(.)/g, '$1').trim();
      if (!/[A-Za-zÀ-ÿ0-9]/.test(v)) continue; // só pontuação/separador (ex.: ', ' de um -join)
      (ops[m[1]] = ops[m[1]] || []).push(v.slice(0, 200));
    }
  }
  // várias opções: a mais curta costuma ser o estado normal ("Administrador", "64 bits é o recomendado...")
  const ex = Object.fromEntries(Object.entries(ops).map(([k, l]) => [k, l.sort((a, b) => a.length - b.length)[0]]));
  const paginas = {}, pg = txt.match(/\$Pages\s*=\s*@\{([\s\S]*?)\n\}/);
  if (pg) for (const m of pg[1].matchAll(/(\w+)\s*=\s*@\(\s*'([^']*)'\s*,\s*'([^']*)'\s*\)/g)) paginas[m[1]] = [m[2], m[3]];
  return { exemplos: ex, paginas };
}
function analisar(txt) {
  const x = txt.match(XAML_RE);
  if (!x) return null;
  const textos = [];
  for (const m of x[2].matchAll(ATTR_TEXTO)) if (!ehGlifo(m[2]) && !textos.includes(m[2])) textos.push(m[2]);
  const temas = blocosTema(txt);
  return { xaml: x[2], textos, ...exemplosDoCodigo(txt), temas: { claro: (temas[0] || {}).cores || {}, escuro: (temas[1] || {}).cores || {} }, destaqueWindows: !!(temas[0] && temas[0].destaqueWindows) };
}
const escXml = s => String(s).replace(/&(?!#x?[0-9A-Fa-f]+;|amp;|lt;|gt;|quot;|apos;)/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const okCor = c => /^#[0-9A-Fa-f]{6}([0-9A-Fa-f]{2})?$/.test(String(c || ''));
// p = { textos: {original: novo}, cores: {claro: {Chave: '#..'}, escuro: {...}}, destaqueFixo: bool }
function aplicar(txt, p) {
  if (!p) return txt;
  let out = txt;
  const x = out.match(XAML_RE);
  if (x && p.textos && Object.keys(p.textos).length) {
    const novoXaml = x[2].replace(ATTR_TEXTO, (todo, attr, v) => Object.prototype.hasOwnProperty.call(p.textos, v) ? `${attr}="${escXml(p.textos[v])}"` : todo);
    out = out.replace(XAML_RE, (t, a, _b, c) => a + novoXaml + c);
  }
  // cores: de trás para frente (as posições dos blocos não mudam enquanto troca)
  const temas = blocosTema(out), nomes = ['claro', 'escuro'];
  for (let k = Math.min(temas.length, 2) - 1; k >= 0; k--) {
    const tc = (p.cores || {})[nomes[k]] || {}, b = temas[k];
    let corpo = out.slice(b.ini, b.fim);
    corpo = corpo.replace(COR_RE, (todo, a, cor, z) => { const chave = a.replace(/\s*=\s*'$/, '').trim(); return okCor(tc[chave]) ? a + tc[chave] + z : todo; });
    corpo = corpo.replace(DESTAQUE_RE, (todo, a, padrao) => {
      const cor = okCor(tc.Accent) ? tc.Accent : padrao;
      return p.destaqueFixo ? `${a}'${cor}'` : todo.replace(padrao, cor); // fixo: ignora a cor de destaque do Windows
    });
    out = out.slice(0, b.ini) + corpo + out.slice(b.fim);
  }
  return out;
}
module.exports = { analisar, aplicar, okCor };
