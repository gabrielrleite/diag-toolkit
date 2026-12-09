'use strict';
/*
  Cadastro de locais (endereço completo, sala dentro de local, categorias) e o mapa.
  - Endereço: CEP (ViaCEP, config.CEP_URL) e busca/posição pelo OpenStreetMap (Nominatim, config.GEOCODER_URL),
    uma consulta por vez e com cache; geocodificação em segundo plano (agendarGeo).
  - Textos personalizáveis da interface (DATA/recebimentos/textos.json).
  Rotas: /api/receb-locais[/:id], /categorias, /padroes, /unificar, /:id/posicao, /api/receb-textos,
  /api/endereco/cep/:cep e /api/endereco/busca.
*/
const fsp = require('fs').promises;
const path = require('path');
const crypto = require('crypto');
const { RDIR, audit, ipOf, json, normRec, quem, readJsonBody, txt, withLock, writeJsonAtomic } = require('../lib/base');
const config = require('../lib/config'); // valores que mudam, lidos na hora: CEP_URL, GEOCODER_URL, GEOCODIFICAR
const { canRead } = require('../lib/acesso');

// ------------------------------------------------------------------ cadastro de locais e correção em lote
const LOCAIS_FILE = path.join(RDIR, 'locais.json');
const LOCID_RE = /^[0-9a-f]{10}$/;
const CATID_RE = /^[0-9a-f]{8}$/;
const CAT_CORES = ['azul', 'verde', 'ambar', 'vermelho', 'violeta', 'rosa', 'ciano', 'cinza'];
async function lerLocais() { try { return JSON.parse(await fsp.readFile(LOCAIS_FILE, 'utf8')); } catch { return { locais: [], removidos: [] }; } }
function sanitizeLocal(b) {
  const t = (k, max) => txt(b && b[k], max).replace(/[\r\n\t]+/g, ' ').trim();
  return {
    nome: t('nome', 160), logradouro: t('logradouro', 200), numero: t('numero', 20), complemento: t('complemento', 120),
    bairro: t('bairro', 120), cidade: t('cidade', 120), uf: t('uf', 2).toUpperCase().replace(/[^A-Z]/g, ''),
    cep: t('cep', 9).replace(/[^\d-]/g, ''), referencia: t('referencia', 300), obs: txt(b && b.obs, 1000),
    pai: LOCID_RE.test(t('pai', 10)) ? t('pai', 10) : '', // sublocal (sala, bloco...) de um local principal
    categoria: CATID_RE.test(t('categoria', 8)) ? t('categoria', 8) : '', // categoria personalizada (Escola, UBS...)
  };
}
// endereço padrão (cidade, UF e CEP do município): preenche os locais novos e orienta as buscas no mapa
function sanitizePadroes(b) {
  const t = (k, max) => txt(b && b[k], max).replace(/[\r\n\t]+/g, ' ').trim();
  const cep = t('cep', 9).replace(/\D/g, '');
  return { cidade: t('cidade', 120), uf: t('uf', 2).toUpperCase().replace(/[^A-Z]/g, ''), cep: cep.length === 8 ? cep.slice(0, 5) + '-' + cep.slice(5) : '' };
}
async function padroesRoute(req, res, ip) {
  if (req.method === 'GET') { req.resume(); return json(res, 200, (await lerLocais()).padroes || { cidade: '', uf: '', cep: '' }); }
  if (req.method !== 'PUT') { req.resume(); return json(res, 405, { erro: 'Método não permitido.' }); }
  let b; try { b = await readJsonBody(req, 5000); } catch { return json(res, 400, { erro: 'Dados inválidos.' }); }
  const P = sanitizePadroes(b);
  if (P.uf && !UFS.has(P.uf)) return json(res, 400, { erro: 'UF inválida.' });
  await withLock('receb-locais', async () => { const db = await lerLocais(); db.padroes = P; await writeJsonAtomic(LOCAIS_FILE, db); });
  await audit({ acao: 'locais_padroes', ...P, ip });
  return json(res, 200, P);
}
// sublocal: um nível só. O principal não pode ser sublocal; quem vira sublocal passa os seus sublocais para o novo principal
function ajustarPai(db, L, id) {
  if (!L.pai) return null;
  const p = db.locais.find(x => x.id === L.pai);
  if (!p || L.pai === id) return 'Local principal inválido.';
  if (p.pai) L.pai = p.pai; // escolheu um sublocal: usa o principal dele
  if (L.pai === id) return 'Local principal inválido.';
  if (id) for (const x of db.locais) if (x.pai === id) x.pai = L.pai;
  return null;
}
async function locaisRoute(req, res, url, id) {
  if (!canRead(req, url)) { req.resume(); return json(res, 401, { erro: 'Token de leitura necessário.' }); }
  const ip = ipOf(req);
  if (id === 'unificar') return unificarLocais(req, res, ip);
  if (id === 'geocodificar') {
    // procura a posição de todos os locais com endereço e sem posição (em segundo plano, 1 por segundo)
    if (req.method !== 'POST') { req.resume(); return json(res, 405, { erro: 'Método não permitido.' }); }
    req.resume();
    if (!config.GEOCODIFICAR) return json(res, 400, { erro: 'Busca de posição desligada (Configurações › Mapa e endereços).' });
    const db = await lerLocais(), ids = db.locais.filter(l => temEndereco(l, db.padroes) && l.lat == null).map(l => l.id);
    ids.forEach(agendarGeo);
    return json(res, 200, { agendados: ids.length });
  }
  if (id === 'categorias') return categoriasRoute(req, res, ip);
  if (id === 'padroes') return padroesRoute(req, res, ip);
  if (id === 'categorizar') return categorizarLocais(req, res, ip);
  if (id && !LOCID_RE.test(id)) { req.resume(); return json(res, 400, { erro: 'id de local inválido' }); }
  if (req.method === 'GET' && !id) return json(res, 200, (await lerLocais()).locais);
  let body = {};
  if (req.method === 'POST' || req.method === 'PUT') {
    try { body = await readJsonBody(req, 20000); } catch { return json(res, 400, { erro: 'Dados inválidos.' }); }
  }
  const out = await withLock('receb-locais', async () => {
    const db = await lerLocais();
    const agora = new Date().toISOString();
    const dup = (nome, exceto) => db.locais.find(l => l.id !== exceto && normRec(l.nome) === normRec(nome));
    if (req.method === 'POST' && !id) {
      const L = sanitizeLocal(body);
      if (!L.nome) return { code: 400, erro: 'Informe o nome do local.' };
      if (dup(L.nome)) return { code: 409, erro: `Já existe o local "${dup(L.nome).nome}".` };
      const ep = ajustarPai(db, L, ''); if (ep) return { code: 400, erro: ep };
      if (L.categoria && !(db.categorias || []).some(c => c.id === L.categoria)) L.categoria = '';
      const novo = { id: crypto.randomBytes(5).toString('hex'), ...L, criadoEm: agora, atualizadoEm: agora };
      db.locais.push(novo); await writeJsonAtomic(LOCAIS_FILE, db);
      if (temEndereco(novo, db.padroes)) agendarGeo(novo.id);
      return { code: 201, obj: novo, audit: { acao: 'local_cadastrado', local: novo.id, nome: novo.nome } };
    }
    const i = db.locais.findIndex(l => l.id === id);
    if (!id || i < 0) return { code: id ? 404 : 405, erro: id ? 'Local não encontrado.' : 'Método não permitido.' };
    if (req.method === 'PUT') {
      const L = sanitizeLocal(body);
      if (!L.nome) return { code: 400, erro: 'Informe o nome do local.' };
      if (dup(L.nome, id)) return { code: 409, erro: `Já existe o local "${dup(L.nome, id).nome}".` };
      const ep = ajustarPai(db, L, id); if (ep) return { code: 400, erro: ep };
      if (L.categoria && !(db.categorias || []).some(c => c.id === L.categoria)) L.categoria = '';
      const antes = db.locais[i];
      db.locais[i] = { ...antes, ...L, atualizadoEm: agora };
      // endereço novo (e posição não marcada à mão): procura a posição de novo
      if (temEndereco(db.locais[i], db.padroes) && (antes.lat == null || chaveEndereco(antes) !== chaveEndereco(db.locais[i])) && !['manual', 'gps'].includes(antes.geoFonte)) agendarGeo(id);
      await writeJsonAtomic(LOCAIS_FILE, db);
      return { code: 200, obj: db.locais[i], audit: { acao: 'local_alterado', local: id, nome: L.nome } };
    }
    if (req.method === 'DELETE') {
      // fica guardado em "removidos" (auditoria); as entregas não são alteradas
      const [rem] = db.locais.splice(i, 1);
      for (const x of db.locais) if (x.pai === id) x.pai = ''; // sublocais viram locais principais
      db.removidos = [...(db.removidos || []), { ...rem, removidoEm: agora, removidoPorIp: ip }];
      await writeJsonAtomic(LOCAIS_FILE, db);
      return { code: 200, obj: { ok: true }, audit: { acao: 'local_removido', local: id, nome: rem.nome } };
    }
    return { code: 405, erro: 'Método não permitido.' };
  });
  if (out.audit) await audit({ ...out.audit, ip });
  return json(res, out.code, out.erro ? { erro: out.erro } : out.obj);
}

