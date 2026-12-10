'use strict';
/*
  Consulta da configuração do PC para a ficha (consulta-pc.js faz a leitura dos dados).
  A ficha gera um código de uso único (30 min, guardado só na memória); o PC roda o consultar-pc.bat (zip em
  GET /pc/CODIGO.zip, ou o do pacote de diagnóstico digitando o código) e envia POST /pc/CODIGO. O servidor
  nunca acessa o PC. Ficha sem hardware é preenchida direto; senão fica a sugestão para "Aplicar na ficha".
  Rotas: POST/DELETE /api/equipamentos/:patr/consulta, GET/POST /pc/:codigo[.zip] (sem login, só com o código).
*/
const fsp = require('fs').promises;
const path = require('path');
const crypto = require('crypto');
const {
  DIR, ID_RE, SEC, audit, baseUrl, criarZip, ipOf, json, quem, readJsonBody, txt, withLock, writeJsonAtomic,
} = require('../lib/base');
const {
  EQUIP_CAMPOS, EQUIP_FILE, EQUIP_LISTAS, EQUIP_TIPOS, addServico, chaveAtual, lerEquipamentos, limparLista, resumoLista,
} = require('./equipamentos');
const mDownloads = () => require('./downloads'); // carregado depois deste (evita ciclo): zipler

// ------------------------------------------------------------------ consulta da configuração do PC (consulta-pc.js)
// Código de uso único (30 min) gerado na ficha; o PC roda o consultar-pc.bat (zip em /pc/CODIGO.zip, já com o código,
// ou o do pacote de diagnóstico, digitando o código) e envia a configuração (POST /pc/CODIGO).
// Ficha sem hardware preenchido recebe a configuração direto; ficha já preenchida guarda para "Aplicar na ficha".
const consultaPc = require('../consulta-pc');
const CONSULTAS = new Map(); // codigo -> { patr, expira, por }
const CONSULTA_MIN = 30;
const novoCodigoConsulta = () => { const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; let c = ''; for (const x of crypto.randomBytes(10)) c += A[x % 32]; return c; };
const limparConsultas = () => { const t = Date.now(); for (const [c, v] of CONSULTAS) if (v.expira < t) CONSULTAS.delete(c); };
const fichaSemHardware = f => !f || !(f.processador || (f.discos && f.discos.length) || (f.memorias && f.memorias.length) || f.armazenamento || f.memoria);

async function aplicarConsulta(patr, dados, por, via) {
  return withLock('equipamentos', async () => {
    const e = await lerEquipamentos(), agora = new Date().toISOString();
    const sug = consultaPc.sugestao(dados);
    patr = chaveAtual(e, patr); // código gerado (ou coleta enviada) com o número antigo: vai para a ficha atual, não cria outra
    let item = e.itens[patr];
    const novo = !item;
    if (novo) {
      item = { patrimonio: patr, tipo: sug.tipo || 'desktop', situacao: 'uso', foto: false, servicos: [], criadoEm: agora, criadoPor: por, atualizadoEm: agora, atualizadoPor: por };
      for (const k of Object.keys(EQUIP_CAMPOS)) item[k] = '';
      addServico(item, { id: crypto.randomBytes(5).toString('hex'), t: agora, tipo: 'cadastro', sistema: true, feitos: [], texto: 'Ficha criada', por, registradoEm: agora });
    }
    const direto = fichaSemHardware(item);
    item.consulta = { em: agora, origem: dados.origem, via, por, computador: dados.computador, sugestao: sug, dados, ...(direto ? { aplicadaEm: agora, aplicadaPor: por } : {}) };
    if (direto) {
      // ficha ainda sem hardware: preenche o que veio (sem apagar o que já foi digitado)
      if (EQUIP_TIPOS.includes(sug.tipo) && (novo || !item.marca)) item.tipo = sug.tipo;
      for (const [k, max] of Object.entries(EQUIP_CAMPOS)) if (sug[k] && !item[k] && typeof sug[k] === 'string') item[k] = txt(sug[k], max);
      if (!['dhcp', 'fixo'].includes(item.rede)) item.rede = '';
      for (const [nome, def] of Object.entries(EQUIP_LISTAS)) if (sug[nome] && !(item[nome] && item[nome].length)) {
        item[nome] = limparLista(nome, sug[nome]); item[def.resumo] = txt(resumoLista(nome, item[nome]), EQUIP_CAMPOS[def.resumo]);
      }
      item.atualizadoEm = agora; item.atualizadoPor = por; item.rev = (item.rev || 0) + 1; // formulário aberto antes disto pede confirmação
      addServico(item, { id: crypto.randomBytes(5).toString('hex'), t: agora, tipo: 'ficha', sistema: true, feitos: [],
        texto: `Configuração preenchida pela ${via === 'coleta' ? 'coleta de diagnóstico' : 'consulta do PC'}${dados.computador ? ' (' + dados.computador + ')' : ''}`, por, registradoEm: agora });
    }
    e.itens[patr] = item;
    await writeJsonAtomic(EQUIP_FILE, e);
    return { item, direto };
  });
}

