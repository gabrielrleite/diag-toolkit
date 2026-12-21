'use strict';
// node --test diag-viewer/test/api.test.js — a API de ponta a ponta (servidor de verdade, pasta de dados vazia).
// O roteiro fica em api-roteiro.js; aqui conferimos o código HTTP de cada passo e alguns resultados-chave.
// Mudou um comportamento de propósito? Atualize a tabela abaixo (node test/api-roteiro.js mostra o resultado atual).
const test = require('node:test');
const assert = require('assert');
const { roteiro } = require('./api-roteiro.js');

const ESPERADO = new Map([
  ["info", 200],
  ["página inicial", 200],
  ["service worker", 200],
  ["estático inexistente", 404],
  ["caminho fora da pasta", 404],
  ["rota inexistente", 404],
  ["método não aceito em estático", 405],
  ["manifesto do app", 200],
  ["QR de equipamento", 302],
  ["QR de equipamento no Chrome Android", 200],
  ["QR com ?web", 302],
  ["eu (aberto)", 200],
  ["login sem usuários", 400],
  ["cria administrador", 201],
  ["sem login depois de criar", 401],
  ["senha errada", 401],
  ["login", 200],
  ["eu", 200],
  ["download com token de link", 200],
  ["token de link não altera", 401],
  ["token de link inválido", 401],
  ["lista /api/coletas", 200],
  ["lista /api/laudos", 200],
  ["lista /api/modelos", 200],
  ["lista /api/recebimentos", 200],
  ["lista /api/recebimentos?linhas=1", 200],
  ["lista /api/receb-locais", 200],
  ["lista /api/receb-locais/categorias", 200],
  ["lista /api/receb-locais/padroes", 200],
  ["lista /api/receb-selbs", 200],
  ["lista /api/receb-textos", 200],
  ["lista /api/receb-entrega-campos", 200],
  ["lista /api/monitor", 200],
  ["lista /api/monitor/quedas?dias=30", 200],
  ["lista /api/monitor/alertas?dias=30", 200],
  ["lista /api/suprimentos", 200],
  ["lista /api/suprimentos/codigos", 200],
  ["lista /api/suprimentos/trocas?dias=90", 200],
  ["lista /api/suprimentos/intensivo", 200],
  ["lista /api/estoque?dias=90", 200],
  ["lista /api/etiquetas-num", 200],
  ["lista /api/equipamentos", 200],
  ["lista /api/config", 200],
  ["lista /api/arquivo", 200],
  ["lista /api/usuarios", 200],
  ["lista /api/usuarios/visitante", 200],
  ["lista /api/downloads", 200],
  ["lista /api/treino", 200],
  ["lista /api/ocr/saude", 200],
  ["pacote de coleta", 200],
  ["cria local", 201],
  ["local repetido", 409],
  ["altera local", 200],
  ["cadastra SELB", 200],
  ["SELB já existe", 409],
  ["SELB inválido", 400],
  ["lista SELBs", 200],
  ["cria item de estoque", 201],
  ["código repetido", 409],
  ["saída", 200],
  ["saída maior que o saldo", 409],
  ["estoque", 200],
  ["gera lote", 201],
  ["lote sem quantidade", 400],
  ["vincula ao local", 200],
  ["vincula ao patrimônio", 200],
  ["vínculo inválido", 400],
  ["serviço na etiqueta", 201],
  ["link secreto (admin)", 200],
  ["QR com link secreto", 302],
  ["destino do QR", 200],
  ["etiqueta inexistente", 404],
  ["etiquetas", 200],
  ["cria ficha", 201],
  ["altera ficha (DHCP)", 200],
  ["ficha: versão antiga", 409],
  ["ficha: versão atual", 200],
  ["ficha nova já existente", 409],
  ["ficha parecida", 409],
  ["ficha parecida confirmada", 201],
  ["patrimônio com barra", 201],
  ["apaga ficha parecida", 200],
  ["apaga ficha com barra", 200],
  ["técnico não vê backups", 403],
  ["config: pasta do backup relativa", 400],
  ["backup agora", 201],
  ["backups", 200],
  ["baixa backup", 200],
  ["backup inexistente", 404],
  ["backup com nome inválido", 404],
  ["ficha para trocar nº", 201],
  ["vincula etiqueta à ficha a trocar", 200],
  ["troca nº: igual", 400],
  ["troca nº: já existe", 409],
  ["troca nº: versão antiga", 409],
  ["troca nº", 200],
  ["ficha pelo nº antigo", 200],
  ["ficha nova com nº antigo", 409],
  ["etiqueta da ficha trocada", 200],
  ["edita ficha trocada", 200],
  ["ficha pelo nº antigo depois de editar", 200],
  ["atendimento pelo nº antigo", 201],
  ["consulta pelo nº antigo", 200],
  ["apaga ficha trocada", 200],
  ["atendimento", 201],
  ["atendimento vazio", 400],
  ["foto inválida", 400],
  ["ficha", 200],
  ["ficha inexistente", 404],
  ["equipamentos", 200],
  ["gera código de consulta", 200],
  ["zip da consulta", 200],
  ["consulta sem .zip", 404],
  ["envio da consulta", 200],
  ["código já usado", 404],
  ["ficha criada pela consulta", 200],
  ["descarta consulta", 200],
  ["pacote para enviar", 200],
  ["envio sem token", 401],
  ["envio de coleta", 201],
  ["coletas", 200],
  ["baixa coleta", 200],
  ["anexo na coleta", 201],
  ["anexos da coleta", 200],
  ["usa coleta na ficha", 422],
  ["cria laudo", 201],
  ["altera laudo", 200],
  ["laudo com revisão velha", 409],
  ["laudo", 200],
  ["laudo id inválido", 400],
  ["modelos", 200],
  ["cria técnico", 201],
  ["login técnico", 200],
  ["técnico vê laudos", 200],
  ["técnico não altera SELB", 403],
  ["técnico não vê usuários", 403],
  ["técnico não muda config", 403],
  ["técnico não põe link secreto", 403],
  ["técnico não captura página da impressora", 403],
  ["técnico sai", 200],
  ["sessão encerrada", 401],
  ["liga visitante", 200],
  ["entra como visitante", 200],
  ["visitante vê impressoras", 200],
  ["visitante não vê laudos", 403],
  ["visitante não vê auditoria", 403],
  ["SELB com IP", 200],
  ["IP repetido", 409],
  ["verificar agora", 200],
  ["pausa", 200],
  ["tira pausa", 400],
  ["histórico do ping", 200],
  ["alerta de teste sem webhook", 400],
  ["códigos por modelo", 400],
  ["cadastro de suprimentos", 200],
  ["histórico de suprimentos", 200],
  ["liga intensivo", 200],
  ["desliga intensivo", 200],
  ["contadores do mês", 200],
  ["contadores em planilha", 200],
  ["contadores: período invertido", 400],
  ["página de contadores inválida", 400],
  ["captura da página da impressora", 200],
  ["captura: página que pede senha", 200],
  ["captura: redireciona para fora", 422],
  ["captura: caminho inválido", 400],
  ["captura: SELB sem cadastro", 404],
  ["página de contadores antiga da Epson", 200],
  ["página de contadores", 200],
  ["remove SELB", 200],
  ["folha sem dados", 201],
  ["folha", 201],
  ["altera folha", 200],
  ["folha", 200],
  ["apaga folha", 200],
  ["correção em lote", 200],
  ["entrega manual sem assinatura", 400],
  ["campos sem assinatura", 200],
  ["correção em lote (UBS Velha)", 200],
  ["apaga folha manual", 200],
  ["campos da entrega", 200],
  ["textos", 200],
  ["categorias", 200],
  ["padrões de endereço", 200],
  ["unificar locais", 200],
  ["posição manual", 200],
  ["locais", 200],
  ["altera item", 200],
  ["contagem", 200],
  ["apaga item", 200],
  ["etiqueta 1", 200],
  ["apaga serviço da etiqueta", 200],
  ["desvincula", 200],
  ["ficha para apagar atendimento", 200],
  ["apaga atendimento", 200],
  ["apaga ficha", 200],
  ["treino: exemplos", 200],
  ["treino: desliga", 200],
  ["treino: exportar", 200],
  ["config: altera", 200],
  ["config: valor inválido", 400],
  ["config: restaura", 200],
  ["troca de senha errada", 400],
  ["auditoria em CSV", 200],
  ["assinar laudo sem PDF", 400],
  ["laudo assinado inexistente", 404],
  ["ticket inválido", 404],
  ["download inexistente", 400],
  ["mapa: zoom inválido", 404],
  ["mapa sem login", 401],
  ["mapa com chave errada", 401],
  ["chave do mapa", 200],
  ["mapa com a chave", 404],
  ["versão do app", 200],
  ["malformado null PUT /api/equipamentos/026586", 400],
  ["malformado \"x\" PUT /api/equipamentos/026586", 400],
  ["malformado {\"a\": PUT /api/equipamentos/026586", 400],
  ["malformado null POST /api/etiquetas-num/lote", 400],
  ["malformado \"x\" POST /api/etiquetas-num/lote", 400],
  ["malformado {\"a\": POST /api/etiquetas-num/lote", 400],
  ["malformado null PUT /api/etiquetas-num/1", 400],
  ["malformado \"x\" PUT /api/etiquetas-num/1", 400],
  ["malformado {\"a\": PUT /api/etiquetas-num/1", 400],
  ["malformado null POST /api/laudos", 400],
  ["malformado \"x\" POST /api/laudos", 400],
  ["malformado {\"a\": POST /api/laudos", 400],
  ["malformado null PUT /api/receb-selbs/SELB9", 400],
  ["malformado \"x\" PUT /api/receb-selbs/SELB9", 400],
  ["malformado {\"a\": PUT /api/receb-selbs/SELB9", 400],
  ["malformado null POST /api/estoque", 400],
  ["malformado \"x\" POST /api/estoque", 400],
  ["malformado {\"a\": POST /api/estoque", 400],
  ["malformado null POST /api/usuarios", 400],
  ["malformado \"x\" POST /api/usuarios", 400],
  ["malformado {\"a\": POST /api/usuarios", 400],
  ["malformado null POST /api/recebimentos/lote", 400],
  ["malformado \"x\" POST /api/recebimentos/lote", 400],
  ["malformado {\"a\": POST /api/recebimentos/lote", 400],
  ["malformado null POST /api/monitor/pausa", 400],
  ["malformado \"x\" POST /api/monitor/pausa", 400],
  ["malformado {\"a\": POST /api/monitor/pausa", 400],
  ["auditoria", 200],
]);

