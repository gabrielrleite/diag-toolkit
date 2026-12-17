'use strict';
/*
  Monitoramento das impressoras: ping (e, se falhar, as portas de impressão) a cada config.MONITOR_MIN
  minutos, só nos IPs do cadastro de SELBs — PCs e outros equipamentos NUNCA são pingados. Registra quedas,
  pausas (manutenção) e alertas (webhook: Teams, Google Chat, Discord, Slack, ntfy).
  Dados em DATA/recebimentos/monitor/ (ping por dia em .jsonl, quedas, alertas).
  Rotas: /api/monitor (+ /verificar, /pausa, /historico, /quedas, /alertas, /alerta-teste).
*/
const fs = require('fs');
const fsp = require('fs').promises;
const path = require('path');
const crypto = require('crypto');
const {
  ARQ, RDIR, arquivar, audit, chaveSelbRec, ipOf, json, normRec, quem, readJsonBody, txt, withLock, writeJsonAtomic,
} = require('../lib/base');
const { CFG, ciclo } = require('../lib/config');
const config = require('../lib/config'); // valores que mudam, lidos na hora: ALERTA_WEBHOOK, MONITOR_DIAS, MONITOR_MIN
const { canRead } = require('../lib/acesso');
const { RecebOCR, listFolhas } = require('./recebimentos');
const { lerLocais } = require('./locais');
const { lerSelbsCad } = require('./selbs');

// ------------------------------------------------------------------ monitoramento das impressoras (ping)
// A cada MONITOR_MIN minutos: 1 ping com o MENOR pacote possível (0 bytes de dados = pacote IP de 28 bytes:
// 20 de IP + 8 de ICMP) por impressora com IP cadastrado. Se falhar, confirma com um 2º ping e com as portas
// de impressora (9100/631/515) — impressora que só bloqueia ping não vira alarme falso.
// Histórico: recebimentos/monitor/ping-AAAA-MM-DD.jsonl (cada verificação, MONITOR_DIAS dias) e
// recebimentos/monitor/quedas.json (início, fim e duração de cada queda). Pausa geral ou por SELB.
const { execFile } = require('child_process');
const net = require('net');
const MONITOR_FILE = path.join(RDIR, 'monitor.json');
const MON_DIR = path.join(RDIR, 'monitor');
fs.mkdirSync(MON_DIR, { recursive: true });
const QUEDAS_FILE = path.join(MON_DIR, 'quedas.json');
const IP_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const ipOk = ip => IP_RE.test(ip || '') && ip.split('.').every(n => +n <= 255);
// estado de cada impressora: pelo IP na rede da Central; impressora de unidade (coletor) por "unidade|IP" (o mesmo IP
// pode existir em outra rede)
const chaveEst = c => c.coletor ? c.coletor + '|' + c.ip : c.ip;
const mColetores = () => require('./coletores'); // carregado depois deste (evita ciclo)
// estados[ip] = { online, desde, verificadoEm, ms, via }; pausa = { geral: {ate, em} | null, selbs: { SELB: {ate, em, motivo} } }
let monitor = { rodada: null, ping: null, estados: {}, pausa: { geral: null, selbs: {} } };
let monitorRodando = null, resumoCache = null;
try { monitor = { ...monitor, ...JSON.parse(fs.readFileSync(MONITOR_FILE, 'utf8')) }; monitor.pausa = { geral: null, selbs: {}, ...(monitor.pausa || {}) }; } catch { /* primeira vez */ }
const salvarMonitor = () => writeJsonAtomic(MONITOR_FILE, monitor).catch(e => console.error('monitor:', e.message));
const diaDe = iso => iso.slice(0, 10);
const arqPing = dia => path.join(MON_DIR, `ping-${dia}.jsonl`);