// categorias dos locais (personalizáveis): GET lista; PUT grava a lista inteira [{id?, nome, cor}].
// Categoria removida sai dos locais que a usavam.
async function categoriasRoute(req, res, ip) {
  if (req.method === 'GET') return json(res, 200, (await lerLocais()).categorias || []);
  if (req.method !== 'PUT') { req.resume(); return json(res, 405, { erro: 'Método não permitido.' }); }
  let b; try { b = await readJsonBody(req, 50000); } catch { return json(res, 400, { erro: 'Dados inválidos.' }); }
  const lista = (Array.isArray(b) ? b : Array.isArray(b && b.categorias) ? b.categorias : []).slice(0, 100);
  const out = await withLock('receb-locais', async () => {
    const db = await lerLocais(), novas = [];
    for (const c of lista) {
      const nome = txt(c && c.nome, 60).replace(/[\r\n\t]+/g, ' ').trim();
      if (!nome) continue;
      if (novas.some(x => normRec(x.nome) === normRec(nome))) return { erro: `Categoria repetida: "${nome}".` };
      const id = CATID_RE.test(c.id) && (db.categorias || []).some(x => x.id === c.id) ? c.id : crypto.randomBytes(4).toString('hex');
      novas.push({ id, nome, cor: CAT_CORES.includes(c.cor) ? c.cor : CAT_CORES[novas.length % CAT_CORES.length] });
    }
    const ids = new Set(novas.map(c => c.id));
    let limpos = 0;
    for (const l of db.locais) if (l.categoria && !ids.has(l.categoria)) { l.categoria = ''; limpos++; }
    db.categorias = novas;
    await writeJsonAtomic(LOCAIS_FILE, db);
    return { categorias: novas, limpos };
  });
  if (out.erro) return json(res, 400, { erro: out.erro });
  await audit({ acao: 'locais_categorias', categorias: out.categorias.map(c => c.nome), ip });
  return json(res, 200, out.categorias);
}
// define a categoria de vários locais de uma vez (nomes sem cadastro são cadastrados)
async function categorizarLocais(req, res, ip) {
  if (req.method !== 'POST') { req.resume(); return json(res, 405, { erro: 'Método não permitido.' }); }
  let b; try { b = await readJsonBody(req, 50000); } catch { return json(res, 400, { erro: 'Dados inválidos.' }); }
  const nomes = [...new Set((Array.isArray(b.nomes) ? b.nomes : []).map(v => txt(v, 160).replace(/[\r\n\t]+/g, ' ').trim()).filter(Boolean))].slice(0, 500);
  const cat = txt(b.categoria, 8);
  if (!nomes.length) return json(res, 400, { erro: 'Selecione ao menos um local.' });
  const out = await withLock('receb-locais', async () => {
    const db = await lerLocais(), agora = new Date().toISOString();
    if (cat && !(db.categorias || []).some(c => c.id === cat)) return { erro: 'Categoria não encontrada.' };
    for (const nome of nomes) {
      let L = db.locais.find(l => normRec(l.nome) === normRec(nome));
      if (!L) { L = { id: crypto.randomBytes(5).toString('hex'), ...sanitizeLocal({ nome }), criadoEm: agora }; db.locais.push(L); }
      L.categoria = cat; L.atualizadoEm = agora;
    }
    await writeJsonAtomic(LOCAIS_FILE, db);
    return { n: nomes.length };
  });
  if (out.erro) return json(res, 400, { erro: out.erro });
  await audit({ acao: 'locais_categorizados', categoria: cat, nomes, ip });
  return json(res, 200, out);
}

