'use strict';
/*
  Cliente SNMP mínimo (v2c com GetBulk; v1 com GetNext como alternativa), sem dependências,
  e a leitura dos suprimentos de impressora pela Printer MIB (RFC 3805):
    prtMarkerSuppliesTable  1.3.6.1.2.1.43.11.1.1   (classe, tipo, descrição, capacidade, nível, cor)
    prtMarkerColorantTable  1.3.6.1.2.1.43.12.1.1.4 (nome da cor: black, cyan, ...)
    hrDeviceDescr           1.3.6.1.2.1.25.3.2.1.3  (modelo)
    prtGeneralSerialNumber  1.3.6.1.2.1.43.5.1.1.17 (nº de série)
*/
const dgram = require('dgram');
const { ehAcessorio } = require('./erros-painel'); // texto de acessório (leitor de cartão, fax...): não é erro de impressão
const crypto = require('crypto');

// ------------------------------------------------------------------ BER
function len(n) {
  if (n < 128) return Buffer.from([n]);
  const b = []; while (n > 0) { b.unshift(n & 0xff); n >>= 8; }
  return Buffer.from([0x80 | b.length, ...b]);
}
const tlv = (tag, v) => Buffer.concat([Buffer.from([tag]), len(v.length), v]);
function int(n) {
  const b = [];
  do { b.unshift(n & 0xff); n = Math.floor(n / 256); } while (n !== 0 && n !== -1);
  if ((n === 0 && b[0] & 0x80) || (n === -1 && !(b[0] & 0x80))) b.unshift(n === 0 ? 0 : 0xff);
  return tlv(0x02, Buffer.from(b));
}
function oid(str) {
  const p = str.split('.').map(Number), out = [40 * p[0] + p[1]];
  for (const n of p.slice(2)) {
    const b = [n & 0x7f]; let v = Math.floor(n / 128);
    while (v > 0) { b.unshift((v & 0x7f) | 0x80); v = Math.floor(v / 128); }
    out.push(...b);
  }
  return tlv(0x06, Buffer.from(out));
}
const seq = (...partes) => tlv(0x30, Buffer.concat(partes));

function mensagem(versao, comunidade, tipoPdu, id, a, b, oids) {
  const vbs = seq(...oids.map(o => seq(oid(o), Buffer.from([0x05, 0x00]))));
  return seq(int(versao), tlv(0x04, Buffer.from(comunidade, 'utf8')), tlv(tipoPdu, Buffer.concat([int(id), int(a), int(b), vbs])));
}

function ler(buf, off) {
  const tag = buf[off]; let l = buf[off + 1], p = off + 2;
  if (l & 0x80) { const n = l & 0x7f; l = 0; for (let k = 0; k < n; k++) l = l * 256 + buf[p + k]; p += n; }
  return { tag, ini: p, fim: p + l };
}
function filhos(buf, no) { const out = []; let p = no.ini; while (p < no.fim) { const f = ler(buf, p); out.push(f); p = f.fim; } return out; }
function valor(buf, no) {
  const v = buf.subarray(no.ini, no.fim);
  switch (no.tag) {
    case 0x02: return !v.length ? 0 : v.length <= 6 ? v.readIntBE(0, v.length) : Number(BigInt.asIntN(v.length * 8, BigInt('0x' + v.toString('hex'))));
    case 0x04: return v;
    case 0x06: {
      const p = [Math.floor(v[0] / 40), v[0] % 40]; let n = 0;
      for (const x of v.subarray(1)) { n = n * 128 + (x & 0x7f); if (!(x & 0x80)) { p.push(n); n = 0; } }
      return p.join('.');
    }
    case 0x41: case 0x42: case 0x43: case 0x46: { let n = 0; for (const x of v) n = n * 256 + x; return n; }
    case 0x05: return null;
    case 0x80: case 0x81: case 0x82: return { fim: true }; // noSuchObject / noSuchInstance / endOfMibView
    default: return v;
  }
}
function decodificar(buf) {
  const raiz = ler(buf, 0), [, , pdu] = filhos(buf, raiz);
  const [id, erro, indice, vbs] = filhos(buf, pdu);
  return {
    tipo: pdu.tag, id: valor(buf, id), erro: valor(buf, erro), indice: valor(buf, indice), // GetBulk: erro = non-repeaters, indice = max-repetitions
    vbs: filhos(buf, vbs).map(vb => { const [o, v] = filhos(buf, vb); return { oid: valor(buf, o), valor: valor(buf, v), tag: v.tag }; }),
  };
}

