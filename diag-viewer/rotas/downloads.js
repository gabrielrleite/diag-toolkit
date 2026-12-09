'use strict';
/*
  Downloads personalizados (Configurações › Downloads): pacotes .zip enviados pelo administrador, com trechos
  de .bat editáveis e interface (textos e cores) dos scripts PowerShell com janela; o visitante só vê os
  liberados. Dados em DATA/downloads/<id>/. Rotas: /api/downloads[/:id][/pacote|arquivo|trechos|baixar|interface].
*/
const fs = require('fs');
const fsp = require('fs').promises;
const path = require('path');
const crypto = require('crypto');
const { DATA, SEC, arquivo, audit, criarZip, hdr, ipOf, json, readJsonBody, txt, writeJsonAtomic } = require('../lib/base');
const config = require('../lib/config'); // valores que mudam, lidos na hora: MAX_BYTES

// ------------------------------------------------------------------ downloads personalizados
// Pacotes enviados pela interface (ex.: instalador do Office que baixa do site oficial): ficam extraídos em
// DATA_DIR/downloads/<id>/arquivos, com meta.json (nome, descrição, trechos editados). Trechos de .bat/.cmd
// (o conteúdo de um rótulo, ex.: ":ativador") podem ser alterados pela interface; o .zip é montado na hora.
const zipler = require('../zipler');
const interfacePs1 = require('../interface-ps1');
// primeiro .ps1 do pacote com a janela em XAML (interface editável)
async function dlInterface(id) {
  for (const a of (await dlListarArquivos(id)).filter(x => /\.ps1$/i.test(x.nome) && x.bytes < 5 * 1048576)) {
    const t = await fsp.readFile(path.join(dlArqs(id), ...a.nome.split('/')), 'utf8');
    const r = interfacePs1.analisar(t);
    if (r) return { arquivo: a.nome, ...r };
  }
  return null;
}
const DL_DIR = path.join(DATA, 'downloads'), DL_ID = /^[0-9a-f]{10}$/;
const dlPasta = id => path.join(DL_DIR, id), dlArqs = id => path.join(DL_DIR, id, 'arquivos');
async function dlMeta(id) { try { return JSON.parse(await fsp.readFile(path.join(dlPasta(id), 'meta.json'), 'utf8')); } catch { return null; } }
const dlGravar = m => writeJsonAtomic(path.join(dlPasta(m.id), 'meta.json'), m);
async function dlListarArquivos(id) {
  const raiz = dlArqs(id), out = [];
  for (const e of await fsp.readdir(raiz, { recursive: true, withFileTypes: true }).catch(() => [])) {
    if (!e.isFile()) continue;
    const f = path.join(e.parentPath || e.path, e.name), st = await fsp.stat(f);
    out.push({ nome: path.relative(raiz, f).split(path.sep).join('/'), bytes: st.size });
  }
  return out.sort((a, b) => a.nome.localeCompare(b.nome));
}
// recebe o corpo cru (arquivo) com limite de tamanho
function receberArquivo(req, limite) {
  return new Promise((ok, erro) => {
    if (+req.headers['content-length'] > limite) { req.resume(); return erro(Object.assign(new Error(`Arquivo maior que ${Math.round(limite / 1048576)} MB.`), { codigo: 413 })); }
    const partes = []; let n = 0;
    req.on('data', c => { n += c.length; if (n > limite) { req.destroy(); erro(Object.assign(new Error(`Arquivo maior que ${Math.round(limite / 1048576)} MB.`), { codigo: 413 })); } else partes.push(c); });
    req.on('end', () => ok(Buffer.concat(partes))); req.on('error', erro);
  });
}
async function dlGravarArquivos(id, arquivos, limpar) {
  const raiz = dlArqs(id);
  if (limpar) await fsp.rm(raiz, { recursive: true, force: true });
  for (const a of arquivos) {
    const f = path.join(raiz, ...a.nome.split('/'));
    if (!f.startsWith(raiz + path.sep)) continue;
    await fsp.mkdir(path.dirname(f), { recursive: true });
    await fsp.writeFile(f, a.dados);
  }
}
// trechos editáveis de todos os .bat/.cmd do pacote, com o texto original e o alterado
async function dlTrechos(m) {
  const out = [];
  for (const a of (await dlListarArquivos(m.id)).filter(x => zipler.ehBat(x.nome))) {
    const txt2 = await fsp.readFile(path.join(dlArqs(m.id), ...a.nome.split('/')), 'latin1');
    for (const t of zipler.trechosBat(txt2)) {
      const alt = ((m.trechos || {})[a.nome] || {})[t.rotulo];
      out.push({ arquivo: a.nome, rotulo: t.rotulo, original: t.texto, texto: alt ?? t.texto, alterado: alt != null, atualizado: alt != null ? ((m.trechosEm || {})[a.nome + ':' + t.rotulo] || null) : null });
    }
  }
  return out;
}
const dlPublico = (m, arquivos) => ({ id: m.id, nome: m.nome, descricao: m.descricao, ativo: m.ativo !== false, criadoEm: m.criadoEm, atualizadoEm: m.atualizadoEm,
  arquivos: arquivos.length, bytes: arquivos.reduce((a, x) => a + x.bytes, 0), alterados: Object.values(m.trechos || {}).reduce((a, x) => a + Object.keys(x).length, 0) });
