'use strict';
/*
  Laudos de manutenção: numeração por ano (seq-AAAA.txt), revisões (cada alteração guarda a anterior em
  .rN.json.bak) e conflito de edição (revisão diferente = 409). Dados em DATA/laudos/.
  Rotas: GET/POST /api/laudos, GET/PUT /api/laudos/:id.
*/
const fsp = require('fs').promises;
const path = require('path');
const { ID_RE, LDIR, LID_RE, audit, ipOf, json, readJsonBody, txt, withLock, writeJsonAtomic } = require('../lib/base');
const { canRead } = require('../lib/acesso');
const { owner, readAnx } = require('./coletas');
const { MID_RE, sanitizeModelo } = require('./modelos');

// ------------------------------------------------------------------ laudos de manutencao
const CONCLUSOES = ['', 'reparado', 'aguardando_peca', 'garantia', 'sem_defeito', 'antieconomico', 'baixa'];
const STATUS = ['rascunho', 'emitido', 'cancelado'];
const RESULTADOS = ['', 'ok', 'falha', 'na'];
const ACOES_PECA = ['', 'substituida', 'a_substituir', 'recuperada', 'removida'];
const pick = (v, list) => (list.includes(v) ? v : list[0]);

function sanitizeLaudo(b) {
  const L = {
    status: pick(b.status, STATUS),
    coletaId: ID_RE.test(b.coletaId || '') ? b.coletaId : '',
    patrimonio: txt(b.patrimonio, 40), computador: txt(b.computador, 64),
    setor: txt(b.setor, 120), local: txt(b.local, 120), solicitante: txt(b.solicitante, 120),
    chamado: txt(b.chamado, 60), dataAbertura: txt(b.dataAbertura, 10),
    problema: txt(b.problema, 4000), diagnostico: txt(b.diagnostico, 8000), solucao: txt(b.solucao, 8000),
    conclusao: pick(b.conclusao, CONCLUSOES), justificativa: txt(b.justificativa, 4000),
    recomendacoes: txt(b.recomendacoes, 4000), observacoes: txt(b.observacoes, 4000),
    testes: (Array.isArray(b.testes) ? b.testes : []).slice(0, 30).map(t => ({ nome: txt(t && t.nome, 120), resultado: pick(t && t.resultado, RESULTADOS), obs: txt(t && t.obs, 300) })),
    pecas: (Array.isArray(b.pecas) ? b.pecas : []).slice(0, 50).map(p => ({ item: txt(p && p.item, 160), qtd: Math.max(0, Math.min(999, parseInt(p && p.qtd, 10) || 0)), acao: pick(p && p.acao, ACOES_PECA), obs: txt(p && p.obs, 300) })),
    assinatura: {},
    snapshot: null,
  };
  const a = b.assinatura || {};
  L.assinatura = { responsavel: txt(a.responsavel, 120), cargo: txt(a.cargo, 120), matricula: txt(a.matricula, 40), cidade: txt(a.cidade, 80), data: txt(a.data, 10) };
  if (b.snapshot && typeof b.snapshot === 'object' && JSON.stringify(b.snapshot).length <= 100000) L.snapshot = b.snapshot;
  // modelo usado: id + copia (o laudo continua igual mesmo se o modelo for editado depois)
  L.modeloId = MID_RE.test(b.modeloId || '') ? b.modeloId : '';
  L.modeloSnap = b.modeloSnap && typeof b.modeloSnap === 'object' ? { id: L.modeloId, ...sanitizeModelo(b.modeloSnap) } : null;
  L.campos = {};
  if (b.campos && typeof b.campos === 'object') {
    for (const [k, v] of Object.entries(b.campos).slice(0, 30)) if (/^[a-z0-9_]{1,30}$/.test(k)) L.campos[k] = txt(v, 2000);
  }
  return L;
}

async function proximoNumero() {
  return withLock('laudo-seq', async () => {
    const ano = new Date().getFullYear();
    const f = path.join(LDIR, `seq-${ano}.txt`);
    const n = (parseInt(await fsp.readFile(f, 'utf8').catch(() => '0'), 10) || 0) + 1;
    await fsp.writeFile(f, String(n));
    const seq = String(n).padStart(4, '0');
    return { id: `${ano}-${seq}`, numero: `${seq}/${ano}` };
  });
}

