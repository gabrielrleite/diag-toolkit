'use strict';
/*
  Estoque local de tinta, toner e caixas de manutenção: itens por código (quantidade, mínimo, onde fica) e
  movimentações (entrada, saída por SELB, contagem). O id pode vir do navegador (cadastro offline na fila).
  Dados em DATA/recebimentos/estoque.json. Rotas: /api/estoque[/:id][/mov].
*/
const fsp = require('fs').promises;
const path = require('path');
const crypto = require('crypto');
const { RDIR, arquivar, audit, ipOf, json, readJsonBody, txt, withLock, writeJsonAtomic } = require('../lib/base');
const { canRead } = require('../lib/acesso');

const ESTOQUE_FILE = path.join(RDIR, 'estoque.json');
const ITENS_ESTOQUE = ['preto', 'azul', 'magenta', 'amarelo', 'caixa', 'outro'];
async function lerEstoque() { try { const e = JSON.parse(await fsp.readFile(ESTOQUE_FILE, 'utf8')); return { itens: e.itens || [], movs: e.movs || [] }; } catch { return { itens: [], movs: [] }; } }
function sanitizeItemEstoque(b) {
  const lim = (v, n) => txt(v, n).replace(/[\r\n\t]+/g, ' ').trim();
  return {
    codigo: lim(b.codigo, 30).toUpperCase(), item: ITENS_ESTOQUE.includes(b.item) ? b.item : 'outro',
    tipo: ['tinta', 'toner', ''].includes(b.tipo) ? b.tipo : '', descricao: lim(b.descricao, 160), guardado: lim(b.guardado, 160),
    minimo: Math.max(0, Math.min(9999, parseInt(b.minimo, 10) || 0)), obs: txt(b.obs, 1000),
  };
}
async function estoqueRoute(req, res, url, id, acao) {
  if (!canRead(req, url)) { req.resume(); return json(res, 401, { erro: 'Token de leitura necessário.' }); }
  const ip = ipOf(req);
  if (req.method === 'GET' && !id) {
    const e = await lerEstoque(), dias = Math.max(1, Math.min(3650, +url.searchParams.get('dias') || 365)), desde = Date.now() - dias * 86400000;
    return json(res, 200, { itens: e.itens, movs: e.movs.filter(m => Date.parse(m.t) >= desde).slice(-2000).reverse() });
  }
  if (!['POST', 'PUT', 'DELETE'].includes(req.method)) { req.resume(); return json(res, 405, { erro: 'Método não permitido.' }); }
  let b = {};
  if (req.method !== 'DELETE') { try { b = await readJsonBody(req, 20000); } catch { return json(res, 400, { erro: 'Dados inválidos.' }); } }
  const out = await withLock('estoque', async () => {
    const e = await lerEstoque(), agora = new Date().toISOString();
    const i = id ? e.itens.findIndex(x => x.id === id) : -1;
    if (req.method === 'POST' && !id) {
      // novo item (o id pode vir do aparelho; repetido = já foi criado, reenvio da fila)
      const nid = /^[0-9a-f]{10}$/.test(b.id || '') ? b.id : crypto.randomBytes(5).toString('hex');
      if (e.itens.some(x => x.id === nid)) return { code: 200, obj: e.itens.find(x => x.id === nid) };
      const it = { id: nid, ...sanitizeItemEstoque(b), qtd: Math.max(0, Math.min(99999, parseInt(b.qtd, 10) || 0)), criadoEm: agora, atualizadoEm: agora };
      if (!it.codigo) return { code: 400, erro: 'Informe o código.' };
      if (e.itens.some(x => x.codigo === it.codigo)) return { code: 409, erro: `O código ${it.codigo} já está no estoque.` };
      e.itens.push(it);
      if (it.qtd) e.movs.push({ id: crypto.randomBytes(5).toString('hex'), item: nid, codigo: it.codigo, t: agora, tipo: 'entrada', qtd: it.qtd, saldo: it.qtd, obs: 'estoque inicial', ip });
      await writeJsonAtomic(ESTOQUE_FILE, e);
      return { code: 201, obj: it, audit: { acao: 'estoque_item_criado', codigo: it.codigo, qtd: it.qtd } };
    }
    if (i < 0) return { code: 404, erro: 'Item do estoque não encontrado.' };
    const it = e.itens[i];
    if (req.method === 'POST' && acao === 'mov') {
      // entrada (+), saída (-) ou contagem (fica o número informado); idMov evita repetir na fila offline
      const tipo = ['entrada', 'saida', 'contagem'].includes(b.tipo) ? b.tipo : '';
      const qtd = Math.max(0, Math.min(99999, parseInt(b.qtd, 10) || 0));
      if (!tipo || (tipo !== 'contagem' && !qtd)) return { code: 400, erro: 'Informe o tipo e a quantidade.' };
      if (/^[0-9a-f]{10}$/.test(b.idMov || '') && e.movs.some(m => m.id === b.idMov)) return { code: 200, obj: it };
      if (tipo === 'saida' && qtd > it.qtd) return { code: 409, erro: `Saída de ${qtd} maior que o estoque (${it.qtd}) do ${it.codigo}. Faça uma contagem se o número estiver errado.` };
      const antes = it.qtd;
      it.qtd = tipo === 'entrada' ? it.qtd + qtd : tipo === 'saida' ? it.qtd - qtd : qtd;
      it.atualizadoEm = agora;
      const quando = /^\d{4}-\d{2}-\d{2}T/.test(b.quando || '') && Date.parse(b.quando) <= Date.now() + 60000 ? b.quando.slice(0, 30) : agora;
      const m = { id: /^[0-9a-f]{10}$/.test(b.idMov || '') ? b.idMov : crypto.randomBytes(5).toString('hex'), item: it.id, codigo: it.codigo, t: quando, tipo,
        qtd: tipo === 'contagem' ? it.qtd - antes : qtd, saldo: it.qtd, selb: txt(b.selb, 40).toUpperCase().trim(), obs: txt(b.obs, 300).trim(), ip };
      e.movs.push(m);
      if (e.movs.length > 20000) { await arquivar('estoque', e.movs.slice(0, e.movs.length - 20000), x => x.t); e.movs = e.movs.slice(-20000); }
      await writeJsonAtomic(ESTOQUE_FILE, e);
      return { code: 200, obj: it, audit: { acao: 'estoque_' + tipo, codigo: it.codigo, qtd: m.qtd, saldo: it.qtd, selb: m.selb } };
    }
    if (req.method === 'PUT') {
      const novo = sanitizeItemEstoque({ ...it, ...b });
      if (!novo.codigo) return { code: 400, erro: 'Informe o código.' };
      if (e.itens.some((x, k) => k !== i && x.codigo === novo.codigo)) return { code: 409, erro: `O código ${novo.codigo} já está no estoque.` };
      e.itens[i] = { ...it, ...novo, atualizadoEm: agora };
      await writeJsonAtomic(ESTOQUE_FILE, e);
      return { code: 200, obj: e.itens[i], audit: { acao: 'estoque_item_alterado', codigo: novo.codigo } };
    }
    if (req.method === 'DELETE') {
      e.itens.splice(i, 1);
      await writeJsonAtomic(ESTOQUE_FILE, e);
      return { code: 200, obj: { ok: true }, audit: { acao: 'estoque_item_removido', codigo: it.codigo, qtd: it.qtd } };
    }
    return { code: 405, erro: 'Método não permitido.' };
  });
  if (out.audit) await audit({ ...out.audit, ip });
  return json(res, out.code, out.erro ? { erro: out.erro } : out.obj);
}

Object.assign(module.exports, {
  estoqueRoute,
});
