'use strict';
// node diag-viewer/test/web-scripts.test.js — os scripts da interface (web/*.js) são carregados um a um pelo index.html e
// dividem o mesmo espaço global. Confere:
//  - todo script do index.html existe, e todo web/*.js da interface está no index.html (sw.js e scripts avulsos à parte);
//  - o service worker (sw.js) guarda os mesmos scripts, para a página abrir offline;
//  - nenhum nome global (function/const/let/class no início da linha) é declarado em dois arquivos: o navegador
//    recusaria o segundo arquivo inteiro ("already been declared") e a tela correspondente pararia.
const assert = require('assert'), fs = require('fs'), path = require('path');
const WEB = path.join(__dirname, '..', 'web');
const html = fs.readFileSync(path.join(WEB, 'index.html'), 'utf8');
const sw = fs.readFileSync(path.join(WEB, 'sw.js'), 'utf8');
const doIndex = [...html.matchAll(/<script src="([^"]+\.js)"><\/script>/g)].map(m => m[1]).filter(s => !/^(vendor|lib)\//.test(s));
const AVULSOS = new Set(['sw.js']); // o service worker não é carregado pela página
const naPasta = fs.readdirSync(WEB).filter(n => n.endsWith('.js') && !AVULSOS.has(n));

for (const s of doIndex) assert.ok(fs.existsSync(path.join(WEB, s)), `index.html carrega ${s}, que não existe`);
for (const n of naPasta) assert.ok(doIndex.includes(n), `web/${n} não é carregado pelo index.html`);
assert.strictEqual(new Set(doIndex).size, doIndex.length, 'script repetido no index.html');

const base = (sw.match(/const BASE = \[([\s\S]*?)\];/) || [])[1] || '';
const noSw = [...base.matchAll(/'([^']+\.js)'/g)].map(m => m[1]);
for (const s of doIndex) assert.ok(noSw.includes(s), `sw.js não guarda ${s} (a página não abriria offline)`);
for (const s of noSw) assert.ok(fs.existsSync(path.join(WEB, s)), `sw.js guarda ${s}, que não existe (a instalação do service worker falharia)`);

const dono = new Map();
for (const f of doIndex) {
  for (const m of fs.readFileSync(path.join(WEB, f), 'utf8').matchAll(/^(?:async\s+)?(?:function\*?|const|let|class)\s+([A-Za-z_$][\w$]*)/gm)) {
    const n = m[1];
    assert.ok(!dono.has(n) || dono.get(n) === f, `"${n}" declarado em ${dono.get(n)} e em ${f}`);
    dono.set(n, f);
  }
}
console.log(`web: ${doIndex.length} scripts, ${dono.size} nomes globais, sw.js em dia`);
