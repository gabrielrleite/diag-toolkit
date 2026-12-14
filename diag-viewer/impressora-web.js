'use strict';
/*
  Busca uma página (ou um arquivo: CSS, imagem, quadro) do site da própria impressora, para a captura da página de
  contadores (Impressoras › Contadores › "Capturar página"). Quem chama garante que o IP é de uma impressora do
  cadastro de SELBs: PCs nunca são acessados.
  - só GET, só o IP pedido: redirecionamento para outro endereço é recusado (http <-> https no mesmo IP vale);
  - https aceita o certificado autoassinado que toda impressora usa (é a página de status, sem senha);
  - limite de tamanho e de tempo; sem cookies, sem login (página que pede senha volta com o código 401).
*/
const http = require('http');
const https = require('https');

const MAX_BYTES = 6 * 1048576, TEMPO_MS = 12000, MAX_REDIR = 5;
// porta do site da impressora: 80 (http) / 443 (https); IMP_WEB_PORTA só para os testes automáticos
const PORTA_HTTP = +process.env.IMP_WEB_PORTA || 80;

function pedir(u) {
  return new Promise((ok, erro) => {
    const mod = u.protocol === 'https:' ? https : http;
    const req = mod.request(u, {
      method: 'GET', timeout: TEMPO_MS, rejectUnauthorized: false, // certificado autoassinado da impressora
      headers: { 'User-Agent': 'CentralDiag/1.0 (captura da pagina de contadores)', Accept: '*/*', 'Accept-Language': 'pt-BR,pt;q=0.9,en;q=0.5' },
    }, res => {
      const partes = []; let n = 0;
      res.on('data', c => { n += c.length; if (n > MAX_BYTES) { req.destroy(new Error('página grande demais')); } else partes.push(c); });
      res.on('end', () => ok({ status: res.statusCode, cab: res.headers, corpo: Buffer.concat(partes) }));
      res.on('error', erro);
    });
    req.on('timeout', () => req.destroy(new Error('a impressora não respondeu a tempo')));
    req.on('error', erro);
    req.end();
  });
}

// caminho: '/algo?x=1' (sempre dentro da impressora). Devolve { status, tipo, final, corpo }.
async function buscar(ip, caminho) {
  const c = String(caminho || '/');
  if (!c.startsWith('/') || c.startsWith('//') || /[\s\\]/.test(c)) throw Object.assign(new Error('Caminho inválido.'), { codigo: 400 });
  let u = new URL(`http://${ip}${PORTA_HTTP !== 80 ? ':' + PORTA_HTTP : ''}${c}`);
  for (let i = 0; i <= MAX_REDIR; i++) {
    const r = await pedir(u);
    if ([301, 302, 303, 307, 308].includes(r.status) && r.cab.location) {
      const prox = new URL(r.cab.location, u);
      if (prox.hostname !== ip || !['http:', 'https:'].includes(prox.protocol)) throw Object.assign(new Error('A impressora redirecionou para outro endereço.'), { codigo: 422 });
      u = prox; continue;
    }
    return { status: r.status, tipo: String(r.cab['content-type'] || '').slice(0, 120), final: u.pathname + u.search, https: u.protocol === 'https:', corpo: r.corpo };
  }
  throw Object.assign(new Error('Redirecionamentos demais.'), { codigo: 422 });
}

module.exports = { buscar, MAX_BYTES };
