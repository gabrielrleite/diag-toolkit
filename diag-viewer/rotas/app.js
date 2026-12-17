'use strict';
/*
  App Android: origem liberada no CORS (APP_ORIGEM), APK guardado em DATA/app/ (baixado da release do GitHub
  para os celulares instalarem pela rede local) e manifesto dos arquivos da interface (o app atualiza a cópia
  dele sozinho). Rotas: /app/central-diag.apk, /app/versao.json, /app/manifesto.json.
*/
const fsp = require('fs').promises;
const path = require('path');
const crypto = require('crypto');
const { DATA, WEB, writeJsonAtomic } = require('../lib/base');

// ------------------------------------------------------------------ app Android
// O app guarda a interface (web/, sem bibliotecas grandes e downloads) e atualiza sozinho pelo manifesto:
// lista de arquivos com sha256; baixa só o que mudou. O APK é publicado nas releases do GitHub.
const APP_ORIGEM = 'https://appassets.androidplatform.net';
const APP_APK_URL = process.env.APP_APK_URL || 'https://github.com/gabrielrleite/diag-toolkit/releases/latest/download/central-diag.apk';
const APP_FORA = new Set(['vendor', 'coleta', 'coletor', 'migrar', 'download', 'agente', 'assinador', 'sw.js', 'manifest.webmanifest']);
// atualização do APK: o servidor baixa da release mais nova do GitHub (app-android-1.N, N = versionCode) e guarda;
// o app consulta /app/versao.json ao conectar e baixa daqui pela rede local
const APP_REPO = process.env.APP_REPO || 'gabrielrleite/diag-toolkit';
const APP_DIR = path.join(DATA, 'app');
const APP_APK_ARQ = path.join(APP_DIR, 'central-diag.apk'), APP_VERSAO_ARQ = path.join(APP_DIR, 'versao.json');
async function versaoApkLocal() { try { return JSON.parse(await fsp.readFile(APP_VERSAO_ARQ, 'utf8')); } catch { return { versaoCodigo: 0 }; } }
async function atualizarApk() {
  const r = await fetch(`https://api.github.com/repos/${APP_REPO}/releases?per_page=20`, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'central-diag' }, signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error('GitHub ' + r.status);
  let melhor = null;
  for (const rel of await r.json()) {
    const m = /^app-android-1\.(\d+)$/.exec(rel.tag_name || ''), a = (rel.assets || []).find(x => x.name === 'central-diag.apk');
    if (m && a && !rel.draft && (!melhor || +m[1] > melhor.codigo)) melhor = { codigo: +m[1], nome: '1.' + m[1], url: a.browser_download_url, tamanho: a.size };
  }
  const atual = await versaoApkLocal();
  if (!melhor || melhor.codigo <= (atual.versaoCodigo || 0)) return;
  const d = await fetch(melhor.url, { headers: { 'User-Agent': 'central-diag' }, signal: AbortSignal.timeout(300000) });
  if (!d.ok) throw new Error('download ' + d.status);
  const buf = Buffer.from(await d.arrayBuffer());
  if (melhor.tamanho && buf.length !== melhor.tamanho) throw new Error('tamanho diferente');
  await fsp.mkdir(APP_DIR, { recursive: true });
  await fsp.writeFile(APP_APK_ARQ + '.part', buf);
  await fsp.rename(APP_APK_ARQ + '.part', APP_APK_ARQ);
  await writeJsonAtomic(APP_VERSAO_ARQ, { versaoCodigo: melhor.codigo, versaoNome: melhor.nome, sha256: crypto.createHash('sha256').update(buf).digest('hex'), tamanho: buf.length, baixadoEm: new Date().toISOString() });
  console.log(`app Android ${melhor.nome} baixado para atualizar os celulares`);
}
setTimeout(() => atualizarApk().catch(e => console.error('app Android:', e.message)), 30000).unref();
setInterval(() => atualizarApk().catch(e => console.error('app Android:', e.message)), 6 * 3600000).unref();

let manifestoCache = null;
async function manifestoApp() {
  const arquivos = [];
  const andar = async (dir, rel) => {
    for (const d of await fsp.readdir(dir, { withFileTypes: true })) {
      const r = rel ? rel + '/' + d.name : d.name;
      if (!rel && APP_FORA.has(d.name)) continue;
      if (d.isDirectory()) await andar(path.join(dir, d.name), r);
      else if (d.isFile()) { const st = await fsp.stat(path.join(dir, d.name)); arquivos.push({ p: r, t: st.size, m: st.mtimeMs }); }
    }
  };
  await andar(WEB, '');
  // sha só dos arquivos que mudaram desde a última vez (tamanho/data)
  const ant = new Map((manifestoCache || { arquivos: [] }).arquivos.map(a => [a.p, a]));
  for (const a of arquivos) {
    const o = ant.get(a.p);
    a.sha = o && o.t === a.t && o.m === a.m ? o.sha : crypto.createHash('sha256').update(await fsp.readFile(path.join(WEB, a.p))).digest('hex');
  }
  arquivos.sort((x, y) => x.p.localeCompare(y.p));
  manifestoCache = { arquivos };
  return { versao: crypto.createHash('sha256').update(arquivos.map(a => a.p + a.sha).join('|')).digest('hex').slice(0, 16), arquivos: arquivos.map(({ p, t, sha }) => ({ p, t, sha })) };
}

Object.assign(module.exports, {
  APP_APK_ARQ, APP_APK_URL, APP_ORIGEM, manifestoApp, versaoApkLocal,
});
