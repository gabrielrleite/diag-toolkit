'use strict';
// node diag-viewer/test/consulta-pc.test.js — consulta da config do PC: dados do script / da coleta -> sugestão de ficha
const assert = require('assert');
const C = require('../consulta-pc.js');

// capacidade: GiB do Windows -> GB de etiqueta
assert.strictEqual(C.capDisco(238.5), '256 GB');
assert.strictEqual(C.capDisco(223.6), '240 GB');
assert.strictEqual(C.capDisco(465.8), '500 GB');
assert.strictEqual(C.capDisco(931.5), '1 TB');
assert.strictEqual(C.capDisco(1863), '2 TB');

// dados enviados pelo script do PC
const d = C.limparDados({
  computador: 'ESC-SEC-01', fabricante: 'LENOVO', modelo: '10ST0049BP', modeloVersao: 'ThinkCentre M720q', serie: 'MJ0ABC12', chassi: [35],
  usuario: 'ESCOLA\\maria', noDominio: true, dominio: 'escola.local', sistema: 'Microsoft Windows 11 Pro', edicao: '23H2', cpu: 'Intel(R) Core(TM) i5-9400T CPU @ 1.80GHz',
  memoria: [{ slot: 'DIMM0', gb: 8, mhz: 2666, smbios: 26 }, { slot: 'DIMM1', gb: 8, mhz: 2666, smbios: 26 }],
  discos: [{ nome: 'SAMSUNG MZVLB256', tipo: 'SSD', barramento: 'NVMe', gb: 238.5, serial: 'S4EL_' }, { nome: 'ST1000LM035', tipo: 'HDD', barramento: 'SATA', gb: 931.5 }],
  video: [{ nome: 'Intel(R) UHD Graphics 630' }, { nome: 'Microsoft Basic Display Adapter' }, { nome: 'NVIDIA GeForce GT 1030', ramMb: 2048 }],
  monitores: [{ fabricante: 'AOC', modelo: '22B2H', serial: 'GZ1' }],
  rede: [{ descricao: 'Intel(R) Ethernet I219-LM', mac: '8C-16-45-AA-BB-CC', status: 'Up', ip: '192.168.59.77', dhcp: 'Enabled' },
    { descricao: 'Intel(R) Wireless-AC 9560', mac: 'F8-AC-65-11-22-33', status: 'Disconnected', ip: '', dhcp: 'Enabled' },
    { descricao: 'Hyper-V Virtual Ethernet Adapter', mac: '00-15-5D-00-00-01', status: 'Up', ip: '172.20.0.1', dhcp: 'Disabled' }],
  ativacao: { ativado: true, canal: 'Volume:GVLK' }, antivirus: ['Windows Defender', 'Kaspersky Endpoint Security'],
  programas: ['Microsoft Office Professional Plus 2019 - pt-br'],
  lixo: 'ignorado', memoriaExtra: Array(50).fill(1),
});
assert.ok(!('lixo' in d));
const s = C.sugestao(d);
assert.strictEqual(s.tipo, 'desktop');
assert.strictEqual(s.marca, 'Lenovo');
assert.strictEqual(s.modelo, 'ThinkCentre M720q');
assert.strictEqual(s.nomePc, 'ESC-SEC-01');
assert.strictEqual(s.processador, 'Intel Core i5-9400T @ 1.80GHz');
assert.deepStrictEqual(s.memorias.map(m => [m.cap, m.tipo, m.freq]), [['8 GB', 'ddr4', '2666 MHz'], ['8 GB', 'ddr4', '2666 MHz']]);
assert.deepStrictEqual(s.discos.map(x => [x.tipo, x.cap]), [['ssd_nvme', '256 GB'], ['hd', '1 TB']]);
assert.strictEqual(s.discos[0].serie, 'S4EL');
assert.deepStrictEqual(s.videos.map(v => [v.tipo, v.mem]), [['integrada', ''], ['dedicada', '2 GB']]); // adaptador básico fica de fora
assert.deepStrictEqual(s.redes.map(r => [r.tipo, r.mac]), [['cabo', '8C:16:45:AA:BB:CC'], ['wifi', 'F8:AC:65:11:22:33']]); // virtual fica de fora
assert.strictEqual(s.rede, 'dhcp');
assert.strictEqual(s.ip, '192.168.59.77');
assert.strictEqual(s.sistema, 'Windows 11 Pro 23H2');
assert.strictEqual(s.licencaWin, 'Ativado (volume/KMS)');
assert.strictEqual(s.office, 'Microsoft Office Professional Plus 2019');
assert.strictEqual(s.antivirus, 'Kaspersky Endpoint Security'); // prefere o que não é o Defender
assert.strictEqual(s.monitores[0].modelo, 'AOC 22B2H');

