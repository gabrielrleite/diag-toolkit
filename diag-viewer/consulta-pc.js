'use strict';
/*
  Consulta da configuração do PC para a ficha do equipamento.
  - Consulta rápida: a ficha gera um código de uso único (30 min) e oferece o consultar-pc.zip já configurado
    (GET /pc/CODIGO.zip); no PC, dois cliques no consultar-pc.bat (ou o da pasta do diagnóstico, digitando o
    código) lê a configuração (sem instalar nada, sem administrador) e envia (POST /pc/CODIGO). Poucos segundos.
  - Coleta de diagnóstico já recebida: lê 06_saude.json + 01_maquina.txt + 08_programas.csv do .zip.
  Os dois viram o mesmo formato ("dados") e daí uma sugestão de ficha (sugestao), que a pessoa revisa.
  O servidor nunca acessa o PC: é o PC que envia (PCs não são pingados nem consultados pela rede).
*/

const CHASSI_NOTE = [8, 9, 10, 11, 12, 14, 18, 21, 30, 31, 32]; // portátil, notebook, sub-notebook, tablet, conversível...
const CHASSI_AIO = [13];
const SMBIOS_MEM = { 20: 'ddr', 21: 'ddr2', 24: 'ddr3', 26: 'ddr4', 34: 'ddr5', 35: 'ddr5', 29: 'lpddr', 30: 'lpddr', 33: 'lpddr' };