// ------------------------------------------------------------------ transporte
function pedir(sock, host, porta, msg, id, timeout) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => { sock.removeListener('message', ao); reject(new Error('sem resposta')); }, timeout);
    function ao(buf) {
      let r; try { r = decodificar(buf); } catch { return; }
      if (r.id !== id) return;
      clearTimeout(t); sock.removeListener('message', ao); resolve(r);
    }
    sock.on('message', ao);
    sock.send(msg, porta, host, e => { if (e) { clearTimeout(t); sock.removeListener('message', ao); reject(e); } });
  });
}
async function pedirComRepeticao(sock, host, porta, montar, opc) {
  let ultimo;
  for (let k = 0; k <= opc.repeticoes; k++) {
    const id = crypto.randomInt(1, 2 ** 31 - 1);
    try { return await pedir(sock, host, porta, montar(id), id, opc.timeout); } catch (e) { ultimo = e; }
  }
  throw ultimo;
}
const dentro = (o, raiz) => o === raiz || o.startsWith(raiz + '.');

// percorre as subárvores pedidas; devolve Map(oid -> valor)
// v2c com GetBulk em respostas pequenas (cabem num pacote: alguns firewalls/VPNs descartam UDP fragmentado);
// se falhar, tenta pedaços menores e, por fim, v1 com GetNext (uma linha por pedido).
async function percorrer(host, comunidade, raizes, opc = {}) {
  opc = { porta: 161, timeout: 1500, repeticoes: 1, maxVbs: 30, versao: 'auto', ...opc };
  const sock = dgram.createSocket('udp4'), out = new Map();
  let respondeu = false;
  try {
    await new Promise((ok, erro) => { sock.once('error', erro); sock.bind(0, ok); });
    if (opc.versao !== 'v1') {
      let ativos = raizes.map(r => ({ raiz: r, ultimo: r })), orcamento = opc.maxVbs, falhaV2;
      for (let volta = 0; ativos.length && volta < 300; volta++) {
        // até "orcamento" valores por resposta; com muitas colunas, pede só algumas de cada vez
        const lote = ativos.slice(0, Math.max(1, Math.min(ativos.length, orcamento)));
        const maxRep = Math.max(1, Math.floor(orcamento / lote.length));
        let r;
        try {
          r = await pedirComRepeticao(sock, host, opc.porta, id => mensagem(1, comunidade, 0xa5, id, 0, maxRep, lote.map(a => a.ultimo)), opc);
          respondeu = true;
          if (r.erro === 1) throw new Error('resposta grande demais (tooBig)');
          if (r.erro) throw new Error('erro SNMP ' + r.erro);
        } catch (e) {
          // pedaços menores (sem nenhuma resposta ainda, vai direto ao menor: um valor por pedido)
          if (orcamento > 1) { orcamento = respondeu && orcamento > 8 ? 8 : 1; volta--; continue; }
          falhaV2 = e; break;
        }
        const n = lote.length, acabou = new Set();
        r.vbs.forEach((vb, k) => {
          const a = lote[k % n];
          if (acabou.has(a) || !vb.oid || (vb.valor && vb.valor.fim) || !dentro(vb.oid, a.raiz)) { acabou.add(a); return; }
          if (vb.oid !== a.ultimo) { out.set(vb.oid, vb.valor); a.ultimo = vb.oid; }
        });
        // não avançou nenhuma coluna: evita laço infinito
        if (!r.vbs.length) lote.forEach(a => acabou.add(a));
        ativos = ativos.filter(a => !acabou.has(a));
      }
      if (!falhaV2) return { versao: 'v2c', valores: out };
      if (opc.versao === 'v2c') throw falhaV2;
    }
    for (const raiz of raizes) {
      let atual = raiz;
      for (let k = 0; k < 300; k++) {
        const r = await pedirComRepeticao(sock, host, opc.porta, id => mensagem(0, comunidade, 0xa1, id, 0, 0, [atual]), opc);
        respondeu = true;
        const vb = r.vbs[0];
        if (r.erro || !vb || !dentro(vb.oid, raiz) || (vb.valor && vb.valor.fim)) break;
        out.set(vb.oid, vb.valor); atual = vb.oid;
      }
    }
    return { versao: 'v1', valores: out };
  } catch (e) { e.nenhumaResposta = !respondeu; throw e; } finally { sock.close(); }
}

// sonda rápida (um pedido pequeno, sysDescr): diz se o equipamento responde por SNMP e com qual versão
async function sondar(host, comunidade, opc = {}) {
  opc = { porta: 161, timeout: 1500, repeticoes: 1, ...opc };
  const sock = dgram.createSocket('udp4'), raiz = '1.3.6.1.2.1.1.1';
  try {
    await new Promise((ok, erro) => { sock.once('error', erro); sock.bind(0, ok); });
    for (const [v, nome] of [[1, 'v2c'], [0, 'v1']]) {
      try {
        const r = await pedirComRepeticao(sock, host, opc.porta, id => mensagem(v, comunidade, 0xa1, id, 0, 0, [raiz]), opc);
        const vb = r.vbs[0];
        return { versao: nome, sysDescr: vb && dentro(vb.oid, raiz) ? texto(vb.valor) : '' };
      } catch { /* tenta a próxima versão */ }
    }
    return null;
  } finally { sock.close(); }
}