function pingar(ip) {
  return new Promise(resolve => {
    if (!ipOk(ip)) return resolve({ ok: false, erro: 'ip' });
    const t0 = Date.now();
    // -s 0: sem dados (o ping não consegue medir o tempo sozinho; medimos aqui, aproximado)
    execFile('ping', ['-c', '1', '-W', '2', '-s', '0', ip], { timeout: 6000 }, (err, out) => {
      if (err && err.code === 'ENOENT') return resolve({ ok: false, semPing: true });
      if (err) return resolve({ ok: false });
      const m = String(out).match(/time[=<]\s*([\d.]+)/) || String(out).match(/min\/avg\/max[^=]*=\s*([\d.]+)/);
      resolve({ ok: true, ms: m ? Math.round(+m[1]) : Date.now() - t0 });
    });
  });
}
function portaAberta(ip, porta, ms = 2000) {
  return new Promise(resolve => {
    const sock = net.connect({ host: ip, port: porta });
    const fim = ok => { sock.destroy(); resolve(ok); };
    sock.setTimeout(ms, () => fim(false));
    sock.once('connect', () => fim(true));
    sock.once('error', () => fim(false));
  });
}
async function verificarImpressora(ip) {
  let r = await pingar(ip);
  if (r.semPing) monitor.ping = 'indisponivel';
  else if (monitor.ping !== 'ok') monitor.ping = 'ok';
  if (r.ok) return { online: true, ms: r.ms, via: 'ping' };
  if (!r.semPing) { r = await pingar(ip); if (r.ok) return { online: true, ms: r.ms, via: 'ping' }; }
  // portas próprias de impressora (JetDirect, IPP, LPD). 80/443 não: proxy transparente da rede aceita conexão em qualquer IP
  for (const porta of [9100, 631, 515]) if (await portaAberta(ip, porta)) return { online: true, ms: null, via: 'porta ' + porta };
  return { online: false, ms: null, via: r.semPing ? 'portas' : 'ping' };
}

// ---- erros da impressora (o que o painel mostra): SNMP (estado e alertas) a cada verificação; painel web a cada CFG.erroPainelMin
const snmp = require('../snmp');
const impWeb = require('../impressora-web');
const { textoVisivel, errosNoTexto, STATUS_PADRAO } = require('../erros-painel');
const STATUS_FILE = path.join(MON_DIR, 'status-paginas.json');
async function lerPaginasStatus() { try { return { ...STATUS_PADRAO, ...JSON.parse(await fsp.readFile(STATUS_FILE, 'utf8')) }; } catch { return { ...STATUS_PADRAO }; } }
const marcaDe = c => c.marca || (((require('./suprimentos').supr || {}).selbs || {})[chaveSelbRec(c.selb)] || {}).equipamento?.marca || '';
// erros de uma impressora da rede da Central (só se estiver respondendo); o que não deu para ler agora fica como estava
async function errosDaImpressora(c, ant) {
  const out = { snmp: (ant && ant.errosSnmp) || [], painel: (ant && ant.errosPainel) || [], painelEm: ant && ant.painelEm };
  try { out.snmp = (await snmp.lerEstado(c.ip, c.comunidade || config.SNMP_COMUNIDADE, { porta: config.SNMP_PORTA })).erros; } catch { /* sem SNMP: fica o anterior */ }
  if (CFG.erroPainel && (!out.painelEm || Date.now() - Date.parse(out.painelEm) >= CFG.erroPainelMin * 60000 - 30000)) {
    out.painelEm = new Date().toISOString();
    const pags = await lerPaginasStatus(), marca = marcaDe(c), chave = Object.keys(pags).find(m => m.toLowerCase() === marca.toLowerCase());
    if (chave && pags[chave]) {
      try { const r = await impWeb.buscar(c.ip, pags[chave]); if (r.status < 400) out.painel = errosNoTexto(textoVisivel(r.corpo, r.tipo)); } catch { /* sem painel: fica o anterior */ }
    } else out.painel = [];
  }
  if (!CFG.erroPainel) out.painel = [];
  return out;
}
// grava os erros no estado e avisa: erro crítico novo -> alerta "erro"; crítico que sumiu -> "erro_resolvido"
async function aplicarErros(est, ant, c, selbsTxt, ipTxt, e, descFn) {
  const erros = [...e.snmp, ...e.painel];
  const desde = {}, antDesde = (ant && ant.errosDesde) || {}, agora = new Date().toISOString();
  for (const x of erros) desde[x.codigo] = antDesde[x.codigo] || agora;
  Object.assign(est, { erros, errosSnmp: e.snmp, errosPainel: e.painel, errosDesde: desde, painelEm: e.painelEm || null });
  const crit = l => new Map((l || []).filter(x => x.gravidade === 'critico').map(x => [x.codigo, x]));
  const antes = crit(ant && ant.erros), agoraC = crit(erros);
  const novos = [...agoraC.values()].filter(x => !antes.has(x.codigo)), resolvidos = [...antes.values()].filter(x => !agoraC.has(x.codigo));
  if (!novos.length && !resolvidos.length) return;
  const desc = await descFn();
  if (novos.length) {
    await audit({ acao: 'impressora_erro', ip: c.ip, selb: selbsTxt, erros: novos.map(x => x.codigo) });
    await registrarAlerta({ tipo: 'erro', selb: selbsTxt, ip: c.ip, item: novos.map(x => x.codigo).join(','),
      texto: `⚠️ Impressora com erro: ${desc} (${ipTxt}) — ${novos.map(x => x.detalhe && x.detalhe !== x.texto ? `${x.texto} (“${x.detalhe}”)` : x.texto).join('; ')}` });
  }
  if (resolvidos.length && est.online) {
    await registrarAlerta({ tipo: 'erro_resolvido', selb: selbsTxt, ip: c.ip, item: resolvidos.map(x => x.codigo).join(','),
      texto: `✅ Erro resolvido: ${desc} (${ipTxt}) — ${resolvidos.map(x => x.texto).join('; ')}` });
  }
}
// ---- pausa
function limparPausasVencidas() {
  const agora = Date.now();
  let mudou = false;
  if (monitor.pausa.geral && monitor.pausa.geral.ate && Date.parse(monitor.pausa.geral.ate) <= agora) { monitor.pausa.geral = null; mudou = true; }
  for (const [k, v] of Object.entries(monitor.pausa.selbs)) if (v.ate && Date.parse(v.ate) <= agora) { delete monitor.pausa.selbs[k]; mudou = true; }
  return mudou;
}
const selbPausado = selb => !!monitor.pausa.selbs[chaveSelbRec(selb)];

