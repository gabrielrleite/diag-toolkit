'use strict';
/*
  Varredura de rede SOB DEMANDA (menu Manutenção de TI › Varredura de rede): quem responde numa faixa de IPs e, se
  pedido, as portas comuns abertas. Nunca roda sozinha: só quando alguém com a permissão "Rede" inicia, uma por vez,
  só em faixas privadas (10/8, 172.16/12, 192.168/16) e no máximo 1024 IPs; tudo vai para a auditoria.
  Usa o nmap quando está instalado (a stack instala no container; NMAP_PRIVILEGED=1 quando o nmap tem a permissão
  de rede); sem ele, uma varredura simples própria (ping + conexão nas portas comuns).
  Resultado cruzado com o cadastro: SELB da rede da Central (IP) e fichas de equipamento (IP ou nome do PC).
  Dados em DATA/rede/varreduras.json (últimas 20). Rotas: /api/rede/varredura[/:id] (GET, POST, DELETE).
*/
const fsp = require('fs').promises;
const path = require('path');
const crypto = require('crypto');
const dns = require('dns').promises;
const net = require('net');
const { execFile, spawn } = require('child_process');
const { DATA, audit, ipOf, json, readJsonBody, txt, withLock, writeJsonAtomic } = require('../lib/base');
const { lerSelbsCad } = require('./selbs');
const { lerLocais } = require('./locais');
const { lerEquipamentos } = require('./equipamentos');

const ARQ = path.join(DATA, 'rede', 'varreduras.json');
const MAX_IPS = 1024, GUARDAR = 20;
const PORTAS = [21, 22, 23, 80, 135, 139, 443, 445, 515, 631, 3389, 5900, 8080, 9100];
let atual = null; // varredura em andamento: { job, filho, cancelar }

// ---- faixa: "192.168.12.0/24", "192.168.12.10-50", "192.168.12.10-192.168.12.80" ou um IP
const ipNum = s => { const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(String(s).trim()); if (!m || m.slice(1).some(x => +x > 255)) return null; return ((+m[1] * 256 + +m[2]) * 256 + +m[3]) * 256 + +m[4]; };
const ipTxt = n => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
const rfc1918 = n => (n >>> 24) === 10 || ((n >>> 24) === 172 && ((n >>> 16) & 255) >= 16 && ((n >>> 16) & 255) <= 31) || ((n >>> 24) === 192 && ((n >>> 16) & 255) === 168);
// REDE_FAIXAS_EXTRA: outras faixas internas aceitas (ex.: "100.64.0.0/10" numa rede que usa CGNAT por dentro)
const EXTRAS = String(process.env.REDE_FAIXAS_EXTRA || '').split(/[,\s]+/).filter(Boolean).map(f => {
  const m = /^([\d.]+)\/(\d{1,2})$/.exec(f), b = m && ipNum(m[1]), p = m ? +m[2] : -1;
  if (b == null || p < 8 || p > 32) { console.error('REDE_FAIXAS_EXTRA: faixa ignorada:', f); return null; }
  const masc = p === 32 ? 0xffffffff : (0xffffffff << (32 - p)) >>> 0;
  return [(b & masc) >>> 0, ((b & masc) | (~masc >>> 0)) >>> 0];
}).filter(Boolean);
const privado = n => rfc1918(n) || EXTRAS.some(([a, b]) => n >= a && n <= b);
const NMAP = process.env.NMAP_BIN || 'nmap';
function faixa(alvo) {
  const t = String(alvo || '').replace(/\s+/g, '');
  let ini, fim, m;
  if ((m = /^([\d.]+)\/(\d{1,2})$/.exec(t))) {
    const b = ipNum(m[1]), p = +m[2];
    if (b == null || p < 16 || p > 32) throw new Error('Use uma máscara de /16 a /32 (ex.: 192.168.12.0/24).');
    const masc = p === 32 ? 0xffffffff : (0xffffffff << (32 - p)) >>> 0;
    ini = (b & masc) >>> 0; fim = (ini | (~masc >>> 0)) >>> 0;
    if (p <= 30) { ini++; fim--; } // sem o endereço da rede e o de broadcast
  } else if ((m = /^([\d.]+)-([\d.]+)$/.exec(t))) {
    ini = ipNum(m[1]);
    const f = m[2].includes('.') ? ipNum(m[2]) : (ini != null && /^\d{1,3}$/.test(m[2]) && +m[2] <= 255 ? ((ini & 0xffffff00) >>> 0) + +m[2] : null);
    fim = f;
  } else { ini = fim = ipNum(t); }
  if (ini == null || fim == null || fim < ini) throw new Error('Faixa inválida. Ex.: 192.168.12.0/24, 192.168.12.10-80 ou um IP.');
  if (!privado(ini) || !privado(fim) || (!rfc1918(ini) && !EXTRAS.some(([a, b]) => ini >= a && fim <= b))) throw new Error('Só faixas da rede interna (10.x, 172.16–31.x, 192.168.x).');
  if (fim - ini + 1 > MAX_IPS) throw new Error(`Faixa grande demais (${fim - ini + 1} IPs). O máximo é ${MAX_IPS} (ex.: uma /22).`);
  return { ini, fim, n: fim - ini + 1, txt: ini === fim ? ipTxt(ini) : `${ipTxt(ini)}-${ipTxt(fim)}` };
}

