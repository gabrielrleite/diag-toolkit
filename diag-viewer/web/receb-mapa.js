'use strict';
// ================================================================== mapa dos locais e "abrir no GPS"
// Leaflet (web/lib/leaflet, carregado só quando um mapa aparece) com o mapa do OpenStreetMap. A posição de cada
// local vem do endereço (o servidor procura sozinho) ou é marcada à mão / pelo GPS do celular.
const MAPA = { leaflet: null };
const COR_CAT_HEX = { azul: '#2563eb', verde: '#15803d', ambar: '#b45309', vermelho: '#c0262d', violeta: '#7c3aed', rosa: '#be185d', ciano: '#0e7490', cinza: '#475569' };
const FONTE_GEO_TXT = { endereco: 'pelo endereço', manual: 'marcada no mapa', gps: 'pela localização do celular', 'nao-achado': 'endereço não encontrado no mapa' };

function carregarLeaflet() {
  if (window.L && window.L.map) return Promise.resolve(window.L);
  if (!MAPA.leaflet) MAPA.leaflet = new Promise((ok, erro) => {
    const css = document.createElement('link'); css.rel = 'stylesheet'; css.href = 'lib/leaflet/leaflet.css'; document.head.appendChild(css);
    const s = document.createElement('script'); s.src = 'lib/leaflet/leaflet.js';
    s.onload = () => ok(window.L); s.onerror = () => { MAPA.leaflet = null; erro(new Error('mapa indisponível')); };
    document.head.appendChild(s);
  });
  return MAPA.leaflet;
}
// posição do local; sala sem posição própria usa a do principal
function posicaoDoLocal(L) {
  if (!L) return null;
  if (L.lat != null && L.lon != null) return { lat: L.lat, lon: L.lon, herdada: false };
  const P = L.pai && CAD.locais.find(x => x.id === L.pai);
  return P && P.lat != null && P.lon != null ? { lat: P.lat, lon: P.lon, herdada: true } : null;
}
const enderecoCompleto = L => { const P = L && L.pai && CAD.locais.find(x => x.id === L.pai); const e = enderecoTxt(L) || (P ? enderecoTxt(P) : ''); return e.replace(/ · CEP /, ', CEP ').replace(/ · /g, ', '); };
const ehIOSmapa = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const ehAndroidMapa = () => /android/i.test(navigator.userAgent);

// links para apps de mapa/navegação (com a posição quando houver; senão, o endereço)
function linksGps(L) {
  const pos = posicaoDoLocal(L), end = enderecoCompleto(L), q = pos ? `${pos.lat},${pos.lon}` : end, nome = L.nome || '';
  if (!q) return [];
  const e = encodeURIComponent;
  const lista = [];
  if (ehAndroidMapa()) lista.push(['geo', 'App de mapa do celular', pos ? `geo:${pos.lat},${pos.lon}?q=${pos.lat},${pos.lon}(${e(nome)})` : `geo:0,0?q=${e(end)}`]);
  if (ehIOSmapa()) lista.push(['apple', 'Apple Mapas', `https://maps.apple.com/?daddr=${e(q)}&q=${e(nome)}`]);
  lista.push(['google', 'Google Maps', `https://www.google.com/maps/dir/?api=1&destination=${e(q)}`]);
  lista.push(['waze', 'Waze', pos ? `https://waze.com/ul?ll=${pos.lat},${pos.lon}&navigate=yes` : `https://waze.com/ul?q=${e(end)}&navigate=yes`]);
  return lista;
}
// janela "Abrir no GPS": escolhe o app; o link abre fora (no app Android, pelo próprio Android)
function abrirGps(L) {
  const links = linksGps(L);
  if (!links.length) return alert(`"${L.nome}" ainda não tem endereço nem posição no mapa. Edite o local para preencher.`);
  const pos = posicaoDoLocal(L), end = enderecoCompleto(L);
  const d = document.createElement('dialog');
  d.className = 'dlg';
  d.innerHTML = `<form method="dialog"><h2>${IC('local')} ${esc(L.nome)}</h2>
    <p class="muted">${esc(end || 'sem endereço')}${pos ? `<br><small>${pos.lat.toFixed(5)}, ${pos.lon.toFixed(5)}${pos.herdada ? ' (do local principal)' : ''}</small>` : ''}</p>
    <div class="gps-lista">${links.map(([k, t, u]) => `<a class="btn ${k === links[0][0] ? '' : 'ghost'}" href="${esc(u)}" ${u.startsWith('http') ? 'target="_blank" rel="noopener"' : ''} data-gps="${k}">${IC('local')}${esc(t)}</a>`).join('')}</div>
    <div class="dlg-actions"><button type="button" class="btn ghost small" id="gpsCopiar">Copiar endereço</button><button class="btn ghost" value="x">Fechar</button></div></form>`;
  document.body.appendChild(d);
  d.querySelectorAll('[data-gps]').forEach(a => a.addEventListener('click', () => setTimeout(() => d.close(), 300)));
  d.querySelector('#gpsCopiar').onclick = async e => { const t = [L.nome, end, pos ? `${pos.lat},${pos.lon}` : ''].filter(Boolean).join(' — '); try { await navigator.clipboard.writeText(t); e.target.textContent = 'Copiado'; } catch { prompt('Copie:', t); } };
  d.addEventListener('close', () => d.remove());
  d.showModal();
}
// clique em [data-gps-local="nome"] (lista de locais, detalhe da impressora...) abre a janela do GPS
document.addEventListener('click', e => {
  const b = e.target.closest('[data-gps-local]');
  if (!b) return;
  e.preventDefault(); e.stopPropagation();
  const L = localCadastrado(b.dataset.gpsLocal);
  if (L) abrirGps(L); else alert('Local sem cadastro: cadastre o endereço na aba Locais.');
});
const botaoGps = (nome, rot = 'GPS') => `<button type="button" class="btn ghost small gps-btn" data-gps-local="${esc(nome)}" title="Abrir no app de mapa/GPS">${IC('local')}${rot}</button>`;

