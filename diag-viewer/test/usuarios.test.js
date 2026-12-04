'use strict';
// node diag-viewer/test/usuarios.test.js — contas, sessões e regras de permissão (usuarios.js)
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path');
const { criar, regraDaRota } = require('../usuarios.js');

(async () => {
  // regras por rota: GET = ver (1); o resto = alterar (2); rotas lidas por vários módulos
  assert.deepStrictEqual(regraDaRota('/api/laudos', 'GET'), { mods: ['laudos'], nivel: 1 });
  assert.deepStrictEqual(regraDaRota('/api/laudos/abc', 'PUT'), { mods: ['laudos'], nivel: 2 });
  assert.deepStrictEqual(regraDaRota('/api/receb-selbs', 'GET').mods.sort(), ['cadastros', 'entregas', 'estoque', 'impressoras']);
  assert.deepStrictEqual(regraDaRota('/api/receb-selbs/X1', 'PUT'), { mods: ['cadastros'], nivel: 2 });
  assert.deepStrictEqual(regraDaRota('/api/monitor/verificar', 'POST'), { mods: ['impressoras'], nivel: 1 });
  assert.deepStrictEqual(regraDaRota('/api/suprimentos/intensivo', 'POST'), { mods: ['impressoras'], nivel: 2 });
  assert.deepStrictEqual(regraDaRota('/api/receb-textos', 'GET'), { mods: [], nivel: 0 });
  assert.deepStrictEqual(regraDaRota('/api/config', 'PUT'), { mods: ['config'], nivel: 2 });
  assert.deepStrictEqual(regraDaRota('/api/coleta/pacote.zip', 'GET'), { mods: ['coletas'], nivel: 1 });
  assert.strictEqual(regraDaRota('/api/eu', 'GET'), null);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'usu-'));
  const grava = async (f, d) => fs.writeFileSync(f, JSON.stringify(d));
  const U = criar(dir, grava);
  assert.strictEqual(U.temUsuarios(), false);
  assert.match((await U.salvarUsuario(null, { login: 'a b', nome: 'X', senha: '123456' })).erro, /Usuário/);
  assert.match((await U.salvarUsuario(null, { login: 'adm', nome: 'Adm', senha: '123' })).erro, /6 caracteres/);
  const adm = (await U.salvarUsuario(null, { login: 'Adm', nome: 'Adm', senha: 'segredo1', admin: true })).usuario;
  assert.strictEqual(adm.login, 'adm');
  assert.strictEqual(U.temUsuarios(), true);
  // senha guardada só como hash scrypt
  const salvo = fs.readFileSync(path.join(dir, 'usuarios.json'), 'utf8');
  assert.ok(!salvo.includes('segredo1') && /scrypt\$16384\$/.test(salvo));
  // não deixa sem administrador
  assert.match((await U.salvarUsuario(adm.id, { admin: false })).erro, /único administrador/);
  assert.match((await U.excluir(adm.id)).erro, /único administrador/);
  // login, sessão, permissões
  const tec = (await U.salvarUsuario(null, { login: 'tec', nome: 'Téc', senha: 'tecnico1', perm: { impressoras: 2, cadastros: 1, x: 2 } })).usuario;
  assert.deepStrictEqual(tec.perm, { impressoras: 2, estoque: 0, entregas: 0, cadastros: 1, coletas: 0, laudos: 0, config: 0, auditoria: 0 });
  assert.deepStrictEqual(regraDaRota('/api/auditoria', 'GET'), { mods: ['auditoria'], nivel: 1 });
  assert.strictEqual((await U.entrar('tec', 'errada', true, '1.1.1.1')).codigo, 401);
  const s = await U.entrar('TEC', 'tecnico1', false, '1.1.1.1');
  assert.ok(s.token && s.token.length === 64);
  assert.strictEqual(U.daSessao(s.token).login, 'tec');
  assert.strictEqual(U.daSessao('x'.repeat(64)), null);
  // código da sessão não fica gravado em claro
  assert.ok(!fs.readFileSync(path.join(dir, 'sessoes.json'), 'utf8').includes(s.token));
  // trocar a senha mantém a sessão atual; desativar derruba
  assert.match((await U.trocarSenha(tec.id, 'errada', 'nova12345', s.token)).erro, /incorreta/);
  assert.ok((await U.trocarSenha(tec.id, 'tecnico1', 'nova12345', s.token)).ok);
  assert.ok(U.daSessao(s.token));
  await U.salvarUsuario(tec.id, { ativo: false });
  assert.strictEqual(U.daSessao(s.token), null);
  assert.strictEqual((await U.entrar('tec', 'nova12345', true, '1.1.1.1')).codigo, 401);
  // bloqueio: 5 erradas do mesmo login+IP
  for (let i = 0; i < 5; i++) await U.entrar('adm', 'x', true, '2.2.2.2');
  assert.strictEqual((await U.entrar('adm', 'segredo1', true, '2.2.2.2')).codigo, 429);
  assert.ok((await U.entrar('adm', 'segredo1', true, '3.3.3.3')).token); // outro IP entra
  // visitante: desligado não entra; ligado entra (com senha, se tiver); só os downloads/pacotes liberados
  const { regraVisitante } = require('../usuarios.js');
  assert.strictEqual((await U.entrarVisitante('', '4.4.4.4')).codigo, 403);
  await U.salvarVisitante({ ativo: true, perm: { impressoras: 1 }, downloads: ['aaaaaaaaaa', 'naoexiste00'], pacotes: ['diagnostico', 'xyz'], horas: 2 }, ['aaaaaaaaaa']);
  const sv = await U.entrarVisitante('', '4.4.4.4');
  const vis = U.daSessao(sv.token);
  assert.deepStrictEqual([vis.visitante, vis.login, vis.perm.impressoras, vis.downloads, vis.pacotes], [true, 'visitante', 1, ['aaaaaaaaaa'], ['diagnostico']]);
  const url = q => new URL('http://x/api/coleta/pacote.zip' + q);
  assert.strictEqual(regraVisitante('/api/downloads/aaaaaaaaaa/baixar', 'GET', url(''), vis), true);
  assert.strictEqual(regraVisitante('/api/downloads/bbbbbbbbbb/baixar', 'GET', url(''), vis), false);
  assert.strictEqual(regraVisitante('/api/downloads/aaaaaaaaaa/trechos', 'GET', url(''), vis), false);
  assert.strictEqual(regraVisitante('/api/coleta/pacote.zip', 'GET', url('?tipo=diagnostico'), vis), true);
  assert.strictEqual(regraVisitante('/api/coleta/pacote.zip', 'GET', url(''), vis), false);
  assert.strictEqual(regraVisitante('/api/usuarios', 'GET', url(''), vis), false);
  assert.strictEqual(regraVisitante('/api/monitor', 'GET', url(''), vis), null); // segue os módulos
  // mudar o visitante derruba as sessões; com senha, só entra com ela
  await U.salvarVisitante({ ativo: true, senha: 'visita123', pacotes: [], downloads: [] }, []);
  assert.strictEqual(U.daSessao(sv.token), null);
  assert.strictEqual((await U.entrarVisitante('x', '4.4.4.4')).codigo, 401);
  assert.ok((await U.entrarVisitante('visita123', '4.4.4.4')).token);
  assert.match((await U.salvarUsuario(null, { login: 'visitante', nome: 'X', senha: 'abcdef' })).erro, /reservado/);
  // recarregar do disco
  const U2 = criar(dir, grava);
  assert.strictEqual(U2.lista().length, 2);
  fs.rmSync(dir, { recursive: true, force: true });
  console.log('usuarios: ok');
})().catch(e => { console.error(e); process.exit(1); });
