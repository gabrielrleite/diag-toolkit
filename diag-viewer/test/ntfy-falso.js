'use strict';
// Caixa postal (ntfy) mínima para os testes do coletor: POST /<tópico> guarda a mensagem; GET /<tópico>/json?poll=1&since=X
// devolve (NDJSON) as mensagens depois do id X (ou todas, com since=12h/all). Limite de 4096 bytes, como o ntfy.sh.
const http = require('http'), crypto = require('crypto');
function ntfyFalso({ porta = 0, host = '127.0.0.1' } = {}) {
  const topicos = new Map();
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x'), partes = u.pathname.split('/').filter(Boolean);
    if (req.method === 'POST' && partes.length === 1) {
      const pedacos = []; req.on('data', c => pedacos.push(c)); req.on('end', () => {
        const corpo = Buffer.concat(pedacos);
        if (corpo.length > 4096) { res.writeHead(413); return res.end('{"error":"too large"}'); }
        const m = { id: crypto.randomBytes(6).toString('hex'), time: Math.floor(Date.now() / 1000), event: 'message', topic: partes[0], message: corpo.toString('utf8') };
        (topicos.get(partes[0]) || topicos.set(partes[0], []).get(partes[0])).push(m);
        srv.publicados = (srv.publicados || 0) + 1;
        res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(m));
      });
      return;
    }
    if (req.method === 'GET' && partes.length === 2 && partes[1] === 'json') {
      const lista = topicos.get(partes[0]) || [], since = u.searchParams.get('since') || 'all';
      const k = lista.findIndex(m => m.id === since), saida = k >= 0 ? lista.slice(k + 1) : lista;
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8' });
      return res.end(saida.map(m => JSON.stringify(m)).join('\n') + (saida.length ? '\n' : ''));
    }
    res.writeHead(404); res.end();
  });
  srv.topicos = topicos;
  return new Promise(ok => srv.listen(porta, host, () => ok(srv)));
}
module.exports = { ntfyFalso };
if (require.main === module) ntfyFalso({ porta: +process.argv[2] || 18090 }).then(s => console.log('ntfy falso em', s.address()));