function marcadorIcone(Lf, cor, n) {
  return Lf.divIcon({ className: 'mapa-pino', html: `<span style="--c:${cor}"><b>${n > 1 ? n : ''}</b></span>`, iconSize: [26, 26], iconAnchor: [13, 26], popupAnchor: [0, -24] });
}
// chave do dia para as imagens do mapa (vão em <img>, sem o login no cabeçalho); pedida uma vez por dia
let CHAVE_MAPA = { k: '', dia: '' };
async function chaveMapa() {
  const dia = new Date().toISOString().slice(0, 10);
  if (CHAVE_MAPA.dia !== dia) {
    const r = await api('api/mapa/chave').catch(() => null), j = r && r.ok ? await r.json().catch(() => null) : null;
    if (j && j.k) CHAVE_MAPA = { k: j.k, dia };
  }
  return CHAVE_MAPA.k;
}
async function camadaRuas(Lf, m) {
  // as imagens vêm deste servidor (que busca no OpenStreetMap e guarda); no app, o Android repassa ao servidor
  const k = await chaveMapa();
  Lf.tileLayer('mapa/ruas/{z}/{x}/{y}.png' + (k ? '?k=' + k : ''), { maxZoom: 19, attribution: '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>' }).addTo(m);
}

// ---------------------------------------------------------------- mapa de todos os locais (aba Locais)
async function painelMapaLocais(box, filtro = () => true) {
  const comPos = CAD.locais.filter(L => (!L.pai || !CAD.locais.some(x => x.id === L.pai)) && filtro(L));
  const pontos = new Map(); // locais na mesma posição (principal e salas) viram um ponto só
  for (const L of CAD.locais.filter(filtro)) {
    const p = posicaoDoLocal(L);
    if (!p) continue;
    const k = p.lat.toFixed(5) + ',' + p.lon.toFixed(5), raiz = L.pai ? CAD.locais.find(x => x.id === L.pai) || L : L;
    const g = pontos.get(k) || { ...p, raiz, locais: [] };
    g.locais.push(L); pontos.set(k, g);
  }
  const sem = comPos.filter(L => !posicaoDoLocal(L));
  box.innerHTML = `<div class="filters" style="margin:0 0 8px"><span class="muted">${pontos.size ? `${comPos.length - sem.length} de ${comPos.length} locais no mapa` : 'Nenhum local com posição ainda.'}</span>
      ${sem.length ? `<button type="button" class="btn ghost small" id="mpBuscar" title="${esc(sem.map(L => L.nome).join(', '))}">${IC('busca')}Localizar ${sem.length} pelo endereço</button>` : ''}</div>
    <div class="mapa-caixa"><div id="mpMapa" class="mapa-locais" role="region" aria-label="Mapa dos locais"></div>${typeof OFF !== 'undefined' && !OFF.online ? '<p class="mapa-aviso">Sem conexão: as ruas do mapa não carregam, mas os pontos e o GPS funcionam.</p>' : ''}</div>`;
  if (box.querySelector('#mpBuscar')) box.querySelector('#mpBuscar').onclick = async e => {
    const b = e.currentTarget; b.disabled = true;
    const r = await api('api/receb-locais/geocodificar', { method: 'POST' }).catch(() => null);
    const j = r ? await r.json().catch(() => ({})) : {};
    if (!r || !r.ok) { b.disabled = false; return alert('Não foi possível buscar: ' + (j.erro || 'servidor indisponível.')); }
    b.textContent = `Buscando ${j.agendados} endereço(s)… (1 por segundo)`;
    setTimeout(() => renderLocais(), Math.min(60000, 1500 * j.agendados + 2500));
  };
  let Lf;
  try { Lf = await carregarLeaflet(); } catch { box.querySelector('#mpMapa').innerHTML = '<p class="muted" style="padding:16px">Mapa indisponível sem conexão (abra uma vez com o servidor no ar).</p>'; return; }
  const m = Lf.map(box.querySelector('#mpMapa'), { scrollWheelZoom: false, tap: true });
  camadaRuas(Lf, m);
  const marcas = [];
  for (const g of pontos.values()) {
    const cat = categoriaDoLocal(g.raiz.nome), cor = cat ? COR_CAT_HEX[cat.cor] || '#3b3fc4' : '#3b3fc4';
    const salas = g.locais.filter(L => L !== g.raiz);
    const mk = Lf.marker([g.lat, g.lon], { icon: marcadorIcone(Lf, cor, g.locais.length), title: g.raiz.nome, keyboard: true }).addTo(m);
    mk.bindPopup(`<div class="mapa-pop"><b>${esc(g.raiz.nome)}</b>${cat ? ` ${catBadge(cat)}` : ''}<br><small>${esc(enderecoCompleto(g.raiz) || 'sem endereço')}</small>
      ${salas.length ? `<br><small class="muted">${salas.length} sala(s): ${esc(salas.slice(0, 6).map(x => x.nome).join(', '))}${salas.length > 6 ? '…' : ''}</small>` : ''}
      <div class="mapa-pop-acoes">${botaoGps(g.raiz.nome, 'Abrir no GPS')}<a class="btn ghost small" href="#receb/locais~${esc(g.raiz.id)}">Editar</a></div></div>`);
    marcas.push([g.lat, g.lon]);
  }
  if (marcas.length) m.fitBounds(marcas, { padding: [30, 30], maxZoom: 16 }); else m.setView([-14.5, -51], 4); // Brasil
  setTimeout(() => m.invalidateSize(), 200);
}

