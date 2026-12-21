'use strict';
/*
  Suprimentos das impressoras por SNMP (Printer MIB, snmp.js): níveis de tinta/toner/caixa a cada
  config.SUPR_HORAS horas (ou em horários fixos), trocas detectadas pelo salto do nível, troca antecipada,
  códigos por modelo e monitoramento intensivo (leituras a cada poucos minutos por um prazo).
  Dados em DATA/recebimentos/monitor/ (suprimentos, histórico mensal, trocas, intensivo) e codigos.json.
  Contador de páginas: lido junto (mesma consulta SNMP) e guardado no histórico (campo c); /contadores calcula as páginas
  de um período e guarda o endereço da página de contadores de cada marca (contador-paginas.json).
  Rotas: /api/suprimentos (+ /ler, /testar, /historico, /cadastro, /codigos, /trocas, /intensivo, /contadores).
*/
const fs = require('fs');
const fsp = require('fs').promises;
const path = require('path');
const crypto = require('crypto');
const {
  ARQ, RDIR, SEC, arquivar, audit, chaveSelbRec, ipOf, json, normRec, quem, readJsonBody, txt, withLock, writeJsonAtomic,
} = require('../lib/base');
const { CFG } = require('../lib/config');
const config = require('../lib/config'); // valores que mudam, lidos na hora: INT_MAX_DIAS, INT_MINUTOS, SNMP_COMUNIDADE, SNMP_PORTA, SUPR_DIAS, SUPR_HORAS, TROCA_ALERTA_PCT, TROCA_MIN, TROCA_SALTO
const { canRead } = require('../lib/acesso');
const { RecebOCR } = require('./recebimentos');
const { lerLocais } = require('./locais');
const { lerSelbsCad } = require('./selbs');
const {
  MON_DIR, descImp, ipOk, limparPausasVencidas, localCompleto, principalDe, registrarAlerta, selbPausado, ultimosLocais,
} = require('./monitor');
const mMonitor = require('./monitor'); // valores que mudam, lidos na hora: monitor

