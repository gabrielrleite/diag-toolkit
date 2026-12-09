'use strict';
/*
  Coletas enviadas pelos PCs (scripts de diagnóstico e de remoção) e anexos.
  - POST /api/coletas: recebe o .zip (token de envio UPLOAD_TOKEN, sem login), confere tamanho e SHA-256 e grava
    DATA/coletas/<id>.zip + <id>.json. listMeta() lista as coletas.
  - Anexos (fotos e PDFs) de coletas, laudos e folhas de recebimento: owner() diz onde ficam,
    anexoRoute() trata GET/POST/PUT/DELETE de /api/<dono>/:id/anexos[/:aid].
*/
const fs = require('fs');
const fsp = require('fs').promises;
const path = require('path');
const crypto = require('crypto');
const pipeline = require('stream/promises').pipeline;
const Transform = require('stream').Transform;
const {
  AID_RE, ANX_TYPES, DIR, ID_RE, LDIR, LID_RE, RDIR, RID_RE, SEC, UPLOAD_TOKEN, audit, hdr, ipOf, json, readJsonBody, safeEq,
  tokenOf, withLock, writeJsonAtomic,
} = require('../lib/base');
const config = require('../lib/config'); // valores que mudam, lidos na hora: ANX_MAX, MAX_BYTES
const { canRead } = require('../lib/acesso');

async function listMeta() {
  const names = (await fsp.readdir(DIR)).filter(n => n.endsWith('.json') && ID_RE.test(n.slice(0, -5)));
  const out = [];
  for (const n of names) {
    try {
      const m = JSON.parse(await fsp.readFile(path.join(DIR, n), 'utf8'));
      m.anexos = (await readAnx(owner('coleta', m.id))).length;
      out.push(m);
    } catch { /* ignora corrompido */ }
  }
  return out.sort((a, b) => String(b.recebidoEm).localeCompare(String(a.recebidoEm)));
}