// ------------------------------------------------------------------ suprimentos da impressora
const MIB = {
  corIdx: '1.3.6.1.2.1.43.11.1.1.3', classe: '1.3.6.1.2.1.43.11.1.1.4', tipo: '1.3.6.1.2.1.43.11.1.1.5', desc: '1.3.6.1.2.1.43.11.1.1.6',
  max: '1.3.6.1.2.1.43.11.1.1.8', nivel: '1.3.6.1.2.1.43.11.1.1.9', corante: '1.3.6.1.2.1.43.12.1.1.4',
  modelo: '1.3.6.1.2.1.25.3.2.1.3', serie: '1.3.6.1.2.1.43.5.1.1.17', sysDescr: '1.3.6.1.2.1.1.1',
  // contador de páginas (prtMarkerTable): unidade e total desde a fabricação, por marcador (motor de impressão)
  contUnid: '1.3.6.1.2.1.43.10.2.1.3', contTotal: '1.3.6.1.2.1.43.10.2.1.4',
};
const UNID_CONT = { 3: '1/10000 pol.', 4: 'micrômetros', 5: 'caracteres', 6: 'linhas', 7: 'impressões', 8: 'folhas', 9: 'linhas de pontos', 11: 'horas', 16: 'pés', 17: 'metros' };
// contador total da impressora (o do primeiro marcador; impressoras com mais de um motor também levam a lista)
function contadorDe(tot, unid) {
  const m = [...tot].filter(([, v]) => typeof v === 'number' && v >= 0).sort(([a], [b]) => a.localeCompare(b, 'en', { numeric: true }))
    .map(([k, v]) => ({ idx: k, total: v, unidade: UNID_CONT[unid.get(k)] || '' }));
  if (!m.length) return null;
  return { total: m[0].total, unidade: m[0].unidade, ...(m.length > 1 ? { marcadores: m } : {}) };
}
const TIPO_TXT = { 3: 'toner', 4: 'toner residual', 5: 'tinta', 6: 'cartucho de tinta', 8: 'tinta residual', 9: 'cilindro (drum)', 10: 'revelador',
  15: 'fusor', 18: 'unidade de limpeza', 20: 'unidade de transferência', 21: 'cartucho de toner' };