async function listLaudos() {
  const names = (await fsp.readdir(LDIR)).filter(n => LID_RE.test(n.replace(/\.json$/, '')) && n.endsWith('.json'));
  const out = [];
  for (const n of names) {
    try {
      const l = JSON.parse(await fsp.readFile(path.join(LDIR, n), 'utf8'));
      out.push({
        id: l.id, numero: l.numero, status: l.status, conclusao: l.conclusao, revisao: l.revisao,
        patrimonio: l.patrimonio, computador: l.computador, setor: l.setor, chamado: l.chamado,
        problema: (l.problema || '').slice(0, 160), coletaId: l.coletaId,
        modeloId: l.modeloId || '', modeloNome: l.modeloSnap ? l.modeloSnap.nome : '',
        assinado: l.assinaturaDigital ? 'digital' : l.assinaturaFisica ? 'fisica' : '',
        criadoEm: l.criadoEm, atualizadoEm: l.atualizadoEm, anexos: (await readAnx(owner('laudo', l.id))).length,
      });
    } catch { /* ignora */ }
  }
  return out.sort((a, b) => String(b.criadoEm).localeCompare(String(a.criadoEm)));
}

async function laudoRoute(req, res, url, id) {
  if (!canRead(req, url)) { req.resume(); return json(res, 401, { erro: 'Token de leitura necessário.' }); }
  const ip = ipOf(req);
  if (!id) {
    if (req.method === 'GET') return json(res, 200, await listLaudos());
    if (req.method === 'POST') {
      let body;
      try { body = await readJsonBody(req, 300000); } catch { return json(res, 400, { erro: 'Dados inválidos.' }); }
      const { id: nid, numero } = await proximoNumero();
      const agora = new Date().toISOString();
      const l = { id: nid, numero, revisao: 1, criadoEm: agora, atualizadoEm: agora, criadoPorIp: ip, ...sanitizeLaudo(body) };
      await writeJsonAtomic(path.join(LDIR, nid + '.json'), l);
      await audit({ acao: 'laudo_criado', laudo: nid, patrimonio: l.patrimonio, ip });
      return json(res, 201, l);
    }
    return json(res, 405, { erro: 'Método não permitido.' });
  }
  if (!LID_RE.test(id)) { req.resume(); return json(res, 400, { erro: 'id de laudo inválido' }); }
  const file = path.join(LDIR, id + '.json');
  if (req.method === 'GET') {
    const l = await fsp.readFile(file, 'utf8').catch(() => null);
    return l ? json(res, 200, JSON.parse(l)) : json(res, 404, { erro: 'Laudo não encontrado.' });
  }
  if (req.method === 'PUT') {
    let body;
    try { body = await readJsonBody(req, 300000); } catch { return json(res, 400, { erro: 'Dados inválidos.' }); }
    const out = await withLock('laudo:' + id, async () => {
      const atual = JSON.parse(await fsp.readFile(file, 'utf8').catch(() => 'null'));
      if (!atual) return null;
      if (atual.assinaturaDigital || atual.assinaturaFisica) return { travado: true };
      if (body.revisao && +body.revisao !== atual.revisao) return { conflito: atual.revisao };
      // guarda a versao anterior (historico de revisoes)
      await fsp.writeFile(path.join(LDIR, `${id}.r${atual.revisao}.json.bak`), JSON.stringify(atual, null, 2));
      const novo = { ...atual, ...sanitizeLaudo(body), id: atual.id, numero: atual.numero, criadoEm: atual.criadoEm, criadoPorIp: atual.criadoPorIp, revisao: atual.revisao + 1, atualizadoEm: new Date().toISOString() };
      await writeJsonAtomic(file, novo);
      return novo;
    });
    if (!out) return json(res, 404, { erro: 'Laudo não encontrado.' });
    if (out.travado) return json(res, 409, { erro: 'Laudo assinado: não pode mais ser alterado.' });
    if (out.conflito) return json(res, 409, { erro: `O laudo foi alterado em outro lugar (revisão ${out.conflito}). Recarregue antes de salvar.` });
    await audit({ acao: 'laudo_atualizado', laudo: id, revisao: out.revisao, status: out.status, ip });
    return json(res, 200, out);
  }
  json(res, 405, { erro: 'Método não permitido.' });
}

Object.assign(module.exports, {
  CONCLUSOES, laudoRoute, pick,
});
