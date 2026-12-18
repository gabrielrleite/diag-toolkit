'use strict';
/*
  Varredura de rede SOB DEMANDA (menu Manutenção de TI › Varredura de rede): quem responde numa faixa de IPs e, se
  pedido, as portas comuns abertas. Nunca roda sozinha: só quando alguém com a permissão "Rede" inicia, uma por vez,
  só em faixas privadas (10/8, 172.16/12, 192.168/16) e no máximo 1024 IPs; tudo vai para a auditoria.
  Usa o nmap quando está instalado (a stack instala no container; NMAP_PRIVILEGED=1 quando o nmap tem a permissão
  de rede); sem ele, uma varredura simples própria (ping + conexão nas portas comuns).
  Resultado cruzado com o cadastro: SELB da rede da Central (IP) e fichas de equipamento (IP ou nome do PC).
  Roteadores: identificados por sinais somados (SNMP do próprio equipamento — encaminha pacotes, sistema de roteador —,
  fabricante da placa de rede, portas de administração, nome, IP .1/.254) e conferidos com a lista dos confiáveis,
  pelo MAC quando se sabe (ARP na mesma rede do servidor, ou as placas que o próprio roteador informa por SNMP) e,
  sem MAC, pelo IP. A confiança é calculada na hora de mostrar: cadastrar depois vale para as varreduras antigas.
  Dados em DATA/rede/varreduras.json (últimas 20) e DATA/rede/roteadores.json (confiáveis).
  Rotas: /api/rede/varredura[/:id] (GET, POST, DELETE) e /api/rede/roteadores[/:id] (GET, POST, PUT, DELETE).
*/
const fsp = require('fs').promises;
const path = require('path');
const crypto = require('crypto');
const dns = require('dns').promises;
const net = require('net');
const http = require('http');
const dgram = require('dgram');
const https = require('https');
const { execFile, spawn } = require('child_process');
const { DATA, audit, ipOf, json, readJsonBody, txt, withLock, writeJsonAtomic } = require('../lib/base');
const { lerSelbsCad } = require('./selbs');
const { lerLocais } = require('./locais');
const { lerEquipamentos } = require('./equipamentos');
const snmp = require('../snmp');
const config = require('../lib/config'); // SNMP_COMUNIDADE, SNMP_PORTA (lidos na hora)