// ------------------------------------------------------------------ upload
async function upload(req, res, url) {
  const ip = ipOf(req);
  const reject = async (code, erro, extra = {}) => {
    req.resume();
    await audit({ acao: 'envio_recusado', motivo: erro, ip, ...extra });
    json(res, code, { erro });
  };
  if (!UPLOAD_TOKEN) return reject(503, 'Envio desativado no servidor (UPLOAD_TOKEN não definido).');
  const tokEnvio = tokenOf(req, url);
  if (!safeEq(tokEnvio, UPLOAD_TOKEN)) return reject(401, 'Token de envio inválido.');
  if (+req.headers['content-length'] > config.MAX_BYTES) return reject(413, `Arquivo maior que o limite de ${config.MAX_BYTES / 1048576} MB.`);

  const meta = {
    arquivo: path.basename(hdr(req, 'x-arquivo', 160)).replace(/[^\w.\-]/g, '_') || 'coleta.zip',
    computador: hdr(req, 'x-computador', 64),
    patrimonio: hdr(req, 'x-patrimonio', 64),
    usuario: hdr(req, 'x-usuario', 128),
    tipo: hdr(req, 'x-tipo', 20) === 'diagnostico' ? 'diagnostico' : 'remocao',
    shaInformado: hdr(req, 'x-sha256', 64).toUpperCase(),
  };
  const id = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z') + '-' + crypto.randomBytes(3).toString('hex');
  const tmp = path.join(DIR, id + '.part');
  const hash = crypto.createHash('sha256');
  let size = 0, head = Buffer.alloc(0);
  const meter = new Transform({
    transform(chunk, _enc, cb) {
      size += chunk.length;
      if (size > config.MAX_BYTES) return cb(new Error('LIMITE'));
      if (head.length < 4) head = Buffer.concat([head, chunk.subarray(0, 4 - head.length)]);
      hash.update(chunk);
      cb(null, chunk);
    },
  });
  try {
    await pipeline(req, meter, fs.createWriteStream(tmp));
  } catch (e) {
    await fsp.rm(tmp, { force: true });
    if (e.message === 'LIMITE') return reject(413, `Arquivo maior que o limite de ${config.MAX_BYTES / 1048576} MB.`, meta);
    await audit({ acao: 'envio_interrompido', ip, erro: e.message, ...meta });
    if (!res.headersSent) json(res, 400, { erro: 'Envio interrompido.' });
    return;
  }

  const sha = hash.digest('hex').toUpperCase();
  if (size === 0 || !head.equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))) {
    await fsp.rm(tmp, { force: true });
    return reject(400, 'O conteúdo recebido não é um .zip.', meta);
  }
  if (meta.shaInformado && meta.shaInformado !== sha) {
    await fsp.rm(tmp, { force: true });
    return reject(422, 'SHA256 recebido não confere com o informado. Arquivo corrompido no envio; tente de novo.', { ...meta, shaRecebido: sha });
  }

  const dup = (await listMeta()).find(m => m.sha256 === sha);
  if (dup) {
    await fsp.rm(tmp, { force: true });
    await audit({ acao: 'envio_duplicado', id: dup.id, ip, sha256: sha });
    return json(res, 200, { ok: true, duplicado: true, id: dup.id, sha256: sha, recebidoEm: dup.recebidoEm });
  }

  const final = {
    id, ...meta, sha256: sha, tamanho: size,
    hashConferido: !!meta.shaInformado,
    recebidoEm: new Date().toISOString(),
    ip, userAgent: hdr(req, 'user-agent', 200),
  };
  delete final.shaInformado;
  await fsp.rename(tmp, path.join(DIR, id + '.zip'));
  await fsp.writeFile(path.join(DIR, id + '.json'), JSON.stringify(final, null, 2));
  await audit({ acao: 'envio_recebido', id, ip, sha256: sha, tamanho: size, computador: meta.computador, usuario: meta.usuario });
  console.log(`[recebido] ${id} ${meta.computador} ${size} bytes de ${ip}`);
  json(res, 201, { ok: true, id, sha256: sha, recebidoEm: final.recebidoEm });
}
fs.mkdirSync(LDIR, { recursive: true });
fs.mkdirSync(RDIR, { recursive: true });
function owner(tipo, id) {
  const base = { laudo: LDIR, receb: RDIR }[tipo] || DIR;
  const re = { laudo: LID_RE, receb: RID_RE }[tipo] || ID_RE;
  return {
    tipo, id, chave: tipo + ':' + id,
    dir: path.join(base, id + '.anexos'),
    idx: path.join(base, id + '.anexos.json'),
    existe: () => re.test(id) && fs.existsSync(path.join(base, id + '.json')),
  };
}
async function readAnx(o) {
  try { return JSON.parse(await fsp.readFile(o.idx, 'utf8')); } catch { return []; }
}
const writeAnx = (o, list) => writeJsonAtomic(o.idx, list);

async function anexoUpload(req, res, o) {
  const ip = ipOf(req);
  const fail = (code, erro) => { req.resume(); json(res, code, { erro }); };
  const tipo = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  const ext = ANX_TYPES[tipo];
  if (!ext) return fail(415, 'Tipo de arquivo não permitido. Use JPG, PNG, WEBP, GIF ou PDF.');
  if (+req.headers['content-length'] > config.ANX_MAX) return fail(413, `Anexo maior que ${config.ANX_MAX / 1048576} MB.`);
  await fsp.mkdir(o.dir, { recursive: true });
  const aid = crypto.randomBytes(6).toString('hex');
  const file = path.join(o.dir, aid + ext), tmp = file + '.part';
  const hash = crypto.createHash('sha256');
  let size = 0;
  const meter = new Transform({
    transform(chunk, _e, cb) {
      size += chunk.length;
      if (size > config.ANX_MAX) return cb(new Error('LIMITE'));
      hash.update(chunk); cb(null, chunk);
    },
  });
  try {
    await pipeline(req, meter, fs.createWriteStream(tmp));
  } catch (e) {
    await fsp.rm(tmp, { force: true });
    return fail(e.message === 'LIMITE' ? 413 : 400, e.message === 'LIMITE' ? `Anexo maior que ${config.ANX_MAX / 1048576} MB.` : 'Envio interrompido.');
  }
  const sha = hash.digest('hex').toUpperCase();
  const informado = hdr(req, 'x-sha256', 64).toUpperCase();
  if (!size || (informado && informado !== sha)) {
    await fsp.rm(tmp, { force: true });
    return json(res, 422, { erro: 'Arquivo vazio ou hash diferente do calculado no navegador. Tente de novo.' });
  }
  await fsp.rename(tmp, file);
  const meta = {
    aid, nome: hdr(req, 'x-nome', 160) || 'anexo' + ext, legenda: hdr(req, 'x-legenda', 300),
    tipo, tamanho: size, sha256: sha,
    modificado: hdr(req, 'x-modificado', 40), capturada: hdr(req, 'x-capturada', 40),
    enviadoEm: new Date().toISOString(), ip,
  };
  await withLock(o.chave, async () => { const l = await readAnx(o); l.push(meta); await writeAnx(o, l); });
  await audit({ acao: 'anexo_adicionado', [o.tipo]: o.id, aid, nome: meta.nome, sha256: sha, tamanho: size, ip });
  json(res, 201, meta);
}

