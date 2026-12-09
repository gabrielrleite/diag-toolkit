'use strict';
/*
  Repasse ao serviço diag-ocr (TrOCR, letra à mão), quando OCR_URL está definido. Rotas: /api/ocr, /api/ocr/saude.
*/
const { OCR_URL, json, lerCorpo } = require('../lib/base');
const { canRead } = require('../lib/acesso');

// ------------------------------------------------------------------ OCR no servidor (repasse ao diag-ocr)
async function ocrRoute(req, res, url, acao) {
  if (!canRead(req, url)) { req.resume(); return json(res, 401, { erro: 'Token de leitura necessário.' }); }
  if (!OCR_URL) { req.resume(); return json(res, acao === 'saude' ? 200 : 503, { estado: 'desativado', erro: 'OCR do servidor não configurado (OCR_URL).' }); }
  try {
    if (acao === 'saude') {
      const r = await fetch(OCR_URL + '/saude', { signal: AbortSignal.timeout(4000) });
      return json(res, 200, await r.json());
    }
    if (req.method !== 'POST') { req.resume(); return json(res, 405, { erro: 'Método não permitido.' }); }
    const corpo = await lerCorpo(req, 20 * 1048576);
    const r = await fetch(OCR_URL + '/ocr', { method: 'POST', body: corpo, headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(300000) });
    return json(res, r.status, await r.json());
  } catch (e) {
    return json(res, acao === 'saude' ? 200 : 502, { estado: 'indisponivel', erro: 'Serviço de OCR indisponível.', detalhe: String(e.message || e).slice(0, 200) });
  }
}

Object.assign(module.exports, {
  ocrRoute,
});
