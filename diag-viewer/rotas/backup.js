'use strict';
/*
  Backup automático dos dados da Central (Configurações › Sistema › Backup).
  Uma vez por dia, no horário configurado (fuso da configuração), grava DATA/backups/central-AAAA-MM-DD-HHMM.zip com
  os cadastros e o histórico: fichas, fotos, etiquetas, laudos e PDFs, modelos, folhas de recebimento, locais, SELBs,
  estoque, histórico das impressoras, usuários, configurações, auditoria e o arquivo dos meses antigos.
  Ficam de fora (grandes ou que se refazem sozinhos): os .zip (coletas originais dos PCs, pacotes dos downloads,
  os próprios backups), imagens do mapa (mapa-ruas/) e o APK (app/). Arquivo acima de 200 MB também fica de fora
  (aparece em "pulados").
  Guarda os backups dos últimos N dias (sempre pelo menos o mais recente) e, se houver, copia cada um para a pasta
  extra (um volume da stack montado em outro disco ou no NAS: um backup no mesmo disco não protege se o disco falhar).
  O zip é gravado arquivo por arquivo (sem montar tudo na memória).
  Rotas (só administrador; o arquivo tem usuarios.json com as senhas cifradas): GET /api/backup (estado e lista),
  POST /api/backup (fazer agora), GET /api/backup/<nome>.zip (baixar).
*/
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const zlib = require('zlib');
const { promisify } = require('util');
const { DATA, audit, ipOf, json, withLock, writeJsonAtomic } = require('../lib/base');
const config = require('../lib/config');
const mAcesso = () => require('../lib/acesso'); // ehAdmin

const DIR_BK = path.join(DATA, 'backups');
const ESTADO = path.join(DIR_BK, 'estado.json');
const NOME_RE = /^central-\d{4}-\d{2}-\d{2}-\d{4}\.zip$/;
const MAX_ARQ = 200 * 1048576, MAX_TOTAL = 3.5 * 1024 * 1048576, MAX_ITENS = 65000; // zip sem zip64
const FORA_DIR = new Set(['backups', 'mapa-ruas', 'app']);
const deflate = promisify(zlib.deflateRaw);