// POST /api/equipamentos/:patr/consulta  {gerar:true} -> código e comando | {coleta: id} -> usa a coleta | DELETE descarta
async function consultaEquipRoute(req, res, patr, por, ip) {
  if (req.method === 'DELETE') {
    req.resume();
    const ok = await withLock('equipamentos', async () => { const e = await lerEquipamentos(); const it = e.itens[chaveAtual(e, patr)]; if (!it || !it.consulta) return false; delete it.consulta; await writeJsonAtomic(EQUIP_FILE, e); return true; });
    return json(res, ok ? 200 : 404, ok ? { ok: true } : { erro: 'Nada para descartar.' });
  }
  if (req.method !== 'POST') { req.resume(); return json(res, 405, { erro: 'Método não permitido.' }); }
  let b; try { b = await readJsonBody(req, 4000); } catch { return json(res, 400, { erro: 'Dados inválidos.' }); }
  if (b.gerar) {
    limparConsultas();
    for (const [c, v] of CONSULTAS) if (v.patr === patr) CONSULTAS.delete(c); // um código válido por equipamento
    const codigo = novoCodigoConsulta(), expira = Date.now() + CONSULTA_MIN * 60000;
    CONSULTAS.set(codigo, { patr, expira, por });
    await audit({ acao: 'equip_consulta_gerada', patrimonio: patr, ip });
    return json(res, 200, { codigo, expira: new Date(expira).toISOString(), minutos: CONSULTA_MIN });
  }
  if (b.coleta) {
    const id = String(b.coleta);
    if (!ID_RE.test(id)) return json(res, 400, { erro: 'Coleta inválida.' });
    const buf = await fsp.readFile(path.join(DIR, id + '.zip')).catch(() => null);
    if (!buf) return json(res, 404, { erro: 'Coleta não encontrada.' });
    let dados;
    try { dados = consultaPc.dadosDaColeta(mDownloads().zipler.lerZip(buf, { maxTotal: 300 * 1048576 })); } catch (x) { return json(res, 422, { erro: x.message }); }
    const r = await aplicarConsulta(patr, dados, por, 'coleta');
    await audit({ acao: 'equip_consulta_coleta', patrimonio: patr, coleta: id, ip, direto: r.direto });
    return json(res, 200, { ...r.item, direto: r.direto });
  }
  return json(res, 400, { erro: 'Pedido inválido.' });
}

// rotas públicas do PC (protegidas pelo código de uso único)
async function pcConsultaRoute(req, res, codigo, zip) {
  limparConsultas();
  const c = CONSULTAS.get(codigo);
  const txtRes = (code, corpo, tipo = 'text/plain; charset=utf-8', extra = {}) => { res.writeHead(code, { ...SEC, 'Content-Type': tipo, 'Cache-Control': 'no-store', ...extra }); res.end(corpo); };
  if (req.method === 'GET') {
    req.resume();
    if (!zip) return txtRes(404, 'Use o consultar-pc.bat (ficha do equipamento > Consultar config do PC).');
    if (!c) return txtRes(404, 'Código inválido ou vencido. Gere outro na ficha do equipamento (Consultar config do PC).');
    // endereço como o navegador vê (proxy com subpasta): ?base=... vindo da ficha; senão o do pedido
    const base = (new URL(req.url, 'http://x').searchParams.get('base') || '').trim();
    const servidor = /^https?:\/\/[^\s'"`$;&|<>%^]+$/.test(base) ? base.replace(/\/+$/, '') : baseUrl(req);
    const z = criarZip(consultaPc.arquivosConsulta(servidor, codigo));
    return txtRes(200, z, 'application/zip', { 'Content-Length': z.length, 'Content-Disposition': `attachment; filename="consultar-pc-${c.patr.replace(/[^\w-]+/g, '_')}.zip"` });
  }
  if (req.method !== 'POST') { req.resume(); return txtRes(405, ''); }
  if (!c) { req.resume(); await audit({ acao: 'equip_consulta_recusada', ip: ipOf(req), motivo: 'código inválido ou vencido' }); return json(res, 404, { erro: 'Codigo invalido ou vencido. Gere outro na ficha do equipamento.' }); }
  let b; try { b = await readJsonBody(req, 256 * 1024); } catch { return json(res, 400, { erro: 'Dados invalidos.' }); }
  CONSULTAS.delete(codigo); // uso único
  const dados = consultaPc.limparDados(b);
  const r = await quem.run({ login: c.por }, () => aplicarConsulta(c.patr, dados, c.por, 'consulta'));
  await audit({ acao: 'equip_consulta_recebida', patrimonio: c.patr, computador: dados.computador, ip: ipOf(req), direto: r.direto, por: c.por });
  return json(res, 200, { mensagem: `Pronto! Configuracao de ${dados.computador || 'este PC'} enviada para a ficha do patrimonio ${c.patr}.` + (r.direto ? '' : ' Revise e aplique na ficha.') });
}

Object.assign(module.exports, {
  consultaEquipRoute, pcConsultaRoute,
});
