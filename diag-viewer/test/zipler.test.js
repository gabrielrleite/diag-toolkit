'use strict';
// node diag-viewer/test/zipler.test.js — leitura de .zip e trechos editáveis de .bat (zipler.js)
const assert = require('assert'), zlib = require('zlib');
const { lerZip, limparNome, trechosBat, trocarTrecho } = require('../zipler.js');
// zip mínimo (deflate) para o teste
function zip(arquivos) {
  const loc = [], cen = []; let off = 0;
  for (const [nome, txt] of arquivos) {
    const n = Buffer.from(nome), d = Buffer.from(txt), c = zlib.deflateRawSync(d);
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(8, 8); lh.writeUInt32LE(c.length, 18); lh.writeUInt32LE(d.length, 22); lh.writeUInt16LE(n.length, 26);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(0x0800, 8); ch.writeUInt16LE(8, 10); ch.writeUInt32LE(c.length, 20); ch.writeUInt32LE(d.length, 24); ch.writeUInt16LE(n.length, 28); ch.writeUInt32LE(off, 42);
    loc.push(lh, n, c); cen.push(ch, n); off += 30 + n.length + c.length;
  }
  const cd = Buffer.concat(cen), fim = Buffer.alloc(22);
  fim.writeUInt32LE(0x06054b50, 0); fim.writeUInt16LE(arquivos.length, 8); fim.writeUInt16LE(arquivos.length, 10); fim.writeUInt32LE(cd.length, 12); fim.writeUInt32LE(off, 16);
  return Buffer.concat([...loc, cd, fim]);
}
const a = lerZip(zip([['Install.bat', 'x'], ['pasta/setup.txt', 'conteudo']]));
assert.deepStrictEqual(a.map(x => [x.nome, x.dados.toString()]), [['Install.bat', 'x'], ['pasta/setup.txt', 'conteudo']]);
assert.throws(() => lerZip(zip([['../fora.txt', 'x']])), /nome inválido/);
assert.throws(() => lerZip(Buffer.from('não é zip')), /não é um arquivo .zip/);
assert.throws(() => lerZip(zip([['grande.txt', 'a'.repeat(5000)]]), { maxTotal: 1000 }), /grande demais/);
for (const [n, ok] of [['a/b.txt', 'a/b.txt'], ['a\\b.txt', 'a/b.txt'], ['../x', ''], ['C:/x', ''], ['/x', ''], ['a/./b', 'a/b']]) assert.strictEqual(limparNome(n), ok, n);
// trechos
const bat = '@echo off\r\nif "%~1"=="ativar" goto ativador\r\nexit /b\r\n\r\n:ativador\r\nPREENCHER\r\ngoto end\r\n\r\n:end\r\necho fim\r\npause\r\n';
assert.deepStrictEqual(trechosBat(bat).map(t => [t.rotulo, t.texto]), [['ativador', 'PREENCHER'], ['end', 'echo fim\npause']]);
const novo = trocarTrecho(bat, 'ATIVADOR', 'linha 1\nlinha 2');
assert.strictEqual(novo, '@echo off\r\nif "%~1"=="ativar" goto ativador\r\nexit /b\r\n\r\n:ativador\r\nlinha 1\r\nlinha 2\r\ngoto end\r\n\r\n:end\r\necho fim\r\npause\r\n');
assert.strictEqual(trocarTrecho(bat, 'naoexiste', 'x'), null);
assert.ok(!trechosBat(':: comentario\r\n').length); // "::" é comentário, não rótulo
console.log('zipler: ok');