// textos da aba Recebimentos e submenus (títulos, abas, ajudas) personalizados; vazio = texto padrão
const TEXTOS_FILE = path.join(RDIR, 'textos.json');
async function textosRoute(req, res, url) {
  if (!canRead(req, url)) { req.resume(); return json(res, 401, { erro: 'Token de leitura necessário.' }); }
  if (req.method === 'GET') { try { return json(res, 200, JSON.parse(await fsp.readFile(TEXTOS_FILE, 'utf8'))); } catch { return json(res, 200, {}); } }
  if (req.method !== 'PUT') { req.resume(); return json(res, 405, { erro: 'Método não permitido.' }); }
  let b; try { b = await readJsonBody(req, 100000); } catch { return json(res, 400, { erro: 'Dados inválidos.' }); }
  const out = {};
  for (const [k, v] of Object.entries(b && typeof b === 'object' ? b : {}).slice(0, 200)) {
    if (!/^[a-z]+\.[a-zA-Z]+$/.test(k) || k.length > 60 || typeof v !== 'string') continue;
    const t = v.replace(/\r/g, '').trim().slice(0, 1000);
    if (t) out[k] = t;
  }
  await writeJsonAtomic(TEXTOS_FILE, out);
  await audit({ acao: 'recebimentos_textos', chaves: Object.keys(out), ip: ipOf(req) });
  return json(res, 200, out);
}