// ------------------------------------------------------------------ suprimentos das impressoras (SNMP)
// A cada SUPRIMENTOS_HORAS horas (padrão 6) lê, por SNMP, os níveis de tinta/toner e da caixa de manutenção
// de cada SELB com IP (pula as fora do ar e as pausadas). Consulta de ~100 bytes; resposta de poucas centenas.
// Último resultado em recebimentos/monitor/suprimentos.json; histórico em suprimentos-AAAA-MM.jsonl.
const snmp = require('../snmp');
const SUPR_FILE = path.join(MON_DIR, 'suprimentos.json');
let supr = { rodada: null, selbs: {} }, suprRodando = null;
try { supr = { ...supr, ...JSON.parse(fs.readFileSync(SUPR_FILE, 'utf8')) }; } catch { /* primeira vez */ }
// quando a leitura falha, uma sonda pequena separa as causas: SNMP desligado, comunidade errada ou rede
async function diagnosticarSnmp(c, com, e) {
  const opc = { timeout: 2000, repeticoes: 0, porta: config.SNMP_PORTA };
  if (!/sem resposta/.test(e.message)) return e.message;
  // já respondeu algo na leitura (ou responde à sonda): SNMP ok, problema no meio do caminho
  const r = e.nenhumaResposta ? null : await snmp.sondar(c.ip, com, opc).catch(() => null);
  if (!e.nenhumaResposta || r) return `a impressora responde por SNMP${r ? ` (${r.versao})` : ''}, mas a leitura dos suprimentos não terminou (respostas não chegaram). Tente de novo; se repetir, a rede até ela pode estar descartando pacotes UDP grandes (VPN/firewall)`;
  if (com !== 'public' && await snmp.sondar(c.ip, 'public', opc).catch(() => null)) return `comunidade SNMP "${com}" não aceita; a impressora responde com "public" — corrija no cadastro do SELB`;
  const est = mMonitor.monitor.estados[c.ip];
  if (est && est.online === false) return 'a impressora está fora do ar (não responde ao ping)';
  return `a impressora ${est && est.online ? 'está na rede (responde ao ping), mas ' : ''}não responde por SNMP com a comunidade "${com}". Na página da impressora (pelo IP), confira: SNMPv1/v2c ativado, comunidade de leitura "${com}" e se não há filtro de IP/acesso restrito. Epson: Web Config > Segurança de rede > Protocolo > SNMPv1/v2c`;
}
async function lerUma(c) {
  const com = c.comunidade || config.SNMP_COMUNIDADE;
  try {
    const r = await snmp.lerSuprimentos(c.ip, com, { timeout: 2500, repeticoes: 1, porta: config.SNMP_PORTA });
    return { ...r, ip: c.ip };
  } catch (e) { return { ok: false, ip: c.ip, erro: await diagnosticarSnmp(c, com, e), sysDescr: e.sysDescr || '', lidoEm: new Date().toISOString() }; }
}
// lê um SELB e processa (alertas, trocas); devolve a linha do histórico. Leituras do mesmo SELB não se sobrepõem
// (rodada normal e monitoramento intensivo ao mesmo tempo)
const lendoSelb = new Map();
function lerEProcessar(c) {
  const k = chaveSelbRec(c.selb);
  if (lendoSelb.has(k)) return lendoSelb.get(k);
  const p = (async () => processarLeitura(c, await lerUma(c)))().finally(() => lendoSelb.delete(k));
  lendoSelb.set(k, p);
  return p;
}
// leitura pronta (feita aqui ou enviada pelo coletor da unidade) -> último resultado, alertas e trocas; devolve a linha do histórico
async function processarLeitura(c, r) {
  const k = chaveSelbRec(c.selb), ant = supr.selbs[k];
  if (ant && ant.lidoEm && r.lidoEm && Date.parse(ant.lidoEm) > Date.parse(r.lidoEm)) return { r, linha: null }; // chegou fora de ordem (caixa postal)
  supr.selbs[k] = { selb: c.selb, ...r };
  if (r.ok) await alertasSuprimento(c, ant, r).catch(e => console.error('alertas:', e.message));
  if (r.ok) await registrarTrocas(c, ant, r).catch(e => console.error('trocas:', e.message));
  return { r, linha: r.ok ? JSON.stringify({ t: r.lidoEm, s: c.selb, i: r.itens.map(i => [i.item, i.pct, i.estado, i.desc]), ...(r.contador ? { c: r.contador.total } : {}) }) : null };
}
// leituras que o coletor da unidade enviou: histórico e último resultado gravados
async function gravarLeiturasColetor(linhas) {
  await gravarHistSup(linhas);
  await writeJsonAtomic(SUPR_FILE, supr);
}
const gravarHistSup = linhas => linhas.length ? fsp.appendFile(path.join(MON_DIR, `suprimentos-${new Date().toISOString().slice(0, 7)}.jsonl`), linhas.join('\n') + '\n') : null;
async function rodadaSuprimentos({ selb = '', forcar = false } = {}) {
  if (quem.getStore()) return quem.exit(() => rodadaSuprimentos({ selb, forcar })); // tarefa automática: não leva o usuário do pedido que a disparou
  if (suprRodando) return suprRodando;
  suprRodando = (async () => {
    limparPausasVencidas();
    if (mMonitor.monitor.pausa.geral && !forcar) return { pausado: true };
    // impressoras de unidade: quem lê é o coletor de lá (a Central nunca chama esses IPs)
    let cads = (await lerSelbsCad()).selbs.filter(c => ipOk(c.ip) && !c.coletor);
    if (selb) cads = cads.filter(c => chaveSelbRec(c.selb) === chaveSelbRec(selb));
    // automática: pula pausadas e fora do ar; manual ("Ler suprimentos"): tenta todas as não pausadas
    else cads = cads.filter(c => !selbPausado(c.selb) && (forcar || !(mMonitor.monitor.estados[c.ip] && mMonitor.monitor.estados[c.ip].online === false)));
    const fila = [...cads], linhas = [];
    const trabalhar = async () => {
      while (fila.length) {
        const { linha } = await lerEProcessar(fila.shift());
        if (linha) linhas.push(linha);
      }
    };
    await Promise.all(Array.from({ length: Math.min(8, cads.length) }, trabalhar));
    let erro = null; // problema do servidor (disco cheio, permissão...): conta como falha da rodada
    await Promise.resolve(gravarHistSup(linhas)).catch(e => { erro = 'gravar o histórico: ' + e.message; });
    if (!selb) supr.rodada = new Date().toISOString();
    // SELB que saiu do cadastro (ou ficou sem IP) sai da lista
    const validos = new Set((await lerSelbsCad()).selbs.filter(c => ipOk(c.ip)).map(c => chaveSelbRec(c.selb))); // inclui os de unidade
    for (const k of Object.keys(supr.selbs)) if (!validos.has(k)) delete supr.selbs[k];
    await writeJsonAtomic(SUPR_FILE, supr).catch(e => { console.error('suprimentos:', e.message); erro = erro || 'gravar as leituras: ' + e.message; });
    return { tentadas: cads.length, lidas: linhas.length, erro };
  })().finally(() => { suprRodando = null; });
  return suprRodando;
}
// ---- monitoramento intensivo: impressoras escolhidas lidas a cada 5-60 min até um prazo (ou até parar).
// Cada leitura entra no histórico, nos alertas e nas trocas como as da rodada normal. monitor/intensivo.json
const INT_FILE = path.join(MON_DIR, 'intensivo.json');
let intensivo = { ativos: [], encerrados: [] };
try { intensivo = { ...intensivo, ...JSON.parse(fs.readFileSync(INT_FILE, 'utf8')) }; } catch { /* primeira vez */ }
const salvarIntensivo = () => writeJsonAtomic(INT_FILE, intensivo).catch(e => console.error('intensivo:', e.message));
function encerrarIntensivo(a, motivo) {
  intensivo.ativos = intensivo.ativos.filter(x => x !== a);
  intensivo.encerrados = [{ ...a, fim: new Date().toISOString(), motivo }, ...intensivo.encerrados];
  arquivar('intensivo', intensivo.encerrados.slice(100), x => x.fim);
  intensivo.encerrados = intensivo.encerrados.slice(0, 100);
  audit({ acao: 'monitor_intensivo_fim', selb: a.selb, motivo, leituras: a.leituras || 0 }).catch(() => {});
}
let intRodando = false;
async function rodadaIntensiva() {
  if (quem.getStore()) return quem.exit(() => rodadaIntensiva()); // tarefa automática: não leva o usuário do pedido que a disparou
  if (intRodando) return;
  intRodando = true;
  try {
    const agora = Date.now();
    let mudou = false;
    for (const a of [...intensivo.ativos]) if (Date.parse(a.ate) <= agora) { encerrarIntensivo(a, 'prazo'); mudou = true; }
    // a hora de ler (com 15 s de folga, a verificação é a cada 30 s)
    const devidos = intensivo.ativos.filter(a => !a.ultima || Date.parse(a.ultima) + a.min * 60000 - 15000 <= agora);
    if (devidos.length) {
      const cads = new Map((await lerSelbsCad()).selbs.map(c => [chaveSelbRec(c.selb), c])), linhas = [];
      const fila = [...devidos];
      await Promise.all(Array.from({ length: Math.min(8, fila.length) }, async () => {
        while (fila.length) {
          const a = fila.shift(), c = cads.get(chaveSelbRec(a.selb));
          if (!c || !ipOk(c.ip)) { encerrarIntensivo(a, 'sem IP no cadastro'); continue; }
          if (c.coletor) { encerrarIntensivo(a, 'impressora de unidade (lida pelo coletor de lá)'); continue; }
          a.ultima = new Date().toISOString();
          if (mMonitor.monitor.pausa.geral || selbPausado(c.selb)) { a.pulos = (a.pulos || 0) + 1; continue; } // pausada: não lê
          const { r, linha } = await lerEProcessar(c);
          a.leituras = (a.leituras || 0) + 1;
          if (r.ok) { a.ultimoErro = ''; a.niveis = r.itens.filter(i => i.item !== 'outro').map(i => [i.item, i.pct]); }
          else { a.falhas = (a.falhas || 0) + 1; a.ultimoErro = String(r.erro || '').slice(0, 300); }
          if (linha) linhas.push(linha);
        }
      }));
      await gravarHistSup(linhas);
      await writeJsonAtomic(SUPR_FILE, supr).catch(e => console.error('suprimentos:', e.message));
      mudou = true;
    }
    if (mudou) await salvarIntensivo();
  } finally { intRodando = false; }
}
setInterval(() => rodadaIntensiva().catch(e => console.error('intensivo:', e.message)), 30000).unref();
async function intensivoRoute(req, res) {
  if (req.method === 'GET') { req.resume(); return json(res, 200, { ...intensivo, minutos: config.INT_MINUTOS, maxDias: config.INT_MAX_DIAS }); }
  if (req.method !== 'POST') { req.resume(); return json(res, 405, { erro: 'Método não permitido.' }); }
  let b; try { b = await readJsonBody(req, 50000); } catch { return json(res, 400, { erro: 'Dados inválidos.' }); }
  const lista = v => [...new Set((Array.isArray(v) ? v : []).map(x => txt(x, 40).trim()).filter(Boolean))].slice(0, 200);
  // parar: {parar: [SELB...]} ou {parar: 'todas'}
  if (b.parar) {
    const ks = b.parar === 'todas' ? null : new Set(lista(b.parar).map(chaveSelbRec));
    const n = intensivo.ativos.filter(a => !ks || ks.has(chaveSelbRec(a.selb)));
    for (const a of n) encerrarIntensivo(a, 'interrompido');
    await salvarIntensivo();
    return json(res, 200, { ...intensivo, parados: n.length });
  }
  // iniciar (ou mudar): {selbs, min, ate: ISO}
  const min = +b.min, ate = Date.parse(b.ate), agora = Date.now();
  if (!config.INT_MINUTOS.includes(min)) return json(res, 400, { erro: `Intervalo inválido (${config.INT_MINUTOS.join(', ')} min).` });
  if (!(ate > agora + 60000)) return json(res, 400, { erro: 'O prazo precisa ser no futuro.' });
  if (ate > agora + config.INT_MAX_DIAS * 86400000) return json(res, 400, { erro: `Prazo de no máximo ${config.INT_MAX_DIAS} dias.` });
  const cads = new Map((await lerSelbsCad()).selbs.map(c => [chaveSelbRec(c.selb), c]));
  const selbs = lista(b.selbs), erros = [], iniciados = [];
  if (!selbs.length) return json(res, 400, { erro: 'Escolha ao menos uma impressora.' });
  for (const s of selbs) {
    const c = cads.get(chaveSelbRec(s));
    if (!c || !ipOk(c.ip)) { erros.push(`${s}: sem IP no cadastro`); continue; }
    if (c.coletor) { erros.push(`${s}: impressora de unidade — lida pelo coletor de lá, a cada ${CFG.coletorMin} min`); continue; }
    const ja = intensivo.ativos.find(a => chaveSelbRec(a.selb) === chaveSelbRec(c.selb));
    const novo = { selb: c.selb, min, ate: new Date(ate).toISOString(), inicio: ja ? ja.inicio : new Date().toISOString(), ultima: ja ? ja.ultima : null,
      leituras: ja ? ja.leituras || 0 : 0, falhas: ja ? ja.falhas || 0 : 0, niveis: ja ? ja.niveis : null, ultimoErro: ja ? ja.ultimoErro || '' : '' };
    if (ja) Object.assign(ja, novo); else intensivo.ativos.push(novo);
    iniciados.push(c.selb);
  }
  await salvarIntensivo();
  await audit({ acao: 'monitor_intensivo', selbs: iniciados, min, ate: new Date(ate).toISOString(), ip: ipOf(req) });
  setTimeout(() => rodadaIntensiva().catch(e => console.error('intensivo:', e.message)), 200); // 1ª leitura já
  return json(res, 200, { ...intensivo, iniciados, erros });
}
// alerta quando tinta/toner/caixa cruza 25% (baixo) ou 5% (vazio) — uma vez por cruzamento
const NOME_ITEM = { preto: 'preto', azul: 'azul', magenta: 'magenta', amarelo: 'amarelo' };
async function alertasSuprimento(c, ant, r) {
  const grav = { ok: 0, baixo: 1, vazio: 2 };
  const antes = new Map(((ant && ant.ok && ant.itens) || []).map(i => [i.item + '|' + i.idx, i]));
  // códigos: o anotado no SELB vale mais que o da tabela do modelo (calculado só se houver alerta)
  let cods = null;
  const codsDe = async () => cods || (cods = { ...codsDoModelo(await catalogoCodigos(), modeloDoSelb(c, r)), ...RecebOCR.codigosObs(c.obs, c.cor === 'pb') });
  let local = null;
  for (const i of r.itens) {
    if (i.item === 'outro' || !['baixo', 'vazio'].includes(i.estado)) continue;
    const a = antes.get(i.item + '|' + i.idx);
    if (a && (grav[a.estado] ?? 0) >= grav[i.estado]) continue; // já estava assim (ou pior)
    if (local === null) local = await localCompleto(((await ultimosLocais()).get(chaveSelbRec(c.selb)) || {}).local);
    const toner = c.suprimento === 'toner' || /toner/i.test(i.desc + i.tipoTxt);
    const nome = i.item === 'caixa' ? 'Caixa de manutenção' : `${toner ? 'Toner' : 'Tinta'} ${NOME_ITEM[i.item]}`;
    const codigo = i.codigo || (await codsDe())[i.item] || '';
    const quanto = i.item === 'caixa' ? `${i.pct}% de vida útil` : `${i.pct}%`;
    await registrarAlerta({ tipo: 'suprimento', selb: c.selb, ip: c.ip, item: i.item, pct: i.pct, estado: i.estado, codigo,
      texto: `${i.estado === 'vazio' ? '🔴' : '🟡'} ${nome} ${i.estado === 'vazio' ? (i.item === 'caixa' ? 'precisa ser trocada' : 'acabando') : (i.item === 'caixa' ? 'perto do fim' : toner ? 'baixo' : 'baixa')}: ${quanto} — ${descImp(c, local)}${codigo ? ` · código ${codigo}` : ''}` });
  }
}
async function limparHistoricoSuprimentos() {
  const limite = new Date(Date.now() - config.SUPR_DIAS * 86400000).toISOString().slice(0, 7);
  for (const n of await fsp.readdir(MON_DIR).catch(() => [])) {
    const m = n.match(/^suprimentos-(\d{4}-\d{2})\.jsonl$/);
    if (m && m[1] < limite) await ARQ.arquivoInteiro('suprimentos', m[1], path.join(MON_DIR, n)); // vai para o arquivo (não apaga)
  }
}
// ---- códigos de tinta/toner/caixa por modelo: a maioria das impressoras não informa o código por SNMP.
// A tabela junta o que qualquer impressora do mesmo modelo informa, os códigos anotados na observação dos
// SELBs desse modelo e o que foi digitado na tabela (manual, prevalece). Vale para todas as do modelo.
const CODIGOS_FILE = path.join(RDIR, 'codigos.json');
const ITENS_COD = ['preto', 'azul', 'magenta', 'amarelo', 'caixa'];
async function lerCodigosManuais() { try { return JSON.parse(await fsp.readFile(CODIGOS_FILE, 'utf8')); } catch { return {}; } }
function modeloDoSelb(c, r) {
  const eq = r && r.ok ? (r.equipamento || snmp.equipamentoDe(r)) : null;
  const marca = (c && c.marca) || (eq && eq.marca) || '', modelo = (c && c.modelo) || (eq && eq.modelo) || '';
  return modelo ? { chave: normRec(`${marca} ${modelo}`), nome: [marca, modelo].filter(Boolean).join(' ') } : null;
}
async function catalogoCodigos() {
  const manual = await lerCodigosManuais(), mod = new Map();
  for (const c of (await lerSelbsCad()).selbs) {
    const r = supr.selbs[chaveSelbRec(c.selb)], m = modeloDoSelb(c, r);
    if (!m) continue;
    const e = mod.get(m.chave) || { chave: m.chave, nome: m.nome, selbs: [], votos: {} };
    e.selbs.push(c.selb);
    const votar = (item, cod, origem) => { if (!cod) return; const v = e.votos[item] = e.votos[item] || {}; v[cod + '|' + origem] = (v[cod + '|' + origem] || 0) + 1; };
    if (r && r.ok) for (const i of r.itens) if (ITENS_COD.includes(i.item)) votar(i.item, i.codigo, 'impressora');
    for (const [item, cod] of Object.entries(RecebOCR.codigosObs(c.obs, c.cor === 'pb'))) if (ITENS_COD.includes(item)) votar(item, cod, 'cadastro');
    mod.set(m.chave, e);
  }
  for (const [chave, v] of Object.entries(manual)) if (!mod.has(chave)) mod.set(chave, { chave, nome: v.nome || chave, selbs: [], votos: {} });
  for (const e of mod.values()) {
    e.codigos = {}; e.manual = {};
    for (const item of ITENS_COD) {
      const man = (manual[e.chave] || {})[item];
      if (man) e.manual[item] = man;
      // o que a impressora informa vale mais que o anotado; entre iguais, o mais comum
      const votos = Object.entries(e.votos[item] || {}).map(([k, n]) => { const [cod, origem] = k.split('|'); return { cod, origem, n: n + (origem === 'impressora' ? 1000 : 0) }; }).sort((a, b) => b.n - a.n);
      if (votos[0]) e.aprendido = { ...(e.aprendido || {}), [item]: { cod: votos[0].cod, origem: votos[0].origem } };
      e.codigos[item] = man ? { cod: man, origem: 'manual' } : votos[0] ? { cod: votos[0].cod, origem: votos[0].origem } : null;
      if (!e.codigos[item]) delete e.codigos[item];
    }
    delete e.votos;
  }
  return mod;
}
const codsDoModelo = (cat, m) => m && cat.get(m.chave) ? Object.fromEntries(Object.entries(cat.get(m.chave).codigos).map(([k, v]) => [k, v.cod])) : {};