// texto do SNMP: UTF-8 quando é UTF-8 válido; senão Latin-1 (muitas impressoras, como as Ricoh, mandam "assistência" em
// Latin-1, e lido como UTF-8 vira "assist�ncia")
const UTF8_ERRO = Buffer.from([0xef, 0xbf, 0xbd]);
const decodificarTexto = b => { const u = b.toString('utf8'); return u.includes('\ufffd') && !b.includes(UTF8_ERRO) ? b.toString('latin1') : u; };
const texto = v => Buffer.isBuffer(v) ? decodificarTexto(v).replace(/\u0000+$/g, '').replace(/[\u0000-\u001f]/g, ' ').trim() : String(v ?? '');
// item da Central diag: preto/azul/magenta/amarelo (tinta ou toner), caixa (manutenção/resíduo) ou outro (drum, fusor...)
function classificar(desc, corante, classe, tipo) {
  const d = `${desc} ${corante}`.toLowerCase();
  // caixa de manutenção / recipiente de resíduo: nomes variam por fabricante e idioma
  if (classe === 4 || tipo === 4 || tipo === 8 || /waste|res[ií]duo|maint|manuten|caixa|collect|absorb|used toner|toner usado|recipiente|bo[iî]te de maint|\bpad\b|almofada/.test(d)) return 'caixa';
  if (![3, 5, 6, 21, 1, 2].includes(tipo) && !/toner|ink|tinta|cartu/.test(d)) return 'outro';
  if (/yellow|amarel|\by\b/.test(d)) return 'amarelo';
  if (/magenta|\bm\b/.test(d)) return 'magenta';
  if (/cyan|ciano|\bc\b/.test(d)) return 'azul';
  if (/black|preto|negro|\bbk\b|\bk\b|mono/.test(d)) return 'preto';
  return 'outro';
}
let LIMITE_BAIXO = 25, LIMITE_VAZIO = 5; // % (tinta/toner e vida útil da caixa); configuráveis pelo servidor
function definirLimites(baixo, vazio) { if (baixo > 0) LIMITE_BAIXO = baixo; if (vazio >= 0 && vazio < LIMITE_BAIXO) LIMITE_VAZIO = vazio; }
// código do cartucho/toner quando vem no nome (ex.: "Black Toner Cartridge TN-3472", "HP 26A CF226A", "T544120")
function codigoDe(desc) {
  const cands = String(desc || '').toUpperCase().match(/\b[A-Z]{1,4}-?[A-Z]?\d{2,6}[A-Z]{0,4}\b/g) || [];
  return cands.find(c => /\d/.test(c) && /[A-Z]/.test(c) && c.replace(/\D/g, '').length >= 2) || '';
}
// ---- Brother: o padrão (Printer MIB) costuma dar só "-3" (há toner, sem quantidade) para o toner/tinta, e a
// porcentagem para o cilindro. A % real fica na MIB da Brother ("maintenance", 1.3.6.1.4.1.2435.2.3.9.4.2.1.5.5.8.0):
// blocos de 7 bytes [código, 01, 04, valor de 4 bytes em centésimos de %] + 1 byte de verificação no fim; modelos
// antigos: blocos de 5 bytes [código, 01, 02, valor, máximo] terminados em 0x14. Códigos como na biblioteca
// "brother" (Home Assistant): 6f/a1 preto, 70/a2 ciano, 71/a3 magenta, 72/a4 amarelo (toner ou tinta que resta).
const BROTHER_MANUT = '1.3.6.1.4.1.2435.2.3.9.4.2.1.5.5.8';
const BROTHER_COD = { '6f': 'preto', a1: 'preto', 70: 'azul', a2: 'azul', 71: 'magenta', a3: 'magenta', 72: 'amarelo', a4: 'amarelo' };
function nivelBrother(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 6) return {};
  const h = buf.subarray(0, buf.length - 1).toString('hex'), out = {};
  const n10 = Math.floor(h.length / 10), idx = Array.from({ length: Math.max(0, n10 - 1) }, (_, i) => (i + 1) * 10);
  const legado = idx.length > 0 && idx.every(i => h.slice(i - 2, i) === '14');
  const tam = legado ? 10 : 14;
  for (let i = 0; i + tam <= h.length; i += tam) {
    const c = h.slice(i, i + tam), item = BROTHER_COD[c.slice(0, 2)];
    if (!item || out[item] != null) continue; // o primeiro código de cada cor vale
    let pct;
    if (legado) { const max = parseInt(c.slice(8, 10), 16); pct = max ? Math.round(parseInt(c.slice(6, 8), 16) / max * 100) : NaN; }
    else pct = Math.round(parseInt(c.slice(-8), 16) / 100);
    if (Number.isFinite(pct) && pct >= 0 && pct <= 100) out[item] = pct;
  }
  return out;
}
const estadoPct = pct => pct <= LIMITE_VAZIO ? 'vazio' : pct <= LIMITE_BAIXO ? 'baixo' : 'ok';
// Brother: completa tinta/toner sem % com os níveis da MIB da Brother (valor do OID BROTHER_MANUT)
const faltamBrother = r => /brother/i.test(r.modelo + ' ' + r.sysDescr) ? ['preto', 'azul', 'magenta', 'amarelo'].filter(c => !r.itens.some(i => i.item === c && i.pct != null)) : [];
function aplicarBrother(r, buf) {
  const faltam = faltamBrother(r);
  if (!faltam.length || !buf) return;
  const niveis = nivelBrother(buf);
  const tinta = r.itens.some(i => [5, 6].includes(i.tipo) || /\bink\b|tinta/i.test(i.desc));
  const NOME = { preto: 'preto', azul: 'ciano', magenta: 'magenta', amarelo: 'amarelo' };
  for (const cor of faltam) {
    const pct = niveis[cor];
    if (pct == null) continue;
    const ja = r.itens.find(i => i.item === cor && i.pct == null);
    if (ja) Object.assign(ja, { pct, estado: estadoPct(pct), fonte: 'brother' });
    else r.itens.push({ idx: 'brother.' + cor, desc: `${tinta ? 'Tinta' : 'Toner'} ${NOME[cor]}`, cor: cor === 'azul' ? 'cyan' : cor === 'preto' ? 'black' : cor === 'amarelo' ? 'yellow' : 'magenta',
      item: cor, codigo: '', classe: 3, tipo: tinta ? 5 : 3, tipoTxt: tinta ? 'tinta' : 'toner', max: 100, nivel: pct, pct, receptaculo: false, estado: estadoPct(pct), fonte: 'brother' });
  }
}
const valorBrother = valores => { for (const [o, v] of valores) if (o === BROTHER_MANUT || o.startsWith(BROTHER_MANUT + '.')) return v; return null; };
async function completarBrother(ip, comunidade, opc, versao, r) {
  if (!faltamBrother(r).length) return;
  try {
    const { valores } = await percorrer(ip, comunidade, [BROTHER_MANUT], { ...opc, versao: versao === 'v1' ? 'v1' : 'auto' });
    aplicarBrother(r, valorBrother(valores));
  } catch { /* sem a MIB da Brother: fica o que o padrão informou */ }
}
// ------------------------------------------------------------------ erros da impressora (o que o painel dela mostra)
// Host Resources MIB: estado do dispositivo e da impressora e os bits de erro detectado; Printer MIB: tabela de alertas
// (prtAlertTable), com o texto que a própria impressora mostra no painel ("Paper jam", "Cover open"...).
const EST = {
  devStatus: '1.3.6.1.2.1.25.3.2.1.5', prtStatus: '1.3.6.1.2.1.25.3.5.1.1', errState: '1.3.6.1.2.1.25.3.5.1.2',
  alertSev: '1.3.6.1.2.1.43.18.1.1.2', alertGrupo: '1.3.6.1.2.1.43.18.1.1.4', alertCod: '1.3.6.1.2.1.43.18.1.1.7', alertDesc: '1.3.6.1.2.1.43.18.1.1.8',
};
// hrPrinterDetectedErrorState: bit 0 = bit mais alto do 1º byte (RFC 2790/3805); gravidade: critico (parou) ou aviso
const BITS_ERRO = [['pouco_papel', 'Pouco papel', 'aviso'], ['sem_papel', 'Sem papel', 'critico'], ['toner_baixo', 'Tinta/toner baixo', 'aviso'],
  ['sem_toner', 'Sem tinta/toner', 'critico'], ['tampa_aberta', 'Porta/tampa aberta', 'critico'], ['atolamento', 'Atolamento de papel', 'critico'],
  ['offline', 'Desconectada (offline)', 'aviso'], ['servico', 'Precisa de assistência técnica', 'critico'], ['bandeja_ausente', 'Bandeja de entrada ausente', 'critico'],
  ['saida_ausente', 'Bandeja de saída ausente', 'aviso'], ['suprimento_ausente', 'Cartucho/suprimento ausente', 'critico'], ['saida_quase_cheia', 'Bandeja de saída quase cheia', 'aviso'],
  ['saida_cheia', 'Bandeja de saída cheia', 'critico'], ['bandeja_vazia', 'Bandeja de entrada vazia', 'aviso'], ['manutencao_atrasada', 'Manutenção preventiva atrasada', 'aviso']];
