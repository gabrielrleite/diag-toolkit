'use strict';
/*
  Etiqueta QR -> app Android: no Chrome do Android, /q/tipo/id responde uma página mínima que tenta abrir o
  app (intent://, esquema centraldiag); sem o app, segue para a página na Central.
*/
const crypto = require('crypto');

// ------------------------------------------------------------------ QR -> app Android (quando instalado)
// O link do QR continua o mesmo (http://servidor/q/tipo/id). No Chrome do Android, em vez do redirecionamento direto,
// vai uma página mínima que abre intent://q/tipo/id (esquema centraldiag, pacote br.diag.central): com o app instalado,
// o Android abre o app nesse item; sem o app, o Chrome segue o browser_fallback_url (a página na Central). Se o
// Chrome não deixar abrir sozinho, a página segue para a Central em 1,5 s e deixa o botão "Abrir no app".
const ehChromeAndroid = ua => /Android/i.test(ua || '') && /Chrome\/\d/.test(ua) && !/; wv\)|CentralDiagApp|Firefox|EdgA\//.test(ua);
function qrAbrirNoApp(res, tipo, id) {
  const nonce = crypto.randomBytes(12).toString('base64');
  const caminho = tipo + '/' + encodeURIComponent(id).replace(/['()*!~]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase()); // vai dentro de uma string JS
  const html = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Central diag</title><meta name="color-scheme" content="light dark"><style>
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;font:16px system-ui,sans-serif;background:#0f1630;color:#e2e8f0}
main{max-width:340px;padding:24px;text-align:center}p{color:#94a3b8;margin:8px 0 22px}
a{display:block;padding:13px;border-radius:10px;text-decoration:none;font-weight:600;margin-top:10px}
#app{background:#7b93ff;color:#0b1020}#web{border:1px solid #334155;color:#c7d2fe}</style></head>
<body><main><h1 style="font-size:20px;margin:0">Abrindo a etiqueta…</h1><p>Se o app Central diag estiver instalado, ele abre neste item.</p>
<a id="app" href="#">Abrir no app</a><a id="web" href="#">Continuar no navegador</a></main>
<script nonce="${nonce}">(function(){var web=new URL('../../#qr/${caminho}',location.href).href;
var app='intent://q/${caminho}#Intent;scheme=centraldiag;package=br.diag.central;S.browser_fallback_url='+encodeURIComponent(web)+';end';
document.getElementById('app').href=app;document.getElementById('web').href=web;
var saiu=false;document.addEventListener('visibilitychange',function(){if(document.hidden)saiu=true;});
setTimeout(function(){if(!saiu&&!document.hidden)location.replace(web);},1500);location.href=app;})();</script></body></html>`;
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'` });
  res.end(html);
}

Object.assign(module.exports, {
  ehChromeAndroid, qrAbrirNoApp,
});
