'use strict';
// Conferência das assinaturas dos laudos (rotas/assinatura.js): integridade, assinatura e cadeia do certificado.
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto');
const test = require('node:test');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'diag-assin-'));
const { verificarPdf, conferirCadeia } = require('../rotas/assinatura.js');
const F = n => fs.readFileSync(path.join(__dirname, 'fixtures', 'assinatura', n));
const raiz = new crypto.X509Certificate(F('raiz.crt'));
const certsDo = pdf => { // certificados que vieram no PDF (para conferir a cadeia com a raiz de teste)
  const s = pdf.toString('latin1'), m = /\/Contents\s*<([0-9a-f]+)>/i.exec(s);
  const der = Buffer.from(m[1].replace(/(00)+$/, ''), 'hex').toString('latin1');
  return [...der.matchAll(/\x30\x82[\s\S]{2}\x30\x82/g)].map(x => { try { const n = (der.charCodeAt(x.index + 2) << 8) + der.charCodeAt(x.index + 3) + 4; return new crypto.X509Certificate(Buffer.from(der.slice(x.index, x.index + n), 'latin1')); } catch { return null; } }).filter(Boolean);
};

test('PDF assinado: íntegro, assinatura confere, nome e CPF mascarado', () => {
  const [r] = verificarPdf(F('assinado-cadeia.pdf'));
  assert.deepStrictEqual([r.integra, r.assinaturaOk, r.cobreArquivo, r.nome, r.cpf, r.autoassinado], [true, true, true, 'Fulano', '***.456.789-**', false]);
  assert.strictEqual(r.cadeia, 'nao-conferida'); // sem raízes em DATA/assinatura-raizes
});

test('PDF alterado depois de assinado: integridade falha', () => {
  const b = Buffer.from(F('assinado-cadeia.pdf')); b[20] = b[20] === 0x41 ? 0x42 : 0x41;
  assert.strictEqual(verificarPdf(b)[0].integra, false);
});

test('certificado autoassinado é marcado (o servidor recusa)', () => {
  const [r] = verificarPdf(F('assinado-auto.pdf'));
  assert.deepStrictEqual([r.integra, r.assinaturaOk, r.autoassinado], [true, true, true]);
});

test('cadeia: chega à raiz cadastrada só com a AC que veio no PDF', () => {
  const comAc = certsDo(F('assinado-cadeia.pdf')), semAc = certsDo(F('assinado-sem-ac.pdf'));
  const folha = l => l.find(c => /Fulano/.test(c.subject));
  assert.deepStrictEqual(conferirCadeia(folha(comAc), comAc, [raiz]), { cadeia: 'confiavel', raiz: 'Raiz Teste', autoassinado: false });
  assert.strictEqual(conferirCadeia(folha(semAc), semAc, [raiz]).cadeia, 'nao-confiavel');
  const auto = certsDo(F('assinado-auto.pdf'));
  assert.deepStrictEqual(conferirCadeia(auto[0], auto, [raiz]), { cadeia: 'nao-confiavel', raiz: '', autoassinado: true });
});

test('raízes em DATA/assinatura-raizes passam a valer na verificação do PDF', () => {
  const dir = path.join(process.env.DATA_DIR, 'assinatura-raizes');
  fs.mkdirSync(dir, { recursive: true }); fs.copyFileSync(path.join(__dirname, 'fixtures', 'assinatura', 'raiz.crt'), path.join(dir, 'raiz.crt'));
  assert.deepStrictEqual([verificarPdf(F('assinado-cadeia.pdf'))[0].cadeia, verificarPdf(F('assinado-sem-ac.pdf'))[0].cadeia], ['confiavel', 'nao-confiavel']);
});