// ---- nmap
let nmapInfo = null;
const nmapDisponivel = () => nmapInfo || (nmapInfo = new Promise(ok => execFile(NMAP, ['--version'], { timeout: 5000 }, (e, out) =>
  ok(e ? { ok: false } : { ok: true, versao: (/Nmap version ([\d.]+\S*)/.exec(String(out)) || [])[1] || '', privilegiado: process.env.NMAP_PRIVILEGED === '1' || process.getuid?.() === 0 }))));
// XML do nmap -> hosts
function lerXmlNmap(xml) {
  const hosts = [];
  for (const h of String(xml).match(/<host[\s>][\s\S]*?<\/host>/g) || []) {
    if (!/<status state="up"/.test(h)) continue;
    const ip = (/<address addr="([\d.]+)" addrtype="ipv4"/.exec(h) || [])[1];
    if (!ip) continue;
    const mac = /<address addr="([0-9A-F:]+)" addrtype="mac"(?: vendor="([^"]*)")?/i.exec(h);
    const nome = (/<hostname name="([^"]+)"/.exec(h) || [])[1] || '';
    const portas = [...h.matchAll(/<port protocol="tcp" portid="(\d+)"><state state="open"[^>]*\/>(?:<service name="([^"]*)")?/g)].map(m => ({ porta: +m[1], servico: m[2] || '' }));
    hosts.push({ ip, nome, mac: mac ? mac[1].toUpperCase() : '', fabricante: mac && mac[2] ? mac[2] : '', portas });
  }
  return hosts;
}
function rodarNmap(job, fx, info, ctl) {
  return new Promise((ok, erro) => {
    const priv = info.privilegiado;
    const args = job.tipo === 'portas'
      ? [...(priv ? ['--privileged', '-sS'] : ['-sT']), '-p', PORTAS.join(','), '-T4', '--max-retries', '1', '--host-timeout', '90s']
      : [...(priv ? ['--privileged'] : []), '-sn', '-T4', '--max-retries', '1', '--host-timeout', '30s'];
    // a lista de IPs vai pela entrada (-iL -): o nmap não entende "a.b.c.d-e.f.g.h"
    const f = spawn(NMAP, [...args, '--stats-every', '2s', '-oX', '-', '-iL', '-'], { stdio: ['pipe', 'pipe', 'pipe'] });
    f.stdin.on('error', () => {});
    f.stdin.end(Array.from({ length: fx.n }, (_, k) => ipTxt(fx.ini + k)).join('\n') + '\n');
    ctl.cancelar = () => f.kill('SIGTERM');
    let xml = '', err = '';
    f.stdout.on('data', d => {
      xml += d;
      const p = [...String(d).matchAll(/<taskprogress [^>]*percent="([\d.]+)"/g)].pop();
      if (p) job.progresso = Math.min(99, Math.round(+p[1]));
    });
    f.stderr.on('data', d => { err += d; });
    f.on('error', erro);
    f.on('close', cod => (cod === 0 ? ok(lerXmlNmap(xml)) : erro(new Error(ctl.cancelada ? 'cancelada' : `nmap terminou com erro ${cod}: ${err.trim().slice(0, 300)}`))));
  });
}
// ---- sem nmap: ping + conexão nas portas (porta recusada também mostra que o equipamento está ligado)
const pingar = ip => new Promise(ok => execFile('ping', ['-c', '1', '-W', '1', ip], { timeout: 4000 }, e => ok(!e)));
const porta = (ip, p, ms = 800) => new Promise(ok => {
  const s = net.connect({ host: ip, port: p }); let fim = false;
  const sair = v => { if (!fim) { fim = true; s.destroy(); ok(v); } };
  s.setTimeout(ms, () => sair('fechada')); s.once('connect', () => sair('aberta')); s.once('error', e => sair(e.code === 'ECONNREFUSED' ? 'recusada' : 'fechada'));
});
async function varreduraSimples(job, fx, ctl) {
  const ips = Array.from({ length: fx.n }, (_, k) => ipTxt(fx.ini + k)), hosts = [];
  let feitos = 0;
  const portasTeste = job.tipo === 'portas' ? PORTAS : [445, 3389, 9100, 80, 443, 22];
  const trabalhar = async () => {
    while (ips.length && !ctl.cancelada) {
      const ip = ips.shift();
      const [pg, ...ps] = await Promise.all([pingar(ip), ...portasTeste.map(p => porta(ip, p))]);
      if (pg || ps.some(x => x !== 'fechada')) {
        const nome = await Promise.race([dns.reverse(ip).then(l => l[0] || '').catch(() => ''), new Promise(r => setTimeout(() => r(''), 1500))]);
        hosts.push({ ip, nome, mac: '', fabricante: '', portas: job.tipo === 'portas' ? portasTeste.filter((p, k) => ps[k] === 'aberta').map(p => ({ porta: p, servico: '' })) : [] });
      }
      job.progresso = Math.min(99, Math.round(++feitos / fx.n * 100));
    }
  };
  await Promise.all(Array.from({ length: Math.min(64, fx.n) }, trabalhar));
  if (ctl.cancelada) throw new Error('cancelada');
  return hosts;
}