// ---- quedas
async function lerQuedas() { try { return JSON.parse(await fsp.readFile(QUEDAS_FILE, 'utf8')); } catch { return []; } }
async function registrarQuedas(mudancas) {
  if (!mudancas.length) return;
  await withLock('monitor-quedas', async () => {
    const q = await lerQuedas();
    for (const m of mudancas) {
      const aberta = q.find(x => x.ip === m.ip && !x.fim);
      if (!m.online && !aberta) q.push({ id: crypto.randomBytes(4).toString('hex'), ip: m.ip, selb: m.selb, inicio: m.quando, fim: null, min: null });
      if (m.online && aberta) { aberta.fim = m.quando; aberta.min = Math.max(0, Math.round((Date.parse(m.quando) - Date.parse(aberta.inicio)) / 60000)); }
    }
    const limite = Date.now() - 400 * 86400000; // ~1 ano de quedas na tela; as mais antigas vão para o arquivo
    const velhas = q.filter(x => x.fim && Date.parse(x.fim) <= limite);
    await arquivar('quedas', velhas, x => x.inicio);
    await writeJsonAtomic(QUEDAS_FILE, q.filter(x => !velhas.includes(x)));
  });
}

// ---- alertas: registro (monitor/alertas.json, últimos 2000) e envio opcional por webhook
const ALERTAS_FILE = path.join(MON_DIR, 'alertas.json');
async function lerAlertas() { try { return JSON.parse(await fsp.readFile(ALERTAS_FILE, 'utf8')); } catch { return []; } }
const TIPO_CFG = { queda: 'alertaQueda', retorno: 'alertaQueda', suprimento: 'alertaSuprimento', troca_antecipada: 'alertaTroca', erro: 'alertaErro', erro_resolvido: 'alertaErro' };
async function enviarWebhook(texto, dados) {
  if (!config.ALERTA_WEBHOOK) return { enviado: false };
  if (dados && TIPO_CFG[dados.evento] && !CFG[TIPO_CFG[dados.evento]]) return { enviado: false, desligado: true }; // tipo desligado nas Configurações
  try {
    const ntfy = /ntfy/i.test(config.ALERTA_WEBHOOK);
    const r = await fetch(config.ALERTA_WEBHOOK, {
      method: 'POST', signal: AbortSignal.timeout(8000),
      headers: { 'Content-Type': ntfy ? 'text/plain; charset=utf-8' : 'application/json', ...(ntfy ? { Title: 'Central diag' } : {}) },
      body: ntfy ? texto : JSON.stringify({ text: texto, content: texto, origem: 'Central diag', ...dados }),
    });
    return { enviado: r.ok, status: r.status };
  } catch (e) { console.error('webhook:', e.message); return { enviado: false, erro: e.message }; }
}
async function registrarAlerta(a) {
  const al = { id: crypto.randomBytes(4).toString('hex'), quando: new Date().toISOString(), ...a };
  const envio = await enviarWebhook(al.texto, { evento: al.tipo, selb: al.selb, item: al.item, pct: al.pct, ip: al.ip });
  al.enviado = envio.enviado;
  await withLock('monitor-alertas', async () => {
    const lista = await lerAlertas(); lista.push(al);
    await arquivar('alertas', lista.slice(0, Math.max(0, lista.length - 2000)), x => x.quando); // os mais antigos vão para o arquivo
    await writeJsonAtomic(ALERTAS_FILE, lista.slice(-2000));
  });
  await audit({ acao: 'alerta_' + al.tipo, selb: al.selb, item: al.item, pct: al.pct, enviado: al.enviado });
  return al;
}
// local de cada SELB: o da última entrega registrada
// nome do local principal de um sublocal (sala) pelo cadastro de locais; '' se não for sublocal
function principalDe(locais) {
  const porNome = new Map(locais.map(l => [normRec(l.nome), l])), porId = new Map(locais.map(l => [l.id, l]));
  return nome => { const l = nome && porNome.get(normRec(nome)); const p = l && l.pai && porId.get(l.pai); return p ? p.nome : ''; };
}
// "Principal › Sala" para mensagens
async function localCompleto(nome) { const p = nome ? principalDe((await lerLocais()).locais)(nome) : ''; return p ? `${p} › ${nome}` : nome || ''; }
async function ultimosLocais() {
  const m = new Map();
  for (const f of await listFolhas(true)) for (const l of f.linhas) {
    if (!l.local) continue;
    for (const sel of RecebOCR.separarSelbs(l.selb)) {
      const k = chaveSelbRec(sel), q = l.dataIso || (f.criadoEm || '').slice(0, 10), u = m.get(k);
      if (!u || q >= u.q) m.set(k, { local: l.local, q });
    }
  }
  // local vinculado no cadastro do SELB prevalece (e vale para SELB sem entrega)
  for (const c of (await lerSelbsCad()).selbs) if (c.local) m.set(chaveSelbRec(c.selb), { local: c.local, q: '9999', vinculado: true });
  return m;
}
const descImp = (c, local) => [c.selb, [c.marca, c.modelo].filter(Boolean).join(' '), local].filter(Boolean).join(' · ');