// prtAlertCode (IANA Printer MIB) específicos -> código da Central
const COD_ALERTA = { 3: 'tampa_aberta', 5: 'tampa_aberta', 8: 'atolamento',
  501: 'tampa_aberta', 801: 'bandeja_ausente', 808: 'sem_papel', 807: 'pouco_papel', 813: 'papel_errado', 901: 'saida_ausente', 902: 'saida_quase_cheia', 903: 'saida_cheia',
  1101: 'sem_toner', 1102: 'sem_toner', 1104: 'toner_baixo', 1105: 'toner_baixo', 1107: 'caixa_quase_cheia', 1108: 'caixa_quase_cheia', 1109: 'caixa_cheia', 1110: 'caixa_cheia',
  1112: 'fim_vida', 1114: 'sem_toner', 1115: 'suprimento_ausente' };
// prtAlertGroup: de que parte da impressora é o alerta. Só estas são de impressão (geral, tampa, entrada de papel, saída,
// marcador, suprimentos, corantes, caminho do papel, acabamento); as demais (canal de rede, interpretador, painel,
// dispositivos/armazenamento do host: leitor de cartão, fax, Wi-Fi, USB...) não são erro de impressão
const GRUPOS_IMPRESSAO = new Set([5, 6, 8, 9, 10, 11, 12, 13, 30, 31, 32]);
// códigos genéricos de "subunidade" (9 ausente, 11 fim da vida, 12 quase vazio, 13 vazio, 14 quase cheio, 15 cheio, 18 aberto,
// 22 offline, 29-38 falhas): o que significam depende da parte (grupo); fora destas combinações, não é erro
const GENERICO = {
  6: { 9: 'tampa_aberta', 18: 'tampa_aberta' },
  8: { 9: 'bandeja_ausente', 12: 'pouco_papel', 13: 'sem_papel' },
  9: { 9: 'saida_ausente', 14: 'saida_quase_cheia', 15: 'saida_cheia' },
  10: { 11: 'fim_vida', 30: 'falha', 31: 'falha', 32: 'falha', 33: 'falha', 36: 'falha', 37: 'falha', 38: 'falha' },
  11: { 9: 'suprimento_ausente', 11: 'fim_vida', 12: 'toner_baixo', 13: 'sem_toner', 14: 'caixa_quase_cheia', 15: 'caixa_cheia' },
  12: { 12: 'toner_baixo', 13: 'sem_toner' },
  13: { 8: 'atolamento', 30: 'falha', 33: 'falha' },
  5: { 30: 'falha', 31: 'falha', 32: 'falha', 33: 'falha', 34: 'falha', 36: 'falha', 37: 'falha', 38: 'falha' },
};
const GRAV_CODIGO = { toner_baixo: 'aviso', pouco_papel: 'aviso', saida_quase_cheia: 'aviso', caixa_quase_cheia: 'aviso', fim_vida: 'aviso' };
const ROT_ALERTA = { tampa_aberta: 'Porta/tampa aberta', atolamento: 'Atolamento de papel', suprimento_ausente: 'Cartucho/suprimento ausente', fim_vida: 'Peça no fim da vida útil',
  vazio: 'Suprimento vazio', cheio: 'Recipiente cheio', falha: 'Falha da impressora', bandeja_ausente: 'Bandeja de entrada ausente', sem_papel: 'Sem papel', pouco_papel: 'Pouco papel',
  papel_errado: 'Papel do tamanho errado', saida_ausente: 'Bandeja de saída ausente', saida_cheia: 'Bandeja de saída cheia', sem_toner: 'Sem tinta/toner', toner_baixo: 'Tinta/toner baixo',
  caixa_quase_cheia: 'Caixa de manutenção quase cheia', caixa_cheia: 'Caixa de manutenção cheia', saida_quase_cheia: 'Bandeja de saída quase cheia', servico: 'Chamada de assistência técnica' };
