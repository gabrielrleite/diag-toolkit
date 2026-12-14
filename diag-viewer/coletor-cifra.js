'use strict';
/*
  Envelope cifrado entre o coletor da unidade (coletor-impressoras.ps1, no PC da unidade) e a Central. O mesmo
  formato vai direto (POST /coletor/:id) ou pela caixa postal (ntfy): quem transporta só vê texto ilegível.
    texto -> gzip -> AES-256-CBC (iv aleatório) ; HMAC-SHA256 em "cd1|id|iv|dados" (cifra e depois autentica)
    envelope = "cd1.<id>.<iv base64>.<dados base64>.<hmac base64>"
  As duas chaves saem da chave da unidade (32 bytes, só a Central e o pacote daquele coletor têm):
    cifra = HMAC-SHA256(chave, "cifra"), autenticação = HMAC-SHA256(chave, "autentica").
  Dentro: JSON com t (quando) e n (aleatório): quem recebe recusa repetidos e muito antigos.
  O coletor (PowerShell 5.1, .NET Framework) faz exatamente o mesmo; test/coletor.test.js confere os dois lados.
*/
const crypto = require('crypto');
const zlib = require('zlib');

const subchaves = chave => ({
  cifra: crypto.createHmac('sha256', chave).update('cifra').digest(),
  auth: crypto.createHmac('sha256', chave).update('autentica').digest(),
});
const ID_RE = /^[0-9a-f]{10}$/;

function fechar(id, chaveB64, obj) {
  const { cifra, auth } = subchaves(Buffer.from(chaveB64, 'base64'));
  const iv = crypto.randomBytes(16);
  const c = crypto.createCipheriv('aes-256-cbc', cifra, iv);
  const dados = Buffer.concat([c.update(zlib.gzipSync(Buffer.from(JSON.stringify(obj), 'utf8'))), c.final()]);
  const ivB = iv.toString('base64'), dB = dados.toString('base64');
  const mac = crypto.createHmac('sha256', auth).update(`cd1|${id}|${ivB}|${dB}`).digest('base64');
  return `cd1.${id}.${ivB}.${dB}.${mac}`;
}
// id do envelope (para achar a chave da unidade antes de abrir)
function idDe(env) { const p = String(env || '').trim().split('.'); return p.length === 5 && p[0] === 'cd1' && ID_RE.test(p[1]) ? p[1] : ''; }
function abrir(env, chaveB64) {
  const p = String(env || '').trim().split('.');
  if (p.length !== 5 || p[0] !== 'cd1' || !ID_RE.test(p[1])) throw new Error('envelope inválido');
  const [, id, ivB, dB, macB] = p;
  const { cifra, auth } = subchaves(Buffer.from(chaveB64, 'base64'));
  const esperado = crypto.createHmac('sha256', auth).update(`cd1|${id}|${ivB}|${dB}`).digest();
  const mac = Buffer.from(macB, 'base64');
  if (mac.length !== esperado.length || !crypto.timingSafeEqual(mac, esperado)) throw new Error('assinatura do envelope não confere (chave errada ou dados alterados)');
  const iv = Buffer.from(ivB, 'base64');
  if (iv.length !== 16) throw new Error('envelope inválido');
  const d = crypto.createDecipheriv('aes-256-cbc', cifra, iv);
  const txt = zlib.gunzipSync(Buffer.concat([d.update(Buffer.from(dB, 'base64')), d.final()]), { maxOutputLength: 8 * 1048576 }).toString('utf8');
  return { id, dados: JSON.parse(txt) };
}

module.exports = { fechar, abrir, idDe, ID_RE };