const ARQ = path.join(DATA, 'rede', 'varreduras.json');
const ROT_ARQ = path.join(DATA, 'rede', 'roteadores.json');
const MAX_IPS = 1024, GUARDAR = 20;
// 53 DNS, 7547 TR-069 (roteador de provedor), 8291/8728 MikroTik (Winbox/API), 8443 administração web
// 554 RTSP, 37777 Intelbras/Dahua, 34567 XMeye: câmeras e gravadores (descartam)
const PORTAS = [21, 22, 23, 53, 80, 135, 139, 443, 445, 515, 554, 631, 3389, 5900, 7547, 8080, 8291, 8443, 8728, 9100, 34567, 37777];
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
    // -O: classe do equipamento pelo jeito que ele responde (router, WAP, firewall, printer, general purpose...)
    const os = [...h.matchAll(/<osclass type="([^"]*)" vendor="([^"]*)" osfamily="([^"]*)"[^>]*accuracy="(\d+)"/g)]
      .map(m => ({ tipo: m[1], fabricante: m[2], familia: m[3], precisao: +m[4] })).sort((a, b) => b.precisao - a.precisao)[0];
    const osNome = (/<osmatch name="([^"]*)" accuracy="(\d+)"/.exec(h) || [])[1] || '';
    hosts.push({ ip, nome, mac: mac ? mac[1].toUpperCase() : '', fabricante: mac && mac[2] ? mac[2] : '', portas, ...(os ? { so: { ...os, nome: osNome } } : {}) });
  }
  return hosts;
}
function rodarNmap(job, fx, info, ctl) {
  return new Promise((ok, erro) => {
    const priv = info.privilegiado;
    const args = job.tipo === 'portas'
      ? [...(priv ? ['--privileged', '-sS', '-O', '--osscan-limit', '--max-os-tries', '1'] : ['-sT']), '-p', PORTAS.join(','), '-T4', '--max-retries', '1', '--host-timeout', '90s']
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

// ---- roteadores: sinais somados (3 ou mais = provável roteador)
const FAB_ROTEADOR = /mikrotik|routerboard|ubiquiti|tp-?link|mercusys|intelbras|huawei|cisco|juniper|fortinet|aruba|d-?link|netgear|zyxel|tenda|multilaser|draytek|ruckus|sonicwall|netgate|zte|nokia|furukawa|greatwall|linksys|edgecore|datacom|sagemcom|askey|arcadyan|technicolor|sophos/i;
// fabricantes que também fazem câmeras, telefones e switches: a placa sozinha vale 1 ponto
const FAB_AMPLO = /intelbras|tp-?link|huawei|zte|d-?link|cisco|multilaser|datacom|nokia|linksys/i;
const SO_ROTEADOR = /routeros|mikrotik|cisco ios|ios-xe|nx-os|junos|edgeos|edgeswitch|unifi|pfsense|opnsense|fortigate|fortios|huawei versatile|\bvrp\b|openwrt|dd-wrt|tp-link|intelbras|draytek|sonicos|vyos|routerboard/i;
const NOME_ROTEADOR = /(^|[^a-z])(router|roteador|gateway|gw|mikrotik|ubnt|unifi|fw|firewall|pfsense|opnsense|fortigate|rb\d+)([^a-z]|$)/i;
const macTxt = v => {
  const h = Buffer.isBuffer(v) ? v.toString('hex') : String(v || '').replace(/[^0-9a-f]/gi, '');
  return h.length === 12 && !/^0+$|^f+$/i.test(h) ? h.toUpperCase().match(/../g).join(':') : '';
};
const textoSnmp = v => Buffer.isBuffer(v) ? v.toString('utf8').replace(/[\u0000-\u001f]+/g, ' ').trim() : String(v ?? '');
// SNMP do próprio equipamento: sysDescr, sysName, sysServices, ipForwarding e as placas de rede (ifPhysAddress)
async function lerSnmpRede(ip, comunidade) {
  try {
    const { valores } = await snmp.percorrer(ip, comunidade, ['1.3.6.1.2.1.1', '1.3.6.1.2.1.4.1', '1.3.6.1.2.1.2.2.1.6'], { porta: config.SNMP_PORTA, timeout: 900, repeticoes: 0, maxVbs: 20 });
    const g = o => valores.get(o);
    const macs = [...new Set([...valores].filter(([o]) => o.startsWith('1.3.6.1.2.1.2.2.1.6.')).map(([, v]) => macTxt(v)).filter(Boolean))].slice(0, 16);
    return { descr: textoSnmp(g('1.3.6.1.2.1.1.1.0')).slice(0, 200), nome: textoSnmp(g('1.3.6.1.2.1.1.5.0')).slice(0, 80),
      servicos: +g('1.3.6.1.2.1.1.7.0') || 0, encaminha: g('1.3.6.1.2.1.4.1.0') === 1, macs };
  } catch { return null; }
}
// marcas/sistemas que só fazem roteador, AP ou firewall (ou o servidor web dos roteadores da marca): 3 pontos
const WEB_MARCA = /mikrotik|routeros|webfig|tp-?link httpd|archer|\bdeco\b|omada|mercusys|unifi|ubiquiti|airos|edgeos|fortigate|fortios|pfsense|opnsense|tenda|netgear|zyxel|draytek|openwrt|luci|sophos|sonicwall|aruba|ruckus|twibi|wi-?force|action rf|action rg|greatek|furukawa|sagemcom|askey|technicolor|arcadyan|wrn ?\d|iwr ?\d|w[45]-\d/i;
// marcas que fazem de tudo (câmera, telefone, switch, roteador): sozinhas valem 1 ponto
const WEB_MARCA_AMPLA = /intelbras|tp-?link|huawei|zte|d-?link|cisco|linksys|multilaser|datacom|nokia|elsys/i;
const WEB_GENERICO = /router|roteador|gateway|wireless|access point|ponto de acesso|firewall|\bap\b|wi-?fi/i;
// impressoras, PCs, telefones IP, câmeras e relógios de ponto também têm página web (e alguns usam a porta 7547)
const WEB_NAO = /web ?service|netsurveillance|\bvip ?\d|\bi?mhdx|\bnvd ?\d|\bipc\b|ip ?camera|video|v[íi]deo|surveillance|isic|printer|impressora|epson|brother|ricoh|kyocera|lexmark|xerox|samsung|canon|hp |laserjet|officejet|deskjet|ecotank|workforce|windows|iis|apache tomcat|grandstream|\bgrp\d|\bgxp\d|\bgxv\d|\bht8\d\d|yealink|polycom|fanvil|ip ?phone|telefone|voip|hikvision|dahua|c[âa]mera|\bnvr\b|\bdvr\b|control ?id|\brep\b|rel[óo]gio de ponto/i;
const tipoNao = t => /web ?service|netsurveillance|\bvip ?\d|\bi?mhdx|\bnvd ?\d|\bipc\b|ip ?camera|video|v[íi]deo|surveillance|isic/i.test(t) ? 'câmera/gravador' : /grandstream|\bgrp\d|\bgxp\d|\bgxv\d|\bht8\d\d|yealink|polycom|fanvil|ip ?phone|telefone|voip/i.test(t) ? 'telefone IP'
  : /hikvision|dahua|c[âa]mera|\bnvr\b|\bdvr\b/i.test(t) ? 'câmera/gravador' : /control ?id|\brep\b|rel[óo]gio de ponto/i.test(t) ? 'relógio de ponto'
  : /windows|iis|apache tomcat/i.test(t) ? 'computador/servidor' : 'impressora';
// pontos e motivos de cada sinal (o limite para "roteador" é 3); devolve também os sinais fracos, para o diagnóstico
function pontuarRoteador(h) {
  const p = new Set(h.portas.map(x => x.porta)), s = h.snmp, w = h.web, o = h.so, mot = [];
  let pts = 0;
  const soma = (n, m) => { pts += n; mot.push(m); };
  if (s && s.encaminha) soma(3, 'SNMP: roteamento ligado (ipForwarding)');
  else if (s && (s.servicos & 4) && !(s.servicos & 64)) soma(3, 'SNMP: equipamento de camada 3 (sysServices)');
  if (s && SO_ROTEADOR.test(s.descr)) soma(3, 'SNMP: ' + s.descr.slice(0, 60));
  if (h.fabricante && FAB_ROTEADOR.test(h.fabricante)) soma(FAB_AMPLO.test(h.fabricante) ? 1 : 2, 'fabricante da placa: ' + h.fabricante);
  if (p.has(8291) || p.has(8728)) soma(3, 'porta de administração MikroTik (8291/8728)');
  if (p.has(7547)) soma(2, 'porta 7547 (roteador de provedor, TR-069)');
  if (p.has(53)) soma(1, 'servidor DNS (porta 53)');
  if (NOME_ROTEADOR.test(h.nome || '') || (s && NOME_ROTEADOR.test(s.nome))) soma(1, 'nome: ' + (s && NOME_ROTEADOR.test(s.nome) ? s.nome : h.nome));
  const fim = ipNum(h.ip) & 255;
  if (fim === 1 || fim === 254) soma(1, 'IP terminado em .' + fim + ' (comum para o gateway)');
  if (o && /router|wap|firewall|broadband/i.test(o.tipo)) soma(o.precisao >= 85 ? 3 : 2, `nmap: ${o.tipo}${o.fabricante ? ' ' + o.fabricante : ''}${o.familia && o.familia !== o.fabricante ? ' ' + o.familia : ''} (${o.precisao}%)`);
  if (w && !WEB_NAO.test(w.texto)) {
    if (WEB_MARCA.test(w.texto)) soma(3, `página de administração: ${w.resumo}`);
    else {
      if (WEB_GENERICO.test(w.texto)) soma(2, `página de administração: ${w.resumo}`);
      if (WEB_MARCA_AMPLA.test(w.texto)) soma(1, `página de ${(WEB_MARCA_AMPLA.exec(w.texto) || [])[0]} (a marca também faz câmeras, telefones e switches)`);
    }
  }
  let menos = '';
  if (p.has(9100) || p.has(631) || p.has(515)) menos = 'portas de impressora';
  else if (p.has(554) || p.has(37777) || p.has(34567)) menos = 'portas de câmera/gravador (vídeo)';
  else if (p.has(445) || p.has(3389) || p.has(135)) menos = 'portas de computador Windows';
  // "general purpose" não descarta: roteadores TP-Link, MikroTik e outros rodam Linux e o nmap os vê assim
  else if (o && /printer|phone|webcam|storage|media device|game console|terminal/i.test(o.tipo) && o.precisao >= 90) menos = 'nmap: ' + o.tipo;
  else if (w && WEB_NAO.test(w.texto)) menos = 'página de ' + tipoNao(w.texto);
  else if (h.onvif) menos = 'responde como câmera (ONVIF)';
  if (menos) pts -= 5;
  return { pts, motivos: mot, menos };
}
function sinaisRoteador(h) { const r = pontuarRoteador(h); return r.pts >= 3 ? r.motivos : null; }
// página de administração: título, cabeçalho Server e o texto da janela de senha (realm), que costumam ter marca e modelo
// REDE_WEB_PORTAS (testes): outras portas no lugar de 80/8080/443
const WEB_PORTAS = String(process.env.REDE_WEB_PORTAS || '').split(',').map(Number).filter(n => n > 0 && n < 65536);
// segue até 2 redirecionamentos no mesmo IP (HTTP 30x, <meta refresh> ou location.href), onde fica o título com o modelo
function lerWeb(ip, porta, seguro, caminho = '/', saltos = 2, anterior = null) {
  return new Promise(ok => {
    const mod = seguro ? https : http;
    const rq = mod.get({ host: ip, port: porta, path: caminho, timeout: 2500, rejectUnauthorized: false, headers: { 'User-Agent': 'Central-diag' } }, res => {
      let corpo = '';
      res.setEncoding('latin1');
      res.on('data', d => { if (corpo.length < 30000) corpo += d; });
      res.on('end', () => {
        const destino = (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location)
          || ((/http-equiv=["']?refresh["']?[^>]*content=["'][^"']*url=([^"'>\s]+)/i.exec(corpo) || [])[1])
          || (corpo.length < 3000 ? ((/(?:window\.|top\.|document\.)?location(?:\.href)?\s*=\s*["']([^"']+)["']/i.exec(corpo) || [])[1]) : '');
        if (destino && saltos > 0) {
          let u; try { u = new URL(destino, `${seguro ? 'https' : 'http'}://${ip}:${porta}${caminho}`); } catch { u = null; }
          if (u && u.hostname === ip && /^https?:$/.test(u.protocol)) {
            const seg = u.protocol === 'https:', pt = +u.port || (seg ? 443 : 80);
            const atual = { srv: String(res.headers.server || '').slice(0, 80) };
            return lerWeb(ip, pt, seg, u.pathname + u.search, saltos - 1, anterior || atual).then(w => ok(w || (anterior || atual).srv ? (w || { porta, titulo: '', realm: '', servidor: atual.srv, resumo: atual.srv, texto: atual.srv }) : null));
          }
        }
        const tit = ((/<title[^>]*>([^<]{1,200})/i.exec(corpo) || [])[1] || '').replace(/\s+/g, ' ').trim();
        const realm = ((/realm="([^"]{1,120})"/i.exec(String(res.headers['www-authenticate'] || '')) || [])[1] || '').trim();
        const srv = String(res.headers.server || '').slice(0, 80) || (anterior ? anterior.srv : '');
        // marcas que aparecem no corpo (scripts e imagens da página de login)
        const marca = (WEB_NAO.exec(corpo) || WEB_MARCA.exec(corpo) || WEB_MARCA_AMPLA.exec(corpo) || [])[0] || '';
        const resumo = [tit, realm, srv].filter(Boolean).join(' · ').slice(0, 120) || (marca ? 'menciona ' + marca : '');
        ok(resumo || marca ? { porta, titulo: tit, realm, servidor: srv, resumo, texto: [tit, realm, srv, marca].join(' ') } : null);
      });
      res.on('error', () => ok(null));
    });
    rq.on('timeout', () => rq.destroy()); rq.on('error', () => ok(null));
  });
}
async function webDe(h) {
  const abertas = new Set(h.portas.map(x => x.porta));
  const tentar = WEB_PORTAS.length ? WEB_PORTAS.map(p => [p, false]) : [[80, false], [8080, false], [443, true], [8443, true]];
  for (const [p, seg] of tentar) {
    if (h.portasConferidas && !WEB_PORTAS.length && !abertas.has(p)) continue; // só nas portas que a varredura achou abertas
    const w = await lerWeb(h.ip, p, seg);
    if (w) return w;
  }
  return null;
}
// ARP de um roteador que responde SNMP: o MAC de cada IP da rede dele (ipNetToMediaPhysAddress)
// se a tabela antiga vier vazia, tenta a nova (ipNetToPhysicalPhysAddress, índice ifIndex.1.4.a.b.c.d), usada por Cisco,
// Huawei e switches mais novos
async function arpDoRoteador(ip, comunidade) {
  const out = new Map();
  for (const [raiz, re] of [['1.3.6.1.2.1.4.22.1.2', /\.(\d+\.\d+\.\d+\.\d+)$/], ['1.3.6.1.2.1.4.35.1.4', /\.1\.4\.(\d+\.\d+\.\d+\.\d+)$/]]) {
    try {
      const { valores } = await snmp.percorrer(ip, comunidade, [raiz], { porta: config.SNMP_PORTA, timeout: 1500, repeticoes: 0, maxVbs: 30 });
      for (const [o, v] of valores) { const m = re.exec(o), mac = macTxt(v); if (m && mac) out.set(m[1], mac); }
    } catch { /* sem resposta: tenta a outra tabela */ }
    if (out.size) break;
  }
  return out;
}
// "Testar" do campo do gateway: responde ao SNMP? o que é? quantos MACs na tabela ARP?
async function testarSnmpRoute(req, res) {
  if (req.method !== 'POST') { req.resume(); return json(res, 405, { erro: 'Método não permitido.' }); }
  let b; try { b = await readJsonBody(req, 2000); } catch { return json(res, 400, { erro: 'Dados inválidos.' }); }
  const ip = txt(b.ip, 15).trim(), n = ipNum(ip);
  if (n == null || !privado(n)) return json(res, 400, { erro: 'Informe o IP interno do gateway.' });
  const comunidade = txt(b.comunidade, 64).trim() || config.SNMP_COMUNIDADE || 'public';
  const s = await lerSnmpRede(ip, comunidade);
  if (!s) return json(res, 200, { ok: false, ip, erro: 'Não respondeu ao SNMP com essa comunidade (SNMP desligado, comunidade diferente ou acesso bloqueado a partir do servidor da Central).' });
  const arp = await arpDoRoteador(ip, comunidade);
  await audit({ acao: 'rede_snmp_teste', ipTestado: ip, arp: arp.size, ip: ipOf(req) });
  return json(res, 200, { ok: true, ip, descr: s.descr, nome: s.nome, arp: arp.size, exemplo: [...arp].slice(0, 3).map(([i, m]) => `${i} → ${m}`) });
}
const PORTAS_ROT = [80, 443, 8080, 8443, 53, 7547, 8291, 8728, 9100, 631, 445, 3389, 554, 37777, 34567];
// tabela ARP do servidor (o host do Docker): ao varrer a rede do próprio servidor, é o host que fala com cada
// equipamento e guarda o MAC deles. O container da Central está na rede interna do Docker e não enxerga essa tabela
// (nem montando /proc/net/arp: o Docker resolve esse caminho já dentro da rede do container). Por isso a stack tem
// o serviço "arp-host", na rede do servidor (network_mode: host). Ele só copia /proc/net/arp para
// DATA/rede/arp-host.txt quando a Central pede (arquivo DATA/rede/arp-pedido, criado no fim de cada varredura);
// sem varredura, nada é gravado. Sem o serviço (instalação sem Docker), lê /proc/net/arp do próprio processo.
const ARP_HOST = process.env.REDE_ARP_HOST || path.join(DATA, 'rede', 'arp-host.txt');
function lerTabelaArp(txt) {
  const out = new Map(); let total = 0;
  for (const l of txt.split('\n').slice(1)) {
    const [ip, , flags, mac] = l.trim().split(/\s+/);
    if (!ip) continue;
    total++;
    if (mac && (parseInt(flags, 16) & 2) && macTxt(mac)) out.set(ip, macTxt(mac));
  }
  return { total, macs: out };
}
const ARP_PEDIDO = path.join(path.dirname(ARP_HOST), 'arp-pedido');
// pede a cópia e espera por ela (até 5 s; o serviço confere o pedido a cada segundo)
async function lerArpHost(desde = 0) {
  let st = null, respondeu = false;
  try { st = await fsp.stat(ARP_HOST); } catch { st = null; }
  if (st) { // o serviço existe (já fez alguma cópia): pede uma nova
    try { await fsp.writeFile(ARP_PEDIDO, new Date(desde).toISOString()); } catch { /* sem pasta: usa a cópia que houver */ }
    for (let k = 0; k < 10 && !respondeu; k++) {
      await new Promise(r => setTimeout(r, 500));
      try { st = await fsp.stat(ARP_HOST); respondeu = st.mtimeMs >= desde; } catch { break; }
    }
    if (!respondeu) await fsp.unlink(ARP_PEDIDO).catch(() => {});
    try {
      const t = lerTabelaArp(await fsp.readFile(ARP_HOST, 'utf8'));
      return { fonte: 'host', respondeu, idadeSeg: Math.round((Date.now() - st.mtimeMs) / 1000), ...t };
    } catch { /* ilegível: tenta a do processo */ }
  }
  try { return { fonte: 'processo', idadeSeg: 0, ...lerTabelaArp(await fsp.readFile('/proc/net/arp', 'utf8')) }; } catch { return { fonte: '', idadeSeg: 0, total: 0, macs: new Map() }; }
}
// fabricante pela lista do nmap (OUI: os 6 primeiros dígitos do MAC)
// carregada uma vez; quem consulta durante a leitura espera a mesma leitura (antes, via a lista ainda vazia)
let OUI = null;
async function fabricanteDe(mac) {
  if (!mac) return '';
  if (!OUI) OUI = (async () => {
    const m = new Map();
    for (const arq of ['/usr/share/nmap/nmap-mac-prefixes', '/usr/local/share/nmap/nmap-mac-prefixes']) {
      try { for (const l of (await fsp.readFile(arq, 'utf8')).split('\n')) { const x = /^([0-9A-F]{6}) (.+)$/.exec(l); if (x) m.set(x[1], x[2].trim()); } break; } catch { /* sem nmap */ }
    }
    return m;
  })();
  return (await OUI).get(mac.replace(/:/g, '').slice(0, 6)) || '';
}
// ---- MAC de equipamentos de OUTRAS redes (o MAC não passa pelo roteador): pergunta ao próprio equipamento
// NetBIOS (UDP 137, "nbtstat -A"): o Windows responde com os nomes do PC e o MAC da placa. REDE_NBSTAT_PORTA: testes.
const NBSTAT_PORTA = +process.env.REDE_NBSTAT_PORTA || 137;
const NBSTAT_PEDIDO = (() => {
  const nome = Buffer.from(' CKAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', 'latin1'); nome[0] = 0x20; // "*" codificado (consulta de status)
  return Buffer.concat([Buffer.from([0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0]), nome, Buffer.from([0, 0, 0x21, 0, 1])]);
})();
function lerNbstat(buf) {
  let p = 12;
  if (buf[p] & 0xc0) p += 2; else { while (p < buf.length && buf[p]) p += buf[p] + 1; p++; }
  p += 10; // tipo, classe, ttl, tamanho
  const n = buf[p]; p++;
  if (!(n > 0) || p + n * 18 + 6 > buf.length) return null;
  let nome = '';
  for (let k = 0; k < n; k++) {
    const e = buf.subarray(p + k * 18, p + k * 18 + 18), sufixo = e[15], grupo = e[16] & 0x80;
    if (!nome && sufixo === 0 && !grupo) nome = e.subarray(0, 15).toString('latin1').trim();
  }
  return { nome, mac: macTxt(buf.subarray(p + n * 18, p + n * 18 + 6)) };
}
function nbstat(sock, ip, ms = 1000) {
  return new Promise(ok => {
    const id = crypto.randomBytes(2), msg = Buffer.from(NBSTAT_PEDIDO); id.copy(msg, 0);
    const fim = r => { clearTimeout(t); sock.removeListener('message', ao); ok(r); };
    const ao = (buf, rinfo) => { if (rinfo.address === ip && buf.length > 12 && buf[0] === id[0] && buf[1] === id[1]) { try { fim(lerNbstat(buf)); } catch { fim(null); } } };
    const t = setTimeout(() => fim(null), ms);
    sock.on('message', ao);
    sock.send(msg, NBSTAT_PORTA, ip, e => { if (e) fim(null); });
  });
}
// SNMP do próprio equipamento: o MAC da placa que tem este IP (ipAddrTable -> ifIndex -> ifPhysAddress)
async function macPorSnmp(ip, comunidade) {
  try {
    const { valores } = await snmp.percorrer(ip, comunidade, ['1.3.6.1.2.1.4.20.1.2', '1.3.6.1.2.1.2.2.1.6'], { porta: config.SNMP_PORTA, timeout: 800, repeticoes: 0, maxVbs: 20 });
    const idx = valores.get('1.3.6.1.2.1.4.20.1.2.' + ip);
    const mac = idx != null ? macTxt(valores.get('1.3.6.1.2.1.2.2.1.6.' + idx)) : '';
    return mac || ([...valores].filter(([o]) => o.startsWith('1.3.6.1.2.1.2.2.1.6.')).map(([, v]) => macTxt(v)).find(Boolean) || '');
  } catch { return ''; }
}
// pedido UDP a um equipamento; "aceita" devolve o resultado da resposta (ou undefined para ignorar a resposta)
function pedirUdp(sock, ip, porta, msg, ms, aceita) {
  return new Promise(ok => {
    const fim = r => { clearTimeout(t); sock.removeListener('message', ao); ok(r); };
    const ao = (buf, rinfo) => { if (rinfo.address !== ip) return; let r; try { r = aceita(buf); } catch { r = undefined; } if (r !== undefined) fim(r); };
    const t = setTimeout(() => fim(null), ms);
    sock.on('message', ao);
    sock.send(msg, porta, ip, e => { if (e) fim(null); });
  });
}
// ONVIF (WS-Discovery, UDP 3702): câmeras e gravadores respondem a uma sondagem direta com o identificador
// (urn:uuid:...) e os "escopos" (marca, modelo e, em alguns, o MAC). REDE_WSD_PORTA / REDE_SSDP_PORTA: testes.
const WSD_PORTA = +process.env.REDE_WSD_PORTA || 3702, SSDP_PORTA = +process.env.REDE_SSDP_PORTA || 1900;
function sondaOnvif(sock, ip) {
  const id = 'uuid:' + crypto.randomUUID();
  const msg = Buffer.from('<?xml version="1.0" encoding="UTF-8"?><e:Envelope xmlns:e="http://www.w3.org/2003/05/soap-envelope" '
    + 'xmlns:w="http://schemas.xmlsoap.org/ws/2004/08/addressing" xmlns:d="http://schemas.xmlsoap.org/ws/2005/04/discovery" '
    + 'xmlns:dn="http://www.onvif.org/ver10/network/wsdl"><e:Header><w:MessageID>' + id + '</w:MessageID>'
    + '<w:To e:mustUnderstand="true">urn:schemas-xmlsoap-org:ws:2005:04:discovery</w:To>'
    + '<w:Action e:mustUnderstand="true">http://schemas.xmlsoap.org/ws/2005/04/discovery/Probe</w:Action></e:Header>'
    + '<e:Body><d:Probe><d:Types>dn:NetworkVideoTransmitter</d:Types></d:Probe></e:Body></e:Envelope>');
  return pedirUdp(sock, ip, WSD_PORTA, msg, 1200, buf => {
    const x = buf.toString('utf8');
    if (!/ProbeMatch/i.test(x)) return undefined;
    // "urn:uuid:..." (Hikvision e outros) ou só "uuid:..." (Dahua/Intelbras); guarda o endereço bruto também
    const endereco = ((/<[^>]*:Address>\s*([^<\s]{1,120})/i.exec(x) || [])[1] || '').trim();
    const uuid = (/^(?:urn:)?uuid:([0-9a-f-]{12,})/i.exec(endereco) || [])[1] || '';
    const escopos = ((/<[^>]*Scopes[^>]*>([^<]*)</i.exec(x) || [])[1] || '').split(/\s+/).map(e => { try { return decodeURIComponent(e); } catch { return e; } });
    const esc = k => (escopos.find(e => e.toLowerCase().startsWith('onvif://www.onvif.org/' + k + '/')) || '').split('/').slice(4).join('/');
    return { uuid, endereco, nome: esc('name'), modelo: esc('hardware'), macEscopo: macTxt(esc('mac')), escopos: escopos.filter(Boolean).join(' ').slice(0, 600) };
  });
}
// UPnP (SSDP, UDP 1900): roteadores, câmeras, TVs... respondem a uma busca direta com o identificador (USN) e o servidor
function sondaUpnp(sock, ip) {
  const msg = Buffer.from('M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: "ssdp:discover"\r\nMX: 1\r\nST: upnp:rootdevice\r\n\r\n');
  return pedirUdp(sock, ip, SSDP_PORTA, msg, 1200, buf => {
    const x = buf.toString('latin1');
    if (!/^HTTP\/1\.[01] 200/i.test(x)) return undefined;
    const cab = k => ((new RegExp('^' + k + ':\\s*(.*)$', 'im').exec(x) || [])[1] || '').trim();
    return { uuid: (/uuid:([0-9a-f-]{20,})/i.exec(cab('USN')) || [])[1] || '', servidor: cab('SERVER').slice(0, 120) };
  });
}
// muitos fabricantes terminam o identificador com o MAC da placa (Hikvision, Dahua/Intelbras, roteadores...): só vale
// se os 6 primeiros dígitos forem de um fabricante conhecido (lista do nmap); a origem diz "provável"
async function macDoUuid(uuid) {
  const hex = String(uuid || '').replace(/-/g, '');
  if (hex.length < 12) return '';
  const mac = macTxt(hex.slice(-12));
  return mac && await fabricanteDe(mac) ? mac : '';
}
async function macsRemotos(hosts, comunidade, ctl, diag) {
  // impressora cadastrada como SELB: consulta com a comunidade do cadastro
  const comPorIp = new Map((await lerSelbsCad()).selbs.filter(c => !c.coletor && c.ip && c.comunidade).map(c => [c.ip, c.comunidade]));
  const socks = await Promise.all([0, 1, 2].map(async () => {
    const sk = dgram.createSocket('udp4'); sk.on('error', () => {}); await new Promise(ok => sk.bind(0, ok)); sk.setMaxListeners(100); return sk;
  }));
  const [sNb, sWs, sUp] = socks;
  try {
    // ONVIF e UPnP em todos (também identificam câmeras, marca e modelo); NetBIOS e SNMP só nos que estão sem MAC
    const fila = [...hosts];
    const trabalhar = async () => {
      while (fila.length && !ctl.cancelada) {
        const h = fila.shift(), sem = !h.mac;
        // as consultas vão juntas (cada uma espera até ~1 s); vale a mais confiável que responder
        const [nb, sn, ov, up] = await Promise.all([sem ? nbstat(sNb, h.ip) : null, sem ? macPorSnmp(h.ip, comPorIp.get(h.ip) || comunidade) : '', sondaOnvif(sWs, h.ip), sondaUpnp(sUp, h.ip)]);
        if (nb && nb.nome) h.netbios = nb.nome; // nome do PC no Windows (a coluna Nome usa o DNS e, sem ele, este)
        // identificador e escopos brutos: para conferir se/onde o fabricante põe o MAC (tela e planilha)
        if (ov) h.onvif = { nome: ov.nome.slice(0, 80), modelo: ov.modelo.slice(0, 80), uuid: (ov.uuid || ov.endereco).slice(0, 120), escopos: ov.escopos };
        if (up && (up.servidor || up.uuid)) h.upnp = { servidor: up.servidor, uuid: up.uuid.slice(0, 60) };
        if (!sem) continue;
        let mac = '', fonte = '';
        if (nb && nb.mac) { mac = nb.mac; fonte = 'NetBIOS do próprio equipamento'; diag.macsNetbios++; }
        else if (sn) { mac = sn; fonte = 'SNMP do próprio equipamento'; diag.macsSnmpEquip++; }
        else if (ov && ov.macEscopo) { mac = ov.macEscopo; fonte = 'ONVIF do próprio equipamento'; diag.macsOnvif++; }
        else if (ov && (mac = await macDoUuid(ov.uuid))) { fonte = 'identificador ONVIF (provável)'; diag.macsOnvif++; }
        else if (up && (mac = await macDoUuid(up.uuid))) { fonte = 'identificador UPnP (provável)'; diag.macsUpnp++; }
        if (mac) { h.mac = mac; h.macFonte = fonte; }
      }
    };
    await Promise.all(Array.from({ length: Math.min(32, fila.length) }, trabalhar));
  } finally { for (const sk of socks) sk.close(); }
}
async function identificarRoteadores(hosts, comunidade, ctl, tipo, gateway) {
  const diag = { snmpConsultados: 0, snmpResponderam: 0, web: 0, macsArp: 0, macsSnmp: 0, arpRoteadores: [] };
  // MACs da rede do servidor (antes dos sinais: o fabricante da placa também conta)
  const arpHost = await lerArpHost(Date.now());
  let doServidor = 0;
  for (const h of hosts) if (!h.mac && arpHost.macs.has(h.ip)) { h.mac = arpHost.macs.get(h.ip); h.macFonte = 'tabela ARP do servidor'; doServidor++; }
  for (const h of hosts) if (h.mac && !h.fabricante) h.fabricante = await fabricanteDe(h.mac);
  // os que ficaram sem MAC (outras redes): pergunta ao próprio equipamento (NetBIOS e SNMP)
  diag.macsNetbios = 0; diag.macsSnmpEquip = 0; diag.macsOnvif = 0; diag.macsUpnp = 0;
  await macsRemotos(hosts, comunidade, ctl, diag);
  for (const h of hosts) if (h.mac && !h.fabricante) h.fabricante = await fabricanteDe(h.mac);
  diag.arpServidor = { lida: arpHost.fonte, respondeu: arpHost.respondeu !== false, entradas: arpHost.total, completas: arpHost.macs.size, idadeSeg: arpHost.idadeSeg, macs: doServidor };
  // na rápida não há portas: confere as que ajudam a separar roteador, impressora e PC
  if (tipo !== 'portas') {
    const fila = [...hosts];
    const trabalhar = async () => { while (fila.length && !ctl.cancelada) { const h = fila.shift(); const ps = await Promise.all(PORTAS_ROT.map(p => porta(h.ip, p, 700))); h.portas = PORTAS_ROT.filter((p, k) => ps[k] === 'aberta').map(p => ({ porta: p, servico: '' })); } };
    await Promise.all(Array.from({ length: Math.min(32, fila.length) }, trabalhar));
  }
  for (const h of hosts) h.portasConferidas = true;
  // SNMP e página web só nos que não parecem impressora nem PC (o monitor nunca faz isso sozinho: só nesta varredura pedida)
  const fila = hosts.filter(h => !h.portas.some(x => [9100, 631, 515, 445, 3389, 135, 554, 37777, 34567].includes(x.porta)));
  diag.snmpConsultados = fila.length;
  const trabalhar = async () => {
    while (fila.length && !ctl.cancelada) {
      const h = fila.shift();
      const [s, w] = await Promise.all([lerSnmpRede(h.ip, comunidade), webDe(h)]);
      if (s) { h.snmp = s; diag.snmpResponderam++; }
      if (w) { h.web = w; diag.web++; }
    }
  };
  await Promise.all(Array.from({ length: Math.min(32, fila.length) }, trabalhar));
  for (const h of hosts) {
    const r = pontuarRoteador(h);
    if (r.pts >= 3) h.roteador = { motivos: r.motivos };
    else if (r.motivos.length || r.menos) h.sinais = { pontos: r.pts, motivos: r.motivos, menos: r.menos };
  }
  // MAC pela tabela ARP dos roteadores que responderam SNMP
  for (const h of hosts.filter(x => x.roteador && x.snmp)) {
    if (ctl.cancelada) break;
    const arp = await arpDoRoteador(h.ip, comunidade);
    if (!arp.size) continue;
    diag.arpRoteadores.push(h.ip);
    for (const x of hosts) if (!x.mac && arp.has(x.ip)) { x.mac = arp.get(x.ip); x.macFonte = 'tabela ARP de ' + h.ip; }
  }
  // gateway informado (roteador principal, switch central ou firewall da rede): mesmo fora da faixa ou sem ser identificado
  if (gateway && !ctl.cancelada && !diag.arpRoteadores.includes(gateway)) {
    const arp = await arpDoRoteador(gateway, comunidade);
    diag.gateway = { ip: gateway, entradas: arp.size };
    if (arp.size) diag.arpRoteadores.push(gateway);
    for (const x of hosts) if (!x.mac && arp.has(x.ip)) { x.mac = arp.get(x.ip); x.macFonte = 'tabela ARP de ' + gateway; }
  }
  for (const h of hosts) if (h.mac && !h.fabricante) h.fabricante = await fabricanteDe(h.mac);
  diag.macsArp = hosts.filter(h => h.mac && !h.macFonte).length;
  diag.macsSnmp = hosts.filter(h => h.macFonte || (h.snmp && h.snmp.macs.length)).length;
  for (const h of hosts) delete h.portasConferidas;
  return diag;
}

// ---- roteadores confiáveis
const normMac = v => macTxt(String(v || '').replace(/[^0-9a-f]/gi, ''));
async function lerRoteadores() { try { return JSON.parse(await fsp.readFile(ROT_ARQ, 'utf8')); } catch { return { roteadores: [] }; } }
async function gravarRoteadores(db) { await fsp.mkdir(path.dirname(ROT_ARQ), { recursive: true }); await writeJsonAtomic(ROT_ARQ, db); }
// confiança de cada host, na hora de mostrar (cadastrar depois vale para as varreduras antigas)
function marcarConfianca(hosts, lista) {
  let desconhecidos = 0, macDiferente = 0;
  const out = (hosts || []).map(h => {
    const macs = [...new Set([h.mac, ...((h.snmp && h.snmp.macs) || [])].filter(Boolean))];
    const porMac = lista.find(t => t.mac && macs.includes(t.mac));
    const porIp = !porMac && lista.find(t => t.ip && t.ip === h.ip);
    let confianca = null;
    if (porMac) confianca = { estado: 'confiavel', id: porMac.id, nome: porMac.nome, por: 'mac', ...(porMac.ip && porMac.ip !== h.ip ? { aviso: `cadastrado com o IP ${porMac.ip}` } : {}) };
    else if (porIp && porIp.mac && macs.length) { confianca = { estado: 'mac_diferente', id: porIp.id, nome: porIp.nome, aviso: `o roteador confiável deste IP tem o MAC ${porIp.mac}; respondeu ${macs.join(', ')}` }; macDiferente++; }
    else if (porIp) confianca = { estado: 'confiavel', id: porIp.id, nome: porIp.nome, por: 'ip' };
    else if (h.roteador) { confianca = { estado: 'desconhecido' }; desconhecidos++; }
    return confianca ? { ...h, confianca } : h;
  });
  return { hosts: out, roteadores: { desconhecidos, macDiferente } };
}
// visto pela última vez (atualiza a lista dos confiáveis no fim de cada varredura)
async function anotarVistos(job) {
  await withLock('rede-roteadores', async () => {
    const db = await lerRoteadores();
    const { hosts } = marcarConfianca(job.hosts, db.roteadores);
    let mudou = false;
    for (const h of hosts) {
      const t = h.confianca && h.confianca.estado === 'confiavel' && db.roteadores.find(x => x.id === h.confianca.id);
      if (t) { t.visto = { em: job.fim, ip: h.ip, varredura: job.id }; mudou = true; }
    }
    if (mudou) await gravarRoteadores(db);
  });
}
function sanitizeRoteador(b) {
  const t = (k, max) => txt(b && b[k], max).replace(/[\r\n\t]+/g, ' ').trim();
  const ipv = t('ip', 15);
  return { nome: t('nome', 80), mac: normMac(b && b.mac), ip: ipNum(ipv) != null ? ipv : '', local: t('local', 160), obs: txt(b && b.obs, 500).trim() };
}
async function roteadoresRoute(req, res, url, id) {
  const ip = ipOf(req), por = req.acesso && req.acesso.usuario ? req.acesso.usuario.login : '';
  if (req.method === 'GET') { req.resume(); return json(res, 200, await lerRoteadores()); }
  if (req.method === 'DELETE' && id) {
    req.resume();
    const r = await withLock('rede-roteadores', async () => {
      const db = await lerRoteadores(), t = db.roteadores.find(x => x.id === id);
      if (!t) return null;
      db.roteadores = db.roteadores.filter(x => x.id !== id); await gravarRoteadores(db); return t;
    });
    if (!r) return json(res, 404, { erro: 'Roteador não encontrado.' });
    await audit({ acao: 'rede_roteador_removido', nome: r.nome, mac: r.mac, ipRoteador: r.ip, ip });
    return json(res, 200, { ok: true });
  }
  if (!((req.method === 'POST' && !id) || (req.method === 'PUT' && id))) { req.resume(); return json(res, 405, { erro: 'Método não permitido.' }); }
  let b; try { b = await readJsonBody(req, 5000); } catch { return json(res, 400, { erro: 'Dados inválidos.' }); }
  const novo = sanitizeRoteador(b);
  if (b && b.mac && !novo.mac) return json(res, 400, { erro: 'MAC inválido. Ex.: 64:D1:54:12:34:56.' });
  if (!novo.mac && !novo.ip) return json(res, 400, { erro: 'Informe o MAC (recomendado) ou o IP do roteador.' });
  if (!novo.nome) novo.nome = novo.mac || novo.ip;
  const r = await withLock('rede-roteadores', async () => {
    const db = await lerRoteadores();
    const i = id ? db.roteadores.findIndex(x => x.id === id) : -1;
    if (id && i < 0) return { s: 404, erro: 'Roteador não encontrado.' };
    const outro = db.roteadores.find((x, k) => k !== i && ((novo.mac && x.mac === novo.mac) || (!novo.mac && !x.mac && novo.ip && x.ip === novo.ip)));
    if (outro) return { s: 409, erro: `Já cadastrado como confiável: ${outro.nome}.` };
    const reg = id ? { ...db.roteadores[i], ...novo, alterado: new Date().toISOString(), alteradoPor: por }
      : { id: crypto.randomBytes(5).toString('hex'), ...novo, criado: new Date().toISOString(), por };
    if (id) db.roteadores[i] = reg; else db.roteadores.push(reg);
    await gravarRoteadores(db);
    return { s: id ? 200 : 201, reg };
  });
  if (r.erro) return json(res, r.s, { erro: r.erro });
  await audit({ acao: id ? 'rede_roteador_alterado' : 'rede_roteador_confiavel', nome: r.reg.nome, mac: r.reg.mac, ipRoteador: r.reg.ip, ip });
  return json(res, r.s, r.reg);
}

// ---- cadastro: o que já se sabe de cada IP
const PROVAVEL = h => {
  const p = new Set(h.portas.map(x => x.porta));
  if (p.has(9100) || p.has(631) || p.has(515)) return 'impressora';
  if (p.has(3389) || p.has(445) || p.has(135) || p.has(139)) return 'computador (Windows)';
  if (p.has(554) || p.has(37777) || p.has(34567) || h.onvif) return 'câmera/gravador';
  if (h.roteador) return 'roteador';
  if (h.web && WEB_NAO.test(h.web.texto)) return tipoNao(h.web.texto);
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
const resumo = (j, lista) => ({ id: j.id, alvo: j.alvo, faixa: j.faixa, n: j.n, tipo: j.tipo, local: j.local, por: j.por, inicio: j.inicio, fim: j.fim || null, estado: j.estado,
  progresso: j.progresso, metodo: j.metodo, encontrados: j.hosts ? j.hosts.length : null, erro: j.erro || '',
  ...(lista && j.hosts ? { roteadores: marcarConfianca(j.hosts, lista).roteadores } : {}) });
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
  // sublocal (sala, bloco...) entra no local principal; principais com exatamente as mesmas faixas viram uma opção só
  const locais = (await lerLocais()).locais || [], porId = new Map(locais.map(l => [l.id, l]));
  const principal = new Map(locais.map(l => [l.nome.toUpperCase(), (l.pai && porId.get(l.pai) || l).nome]));
  const por = new Map();
  const add = (local, ip) => {
    const n = ipNum(ip); if (n == null || !privado(n) || !local) return;
    const k = principal.get(String(local).toUpperCase()) || local;
    (por.get(k) || por.set(k, new Set()).get(k)).add(ipTxt((n & 0xffffff00) >>> 0) + '/24');
  };
  for (const c of (await lerSelbsCad()).selbs) if (!c.coletor) add(c.local, c.ip);
  for (const f of Object.values((await lerEquipamentos()).itens)) add(f.localNome, f.ip);
  const grupos = new Map();
  for (const [local, s] of por) { const faixas = [...s].sort(), k = faixas.join(','); (grupos.get(k) || grupos.set(k, { faixas, locais: [] }).get(k)).locais.push(local); }
  return [...grupos.values()].map(g => {
    g.locais.sort((a, b) => a.localeCompare(b, 'pt'));
    return { local: g.locais.join(' / ').slice(0, 160), locais: g.locais, faixas: g.faixas };
  }).sort((a, b) => a.local.localeCompare(b.local, 'pt'));
}

async function redeRoute(req, res, url, id) {
  const ip = ipOf(req), por = req.acesso && req.acesso.usuario ? req.acesso.usuario.login : '';
  if (req.method === 'GET' && !id) {
    req.resume();
    // a varredura em andamento é lida ANTES do histórico: se ela terminar e for gravada enquanto o histórico é lido,
    // continua na lista (antes, o histórico velho + "nenhuma em andamento" a deixavam de fora)
    const cur = atual;
    const h = await lerHist(), info = await nmapDisponivel(), lista = (await lerRoteadores()).roteadores;
    return json(res, 200, { nmap: info, maxIps: MAX_IPS, portas: PORTAS, andamento: cur && cur.job.estado === 'rodando' ? resumo(cur.job) : null,
      varreduras: (cur ? [cur.job, ...h.varreduras.filter(x => x.id !== cur.job.id)] : h.varreduras).map(j => resumo(j, lista)), sugestoes: await sugestoes() });
  }
  if (req.method === 'GET') {
    req.resume();
    const j = atual && atual.job.id === id ? atual.job : (await lerHist()).varreduras.find(x => x.id === id);
    if (!j) return json(res, 404, { erro: 'Varredura não encontrada.' });
    if (!j.hosts) return json(res, 200, j);
    return json(res, 200, { ...j, ...marcarConfianca(j.hosts, (await lerRoteadores()).roteadores) });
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
  // comunidade SNMP para ler os roteadores: a do formulário (não fica guardada) ou a padrão das impressoras
  const comunidade = txt(b.comunidade, 64).trim() || config.SNMP_COMUNIDADE || 'public';
  const gw = txt(b.gateway, 15).trim();
  if (gw && (ipNum(gw) == null || !privado(ipNum(gw)))) return json(res, 400, { erro: 'Gateway inválido: use o IP interno do roteador ou switch central.' });
  atual = { job, ctl };
  await audit({ acao: 'rede_varredura', faixa: fx.txt, ips: fx.n, tipo: job.tipo, local: job.local, ip });
  (async () => {
    try {
      const hosts = info.ok ? await rodarNmap(job, fx, info, ctl) : await varreduraSimples(job, fx, ctl);
      if (!ctl.cancelada) { job.fase = 'roteadores'; job.diag = await identificarRoteadores(hosts, comunidade, ctl, job.tipo, gw); }
      job.hosts = await cruzar(hosts); job.estado = 'concluida';
    } catch (e) { job.estado = ctl.cancelada ? 'cancelada' : 'erro'; job.erro = ctl.cancelada ? '' : e.message; job.hosts = job.hosts || []; }
    job.progresso = 100; job.fim = new Date().toISOString();
    delete job.fase;
    await guardar(job).catch(e => console.error('varredura:', e.message));
    if (job.estado === 'concluida') await anotarVistos(job).catch(e => console.error('varredura (roteadores):', e.message));
    atual = null;
  })();
  return json(res, 202, resumo(job));
}

Object.assign(module.exports, { lerNbstat, lerTabelaArp, redeRoute, roteadoresRoute, testarSnmpRoute, faixa, lerXmlNmap, sinaisRoteador, pontuarRoteador, marcarConfianca, normMac });