test('API de ponta a ponta', { timeout: 120000 }, async () => {
  const { linhas, saida } = await roteiro();
  const por = new Map(linhas.map(l => [l.passo, l]));
  // nenhum passo pode dar erro interno, e o servidor não pode registrar exceção
  assert.deepStrictEqual(linhas.filter(l => l.status >= 500).map(l => l.passo), []);
  assert.ok(!/TypeError|ReferenceError|SyntaxError/.test(saida), 'exceção no log do servidor:\n' + saida);
  // o código de cada passo
  const dif = [];
  for (const [passo, st] of ESPERADO) { const l = por.get(passo); if (!l) dif.push(passo + ': não rodou'); else if (l.status !== st) dif.push(`${passo}: ${l.status} (esperado ${st})`); }
  for (const l of linhas) if (l.status && !ESPERADO.has(l.passo)) dif.push(l.passo + ': passo novo, sem código esperado');
  assert.deepStrictEqual(dif, []);
  // resultados-chave
  const ficha = por.get('cria ficha').corpo;
  assert.strictEqual(ficha.armazenamento, 'SSD NVMe 256 GB + HD 1 TB');
  assert.strictEqual(ficha.memoria, '16 GB (2× 8 GB DDR4)');
  assert.strictEqual(ficha.mac, 'AA:BB:CC:DD:EE:FF (cabo)');
  assert.strictEqual(ficha.nomePc, 'SAUDE-RH01');
  const dhcp = por.get('altera ficha (DHCP)').corpo;
  assert.strictEqual(dhcp.rede, 'dhcp'); assert.strictEqual(dhcp.ip, '');
  assert.deepStrictEqual(dhcp.discos, ficha.discos, 'PUT sem a lista mantém a lista anterior');
  assert.deepStrictEqual(por.get('zip da consulta').corpo.zip, ['consultar-pc.bat', 'consultar-pc.ps1', 'diag-servidor.cfg']);
  const pc = por.get('ficha criada pela consulta').corpo;
  assert.strictEqual(pc.marca, 'Dell'); assert.strictEqual(pc.processador, 'Intel Core i5-10500');
  assert.strictEqual(por.get('QR com link secreto').corpo.local, 'https://example.com/video');
  assert.strictEqual(por.get('QR de equipamento').corpo.local, '../../#qr/e/026586');
  assert.match(String(por.get('eu').corpo.link || ''), /^L\./, '/api/eu sem token de link');
  // edição simultânea e ficha parecida
  assert.deepStrictEqual([por.get('ficha: versão antiga').corpo.conflito, por.get('ficha: versão antiga').corpo.rev], [true, 2]);
  assert.strictEqual(por.get('ficha: versão atual').corpo.rev, 3);
  assert.deepStrictEqual([por.get('ficha parecida').corpo.patrimonio, por.get('ficha parecida').corpo.motivo], ['026586', 'patrimonio']);
  assert.strictEqual(por.get('patrimônio com barra').corpo.patrimonio, '02658 7');
  // backup: tem os cadastros e os usuários, sem os .zip (coletas, pacotes) nem as pastas que se refazem
  const cbk = por.get('conteúdo do backup').corpo;
  assert.deepStrictEqual([cbk.tem, cbk.zips, cbk.fora], [['equipamentos.json', 'etiquetas.json', 'usuarios.json', 'audit.log'], [], []]);
  assert.ok(cbk.arquivos > 10, 'backup com poucos arquivos: ' + cbk.arquivos);
  // troca do número do patrimônio
  // gravações simultâneas: nenhum login com erro; reenvios da mesma entrega viram uma folha; o .bak guarda o antes
  assert.deepStrictEqual(por.get('logins simultâneos').corpo, []);
  assert.deepStrictEqual(por.get('reenvios simultâneos').corpo, { status: [200, 200, 201], folhas: 1 });
  assert.deepStrictEqual(por.get('cópia da revisão anterior').corpo, { local: 'UBS Velha', revisao: 1 });
  // número antigo: editar mantém, atendimento vai para a ficha atual
  assert.deepStrictEqual(por.get('edita ficha trocada').corpo.antigos, ['11111']);
  assert.deepStrictEqual([por.get('ficha pelo nº antigo depois de editar').corpo.patrimonio, por.get('ficha pelo nº antigo depois de editar').corpo.marca], ['22222', 'Dell']);
  assert.strictEqual(por.get('atendimento pelo nº antigo').corpo.patrimonio, '22222');
  assert.deepStrictEqual(por.get('conteúdo capturado').corpo, { status: 200, final: '/contadores.html', texto: true });
  assert.strictEqual(por.get('captura: página que pede senha').corpo.status, 401);
  assert.deepStrictEqual(por.get('pacote do Migrar Perfil').corpo, { status: 200, arquivos: ['LEIA-ME.txt', 'Migrar-Perfil.bat', 'Migrar-Perfil.ps1'], igual: true, bom: true });
  const troca = por.get('troca nº').corpo;
  assert.deepStrictEqual([troca.patrimonio, troca.antigos, troca.etiquetas, troca.rev], ['22222', ['11111'], 1, 2]);
  assert.match(troca.servicos.slice(-1)[0].texto, /11111 → 22222 — digitado errado/);
  assert.strictEqual(por.get('ficha pelo nº antigo').corpo.patrimonio, '22222');
  assert.strictEqual(por.get('ficha nova com nº antigo').corpo.motivo, 'antigo');
  assert.strictEqual(por.get('etiqueta da ficha trocada').corpo.vinculo.tipo, 'e'); // o id é mascarado no roteiro; troca.etiquetas = 1 confirma a troca
  // contadores: 900 antes do mês, 1500 na última leitura = 600 páginas no mês
  const c777 = por.get('contadores do mês').corpo.impressoras.find(i => i.selb === 'SELB777');
  assert.deepStrictEqual([c777.inicio.v, c777.fim.v, c777.paginas, c777.parcial], [900, 1500, 600, false]);
  assert.strictEqual(por.get('contadores do mês').corpo.paginas.Epson, '/PRESENTATION/ADVANCED/INFO_MENTINFO/TOP', 'Epson: Estado de utilização');
  assert.strictEqual(por.get('página de contadores antiga da Epson').corpo.paginas.Epson, '/PRESENTATION/ADVANCED/INFO_MENTINFO/TOP', 'padrão antigo salvo vira o novo');
  assert.strictEqual(por.get('página de contadores').corpo.paginas.Epson, '/contadores.html');
  const acoes = por.get('ações auditadas').corpo;
  for (const a of ['login', 'usuario_criado', 'equip_cadastrado', 'equip_consulta_recebida', 'etiqueta_vinculada', 'laudo_criado', 'envio_recebido', 'envio_recusado'])
    assert.ok(acoes.includes(a), 'auditoria sem ' + a);
});
