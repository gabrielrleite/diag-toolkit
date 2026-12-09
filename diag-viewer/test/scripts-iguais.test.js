'use strict';
// node diag-viewer/test/scripts-iguais.test.js — os scripts de coleta existem em dois lugares: diag-scripts/ (uso avulso,
// pendrive) e diag-viewer/web/coleta/ (pacotes montados pela Central). Têm de ser idênticos: mude os dois juntos.
const assert = require('assert'), fs = require('fs'), path = require('path');
const A = path.join(__dirname, '..', '..', 'diag-scripts'), B = path.join(__dirname, '..', 'web', 'coleta');
const comuns = fs.readdirSync(A).filter(n => /\.(ps1|bat)$/i.test(n));
assert.ok(comuns.length >= 4, 'scripts não encontrados em diag-scripts/');
for (const n of comuns) {
  assert.ok(fs.existsSync(path.join(B, n)), `${n} está em diag-scripts/ mas não em web/coleta/`);
  assert.ok(fs.readFileSync(path.join(A, n)).equals(fs.readFileSync(path.join(B, n))), `${n} diferente entre diag-scripts/ e web/coleta/`);
}
console.log('scripts iguais:', comuns.join(', '));