const CRC_TAB = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(buf) { let c = 0xffffffff; for (let i = 0; i < buf.length; i++) c = CRC_TAB[(c ^ buf[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
const dosData = d => [(d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), ((Math.max(1980, d.getFullYear()) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()];

// arquivos que entram (caminho relativo com "/"), em ordem
async function listar() {
  const out = [], pulados = [];
  async function andar(dir, rel) {
    const itens = await fsp.readdir(dir, { withFileTypes: true }).catch(() => []);
    itens.sort((a, b) => a.name.localeCompare(b.name));
    for (const it of itens) {
      const r = rel ? rel + '/' + it.name : it.name, abs = path.join(dir, it.name);
      if (it.isDirectory()) { if (!(rel === '' && FORA_DIR.has(it.name))) await andar(abs, r); continue; }
      if (!it.isFile() || /\.(zip|tmp)$/i.test(it.name) || /\.tmp-/.test(it.name)) continue;
      const st = await fsp.stat(abs).catch(() => null);
      if (!st) continue;
      if (st.size > MAX_ARQ) { pulados.push({ arquivo: r, bytes: st.size }); continue; }
      out.push({ rel: r, abs, st });
    }
  }
  await andar(DATA, '');
  return { arquivos: out, pulados };
}

// grava o zip direto no disco: cabeçalho + dados de cada arquivo, depois o diretório central
async function gravarZip(destino, arquivos) {
  const fh = await fsp.open(destino, 'w');
  const central = []; let off = 0, n = 0;
  try {
    for (const a of arquivos) {
      const dados = await fsp.readFile(a.abs).catch(() => null);
      if (!dados) continue; // sumiu durante o backup
      if (off + dados.length > MAX_TOTAL) throw new Error('Os dados passam de 3,5 GB: o backup em .zip não comporta. Avise o suporte.');
      const comp = await deflate(dados), crc = crc32(dados), nome = Buffer.from(a.rel, 'utf8'), [hr, dt] = dosData(a.st.mtime);
      const lh = Buffer.alloc(30);
      lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0800, 6); lh.writeUInt16LE(8, 8);
      lh.writeUInt16LE(hr, 10); lh.writeUInt16LE(dt, 12); lh.writeUInt32LE(crc, 14);
      lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(dados.length, 22); lh.writeUInt16LE(nome.length, 26);
      await fh.write(lh); await fh.write(nome); await fh.write(comp);
      const ch = Buffer.alloc(46);
      ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x0800, 8); ch.writeUInt16LE(8, 10);
      ch.writeUInt16LE(hr, 12); ch.writeUInt16LE(dt, 14); ch.writeUInt32LE(crc, 16);
      ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(dados.length, 24); ch.writeUInt16LE(nome.length, 28); ch.writeUInt32LE(off, 42);
      central.push(ch, nome);
      off += 30 + nome.length + comp.length; n++;
      if (off > MAX_TOTAL) throw new Error('O backup passa de 3,5 GB: o .zip não comporta. Avise o suporte.');
    }
    const cd = Buffer.concat(central), fim = Buffer.alloc(22);
    fim.writeUInt32LE(0x06054b50, 0); fim.writeUInt16LE(n, 8); fim.writeUInt16LE(n, 10);
    fim.writeUInt32LE(cd.length, 12); fim.writeUInt32LE(off, 16);
    await fh.write(cd); await fh.write(fim);
  } finally { await fh.close(); }
  return n;
}

const lerEstado = async () => { try { return JSON.parse(await fsp.readFile(ESTADO, 'utf8')); } catch { return {}; } };
async function listaBackups(dir) {
  const nomes = (await fsp.readdir(dir).catch(() => [])).filter(n => NOME_RE.test(n)).sort().reverse();
  return Promise.all(nomes.map(async n => { const st = await fsp.stat(path.join(dir, n)).catch(() => null); return { nome: n, bytes: st ? st.size : 0, em: st ? st.mtime.toISOString() : '' }; }));
}
// apaga os mais antigos que N dias, mantendo sempre o mais recente
async function limpar(dir, dias) {
  const limite = Date.now() - dias * 86400000;
  const nomes = (await fsp.readdir(dir).catch(() => [])).filter(n => NOME_RE.test(n)).sort().reverse();
  let n = 0;
  for (const nome of nomes.slice(1)) {
    const st = await fsp.stat(path.join(dir, nome)).catch(() => null);
    if (st && st.mtimeMs < limite) { await fsp.rm(path.join(dir, nome), { force: true }); n++; }
  }
  return n;
}
// data e hora agora no fuso configurado
function agoraNoFuso() {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: config.CFG.fuso, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date()).map(x => [x.type, x.value]));
  return { dia: `${p.year}-${p.month}-${p.day}`, hm: `${p.hour}:${p.minute}` };
}

async function fazerBackup(motivo = 'agendado') {
  return withLock('backup', async () => {
    const ini = Date.now(), { dia, hm } = agoraNoFuso();
    const nome = `central-${dia}-${hm.replace(':', '')}.zip`, destino = path.join(DIR_BK, nome);
    const est = await lerEstado();
    const r = { em: new Date().toISOString(), dia, motivo, arquivo: nome };
    try {
      await fsp.mkdir(DIR_BK, { recursive: true });
      const { arquivos, pulados } = await listar();
      const tmp = destino + '.tmp';
      r.arquivos = await gravarZip(tmp, arquivos);
      await fsp.rename(tmp, destino);
      r.bytes = (await fsp.stat(destino)).size; r.pulados = pulados; r.ms = Date.now() - ini;
      r.apagados = await limpar(DIR_BK, config.CFG.backupDias);
      const extra = config.CFG.backupPasta;
      if (extra) {
        try {
          await fsp.mkdir(extra, { recursive: true });
          await fsp.copyFile(destino, path.join(extra, nome + '.tmp')); await fsp.rename(path.join(extra, nome + '.tmp'), path.join(extra, nome));
          await limpar(extra, config.CFG.backupDias);
          r.pasta = { ok: true, caminho: extra };
        } catch (e) { r.pasta = { ok: false, caminho: extra, erro: e.message }; }
      }
    } catch (e) {
      r.erro = e.message; await fsp.rm(destino + '.tmp', { force: true }).catch(() => {});
      console.error('backup:', e.message);
    }
    await writeJsonAtomic(ESTADO, { ...est, ultimo: r, ...(r.erro ? {} : { ultimoOk: r }), ...(motivo === 'agendado' ? { diaAgendado: dia } : {}) });
    await audit({ acao: r.erro ? 'backup_erro' : 'backup', arquivo: nome, motivo, arquivos: r.arquivos, bytes: r.bytes, erro: r.erro, pasta: r.pasta && (r.pasta.ok ? 'ok' : r.pasta.erro) });
    return r;
  });
}

// a cada 10 min: passou do horário e ainda não fez o de hoje? (também cobre o servidor desligado no horário)
async function verificarAgenda() {
  if (!config.CFG.backupAtivo) return;
  const { dia, hm } = agoraNoFuso();
  if (hm < (config.CFG.backupHora || '02:30')) return;
  const est = await lerEstado();
  if (est.diaAgendado === dia) return;
  await fazerBackup('agendado');
}
if (process.env.BACKUP_DESLIGADO !== '1') config.ciclo('backup', () => 10 * 60000, verificarAgenda);

async function backupRoute(req, res, url, nome) {
  if (!mAcesso().ehAdmin(req)) { req.resume(); return json(res, 403, { erro: 'Só administradores veem e baixam os backups (têm todos os dados, inclusive os usuários).', semPermissao: true }); }
  if (nome) {
    req.resume();
    if (req.method !== 'GET') return json(res, 405, { erro: 'Método não permitido.' });
    if (!NOME_RE.test(nome)) return json(res, 400, { erro: 'Nome inválido.' });
    const arq = path.join(DIR_BK, nome), st = await fsp.stat(arq).catch(() => null);
    if (!st) return json(res, 404, { erro: 'Backup não encontrado.' });
    await audit({ acao: 'backup_baixado', arquivo: nome, ip: ipOf(req) });
    res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': st.size, 'Content-Disposition': `attachment; filename="${nome}"`, 'Cache-Control': 'no-store' });
    return fs.createReadStream(arq).pipe(res);
  }
  req.resume();
  if (req.method === 'POST') {
    const r = await fazerBackup('manual');
    return json(res, r.erro ? 500 : 201, r.erro ? { erro: 'O backup falhou: ' + r.erro, ...r } : r);
  }
  if (req.method !== 'GET') return json(res, 405, { erro: 'Método não permitido.' });
  const est = await lerEstado();
  return json(res, 200, { ativo: config.CFG.backupAtivo, hora: config.CFG.backupHora || '02:30', dias: config.CFG.backupDias, pasta: config.CFG.backupPasta,
    ultimo: est.ultimo || null, ultimoOk: est.ultimoOk || null, backups: await listaBackups(DIR_BK) });
}

Object.assign(module.exports, { backupRoute, fazerBackup, listar });