// garante cadastro para os nomes de local informados (ex.: local vinculado no cadastro do SELB); devolve os criados
async function garantirLocais(nomes) {
  nomes = [...new Set(nomes.map(n => String(n || '').trim()).filter(Boolean))];
  if (!nomes.length) return [];
  return withLock('receb-locais', async () => {
    const db = await lerLocais(), agora = new Date().toISOString(), criados = [];
    for (const nome of nomes) {
      if (db.locais.some(l => normRec(l.nome) === normRec(nome))) continue;
      const n = { id: crypto.randomBytes(5).toString('hex'), ...sanitizeLocal({ nome }), criadoEm: agora, atualizadoEm: agora };
      db.locais.push(n); criados.push(n.nome);
    }
    if (criados.length) await writeJsonAtomic(LOCAIS_FILE, db);
    return criados;
  });
}

// ---- posição dos locais no mapa (latitude/longitude)
// Pelo endereço: OpenStreetMap (Nominatim), uma consulta por segundo, sem chave (GEOCODIFICAR=0 desliga;
// GEOCODER_URL troca o serviço). Ou marcada à mão no mapa / pelo GPS do celular (essas não são trocadas sozinhas).
// sem cidade no local, vale a cidade do endereço padrão (pad)
const temEndereco = (L, pad) => !!(L && (L.logradouro || L.cep) && (L.cidade || L.cep || (pad && pad.cidade)));
const comPadroes = (L, pad) => pad ? { ...L, cidade: L.cidade || pad.cidade || '', uf: L.uf || (L.cidade && L.cidade !== pad.cidade ? '' : pad.uf) || '' } : L;
// OpenStreetMap (Nominatim): no máximo 1 consulta por segundo, para todos os usos (fila, busca, mapa)
let nomiCadeia = Promise.resolve(), nomiUltimo = 0;
function nominatim(u) {
  const vez = nomiCadeia.then(async () => {
    const espera = nomiUltimo + 1100 - Date.now();
    if (espera > 0) await new Promise(ok => setTimeout(ok, espera));
    nomiUltimo = Date.now();
  });
  nomiCadeia = vez.catch(() => {});
  return vez.then(async () => {
    const r = await fetch(u, { headers: { 'User-Agent': 'CentralDiag/1.0 (servidor interno de TI)' }, signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw new Error('serviço de mapas ' + r.status);
    return r.json();
  });
}
const chaveEndereco = L => normRec([L.logradouro, L.numero, L.bairro, L.cidade, L.uf, L.cep].join(' '));
async function geocodificar(L, pad) {
  L = comPadroes(L, pad);
  const tentar = async params => {
    const u = new URL(config.GEOCODER_URL);
    for (const [k, v] of Object.entries({ format: 'jsonv2', limit: '1', countrycodes: 'br', 'accept-language': 'pt-BR', addressdetails: '1', ...params })) if (v) u.searchParams.set(k, v);
    const j = await nominatim(u);
    if (!j || !j[0]) return null;
    // busca pelo endereço: rua e número vieram de quem digitou; o mapa só completa bairro, cidade, UF e CEP
    const { logradouro, numero, ...partes } = partesEndereco(j[0].address);
    return { lat: +(+j[0].lat).toFixed(6), lon: +(+j[0].lon).toFixed(6), achado: j[0].display_name || '', partes };
  };
  // endereço completo; se não achar, sem o número; por fim só CEP/cidade (fica no centro da rua/cidade)
  const rua = [L.logradouro, L.numero].filter(Boolean).join(', ');
  return (L.logradouro && await tentar({ street: [L.numero, L.logradouro].filter(Boolean).join(' '), city: L.cidade, state: L.uf, postalcode: L.cep }))
    || (L.logradouro && await tentar({ q: [rua, L.bairro, L.cidade, L.uf].filter(Boolean).join(', ') }))
    || (L.logradouro && await tentar({ street: L.logradouro, city: L.cidade, state: L.uf }))
    || await tentar({ postalcode: L.cep, city: L.cidade, state: L.uf });
}
// endereço do OpenStreetMap -> campos do cadastro (rua, número, bairro, cidade, UF, CEP)
const UFS = new Set('AC AL AP AM BA CE DF ES GO MA MT MS MG PA PB PR PE PI RJ RN RS RO RR SC SP SE TO'.split(' '));
function partesEndereco(a) {
  if (!a || typeof a !== 'object') return {};
  const uf = String(a['ISO3166-2-lvl4'] || '').replace(/^BR-/, '');
  const cep = String(a.postcode || '').replace(/\D/g, '');
  const p = {
    logradouro: a.road || a.pedestrian || a.footway || a.residential || '', numero: a.house_number || '',
    bairro: a.suburb || a.neighbourhood || a.quarter || a.city_district || '', cidade: a.city || a.town || a.village || a.municipality || '',
    uf: UFS.has(uf) ? uf : '', cep: cep.length === 8 ? cep.slice(0, 5) + '-' + cep.slice(5) : '',
  };
  return Object.fromEntries(Object.entries(p).filter(([, v]) => v).map(([k, v]) => [k, String(v).slice(0, 200)]));
}
// completa só os campos vazios do local (nunca troca o que foi digitado)
function completarVazios(L, partes) {
  const feitos = [];
  for (const [k, v] of Object.entries(partes || {})) if (v && !String(L[k] || '').trim()) { L[k] = v; feitos.push(k); }
  return feitos;
}
// posição -> endereço (marcada no mapa / GPS do celular)
async function enderecoDaPosicao(lat, lon) {
  const u = new URL(config.GEOCODER_URL.replace(/\/search\/?$/, '/reverse'));
  for (const [k, v] of Object.entries({ format: 'jsonv2', lat, lon, zoom: '18', addressdetails: '1', 'accept-language': 'pt-BR' })) u.searchParams.set(k, v);
  const j = await nominatim(u);
  return j && j.address ? partesEndereco(j.address) : {};
}
// CEP -> endereço (ViaCEP, base dos Correios); guardado em memória
const cepCache = new Map();
async function buscarCep(cep) {
  const d = String(cep || '').replace(/\D/g, '');
  if (d.length !== 8) throw new Error('CEP deve ter 8 números.');
  if (cepCache.has(d)) return cepCache.get(d);
  const r = await fetch(config.CEP_URL.replace('{cep}', d), { headers: { 'User-Agent': 'CentralDiag/1.0' }, signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw new Error('consulta do CEP ' + r.status);
  const j = await r.json();
  if (!j || j.erro) return null;
  const res = Object.fromEntries(Object.entries({ cep: d.slice(0, 5) + '-' + d.slice(5), logradouro: j.logradouro, bairro: j.bairro, cidade: j.localidade, uf: UFS.has(j.uf) ? j.uf : '', complemento: '' })
    .filter(([, v]) => v).map(([k, v]) => [k, String(v).slice(0, 200)]));
  if (cepCache.size > 2000) cepCache.clear();
  cepCache.set(d, res);
  return res;
}
async function cepRoute(req, res, url, cep) {
  req.resume();
  if (!canRead(req, url)) return json(res, 401, { erro: 'Token de leitura necessário.' });
  try {
    const r = await buscarCep(cep);
    return r ? json(res, 200, r) : json(res, 404, { erro: 'CEP não encontrado.' });
  } catch (e) { return json(res, /8 números/.test(e.message) ? 400 : 502, { erro: e.message }); }
}

// busca pelo nome do lugar (escola, UBS, prefeitura...): GET /api/endereco/busca?q=nome[&cidade=&uf=][&todo=1]
// Só na cidade informada (a do formulário; vazia = a do endereço padrão): os resultados de outras cidades são descartados.
// todo=1 (ou sem cidade nenhuma): Brasil todo. Guardado em memória.
const buscaCache = new Map();
async function buscarLugar(q, area, todo) {
  const cidade = !todo && area && area.cidade ? area.cidade : '', uf = cidade ? area.uf || '' : '';
  const k = normRec([q, cidade, uf, todo ? 'todo' : ''].join(' '));
  if (buscaCache.has(k)) return buscaCache.get(k);
  const tentar = async (texto, limite) => {
    const u = new URL(config.GEOCODER_URL);
    for (const [c, v] of Object.entries({ format: 'jsonv2', limit: String(limite), countrycodes: 'br', 'accept-language': 'pt-BR', addressdetails: '1', q: texto })) u.searchParams.set(c, v);
    const j = await nominatim(u);
    return (Array.isArray(j) ? j : []).filter(x => x && x.lat && x.lon).map(x => ({
      nome: String(x.name || String(x.display_name || '').split(',')[0] || '').slice(0, 160), endereco: String(x.display_name || '').slice(0, 300),
      tipo: String(x.type || '').slice(0, 40), lat: +(+x.lat).toFixed(6), lon: +(+x.lon).toFixed(6), partes: partesEndereco(x.address),
    }));
  };
  let out;
  if (cidade) {
    const nc = normRec(cidade);
    const naCidade = x => (x.partes.cidade ? normRec(x.partes.cidade) === nc : (' ' + normRec(x.endereco) + ' ').includes(' ' + nc + ' '))
      && (!uf || !x.partes.uf || x.partes.uf === uf);
    const todos = await tentar([q, cidade, uf].filter(Boolean).join(', '), 10), lista = todos.filter(naCidade).slice(0, 6);
    out = { resultados: lista, cidade, uf, restrito: true, descartados: todos.length - lista.length };
  } else out = { resultados: await tentar(q, 6), cidade: '', uf: '', restrito: false, descartados: 0 };
  if (buscaCache.size > 500) buscaCache.clear();
  buscaCache.set(k, out);
  return out;
}
async function buscaLugarRoute(req, res, url) {
  req.resume();
  if (!canRead(req, url)) return json(res, 401, { erro: 'Token de leitura necessário.' });
  if (!config.GEOCODIFICAR) return json(res, 400, { erro: 'Busca no mapa desligada (Configurações › Mapa e endereços).' });
  const limpa = (k, n) => txt(url.searchParams.get(k), n).replace(/[\r\n\t]+/g, ' ').trim();
  const q = limpa('q', 160);
  if (q.length < 3) return json(res, 400, { erro: 'Digite ao menos 3 letras.' });
  // cidade do formulário; vazia = endereço padrão
  const cidade = limpa('cidade', 120), ufQ = limpa('uf', 2).toUpperCase();
  const area = cidade ? { cidade, uf: UFS.has(ufQ) ? ufQ : '' } : (await lerLocais()).padroes;
  try { return json(res, 200, await buscarLugar(q, area, url.searchParams.get('todo') === '1')); }
  catch (e) { return json(res, 502, { erro: 'O serviço de mapas não respondeu (' + e.message + ').' }); }
}

const geo = { fila: [], rodando: false };
function agendarGeo(id) { if (config.GEOCODIFICAR && !geo.fila.includes(id)) { geo.fila.push(id); processarGeo(); } }
async function processarGeo() {
  if (quem.getStore()) return quem.exit(() => processarGeo()); // tarefa automática: não leva o usuário do pedido que a disparou
  if (geo.rodando) return;
  geo.rodando = true;
  try {
    while (geo.fila.length) {
      // lê depois de quem está gravando (agendarGeo é chamado no meio da gravação do local)
      const id = geo.fila.shift(), db0 = await withLock('receb-locais', lerLocais), L = db0.locais.find(l => l.id === id);
      if (!L || !temEndereco(L, db0.padroes) || ['manual', 'gps'].includes(L.geoFonte)) continue;
      let r = null;
      try { r = await geocodificar(L, db0.padroes); } catch (e) { console.error('posição do local:', e.message); }
      await withLock('receb-locais', async () => {
        const db = await lerLocais(), x = db.locais.find(l => l.id === id);
        if (!x || ['manual', 'gps'].includes(x.geoFonte)) return;
        Object.assign(x, r ? { lat: r.lat, lon: r.lon, geoFonte: 'endereco', geoAchado: r.achado.slice(0, 300) } : { lat: null, lon: null, geoFonte: 'nao-achado', geoAchado: '' }, { geoEm: new Date().toISOString() });
        if (r) completarVazios(x, r.partes); // CEP, bairro, UF... que faltavam
        x.geoEndereco = chaveEndereco(x);
        await writeJsonAtomic(LOCAIS_FILE, db);
      });
    }
  } finally { geo.rodando = false; }
}
// posição marcada à mão/GPS ({lat, lon, fonte}) ou nova busca pelo endereço ({buscar: true})
async function posicaoLocalRoute(req, res, url, id) {
  if (!canRead(req, url)) { req.resume(); return json(res, 401, { erro: 'Token de leitura necessário.' }); }
  if (req.method !== 'POST') { req.resume(); return json(res, 405, { erro: 'Método não permitido.' }); }
  let b; try { b = await readJsonBody(req, 5000); } catch { return json(res, 400, { erro: 'Dados inválidos.' }); }
  let novo, partes = {};
  if (b.buscar) {
    const db0 = await lerLocais(), L = db0.locais.find(l => l.id === id);
    if (!L) return json(res, 404, { erro: 'Local não encontrado.' });
    if (!config.GEOCODIFICAR) return json(res, 400, { erro: 'Busca de posição desligada (Configurações › Mapa e endereços).' });
    if (!temEndereco(L, db0.padroes)) return json(res, 400, { erro: 'Preencha o endereço (rua e cidade, ou CEP) para buscar a posição.' });
    let r; try { r = await geocodificar(L, db0.padroes); } catch (e) { return json(res, 502, { erro: 'O serviço de mapas não respondeu (' + e.message + ').' }); }
    if (!r) return json(res, 404, { erro: 'Endereço não encontrado no mapa. Marque a posição à mão (arraste o marcador) ou use a localização do celular no local.' });
    novo = { lat: r.lat, lon: r.lon, geoFonte: 'endereco', geoAchado: r.achado.slice(0, 300) };
    partes = r.partes;
  } else if (b.limpar) {
    novo = { lat: null, lon: null, geoFonte: '', geoAchado: '' };
  } else {
    const lat = +b.lat, lon = +b.lon;
    if (!(Math.abs(lat) <= 90 && Math.abs(lon) <= 180) || (!lat && !lon)) return json(res, 400, { erro: 'Posição inválida.' });
    novo = { lat: +lat.toFixed(6), lon: +lon.toFixed(6), geoFonte: b.fonte === 'gps' ? 'gps' : 'manual', geoAchado: txt(b.achado, 300) };
    // escolhido na busca pelo nome: o endereço já veio junto; senão, o endereço do ponto marcado
    // (para completar o cadastro); sem serviço de mapas, segue sem ele
    if (b.partes && typeof b.partes === 'object') { const sp = sanitizeLocal({ nome: '-', ...b.partes }); partes = Object.fromEntries(['logradouro', 'numero', 'bairro', 'cidade', 'uf', 'cep'].filter(k => sp[k]).map(k => [k, sp[k]])); }
    else if (config.GEOCODIFICAR) partes = await enderecoDaPosicao(novo.lat, novo.lon).catch(() => ({}));
  }
  const out = await withLock('receb-locais', async () => {
    const db = await lerLocais(), x = db.locais.find(l => l.id === id);
    if (!x) return null;
    Object.assign(x, novo, { geoEm: new Date().toISOString() });
    // completa os campos vazios do endereço com o que o mapa achou (o digitado nunca é trocado)
    const completados = b.completar === false ? [] : completarVazios(x, partes);
    x.geoEndereco = chaveEndereco(x);
    await writeJsonAtomic(LOCAIS_FILE, db);
    return { ...x, completados, achadoPartes: partes };
  });
  if (!out) return json(res, 404, { erro: 'Local não encontrado.' });
  await audit({ acao: 'local_posicao', local: id, fonte: out.geoFonte, completados: out.completados, ip: ipOf(req) });
  return json(res, 200, out);
}

// unificar: os locais escolhidos viram sublocais (salas, blocos...) de um local principal.
// Nomes sem cadastro são cadastrados; as entregas não mudam (continuam com o nome da sala).
async function unificarLocais(req, res, ip) {
  if (req.method !== 'POST') { req.resume(); return json(res, 405, { erro: 'Método não permitido.' }); }
  let b; try { b = await readJsonBody(req, 50000); } catch { return json(res, 400, { erro: 'Dados inválidos.' }); }
  const limpa = v => txt(v, 160).replace(/[\r\n\t]+/g, ' ').trim();
  const principal = limpa(b.principal);
  const subs = [...new Set((Array.isArray(b.sublocais) ? b.sublocais : []).map(limpa).filter(n => n && normRec(n) !== normRec(principal)))].slice(0, 500);
  if (!principal || !subs.length) return json(res, 400, { erro: 'Informe o local principal e ao menos um sublocal.' });
  const out = await withLock('receb-locais', async () => {
    const db = await lerLocais(), agora = new Date().toISOString();
    const achar = nome => db.locais.find(l => normRec(l.nome) === normRec(nome));
    const criar = nome => { const n = { id: crypto.randomBytes(5).toString('hex'), ...sanitizeLocal({ nome }), criadoEm: agora, atualizadoEm: agora }; db.locais.push(n); return n; };
    const P = achar(principal) || criar(principal);
    if (P.pai) { P.pai = ''; P.atualizadoEm = agora; } // era sala de outro: vira principal
    for (const nome of subs) {
      const L = achar(nome) || criar(nome);
      for (const x of db.locais) if (x.pai === L.id) x.pai = P.id; // as salas dele passam para o novo principal
      L.pai = P.id; L.atualizadoEm = agora;
    }
    await writeJsonAtomic(LOCAIS_FILE, db);
    return { principal: P, n: subs.length };
  });
  await audit({ acao: 'locais_unificados', principal: out.principal.nome, sublocais: subs, ip });
  return json(res, 200, out);
}

Object.assign(module.exports, {
  buscaLugarRoute, cepRoute, garantirLocais, lerLocais, locaisRoute, posicaoLocalRoute, textosRoute,
});
