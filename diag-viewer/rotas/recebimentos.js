'use strict';
/*
  Recebimentos (entregas de tinta/toner): folhas lidas por OCR no navegador e entregas manuais assinadas
  no celular. A lógica de leitura das folhas (colunas, SELBs) é a mesma do navegador (web/receb-ocr.js).
  Dados em DATA/recebimentos/ (uma folha por arquivo, com revisões). Rotas: /api/recebimentos[/:id],
  POST /api/recebimentos/manual, /api/receb-entrega-campos e POST /api/recebimentos/lote (corrige em todas as folhas).
*/
const fsp = require('fs').promises;
const path = require('path');
const crypto = require('crypto');
const {
  ANX_TYPES, RDIR, RID_RE, WEB, audit, chaveSelbRec, ipOf, json, normRec, readJsonBody, txt, withLock, writeJsonAtomic,
} = require('../lib/base');
const config = require('../lib/config'); // valores que mudam, lidos na hora: ANX_MAX
const { canRead } = require('../lib/acesso');
const { owner, readAnx, writeAnx } = require('./coletas');
const mSelbs = () => require('./selbs'); // carregado depois deste (evita ciclo): SELBS_FILE, lerSelbsCad

// ------------------------------------------------------------------ folhas de recebimento (OCR)
// Cada folha: várias linhas (SELB, data, local, CPF, nome). A leitura é feita no navegador;
// o servidor guarda o resultado conferido, a foto original e a imagem retificada (anexos).
const COLS_RECEB = ['selb', 'data', 'local', 'cpf', 'nome'];
const ITENS_RECEB = ['preto', 'azul', 'magenta', 'amarelo', 'caixa']; // cores (azul = ciano) e caixa de manutenção
// mesma regra do navegador para separar vários SELBs numa entrega ("A123, A124")
const RecebOCR = require(path.join(WEB, 'receb-ocr.js'));
function sanitizeFolha(b) {
  const F = {
    titulo: txt(b.titulo, 160), obs: txt(b.obs, 2000), dataFolha: /^\d{4}-\d{2}-\d{2}$/.test(b.dataFolha || '') ? b.dataFolha : '',
    linhas: (Array.isArray(b.linhas) ? b.linhas : []).slice(0, 300).map(l => {
      const o = { n: Math.max(0, Math.min(999, parseInt(l && l.n, 10) || 0)), revisado: !!(l && l.revisado), escrita: !!(l && l.escrita), conf: {} };
      for (const k of COLS_RECEB) o[k] = txt(l && l[k], k === 'local' || k === 'nome' ? 160 : k === 'selb' ? 300 : 40).replace(/[\r\n\t]+/g, ' ').trim();
      o.selb = RecebOCR.juntarSelbs(RecebOCR.separarSelbs(o.selb).map(x => x.toUpperCase().slice(0, 40)).slice(0, 30));
      o.dataIso = /^\d{4}-\d{2}-\d{2}$/.test((l && l.dataIso) || '') ? l.dataIso : '';
      for (const k of COLS_RECEB) { const c = l && l.conf && +l.conf[k]; if (c >= 0 && c <= 100) o.conf[k] = Math.round(c); }
      // leitura original do OCR e motor usado (modo treinamento: compara com o texto conferido)
      o.lido = {};
      if (l && l.lido && typeof l.lido === 'object') for (const k of ['selb', 'data', 'local']) if (l.lido[k] != null) o.lido[k] = txt(l.lido[k], 300);
      o.motor = ['servidor', 'navegador'].includes(l && l.motor) ? l.motor : '';
      // itens entregues (tintas/toners por cor e caixa de manutenção), por SELB da linha
      o.itens = (Array.isArray(l && l.itens) ? l.itens : []).slice(0, 80).map(it => ({
        selb: txt(it && it.selb, 40).toUpperCase().trim(), item: ITENS_RECEB.includes(it && it.item) ? it.item : '',
        qtd: Math.max(1, Math.min(99, parseInt(it && it.qtd, 10) || 1)), tipo: ['tinta', 'toner'].includes(it && it.tipo) ? it.tipo : '',
      })).filter(it => it.item);
      return o;
    }).filter(l => l.escrita || COLS_RECEB.some(k => l[k]) || l.itens.length), // escrita: linha preenchida só com nome/assinatura também conta
    grade: null,
  };
  // posições das linhas na imagem retificada (para mostrar o recorte de cada linha)
  const g = b.grade;
  if (g && Array.isArray(g.linhas) && g.linhas.length <= 400) {
    F.grade = { w: +g.w || 0, h: +g.h || 0, linhas: g.linhas.map(v => Math.max(0, Math.round(+v || 0))), colunas: (Array.isArray(g.colunas) ? g.colunas : []).slice(0, 20).map(v => Math.max(0, Math.round(+v || 0))) };
  }
  return F;
}
const resumoFolha = f => ({
  id: f.id, titulo: f.titulo, dataFolha: f.dataFolha, criadoEm: f.criadoEm, atualizadoEm: f.atualizadoEm, revisao: f.revisao, manual: f.manual ? { hora: f.manual.hora || '' } : false,
  total: f.linhas.length, pendentes: f.linhas.filter(l => !l.revisado).length,
});
async function listFolhas(completo) {
  const names = (await fsp.readdir(RDIR)).filter(n => n.endsWith('.json') && RID_RE.test(n.slice(0, -5)));
  const out = [];
  for (const n of names) {
    try {
      const f = JSON.parse(await fsp.readFile(path.join(RDIR, n), 'utf8'));
      out.push(completo ? { ...resumoFolha(f), linhas: f.linhas } : resumoFolha(f));
    } catch { /* ignora */ }
  }
  return out.sort((a, b) => String(b.criadoEm).localeCompare(String(a.criadoEm)));
}
async function recebRoute(req, res, url, id) {
  if (!canRead(req, url)) { req.resume(); return json(res, 401, { erro: 'Token de leitura necessário.' }); }
  const ip = ipOf(req);
  if (!id) {
    if (req.method === 'GET') return json(res, 200, await listFolhas(url.searchParams.get('linhas') === '1'));
    if (req.method === 'POST') {
      let body;
      try { body = await readJsonBody(req, 500000); } catch { return json(res, 400, { erro: 'Dados inválidos.' }); }
      const agora = new Date();
      const nid = agora.toISOString().slice(0, 10).replace(/-/g, '') + '-' + crypto.randomBytes(3).toString('hex');
      const f = { id: nid, revisao: 1, criadoEm: agora.toISOString(), atualizadoEm: agora.toISOString(), criadoPorIp: ip, ...sanitizeFolha(body) };
      await writeJsonAtomic(path.join(RDIR, nid + '.json'), f);
      await audit({ acao: 'folha_recebimento_criada', folha: nid, linhas: f.linhas.length, ip });
      return json(res, 201, f);
    }
    return json(res, 405, { erro: 'Método não permitido.' });
  }
  if (!RID_RE.test(id)) { req.resume(); return json(res, 400, { erro: 'id de folha inválido' }); }
  const file = path.join(RDIR, id + '.json');
  if (req.method === 'GET') {
    const f = await fsp.readFile(file, 'utf8').catch(() => null);
    return f ? json(res, 200, JSON.parse(f)) : json(res, 404, { erro: 'Folha não encontrada.' });
  }
  if (req.method === 'PUT') {
    let body;
    try { body = await readJsonBody(req, 500000); } catch { return json(res, 400, { erro: 'Dados inválidos.' }); }
    const out = await withLock('receb:' + id, async () => {
      const atual = JSON.parse(await fsp.readFile(file, 'utf8').catch(() => 'null'));
      if (!atual) return null;
      if (body.revisao && +body.revisao !== atual.revisao) return { conflito: atual.revisao };
      await fsp.writeFile(path.join(RDIR, `${id}.r${atual.revisao}.json.bak`), JSON.stringify(atual, null, 2));
      const san = sanitizeFolha(body);
      const novo = { ...atual, ...san, grade: san.grade || atual.grade, id, criadoEm: atual.criadoEm, criadoPorIp: atual.criadoPorIp, revisao: atual.revisao + 1, atualizadoEm: new Date().toISOString() };
      await writeJsonAtomic(file, novo);
      return novo;
    });
    if (!out) return json(res, 404, { erro: 'Folha não encontrada.' });
    if (out.conflito) return json(res, 409, { erro: `A folha foi alterada em outro lugar (revisão ${out.conflito}). Recarregue antes de salvar.` });
    await audit({ acao: 'folha_recebimento_atualizada', folha: id, revisao: out.revisao, ip });
    return json(res, 200, out);
  }
  if (req.method === 'DELETE') {
    // não apaga: renomeia (rastro de auditoria), igual aos anexos
    const ok = await withLock('receb:' + id, async () => fsp.rename(file, file + '.removido').then(() => true, () => false));
    if (!ok) return json(res, 404, { erro: 'Folha não encontrada.' });
    await audit({ acao: 'folha_recebimento_removida', folha: id, ip });
    return json(res, 200, { ok: true });
  }
  json(res, 405, { erro: 'Método não permitido.' });
}