// ---- trocas de tinta/toner/caixa: o nível de um item sobe de repente entre duas leituras
// (ex.: 4% -> 100%). Fica em monitor/trocas.json (não expira com o histórico de níveis).
const TROCAS_FILE = path.join(MON_DIR, 'trocas.json');
// troca: subiu pelo menos TROCA_SALTO pontos e foi a TROCA_MIN% ou mais (padrão 25 e 50; configuráveis)
async function lerTrocas() { try { return JSON.parse(await fsp.readFile(TROCAS_FILE, 'utf8')); } catch { return null; } }
const ehTroca = (de, para) => de != null && para != null && para - de >= config.TROCA_SALTO && para >= config.TROCA_MIN;
// troca antecipada: tinta/toner (não a caixa) trocado com mais de TROCA_ALERTA_PCT% ainda (0 desliga o alerta)
const ehAntecipada = t => config.TROCA_ALERTA_PCT > 0 && t.item !== 'caixa' && t.de > config.TROCA_ALERTA_PCT;
async function registrarTrocas(c, ant, r) {
  if (!ant || !ant.ok || !ant.itens) return;
  const antes = new Map(ant.itens.map(i => [i.item + '|' + i.idx, i]));
  const novas = [];
  for (const i of r.itens) {
    if (i.item === 'outro') continue;
    const a = antes.get(i.item + '|' + i.idx);
    if (a && ehTroca(a.pct, i.pct)) novas.push({ item: i.item, de: a.pct, para: i.pct, desc: i.desc, codigo: i.codigo });
  }
  if (!novas.length) return;
  const cods = { ...codsDoModelo(await catalogoCodigos(), modeloDoSelb(c, r)), ...RecebOCR.codigosObs(c.obs, c.cor === 'pb') };
  const loc = ((await ultimosLocais()).get(chaveSelbRec(c.selb)) || {}).local || '';
  const regs = novas.map(n => ({ id: crypto.randomBytes(5).toString('hex'), t: r.lidoEm, selb: c.selb, item: n.item, de: n.de, para: n.para,
    codigo: n.codigo || cods[n.item] || '', local: loc, modelo: [c.marca, c.modelo].filter(Boolean).join(' ') || r.modelo || '', origem: 'leitura' }));
  for (const t of regs) if (ehAntecipada(t)) t.antecipada = true;
  await withLock('trocas', async () => { const l = (await lerTrocas()) || []; l.push(...regs); await arquivar('trocas', l.slice(0, Math.max(0, l.length - 50000)), x => x.t); await writeJsonAtomic(TROCAS_FILE, l.slice(-50000)); });
  for (const t of regs) await audit({ acao: 'suprimento_trocado', selb: t.selb, item: t.item, de: t.de, para: t.para, codigo: t.codigo });
  for (const t of regs.filter(x => x.antecipada)) {
    const nome = { preto: 'Toner/tinta preto', azul: 'Tinta/toner azul (ciano)', magenta: 'Tinta/toner magenta', amarelo: 'Tinta/toner amarelo' }[t.item] || t.item;
    const onde = [t.modelo, await localCompleto(t.local)].filter(Boolean).join(' · ');
    await registrarAlerta({ tipo: 'troca_antecipada', selb: t.selb, ip: c.ip, item: t.item, pct: t.de, de: t.de, para: t.para, codigo: t.codigo,
      texto: `⚠️ Troca antecipada: ${nome} da ${t.selb} trocado com ${t.de}% ainda (foi a ${t.para}%)${t.codigo ? ' — ' + t.codigo : ''}${onde ? ' — ' + onde : ''}` });
  }
}
// primeira vez: procura trocas no histórico de níveis já guardado (suprimentos-AAAA-MM.jsonl)
async function trocasDoHistorico() {
  if (await lerTrocas()) return;
  const cads = new Map((await lerSelbsCad()).selbs.map(c => [chaveSelbRec(c.selb), c]));
  const ult = new Map(), out = [];
  for (const n of (await fsp.readdir(MON_DIR).catch(() => [])).filter(n => /^suprimentos-\d{4}-\d{2}\.jsonl$/.test(n)).sort()) {
    for (const l of (await fsp.readFile(path.join(MON_DIR, n), 'utf8').catch(() => '')).split('\n')) {
      let o; try { o = l && JSON.parse(l); } catch { o = null; }
      if (!o || !Array.isArray(o.i)) continue;
      for (const [item, pct, , desc] of o.i) {
        if (item === 'outro') continue;
        const k = chaveSelbRec(o.s) + '|' + item + '|' + desc, a = ult.get(k);
        if (a != null && ehTroca(a, pct)) { const c = cads.get(chaveSelbRec(o.s)) || {}; out.push({ id: crypto.randomBytes(5).toString('hex'), t: o.t, selb: o.s, item, de: a, para: pct, codigo: '', local: c.local || '', modelo: [c.marca, c.modelo].filter(Boolean).join(' '), origem: 'historico' }); }
        if (pct != null) ult.set(k, pct);
      }
    }
  }
  await withLock('trocas', async () => { if (!(await lerTrocas())) await writeJsonAtomic(TROCAS_FILE, out); });
  if (out.length) console.log(`trocas encontradas no histórico: ${out.length}`);
}
setTimeout(() => trocasDoHistorico().catch(e => console.error('trocas:', e.message)), 3000).unref();

