'use strict';
/*
  Etiquetas numeradas (QR em branco): lotes com numeração sequencial; ao escanear, a etiqueta é vinculada a
  uma impressora/SELB, local, patrimônio ou descrição, e guarda reparos e serviços. "Opção secreta" (só
  administrador): o QR redireciona para um link. Dados em DATA/etiquetas.json.
  Rotas: /api/etiquetas-num (+ /lote, /:n, /:n/servicos[/:id]) e GET /api/qr-destino/:n.
*/
const fsp = require('fs').promises;
const path = require('path');
const crypto = require('crypto');
const { DATA, audit, ipOf, json, readJsonBody, txt, withLock, writeJsonAtomic } = require('../lib/base');
const { ehAdmin } = require('../lib/acesso');

// ------------------------------------------------------------------ estoque local (reserva de tinta, toner e caixa)
// Itens por código com quantidade, mínimo e onde ficam guardados; cada entrada/saída/contagem vira uma
// movimentação (histórico). O id do item pode vir do navegador (cadastro offline na fila).
// ------------------------------------------------------------------ etiquetas numeradas (QR em branco)
// Lotes de etiquetas com número sequencial (impressas antes de usar). Escaneando, a etiqueta é vinculada a uma
// impressora/SELB, local, patrimônio ou descrição livre, e guarda o histórico de reparos e serviços.
const ETQ_FILE = path.join(DATA, 'etiquetas.json');
const ETQ_TIPOS_SERV = ['reparo', 'servico', 'manutencao', 'obs'];
async function lerEtiquetasNum() { try { const e = JSON.parse(await fsp.readFile(ETQ_FILE, 'utf8')); return { prox: e.prox || 1, lotes: e.lotes || [], tags: e.tags || {} }; } catch { return { prox: 1, lotes: [], tags: {} }; } }
function limparVinculo(v) {
  if (!v || typeof v !== 'object') return null;
  const tipo = ['i', 'l', 'e', 'livre'].includes(v.tipo) ? v.tipo : '';
  const id = txt(v.id, 80).replace(/[\r\n\t]+/g, ' ').trim(), texto = txt(v.texto, 200).replace(/[\r\n\t]+/g, ' ').trim();
  if (!tipo || (tipo !== 'livre' && !id) || (tipo === 'livre' && !texto)) return null;
  // patrimônio: a mesma chave da ficha (chavePatr: barra vira espaço)
  return { tipo, id: tipo === 'i' ? id.toUpperCase() : tipo === 'livre' ? '' : tipo === 'e' ? id.replace(/[/\\]+/g, ' ').replace(/\s+/g, ' ').trim() : id, texto };
}
// patrimônio trocado (rotas/equipamentos.js): as etiquetas numeradas vinculadas ao número antigo passam para o novo
async function renomearVinculoEquip(antes, depois) {
  return withLock('etiquetas-num', async () => {
    const e = await lerEtiquetasNum(); let n = 0;
    for (const t of Object.values(e.tags)) if (t.vinculo && t.vinculo.tipo === 'e' && t.vinculo.id === antes) { t.vinculo = { ...t.vinculo, id: depois }; n++; }
    if (n) await writeJsonAtomic(ETQ_FILE, e);
    return n;
  });
}
const linkSecretoEtq = async n => { const t = (await lerEtiquetasNum()).tags[+n]; return (t && t.redireciona) || ''; };
const resumoEtq = t => ({ n: t.n, lote: t.lote, vinculo: t.vinculo || null, vinculadoEm: t.vinculadoEm || null, servicos: (t.servicos || []).length, ultimo: (t.servicos || []).slice(-1)[0] || null });
async function etiquetasNumRoute(req, res, url, num, acao, sid) {
  const ip = ipOf(req), por = req.acesso && req.acesso.usuario ? req.acesso.usuario.login : '';
  if (req.method === 'GET') {
    req.resume();
    const e = await lerEtiquetasNum();
    if (!num) return json(res, 200, { prox: e.prox, lotes: e.lotes.slice(-200).reverse(), tags: Object.values(e.tags).map(resumoEtq) });
    const t = e.tags[+num];
    if (t && t.redireciona && !ehAdmin(req)) { const { redireciona, ...resto } = t; return json(res, 200, resto); }
    return t ? json(res, 200, t) : json(res, 404, { erro: `A etiqueta nº ${String(num).padStart(6, '0')} não existe (nenhum lote com esse número foi gerado).` });
  }
  let b = {};
  if (req.method !== 'DELETE') { try { b = await readJsonBody(req, 20000); } catch { return json(res, 400, { erro: 'Dados inválidos.' }); } } else req.resume();
  const out = await withLock('etiquetas-num', async () => {
    const e = await lerEtiquetasNum(), agora = new Date().toISOString();
    if (!num && acao === 'lote' && req.method === 'POST') {
      const qtd = Math.max(1, Math.min(1000, parseInt(b.qtd, 10) || 0));
      if (e.prox + qtd > 999999) return { code: 400, erro: 'Limite de numeração atingido.' };
      const lote = { id: crypto.randomBytes(5).toString('hex'), de: e.prox, ate: e.prox + qtd - 1, qtd, criadoEm: agora, por, obs: txt(b.obs, 120).trim() };
      for (let n = lote.de; n <= lote.ate; n++) e.tags[n] = { n, lote: lote.id, criadoEm: agora, vinculo: null, servicos: [] };
      e.prox = lote.ate + 1; e.lotes.push(lote);
      await writeJsonAtomic(ETQ_FILE, e);
      return { code: 201, obj: lote, audit: { acao: 'etiquetas_lote', de: lote.de, ate: lote.ate } };
    }
    const t = num && e.tags[+num];
    if (!t) return { code: 404, erro: 'Etiqueta não encontrada.' };
    // opção secreta (só administrador): ao escanear, a etiqueta abre este link (ex.: um vídeo) em vez da Central.
    // O QR impresso não muda; a página da etiqueta continua em #etiqueta/N. Não entra no histórico, só na auditoria.
    if (!acao && req.method === 'PUT' && 'redireciona' in b) {
      if (!ehAdmin(req)) return { code: 403, erro: 'Só administradores.' };
      const u = b.redireciona === null ? '' : txt(b.redireciona, 500).trim();
      if (u && !/^https?:\/\/[^\s<>"']+$/i.test(u)) return { code: 400, erro: 'Informe um link começando com http:// ou https://.' };
      if (u) t.redireciona = u; else delete t.redireciona;
      await writeJsonAtomic(ETQ_FILE, e);
      return { code: 200, obj: t, audit: { acao: u ? 'etiqueta_redireciona' : 'etiqueta_redireciona_removido', n: t.n, url: u } };
    }
    if (!acao && req.method === 'PUT') {
      const v = b.vinculo === null ? null : limparVinculo(b.vinculo);
      if (b.vinculo !== null && !v) return { code: 400, erro: 'Escolha a que a etiqueta pertence (impressora, local, patrimônio ou descrição).' };
      const antes = t.vinculo;
      t.vinculo = v; t.vinculadoEm = v ? agora : null; t.vinculadoPor = v ? por : '';
      // o histórico registra as trocas de vínculo
      t.servicos.push({ id: crypto.randomBytes(5).toString('hex'), t: agora, tipo: 'vinculo', texto: v ? 'Vinculada a ' + (v.tipo === 'livre' ? v.texto : v.id + (v.texto ? ' · ' + v.texto : '')) : 'Vínculo removido' + (antes ? ' (era ' + (antes.id || antes.texto) + ')' : ''), por });
      await writeJsonAtomic(ETQ_FILE, e);
      return { code: 200, obj: t, audit: { acao: v ? 'etiqueta_vinculada' : 'etiqueta_desvinculada', n: t.n, tipo: v && v.tipo, id: v && (v.id || v.texto) } };
    }
    if (acao === 'servicos' && req.method === 'POST' && !sid) {
      const texto = txt(b.texto, 2000).trim(), tipo = ETQ_TIPOS_SERV.includes(b.tipo) ? b.tipo : 'servico';
      if (!texto) return { code: 400, erro: 'Descreva o reparo ou serviço.' };
      const quando = /^\d{4}-\d{2}-\d{2}/.test(b.quando || '') && Date.parse(b.quando) <= Date.now() + 86400000 ? new Date(b.quando).toISOString() : agora;
      const s = { id: crypto.randomBytes(5).toString('hex'), t: quando, tipo, texto, por, registradoEm: agora };
      t.servicos.push(s); t.servicos.sort((a, c) => a.t.localeCompare(c.t));
      if (t.servicos.length > 500) t.servicos = t.servicos.slice(-500);
      await writeJsonAtomic(ETQ_FILE, e);
      return { code: 201, obj: t, audit: { acao: 'etiqueta_servico', n: t.n, tipo } };
    }
    if (acao === 'servicos' && req.method === 'DELETE' && sid) {
      const i = t.servicos.findIndex(s => s.id === sid);
      if (i < 0) return { code: 404, erro: 'Registro não encontrado.' };
      const [s] = t.servicos.splice(i, 1);
      await writeJsonAtomic(ETQ_FILE, e);
      return { code: 200, obj: t, audit: { acao: 'etiqueta_servico_removido', n: t.n, texto: s.texto.slice(0, 80) } };
    }
    return { code: 405, erro: 'Método não permitido.' };
  });
  if (out.audit) await audit({ ...out.audit, ip });
  return json(res, out.code, out.erro ? { erro: out.erro } : out.obj);
}

Object.assign(module.exports, { renomearVinculoEquip,
  etiquetasNumRoute, linkSecretoEtq,
});
