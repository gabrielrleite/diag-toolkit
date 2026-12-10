'use strict';
/*
  Assinatura dos laudos: PDF com campo de assinatura -> ticket para o Assinador diag (certificado do
  Windows), conferência da assinatura CMS/PKCS#7 (CPF do certificado) e via física digitalizada.
  Rotas: POST /api/laudos/:id/preparar, GET /api/laudos/:id/assinado, GET/POST /api/laudos/:id/digitalizado,
  GET /api/assinatura/:ticket/pdf e POST /api/assinatura/:ticket (link próprio, sem login).
*/
const fs = require('fs');
const fsp = require('fs').promises;
const path = require('path');
const crypto = require('crypto');
const { DATA, LDIR, LID_RE, SEC, arquivo, audit, hdr, ipOf, json, lerCorpo, withLock, writeJsonAtomic } = require('../lib/base');
const { canRead } = require('../lib/acesso');

// ------------------------------------------------------------------ assinatura de laudos
// DER minimo para ler a assinatura CMS (PKCS#7) embutida no PDF
function derNode(buf, off) {
  const tag = buf[off];
  let len = buf[off + 1], hdr = 2;
  if (len & 0x80) { const n = len & 0x7f; len = 0; for (let i = 0; i < n; i++) len = len * 256 + buf[off + 2 + i]; hdr = 2 + n; }
  return { tag, off, hdr, len, start: off + hdr, end: off + hdr + len };
}
function derChildren(buf, node) {
  const out = []; let p = node.start;
  while (p < node.end) { const c = derNode(buf, p); out.push(c); p = c.end; }
  return out;
}
function derOid(buf, node) {
  const b = buf.slice(node.start, node.end); const parts = [Math.floor(b[0] / 40), b[0] % 40]; let v = 0;
  for (let i = 1; i < b.length; i++) { v = v * 128 + (b[i] & 0x7f); if (!(b[i] & 0x80)) { parts.push(v); v = 0; } }
  return parts.join('.');
}
const HASH_OID = { '2.16.840.1.101.3.4.2.1': 'sha256', '2.16.840.1.101.3.4.2.2': 'sha384', '2.16.840.1.101.3.4.2.3': 'sha512', '1.3.14.3.2.26': 'sha1' };

function lerCms(der) {
  const ci = derNode(der, 0);
  const [, ctx0] = derChildren(der, ci);
  const sd = derChildren(der, ctx0)[0];
  const ch = derChildren(der, sd);
  const certs = [], signers = [];
  for (const c of ch) {
    if (c.tag === 0xa0) for (const cc of derChildren(der, c)) certs.push(der.slice(cc.off, cc.end));
  }
  const sis = ch[ch.length - 1];
  for (const si of derChildren(der, sis)) {
    const f = derChildren(der, si);
    let i = 1;
    const sid = f[i++];
    let serial = null;
    if (sid.tag === 0x30) { const s = derChildren(der, sid); serial = der.slice(s[1].start, s[1].end).toString('hex').replace(/^(00)+/, '').toUpperCase(); }
    const digAlg = derOid(der, derChildren(der, f[i++])[0]);
    let attrs = null, md = null, signingTime = null;
    if (f[i].tag === 0xa0) {
      attrs = f[i++];
      for (const a of derChildren(der, attrs)) {
        const [oid, set] = derChildren(der, a);
        const o = derOid(der, oid);
        const v = derChildren(der, set)[0];
        if (o === '1.2.840.113549.1.9.4') md = der.slice(v.start, v.end);
        if (o === '1.2.840.113549.1.9.5') signingTime = der.slice(v.start, v.end).toString('latin1');
      }
    }
    const sigAlg = derOid(der, derChildren(der, f[i++])[0]);
    const sigv = f[i++];
    const signedAttrs = attrs ? Buffer.concat([Buffer.from([0x31]), der.slice(attrs.off + 1, attrs.end)]) : null;
    signers.push({ serial, digAlg, md, signedAttrs, sigAlg, signature: der.slice(sigv.start, sigv.end), signingTime });
  }
  return { certs, signers };
}