const s = (v, max = 120) => String(v == null ? '' : v).replace(/[\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const arr = v => (Array.isArray(v) ? v : v == null || v === '' ? [] : [v]);
const num = v => (v == null || v === '' || !isFinite(+v) ? null : +v);

// ------------------------------------------------------------------ script do PC
// web/coleta/consultar-pc.bat + consultar-pc.ps1, rodados como ARQUIVO (o Defender barra "baixar e executar"
// direto da memória, irm | iex). Vão no zip da ficha (já com servidor e código) e no pacote de diagnóstico.
const fs = require('fs'), path = require('path');
const DIR_SCRIPTS = path.join(__dirname, 'web', 'coleta');
const ARQS = ['consultar-pc.bat', 'consultar-pc.ps1'];
const scriptPs1 = () => fs.readFileSync(path.join(DIR_SCRIPTS, 'consultar-pc.ps1'), 'utf8');
// arquivos do zip da ficha: .bat, .ps1 e o diag-servidor.cfg com SERVIDOR e CODIGO
function arquivosConsulta(servidor, codigo) {
  return ARQS.map(n => ({ nome: n, dados: fs.readFileSync(path.join(DIR_SCRIPTS, n)) }))
    .concat({ nome: 'diag-servidor.cfg', dados: Buffer.from(`SERVIDOR=${servidor}\r\nCODIGO=${codigo}\r\n`) });
}
const fmtCodigo = c => c.slice(0, 5) + '-' + c.slice(5);

// ------------------------------------------------------------------ normalização
// dados enviados pelo script (desconfia de tudo: limita tamanhos e quantidades)
function limparDados(b) {
  b = b && typeof b === 'object' ? b : {};
  return {
    origem: b.origem === 'coleta' ? 'coleta' : 'consulta',
    computador: s(b.computador, 40), fabricante: s(b.fabricante, 80), modelo: s(b.modelo, 80), modeloVersao: s(b.modeloVersao, 80),
    serie: s(b.serie, 60), chassi: arr(b.chassi).map(num).filter(x => x != null).slice(0, 4), usuario: s(b.usuario, 80),
    noDominio: !!b.noDominio, dominio: s(b.dominio, 80), sistema: s(b.sistema, 80), build: s(b.build, 30), edicao: s(b.edicao, 20), cpu: s(b.cpu, 100),
    memoria: arr(b.memoria).slice(0, 16).map(m => ({ slot: s(m && m.slot, 40), gb: num(m && m.gb), mhz: num(m && m.mhz), smbios: num(m && m.smbios), fabricante: s(m && m.fabricante, 40), modelo: s(m && m.modelo, 40) })),
    discos: arr(b.discos).slice(0, 12).map(x => ({ nome: s(x && x.nome, 80), tipo: s(x && x.tipo, 20), barramento: s(x && x.barramento, 20), gb: num(x && x.gb), serial: s(x && x.serial, 60), saude: s(x && x.saude, 20) })),
    video: arr(b.video).slice(0, 6).map(v => ({ nome: s(v && v.nome, 100), ramMb: num(v && v.ramMb) })),
    monitores: arr(b.monitores).slice(0, 6).map(m => ({ fabricante: s(m && m.fabricante, 40), modelo: s(m && m.modelo, 60), serial: s(m && m.serial, 60) })),
    rede: arr(b.rede).slice(0, 12).map(r => ({ nome: s(r && r.nome, 60), descricao: s(r && r.descricao, 100), mac: s(r && r.mac, 20), status: s(r && r.status, 20), midia: s(r && r.midia, 30), ip: s(r && r.ip, 120), dhcp: s(r && r.dhcp, 12) })),
    ativacao: b.ativacao && typeof b.ativacao === 'object' ? { ativado: !!b.ativacao.ativado, canal: s(b.ativacao.canal, 40) } : null,
    antivirus: arr(b.antivirus).map(x => s(x, 60)).filter(Boolean).slice(0, 4),
    programas: arr(b.programas).map(x => s(x, 100)).filter(Boolean).slice(0, 20),
  };
}

// coleta de diagnóstico (.zip já recebido): arquivos [{nome, dados}]
function dadosDaColeta(arquivos) {
  const ach = re => arquivos.find(a => re.test(a.nome));
  const txt = a => (a ? a.dados.toString('utf8').replace(/^﻿/, '') : '');
  const sa = ach(/(^|\/)06_saude\.json$/i);
  if (!sa) throw new Error('Esta coleta não tem 06_saude.json (versão antiga do script de diagnóstico).');
  let j; try { j = JSON.parse(txt(sa)); } catch { throw new Error('06_saude.json ilegível.'); }
  const maq = {};
  for (const l of txt(ach(/(^|\/)01_maquina\.txt$/i)).split(/\r?\n/)) { const m = /^(.{1,22}?)\s*:\s(.*)$/.exec(l); if (m) maq[m[1].trim()] = m[2].trim(); }
  const [fab, mod] = (maq['Fabricante / Modelo'] || '').split(' / ');
  const dom = maq['Dominio'] || '';
  const progs = txt(ach(/(^|\/)08_programas\.csv$/i)).split(/\r?\n/).map(l => (/^"([^"]*)"/.exec(l) || [])[1]).filter(Boolean)
    .filter(p => /^(Microsoft (365|Office)|LibreOffice|WPS Office|OnlyOffice)/i.test(p));
  const av = j.antivirus && j.antivirus.produto ? [j.antivirus.produto] : [];
  return limparDados({
    origem: 'coleta', computador: maq['Computador'], fabricante: fab, modelo: mod, serie: maq['Serial (BIOS)'],
    noDominio: !!dom && !/^grupo de trabalho/i.test(dom), dominio: dom.replace(/^grupo de trabalho\s*/i, ''),
    sistema: (j.sistema && j.sistema.nome) || maq['Sistema'], edicao: j.sistema && j.sistema.build, cpu: j.cpu && j.cpu.nome,
    memoria: (j.memoria && j.memoria.modulos) || [], discos: j.discos || [], video: j.video || [], monitores: j.monitores || [],
    rede: j.rede || [], ativacao: j.ativacao ? { ativado: j.ativacao.ativado, canal: j.ativacao.canal } : null, antivirus: av, programas: progs,
  });
}

// ------------------------------------------------------------------ sugestão de ficha
const MARCAS = [[/dell/i, 'Dell'], [/lenovo/i, 'Lenovo'], [/hewlett|^hp\b/i, 'HP'], [/positivo/i, 'Positivo'], [/daten/i, 'Daten'], [/multilaser/i, 'Multilaser'],
  [/acer/i, 'Acer'], [/samsung/i, 'Samsung'], [/asus/i, 'ASUS'], [/^lg\b|lg electronics/i, 'LG'], [/microsoft/i, 'Microsoft'], [/itautec/i, 'Itautec'], [/compaq/i, 'Compaq']];
const GENERICO = /^(to be filled|default string|system (product|manufacturer)|not applicable|none|o\.?e\.?m\.?|0+|123456789|chassis serial)/i;
const limpo = v => (v && !GENERICO.test(v) ? v : '');
const marcaDe = f => { f = limpo(f); const m = MARCAS.find(([re]) => re.test(f)); return m ? m[1] : f.replace(/\b(inc|corporation|corp|co|ltd|s\.?a)\b\.?/ig, '').replace(/[.,\s]+$/, '').trim(); };
// GiB do Windows -> GB de etiqueta (238,5 -> 256 GB; 931,5 -> 1 TB)
const PADROES = [16, 32, 64, 120, 128, 160, 240, 250, 256, 320, 480, 500, 512, 960, 1000, 1024, 2000, 2048, 3000, 4000];
function capDisco(gib) {
  if (!gib) return '';
  const gb = gib * 1.073741824;
  const p = PADROES.reduce((a, c) => (Math.abs(c - gb) < Math.abs(a - gb) ? c : a), PADROES[0]);
  const v = Math.abs(p - gb) / p < 0.09 ? p : Math.round(gb);
  return v >= 1000 ? (Math.round(v / (v % 1024 === 0 ? 1024 : 1000) * 10) / 10 + ' TB').replace('.', ',') : v + ' GB';
}
const capMem = gb => (gb ? (gb >= 1 ? Math.round(gb) + ' GB' : Math.round(gb * 1024) + ' MB') : '');
const VIRTUAL = /microsoft basic|remote|virtual|hyper-v|vmware|virtualbox|parsec|citrix|displaylink|mirror|idd/i;
const INTEGRADA = /intel|uhd|iris|hd graphics|radeon\(tm\)? (graphics|vega)|vega \d+ graphics|amd radeon graphics|apu/i;
const DEDICADA = /geforce|gtx|rtx|quadro|radeon (rx|pro|r[579])|firepro|arc a\d/i;
const VIRT_REDE = /virtual|hyper-v|vmware|virtualbox|tap-|vpn|bluetooth|loopback|wan miniport|fortinet|teredo|npcap/i;

function sugestao(d) {
  const f = {};
  const ch = d.chassi || [];
  f.tipo = ch.some(c => CHASSI_NOTE.includes(c)) ? 'notebook' : ch.some(c => CHASSI_AIO.includes(c)) ? 'allinone' : 'desktop';
  f.marca = marcaDe(d.fabricante);
  // Lenovo: o modelo "comercial" fica em ComputerSystemProduct.Version (ex.: ThinkCentre M720q)
  f.modelo = limpo(/lenovo/i.test(d.fabricante) && d.modeloVersao && !/^\d/.test(d.modeloVersao) ? d.modeloVersao : d.modelo);
  f.serie = limpo(d.serie);
  f.nomePc = d.computador.toUpperCase();
  f.usuarioLogin = d.usuario;
  f.processador = d.cpu.replace(/\((R|TM)\)/gi, '').replace(/\bCPU\b|\bProcessor\b|with Radeon.*$|\d+-Core/gi, '').replace(/\s+@\s+/, ' @ ').replace(/\s+/g, ' ').trim();
  f.memorias = d.memoria.filter(m => m.gb).map(m => ({ cap: capMem(m.gb), tipo: SMBIOS_MEM[m.smbios] && SMBIOS_MEM[m.smbios] !== 'ddr' && SMBIOS_MEM[m.smbios] !== 'ddr2' ? SMBIOS_MEM[m.smbios] : '',
    freq: m.mhz ? m.mhz + ' MHz' : '', obs: [m.slot, m.fabricante && !/^(0+|unknown|undefined)$/i.test(m.fabricante) ? m.fabricante : ''].filter(Boolean).join(' · ').slice(0, 60) }));
  f.discos = d.discos.filter(x => x.gb).map(x => ({
    tipo: /nvme/i.test(x.barramento) ? 'ssd_nvme' : /ssd/i.test(x.tipo) || /ssd|nvme/i.test(x.nome) ? (/nvme/i.test(x.nome) ? 'ssd_nvme' : 'ssd_sata') : /hdd/i.test(x.tipo) ? 'hd' : /mmc|emmc/i.test(x.barramento + x.nome) ? 'emmc' : 'outro',
    cap: capDisco(x.gb), modelo: x.nome.slice(0, 60), serie: x.serial.replace(/[._\s]+$/, '').slice(0, 60), obs: x.saude && !/healthy/i.test(x.saude) ? 'saúde: ' + x.saude : '' }));
  f.videos = d.video.filter(v => v.nome && !VIRTUAL.test(v.nome)).map(v => ({
    tipo: DEDICADA.test(v.nome) ? 'dedicada' : INTEGRADA.test(v.nome) ? 'integrada' : 'dedicada',
    modelo: v.nome.replace(/\((R|TM)\)/gi, '').replace(/\s+/g, ' ').trim().slice(0, 80),
    mem: DEDICADA.test(v.nome) && v.ramMb > 256 ? capMem(v.ramMb / 1024) : '' }));
  f.monitores = d.monitores.filter(m => m.modelo || m.serial).map(m => ({ modelo: [marcaMonitor(m.fabricante), m.modelo].filter(Boolean).join(' ').slice(0, 80), serie: limpo(m.serial).slice(0, 60) }));
  const nics = d.rede.filter(r => r.mac && !VIRT_REDE.test(r.descricao + ' ' + r.nome));
  f.redes = nics.map(r => ({ tipo: /usb/i.test(r.descricao) ? 'usb' : /wi-?fi|wireless|wlan|802\.11|centrino/i.test(r.descricao + r.nome + r.midia) ? 'wifi' : 'cabo',
    mac: r.mac.toUpperCase().replace(/-/g, ':'), obs: r.descricao.slice(0, 60) }));
  // IP: o da placa conectada com rede 192.168 (ou a 1ª com IP); DHCP ligado -> automático
  const ipv4 = r => (r.ip.split(/,\s*/).find(x => /^\d+\.\d+\.\d+\.\d+$/.test(x) && !/^169\.254\./.test(x)) || '');
  const ativa = nics.find(r => /^up$/i.test(r.status) && /^192\.168\./.test(ipv4(r))) || nics.find(r => /^up$/i.test(r.status) && ipv4(r)) || nics.find(ipv4);
  if (ativa) { f.ip = ipv4(ativa); f.rede = /enabled|true|ativ/i.test(ativa.dhcp) ? 'dhcp' : /disabled|false/i.test(ativa.dhcp) ? 'fixo' : ''; }
  f.dominio = d.dominio ? (d.noDominio ? d.dominio : 'Grupo de trabalho ' + d.dominio).slice(0, 60) : '';
  f.sistema = d.sistema.replace(/^Microsoft\s+/i, '').replace(/\s+/g, ' ').trim().slice(0, 60) + (d.edicao && /^\d\d[hH]\d$/.test(d.edicao) ? ' ' + d.edicao.toUpperCase() : '');
  if (d.ativacao) {
    const c = d.ativacao.canal;
    f.licencaWin = !d.ativacao.ativado ? 'Não ativado' : /oem/i.test(c) ? 'Ativado (OEM)' : /volume|kms|mak|gvlk/i.test(c) ? 'Ativado (volume/KMS)' : /retail/i.test(c) ? 'Ativado (digital)' : 'Ativado';
  }
  const off = d.programas.find(p => /^Microsoft (365|Office)/i.test(p)) || d.programas[0] || '';
  f.office = off.replace(/\s*-\s*(pt-br|en-us|es-es).*$/i, '').replace(/\s+/g, ' ').slice(0, 60);
  f.antivirus = d.antivirus.find(a => !/defender/i.test(a)) || d.antivirus[0] || '';
  for (const k of Object.keys(f)) if (f[k] === '' || (Array.isArray(f[k]) && !f[k].length)) delete f[k];
  return f;
}
const PNP = { DEL: 'Dell', AOC: 'AOC', LGD: 'LG', GSM: 'LG', SAM: 'Samsung', SEC: 'Samsung', PHL: 'Philips', LEN: 'Lenovo', HWP: 'HP', HPN: 'HP', ACR: 'Acer', AUS: 'ASUS', BNQ: 'BenQ', VSC: 'ViewSonic', ENV: 'Envision', AOU: 'AOC', SNY: 'Sony', TSB: 'Toshiba', CMN: 'Chimei', BOE: 'BOE', AUO: 'AUO', IVM: 'Iiyama', NEC: 'NEC' };
const marcaMonitor = f => (f ? PNP[f.toUpperCase()] || f : '');

module.exports = { scriptPs1, arquivosConsulta, fmtCodigo, ARQS, limparDados, dadosDaColeta, sugestao, capDisco };