async function rodadaMonitor({ forcar = false } = {}) {
  if (quem.getStore()) return quem.exit(() => rodadaMonitor({ forcar })); // tarefa automática: não leva o usuário do pedido que a disparou
  if (monitorRodando) return monitorRodando;
  monitorRodando = (async () => {
    if (limparPausasVencidas()) await salvarMonitor();
    if (monitor.pausa.geral && !forcar) return; // monitoramento pausado
    // Só impressoras (cadastro de SELBs). IP de PC/equipamento (fichas) NUNCA é pingado nem consultado:
    // é só informação da ficha — muitos são DHCP e PC desligado não é queda.
    // impressoras de unidade (coletor) ficam de fora: quem verifica é o coletor de lá (a Central nunca chama esses IPs)
    const cads = (await lerSelbsCad()).selbs.filter(c => ipOk(c.ip) && !c.coletor);
    // IP é verificado se ao menos um SELB dele não estiver pausado
    const porIp = new Map();
    for (const c of cads) (porIp.get(c.ip) || porIp.set(c.ip, []).get(c.ip)).push(c.selb);
    const ips = [...porIp.keys()].filter(ip => porIp.get(ip).some(s => !selbPausado(s)));
    const fila = [...ips], linhas = [], mudancas = [];
    // local de cada SELB (lê todas as folhas): uma vez por rodada, só se alguma impressora caiu/voltou
    // (antes era uma leitura completa por impressora — numa queda geral da rede, uma por impressora)
    let locaisRodada = null;
    const locaisDaRodada = () => locaisRodada || (locaisRodada = ultimosLocais());
    const trabalhar = async () => {
      while (fila.length) {
        const ip = fila.shift();
        const r = await verificarImpressora(ip);
        const quando = new Date().toISOString(), sel = porIp.get(ip).join(', ');
        const ant = monitor.estados[ip];
        const mudou = !ant || ant.online !== r.online;
        monitor.estados[ip] = { online: r.online, desde: mudou ? quando : ant.desde, verificadoEm: quando, ms: r.ms, via: r.via };
        // erros (atolamento, sem papel...): só de quem responde; fora do ar, a queda já é o alerta
        const c0e = cads.find(c => c.ip === ip);
        if (CFG.erroAtivo && r.online && c0e) {
          const e = await errosDaImpressora(c0e, ant).catch(() => null);
          if (e) await aplicarErros(monitor.estados[ip], ant, c0e, sel, ip, e,
            async () => descImp({ ...c0e, selb: sel }, await localCompleto(((await locaisDaRodada()).get(chaveSelbRec(c0e.selb)) || {}).local))).catch(er => console.error('erros:', er.message));
        }
        linhas.push(JSON.stringify({ t: quando, ip, s: sel, on: r.online ? 1 : 0, ms: r.ms, v: r.via }));
        if ((ant && mudou) || (!ant && !r.online)) { // queda/retorno; ou já fora do ar na 1ª verificação
          mudancas.push({ ip, selb: sel, online: r.online, quando });
          await audit({ acao: r.online ? 'impressora_voltou' : 'impressora_caiu', ip, selb: sel });
          console.log(`[monitor] ${sel} (${ip}) ${r.online ? 'voltou' : 'FORA DO AR'}`);
          const c0 = cads.find(c => c.ip === ip), loc = c0 ? await localCompleto(((await locaisDaRodada()).get(chaveSelbRec(c0.selb)) || {}).local) : '';
          await registrarAlerta({ tipo: r.online ? 'retorno' : 'queda', selb: sel, ip,
            texto: r.online ? `✅ Impressora voltou: ${descImp({ ...c0, selb: sel }, loc)} (${ip})` : `🔴 Impressora fora do ar: ${descImp({ ...c0, selb: sel }, loc)} (${ip})` });
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(16, ips.length) }, trabalhar)); // até 16 ao mesmo tempo
    if (linhas.length) await fsp.appendFile(arqPing(diaDe(new Date().toISOString())), linhas.join('\n') + '\n');
    await registrarQuedas(mudancas);
    for (const ip of Object.keys(monitor.estados)) if (!ip.includes('|') && !porIp.has(ip)) delete monitor.estados[ip]; // IP saiu do cadastro (os de unidade: abaixo)
    const deUnidade = new Set((await lerSelbsCad()).selbs.filter(c => c.coletor && ipOk(c.ip)).map(chaveEst));
    for (const k of Object.keys(monitor.estados)) if (k.includes('|') && !deUnidade.has(k)) delete monitor.estados[k];
    monitor.rodada = new Date().toISOString();
    resumoCache = null;
    await salvarMonitor();
  })().finally(() => { monitorRodando = null; });
  return monitorRodando;
}