const DEV_STATUS = { 1: 'desconhecido', 2: 'funcionando', 3: 'com aviso', 4: 'em teste', 5: 'parada' };
const PRT_STATUS = { 1: 'outro', 2: 'desconhecido', 3: 'pronta', 4: 'imprimindo', 5: 'aquecendo' };
// valores lidos -> { dispositivo, impressora, erros: [{ origem: 'snmp', codigo, texto, gravidade }] } (nunca lança)
function interpretarEstado(valores) {
  const col = raiz => { const m = new Map(); for (const [o, v] of valores) if (o.startsWith(raiz + '.')) m.set(o.slice(raiz.length + 1), v); return m; };
  const dev = [...col(EST.devStatus).values()].find(v => typeof v === 'number'), prt = [...col(EST.prtStatus).values()].find(v => typeof v === 'number');
  const erros = [], vistos = new Set();
  const add = (codigo, texto, gravidade, detalhe = '') => { if (vistos.has(codigo + '|' + detalhe)) return; vistos.add(codigo + '|' + detalhe); erros.push({ origem: 'snmp', codigo, texto, gravidade, ...(detalhe ? { detalhe } : {}) }); };
  for (const b of col(EST.errState).values()) {
    if (!Buffer.isBuffer(b)) continue;
    for (let i = 0; i < Math.min(b.length * 8, BITS_ERRO.length); i++) if (b[i >> 3] & (0x80 >> (i & 7))) add(BITS_ERRO[i][0], BITS_ERRO[i][1], BITS_ERRO[i][2]);
  }
  // alertas (o texto é o que o painel mostra): só os da parte de impressão; acessório (leitor de cartão, fax, Wi-Fi,
  // USB...) não é erro de impressão. Gravidade: 3 = crítico; 4/5 = aviso (ou a do código, se mais branda)
  const sev = col(EST.alertSev), grp = col(EST.alertGrupo), cod = col(EST.alertCod), desc = col(EST.alertDesc);
  let soAcessorio = false, algumAlerta = false;
  for (const k of new Set([...cod.keys(), ...desc.keys()])) {
    const c = cod.get(k), g = grp.get(k), d = texto(desc.get(k)).slice(0, 200), s = sev.get(k);
    if ([4, 6, 7, 10, 19, 20, 21, 23, 24, 25, 26, 27, 28, 502, 503, 504, 505, 506, 507].includes(c)) continue; // eventos: fechou, ligou, economia de energia, aquecendo, pronta...
    algumAlerta = true;
    if (ehAcessorio(d) || (g != null && !GRUPOS_IMPRESSAO.has(g))) { soAcessorio = true; continue; }
    let codigo = COD_ALERTA[c] || (GENERICO[g] || {})[c] || (s === 3 && GRUPOS_IMPRESSAO.has(g) ? 'alerta' : '');
    // chamada de assistência (ex.: Ricoh "Contactar assistência técnica: SC546"): o código fica no texto
    if ((!codigo || codigo === 'alerta' || codigo === 'falha') && s === 3 && /assist|service|servi[çc]o t[ée]cnico|\bSC\s?\d{3}|chamada de servi/i.test(d)) codigo = 'servico';
    if (!codigo) continue; // genérico sem parte de impressão definida (ou só aviso): não é erro
    const grav = s === 3 && !GRAV_CODIGO[codigo] ? 'critico' : 'aviso';
    const codSc = codigo === 'servico' && (/\b(SC\s?\d{3,4}|E-?\d{2,4})\b/i.exec(d) || [])[1]; // código de serviço no selo (ex.: SC546)
    add(codigo, (ROT_ALERTA[codigo] || d || 'Alerta da impressora') + (codSc ? ` (${codSc.replace(/\s/g, '').toUpperCase()})` : ''), grav, d);
  }
  // "offline"/"precisa de assistência" pelos bits, quando os alertas mostram que o motivo é só um acessório: não é erro
  if (soAcessorio && !erros.some(e => e.detalhe)) for (let k = erros.length - 1; k >= 0; k--) if (['offline', 'servico'].includes(erros[k].codigo)) erros.splice(k, 1);
  // sem repetir: "assistência" pelo bit some quando um alerta já diz qual é (ex.: SC546); "offline" pelo bit é
  // consequência quando há outro erro (sem papel, atolamento, chamada de serviço...)
  for (let k = erros.length - 1; k >= 0; k--) {
    const e = erros[k];
    if (e.detalhe) continue;
    if (e.codigo === 'servico' && erros.some(x => x.codigo === 'servico' && x.detalhe)) erros.splice(k, 1);
    else if (e.codigo === 'offline' && erros.some(x => x.codigo !== 'offline')) erros.splice(k, 1);
  }
  void algumAlerta;
  if (dev === 5 && !erros.some(e => e.gravidade === 'critico')) add('parada', 'Impressora parada (erro)', 'critico');
  return { dispositivo: DEV_STATUS[dev] || '', impressora: PRT_STATUS[prt] || '', erros };
}
async function lerEstado(ip, comunidade = 'public', opc = {}) {
  const { valores } = await percorrer(ip, comunidade, Object.values(EST), { timeout: 1500, repeticoes: 0, ...opc });
  return interpretarEstado(valores);
}
// raízes lidas numa leitura de suprimentos (o coletor da unidade percorre as mesmas, mais a da Brother e as do estado/erros)
const RAIZES = () => [...Object.values(MIB), BROTHER_MANUT, ...Object.values(EST)];
// valores lidos (OID -> valor) -> leitura: itens, modelo, série, contador. Usado na leitura direta e no que o
// coletor da unidade envia (ele só percorre a MIB; a interpretação fica toda aqui).
function interpretar(versao, valores) {
  const col = (raiz) => { const m = new Map(); for (const [o, v] of valores) if (o.startsWith(raiz + '.')) m.set(o.slice(raiz.length + 1), v); return m; };
  const desc = col(MIB.desc), classe = col(MIB.classe), tipo = col(MIB.tipo), max = col(MIB.max), nivel = col(MIB.nivel), corIdx = col(MIB.corIdx), corante = col(MIB.corante);
  if (!desc.size && !nivel.size) {
    const sys = texto([...col(MIB.sysDescr).values()][0]);
    const e = new Error(sys ? 'o equipamento responde por SNMP, mas não informa suprimentos (Printer MIB)' : 'resposta SNMP sem dados');
    e.sysDescr = sys; throw e;
  }
  const itens = [...new Set([...desc.keys(), ...nivel.keys()])].map(k => {
    const dev = k.split('.')[0], cIdx = corIdx.get(k);
    const cor = cIdx > 0 ? texto(corante.get(`${dev}.${cIdx}`)) : '';
    const ds = texto(desc.get(k)), cl = classe.get(k) ?? 0, tp = tipo.get(k) ?? 0, mx = max.get(k) ?? -2, nv = nivel.get(k) ?? -2;
    const item = classificar(ds, cor, cl, tp);
    let pct = null, estado = 'ok';
    if (mx > 0 && nv >= 0) pct = Math.max(0, Math.min(100, Math.round(nv / mx * 100)));
    else if (nv === -3) estado = 'tem'; // "há suprimento", sem quantidade
    else if (nv === -2 || mx === -2) estado = 'desconhecido';
    else if (nv === -1) estado = 'sem limite';
    // todo suprimento é lido como o que RESTA (a caixa de manutenção como vida útil: 100% = nova), como as
    // impressoras deste parque informam. Alerta em 25% ou menos; 5% ou menos = vazio/trocar.
    const receptaculo = cl === 4;
    if (pct != null) estado = estadoPct(pct);
    return { idx: k, desc: ds, cor, item, codigo: codigoDe(ds), classe: cl, tipo: tp, tipoTxt: TIPO_TXT[tp] || '', max: mx, nivel: nv, pct, receptaculo, estado };
  });
  const r = {
    ok: true, versao, lidoEm: new Date().toISOString(),
    modelo: texto([...col(MIB.modelo).values()][0]) || texto([...col(MIB.sysDescr).values()][0]).slice(0, 120),
    serie: texto([...col(MIB.serie).values()][0]), itens,
  };
  r.sysDescr = texto([...col(MIB.sysDescr).values()][0]);
  const cont = contadorDe(col(MIB.contTotal), col(MIB.contUnid));
  if (cont) r.contador = cont;
  aplicarBrother(r, valorBrother(valores));
  r.equipamento = equipamentoDe(r);
  return r;
}
async function lerSuprimentos(ip, comunidade = 'public', opc = {}) {
  const t0 = Date.now();
  const { versao, valores } = await percorrer(ip, comunidade, Object.values(MIB), opc);
  const r = interpretar(versao, valores);
  await completarBrother(ip, comunidade, opc, versao, r);
  r.equipamento = equipamentoDe(r);
  return { ok: r.ok, versao: r.versao, ms: Date.now() - t0, ...r };
}

