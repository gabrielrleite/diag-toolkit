'use strict';
// node diag-viewer/test/arquivo.test.js — arquivamento do que passa do prazo (arquivo.js)
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path');
const { criar, csvDe } = require('../arquivo.js');
(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arq-'));
  const A = criar(dir, (k, fn) => fn());
  // registros agrupados pelo mês da própria data; envios emendados no mesmo arquivo
  await A.itens('alertas', [{ quando: '2026-01-05T10:00:00Z', texto: 'a' }, { quando: '2026-02-01T00:00:00Z', texto: 'b' }], x => x.quando);
  await A.itens('alertas', [{ quando: '2026-01-20T10:00:00Z', texto: 'c' }], x => x.quando);
  assert.deepStrictEqual((await A.registros('alertas', '2026-01')).map(r => r.texto), ['a', 'c']);
  assert.deepStrictEqual((await A.registros('alertas', '2026-02')).map(r => r.texto), ['b']);
  // arquivo de histórico inteiro: vai para o arquivo e sai do lugar
  const orig = path.join(dir, 'ping-2026-03-01.jsonl');
  fs.writeFileSync(orig, '{"t":"2026-03-01","on":1}\n');
  assert.ok(await A.arquivoInteiro('ping', '2026-03', orig));
  assert.ok(!fs.existsSync(orig));
  assert.strictEqual((await A.registros('ping', '2026-03'))[0].on, 1);
  // lista e nomes seguros
  assert.deepStrictEqual((await A.lista()).map(a => a.nome).sort(), ['alertas-2026-01.jsonl.gz', 'alertas-2026-02.jsonl.gz', 'ping-2026-03.jsonl.gz']);
  assert.strictEqual(await A.arquivo('alertas', '../../x'), null);
  assert.strictEqual(await A.arquivo('nada', 'nada-2026-01.jsonl.gz'), null);
  assert.strictEqual(await A.arquivo('ping', 'alertas-2026-01.jsonl.gz'), null);
  // CSV: colunas das chaves, ; e aspas, fórmula neutralizada
  const c = csvDe([{ a: 1, b: 'x;y' }, { a: '=SOMA(1)', c: { z: 1 } }]);
  assert.strictEqual(c, '﻿a;b;c\r\n1;"x;y";\r\n\'=SOMA(1);;{""z"":1}\r\n'.replace('{""z"":1}', '"{""z"":1}"'));
  fs.rmSync(dir, { recursive: true, force: true });
  console.log('arquivo: ok');
})().catch(e => { console.error(e); process.exit(1); });
