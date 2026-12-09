'use strict';
/*
  Utilitários usados por todas as telas: $(), ícones (IC), cartões e estados vazios, esc(), datas (fmt, parseDate),
  CSV, leitura de .zip (readZip) e SHA-256 (sha256Hex).
  Primeiro script da Central depois de tema.js e tabelas.js: não depende de nenhum outro.
*/

const $ = s => document.querySelector(s);

// ------------------------------------------------------------------ utilitarios
// ícones (icones.svg), cartões de número e estados vazios usados pelas telas
const IC = (nome, cls = 'ic') => `<svg class="${cls}" aria-hidden="true"><use href="icones.svg#i-${nome}"/></svg>`;
// tom: '' (azul), 'ok', 'warn', 'bad', 'violeta'
const statHtml = (v, l, ic, tom = '') => `<div class="stat ${tom}">${ic ? `<span class="stat-ic">${IC(ic)}</span>` : ''}<div class="stat-tx"><div class="v">${v}</div><div class="l">${l}</div></div></div>`;
const vazioHtml = (ic, titulo, texto = '') => `<div class="vazio"><span class="vazio-ic">${IC(ic)}</span><b>${titulo}</b>${texto ? `<span>${texto}</span>` : ''}</div>`;
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = n => String(n).padStart(2, '0');
const fmt = d => d ? `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}` : '—';
const fmtDay = d => d ? `${pad(d.getDate())}/${pad(d.getMonth() + 1)}` : '';
const toDvr = d => d ? new Date(d.getTime() + state.offsetMin * 60000) : null;
const dvrTxt = d => (d && state.offsetMin) ? ` <span class="muted">(DVR ${fmt(toDvr(d))})</span>` : '';
function dur(ms) {
  if (ms == null || ms < 0) return '—';
  if (ms < 60000) return `${Math.round(ms / 1000)} s`;
  if (ms < 3600000) { const m = Math.floor(ms / 60000), sg = Math.round((ms % 60000) / 1000); return sg ? `${m} min ${sg} s` : `${m} min`; }
  const m = Math.round(ms / 60000), d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60), mi = m % 60;
  return [d && `${d} d`, h && `${h} h`, `${mi} min`].filter(Boolean).join(' ');
}
function toLocalInput(d) {
  return d ? `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}` : '';
}

function decodeText(bytes) {
  if (!bytes) return '';
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^﻿/, ''); }
  catch { return new TextDecoder('windows-1252').decode(bytes); }
}

// Datas exportadas pelo Export-Csv seguem a cultura do Windows (pt-BR: dd/MM/yyyy HH:mm:ss)
function parseDate(s) {
  if (!s) return null;
  s = String(s).trim();
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/);
  if (m) return new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0));
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AaPp]\.?\s?[Mm]\.?)?)?/);
  if (m) {
    let a = +m[1], b = +m[2], y = +m[3], h = +(m[4] || 0), mi = +(m[5] || 0), se = +(m[6] || 0), day, mon;
    if (m[7]) {               // en-US: M/d/yyyy h:mm:ss AM
      mon = a; day = b;
      const pm = /p/i.test(m[7]);
      if (pm && h < 12) h += 12;
      if (!pm && h === 12) h = 0;
    } else { day = a; mon = b; }
    if (mon > 12 && day <= 12) [day, mon] = [mon, day];
    const d = new Date(y, mon - 1, day, h, mi, se);
    return y < 1980 ? null : d;
  }
  return null;
}

function parseCSV(text) {
  text = (text || '').replace(/^﻿/, '');
  const rows = [];
  let row = [], f = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; }
      else f += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(f); rows.push(row); row = []; f = '';
    } else f += c;
  }
  if (f !== '' || row.length) { row.push(f); rows.push(row); }
  while (rows.length && /^#TYPE/.test(rows[0][0])) rows.shift();
  const head = rows.shift() || [];
  return rows
    .filter(r => !(r.length === 1 && r[0] === ''))
    .map(r => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ''])));
}

// ------------------------------------------------------------------ zip
async function inflateRaw(raw) {
  if (typeof DecompressionStream === 'undefined')
    throw new Error('Este navegador não descompacta .zip. Use Chrome/Edge/Firefox atualizados ou abra a pasta extraída.');
  const stream = new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function readZip(buf) {
  const dv = new DataView(buf), u8 = new Uint8Array(buf);
  let eocd = -1;
  for (let i = buf.byteLength - 22; i >= Math.max(0, buf.byteLength - 65557); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('O arquivo não é um .zip válido.');
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const out = new Map();
  for (let n = 0; n < count; n++) {
    if (dv.getUint32(p, true) !== 0x02014b50) throw new Error('Diretório do .zip corrompido.');
    const flags = dv.getUint16(p + 8, true);
    const method = dv.getUint16(p + 10, true);
    const csize = dv.getUint32(p + 20, true);
    const nlen = dv.getUint16(p + 28, true), xlen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true);
    const lho = dv.getUint32(p + 42, true);
    const nameBytes = u8.subarray(p + 46, p + 46 + nlen);
    const name = new TextDecoder(flags & 0x800 ? 'utf-8' : 'windows-1252').decode(nameBytes).replace(/\\/g, '/');
    p += 46 + nlen + xlen + clen;
    if (name.endsWith('/')) continue;
    const start = lho + 30 + dv.getUint16(lho + 26, true) + dv.getUint16(lho + 28, true);
    const raw = u8.subarray(start, start + csize);
    if (method === 0) out.set(name, raw.slice());
    else if (method === 8) out.set(name, await inflateRaw(raw));
    else throw new Error(`Compressão não suportada (${method}) em ${name}.`);
  }
  return out;
}

// ------------------------------------------------------------------ sha256
const K256 = new Uint32Array([0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2]);
function sha256js(data) {
  const l = data.length, total = ((l + 9 + 63) >> 6) << 6;
  const buf = new Uint8Array(total);
  buf.set(data); buf[l] = 0x80;
  const dv = new DataView(buf.buffer);
  dv.setUint32(total - 4, (l * 8) >>> 0);
  dv.setUint32(total - 8, Math.floor((l * 8) / 4294967296));
  const H = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const W = new Uint32Array(64);
  for (let o = 0; o < total; o += 64) {
    for (let i = 0; i < 16; i++) W[i] = dv.getUint32(o + i * 4);
    for (let i = 16; i < 64; i++) {
      const x = W[i - 15], y = W[i - 2];
      const s0 = ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3);
      const s1 = ((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10);
      W[i] = (W[i - 16] + s0 + W[i - 7] + s1) | 0;
    }
    let a = H[0], b = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const t1 = (h + S1 + ((e & f) ^ (~e & g)) + K256[i] + W[i]) | 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const t2 = (S0 + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    H[0] += a; H[1] += b; H[2] += c; H[3] += d; H[4] += e; H[5] += f; H[6] += g; H[7] += h;
  }
  return Array.from(H, x => x.toString(16).padStart(8, '0')).join('').toUpperCase();
}
async function sha256Hex(bytes) {
  if (globalThis.crypto && crypto.subtle) {
    try {
      const h = await crypto.subtle.digest('SHA-256', bytes);
      return Array.from(new Uint8Array(h), b => b.toString(16).padStart(2, '0')).join('').toUpperCase();
    } catch { /* cai no js */ }
  }
  return sha256js(bytes);
}