async function anexoRoute(req, res, url, o, aid) {
  if (!canRead(req, url)) { req.resume(); return json(res, 401, { erro: 'Token de leitura necessário.' }); }
  if (!o.existe()) { req.resume(); return json(res, 404, { erro: { laudo: 'Laudo não encontrado.', receb: 'Folha não encontrada.' }[o.tipo] || 'Coleta não encontrada.' }); }
  if (!aid) {
    if (req.method === 'GET') return json(res, 200, await readAnx(o));
    if (req.method === 'POST') return anexoUpload(req, res, o);
    return json(res, 405, { erro: 'Método não permitido.' });
  }
  if (!AID_RE.test(aid)) return json(res, 400, { erro: 'id de anexo inválido' });
  const meta = (await readAnx(o)).find(a => a.aid === aid);
  if (!meta) { req.resume(); return json(res, 404, { erro: 'Anexo não encontrado.' }); }
  const file = path.join(o.dir, aid + ANX_TYPES[meta.tipo]);

  if (req.method === 'GET') {
    const st = await fsp.stat(file).catch(() => null);
    if (!st) return json(res, 404, { erro: 'Arquivo do anexo não encontrado no servidor.' });
    res.writeHead(200, {
      ...SEC, 'Content-Type': meta.tipo, 'Content-Length': st.size, 'Cache-Control': 'private, max-age=3600',
      'Content-Disposition': `inline; filename="${meta.nome.replace(/[^\w.\- ]/g, '_')}"`, 'X-Sha256': meta.sha256,
    });
    return fs.createReadStream(file).pipe(res);
  }
  if (req.method === 'PUT') {
    let body;
    try { body = await readJsonBody(req); } catch { return json(res, 400, { erro: 'JSON inválido.' }); }
    const legenda = String(body.legenda || '').replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 300);
    const upd = await withLock(o.chave, async () => {
      const l = await readAnx(o); const a = l.find(x => x.aid === aid);
      if (!a) return null;
      a.legenda = legenda; await writeAnx(o, l); return a;
    });
    if (!upd) return json(res, 404, { erro: 'Anexo não encontrado.' });
    await audit({ acao: 'anexo_legenda', [o.tipo]: o.id, aid, ip: ipOf(req) });
    return json(res, 200, upd);
  }
  if (req.method === 'DELETE') {
    // o arquivo nao e apagado: fica renomeado como .removido (rastro de auditoria)
    await withLock(o.chave, async () => {
      const l = (await readAnx(o)).filter(x => x.aid !== aid); await writeAnx(o, l);
    });
    await fsp.rename(file, file + '.removido').catch(() => {});
    await audit({ acao: 'anexo_removido', [o.tipo]: o.id, aid, nome: meta.nome, sha256: meta.sha256, ip: ipOf(req) });
    return json(res, 200, { ok: true });
  }
  json(res, 405, { erro: 'Método não permitido.' });
}

Object.assign(module.exports, {
  anexoRoute, listMeta, owner, readAnx, upload, writeAnx,
});
