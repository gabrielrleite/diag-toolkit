'use strict';
// Erros da impressora: texto do painel web (erros-painel.js) e o estado/alertas por SNMP (snmp.interpretarEstado)
const test = require('node:test'), assert = require('assert');
const { textoVisivel, errosNoTexto } = require('../erros-painel');
const snmp = require('../snmp');
const cods = t => errosNoTexto(textoVisivel(t)).map(e => e.codigo);

test('painel: mensagens de erro em português, inglês e espanhol', () => {
  assert.deepStrictEqual(cods('<p>Status da impressora: <b>Atolamento de papel</b> na bandeja 1</p>'), ['atolamento']);
  assert.deepStrictEqual(cods('<div>Paper Jam</div><div>Cover Open</div>'), ['atolamento', 'tampa_aberta']);
  assert.deepStrictEqual(cods('<td>Substitua o cartucho de tinta preta</td>'), ['sem_toner']);
  assert.deepStrictEqual(cods('<td>Load paper in tray 2</td>'), ['sem_papel']);
  assert.deepStrictEqual(cods('<p>La caja de mantenimiento está llena. Reemplácela.</p>'), ['caixa_cheia']);
  assert.deepStrictEqual(cods('<p>Erro da impressora. Desligue e ligue de novo. Código E-11</p>'), ['servico']);
  assert.deepStrictEqual(cods('<p>Tinta baixa: amarelo</p>'), ['toner_baixo']);
  // HP: XML de estado
  assert.deepStrictEqual(cods('<psdyn:ProductStatusDyn><psdyn:Status><pscat:StatusCategory>jam</pscat:StatusCategory></psdyn:Status></psdyn:ProductStatusDyn>'), ['atolamento']);
});

test('painel: estado normal, cabeçalhos e contadores não viram erro', () => {
  assert.deepStrictEqual(cods('<h2>Nível de tinta</h2><p>Status da impressora: Disponível</p><p>Pronta</p>'), []);
  assert.deepStrictEqual(cods('<tr><td>Atolamentos de papel:</td><td>3</td></tr><tr><td>Jam count</td><td>12</td></tr>'), []);
  assert.deepStrictEqual(cods('<li>Histórico de erros: atolamento em 10/12</li>'), []);
  assert.deepStrictEqual(cods('<psdyn:Status><pscat:StatusCategory>ready</pscat:StatusCategory></psdyn:Status><script>alert("paper jam")</script>'), []);
});

test('SNMP: bits de erro, alertas com o texto do painel e estado', () => {
  const v = new Map([
    ['1.3.6.1.2.1.25.3.2.1.5.1', 3], ['1.3.6.1.2.1.25.3.5.1.1.1', 3],
    ['1.3.6.1.2.1.25.3.5.1.2.1', Buffer.from([0x44, 0x00])], // bits 1 (sem papel) e 5 (atolamento)
    ['1.3.6.1.2.1.43.18.1.1.2.1.1', 3], ['1.3.6.1.2.1.43.18.1.1.7.1.1', 8], ['1.3.6.1.2.1.43.18.1.1.8.1.1', Buffer.from('Paper jam in tray 2')],
    ['1.3.6.1.2.1.43.18.1.1.2.1.2', 4], ['1.3.6.1.2.1.43.18.1.1.7.1.2', 1104], ['1.3.6.1.2.1.43.18.1.1.8.1.2', Buffer.from('Black toner low')],
    ['1.3.6.1.2.1.43.18.1.1.2.1.3', 4], ['1.3.6.1.2.1.43.18.1.1.7.1.3', 23], ['1.3.6.1.2.1.43.18.1.1.8.1.3', Buffer.from('Sleep mode')],
  ]);
  const e = snmp.interpretarEstado(v);
  assert.deepStrictEqual([e.dispositivo, e.impressora], ['com aviso', 'pronta']);
  assert.deepStrictEqual(e.erros.map(x => [x.codigo, x.gravidade, x.detalhe || '']),
    [['sem_papel', 'critico', ''], ['atolamento', 'critico', ''], ['atolamento', 'critico', 'Paper jam in tray 2'], ['toner_baixo', 'aviso', 'Black toner low']]);
  assert.deepStrictEqual(snmp.interpretarEstado(new Map([['1.3.6.1.2.1.25.3.2.1.5.1', 2]])).erros, []);
  assert.deepStrictEqual(snmp.interpretarEstado(new Map([['1.3.6.1.2.1.25.3.2.1.5.1', 5]])).erros.map(x => x.codigo), ['parada']);
});