// notebook pelo tipo de chassi
assert.strictEqual(C.sugestao(C.limparDados({ chassi: [10] })).tipo, 'notebook');

// coleta de diagnóstico (.zip já recebido)
const arq = (nome, txt) => ({ nome, dados: Buffer.from(txt) });
const dc = C.dadosDaColeta([
  arq('x/06_saude.json', JSON.stringify({ cpu: { nome: 'Intel(R) Core(TM) i3-7100 CPU @ 3.90GHz' }, memoria: { modulos: [{ slot: 'DIMM1', gb: 4, mhz: 2400 }] },
    discos: [{ nome: 'KINGSTON SA400', tipo: 'SSD', barramento: 'SATA', gb: 223.6 }], rede: [{ descricao: 'Realtek PCIe GbE', mac: '00-E0-4C-12-34-56', status: 'Up', ip: '192.168.60.44', dhcp: 'Disabled' }],
    sistema: { nome: 'Microsoft Windows 10 Pro', build: '22H2' }, ativacao: { ativado: false, canal: 'Retail' }, antivirus: { produto: 'Microsoft Defender' } })),
  arq('x/01_maquina.txt', 'Computador          : LAB-07\r\nFabricante / Modelo : Dell Inc. / OptiPlex 3050\r\nSerial (BIOS)       : 7XK2B42\r\nDominio             : grupo de trabalho WORKGROUP\r\n'),
  arq('x/08_programas.csv', '"Programa","Versao"\n"LibreOffice 7.6","7.6"\n'),
]);
const sc = C.sugestao(dc);
assert.strictEqual(dc.origem, 'coleta');
assert.strictEqual(sc.marca, 'Dell');
assert.strictEqual(sc.modelo, 'OptiPlex 3050');
assert.strictEqual(sc.serie, '7XK2B42');
assert.strictEqual(sc.nomePc, 'LAB-07');
assert.strictEqual(sc.dominio, 'Grupo de trabalho WORKGROUP');
assert.strictEqual(sc.rede, 'fixo');
assert.strictEqual(sc.licencaWin, 'Não ativado');
assert.strictEqual(sc.office, 'LibreOffice 7.6');
assert.deepStrictEqual(sc.discos.map(x => [x.tipo, x.cap]), [['ssd_sata', '240 GB']]);
assert.throws(() => C.dadosDaColeta([arq('x/02_dispositivos.csv', '')]), /06_saude\.json/);

// zip da ficha: .bat + .ps1 + cfg com servidor e código; script só ASCII (PowerShell 5.1 lê sem BOM como ANSI)
const zs = C.arquivosConsulta('http://192.168.59.5:8080', 'ABCDEFGHJK');
assert.deepStrictEqual(zs.map(a => a.nome), ['consultar-pc.bat', 'consultar-pc.ps1', 'diag-servidor.cfg']);
assert.ok(/SERVIDOR=http:\/\/192\.168\.59\.5:8080\r\nCODIGO=ABCDEFGHJK/.test(zs[2].dados.toString()));
assert.ok(!zs.slice(0, 2).some(a => a.dados.some(b => b > 126)));
assert.ok(!/\birm\b|\biex\b|Invoke-Expression|DownloadString|EncodedCommand/i.test(zs[0].dados + zs[1].dados)); // nada de "baixar e executar"
assert.strictEqual(C.fmtCodigo('ABCDEFGHJK'), 'ABCDE-FGHJK');

console.log('consulta-pc: ok');