// ------------------------------------------------------------------ equipamento a partir da leitura
// marca, modelo, tipo, nº de série, cores e tinta/toner, para preencher o cadastro do SELB
const MARCAS = [[/^(hewlett[- ]?packard|hp)\b/i, 'HP'], [/^epson\b/i, 'Epson'], [/^ricoh\b/i, 'Ricoh'], [/^brother\b/i, 'Brother'],
  [/^(kyocera|ecosys)\b/i, 'Kyocera'], [/^lexmark\b/i, 'Lexmark'], [/^samsung\b/i, 'Samsung'], [/^canon\b/i, 'Canon'], [/^xerox\b/i, 'Xerox'],
  [/^oki(data)?\b/i, 'OKI'], [/^sharp\b/i, 'Sharp'], [/^konica|^minolta|^bizhub\b/i, 'Konica Minolta'], [/^pantum\b/i, 'Pantum'], [/^elgin\b/i, 'Elgin']];
// multifuncional pelo nome do modelo (MFP, MFC/DCP da Brother, IM/MP da Ricoh, EcoTank L/ET, WorkForce 5xx com centena >= 6)
const RE_MULTI = /\bMFP\b|\bMFC-|\bDCP-|\bIM\s?C?\d|\bMP\s?C?\d|\bSF\b|\bSFNw?\b|\bET-\d|\bL\d{3,4}\b|\bWF-[CM]?\d[6-9]\d[\dR]\b|\bWF-C?\d{3}[6-9]R?\b|\bM\d{4}[a-z]*fn|multifun|\bbizhub\b|\bTASKalfa\b/i;
function equipamentoDe(r) {
  if (!r || !r.ok) return null;
  let bruto = String(r.modelo || '').replace(/\s+/g, ' ').trim();
  let marca = '';
  for (const [re, nome] of MARCAS) if (re.test(bruto)) { marca = nome; bruto = bruto.replace(re, '').trim(); break; }
  if (!marca) { const m = MARCAS.find(([re]) => re.test(String(r.modelo || '').split(/[;,]/).pop().trim())); if (m) marca = m[1]; }
  const modelo = bruto.replace(/\b(series|serie|s[eé]rie)\b/ig, '').replace(/^[-:\s]+|[-:\s]+$/g, '').replace(/\s{2,}/g, ' ');
  const itens = (r.itens || []).filter(i => ['preto', 'azul', 'magenta', 'amarelo'].includes(i.item));
  const cores = ['preto', 'azul', 'magenta', 'amarelo'].filter(c => itens.some(i => i.item === c));
  const out = { marca, modelo, serie: String(r.serie || '').trim() };
  if (!itens.length) return out; // não informou tinta/toner: não chuta cor nem suprimento
  out.tipo = RE_MULTI.test(`${modelo} ${r.modelo}`) ? 'multifuncional' : 'impressora';
  out.cor = cores.some(c => c !== 'preto') ? 'colorida' : 'pb';
  out.cores = out.cor === 'pb' ? ['preto'] : cores;
  // regra do parque: impressora só preto é de toner; colorida pelo que a impressora informa
  const toner = itens.some(i => [3, 21].includes(i.tipo) || /toner/i.test(i.desc + ' ' + i.tipoTxt));
  const tinta = itens.some(i => [5, 6].includes(i.tipo) || /\bink\b|tinta/i.test(i.desc + ' ' + i.tipoTxt));
  out.suprimento = out.cor === 'pb' ? 'toner' : toner && !tinta ? 'toner' : tinta && !toner ? 'tinta' : '';
  if (!out.suprimento) delete out.suprimento;
  return out;
}

module.exports = { percorrer, sondar, lerSuprimentos, interpretar, interpretarEstado, lerEstado, RAIZES, EST, contadorDe, equipamentoDe, classificar, codigoDe, nivelBrother, definirLimites, estadoPct, get LIMITE_BAIXO() { return LIMITE_BAIXO; }, get LIMITE_VAZIO() { return LIMITE_VAZIO; }, _ber: { mensagem, decodificar, oid, int, tlv, seq } };
