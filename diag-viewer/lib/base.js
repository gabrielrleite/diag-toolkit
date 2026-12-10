/*
  Base comum do servidor: o que quase todo módulo usa.
  - Constantes do ambiente: PORT, DATA (DATA_DIR), WEB, UPLOAD_TOKEN, READ_TOKEN, OCR_URL e as pastas de dados
    (DIR = coletas, LDIR = laudos, RDIR = recebimentos) com os formatos de id (ID_RE, LID_RE, RID_RE, AID_RE).
  - HTTP: cabeçalhos de segurança (SEC), tipos de arquivo (MIME), json(), readJsonBody(), lerCorpo(), ipOf(),
    tokenOf(), hdr(), safeEq(), baseUrl().
  - Gravação segura: withLock() (uma operação por vez em cada chave) e writeJsonAtomic() (grava num .tmp
    próprio e renomeia, para o arquivo nunca ficar pela metade; gravações do mesmo arquivo vão em fila).
  - Auditoria: audit() acrescenta uma linha em DATA/audit.log com o usuário do pedido (quem, AsyncLocalStorage);
    rotacionarAuditoria() manda os meses anteriores para o arquivo (arquivo.js, DATA/arquivo/).
  - Texto: txt() (limita e limpa), normRec() (sem acento, minúsculo), chaveSelbRec() (compara SELBs).
  - criarZip(): monta um .zip em memória (pacotes de scripts, exportações).
*/
'use strict';
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');

const PORT = +process.env.PORT || 8080;
const DATA = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const WEB = path.join(__dirname, '..', 'web');
const UPLOAD_TOKEN = process.env.UPLOAD_TOKEN || '';
const READ_TOKEN = process.env.READ_TOKEN || '';
const OCR_URL = (process.env.OCR_URL || '').replace(/\/$/, ''); // serviço diag-ocr (ex.: http://ocr:8000)
const DIR = path.join(DATA, 'coletas');
const ID_RE = /^\d{8}T\d{6}Z-[0-9a-f]{6}$/;
const AID_RE = /^[0-9a-f]{12}$/;
const ANX_TYPES = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif', 'application/pdf': '.pdf' };

fs.mkdirSync(DIR, { recursive: true });

const SEC = {
  // wasm-unsafe-eval: o OCR (Tesseract) roda em WebAssembly no navegador
  'Content-Security-Policy': "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' blob: data:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'", // frame-ancestors: a Central não abre dentro de outro site (clickjacking)
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY', // o mesmo para navegadores antigos
  'Referrer-Policy': 'no-referrer',
};
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json; charset=utf-8', '.woff2': 'font/woff2', '.png': 'image/png', '.ico': 'image/x-icon', '.md': 'text/plain; charset=utf-8',
  '.ps1': 'application/octet-stream', '.bat': 'application/octet-stream', '.txt': 'text/plain; charset=utf-8', '.zip': 'application/zip',
};

