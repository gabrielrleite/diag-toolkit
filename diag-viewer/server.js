'use strict';
/*
  Servidor da Central diag (coletas, laudos, equipamentos, impressoras e recebimentos).
  Só Node.js, sem dependências externas. Este arquivo só cria o servidor HTTP e encaminha cada pedido; o
  trabalho fica nos módulos (veja docs/ARQUITETURA.md):

    lib/base.js        constantes, HTTP, travas, gravação segura, auditoria, zip
    lib/config.js      configurações (interface > variável da stack > padrão)
    lib/acesso.js      login, permissões, usuários, visitante, auditoria
    lib/estaticos.js   arquivos da interface (web/)
    rotas/*.js         um arquivo por assunto (coletas, laudos, equipamentos, etiquetas, monitor...)

  Ordem de cada pedido: CORS do app Android -> rotas públicas (/pc, /q, /mapa, /app, /api/info, /api/sessao)
  -> porteiro da API (login + permissão do módulo da rota, usuarios.js › regraDaRota) -> rota do assunto
  -> arquivos estáticos.
*/
const http = require('http');
const fs = require('fs');
const fsp = require('fs').promises;
const path = require('path');
const { DATA, DIR, ID_RE, OCR_URL, PORT, READ_TOKEN, SEC, UPLOAD_TOKEN, WEB, audit, criarZip, ipOf, json, quem } = require('./lib/base');
const { configRoute } = require('./lib/config');
const config = require('./lib/config'); // valores que mudam, lidos na hora: MAX_BYTES
const {
  USU, arquivoRoute, auditoriaRoute, autenticar, canRead, contas, euRoute, nomeMod, podeRegra, sessaoRoute, usuariosRoute,
} = require('./lib/acesso');
const { serveStatic } = require('./lib/estaticos');
const { anexoRoute, listMeta, owner, upload } = require('./rotas/coletas');
const { modeloRoute, seedModelos } = require('./rotas/modelos');
const { laudoRoute } = require('./rotas/laudos');
const { assinaturaLaudoRoute, ticketRoute } = require('./rotas/assinatura');
const { camposEntregaRoute, entregaManualRoute, loteRoute, recebRoute } = require('./rotas/recebimentos');
const { buscaLugarRoute, cepRoute, locaisRoute, posicaoLocalRoute, textosRoute } = require('./rotas/locais');
const { selbsRoute } = require('./rotas/selbs');
const { monitorRoute } = require('./rotas/monitor');
const { redeRoute, roteadoresRoute, testarSnmpRoute } = require('./rotas/rede');
const { suprimentosRoute } = require('./rotas/suprimentos');
const { coletoresRoute, envioDiretoRoute } = require('./rotas/coletores');
const { estoqueRoute } = require('./rotas/estoque');
const { etiquetasNumRoute, linkSecretoEtq } = require('./rotas/etiquetas');
const { equipamentosRoute } = require('./rotas/equipamentos');
const { pcConsultaRoute } = require('./rotas/consulta');
const { ehChromeAndroid, qrAbrirNoApp } = require('./rotas/qr');
const { ocrRoute } = require('./rotas/ocr');
const { treinoRoute } = require('./rotas/treino');
const { pacoteColeta } = require('./rotas/coleta-site');
const { downloadsRoute } = require('./rotas/downloads');
const { chaveMapaRoute, ruasMapa } = require('./rotas/mapa');
const { backupRoute } = require('./rotas/backup');
const { APP_APK_ARQ, APP_APK_URL, APP_ORIGEM, manifestoApp, versaoApkLocal } = require('./rotas/app');

