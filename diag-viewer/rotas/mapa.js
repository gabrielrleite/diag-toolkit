'use strict';
/*
  Imagens das ruas para o mapa dos locais (OpenStreetMap, config.MAPA_RUAS_URL): baixadas uma de cada vez e guardadas
  em DATA/mapa-ruas/ por 30 dias. Rota pública: GET /mapa/ruas/z/x/y.png.
*/
const fsp = require('fs').promises;
const path = require('path');
const { DATA, SEC } = require('../lib/base');
const config = require('../lib/config'); // valores que mudam, lidos na hora: MAPA_RUAS_URL

// ------------------------------------------------------------------ roteamento
// ------------------------------------------------------------------ ruas do mapa (OpenStreetMap)
// O navegador pede as imagens do mapa a este servidor, que busca no OpenStreetMap identificando-se (política de
// uso: User-Agent próprio, cache, poucas conexões) e guarda em DATA_DIR/mapa-ruas por 30 dias.
const RUAS_DIR = path.join(DATA, 'mapa-ruas');
const RUAS_VALIDADE = 30 * 86400000;
const ruasBaixando = new Map();
let ruasAtivas = 0;
const ruasFila = [];
const ruasVez = () => new Promise(ok => { if (ruasAtivas < 2) { ruasAtivas++; ok(); } else ruasFila.push(ok); });
const ruasLibera = () => { const prox = ruasFila.shift(); if (prox) prox(); else ruasAtivas--; };
async function ruasMapa(req, res, z, x, y) {
  req.resume();
  if (z > 19 || x >= 2 ** z || y >= 2 ** z) { res.writeHead(404, SEC); return res.end(); }
  const arq = path.join(RUAS_DIR, String(z), String(x), y + '.png');
  const st = await fsp.stat(arq).catch(() => null);
  const enviar = buf => { res.writeHead(200, { ...SEC, 'Content-Type': 'image/png', 'Content-Length': buf.length, 'Cache-Control': 'public, max-age=604800' }); res.end(buf); };
  if (st && Date.now() - st.mtimeMs < RUAS_VALIDADE) return enviar(await fsp.readFile(arq));
  const chave = `${z}/${x}/${y}`;
  if (!ruasBaixando.has(chave)) ruasBaixando.set(chave, (async () => {
    await ruasVez();
    try {
      const r = await fetch(config.MAPA_RUAS_URL.replace('{z}', z).replace('{x}', x).replace('{y}', y), {
        headers: { 'User-Agent': 'CentralDiag/1.0 (servidor interno de TI; https://github.com/gabrielrleite/diag-toolkit)', Accept: 'image/png' },
        signal: AbortSignal.timeout(15000) });
      if (!r.ok) throw new Error('OpenStreetMap ' + r.status);
      const buf = Buffer.from(await r.arrayBuffer());
      await fsp.mkdir(path.dirname(arq), { recursive: true });
      await fsp.writeFile(arq + '.part', buf); await fsp.rename(arq + '.part', arq);
      return buf;
    } finally { ruasLibera(); ruasBaixando.delete(chave); }
  })());
  try { return enviar(await ruasBaixando.get(chave)); } catch (e) {
    if (st) return enviar(await fsp.readFile(arq)); // sem internet: a imagem antiga serve
    res.writeHead(502, { ...SEC, 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('mapa indisponível: ' + e.message);
  }
}

Object.assign(module.exports, {
  ruasMapa,
});