// estado que o coletor da unidade mediu (ping/portas lá): mesmo registro de quedas, histórico e alertas da rodada local
async function estadoDoColetor(c, r) {
  if (limparPausasVencidas()) await salvarMonitor();
  if (monitor.pausa.geral || selbPausado(c.selb)) return; // pausada: não registra (como na rodada local)
  const k = chaveEst(c), quando = r.quando || new Date().toISOString(), ant = monitor.estados[k];
  if (ant && ant.verificadoEm && Date.parse(ant.verificadoEm) > Date.parse(quando)) return; // chegou fora de ordem (caixa postal)
  const mudou = !ant || ant.online !== r.online;
  monitor.estados[k] = { online: r.online, desde: mudou ? quando : ant.desde, verificadoEm: quando, ms: r.ms ?? null, via: r.via || 'coletor', coletor: c.coletor };
  // erros lidos pelo coletor (SNMP lá); sem leitura nova, ficam os anteriores
  if (CFG.erroAtivo && r.online && r.erros) await aplicarErros(monitor.estados[k], ant, c, c.selb, `${c.ip}, pelo coletor da unidade`, { snmp: r.erros, painel: [] },
    async () => descImp(c, await localCompleto(((await ultimosLocais()).get(chaveSelbRec(c.selb)) || {}).local))).catch(e => console.error('erros:', e.message));
  else if (ant && ant.erros && r.online) Object.assign(monitor.estados[k], { erros: ant.erros, errosSnmp: ant.errosSnmp, errosPainel: [], errosDesde: ant.errosDesde });
  await fsp.appendFile(arqPing(diaDe(quando)), JSON.stringify({ t: quando, ip: k, s: c.selb, on: r.online ? 1 : 0, ms: r.ms ?? null, v: 'coletor ' + (r.via || '') }) + '\n');
  if ((ant && mudou) || (!ant && !r.online)) {
    await registrarQuedas([{ ip: k, selb: c.selb, online: r.online, quando }]);
    await audit({ acao: r.online ? 'impressora_voltou' : 'impressora_caiu', ip: c.ip, selb: c.selb, unidade: c.coletor });
    const loc = await localCompleto(((await ultimosLocais()).get(chaveSelbRec(c.selb)) || {}).local);
    await registrarAlerta({ tipo: r.online ? 'retorno' : 'queda', selb: c.selb, ip: c.ip,
      texto: r.online ? `✅ Impressora voltou: ${descImp(c, loc)} (${c.ip}, pelo coletor da unidade)` : `🔴 Impressora fora do ar: ${descImp(c, loc)} (${c.ip}, pelo coletor da unidade)` });
  }
  resumoCache = null;
  await salvarMonitor();
}
// ---- histórico
async function lerPings(dias, filtro) {
  const out = [], hoje = Date.now();
  for (let d = dias - 1; d >= 0; d--) {
    const dia = new Date(hoje - d * 86400000).toISOString().slice(0, 10);
    const txt0 = await fsp.readFile(arqPing(dia), 'utf8').catch(() => '');
    for (const l of txt0.split('\n')) {
      if (!l) continue;
      try { const o = JSON.parse(l); if (!filtro || filtro(o)) out.push(o); } catch { /* linha incompleta */ }
    }
  }
  return out;
}
const temSelbNoPing = (o, selb) => String(o.s || '').split(', ').some(x => chaveSelbRec(x) === chaveSelbRec(selb));
// resumo por SELB: disponibilidade 24 h / 7 dias, 48 faixas de 30 min das últimas 24 h, quedas em 7 dias
async function resumoMonitor() {
  if (resumoCache) return resumoCache;
  const pings = await lerPings(8, null), agora = Date.now(), quedas = await lerQuedas();
  const por = new Map();
  for (const o of pings) for (const sel of String(o.s || '').split(', ')) {
    const k = chaveSelbRec(sel); if (!k) continue;
    (por.get(k) || por.set(k, []).get(k)).push(o);
  }
  const resumo = {};
  for (const [k, lista] of por) {
    const janela = ms => { const l = lista.filter(o => agora - Date.parse(o.t) <= ms); return l.length ? Math.round(l.filter(o => o.on).length / l.length * 1000) / 10 : null; };
    const faixas = Array.from({ length: 48 }, () => [0, 0]);
    for (const o of lista) {
      const idade = agora - Date.parse(o.t);
      if (idade > 86400000) continue;
      const f = 47 - Math.floor(idade / 1800000);
      if (f >= 0) { faixas[f][1]++; if (o.on) faixas[f][0]++; }
    }
    resumo[k] = { d24: janela(86400000), d7: janela(7 * 86400000), faixas: faixas.map(([on, n]) => n ? Math.round(on / n * 100) / 100 : null) };
  }
  for (const q of quedas) {
    if (agora - Date.parse(q.inicio) > 7 * 86400000 && q.fim) continue;
    for (const sel of String(q.selb).split(', ')) { const k = chaveSelbRec(sel); (resumo[k] = resumo[k] || { d24: null, d7: null, faixas: Array(48).fill(null) }).quedas7 = (resumo[k].quedas7 || 0) + 1; }
  }
  resumoCache = resumo;
  return resumo;
}
// limpeza do histórico antigo (1x por dia)
async function limparHistoricoMonitor() {
  const limite = new Date(Date.now() - config.MONITOR_DIAS * 86400000).toISOString().slice(0, 10);
  for (const n of await fsp.readdir(MON_DIR).catch(() => [])) {
    const m = n.match(/^ping-(\d{4}-\d{2}-\d{2})\.jsonl$/);
    if (m && m[1] < limite) await ARQ.arquivoInteiro('ping', m[1].slice(0, 7), path.join(MON_DIR, n)); // vai para o arquivo (não apaga)
  }
}