function json(res, code, obj) {
  res.writeHead(code, { ...SEC, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}
const ipOf = req => (req.socket.remoteAddress || '').replace(/^::ffff:/, '');
function safeEq(a, b) {
  const A = Buffer.from(String(a)), B = Buffer.from(String(b));
  return A.length === B.length && crypto.timingSafeEqual(A, B);
}
const tokenOf = (req, url) => req.headers['x-token'] || url.searchParams.get('token') || '';
function hdr(req, name, max = 200) {
  let v = req.headers[name] || '';
  try { v = decodeURIComponent(v); } catch { /* mantem bruto */ }
  return v.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, max);
}
// quem fez: o usuário da sessão do pedido (AsyncLocalStorage) entra em cada linha da auditoria
const { AsyncLocalStorage } = require('async_hooks');
const quem = new AsyncLocalStorage();
const AUDIT_FILE = path.join(DATA, 'audit.log');
async function audit(ev) {
  const u = quem.getStore();
  const line = JSON.stringify({ quando: new Date().toISOString(), ...(u && u.login ? { usuario: u.login } : {}), ...ev }) + '\n';
  await withLock('audit', () => fsp.appendFile(AUDIT_FILE, line)).catch(e => console.error('audit:', e.message));
}
// ---- arquivo: o que passa do prazo vai para DATA_DIR/arquivo/<tipo>/<tipo>-AAAA-MM.jsonl.gz (não é apagado)
const arquivo = require('../arquivo');
const ARQ = arquivo.criar(DATA, (k, fn) => withLock(k, fn));
const arquivar = (tipo, lista, data) => lista && lista.length ? ARQ.itens(tipo, lista, data).catch(e => console.error('arquivo ' + tipo + ':', e.message)) : null;
// auditoria: audit.log fica só com o mês corrente; os meses anteriores vão para o arquivo
async function rotacionarAuditoria() {
  await withLock('audit', async () => {
    const t = await fsp.readFile(AUDIT_FILE, 'utf8').catch(() => '');
    if (!t) return;
    const mesAtual = new Date().toISOString().slice(0, 7), fica = [], por = new Map();
    for (const l of t.split('\n')) {
      if (!l) continue;
      const m = (l.match(/"quando":\s*"(\d{4}-\d{2})/) || [])[1];
      if (m && m < mesAtual) por.set(m, (por.get(m) || '') + l + '\n'); else fica.push(l);
    }
    if (!por.size) return;
    for (const [m, txt2] of por) await ARQ.linhasTexto('auditoria', m, txt2);
    const tmp = AUDIT_FILE + '.tmp';
    await fsp.writeFile(tmp, fica.length ? fica.join('\n') + '\n' : '');
    await fsp.rename(tmp, AUDIT_FILE);
    console.log('auditoria: meses arquivados:', [...por.keys()].join(', '));
  });
}

// ------------------------------------------------------------------ anexos (coletas e laudos)
// "dono" do anexo: uma coleta ou um laudo
const LDIR = path.join(DATA, 'laudos');
const LID_RE = /^\d{4}-\d{4}$/;
const RDIR = path.join(DATA, 'recebimentos');
const RID_RE = /^\d{8}-[0-9a-f]{6}$/;
// Grava em um temporário próprio de cada gravação e troca pelo arquivo (rename é atômico). As gravações do mesmo
// arquivo entram numa fila, na ordem em que foram pedidas: duas ao mesmo tempo (ex.: logins simultâneos gravando
// sessoes.json) não disputam o mesmo .tmp — antes uma delas dava erro 500 e o conteúdo podia sair misturado.
// O conteúdo é tirado na hora da chamada (o objeto pode mudar enquanto espera a vez).
const filaGravacao = new Map();
function writeJsonAtomic(file, data) {
  const texto = JSON.stringify(data, null, 2);
  const vez = (filaGravacao.get(file) || Promise.resolve()).catch(() => {}).then(async () => {
    const tmp = `${file}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    try { await fsp.writeFile(tmp, texto); await fsp.rename(tmp, file); } catch (e) { await fsp.rm(tmp, { force: true }).catch(() => {}); throw e; }
  });
  filaGravacao.set(file, vez);
  vez.catch(() => {}).then(() => { if (filaGravacao.get(file) === vez) filaGravacao.delete(file); });
  return vez;
}
// serializa alteracoes concorrentes no mesmo recurso
const locks = new Map();
function withLock(key, fn) {
  const p = (locks.get(key) || Promise.resolve()).then(fn, fn);
  locks.set(key, p.catch(() => {}));
  return p;
}

async function readJsonBody(req, max = 65536) {
  let size = 0; const chunks = [];
  for await (const c of req) { size += c.length; if (size > max) throw new Error('grande'); chunks.push(c); }
  const v = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
  // só objeto (ou lista): null, número ou texto soltos são recusados como "Dados inválidos" (antes davam erro 500)
  if (!v || typeof v !== 'object') throw new Error('corpo não é um objeto JSON');
  return v;
}
const txt = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').slice(0, max);
const normRec = t => String(t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();
const chaveSelbRec = t => normRec(t).replace(/ /g, '');
async function lerCorpo(req, max) {
  const chunks = []; let n = 0;
  for await (const c of req) { n += c.length; if (n > max) throw new Error('LIMITE'); chunks.push(c); }
  return Buffer.concat(chunks);
}

// ------------------------------------------------------------------ coleta pelo site
// pacote .zip do script (com diag-servidor.cfg preenchido)
const zlib = require('zlib');
const CRC_TAB = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(buf) { let c = 0xffffffff; for (const b of buf) c = CRC_TAB[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function criarZip(arquivos) {
  const d = new Date();
  const dosTime = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  const dosDate = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  const locais = [], central = []; let off = 0;
  for (const f of arquivos) {
    const nome = Buffer.from(f.nome, 'utf8'), dados = zlib.deflateRawSync(f.dados), crc = crc32(f.dados);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0800, 6); lh.writeUInt16LE(8, 8);
    lh.writeUInt16LE(dosTime, 10); lh.writeUInt16LE(dosDate, 12); lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(dados.length, 18); lh.writeUInt32LE(f.dados.length, 22); lh.writeUInt16LE(nome.length, 26);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x0800, 8); ch.writeUInt16LE(8, 10);
    ch.writeUInt16LE(dosTime, 12); ch.writeUInt16LE(dosDate, 14); ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(dados.length, 20); ch.writeUInt32LE(f.dados.length, 24); ch.writeUInt16LE(nome.length, 28); ch.writeUInt32LE(off, 42);
    locais.push(lh, nome, dados); central.push(ch, nome);
    off += 30 + nome.length + dados.length;
  }
  const cd = Buffer.concat(central), fim = Buffer.alloc(22);
  fim.writeUInt32LE(0x06054b50, 0); fim.writeUInt16LE(arquivos.length, 8); fim.writeUInt16LE(arquivos.length, 10);
  fim.writeUInt32LE(cd.length, 12); fim.writeUInt32LE(off, 16);
  return Buffer.concat([...locais, cd, fim]);
}
const baseUrl = req => `${req.headers['x-forwarded-proto'] || 'http'}://${req.headers['x-forwarded-host'] || req.headers.host}`;

Object.assign(module.exports, {
  AID_RE, ANX_TYPES, ARQ, AUDIT_FILE, DATA, DIR, ID_RE, LDIR, LID_RE, MIME, OCR_URL, PORT, RDIR, READ_TOKEN, RID_RE, SEC,
  UPLOAD_TOKEN, WEB, arquivar, arquivo, audit, baseUrl, chaveSelbRec, criarZip, hdr, ipOf, json, lerCorpo, normRec, quem,
  readJsonBody, rotacionarAuditoria, safeEq, tokenOf, txt, withLock, writeJsonAtomic,
});
