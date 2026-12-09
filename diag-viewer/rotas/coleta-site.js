'use strict';
/*
  Pacote de coleta para baixar pela Central: os scripts de web/coleta/ com diag-servidor.cfg já preenchido
  (endereço do servidor e token de envio). Rota: GET /api/coleta/pacote.zip.
*/
const fs = require('fs');
const fsp = require('fs').promises;
const path = require('path');
const { SEC, UPLOAD_TOKEN, WEB, audit, baseUrl, criarZip, ipOf, json } = require('../lib/base');
const { canRead } = require('../lib/acesso');

const SCRIPTS_DIR = path.join(WEB, 'coleta');

async function pacoteColeta(req, res, url) {
  const ip = ipOf(req);
  if (req.method === 'GET') {
    if (!canRead(req, url)) return json(res, 401, { erro: 'Token de leitura necessário.' });
    const diag = url.searchParams.get('tipo') === 'diagnostico';
    const cfg = `SERVIDOR=${baseUrl(req)}\r\nTOKEN=${UPLOAD_TOKEN}\r\n`;
    const arquivos = [];
    const lista = diag ? [['diagnostico.bat'], ['diagnostico.ps1'], ['baixar-sensores.ps1'], ['consultar-pc.bat'], ['consultar-pc.ps1'], ['LEIA-ME-diagnostico.txt', 'LEIA-ME.txt']]
                       : [['diag-hardware.bat'], ['diag-hardware.ps1'], ['LEIA-ME.txt']];
    for (const [n, nomeZip] of lista) {
      const f = path.join(SCRIPTS_DIR, n);
      if (fs.existsSync(f)) arquivos.push({ nome: nomeZip || n, dados: await fsp.readFile(f) });
    }
    // LibreHardwareMonitor (tensões, ventoinhas, temperaturas): vai junto se estiver em web/coleta/sensores
    const sens = path.join(SCRIPTS_DIR, 'sensores');
    if (diag && fs.existsSync(sens)) {
      for (const e of await fsp.readdir(sens, { recursive: true, withFileTypes: true })) {
        if (!e.isFile()) continue;
        const f = path.join(e.parentPath || e.path, e.name);
        arquivos.push({ nome: 'sensores/' + path.relative(sens, f).split(path.sep).join('/'), dados: await fsp.readFile(f) });
      }
    }
    arquivos.push({ nome: 'diag-servidor.cfg', dados: Buffer.from(cfg) });
    const zip = criarZip(arquivos);
    const nomeZip = diag ? 'diag-diagnostico.zip' : 'diag-remocao.zip';
    await audit({ acao: 'download_pacote_coleta', tipo: diag ? 'diagnostico' : 'remocao', ip });
    res.writeHead(200, { ...SEC, 'Content-Type': 'application/zip', 'Content-Length': zip.length, 'Cache-Control': 'no-store', 'Content-Disposition': `attachment; filename="${nomeZip}"` });
    return res.end(zip);
  }
  req.resume(); json(res, 404, { erro: 'Não encontrado.' });
}

Object.assign(module.exports, {
  pacoteColeta,
});