async function monitorRoute(req, res, url, acao) {
  if (!canRead(req, url)) { req.resume(); return json(res, 401, { erro: 'Token de leitura necessário.' }); }
  const ip = ipOf(req);
  if (acao === 'verificar') {
    if (req.method !== 'POST') { req.resume(); return json(res, 405, { erro: 'Método não permitido.' }); }
    req.resume();
    await rodadaMonitor({ forcar: true });
  } else if (acao === 'pausa') {
    // POST {alvo: 'todos' | SELB, horas: número | null (até retomar), motivo}; DELETE ?alvo=... retoma
    let alvo, horas = null, motivo = '';
    if (req.method === 'POST') {
      let b; try { b = await readJsonBody(req); } catch { return json(res, 400, { erro: 'Dados inválidos.' }); }
      alvo = txt(b.alvo, 40).trim(); horas = b.horas == null ? null : Math.max(0.25, Math.min(24 * 90, +b.horas || 1)); motivo = txt(b.motivo, 200);
    } else if (req.method === 'DELETE') { req.resume(); alvo = txt(url.searchParams.get('alvo'), 40).trim(); }
    else { req.resume(); return json(res, 405, { erro: 'Método não permitido.' }); }
    if (!alvo) return json(res, 400, { erro: 'Informe o alvo ("todos" ou um SELB).' });
    const ate = horas ? new Date(Date.now() + horas * 3600000).toISOString() : null, em = new Date().toISOString();
    if (alvo === 'todos') monitor.pausa.geral = req.method === 'POST' ? { ate, em, motivo } : null;
    else if (req.method === 'POST') monitor.pausa.selbs[chaveSelbRec(alvo)] = { selb: alvo.toUpperCase(), ate, em, motivo };
    else delete monitor.pausa.selbs[chaveSelbRec(alvo)];
    resumoCache = null;
    await salvarMonitor();
    await audit({ acao: req.method === 'POST' ? 'monitor_pausado' : 'monitor_retomado', alvo, ate, motivo, ip });
    if (req.method === 'DELETE') setTimeout(() => rodadaMonitor().catch(() => {}), 300); // retomou: verifica logo
  } else if (acao === 'historico') {
    // ?selb=X&dias=7 -> pings e quedas daquele SELB
    const selb = txt(url.searchParams.get('selb'), 40).trim(), dias = Math.max(1, Math.min(config.MONITOR_DIAS, +url.searchParams.get('dias') || 7));
    if (!selb) return json(res, 400, { erro: 'Informe o SELB.' });
    const pings = (await lerPings(dias, o => temSelbNoPing(o, selb))).map(o => ({ t: o.t, on: o.on, ms: o.ms, v: o.v }));
    const quedas = (await lerQuedas()).filter(q => String(q.selb).split(', ').some(x => chaveSelbRec(x) === chaveSelbRec(selb)) && (!q.fim || Date.now() - Date.parse(q.inicio) <= dias * 86400000));
    return json(res, 200, { selb, dias, intervaloMin: config.MONITOR_MIN, pings, quedas: quedas.reverse() });
  } else if (acao === 'alertas') {
    const dias = Math.max(1, Math.min(400, +url.searchParams.get('dias') || 30)), desde = Date.now() - dias * 86400000;
    return json(res, 200, { dias, webhook: !!config.ALERTA_WEBHOOK, alertas: (await lerAlertas()).filter(a => Date.parse(a.quando) >= desde).reverse() });
  } else if (acao === 'alerta-teste') {
    if (req.method !== 'POST') { req.resume(); return json(res, 405, { erro: 'Método não permitido.' }); }
    req.resume();
    if (!config.ALERTA_WEBHOOK) return json(res, 400, { erro: 'Webhook dos alertas não configurado (Configurações › Alertas).' });
    return json(res, 200, await enviarWebhook('🔔 Teste de alerta da Central diag: o envio está funcionando.', { evento: 'teste' }));
  } else if (acao === 'status-paginas') {
    // página de status de cada marca (erros pelo painel web): GET lista; PUT {marca, caminho} ('' = não conferir; padrao: true = volta ao padrão)
    if (req.method === 'PUT') {
      let b; try { b = await readJsonBody(req); } catch { return json(res, 400, { erro: 'Dados inválidos.' }); }
      const marca = txt(b.marca, 40).trim(), caminho = txt(b.caminho, 300).trim();
      if (!marca) return json(res, 400, { erro: 'Informe a marca.' });
      if (caminho && (!caminho.startsWith('/') || caminho.startsWith('//') || /[\s\\<>"]/.test(caminho))) return json(res, 400, { erro: 'O caminho deve começar com / (ex.: /status.html), sem o IP.' });
      await withLock('status-paginas', async () => {
        let db = {}; try { db = JSON.parse(await fsp.readFile(STATUS_FILE, 'utf8')); } catch { /* primeira vez */ }
        if (caminho) db[marca] = caminho; else if (STATUS_PADRAO[marca] && !b.padrao) db[marca] = ''; else delete db[marca];
        await writeJsonAtomic(STATUS_FILE, db);
      });
      await audit({ acao: 'status_pagina', marca, caminho, ip });
    } else req.resume();
    return json(res, 200, { paginas: await lerPaginasStatus(), padrao: STATUS_PADRAO, ativo: CFG.erroAtivo, painel: CFG.erroPainel, painelMin: CFG.erroPainelMin });
  } else if (acao === 'quedas') {
    const dias = Math.max(1, Math.min(400, +url.searchParams.get('dias') || 30));
    const quedas = (await lerQuedas()).filter(q => !q.fim || Date.now() - Date.parse(q.inicio) <= dias * 86400000).reverse();
    return json(res, 200, { dias, quedas });
  } else if (req.method !== 'GET') { req.resume(); return json(res, 405, { erro: 'Método não permitido.' }); }
  if (limparPausasVencidas()) await salvarMonitor();
  // local de cada SELB: o da última entrega registrada (com o local principal, se for uma sala/sublocal)
  const ultimoLocal = await ultimosLocais(), principal = principalDe((await lerLocais()).locais);
  const resumo = await resumoMonitor();
  const impressoras = (await lerSelbsCad()).selbs.filter(c => ipOk(c.ip)).map(c => {
    const e = monitor.estados[chaveEst(c)] || null, k = chaveSelbRec(c.selb), p = monitor.pausa.selbs[k] || null, r = resumo[k] || {};
    // de unidade: coletor sem notícias = estado desconhecido (não é "fora do ar")
    const un = c.coletor ? mColetores().situacao(c.coletor) : null, semNoticias = !!(un && un.semNoticias);
    return { selb: c.selb, ip: c.ip, coletor: c.coletor || '', unidade: un ? { nome: un.nome, ultimo: un.ultimo, semNoticias } : null, tipo: c.tipo, marca: c.marca, modelo: c.modelo, local: (ultimoLocal.get(k) || {}).local || '', localPrincipal: principal((ultimoLocal.get(k) || {}).local),
      online: e && !semNoticias ? e.online : null, desde: e ? e.desde : null, verificadoEm: e ? e.verificadoEm : null, ms: e ? e.ms : null, via: e ? e.via : null,
      pausada: p ? { ate: p.ate, em: p.em, motivo: p.motivo } : null,
      // erros que a impressora mostra agora (SNMP e painel web), com desde quando
      erros: e && !semNoticias && e.online ? (e.erros || []).map(x => ({ ...x, desde: (e.errosDesde || {})[x.codigo] || null })) : [],
      d24: r.d24 ?? null, d7: r.d7 ?? null, faixas: r.faixas || Array(48).fill(null), quedas7: r.quedas7 || 0 };
  });
  json(res, 200, { intervaloMin: config.MONITOR_MIN, dias: config.MONITOR_DIAS, webhook: !!config.ALERTA_WEBHOOK, erros: { ativo: CFG.erroAtivo, painel: CFG.erroPainel, painelMin: CFG.erroPainelMin }, rodada: monitor.rodada, ping: monitor.ping, verificando: !!monitorRodando,
    pausa: monitor.pausa.geral, impressoras });
}
setTimeout(() => rodadaMonitor().catch(e => console.error('monitor:', e.message)), 15000).unref();
ciclo('monitor', () => config.MONITOR_MIN * 60000, rodadaMonitor);
setTimeout(() => limparHistoricoMonitor().catch(() => {}), 60000).unref();
setInterval(() => limparHistoricoMonitor().catch(() => {}), 86400000).unref();

Object.assign(module.exports, {
  MON_DIR, chaveEst, descImp, estadoDoColetor, ipOk, limparPausasVencidas, localCompleto, monitorRoute, principalDe, registrarAlerta, rodadaMonitor,
  selbPausado, ultimosLocais,
});
// valores que mudam (configuração, estado): lidos na hora por quem usa
Object.defineProperties(module.exports, {
  monitor: { enumerable: true, get: () => monitor },
});