async function suprimentosRoute(req, res, url, acao) {
  if (!canRead(req, url)) { req.resume(); return json(res, 401, { erro: 'Token de leitura necessário.' }); }
  if (acao === 'intensivo') return intensivoRoute(req, res);
  if (acao === 'contadores') return contadoresRoute(req, res, url);
  if (acao === 'contadores/pagina') return paginaImpressoraRoute(req, res, url);
  if (acao === 'testar') {
    // teste avulso (botão "Testar leitura" no cadastro): não grava nada
    if (req.method !== 'POST') { req.resume(); return json(res, 405, { erro: 'Método não permitido.' }); }
    let b; try { b = await readJsonBody(req); } catch { return json(res, 400, { erro: 'Dados inválidos.' }); }
    const ip = txt(b.ip, 15).trim();
    if (!ipOk(ip)) return json(res, 400, { erro: 'IP inválido.' });
    const r = await lerUma({ ip, comunidade: txt(b.comunidade, 64).trim() });
    await audit({ acao: 'suprimentos_teste', ip, ok: r.ok, ipCliente: ipOf(req) });
    // códigos do modelo (pelo que está no formulário ou pelo que a impressora informou)
    if (r.ok) r.modeloCod = codsDoModelo(await catalogoCodigos(), modeloDoSelb({ marca: txt(b.marca, 80).trim(), modelo: txt(b.modelo, 120).trim() }, r));
    return json(res, 200, r);
  }
  if (acao === 'ler') {
    if (req.method !== 'POST') { req.resume(); return json(res, 405, { erro: 'Método não permitido.' }); }
    let b = {}; try { b = await readJsonBody(req); } catch { /* sem corpo = todas */ }
    await rodadaSuprimentos({ selb: txt(b.selb, 40).trim(), forcar: true });
  } else if (acao === 'cadastro') {
    // dados do equipamento lidos pela rede (marca, modelo, série, tipo, cores, tinta/toner) que diferem do cadastro
    const sugestoes = [];
    for (const c of (await lerSelbsCad()).selbs) {
      const r = supr.selbs[chaveSelbRec(c.selb)];
      const eq = r && r.ok ? (r.equipamento || snmp.equipamentoDe(r)) : null;
      if (!eq) continue;
      const dif = {};
      for (const k of ['marca', 'modelo', 'serie']) if (eq[k] && normRec(eq[k]) !== normRec(c[k])) dif[k] = eq[k];
      // tipo: o nome do modelo só indica multifuncional com segurança; não rebaixa nem mexe em scanner
      if (eq.tipo && (eq.tipo === 'multifuncional' ? c.tipo === 'impressora' : !c.modelo && c.tipo !== eq.tipo && c.tipo !== 'scanner')) dif.tipo = eq.tipo;
      if (eq.cor && eq.cor !== c.cor) dif.cor = eq.cor;
      const ordem = a => ['preto', 'azul', 'magenta', 'amarelo'].filter(x => (a || []).includes(x)).join();
      if (eq.cores && ordem(eq.cores) !== ordem(c.cores)) dif.cores = eq.cores;
      if (eq.suprimento && eq.suprimento !== c.suprimento) dif.suprimento = eq.suprimento;
      if (Object.keys(dif).length) sugestoes.push({ selb: c.selb, lidoEm: r.lidoEm, modeloLido: r.modelo, dif });
    }
    return json(res, 200, { sugestoes });
  } else if (acao === 'trocas') {
    if (req.method !== 'GET') { req.resume(); return json(res, 405, { erro: 'Método não permitido.' }); }
    const dias = Math.max(1, Math.min(3650, +url.searchParams.get('dias') || 90));
    // período: últimos N dias, ou de/até (AAAA-MM-DD, dias inteiros no horário do servidor)
    const dataQ = k => { const v = String(url.searchParams.get(k) || ''); return /^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(Date.parse(v)) ? v : ''; };
    const de = dataQ('de'), ate = dataQ('ate');
    const desde = de ? new Date(de + 'T00:00:00').getTime() : Date.now() - dias * 86400000;
    const fim = ate ? new Date(ate + 'T23:59:59.999').getTime() : Infinity;
    const selb = txt(url.searchParams.get('selb'), 40).trim();
    // relatório: várias impressoras (selbs=A,B,C) e só as trocas antecipadas (antecipadas=1)
    const lista = new Set(String(url.searchParams.get('selbs') || '').split(',').map(x => chaveSelbRec(txt(x, 40))).filter(Boolean).slice(0, 1000));
    const soAnt = url.searchParams.get('antecipadas') === '1';
    // código e local atuais para as trocas antigas que não tinham (achadas no histórico)
    const cat = await catalogoCodigos(), cads = new Map((await lerSelbsCad()).selbs.map(c => [chaveSelbRec(c.selb), c]));
    const locs = await ultimosLocais(), principal = principalDe((await lerLocais()).locais);
    const trocas = ((await lerTrocas()) || []).filter(t => { const q = Date.parse(t.t); return q >= desde && q <= fim && (!selb || chaveSelbRec(t.selb) === chaveSelbRec(selb))
      && (!lista.size || lista.has(chaveSelbRec(t.selb))) && (!soAnt || ehAntecipada(t)); }).reverse().map(t => {
      const c = cads.get(chaveSelbRec(t.selb)), local = t.local || ((locs.get(chaveSelbRec(t.selb)) || {}).local || '');
      return { ...t, antecipada: ehAntecipada(t), codigo: t.codigo || (c ? { ...codsDoModelo(cat, modeloDoSelb(c, supr.selbs[chaveSelbRec(t.selb)])), ...RecebOCR.codigosObs(c.obs, c.cor === 'pb') }[t.item] || '' : ''),
        local, localPrincipal: principal(local), modelo: t.modelo || (c ? [c.marca, c.modelo].filter(Boolean).join(' ') : '') };
    });
    if (url.searchParams.get('formato') === 'csv') {
      // planilha (Excel em português: ; e BOM UTF-8)
      const NOMES = { preto: 'Preto', azul: 'Azul (ciano)', magenta: 'Magenta', amarelo: 'Amarelo', caixa: 'Caixa de manutenção' };
      const cel = v => { const x = String(v ?? ''); return /[;"\r\n]/.test(x) || /^[=+\-@]/.test(x) ? '"' + (/^[=+\-@]/.test(x) ? "'" : '') + x.replace(/"/g, '""') + '"' : x; };
      const dt = iso => { const d = new Date(iso), p = n => String(n).padStart(2, '0'); return [`${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()}`, `${p(d.getHours())}:${p(d.getMinutes())}`]; };
      const linhas = [['Data', 'Hora', 'SELB', 'Modelo', 'Local principal', 'Local', 'Item', 'Código', 'Nível antes (%)', 'Nível depois (%)', 'Antecipada'].join(';'),
        ...trocas.map(t => [...dt(t.t), t.selb, t.modelo, t.localPrincipal, t.local, NOMES[t.item] || t.item, t.codigo, t.de, t.para, t.antecipada ? 'sim' : 'não'].map(cel).join(';'))];
      const nome = `trocas${soAnt ? '-antecipadas' : ''}-${de || new Date(desde).toISOString().slice(0, 10)}-a-${ate || new Date().toISOString().slice(0, 10)}.csv`;
      res.writeHead(200, { ...SEC, 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${nome}"`, 'Cache-Control': 'no-store' });
      return res.end('\ufeff' + linhas.join('\r\n') + '\r\n');
    }
    return json(res, 200, { dias, de, ate, maxDias: config.SUPR_DIAS, trocas, limiteAntecipada: config.TROCA_ALERTA_PCT });
  } else if (acao === 'codigos') {
    if (req.method === 'PUT') {
      // grava os códigos digitados de um modelo ({chave, nome, codigos: {item: código}}); vazio = volta ao aprendido
      let b; try { b = await readJsonBody(req, 20000); } catch { return json(res, 400, { erro: 'Dados inválidos.' }); }
      const chave = normRec(txt(b.chave, 200));
      if (!chave) return json(res, 400, { erro: 'Modelo inválido.' });
      const limpo = v => txt(v, 30).toUpperCase().replace(/[^A-Z0-9 .\-\/]/g, '').trim();
      await withLock('codigos', async () => {
        const db = await lerCodigosManuais(), e = { nome: txt(b.nome, 200).trim() || chave };
        for (const item of ITENS_COD) { const v = limpo(b.codigos && b.codigos[item]); if (v) e[item] = v; }
        if (ITENS_COD.some(k => e[k])) db[chave] = e; else delete db[chave];
        await writeJsonAtomic(CODIGOS_FILE, db);
      });
      await audit({ acao: 'codigos_modelo', modelo: chave, ip: ipOf(req) });
    } else if (req.method !== 'GET') { req.resume(); return json(res, 405, { erro: 'Método não permitido.' }); }
    const cat = await catalogoCodigos();
    return json(res, 200, { modelos: [...cat.values()].sort((a, b) => b.selbs.length - a.selbs.length || a.nome.localeCompare(b.nome)) });
  } else if (acao === 'historico') {
    const selb = txt(url.searchParams.get('selb'), 40).trim(), dias = Math.max(1, Math.min(config.SUPR_DIAS, +url.searchParams.get('dias') || 90));
    if (!selb) return json(res, 400, { erro: 'Informe o SELB.' });
    const desde = Date.now() - dias * 86400000, pontos = [];
    for (const n of (await fsp.readdir(MON_DIR).catch(() => [])).filter(n => /^suprimentos-\d{4}-\d{2}\.jsonl$/.test(n)).sort()) {
      if (n.slice(12, 19) < new Date(desde).toISOString().slice(0, 7)) continue;
      for (const l of (await fsp.readFile(path.join(MON_DIR, n), 'utf8').catch(() => '')).split('\n')) {
        if (!l) continue;
        try { const o = JSON.parse(l); if (chaveSelbRec(o.s) === chaveSelbRec(selb) && Date.parse(o.t) >= desde) pontos.push({ t: o.t, itens: o.i }); } catch { /* linha incompleta */ }
      }
    }
    return json(res, 200, { selb, dias, pontos });
  } else if (req.method !== 'GET') { req.resume(); return json(res, 405, { erro: 'Método não permitido.' }); }
  // cada leitura leva os códigos do modelo (para quando a impressora não informa)
  const cat = await catalogoCodigos(), cads = new Map((await lerSelbsCad()).selbs.map(c => [chaveSelbRec(c.selb), c]));
  const selbs = Object.fromEntries(Object.entries(supr.selbs).map(([k, r]) => [k, { ...r, modeloCod: codsDoModelo(cat, modeloDoSelb(cads.get(k), r)) }]));
  // situação (baixo/vazio) pelos limites atuais (podem ter mudado depois da leitura)
  for (const r of Object.values(selbs)) if (r.ok && r.itens) r.itens = r.itens.map(i => i.pct != null ? { ...i, estado: snmp.estadoPct(i.pct) } : i);
  json(res, 200, { horas: config.SUPR_HORAS, rodada: supr.rodada, lendo: !!suprRodando, inicio: CFG.suprInicio, proxima: SUP_AG.proxima, proximaMotivo: SUP_AG.motivo, falha: SUP_AG.falha, limites: { baixo: CFG.limiteBaixo, vazio: CFG.limiteVazio }, selbs });
}
// ---- contadores de páginas: valor no início e no fim de um período, pelas leituras do histórico (as que deram certo).
// Início = última leitura antes do período (ou a primeira dentro dele, "parcial"); fim = última leitura até o fim.
const PAG_FILE = path.join(MON_DIR, 'contador-paginas.json');
// página da impressora onde ficam os contadores (abre no navegador de quem usa, pelo IP); ajustável por marca
const PAGINAS_PADRAO = {
  HP: '/hp/device/InternalPages/Index?id=UsagePage',
  // Epson: "Estado de utilização" (INFO_PRTINFO é o "Estado do produto"; o painel mostra os dois na mesma moldura)
  Epson: '/PRESENTATION/ADVANCED/INFO_MENTINFO/TOP',
  Brother: '/general/information.html?kind=item',
  Ricoh: '/web/guest/pt/websys/status/getUnificationCounter.cgi',
};
// padrões antigos que estavam errados: se ficaram salvos, valem como "padrão" (vem o novo)
const PADROES_ANTIGOS = { Epson: ['/PRESENTATION/ADVANCED/INFO_PRTINFO/TOP'] };
async function lerPaginasCont() {
  let salvo = {}; try { salvo = JSON.parse(await fsp.readFile(PAG_FILE, 'utf8')); } catch { /* sem ajustes */ }
  for (const [m, velhos] of Object.entries(PADROES_ANTIGOS)) if (velhos.includes(salvo[m])) delete salvo[m];
  return { ...PAGINAS_PADRAO, ...salvo };
}
const dataDia = v => { v = String(v || ''); return /^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(Date.parse(v)) ? v : ''; };
// ---- captura da página de contadores: o servidor busca a página no site da impressora (só IPs do cadastro de SELBs:
// PCs nunca) e devolve o conteúdo em base64; a interface limpa (sem scripts), embute CSS e imagens e imprime dentro
// da moldura da Central. GET /api/suprimentos/contadores/pagina?selb=X[&u=/caminho] (u: quadros, CSS e imagens da página)
const impWeb = require('../impressora-web');
async function paginaImpressoraRoute(req, res, url) {
  req.resume();
  if (req.method !== 'GET') return json(res, 405, { erro: 'Método não permitido.' });
  const selb = txt(url.searchParams.get('selb'), 40).trim(), k = chaveSelbRec(selb);
  const c = k && (await lerSelbsCad()).selbs.find(x => chaveSelbRec(x.selb) === k);
  if (!c || !ipOk(c.ip)) return json(res, 404, { erro: 'Impressora sem IP no cadastro de SELBs.' });
  if (c.coletor) return json(res, 422, { erro: 'Impressora de unidade (fora da rede da Central): a Central não acessa a página dela. Abra a página pela rede da unidade.' });
  let caminho = url.searchParams.get('u');
  const principal = caminho == null;
  if (principal) {
    const pags = await lerPaginasCont(), marca = c.marca || ((supr.selbs[k] || {}).equipamento || {}).marca || '';
    const chave = Object.keys(pags).find(m => m.toLowerCase() === marca.toLowerCase());
    caminho = (chave && pags[chave]) || '/';
  }
  try {
    const r = await impWeb.buscar(c.ip, txt(caminho, 600));
    if (principal) await audit({ acao: 'contador_pagina_capturada', selb: c.selb, ip: c.ip, caminho, status: r.status, ipCliente: ipOf(req) });
    return json(res, 200, { selb: c.selb, ip: c.ip, caminho, final: r.final, https: r.https, status: r.status, tipo: r.tipo, dados: r.corpo.toString('base64') });
  } catch (e) {
    return json(res, e.codigo || 502, { erro: e.codigo === 400 ? e.message : `Não foi possível abrir a página da impressora (${e.message}).` });
  }
}
async function contadoresRoute(req, res, url) {
  if (req.method === 'PUT') {
    // { marca, caminho }: caminho vazio = sem página de contadores (abre a página inicial); { padrao: true } = volta ao padrão
    let b; try { b = await readJsonBody(req); } catch { return json(res, 400, { erro: 'Dados inválidos.' }); }
    const marca = txt(b.marca, 40).trim(), caminho = txt(b.caminho, 300).trim();
    if (!marca) return json(res, 400, { erro: 'Informe a marca.' });
    // só o caminho dentro da impressora (o endereço é sempre http://IP da impressora)
    if (caminho && (!caminho.startsWith('/') || caminho.startsWith('//') || /[\s\\<>"]/.test(caminho))) return json(res, 400, { erro: 'O caminho deve começar com / (ex.: /contadores.html), sem o IP.' });
    await withLock('contador-paginas', async () => {
      let db = {}; try { db = JSON.parse(await fsp.readFile(PAG_FILE, 'utf8')); } catch { /* primeira vez */ }
      if (caminho) db[marca] = caminho; else if (PAGINAS_PADRAO[marca]) db[marca] = ''; else delete db[marca];
      if (!caminho && b.padrao && PAGINAS_PADRAO[marca]) delete db[marca];
      await writeJsonAtomic(PAG_FILE, db);
    });
    await audit({ acao: 'contador_pagina', marca, caminho, ip: ipOf(req) });
    return json(res, 200, { paginas: await lerPaginasCont() });
  }
  if (req.method !== 'GET') { req.resume(); return json(res, 405, { erro: 'Método não permitido.' }); }
  // período: de/até (AAAA-MM-DD, dias inteiros no horário do servidor); padrão = do dia 1 do mês até hoje
  const hoje = new Date(), p2 = n => String(n).padStart(2, '0');
  const de = dataDia(url.searchParams.get('de')) || `${hoje.getFullYear()}-${p2(hoje.getMonth() + 1)}-01`;
  const ate = dataDia(url.searchParams.get('ate')) || `${hoje.getFullYear()}-${p2(hoje.getMonth() + 1)}-${p2(hoje.getDate())}`;
  if (ate < de) return json(res, 400, { erro: 'O fim do período é antes do início.' });
  const ini = new Date(de + 'T00:00:00').getTime(), fim = new Date(ate + 'T23:59:59.999').getTime();
  const pts = new Map(); // SELB -> { antes, primeiro, ultimo } ({t, v})
  const ateMes = new Date(fim).toISOString().slice(0, 7);
  for (const n of (await fsp.readdir(MON_DIR).catch(() => [])).filter(n => /^suprimentos-\d{4}-\d{2}\.jsonl$/.test(n)).sort()) {
    if (n.slice(12, 19) > ateMes) continue;
    for (const l of (await fsp.readFile(path.join(MON_DIR, n), 'utf8').catch(() => '')).split('\n')) {
      if (!l || !l.includes('"c":')) continue;
      let o; try { o = JSON.parse(l); } catch { continue; } // linha incompleta
      if (typeof o.c !== 'number') continue;
      const q = Date.parse(o.t); if (!(q <= fim)) continue;
      const k = chaveSelbRec(o.s), e = pts.get(k) || {}, pt = { t: o.t, v: o.c };
      if (q < ini) { if (!e.antes || q >= Date.parse(e.antes.t)) e.antes = pt; }
      else { if (!e.primeiro || q < Date.parse(e.primeiro.t)) e.primeiro = pt; if (!e.ultimo || q >= Date.parse(e.ultimo.t)) e.ultimo = pt; }
      pts.set(k, e);
    }
  }
  const locs = await ultimosLocais(), principal = principalDe((await lerLocais()).locais);
  const impressoras = (await lerSelbsCad()).selbs.filter(c => ipOk(c.ip)).map(c => {
    const k = chaveSelbRec(c.selb), r = supr.selbs[k] || {}, e = pts.get(k) || {};
    const inicio = e.antes || e.primeiro || null, final = e.ultimo || null;
    const local = c.local || ((locs.get(k) || {}).local || '');
    const eq = r.equipamento || {};
    const o = {
      selb: c.selb, ip: c.ip, coletor: c.coletor || '', marca: c.marca || eq.marca || '', modelo: c.modelo || eq.modelo || r.modelo || '', serie: c.serie || r.serie || '',
      local, localPrincipal: principal(local), unidade: (r.contador && r.contador.unidade) || '',
      inicio, fim: final, parcial: !!(inicio && !e.antes),
      ultimaLeitura: r.lidoEm ? { t: r.lidoEm, ok: !!r.ok, erro: r.ok ? '' : r.erro || '', semContador: !!(r.ok && !r.contador) } : null,
    };
    if (inicio && final && final !== inicio) {
      const d = final.v - inicio.v;
      if (d >= 0) o.paginas = d; else o.reiniciado = true; // contador voltou (placa trocada ou zerado)
    } else if (inicio && final) o.paginas = 0;
    return o;
  }).sort((a, b) => a.selb.localeCompare(b.selb, 'pt', { numeric: true }));
  if (url.searchParams.get('formato') === 'csv') {
    const cel = v => { const x = String(v ?? ''); return /[;"\r\n]/.test(x) || /^[=+\-@]/.test(x) ? '"' + (/^[=+\-@]/.test(x) ? "'" : '') + x.replace(/"/g, '""') + '"' : x; };
    const dt = iso => { if (!iso) return ''; const d = new Date(iso); return `${p2(d.getDate())}/${p2(d.getMonth() + 1)}/${d.getFullYear()} ${p2(d.getHours())}:${p2(d.getMinutes())}`; };
    const linhas = [['SELB', 'Marca', 'Modelo', 'Nº de série', 'IP', 'Local principal', 'Local', 'Contador no início', 'Lido em', 'Contador no fim', 'Lido em', 'Páginas no período', 'Observação'].join(';'),
      ...impressoras.map(i => [i.selb, i.marca, i.modelo, i.serie, i.ip, i.localPrincipal, i.local, i.inicio ? i.inicio.v : '', dt(i.inicio && i.inicio.t), i.fim ? i.fim.v : '', dt(i.fim && i.fim.t),
        i.paginas ?? '', i.reiniciado ? 'contador reiniciado no período' : i.parcial ? 'primeira leitura dentro do período' : !i.inicio ? 'sem leitura do contador' : ''].map(cel).join(';'))];
    res.writeHead(200, { ...SEC, 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="contadores-${de}-a-${ate}.csv"`, 'Cache-Control': 'no-store' });
    return res.end('﻿' + linhas.join('\r\n') + '\r\n');
  }
  json(res, 200, { de, ate, rodada: supr.rodada, horas: config.SUPR_HORAS, paginas: await lerPaginasCont(), padrao: PAGINAS_PADRAO, impressoras });
}

// ---- agenda da leitura automática: a cada SUPR_HORAS; com horário inicial (ex.: 12:00), nos horários 12:00 + n × intervalo
// do dia (no fuso configurado); sem ele, contando da última rodada. Rodada que falha por problema do SERVIDOR (erro
// interno, disco, ou nenhuma impressora respondeu — rede do servidor) é repetida em suprRetentarMin, até suprTentativas vezes.
const SUP_AG = { t: null, tentativa: 0, proxima: null, motivo: '', falha: null };
// diferença entre o relógio do fuso e o UTC, em ms, no instante ms
function deslocFuso(ms, tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
    .formatToParts(ms).filter(x => x.type !== 'literal').map(x => [x.type, +x.value]));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000;
}
// próximo horário "inicio + k × passo" depois de agora (a sequência recomeça no horário inicial de cada dia)
function proximaAncorada(agora, inicio, passo, tz) {
  const [hh, mm] = inicio.split(':').map(Number), off = deslocFuso(agora, tz), parede = new Date(agora + off);
  const base = Date.UTC(parede.getUTCFullYear(), parede.getUTCMonth(), parede.getUTCDate(), hh, mm) - off;
  const doDia = Math.max(1, Math.ceil(86400000 / passo)); // quantas cabem num dia a partir do horário inicial
  for (let dia = -1; dia <= 1; dia++) for (let k = 0; k < doDia; k++) {
    const t = base + dia * 86400000 + k * passo;
    if (t > agora + 1000 && t < base + (dia + 1) * 86400000) return t;
  }
  return base + 86400000;
}
function proximaSupNormal() {
  const passo = config.SUPR_HORAS * 3600000;
  if (CFG.suprInicio) return Math.max(5000, proximaAncorada(Date.now(), CFG.suprInicio, passo, CFG.fuso) - Date.now());
  return Math.max(60000, (supr.rodada ? Date.parse(supr.rodada) : Date.now()) + passo - Date.now());
}
function agendarSup(ms, motivo) {
  clearTimeout(SUP_AG.t);
  SUP_AG.proxima = new Date(Date.now() + ms).toISOString(); SUP_AG.motivo = motivo;
  SUP_AG.t = setTimeout(() => quem.exit(rodarSupAgendada), ms); SUP_AG.t.unref();
}
async function rodarSupAgendada() {
  if (quem.getStore()) return quem.exit(() => rodarSupAgendada()); // tarefa automática: não leva o usuário do pedido que a disparou
  let falha = null, r = null;
  try { r = await rodadaSuprimentos(); } catch (e) { falha = 'erro no servidor: ' + e.message; }
  if (!falha && r && r.erro) falha = 'erro no servidor ao ' + r.erro;
  if (!falha && r && r.tentadas >= 2 && r.lidas === 0) falha = `nenhuma das ${r.tentadas} impressoras respondeu — provável problema de rede do servidor`;
  if (falha) {
    SUP_AG.falha = { erro: falha, quando: new Date().toISOString(), tentativa: SUP_AG.tentativa + 1, de: CFG.suprTentativas + 1 };
    console.error('suprimentos: rodada falhou:', falha);
    await audit({ acao: 'suprimentos_rodada_falhou', erro: falha, tentativa: SUP_AG.tentativa + 1 });
    if (SUP_AG.tentativa < CFG.suprTentativas) { SUP_AG.tentativa++; return agendarSup(CFG.suprRetentarMin * 60000, 'nova tentativa'); }
  } else SUP_AG.falha = null;
  SUP_AG.tentativa = 0;
  agendarSup(proximaSupNormal(), 'normal');
}
// mudou intervalo/horário: recalcula (se não estiver no meio das novas tentativas)
const reagendarSup = () => { if (!SUP_AG.tentativa) agendarSup(proximaSupNormal(), 'normal'); };
// ao subir: leitura em 2 min se a última está velha (ou nunca houve); senão, no próximo horário
agendarSup(!supr.rodada || Date.now() - Date.parse(supr.rodada) > config.SUPR_HORAS * 3600000 ? 120000 : proximaSupNormal(), 'normal');
setTimeout(() => limparHistoricoSuprimentos().catch(() => {}), 90000).unref();
setInterval(() => limparHistoricoSuprimentos().catch(() => {}), 86400000).unref();

Object.assign(module.exports, {
  gravarLeiturasColetor, processarLeitura, reagendarSup, suprimentosRoute,
});
// leituras atuais (o monitor usa a marca lida, para achar a página de status da impressora)
Object.defineProperties(module.exports, { supr: { enumerable: true, get: () => supr } });
