'use strict';
/*
  Arquivos da interface (pasta web/): serve com cache curto e cabeçalhos de segurança; nunca sai de web/.
*/
const fs = require('fs');
const fsp = require('fs').promises;
const path = require('path');
const { MIME, SEC, WEB } = require('./base');

// ------------------------------------------------------------------ estaticos
async function serveStatic(req, res, url) {
  let rel;
  try { rel = decodeURIComponent(url.pathname); } catch { res.writeHead(400, SEC); return res.end(); }
  if (rel === '/' || rel === '') rel = '/index.html';
  if (rel.endsWith('/')) rel += 'index.html';
  const file = path.normalize(path.join(WEB, rel));
  if (!file.startsWith(WEB + path.sep)) { res.writeHead(403, SEC); return res.end(); }
  try {
    const st = await fsp.stat(file);
    if (!st.isFile()) throw new Error('nf');
    res.writeHead(200, { ...SEC, 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache', 'Content-Length': st.size });
    fs.createReadStream(file).pipe(res);
  } catch {
    res.writeHead(404, { ...SEC, 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Não encontrado');
  }
}

Object.assign(module.exports, {
  serveStatic,
});
