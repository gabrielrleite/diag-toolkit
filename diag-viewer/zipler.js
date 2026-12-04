'use strict';
/*
  Leitura de arquivos .zip (sem dependências), para os downloads personalizados.
  Lê o diretório central; aceita "armazenado" (0) e "deflate" (8). Recusa zip criptografado e zip64, nomes com
  ".." ou caminho absoluto, e pacotes que descompactados passem do limite (proteção contra "zip bomb").
*/
const zlib = require('zlib');

function lerZip(buf, { maxArquivos = 5000, maxTotal = 2 * 1024 ** 3 } = {}) {
  if (!Buffer.isBuffer(buf) || buf.length < 22) throw new Error('não é um arquivo .zip');
  // fim do diretório central: procura de trás para frente (pode haver comentário depois)
  let fim = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) if (buf.readUInt32LE(i) === 0x06054b50) { fim = i; break; }
  if (fim < 0) throw new Error('não é um arquivo .zip (ou está incompleto)');
  const total = buf.readUInt16LE(fim + 10), tamCd = buf.readUInt32LE(fim + 12), iniCd = buf.readUInt32LE(fim + 16);
  if (total === 0xffff || iniCd === 0xffffffff) throw new Error('zip64 não é aceito (pacote grande demais)');
  if (total > maxArquivos) throw new Error(`muitos arquivos no .zip (máximo ${maxArquivos})`);
  if (iniCd + tamCd > buf.length) throw new Error('.zip corrompido');
  const out = [];
  let p = iniCd, soma = 0;
  for (let k = 0; k < total; k++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('.zip corrompido (diretório central)');
    const flags = buf.readUInt16LE(p + 8), metodo = buf.readUInt16LE(p + 10), tamC = buf.readUInt32LE(p + 20), tamU = buf.readUInt32LE(p + 24);
    const nN = buf.readUInt16LE(p + 28), nX = buf.readUInt16LE(p + 30), nC = buf.readUInt16LE(p + 32), off = buf.readUInt32LE(p + 42);
    const nomeBruto = buf.subarray(p + 46, p + 46 + nN);
    // nomes: UTF-8 (bit 11) ou, nos zips do Windows, página de código 850/437 — o comum em pt-BR é latin1 parecido
    const nome = (flags & 0x0800 ? nomeBruto.toString('utf8') : nomeBruto.toString('latin1')).replace(/\\/g, '/');
    p += 46 + nN + nX + nC;
    if (nome.endsWith('/')) continue; // pasta
    if (flags & 0x0001) throw new Error(`"${nome}" está criptografado`);
    const limpo = limparNome(nome);
    if (!limpo) throw new Error(`nome inválido no .zip: "${nome}"`);
    if (buf.readUInt32LE(off) !== 0x04034b50) throw new Error('.zip corrompido (cabeçalho local)');
    const ini = off + 30 + buf.readUInt16LE(off + 26) + buf.readUInt16LE(off + 28);
    const comp = buf.subarray(ini, ini + tamC);
    soma += tamU;
    if (soma > maxTotal) throw new Error('o conteúdo do .zip é grande demais');
    let dados;
    if (metodo === 0) dados = Buffer.from(comp);
    else if (metodo === 8) dados = zlib.inflateRawSync(comp, { maxOutputLength: Math.max(tamU, 1) });
    else throw new Error(`"${nome}" usa um tipo de compactação não suportado (${metodo})`);
    if (dados.length !== tamU) throw new Error(`"${nome}" está corrompido`);
    out.push({ nome: limpo, dados });
  }
  return out;
}
// caminho relativo seguro dentro do pacote ('' = inválido)
function limparNome(nome) {
  const partes = String(nome || '').replace(/\\/g, '/').split('/').filter(x => x && x !== '.');
  if (!partes.length || partes.some(x => x === '..' || /[\x00-\x1f<>:"|?*]/.test(x)) || /^[a-z]:/i.test(nome) || String(nome).startsWith('/')) return '';
  return partes.join('/').slice(0, 300);
}

// ---- trechos editáveis de .bat/.cmd: o conteúdo de um rótulo (":ativador") até o próximo rótulo ou "goto end"
const ROTULO_RE = /^\s*:([A-Za-z0-9_.\-]+)\s*$/;   // ":rotulo" (não "::" comentário)
const FIM_RE = /^\s*goto\s+:?(end|eof)\s*$/i;
function trechosBat(texto) {
  const linhas = String(texto).split(/\r?\n/), out = [];
  for (let i = 0; i < linhas.length; i++) {
    const m = linhas[i].match(ROTULO_RE);
    if (!m) continue;
    let j = i + 1;
    while (j < linhas.length && !ROTULO_RE.test(linhas[j]) && !FIM_RE.test(linhas[j])) j++;
    out.push({ rotulo: m[1], ini: i + 1, fim: j, texto: linhas.slice(i + 1, j).join('\n').replace(/\n+$/, '') });
  }
  return out;
}
// troca o conteúdo de um rótulo; mantém as quebras de linha do arquivo (CRLF no Windows)
function trocarTrecho(texto, rotulo, novo) {
  const crlf = /\r\n/.test(texto), nl = crlf ? '\r\n' : '\n';
  const linhas = String(texto).split(/\r?\n/);
  const t = trechosBat(texto).find(x => x.rotulo.toLowerCase() === String(rotulo).toLowerCase());
  if (!t) return null;
  // mantém as linhas em branco que separavam o trecho do próximo rótulo
  let fimConteudo = t.fim; while (fimConteudo > t.ini && !linhas[fimConteudo - 1].trim()) fimConteudo--;
  const corpo = String(novo).replace(/\r\n?/g, '\n').replace(/\n+$/, '').split('\n');
  return [...linhas.slice(0, t.ini), ...(novo === '' ? [] : corpo), ...linhas.slice(fimConteudo)].join(nl);
}
const ehBat = nome => /\.(bat|cmd)$/i.test(nome);

module.exports = { lerZip, limparNome, trechosBat, trocarTrecho, ehBat };