// ------------------------------------------------------------------ entregas manuais (assinadas no celular)
// Uma entrega manual vira uma "folha" de uma linha (local, SELB, data, itens, quem recebeu) com manual: {...}:
// campos personalizados, assinatura desenhada na tela (PNG) e fotos opcionais (anexos da folha).
const CAMPOS_FILE = path.join(RDIR, 'entrega-campos.json');
const TIPOS_CAMPO_ENTREGA = ['texto', 'texto_longo', 'numero', 'data', 'lista', 'sim_nao'];
const CAMPOS_PADRAO = {
  recebedor: { ativo: true, obrigatorio: true, rotulo: 'Nome de quem recebeu' },
  documento: { ativo: false, obrigatorio: false, rotulo: 'CPF / matrícula' },
  assinatura: { obrigatoria: true },
  fotos: { ativo: true, max: 4 },
  termo: 'Declaro que recebi os itens acima em perfeito estado.',
  campos: [],
};
async function lerCamposEntrega() {
  let c = {};
  try { c = JSON.parse(await fsp.readFile(CAMPOS_FILE, 'utf8')); } catch { /* padrão */ }
  return { ...CAMPOS_PADRAO, ...c, recebedor: { ...CAMPOS_PADRAO.recebedor, ...(c.recebedor || {}) }, documento: { ...CAMPOS_PADRAO.documento, ...(c.documento || {}) },
    assinatura: { ...CAMPOS_PADRAO.assinatura, ...(c.assinatura || {}) }, fotos: { ...CAMPOS_PADRAO.fotos, ...(c.fotos || {}) } };
}
function sanitizeCamposEntrega(b) {
  const lim = (v, n) => txt(v, n).replace(/[\r\n\t]+/g, ' ').trim();
  const fixo = (o, pad) => ({ ativo: o ? !!o.ativo : pad.ativo, obrigatorio: o ? !!o.obrigatorio && !!o.ativo : pad.obrigatorio, rotulo: lim(o && o.rotulo, 60) || pad.rotulo });
  const ids = new Set();
  return {
    recebedor: fixo(b.recebedor, CAMPOS_PADRAO.recebedor), documento: fixo(b.documento, CAMPOS_PADRAO.documento),
    assinatura: { obrigatoria: !!(b.assinatura && b.assinatura.obrigatoria) },
    fotos: { ativo: !!(b.fotos && b.fotos.ativo), max: Math.max(1, Math.min(10, parseInt(b.fotos && b.fotos.max, 10) || 4)) },
    termo: txt(b.termo, 500).trim(),
    campos: (Array.isArray(b.campos) ? b.campos : []).slice(0, 30).map(c => {
      let id = c && typeof c.id === 'string' && /^[a-z0-9]{6,12}$/.test(c.id) ? c.id : crypto.randomBytes(4).toString('hex');
      if (ids.has(id)) id = crypto.randomBytes(4).toString('hex');
      ids.add(id);
      return { id, rotulo: lim(c && c.rotulo, 60), tipo: TIPOS_CAMPO_ENTREGA.includes(c && c.tipo) ? c.tipo : 'texto', obrigatorio: !!(c && c.obrigatorio), ativo: c ? c.ativo !== false : true,
        opcoes: (Array.isArray(c && c.opcoes) ? c.opcoes : []).map(o => lim(o, 60)).filter(Boolean).slice(0, 30) };
    }).filter(c => c.rotulo),
  };
}
async function camposEntregaRoute(req, res, url) {
  if (!canRead(req, url)) { req.resume(); return json(res, 401, { erro: 'Token de leitura necessário.' }); }
  if (req.method === 'GET') return json(res, 200, await lerCamposEntrega());
  if (req.method !== 'PUT') { req.resume(); return json(res, 405, { erro: 'Método não permitido.' }); }
  let b; try { b = await readJsonBody(req, 50000); } catch { return json(res, 400, { erro: 'Dados inválidos.' }); }
  const c = sanitizeCamposEntrega(b || {});
  await writeJsonAtomic(CAMPOS_FILE, c);
  await audit({ acao: 'entrega_campos', campos: c.campos.map(x => x.rotulo), ip: ipOf(req) });
  return json(res, 200, c);
}
// grava uma imagem (data URL) como anexo da folha
async function salvarImagemAnexo(o, dataUrl, nome, legenda, ip) {
  const m = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
  if (!m) return null;
  const buf = Buffer.from(m[2], 'base64');
  if (!buf.length || buf.length > config.ANX_MAX) return null;
  await fsp.mkdir(o.dir, { recursive: true });
  const aid = crypto.randomBytes(6).toString('hex'), ext = ANX_TYPES[m[1]];
  await fsp.writeFile(path.join(o.dir, aid + ext), buf);
  const meta = { aid, nome: nome + ext, legenda, tipo: m[1], tamanho: buf.length, sha256: crypto.createHash('sha256').update(buf).digest('hex').toUpperCase(),
    modificado: '', capturada: '', enviadoEm: new Date().toISOString(), ip };
  await withLock(o.chave, async () => { const l = await readAnx(o); l.push(meta); await writeAnx(o, l); });
  return meta;
}
async function entregaManualRoute(req, res, url) {
  if (!canRead(req, url)) { req.resume(); return json(res, 401, { erro: 'Token de leitura necessário.' }); }
  if (req.method !== 'POST') { req.resume(); return json(res, 405, { erro: 'Método não permitido.' }); }
  // limite do corpo: as fotos permitidas + a assinatura, em base64 (antes eram sempre 12 anexos inteiros, ~300 MB na memória)
  const cfg = await lerCamposEntrega();
  const maxCorpo = Math.min(12, (cfg.fotos.ativo ? cfg.fotos.max : 0) + 1) * Math.ceil(config.ANX_MAX * 4 / 3) + 1048576;
  let b; try { b = await readJsonBody(req, maxCorpo); } catch { return json(res, 413, { erro: 'Entrega grande demais (fotos). Use menos fotos.' }); }
  const ip = ipOf(req);
  const lim = (v, n) => txt(v, n).replace(/[\r\n\t]+/g, ' ').trim();
  // reenvio da fila offline: a mesma entrega (idCliente) não é gravada duas vezes
  const idCliente = /^[A-Za-z0-9-]{8,64}$/.test(b.idCliente || '') ? b.idCliente : '';
  const jaGravada = async () => {
    if (idCliente) for (const f of await listFolhas(false)) if (f.manual) {
      const full = JSON.parse(await fsp.readFile(path.join(RDIR, f.id + '.json'), 'utf8').catch(() => 'null'));
      if (full && full.manual && full.manual.idCliente === idCliente) return full;
    }
    return null;
  };
  const local = lim(b.local, 160), selb = RecebOCR.juntarSelbs(RecebOCR.separarSelbs(lim(b.selb, 300)).map(x => x.toUpperCase().slice(0, 40)).slice(0, 30));
  const dataIso = /^\d{4}-\d{2}-\d{2}$/.test(b.dataIso || '') ? b.dataIso : new Date().toISOString().slice(0, 10);
  const recebedor = lim(b.recebedor, 160), documento = lim(b.documento, 40);
  const hora = /^([01]\d|2[0-3]):[0-5]\d$/.test(b.hora || '') ? b.hora : '';
  const erros = [];
  if (!local) erros.push('local');
  if (!selb) erros.push('SELB');
  if (cfg.recebedor.ativo && cfg.recebedor.obrigatorio && !recebedor) erros.push(cfg.recebedor.rotulo);
  if (cfg.documento.ativo && cfg.documento.obrigatorio && !documento) erros.push(cfg.documento.rotulo);
  if (cfg.assinatura.obrigatoria && !/^data:image\/png;base64,/.test(b.assinatura || '')) erros.push('assinatura');
  const campos = {};
  for (const c of cfg.campos.filter(x => x.ativo)) {
    let v = b.campos && b.campos[c.id];
    v = c.tipo === 'sim_nao' ? (v === true || v === 'sim' ? 'sim' : v === false || v === 'nao' ? 'não' : '') : txt(v, c.tipo === 'texto_longo' ? 2000 : 300).trim();
    if (c.tipo === 'lista' && v && c.opcoes.length && !c.opcoes.includes(v)) v = '';
    if (c.obrigatorio && !v) erros.push(c.rotulo);
    if (v) campos[c.id] = { rotulo: c.rotulo, valor: v };
  }
  if (erros.length) return json(res, 400, { erro: 'Preencha: ' + erros.join(', ') + '.' });
  const agora = new Date();
  const nid = agora.toISOString().slice(0, 10).replace(/-/g, '') + '-' + crypto.randomBytes(3).toString('hex');
  const [a, m, d] = dataIso.split('-');
  const linha = sanitizeFolha({ linhas: [{ n: 1, revisado: true, escrita: true, local, selb, data: `${d}/${m}/${a}`, dataIso, nome: recebedor, cpf: documento, itens: b.itens }] }).linhas[0];
  const f = {
    id: nid, revisao: 1, criadoEm: agora.toISOString(), atualizadoEm: agora.toISOString(), criadoPorIp: ip,
    titulo: `Entrega manual · ${local}`, obs: txt(b.obs, 2000), dataFolha: dataIso, linhas: [linha], grade: null,
    manual: { idCliente, recebedor, documento, hora, campos, termo: cfg.termo, feitaEm: /^\d{4}-\d{2}-\d{2}T/.test(b.feitaEm || '') ? b.feitaEm.slice(0, 30) : agora.toISOString(), assinatura: '', fotos: [] },
  };
  // conferir e gravar juntos: dois reenvios da mesma entrega ao mesmo tempo (fila offline + clique) não viram duas folhas
  const dup = await withLock('receb-manual', async () => { const j = await jaGravada(); if (!j) await writeJsonAtomic(path.join(RDIR, nid + '.json'), f); return j; });
  if (dup) return json(res, 200, dup);
  const o = owner('receb', nid);
  if (b.assinatura) { const s = await salvarImagemAnexo(o, b.assinatura, 'assinatura', 'Assinatura de quem recebeu', ip); if (s) f.manual.assinatura = s.aid; }
  for (const [i, ft] of (Array.isArray(b.fotos) ? b.fotos : []).slice(0, cfg.fotos.ativo ? cfg.fotos.max : 0).entries()) {
    const s = await salvarImagemAnexo(o, ft && ft.dataUrl, `foto-${i + 1}`, lim(ft && ft.legenda, 300) || `Foto da entrega ${i + 1}`, ip);
    if (s) f.manual.fotos.push(s.aid);
  }
  await writeJsonAtomic(path.join(RDIR, nid + '.json'), f);
  await audit({ acao: 'entrega_manual', folha: nid, local, selb, itens: linha.itens.length, fotos: f.manual.fotos.length, assinada: !!f.manual.assinatura, ip });
  return json(res, 201, f);
}