test('acessórios (leitor de cartão, fax, Wi-Fi, USB) não são erro de impressão', () => {
  // painel
  assert.deepStrictEqual(cods('<p>Status:</p><p>Leitor de cartão desconectado</p>'), []);
  assert.deepStrictEqual(cods('<p>Card reader disconnected</p><p>Fax: line not connected</p><p>Wi-Fi Direct desconectado</p><p>Memória USB não encontrada</p>'), []);
  assert.deepStrictEqual(cods('<p>Status da impressora: Offline</p>'), ['offline']);
  assert.deepStrictEqual(cods('<p>Leitor de cartão desconectado</p><p>Atolamento de papel</p>'), ['atolamento'], 'o erro de verdade continua');
  // SNMP: alerta do leitor de cartão (grupo "outro"/canal, código "offline" da subunidade, crítico) e bits de offline/serviço
  const leitor = new Map([['1.3.6.1.2.1.25.3.5.1.2.1', Buffer.from([0x03, 0x00])], // bits 6 (offline) e 7 (serviço)
    ['1.3.6.1.2.1.43.18.1.1.2.1.1', 3], ['1.3.6.1.2.1.43.18.1.1.4.1.1', 1], ['1.3.6.1.2.1.43.18.1.1.7.1.1', 22], ['1.3.6.1.2.1.43.18.1.1.8.1.1', Buffer.from('Leitor de cartão desconectado')]]);
  assert.deepStrictEqual(snmp.interpretarEstado(leitor).erros, [], 'o motivo é só o acessório: offline/serviço pelos bits não contam');
  const canal = new Map([['1.3.6.1.2.1.43.18.1.1.2.1.1', 3], ['1.3.6.1.2.1.43.18.1.1.4.1.1', 14], ['1.3.6.1.2.1.43.18.1.1.7.1.1', 22], ['1.3.6.1.2.1.43.18.1.1.8.1.1', Buffer.from('Device offline')]]);
  assert.deepStrictEqual(snmp.interpretarEstado(canal).erros, [], 'alerta do canal (rede/porta) não é erro de impressão');
  // genérico com a parte certa: suprimento vazio (grupo 11) e bandeja vazia (grupo 8) viram o erro certo
  const sup = new Map([['1.3.6.1.2.1.43.18.1.1.2.1.1', 3], ['1.3.6.1.2.1.43.18.1.1.4.1.1', 11], ['1.3.6.1.2.1.43.18.1.1.7.1.1', 13], ['1.3.6.1.2.1.43.18.1.1.8.1.1', Buffer.from('Black ink empty')],
    ['1.3.6.1.2.1.43.18.1.1.2.1.2', 3], ['1.3.6.1.2.1.43.18.1.1.4.1.2', 8], ['1.3.6.1.2.1.43.18.1.1.7.1.2', 13], ['1.3.6.1.2.1.43.18.1.1.8.1.2', Buffer.from('Tray 1 empty')]]);
  assert.deepStrictEqual(snmp.interpretarEstado(sup).erros.map(e => [e.codigo, e.gravidade]), [['sem_toner', 'critico'], ['sem_papel', 'critico']]);
  // genérico sem parte definida (aviso de grupo desconhecido): fica de fora
  const vago = new Map([['1.3.6.1.2.1.43.18.1.1.2.1.1', 4], ['1.3.6.1.2.1.43.18.1.1.7.1.1', 1], ['1.3.6.1.2.1.43.18.1.1.8.1.1', Buffer.from('Some notice')]]);
  assert.deepStrictEqual(snmp.interpretarEstado(vago).erros, []);
});

test('acentos em Latin-1 (Ricoh) e sem repetir assistência/offline', () => {
  // Ricoh: alerta em Latin-1 com o código de serviço; bits offline + assistência junto
  const ricoh = new Map([['1.3.6.1.2.1.25.3.5.1.2.1', Buffer.from([0x03, 0x00])],
    ['1.3.6.1.2.1.43.18.1.1.2.1.1', 3], ['1.3.6.1.2.1.43.18.1.1.4.1.1', 5], ['1.3.6.1.2.1.43.18.1.1.7.1.1', 1], ['1.3.6.1.2.1.43.18.1.1.8.1.1', Buffer.from('Contactar assistência técnica:SC546 (40800)', 'latin1')]]);
  const e = snmp.interpretarEstado(ricoh).erros;
  assert.deepStrictEqual(e.map(x => [x.codigo, x.texto, x.detalhe]), [['servico', 'Chamada de assistência técnica (SC546)', 'Contactar assistência técnica:SC546 (40800)']]);
  // Epson: sem papel + bit offline -> só "sem papel"
  const epson = new Map([['1.3.6.1.2.1.25.3.5.1.2.1', Buffer.from([0x42, 0x00])]]); // bits 1 (sem papel) e 6 (offline)
  assert.deepStrictEqual(snmp.interpretarEstado(epson).erros.map(x => x.codigo), ['sem_papel']);
  // só offline (nada mais): continua, como aviso
  assert.deepStrictEqual(snmp.interpretarEstado(new Map([['1.3.6.1.2.1.25.3.5.1.2.1', Buffer.from([0x02, 0x00])]])).erros.map(x => [x.codigo, x.gravidade]), [['offline', 'aviso']]);
  // painel em Latin-1 sem charset no cabeçalho
  assert.deepStrictEqual(errosNoTexto(textoVisivel(Buffer.from('<p>Atolamento de papel na bandeja de saída</p>', 'latin1'), 'text/html')).map(x => x.detalhe), ['Atolamento de papel na bandeja de saída']);
  // texto em UTF-8 continua UTF-8
  assert.strictEqual(snmp.interpretarEstado(new Map([['1.3.6.1.2.1.43.18.1.1.2.1.1', 3], ['1.3.6.1.2.1.43.18.1.1.7.1.1', 8], ['1.3.6.1.2.1.43.18.1.1.8.1.1', Buffer.from('Atolamento na área de saída')]])).erros[0].detalhe, 'Atolamento na área de saída');
});