// ---- cadastro: o que já se sabe de cada IP
const PROVAVEL = h => {
  const p = new Set(h.portas.map(x => x.porta));
  if (p.has(9100) || p.has(631) || p.has(515)) return 'impressora';
  if (p.has(3389) || p.has(445) || p.has(135) || p.has(139)) return 'computador (Windows)';
  return '';
};
async function cruzar(hosts) {
  const selbs = (await lerSelbsCad()).selbs.filter(c => !c.coletor && c.ip);
  const eq = Object.values((await lerEquipamentos()).itens);
  const nomeCurto = s => String(s || '').split('.')[0].toUpperCase();
  for (const h of hosts) {
    const cad = [];
    for (const c of selbs) if (c.ip === h.ip) cad.push({ tipo: 'selb', id: c.selb, texto: [c.marca, c.modelo].filter(Boolean).join(' ') });
    for (const f of eq) if (f.ip === h.ip || (h.nome && f.nomePc && nomeCurto(h.nome) === f.nomePc.toUpperCase())) cad.push({ tipo: 'equip', id: f.patrimonio, texto: [f.nomePc, f.marca, f.modelo].filter(Boolean).join(' · ') });
    h.cadastro = cad;
    h.provavel = PROVAVEL(h);
  }
  return hosts.sort((a, b) => ipNum(a.ip) - ipNum(b.ip));
}

// ---- histórico
async function lerHist() { try { return JSON.parse(await fsp.readFile(ARQ, 'utf8')); } catch { return { varreduras: [] }; } }
const resumo = j => ({ id: j.id, alvo: j.alvo, faixa: j.faixa, n: j.n, tipo: j.tipo, local: j.local, por: j.por, inicio: j.inicio, fim: j.fim || null, estado: j.estado,
  progresso: j.progresso, metodo: j.metodo, encontrados: j.hosts ? j.hosts.length : null, erro: j.erro || '' });