function cpfDoCertificado(raw, cn) {
  // ICP-Brasil: SAN otherName 2.16.76.1.3.1 = nascimento(8) + CPF(11) + ...
  const oid = Buffer.from([0x06, 0x05, 0x60, 0x4c, 0x01, 0x03, 0x01]);
  const i = raw.indexOf(oid);
  if (i >= 0) {
    const s = raw.slice(i + oid.length, i + oid.length + 60).toString('latin1');
    const m = s.match(/\d{19}/);
    if (m) return m[0].slice(8, 19);
  }
  const m = String(cn || '').match(/:(\d{11})$/);
  return m ? m[1] : '';
}
const mascaraCpf = c => (c && c.length === 11 ? `***.${c.slice(3, 6)}.${c.slice(6, 9)}-**` : '');
const cnDe = dn => { const m = String(dn || '').match(/CN=([^\n]+)/); return m ? m[1].trim() : String(dn || ''); };

// ---- cadeia do certificado
// A assinatura confere com o certificado que vem dentro do PDF; isso não diz quem emitiu o certificado. Aqui se sobe a
// cadeia (certificados que vieram junto) até uma raiz confiável: as raízes ficam em DATA/assinatura-raizes/ (.crt, .cer
// ou .pem — ex.: as da ICP-Brasil, baixadas do site do ITI). Com raízes na pasta, certificado que não chega a uma delas
// é recusado; sem raízes, a cadeia fica "não conferida" (aviso no laudo). Certificado autoassinado é sempre recusado:
// qualquer um gera um com o nome e o CPF que quiser.
const RAIZES_DIR = path.join(DATA, 'assinatura-raizes');
let raizesCache = { chave: null, lista: [] };
function raizesConfiaveis() {
  // relida quando a pasta muda (arquivo posto ou tirado)
  const chave = (() => { try { return String(fs.statSync(RAIZES_DIR).mtimeMs); } catch { return ''; } })();
  if (chave === raizesCache.chave) return raizesCache.lista;
  const lista = [];
  for (const n of (() => { try { return fs.readdirSync(RAIZES_DIR); } catch { return []; } })()) {
    if (!/\.(crt|cer|pem|der)$/i.test(n)) continue;
    try {
      const buf = fs.readFileSync(path.join(RAIZES_DIR, n)), t = buf.toString('latin1');
      const pems = t.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g);
      for (const c of pems || [buf]) lista.push(new crypto.X509Certificate(c));
    } catch (e) { console.error('assinatura: raiz inválida', n, e.message); }
  }
  raizesCache = { chave, lista };
  return lista;
}
const emitiu = (filho, pai) => { try { return filho.checkIssued(pai) && filho.verify(pai.publicKey); } catch { return false; } };
function conferirCadeia(cert, certs, raizes = raizesConfiaveis()) {
  const autoassinado = emitiu(cert, cert);
  let atual = cert;
  const vistos = new Set([cert.fingerprint256]);
  for (let i = 0; i < 10; i++) {
    const raiz = raizes.find(r => r.fingerprint256 === atual.fingerprint256 || emitiu(atual, r));
    if (raiz) return { cadeia: 'confiavel', raiz: cnDe(raiz.subject), autoassinado: false }; // raiz cadastrada pelo administrador
    const pai = certs.find(c => !vistos.has(c.fingerprint256) && emitiu(atual, c));
    if (!pai) break;
    vistos.add(pai.fingerprint256); atual = pai;
  }
  return { cadeia: raizes.length ? 'nao-confiavel' : 'nao-conferida', raiz: '', autoassinado };
}