const nomeArquivoZip = m => (m.nome || 'download').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) + '.zip';
// /api/downloads[/:id[/(pacote|arquivo|trechos|baixar)]]
async function downloadsRoute(req, res, url, id, acao) {
  const ip = ipOf(req), edita = !['GET', 'HEAD'].includes(req.method);
  if (id && !DL_ID.test(id)) { req.resume(); return json(res, 400, { erro: 'id inválido' }); }
  const m = id ? await dlMeta(id) : null;
  if (id && !m) { req.resume(); return json(res, 404, { erro: 'Download não encontrado.' }); }
  // lista (quem pode baixar vê os ativos; quem gerencia vê todos)
  if (!id && req.method === 'GET') {
    req.resume();
    const gerencia = !req.acesso || !req.acesso.usuario || req.acesso.usuario.admin || (!req.acesso.usuario.visitante && (req.acesso.usuario.perm.config || 0) >= 2);
    const lista = [];
    for (const d of await fsp.readdir(DL_DIR).catch(() => [])) {
      if (!DL_ID.test(d)) continue;
      const mm = await dlMeta(d); if (!mm || (!gerencia && mm.ativo === false)) continue;
      if (req.acesso && req.acesso.usuario && req.acesso.usuario.visitante && !req.acesso.usuario.downloads.includes(d)) continue; // visitante: só os liberados
      lista.push(dlPublico(mm, await dlListarArquivos(d)));
    }
    return json(res, 200, { downloads: lista.sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR')), gerencia });
  }
  // baixar: o .zip montado na hora, com os trechos alterados
  if (acao === 'baixar' && req.method === 'GET') {
    req.resume();
    if (m.ativo === false) return json(res, 404, { erro: 'Download desativado.' });
    const arquivos = [];
    for (const a of await dlListarArquivos(id)) {
      let dados = await fsp.readFile(path.join(dlArqs(id), ...a.nome.split('/')));
      const ui = (m.interface || {})[a.nome];
      if (ui && /\.ps1$/i.test(a.nome)) dados = Buffer.from(interfacePs1.aplicar(dados.toString('utf8'), ui), 'utf8'); // textos e cores da janela
      const alt = (m.trechos || {})[a.nome];
      if (alt && zipler.ehBat(a.nome)) {
        let t = dados.toString('latin1');
        for (const [rot, novo] of Object.entries(alt)) { const t2 = zipler.trocarTrecho(t, rot, novo); if (t2 != null) t = t2; }
        dados = Buffer.from(t, 'latin1');
      }
      arquivos.push({ nome: a.nome, dados });
    }
    const zip = criarZip(arquivos);
    await audit({ acao: 'download_personalizado', download: id, nome: m.nome, ip });
    res.writeHead(200, { ...SEC, 'Content-Type': 'application/zip', 'Content-Length': zip.length, 'Cache-Control': 'no-store', 'Content-Disposition': `attachment; filename="${nomeArquivoZip(m)}"` });
    return res.end(zip);
  }
  // interface do instalador (.ps1 com XAML): textos e cores, com prévia no site
  if (acao === 'interface' && req.method === 'GET') {
    req.resume();
    const ui = await dlInterface(id);
    if (!ui) return json(res, 404, { erro: 'O pacote não tem um .ps1 com janela em XAML.' });
    return json(res, 200, { ...ui, personal: (m.interface || {})[ui.arquivo] || { textos: {}, cores: { claro: {}, escuro: {} }, destaqueFixo: false } });
  }
  // um arquivo do pacote (para a prévia: ícones e imagens)
  if (acao === 'arquivo' && req.method === 'GET') {
    req.resume();
    const nome = zipler.limparNome(url.searchParams.get('nome'));
    const f = nome && path.join(dlArqs(id), ...nome.split('/'));
    if (!f || !(await fsp.stat(f).catch(() => null))) return json(res, 404, { erro: 'Arquivo não encontrado.' });
    const tipos = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', ico: 'image/x-icon', svg: 'image/svg+xml' };
    const ext = (nome.split('.').pop() || '').toLowerCase();
    res.writeHead(200, { ...SEC, 'Content-Type': tipos[ext] || 'application/octet-stream', 'Cache-Control': 'no-store', ...(tipos[ext] ? {} : { 'Content-Disposition': 'attachment' }) });
    return fs.createReadStream(f).pipe(res);
  }
  if (acao === 'trechos' && req.method === 'GET') { req.resume(); return json(res, 200, { trechos: await dlTrechos(m), arquivos: await dlListarArquivos(id) }); }
  if (id && !acao && req.method === 'GET') { req.resume(); return json(res, 200, { ...dlPublico(m, await dlListarArquivos(id)), arquivosLista: await dlListarArquivos(id) }); }
  if (!edita) { req.resume(); return json(res, 405, { erro: 'Método não permitido.' }); }
  // ---- alterações (Configurações: vê e altera — conferido pelo porteiro)
  const agora = new Date().toISOString();
  try {
    if (!id && req.method === 'POST') {
      // novo: corpo = .zip; nome e descrição nos cabeçalhos X-Nome / X-Descricao
      const nome = hdr(req, 'x-nome', 80).trim(), descricao = hdr(req, 'x-descricao', 300).trim();
      if (!nome) { req.resume(); return json(res, 400, { erro: 'Informe o nome do download.' }); }
      const arquivos = zipler.lerZip(await receberArquivo(req, config.MAX_BYTES));
      if (!arquivos.length) return json(res, 400, { erro: 'O .zip está vazio.' });
      const novo = { id: crypto.randomBytes(5).toString('hex'), nome, descricao, ativo: true, criadoEm: agora, atualizadoEm: agora, trechos: {}, trechosEm: {} };
      await fsp.mkdir(dlPasta(novo.id), { recursive: true });
      await dlGravarArquivos(novo.id, arquivos, true); await dlGravar(novo);
      await audit({ acao: 'download_criado', download: novo.id, nome, arquivos: arquivos.length, ip });
      return json(res, 201, dlPublico(novo, await dlListarArquivos(novo.id)));
    }
    if (acao === 'pacote' && req.method === 'PUT') {
      // substitui todos os arquivos (os trechos alterados continuam valendo, se o rótulo ainda existir)
      const arquivos = zipler.lerZip(await receberArquivo(req, config.MAX_BYTES));
      if (!arquivos.length) return json(res, 400, { erro: 'O .zip está vazio.' });
      await dlGravarArquivos(id, arquivos, true); m.atualizadoEm = agora; await dlGravar(m);
      await audit({ acao: 'download_pacote_trocado', download: id, nome: m.nome, arquivos: arquivos.length, ip });
      return json(res, 200, dlPublico(m, await dlListarArquivos(id)));
    }
    if (acao === 'arquivo' && (req.method === 'PUT' || req.method === 'DELETE')) {
      // um arquivo dentro do pacote (ex.: setup.exe): ?nome=pasta/arquivo
      const nome = zipler.limparNome(url.searchParams.get('nome'));
      if (!nome) { req.resume(); return json(res, 400, { erro: 'Nome de arquivo inválido.' }); }
      if (req.method === 'DELETE') { req.resume(); await fsp.rm(path.join(dlArqs(id), ...nome.split('/')), { force: true }); }
      else await dlGravarArquivos(id, [{ nome, dados: await receberArquivo(req, config.MAX_BYTES) }], false);
      m.atualizadoEm = agora; await dlGravar(m);
      await audit({ acao: req.method === 'DELETE' ? 'download_arquivo_removido' : 'download_arquivo_enviado', download: id, nome: m.nome, arquivo: nome, ip });
      return json(res, 200, { ...dlPublico(m, await dlListarArquivos(id)), arquivosLista: await dlListarArquivos(id) });
    }
    if (acao === 'interface' && req.method === 'PUT') {
      // {textos: {original: novo}, cores: {claro: {Chave: '#..'}, escuro: {...}}, destaqueFixo} — vazio volta ao original
      const b = await readJsonBody(req, 300000), ui = await dlInterface(id);
      if (!ui) return json(res, 404, { erro: 'O pacote não tem um .ps1 com janela em XAML.' });
      const textos = {};
      for (const [k, v] of Object.entries(b.textos || {})) if (ui.textos.includes(k) && typeof v === 'string' && v !== k) textos[k] = v.replace(/[\r\n]+/g, ' ').slice(0, 300);
      const cores = { claro: {}, escuro: {} };
      for (const t of ['claro', 'escuro']) for (const [k, v] of Object.entries((b.cores || {})[t] || {})) if (ui.temas[t][k] && interfacePs1.okCor(v) && v.toLowerCase() !== ui.temas[t][k].toLowerCase()) cores[t][k] = v.toUpperCase();
      m.interface = m.interface || {};
      m.interface[ui.arquivo] = { textos, cores, destaqueFixo: !!b.destaqueFixo, em: agora };
      m.atualizadoEm = agora; await dlGravar(m);
      await audit({ acao: 'download_interface_alterada', download: id, nome: m.nome, arquivo: ui.arquivo, textos: Object.keys(textos).length, cores: Object.keys(cores.claro).length + Object.keys(cores.escuro).length, destaqueFixo: !!b.destaqueFixo, ip });
      return json(res, 200, { ...ui, personal: m.interface[ui.arquivo] });
    }
    if (acao === 'trechos' && req.method === 'PUT') {
      // {arquivo, rotulo, texto} grava; texto null volta ao original do pacote
      const b = await readJsonBody(req, 200000);
      const arquivo = zipler.limparNome(b.arquivo), rotulo = String(b.rotulo || '').trim();
      const t = (await dlTrechos(m)).find(x => x.arquivo === arquivo && x.rotulo === rotulo);
      if (!t) return json(res, 404, { erro: 'Trecho não encontrado no pacote.' });
      m.trechos = m.trechos || {}; m.trechosEm = m.trechosEm || {};
      m.trechos[arquivo] = m.trechos[arquivo] || {};
      if (b.texto == null || String(b.texto).replace(/\r\n?/g, '\n').replace(/\n+$/, '') === t.original) { delete m.trechos[arquivo][rotulo]; delete m.trechosEm[arquivo + ':' + rotulo]; }
      else { m.trechos[arquivo][rotulo] = String(b.texto).replace(/\r\n?/g, '\n').slice(0, 100000); m.trechosEm[arquivo + ':' + rotulo] = agora; }
      if (!Object.keys(m.trechos[arquivo]).length) delete m.trechos[arquivo];
      m.atualizadoEm = agora; await dlGravar(m);
      // a auditoria guarda o tamanho e um resumo (sha256), não o texto (pode ter chaves de licença)
      await audit({ acao: 'download_trecho_alterado', download: id, nome: m.nome, arquivo, rotulo, original: b.texto == null, linhas: b.texto == null ? 0 : String(b.texto).split('\n').length,
        sha256: b.texto == null ? '' : crypto.createHash('sha256').update(String(b.texto)).digest('hex').slice(0, 16), ip });
      return json(res, 200, { trechos: await dlTrechos(m) });
    }
    if (id && !acao && req.method === 'PUT') {
      const b = await readJsonBody(req, 5000);
      const nome = txt(b.nome, 80).replace(/[\r\n\t]+/g, ' ').trim();
      if (!nome) return json(res, 400, { erro: 'Informe o nome do download.' });
      Object.assign(m, { nome, descricao: txt(b.descricao, 300).replace(/[\r\n\t]+/g, ' ').trim(), ativo: b.ativo !== false, atualizadoEm: agora });
      await dlGravar(m);
      await audit({ acao: 'download_alterado', download: id, nome, ativo: m.ativo, ip });
      return json(res, 200, dlPublico(m, await dlListarArquivos(id)));
    }
    if (id && !acao && req.method === 'DELETE') {
      req.resume();
      await fsp.rm(dlPasta(id), { recursive: true, force: true });
      await audit({ acao: 'download_excluido', download: id, nome: m.nome, ip });
      return json(res, 200, { ok: true });
    }
  } catch (e) { return json(res, e.codigo || 400, { erro: e.codigo ? e.message : 'Pacote inválido: ' + e.message }); }
  req.resume(); return json(res, 405, { erro: 'Método não permitido.' });
}

Object.assign(module.exports, {
  DL_DIR, DL_ID, downloadsRoute, zipler,
});
