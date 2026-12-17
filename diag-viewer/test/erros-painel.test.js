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