const server = http.createServer(async (req, res) => {
  // caminhos como "//" fazem o new URL() lançar erro: responde 400 em vez de derrubar o servidor
  let url;
  try { url = new URL(req.url, 'http://x'); } catch { res.writeHead(400, SEC); return res.end(); }
  const p = url.pathname;
  quem.enterWith({}); // cada pedido começa sem usuário (conexões reaproveitadas não herdam o anterior)
  // app Android: a interface roda dentro do app (origem https://appassets.androidplatform.net) e chama a API
  // daqui; só essa origem é liberada (CORS), com o pré-voo dos métodos e cabeçalhos usados
  if (req.headers.origin === APP_ORIGEM) {
    res.setHeader('Access-Control-Allow-Origin', APP_ORIGEM);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Expose-Headers', 'X-Sha256, Content-Disposition');
    if (req.method === 'OPTIONS') {
      res.writeHead(204, { 'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS', 'Access-Control-Allow-Private-Network': 'true',
        'Access-Control-Allow-Headers': 'X-Token, Content-Type, X-Nome, X-Descricao, X-Legenda, X-Sha256, X-Modificado, X-Capturada', 'Access-Control-Max-Age': '86400' });
      return res.end();
    }
  }
  try {
    // coletor da unidade: envio cifrado (vale a assinatura do envelope, não o login)
    const cl = p.match(/^\/coletor\/([0-9a-f]{10})$/);
    if (cl) return await envioDiretoRoute(req, res, cl[1]);
    const pcq = p.match(/^\/pc\/([A-Z2-9]{10})(\.zip)?$/);
    if (pcq) return await pcConsultaRoute(req, res, pcq[1], !!pcq[2]);
    if (p === '/app/manifesto.json' && req.method === 'GET') return json(res, 200, await manifestoApp());
    const tl = p.match(/^\/mapa\/ruas\/(\d{1,2})\/(\d{1,7})\/(\d{1,7})\.png$/);
    if (tl && req.method === 'GET') return await ruasMapa(req, res, url, +tl[1], +tl[2], +tl[3]);
    if (p === '/app/versao.json' && req.method === 'GET') return json(res, 200, await versaoApkLocal());
    // Migrar Perfil (ferramenta do técnico, sem dados do servidor): o .zip é montado na hora com os arquivos de web/migrar
    if (p === '/migrar/migrar-perfil.zip' && req.method === 'GET') {
      const pasta = path.join(WEB, 'migrar'), arquivos = [];
      for (const n of ['Migrar-Perfil.bat', 'Migrar-Perfil.ps1', 'LEIA-ME.txt']) arquivos.push({ nome: n, dados: await fsp.readFile(path.join(pasta, n)) });
      const zip = criarZip(arquivos);
      res.writeHead(200, { ...SEC, 'Content-Type': 'application/zip', 'Content-Length': zip.length, 'Cache-Control': 'no-cache', 'Content-Disposition': 'attachment; filename="migrar-perfil.zip"' });
      return res.end(zip);
    }
    // etiqueta QR: /q/i/SELB (impressora), /q/l/ID (local), /q/e/PATRIMONIO (equipamento) -> página na Central.
    // Endereço curto e estável (o QR não muda se as páginas mudarem); a página pede login normalmente.
    const qr = p.match(/^\/q\/([ilen])\/([^/]{1,80})$/);
    if (qr && req.method === 'GET') {
      // a Central escolhe a página conforme a permissão de quem abriu (#qr/tipo/id)
      let id = ''; try { id = decodeURIComponent(qr[2]).trim().slice(0, 60); } catch { /* inválido: vai ao Início */ }
      const destino = qr[1] === 'n' && /^\d{1,6}$/.test(id) ? await linkSecretoEtq(id) : '';
      if (destino) { res.writeHead(302, { ...SEC, Location: destino, 'Cache-Control': 'no-store' }); return res.end(); }
      // Chrome no Android (câmera/Lens): tenta abrir no app Central diag; sem o app, o próprio Chrome segue para a página
      if (id && ehChromeAndroid(req.headers['user-agent']) && !url.searchParams.has('web')) return qrAbrirNoApp(res, qr[1], id);
      res.writeHead(302, { ...SEC, Location: '../../#' + (id ? 'qr/' + qr[1] + '/' + encodeURIComponent(id) : 'inicio'), 'Cache-Control': 'no-store' }); return res.end();
    }
    if (p === '/app/central-diag.apk') {
      // guardado aqui: o celular baixa pela rede local (sem internet); senão, a release do GitHub
      const st = await fsp.stat(APP_APK_ARQ).catch(() => null);
      if (st) { res.writeHead(200, { ...SEC, 'Content-Type': 'application/vnd.android.package-archive', 'Content-Length': st.size, 'Content-Disposition': 'attachment; filename="central-diag.apk"', 'Cache-Control': 'no-cache' }); return fs.createReadStream(APP_APK_ARQ).pipe(res); }
      res.writeHead(302, { ...SEC, Location: APP_APK_URL }); return res.end();
    }
    if (p === '/api/info' && req.method === 'GET') {
      return json(res, 200, { envioAtivo: !!UPLOAD_TOKEN, leituraProtegida: !!READ_TOKEN || USU.temUsuarios(), usuarios: USU.temUsuarios(),
        visitante: USU.visitanteDisponivel() ? { comSenha: USU.visitanteComSenha() } : null, limiteMB: config.MAX_BYTES / 1048576, ocrServidor: !!OCR_URL });
    }
    if (p === '/api/sessao') return await sessaoRoute(req, res, url);
    // porteiro da API: login (ou token) e permissão do módulo da rota. Ficam de fora o envio das coletas pelos PCs
    // (UPLOAD_TOKEN) e o link de assinatura do Agente diag (código próprio)
    if (p.startsWith('/api/') && !(p === '/api/coletas' && req.method === 'POST') && !p.startsWith('/api/assinatura/')) {
      req.acesso = autenticar(req, url);
      if (!req.acesso.ok) { req.resume(); return json(res, 401, req.acesso.modo === 'usuarios' ? { erro: 'Entre com seu usuário e senha.', login: true } : { erro: 'Token de leitura necessário.' }); }
      if (req.acesso.usuario) quem.getStore().login = req.acesso.usuario.login;
      const regra = contas.regraDaRota(p, req.method);
      // visitante: downloads e pacotes só os liberados; usuários/configurações/auditoria nunca
      const rv = contas.regraVisitante(p, req.method, url, req.acesso.usuario);
      if (rv === false) { req.resume(); return json(res, 403, { erro: 'O acesso de visitante não inclui isto.', semPermissao: true }); }
      if (rv !== true && !podeRegra(req.acesso, regra)) {
        req.resume();
        return json(res, 403, { erro: `Sem permissão para ${regra.nivel >= 2 ? 'alterar' : 'ver'} ${regra.mods.map(nomeMod).join(' / ')}. Peça a um administrador.`, semPermissao: true });
      }
    }
    if (p === '/api/mapa/chave' && req.method === 'GET') return chaveMapaRoute(req, res);
    if (p === '/api/auditoria') return await auditoriaRoute(req, res, url);
    const aq = p.match(/^\/api\/arquivo(?:\/([a-z]+)\/([a-z0-9.-]+))?$/);
    if (aq) return await arquivoRoute(req, res, url, aq[1], aq[2]);
    const ue = p.match(/^\/api\/eu(?:\/(senha))?$/);
    if (ue) return await euRoute(req, res, url, ue[1]);
    const us = p.match(/^\/api\/usuarios(?:\/([^/]+))?$/);
    if (us) return await usuariosRoute(req, res, url, us[1]);
    if (p === '/api/coletas' && req.method === 'POST') return await upload(req, res, url);
    if (p === '/api/coletas' && req.method === 'GET') {
      if (!canRead(req, url)) return json(res, 401, { erro: 'Token de leitura necessário.' });
      return json(res, 200, await listMeta());
    }
    const ma = p.match(/^\/api\/coletas\/([^/]+)\/anexos(?:\/([^/]+))?$/);
    if (ma) return await anexoRoute(req, res, url, owner('coleta', ma[1]), ma[2]);
    const la = p.match(/^\/api\/laudos\/([^/]+)\/anexos(?:\/([^/]+))?$/);
    if (la) return await anexoRoute(req, res, url, owner('laudo', la[1]), la[2]);
    const ra = p.match(/^\/api\/recebimentos\/([^/]+)\/anexos(?:\/([^/]+))?$/);
    if (ra) return await anexoRoute(req, res, url, owner('receb', ra[1]), ra[2]);
    if (p === '/api/recebimentos/lote') return await loteRoute(req, res, url);
    if (p === '/api/recebimentos/manual') return await entregaManualRoute(req, res, url);
    if (p === '/api/receb-entrega-campos') return await camposEntregaRoute(req, res, url);
    const qd = p.match(/^\/api\/qr-destino\/(\d{1,6})$/);
    if (qd && req.method === 'GET') { req.resume(); return json(res, 200, { url: await linkSecretoEtq(qd[1]) || null }); }
    const en = p.match(/^\/api\/etiquetas-num(?:\/(lote)|\/(\d{1,6})(?:\/(servicos)(?:\/([0-9a-f]{10}))?)?)?$/);
    if (en) return await etiquetasNumRoute(req, res, url, en[2], en[1] || en[3], en[4]);
    const eqf = p.match(/^\/api\/equipamentos(?:\/([^/]{1,120})(?:\/(foto|servicos|consulta|patrimonio)(?:\/([0-9a-f]{10}))?)?)?$/);
    if (eqf) return await equipamentosRoute(req, res, url, eqf[1], eqf[2], eqf[3]);
    const es = p.match(/^\/api\/estoque(?:\/([0-9a-f]{10}))?(?:\/(mov))?$/);
    if (es) return await estoqueRoute(req, res, url, es[1], es[2]);
    const oc = p.match(/^\/api\/ocr(?:\/(saude))?$/);
    if (oc) return await ocrRoute(req, res, url, oc[1]);
    const tr = p.match(/^\/api\/treino(?:\/(config|exemplos|esquecer|exportar\.zip))?$/);
    if (tr) return await treinoRoute(req, res, url, tr[1]);
    const su = p.match(/^\/api\/suprimentos(?:\/(ler|testar|historico|cadastro|codigos|trocas|intensivo|contadores|contadores\/pagina))?$/);
    if (su) return await suprimentosRoute(req, res, url, su[1]);
    const mo = p.match(/^\/api\/monitor(?:\/(verificar|pausa|historico|quedas|alertas|alerta-teste|status-paginas))?$/);
    if (mo) return await monitorRoute(req, res, url, mo[1]);
    const rv = p.match(/^\/api\/rede\/varredura(?:\/([0-9a-f]{10}))?$/);
    if (rv) return await redeRoute(req, res, url, rv[1]);
    const rro = p.match(/^\/api\/rede\/roteadores(?:\/([0-9a-f]{10}))?$/);
    if (rro) return await roteadoresRoute(req, res, url, rro[1]);
    if (p === '/api/rede/snmp-teste') return await testarSnmpRoute(req, res);
    const co = p.match(/^\/api\/coletores(?:\/([^/]+)(?:\/(pacote\.zip|chave))?)?$/);
    if (co) return await coletoresRoute(req, res, url, co[1], co[2]);
    const sc = p.match(/^\/api\/receb-selbs(?:\/([^/]+))?$/);
    if (sc) return await selbsRoute(req, res, url, sc[1]);
    if (p === '/api/receb-textos') return await textosRoute(req, res, url);
    const cp = p.match(/^\/api\/endereco\/cep\/([0-9-]{8,9})$/);
    if (cp) return await cepRoute(req, res, url, cp[1]);
    if (p === '/api/endereco/busca') return await buscaLugarRoute(req, res, url);
    if (p === '/api/config') return await configRoute(req, res, url);
    const bk = p.match(/^\/api\/backup(?:\/(central-[0-9-]{15}\.zip))?$/);
    if (bk) return await backupRoute(req, res, url, bk[1]);
    const lg = p.match(/^\/api\/receb-locais\/([0-9a-f]{10})\/posicao$/);
    if (lg) return await posicaoLocalRoute(req, res, url, lg[1]);
    const lc = p.match(/^\/api\/receb-locais(?:\/([^/]+))?$/);
    if (lc) return await locaisRoute(req, res, url, lc[1]);
    const rr = p.match(/^\/api\/recebimentos(?:\/([^/]+))?$/);
    if (rr) return await recebRoute(req, res, url, rr[1]);
    const mm = p.match(/^\/api\/modelos(?:\/([^/]+))?(?:\/(restaurar))?$/);
    if (mm) return await modeloRoute(req, res, url, mm[1], mm[2]);
    const la2 = p.match(/^\/api\/laudos\/([^/]+)\/(preparar|assinado|digitalizado)$/);
    if (la2) return await assinaturaLaudoRoute(req, res, url, la2[1], la2[2]);
    if (p === '/api/coleta/pacote.zip') return await pacoteColeta(req, res, url);
    const dl = p.match(/^\/api\/downloads(?:\/([^/]+)(?:\/(pacote|arquivo|trechos|baixar|interface))?)?$/);
    if (dl) return await downloadsRoute(req, res, url, dl[1], dl[2]);
    const tk = p.match(/^\/api\/assinatura\/([0-9a-f]{48})(?:\/(pdf))?$/);
    if (tk) return await ticketRoute(req, res, tk[1], tk[2]);
    const ll = p.match(/^\/api\/laudos(?:\/([^/]+))?$/);
    if (ll) return await laudoRoute(req, res, url, ll[1]);
    const m = p.match(/^\/api\/coletas\/([^/]+)\/zip$/);
    if (m && req.method === 'GET') {
      if (!canRead(req, url)) return json(res, 401, { erro: 'Token de leitura necessário.' });
      if (!ID_RE.test(m[1])) return json(res, 400, { erro: 'id inválido' });
      const meta = JSON.parse(await fsp.readFile(path.join(DIR, m[1] + '.json'), 'utf8').catch(() => 'null'));
      if (!meta) return json(res, 404, { erro: 'Coleta não encontrada.' });
      const file = path.join(DIR, m[1] + '.zip');
      const st = await fsp.stat(file);
      await audit({ acao: 'download', id: m[1], ip: ipOf(req) });
      res.writeHead(200, {
        ...SEC, 'Content-Type': 'application/zip', 'Content-Length': st.size, 'Cache-Control': 'no-store',
        'Content-Disposition': `attachment; filename="${meta.arquivo}"`, 'X-Sha256': meta.sha256,
      });
      return fs.createReadStream(file).pipe(res);
    }
    if (p.startsWith('/api/')) return json(res, 404, { erro: 'Rota não encontrada.' });
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, SEC); return res.end(); }
    return await serveStatic(req, res, url);
  } catch (e) {
    console.error(e);
    if (!res.headersSent) json(res, 500, { erro: 'Erro interno.' });
  }
});
server.requestTimeout = 15 * 60 * 1000;
seedModelos().catch(e => console.error('modelos:', e.message));
server.listen(PORT, () => {
  console.log(`Central diag ouvindo na porta ${PORT}. Dados em ${DATA}`);
  if (!UPLOAD_TOKEN) console.warn('AVISO: UPLOAD_TOKEN não definido. O recebimento de coletas está DESATIVADO.');
  if (!READ_TOKEN) console.warn('AVISO: READ_TOKEN não definido. Qualquer um na rede pode listar e baixar as coletas.');
});
