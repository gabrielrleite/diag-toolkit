'use strict';
/*
  Imagens das ruas para o mapa dos locais (OpenStreetMap, config.MAPA_RUAS_URL): baixadas uma de cada vez e guardadas
  em DATA/mapa-ruas/ por 30 dias. Rotas: GET /mapa/ruas/z/x/y.png?k=CHAVE e GET /api/mapa/chave.
  As imagens vão em <img> (sem cabeçalho de login): quem está logado pede a chave do dia (/api/mapa/chave, que passa
  pelo login como qualquer /api) e o mapa a põe no endereço. Sem acesso protegido (modo aberto), não precisa de chave.
  Imagens novas (que o servidor baixa do OpenStreetMap) têm limite por IP e por dia; as já guardadas não contam.
*/
const fs = require('fs');
const fsp = require('fs').promises;
const path = require('path');
const crypto = require('crypto');
const { DATA, SEC, ipOf, json, safeEq } = require('../lib/base');
const config = require('../lib/config'); // valores que mudam, lidos na hora: MAPA_RUAS_URL
const { autenticar } = require('../lib/acesso');

// chave do mapa: HMAC do dia (UTC) com um segredo guardado em DATA (vale hoje e ontem; não é a sessão de ninguém)
const SEGREDO_ARQ = path.join(DATA, 'mapa-segredo');
let segredo;
try { segredo = fs.readFileSync(SEGREDO_ARQ, 'utf8').trim(); } catch { /* primeira vez */ }
if (!/^[0-9a-f]{64}$/.test(segredo || '')) {
  segredo = crypto.randomBytes(32).toString('hex');
  try { fs.writeFileSync(SEGREDO_ARQ, segredo, { mode: 0o600 }); } catch (e) { console.error('mapa: não gravou o segredo:', e.message); }
}
const chaveDoDia = (ms = Date.now()) => crypto.createHmac('sha256', segredo).update('mapa:' + new Date(ms).toISOString().slice(0, 10)).digest('hex').slice(0, 32);
const chaveValida = k => typeof k === 'string' && k.length === 32 && (safeEq(k, chaveDoDia()) || safeEq(k, chaveDoDia(Date.now() - 86400000)));
function chaveMapaRoute(req, res) { req.resume(); return json(res, 200, { k: chaveDoDia() }); }

// limite de imagens novas: por IP (por hora) e no total (por dia), para ninguém baixar o mapa inteiro por aqui
const LIM_IP_HORA = 600, LIM_DIA = 5000;
const usoIp = new Map(); let usoDia = { dia: '', n: 0 };
function podeBaixar(ip) {
  const agora = Date.now(), dia = new Date(agora).toISOString().slice(0, 10);
  if (usoDia.dia !== dia) usoDia = { dia, n: 0 };
  let u = usoIp.get(ip);
  if (!u || agora - u.desde > 3600000) { u = { desde: agora, n: 0 }; usoIp.set(ip, u); }
  if (usoIp.size > 5000) for (const [k, v] of usoIp) if (agora - v.desde > 3600000) usoIp.delete(k);
  if (u.n >= LIM_IP_HORA || usoDia.n >= LIM_DIA) return false;
  u.n++; usoDia.n++;
  return true;
}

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
async function ruasMapa(req, res, url, z, x, y) {
  req.resume();
  if (!autenticar(req, url).ok && !chaveValida(url.searchParams.get('k'))) { res.writeHead(401, { ...SEC, 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('mapa: entre na Central'); }
  if (z > 19 || x >= 2 ** z || y >= 2 ** z) { res.writeHead(404, SEC); return res.end(); }
  const arq = path.join(RUAS_DIR, String(z), String(x), y + '.png');
  const st = await fsp.stat(arq).catch(() => null);
  const enviar = buf => { res.writeHead(200, { ...SEC, 'Content-Type': 'image/png', 'Content-Length': buf.length, 'Cache-Control': 'public, max-age=604800' }); res.end(buf); };
  if (st && Date.now() - st.mtimeMs < RUAS_VALIDADE) return enviar(await fsp.readFile(arq));
  const chave = `${z}/${x}/${y}`;
  if (!ruasBaixando.has(chave) && !podeBaixar(ipOf(req))) {
    if (st) return enviar(await fsp.readFile(arq)); // limite atingido: a imagem antiga serve
    res.writeHead(429, { ...SEC, 'Content-Type': 'text/plain; charset=utf-8', 'Retry-After': '3600' }); return res.end('mapa: limite de imagens novas atingido; tente mais tarde');
  }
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
  chaveMapaRoute, ruasMapa,
});