// ---------------------------------------------------------------- prévia no formulário do local
async function previaMapaLocal(box, L) {
  const desenhar = async () => {
    const pos = posicaoDoLocal(L), P = L.pai && CAD.locais.find(x => x.id === L.pai);
    const fonte = L.lat != null ? FONTE_GEO_TXT[L.geoFonte] || '' : L.geoFonte === 'nao-achado' ? FONTE_GEO_TXT['nao-achado'] : pos && pos.herdada ? `do local principal (${P.nome})` : 'sem posição';
    box.innerHTML = `<div class="head-row" style="margin:0 0 6px"><span class="lbl">Posição no mapa</span><small class="muted">${esc(fonte)}${pos ? ` · ${pos.lat.toFixed(5)}, ${pos.lon.toFixed(5)}` : ''}</small></div>
      <div class="mapa-caixa"><div class="mapa-local" id="mlMapa"></div></div>
      <p class="muted"><small>${pos ? 'Arraste o marcador para ajustar.' : 'Toque no mapa para marcar a posição, ou busque pelo endereço.'}</small></p>
      <div class="filters" style="margin:0"><button type="button" class="btn ghost small" id="mlBuscar">${IC('busca')}Buscar pelo endereço</button>
        <button type="button" class="btn ghost small" id="mlGps" ${window.isSecureContext && navigator.geolocation ? '' : 'hidden'}>${IC('local')}Usar minha localização</button>
        ${botaoGps(L.nome, 'Abrir no GPS')}
        ${L.lat != null ? '<button type="button" class="btn ghost small perigo" id="mlLimpar">Tirar posição</button>' : ''}</div>`;
    const gravar = async corpo => {
      const r = await api(`api/receb-locais/${L.id}/posicao`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo) }).catch(() => null);
      const j = r ? await r.json().catch(() => ({})) : {};
      if (!r || !r.ok) { alert(j.erro || 'Não foi possível gravar a posição (sem conexão?).'); return; }
      const { completados, achadoPartes, ...dadosLocal } = j;
      Object.assign(L, dadosLocal); const c = CAD.locais.find(x => x.id === L.id); if (c) Object.assign(c, dadosLocal);
      // o mapa achou o endereço: completa no formulário os campos vazios (o servidor já gravou esses mesmos)
      const feitos = typeof preencherEndereco === 'function' ? preencherEndereco(achadoPartes) : [];
      desenhar();
      if (feitos.length) { const n = document.createElement('p'); n.className = 'lf-geo-msg'; n.innerHTML = `${IC('check')} Endereço completado pelo mapa: <b>${esc(feitos.join(', '))}</b>. Confira os campos acima.`; box.prepend(n); }
    };
    box.gravarPosicao = gravar; // usado pela busca pelo nome do local (formulário)
    box.querySelector('#mlBuscar').onclick = e => { e.currentTarget.disabled = true; e.currentTarget.textContent = 'Buscando…'; gravar({ buscar: true }); };
    box.querySelector('#mlGps').onclick = e => {
      const b = e.currentTarget; b.disabled = true; b.textContent = 'Localizando…';
      navigator.geolocation.getCurrentPosition(p => gravar({ lat: p.coords.latitude, lon: p.coords.longitude, fonte: 'gps' }),
        err => { b.disabled = false; b.textContent = 'Usar minha localização'; alert('Não foi possível pegar a localização: ' + (err.code === 1 ? 'permissão negada' : err.message)); },
        { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 });
    };
    if (box.querySelector('#mlLimpar')) box.querySelector('#mlLimpar').onclick = () => { if (confirm('Tirar a posição deste local do mapa?')) gravar({ limpar: true }); };
    let Lf;
    try { Lf = await carregarLeaflet(); } catch { box.querySelector('#mlMapa').innerHTML = '<p class="muted" style="padding:12px">Mapa indisponível sem conexão.</p>'; return; }
    const m = Lf.map(box.querySelector('#mlMapa'), { scrollWheelZoom: false });
    camadaRuas(Lf, m);
    const cat = categoriaDoLocal(L.nome), cor = cat ? COR_CAT_HEX[cat.cor] || '#3b3fc4' : '#3b3fc4';
    if (pos) {
      m.setView([pos.lat, pos.lon], 17);
      const mk = Lf.marker([pos.lat, pos.lon], { icon: marcadorIcone(Lf, cor, 1), draggable: true, title: 'Arraste para ajustar' }).addTo(m);
      mk.on('dragend', () => { const p = mk.getLatLng(); gravar({ lat: p.lat, lon: p.lng, fonte: 'manual' }); });
    } else {
      // sem posição: mostra a cidade do endereço padrão, se já foi achada em outro local; senão, o Brasil
      const vizinho = CAD.padroes && CAD.padroes.cidade && CAD.locais.find(x => x.lat != null && nrm(x.cidade || '') === nrm(CAD.padroes.cidade));
      if (vizinho) m.setView([vizinho.lat, vizinho.lon], 13); else m.setView([-14.5, -51], 4);
      m.on('click', ev => { if (confirm('Marcar a posição do local aqui?')) gravar({ lat: ev.latlng.lat, lon: ev.latlng.lng, fonte: 'manual' }); });
    }
    setTimeout(() => m.invalidateSize(), 200);
  };
  desenhar();
}
