'use strict';
/*
  Arquivo: o que passa do prazo (histórico de ping e de níveis, quedas, alertas, trocas, estoque, monitoramento
  intensivo, auditoria) não é apagado: vai para DATA_DIR/arquivo/<tipo>/<tipo>-AAAA-MM.jsonl.gz (uma linha JSON por
  registro, compactado). Cada envio é um bloco gzip anexado ao arquivo do mês (gzip aceita blocos emendados), então
  nada é reescrito. A página Auditoria lista e baixa os arquivos (original ou CSV).
*/
const fs = require('fs'), fsp = fs.promises, path = require('path'), zlib = require('zlib');

const TIPOS = {
  auditoria: 'Auditoria (quem fez o quê)',
  ping: 'Online/fora do ar (ping)',
  suprimentos: 'Níveis de tinta/toner',
  quedas: 'Quedas das impressoras',
  alertas: 'Alertas',
  trocas: 'Trocas de tinta/toner',
  estoque: 'Movimentações do estoque',
  intensivo: 'Monitoramento intensivo',
};
const NOME_RE = /^([a-z]+)-(\d{4}-\d{2})\.jsonl\.gz$/;

function criar(DATA, withLock) {
  const RAIZ = path.join(DATA, 'arquivo');
  const caminho = (tipo, mes) => path.join(RAIZ, tipo, `${tipo}-${mes}.jsonl.gz`);
  const mesDe = v => { const s = String(v || ''); return /^\d{4}-\d{2}/.test(s) ? s.slice(0, 7) : new Date().toISOString().slice(0, 7); };

  // anexa linhas (texto JSON, uma por registro) ao arquivo do mês
  async function anexar(tipo, mes, texto) {
    if (!TIPOS[tipo] || !/^\d{4}-\d{2}$/.test(mes) || !texto) return;
    const f = caminho(tipo, mes);
    await withLock('arquivo:' + f, async () => {
      await fsp.mkdir(path.dirname(f), { recursive: true });
      await fsp.appendFile(f, zlib.gzipSync(texto.endsWith('\n') ? texto : texto + '\n'));
    });
  }
  return {
    TIPOS,
    // registros (objetos) agrupados pelo mês da data de cada um (campo dado por "data")
    async itens(tipo, lista, data) {
      const por = new Map();
      for (const x of lista || []) { const m = mesDe(data(x)); por.set(m, (por.get(m) || '') + JSON.stringify(x) + '\n'); }
      for (const [m, t] of por) await anexar(tipo, m, t);
      return (lista || []).length;
    },
    // um arquivo de histórico inteiro (já em linhas JSON) vai para o arquivo do mês e é removido do lugar
    async arquivoInteiro(tipo, mes, origem) {
      const t = await fsp.readFile(origem, 'utf8').catch(() => null);
      if (t == null) return false;
      if (t.trim()) await anexar(tipo, mes, t);
      await fsp.rm(origem, { force: true });
      return true;
    },
    linhasTexto: (tipo, mes, texto) => anexar(tipo, mes, texto),
    async lista() {
      const out = [];
      for (const tipo of Object.keys(TIPOS)) {
        for (const n of await fsp.readdir(path.join(RAIZ, tipo)).catch(() => [])) {
          const m = n.match(NOME_RE);
          if (!m || m[1] !== tipo) continue;
          const st = await fsp.stat(path.join(RAIZ, tipo, n)).catch(() => null);
          if (st) out.push({ tipo, nome: n, mes: m[2], bytes: st.size, alterado: st.mtime.toISOString() });
        }
      }
      return out.sort((a, b) => b.mes.localeCompare(a.mes) || a.tipo.localeCompare(b.tipo));
    },
    // caminho seguro de um arquivo (nome conferido); null se não existir
    async arquivo(tipo, nome) {
      const m = String(nome || '').match(NOME_RE);
      if (!TIPOS[tipo] || !m || m[1] !== tipo) return null;
      const f = path.join(RAIZ, tipo, nome);
      return (await fsp.stat(f).catch(() => null)) ? f : null;
    },
    // registros de um mês (lidos do .gz); [] se não houver
    async registros(tipo, mes) {
      const b = await fsp.readFile(caminho(tipo, mes)).catch(() => null);
      if (!b) return [];
      const out = [];
      for (const l of zlib.gunzipSync(b).toString('utf8').split('\n')) { if (!l) continue; try { out.push(JSON.parse(l)); } catch { /* linha incompleta */ } }
      return out;
    },
  };
}

// CSV (; e BOM, para o Excel em português) a partir de registros JSON: colunas = chaves encontradas
function csvDe(registros) {
  const cols = [];
  for (const r of registros.slice(0, 5000)) for (const k of Object.keys(r)) if (!cols.includes(k)) cols.push(k);
  const cel = v => {
    let x = v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
    if (/^[=+\-@]/.test(x)) x = "'" + x; // não vira fórmula no Excel
    return /[;"\r\n]/.test(x) ? '"' + x.replace(/"/g, '""') + '"' : x;
  };
  return '﻿' + [cols.join(';'), ...registros.map(r => cols.map(c => cel(r[c])).join(';'))].join('\r\n') + '\r\n';
}

module.exports = { criar, csvDe, TIPOS };