function verificarPdf(buf) {
  const s = buf.toString('latin1');
  const re = /\/ByteRange\s*\[\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s*\]/g;
  const out = [];
  let m;
  while ((m = re.exec(s))) {
    const [a, b, c, d] = m.slice(1).map(Number);
    const r = { byteRange: [a, b, c, d], cobreArquivo: c + d === buf.length, integra: false, assinaturaOk: false };
    try {
      if (a !== 0 || b >= c || c + d > buf.length || s[b] !== '<' || s[c - 1] !== '>') throw new Error('ByteRange inválido');
      let der = Buffer.from(s.slice(b + 1, c - 1), 'hex');
      der = der.slice(0, derNode(der, 0).end);
      const cms = lerCms(der);
      const sg = cms.signers[0];
      const alg = HASH_OID[sg.digAlg];
      if (!alg) throw new Error('Algoritmo de resumo não suportado: ' + sg.digAlg);
      const dados = Buffer.concat([buf.slice(a, a + b), buf.slice(c, c + d)]);
      const resumo = crypto.createHash(alg).update(dados).digest();
      const certs = cms.certs.map(x => new crypto.X509Certificate(x));
      const cert = certs.find(x => x.serialNumber.replace(/^0+/, '').toUpperCase() === sg.serial) || certs[0];
      r.integra = sg.md ? resumo.equals(sg.md) : false;
      const assinado = sg.signedAttrs || dados;
      r.assinaturaOk = crypto.verify(alg, assinado, cert.publicKey, sg.signature);
      const cn = cnDe(cert.subject);
      const cpf = cpfDoCertificado(cert.raw, cn);
      r.nome = cn.split(':')[0];
      r.cpf = mascaraCpf(cpf);
      r.emissor = cnDe(cert.issuer);
      r.serial = cert.serialNumber;
      r.validade = [cert.validFrom, cert.validTo];
      r.certValido = new Date(cert.validFrom) <= new Date() && new Date() <= new Date(cert.validTo);
      Object.assign(r, conferirCadeia(cert, certs));
      r.algoritmo = alg;
      const mm = s.slice(Math.max(0, m.index - 3000), m.index + 3000).match(/\/M\s*\(D:(\d{14})([+\-Z])(\d{2})?'?(\d{2})?/);
      if (mm) {
        const t = mm[1];
        r.data = `${t.slice(0, 4)}-${t.slice(4, 6)}-${t.slice(6, 8)}T${t.slice(8, 10)}:${t.slice(10, 12)}:${t.slice(12, 14)}${mm[2] === 'Z' ? 'Z' : `${mm[2]}${mm[3] || '00'}:${mm[4] || '00'}`}`;
      }
    } catch (e) { r.erro = e.message; }
    out.push(r);
  }
  return out;
}

const tickets = new Map(); // ticket -> { id, revisao, expira }
function limparTickets() { const agora = Date.now(); for (const [k, v] of tickets) if (v.expira < agora) tickets.delete(k); }
const laudoFile = id => path.join(LDIR, id + '.json');
async function lerLaudo(id) { return JSON.parse(await fsp.readFile(laudoFile(id), 'utf8').catch(() => 'null')); }
const PDF_MAX = 60 * 1048576;

// laudo travado depois de assinado
const laudoAssinado = l => !!(l && (l.assinaturaDigital || l.assinaturaFisica));

async function assinaturaLaudoRoute(req, res, url, id, acao) {
  if (!canRead(req, url)) { req.resume(); return json(res, 401, { erro: 'Token de leitura necessário.' }); }
  if (!LID_RE.test(id)) { req.resume(); return json(res, 400, { erro: 'id de laudo inválido' }); }
  const ip = ipOf(req);
  const L = await lerLaudo(id);
  if (!L) { req.resume(); return json(res, 404, { erro: 'Laudo não encontrado.' }); }

  if (req.method === 'GET' && (acao === 'assinado' || acao === 'digitalizado')) {
    const info = acao === 'assinado' ? L.assinaturaDigital : L.assinaturaFisica;
    if (!info) return json(res, 404, { erro: 'Não há versão assinada.' });
    const file = path.join(LDIR, info.arquivo);
    // o laudo aponta para o arquivo, mas ele sumiu do disco (restauração parcial, limpeza manual): 404, não erro 500
    const st = await fsp.stat(file).catch(() => null);
    if (!st) return json(res, 404, { erro: 'O arquivo da versão assinada não foi encontrado no servidor.' });
    await audit({ acao: 'download_' + acao, laudo: id, ip });
    res.writeHead(200, { ...SEC, 'Content-Type': info.tipo || 'application/pdf', 'Content-Length': st.size, 'Cache-Control': 'no-store',
      'Content-Disposition': `inline; filename="laudo-${L.numero.replace('/', '-')}-${acao}${path.extname(info.arquivo)}"`, 'X-Sha256': info.sha256 });
    return fs.createReadStream(file).pipe(res);
  }
  if (req.method !== 'POST') { req.resume(); return json(res, 405, { erro: 'Método não permitido.' }); }
  if (laudoAssinado(L)) { req.resume(); return json(res, 409, { erro: 'Este laudo já está assinado.' }); }
  if (+req.headers['x-revisao'] !== L.revisao) { req.resume(); return json(res, 409, { erro: 'O laudo foi alterado depois de gerado. Gere de novo.' }); }
  let body;
  try { body = await lerCorpo(req, PDF_MAX); } catch { return json(res, 413, { erro: 'Arquivo grande demais.' }); }

  if (acao === 'preparar') {
    if (L.status !== 'emitido') return json(res, 400, { erro: 'Emita o laudo antes de assinar.' });
    if (body.slice(0, 5).toString() !== '%PDF-') return json(res, 400, { erro: 'Conteúdo não é PDF.' });
    await fsp.writeFile(path.join(LDIR, `${id}.preparado.pdf`), body);
    limparTickets();
    const ticket = crypto.randomBytes(24).toString('hex');
    tickets.set(ticket, { id, revisao: L.revisao, expira: Date.now() + 15 * 60000 });
    await audit({ acao: 'assinatura_preparada', laudo: id, revisao: L.revisao, ip });
    return json(res, 200, { ticket, expiraEm: new Date(Date.now() + 15 * 60000).toISOString() });
  }
  if (acao === 'digitalizado') {
    const tipo = String(req.headers['content-type'] || '').split(';')[0].toLowerCase();
    const ext = { 'application/pdf': '.pdf', 'image/jpeg': '.jpg', 'image/png': '.png' }[tipo];
    if (!ext) return json(res, 415, { erro: 'Envie PDF, JPG ou PNG.' });
    const sha = crypto.createHash('sha256').update(body).digest('hex').toUpperCase();
    const informado = hdr(req, 'x-sha256', 64).toUpperCase();
    if (informado && informado !== sha) return json(res, 422, { erro: 'Hash diferente do calculado no navegador. Envie de novo.' });
    const arquivo = `${id}.via-assinada${ext}`;
    await fsp.writeFile(path.join(LDIR, arquivo), body);
    const out = await withLock('laudo:' + id, async () => {
      const atual = await lerLaudo(id);
      atual.assinaturaFisica = { arquivo, tipo, nome: hdr(req, 'x-nome', 160) || arquivo, tamanho: body.length, sha256: sha, recebidoEm: new Date().toISOString(), ip, revisao: atual.revisao };
      atual.status = 'emitido';
      await writeJsonAtomic(laudoFile(id), atual);
      return atual;
    });
    await audit({ acao: 'via_fisica_registrada', laudo: id, sha256: sha, ip });
    return json(res, 200, out);
  }
  json(res, 404, { erro: 'Rota não encontrada.' });
}

// rotas usadas pelo assinador local (autenticadas pelo ticket, sem token de leitura)
async function ticketRoute(req, res, ticket, acao) {
  limparTickets();
  const t = tickets.get(ticket);
  if (!t) { req.resume(); return json(res, 404, { erro: 'Pedido de assinatura expirado ou inválido. Gere de novo no sistema.' }); }
  const L = await lerLaudo(t.id);
  const prep = path.join(LDIR, `${t.id}.preparado.pdf`);
  if (!L || !fs.existsSync(prep)) { req.resume(); return json(res, 404, { erro: 'Pedido de assinatura expirado ou inválido. Gere de novo no sistema.' }); }
  const M = L && L.modeloSnap ? L.modeloSnap : { titulo: 'Laudo Técnico', rotuloNumero: 'Laudo nº' };
  if (req.method === 'GET' && acao === 'pdf') {
    const st = await fsp.stat(prep);
    res.writeHead(200, { ...SEC, 'Content-Type': 'application/pdf', 'Content-Length': st.size, 'Cache-Control': 'no-store',
      'X-Laudo': encodeURIComponent(`${M.titulo} - ${M.rotuloNumero} ${L.numero} - patrimônio ${L.patrimonio || '-'}`) });
    return fs.createReadStream(prep).pipe(res);
  }
  if (req.method === 'POST' && !acao) {
    const ip = ipOf(req);
    let body;
    try { body = await lerCorpo(req, PDF_MAX); } catch { return json(res, 413, { erro: 'Arquivo grande demais.' }); }
    if (!L || laudoAssinado(L) || L.revisao !== t.revisao) return json(res, 409, { erro: 'O laudo mudou ou já foi assinado.' });
    const orig = await fsp.readFile(prep);
    // o PDF assinado tem que ser o preparado, mudando só os marcadores do selo e a assinatura
    if (body.length !== orig.length) return json(res, 422, { erro: 'O PDF devolvido não corresponde ao que foi preparado.' });
    const so = orig.toString('latin1');
    const livres = [];
    for (const mk of ['##DIAGNOME', '##DIAGCPF', '##DIAGDATA', '##DIAGEMISSOR', '##DIAGM']) {
      let p = so.indexOf(mk);
      while (p >= 0) { let e = p + mk.length; while (so[e] === '#') e++; livres.push([p, e]); p = so.indexOf(mk, e); }
    }
    const br = so.match(/\/ByteRange\s*\[[^\]]*\]/); if (br) livres.push([br.index, br.index + br[0].length]);
    const ct = so.indexOf('<' + '0'.repeat(64)); if (ct >= 0) { let e = ct + 1; while (so[e] === '0') e++; livres.push([ct, e + 1]); }
    livres.sort((a, b) => a[0] - b[0]);
    let p = 0;
    for (const [a, b] of [...livres, [orig.length, orig.length]]) {
      if (!orig.slice(p, a).equals(body.slice(p, a))) return json(res, 422, { erro: 'O conteúdo do PDF foi alterado fora da área da assinatura.' });
      p = Math.max(p, b);
    }
    const sigs = verificarPdf(body);
    const ultima = sigs[sigs.length - 1];
    if (!ultima || !ultima.integra || !ultima.assinaturaOk || !ultima.cobreArquivo) {
      await audit({ acao: 'assinatura_recusada', laudo: t.id, motivo: ultima ? (ultima.erro || 'verificação falhou') : 'sem assinatura', ip });
      return json(res, 422, { erro: 'Assinatura inválida: ' + (ultima ? ultima.erro || 'integridade/assinatura não conferem' : 'nenhuma assinatura encontrada') });
    }
    if (!ultima.certValido) return json(res, 422, { erro: 'Certificado fora do prazo de validade.' });
    if (ultima.autoassinado || ultima.cadeia === 'nao-confiavel') {
      await audit({ acao: 'assinatura_recusada', laudo: t.id, motivo: ultima.autoassinado ? 'certificado autoassinado' : 'cadeia não confiável', emissor: ultima.emissor, ip });
      return json(res, 422, { erro: ultima.autoassinado ? 'Certificado autoassinado: não foi emitido por uma autoridade certificadora.' : `O certificado (emitido por ${ultima.emissor || '?'}) não pertence a uma autoridade confiável cadastrada no servidor.` });
    }
    const sha = crypto.createHash('sha256').update(body).digest('hex').toUpperCase();
    const arquivo = `${t.id}.assinado.pdf`;
    await fsp.writeFile(path.join(LDIR, arquivo), body);
    const out = await withLock('laudo:' + t.id, async () => {
      const atual = await lerLaudo(t.id);
      atual.assinaturaDigital = {
        arquivo, tipo: 'application/pdf', sha256: sha, tamanho: body.length, recebidoEm: new Date().toISOString(), ip, revisao: atual.revisao,
        assinaturas: sigs.map(x => ({ nome: x.nome, cpf: x.cpf, emissor: x.emissor, serial: x.serial, validade: x.validade, data: x.data, integra: x.integra, assinaturaOk: x.assinaturaOk, algoritmo: x.algoritmo, cadeia: x.cadeia, raiz: x.raiz })),
      };
      await writeJsonAtomic(laudoFile(t.id), atual);
      return atual;
    });
    tickets.delete(ticket);
    await fsp.rm(prep, { force: true });
    await audit({ acao: 'laudo_assinado', laudo: t.id, sha256: sha, assinante: ultima.nome, cpf: ultima.cpf, serial: ultima.serial, ip });
    return json(res, 200, { ok: true, numero: out.numero, assinante: ultima.nome, sha256: sha });
  }
  req.resume(); json(res, 405, { erro: 'Método não permitido.' });
}

Object.assign(module.exports, { conferirCadeia, verificarPdf,
  assinaturaLaudoRoute, ticketRoute,
});