// troca (ou apaga, com para = '') um valor de local/SELB em todas as folhas.
// Opcional: só nas linhas de um SELB (corrigir o local de um SELB).
async function loteRoute(req, res, url) {
  if (!canRead(req, url)) { req.resume(); return json(res, 401, { erro: 'Token de leitura necessário.' }); }
  if (req.method !== 'POST') { req.resume(); return json(res, 405, { erro: 'Método não permitido.' }); }
  let b;
  try { b = await readJsonBody(req, 20000); } catch { return json(res, 400, { erro: 'Dados inválidos.' }); }
  const campo = b.campo === 'selb' ? 'selb' : b.campo === 'local' ? 'local' : '';
  const de = txt(b.de, 160).trim(), para = txt(b.para, campo === 'local' ? 160 : 40).replace(/[\r\n\t]+/g, ' ').trim();
  const soSelb = txt(b.selb, 40).trim();
  if (campo === 'selb' && RecebOCR.separarSelbs(para).length > 1) return json(res, 400, { erro: 'Corrija um SELB por vez.' });
  if (!campo || !de) return json(res, 400, { erro: 'Informe o campo e o valor a corrigir.' });
  const igual = campo === 'selb' ? (x, y) => chaveSelbRec(x) === chaveSelbRec(y) : (x, y) => normRec(x) === normRec(y);
  const novoValor = campo === 'selb' ? para.toUpperCase() : para;
  const names = (await fsp.readdir(RDIR)).filter(n => n.endsWith('.json') && RID_RE.test(n.slice(0, -5)));
  let linhas = 0, folhas = 0;
  for (const n of names) {
    const id = n.slice(0, -5), file = path.join(RDIR, n);
    const mudou = await withLock('receb:' + id, async () => {
      const original = await fsp.readFile(file, 'utf8').catch(() => 'null');
      const f = JSON.parse(original);
      if (!f) return 0;
      let c = 0;
      for (const l of f.linhas || []) {
        if (!l[campo] || (soSelb && !RecebOCR.temSelb(l.selb, soSelb))) continue;
        if (campo === 'selb') {
          // troca/apaga só o SELB indicado dentro da lista da entrega
          const lista = RecebOCR.separarSelbs(l.selb);
          if (!lista.some(x => igual(x, de))) continue;
          const nova = [];
          for (const x of lista) { const v = igual(x, de) ? novoValor : x; if (v && !nova.some(y => igual(y, v))) nova.push(v); }
          l.selb = RecebOCR.juntarSelbs(nova); c++;
          // itens entregues acompanham o SELB (apagado: os itens dele saem da linha)
          if (Array.isArray(l.itens)) l.itens = l.itens.map(it => igual(it.selb, de) ? { ...it, selb: novoValor } : it).filter(it => it.selb);
          if (!l.selb) l.revisado = false;
          if (l.conf) delete l.conf.selb;
          continue;
        }
        if (!igual(l[campo], de)) continue;
        l[campo] = novoValor; c++;
        if (!novoValor) l.revisado = false; // ficou sem valor: volta para conferência
        if (l.conf) delete l.conf[campo];
      }
      if (!c) return 0;
      // a cópia da revisão anterior é o arquivo como estava (antes as linhas já iam alteradas para o .bak)
      await fsp.writeFile(path.join(RDIR, `${id}.r${f.revisao}.json.bak`), original);
      f.revisao++; f.atualizadoEm = new Date().toISOString();
      await writeJsonAtomic(file, f);
      return c;
    });
    if (mudou) { linhas += mudou; folhas++; }
  }
  // SELB corrigido: o cadastro vai junto (se o SELB certo ainda não tiver cadastro)
  if (campo === 'selb' && novoValor) {
    await withLock('receb-selbs', async () => {
      const db = await mSelbs().lerSelbsCad();
      const velho = db.selbs.find(x => igual(x.selb, de));
      if (velho && !db.selbs.some(x => igual(x.selb, novoValor))) { velho.selb = novoValor; velho.atualizadoEm = new Date().toISOString(); await writeJsonAtomic(mSelbs().SELBS_FILE, db); }
    });
  }
  await audit({ acao: 'recebimentos_lote', campo, de, para: novoValor, selb: soSelb, linhas, folhas, ip: ipOf(req) });
  json(res, 200, { linhas, folhas });
}

Object.assign(module.exports, {
  RecebOCR, camposEntregaRoute, entregaManualRoute, listFolhas, loteRoute, recebRoute,
});