async function guardar(job) {
  await withLock('rede-varreduras', async () => {
    const h = await lerHist();
    h.varreduras = [job, ...h.varreduras.filter(x => x.id !== job.id)].slice(0, GUARDAR);
    await fsp.mkdir(path.dirname(ARQ), { recursive: true });
    await writeJsonAtomic(ARQ, h);
  });
}
// faixas sugeridas por local: as /24 dos IPs dos SELBs (rede da Central) e das fichas daquele local
async function sugestoes() {
  const locais = (await lerLocais()).locais || [], nomes = new Map(locais.map(l => [l.nome.toUpperCase(), l.nome]));
  const por = new Map();
  const add = (local, ip) => { const n = ipNum(ip); if (n == null || !privado(n) || !local) return; const k = nomes.get(String(local).toUpperCase()) || local; const s = por.get(k) || por.set(k, new Set()).get(k); s.add(ipTxt((n & 0xffffff00) >>> 0) + '/24'); };
  for (const c of (await lerSelbsCad()).selbs) if (!c.coletor) add(c.local, c.ip);
  for (const f of Object.values((await lerEquipamentos()).itens)) add(f.localNome, f.ip);
  return [...por].map(([local, s]) => ({ local, faixas: [...s].sort() })).sort((a, b) => a.local.localeCompare(b.local, 'pt'));
}

async function redeRoute(req, res, url, id) {
  const ip = ipOf(req), por = req.acesso && req.acesso.usuario ? req.acesso.usuario.login : '';
  if (req.method === 'GET' && !id) {
    req.resume();
    const h = await lerHist(), info = await nmapDisponivel();
    return json(res, 200, { nmap: info, maxIps: MAX_IPS, portas: PORTAS, andamento: atual && atual.job.estado === 'rodando' ? resumo(atual.job) : null, varreduras: (atual ? [atual.job, ...h.varreduras.filter(x => x.id !== atual.job.id)] : h.varreduras).map(resumo), sugestoes: await sugestoes() });
  }
  if (req.method === 'GET') {
    req.resume();
    if (atual && atual.job.id === id) return json(res, 200, atual.job);
    const j = (await lerHist()).varreduras.find(x => x.id === id);
    return j ? json(res, 200, j) : json(res, 404, { erro: 'Varredura não encontrada.' });
  }
  if (req.method === 'DELETE' && id) {
    req.resume();
    if (atual && atual.job.id === id) { atual.ctl.cancelada = true; if (atual.ctl.cancelar) atual.ctl.cancelar(); await audit({ acao: 'rede_varredura_cancelada', faixa: atual.job.faixa, ip }); return json(res, 200, { ok: true }); }
    return json(res, 200, { ok: true, jaTerminou: true }); // cancelar não apaga o resultado de uma que acabou de terminar
  }
  if (req.method !== 'POST' || id) { req.resume(); return json(res, 405, { erro: 'Método não permitido.' }); }
  let b; try { b = await readJsonBody(req, 5000); } catch { return json(res, 400, { erro: 'Dados inválidos.' }); }
  if (atual) return json(res, 409, { erro: `Já há uma varredura em andamento (${atual.job.faixa}). Aguarde ou cancele.` });
  let fx; try { fx = faixa(b.alvo); } catch (e) { return json(res, 400, { erro: e.message }); }
  const info = await nmapDisponivel();
  const job = { id: crypto.randomBytes(5).toString('hex'), alvo: txt(b.alvo, 60).trim(), faixa: fx.txt, n: fx.n, tipo: b.tipo === 'portas' ? 'portas' : 'rapida', local: txt(b.local, 160).trim(),
    por, inicio: new Date().toISOString(), estado: 'rodando', progresso: 0, metodo: info.ok ? `nmap ${info.versao}${info.privilegiado ? '' : ' (sem privilégio: TCP)'}` : 'varredura simples (nmap não instalado)', hosts: null };
  const ctl = { cancelada: false };
  atual = { job, ctl };
  await audit({ acao: 'rede_varredura', faixa: fx.txt, ips: fx.n, tipo: job.tipo, local: job.local, ip });
  (async () => {
    try {
      const hosts = info.ok ? await rodarNmap(job, fx, info, ctl) : await varreduraSimples(job, fx, ctl);
      job.hosts = await cruzar(hosts); job.estado = 'concluida';
    } catch (e) { job.estado = ctl.cancelada ? 'cancelada' : 'erro'; job.erro = ctl.cancelada ? '' : e.message; job.hosts = job.hosts || []; }
    job.progresso = 100; job.fim = new Date().toISOString();
    await guardar(job).catch(e => console.error('varredura:', e.message));
    atual = null;
  })();
  return json(res, 202, resumo(job));
}

Object.assign(module.exports, { redeRoute, faixa, lerXmlNmap });
