'use strict';
/*
  Módulo "Equipamentos": lista de equipamentos montada a partir das coletas e laudos (agrupados por patrimônio ou
  nome do PC), com "Organizar por". A página de cada equipamento (ficha) fica em equip-ficha.js.
  Depende de comum.js, servidor.js e laudos.js.
*/

// ================================================================== equipamentos
// a mesma regra do servidor (chavePatr em rotas/equipamentos.js): barra e quebras viram espaço. Assim o patrimônio
// "02658/6" de uma coleta ou laudo cai na mesma ficha, e o endereço #equip/... não se parte na barra.
// Patrimônio trocado: a ficha guarda os números antigos (antigos), e EQ_ALIAS leva o número antigo ao atual — coletas e
// laudos antigos e a etiqueta QR já impressa caem na ficha nova. Preenchido sempre que a lista de fichas é lida.
const EQ_ALIAS = new Map();
function registrarAliasEquip(fichas) {
  EQ_ALIAS.clear();
  for (const f of fichas || []) for (const a of f.antigos || []) EQ_ALIAS.set(a, f.patrimonio);
}
function chaveEquip(patr, comp) {
  let p = String(patr || '').replace(/[\r\n\t/\\]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (EQ_ALIAS.has(p)) p = EQ_ALIAS.get(p);
  return p && !/^NAO /i.test(p) ? 'P:' + p : 'C:' + String(comp || '?').trim().toUpperCase();
}
// "Organizar por" da lista de equipamentos (lembrado no aparelho); sem o dado vai para o fim
const EQ_ORDENS = { atividade: 'Última atividade', patrimonio: 'Patrimônio', tipo: 'Tipo / modelo', local: 'Local / setor', pc: 'Nome do PC', ip: 'IP', situacao: 'Situação', atendimento: 'Último atendimento' };
const EQ_ORD = (() => { let o = {}; try { o = JSON.parse(localStorage.getItem('diagEqOrdem') || '{}'); } catch { /* sem armazenamento */ } return { ordem: EQ_ORDENS[o.ordem] ? o.ordem : 'atividade', inv: !!o.inv }; })();
function ordenarEquips(lista) {
  const ipk = ip => /^\d+\.\d+\.\d+\.\d+$/.test(ip || '') ? ip.split('.').map(n => n.padStart(3, '0')).join('.') : null;
  const val = {
    atividade: o => o.ultima || null, patrimonio: o => o.patrimonio || null, pc: o => [...o.computadores][0] || null,
    tipo: o => o.ficha ? tituloFicha(o.ficha).toLowerCase() : null, local: o => o.ficha ? [o.ficha.localNome, o.ficha.setor].filter(Boolean).join(' ').toLowerCase() || null : null,
    // IP: fixos (ou informados) em ordem numérica, depois os automáticos (DHCP), sem IP no fim
    ip: o => { const f = o.ficha; if (!f) return null; const k = ipk(f.ip), d = redeDe(f) === 'dhcp';
      return k ? (d ? '1 ' : '0 ') + k : d ? '1 ~' : null; }, situacao: o => o.ficha ? Object.keys(EQ_SIT).indexOf(o.ficha.situacao) : null,
    atendimento: o => o.ficha && o.ficha.ultimoServico ? o.ficha.ultimoServico.t : null,
  }[EQ_ORD.ordem];
  const recentes = EQ_ORD.ordem === 'atividade' || EQ_ORD.ordem === 'atendimento'; // mais recente primeiro
  return [...lista].sort((a, b) => {
    const x = val(a), y = val(b);
    if (x == null || y == null) return x == null && y == null ? 0 : x == null ? 1 : -1;
    let c = typeof x === 'number' ? x - y : String(x).localeCompare(String(y), 'pt-BR', { numeric: true });
    if (recentes) c = -c; if (EQ_ORD.inv) c = -c;
    return c;
  });
}
async function renderEquip(sel) {
  const el = $('#mod-equip');
  el.innerHTML = '<div class="panel">Carregando...</div>';
  if (!(await needServer(el, { laudos: true }))) return;
  const pegaJson = u => api(u).then(r => r.ok ? r.json() : null).catch(() => null);
  const [, fichas, etqs] = await Promise.all([loadColetasList(), pegaJson('api/equipamentos'),
    typeof podeVer !== 'function' || podeVer('cadastros.etiquetas') ? pegaJson('api/etiquetas-num') : null]);
  registrarAliasEquip(fichas);
  const map = new Map();
  const get = (k, patr, comp) => { if (!map.has(k)) map.set(k, { k, patrimonio: k.startsWith('P:') ? k.slice(2) : '', computadores: new Set(), coletas: [], laudos: [], etiquetas: [], ficha: null }); const o = map.get(k); if (comp) o.computadores.add(comp); return o; };
  for (const f of fichas || []) get('P:' + f.patrimonio, f.patrimonio, f.nomePc).ficha = f;
  for (const c of srv.list || []) get(chaveEquip(c.patrimonio, c.computador), c.patrimonio, c.computador).coletas.push(c);
  for (const l of LD.list) get(chaveEquip(l.patrimonio, l.computador), l.patrimonio, l.computador).laudos.push(l);
  for (const t of (etqs && etqs.tags) || []) if (t.vinculo && t.vinculo.tipo === 'e') get(chaveEquip(t.vinculo.id), t.vinculo.id).etiquetas.push(t);
  const equips = [...map.values()].map(o => {
    const datas = [...o.coletas.map(c => c.recebidoEm), ...o.laudos.map(l => l.atualizadoEm || l.criadoEm), o.ficha && o.ficha.atualizadoEm, ...o.etiquetas.map(t => t.ultimo && t.ultimo.t)].filter(Boolean).sort();
    return { ...o, ultima: datas[datas.length - 1] || '' };
  }).sort((a, b) => b.ultima.localeCompare(a.ultima));

  if (sel) {
    // endereço com o número antigo (link salvo, etiqueta QR antiga): abre a ficha atual e corrige o endereço
    if (/^P:./.test(sel) && EQ_ALIAS.has(sel.slice(2))) { sel = 'P:' + EQ_ALIAS.get(sel.slice(2)); history.replaceState(null, '', '#equip/' + encodeURIComponent(sel)); }
    let o = map.get(sel);
    if (!o && /^P:./.test(sel) && podeFicha()) o = get(sel, sel.slice(2)); // patrimônio novo: abre para preencher a ficha
    if (!o) { el.innerHTML = `<div class="panel"><p>Equipamento não encontrado.</p><a class="btn small ghost" href="#equip">Voltar</a></div>`; return; }
    const linhas = [
      ...o.coletas.map(c => ({ t: c.recebidoEm, tipo: 'Coleta', desc: `${esc(c.computador)} · enviada por ${esc(c.usuario || '—')}${c.anexos ? ` · ${c.anexos} anexo(s)` : ''}`, acao: `<button class="btn small" data-eqcol="${esc(c.id)}">Abrir coleta</button>` })),
      ...o.laudos.map(l => ({ t: l.criadoEm, tipo: `Laudo ${esc(l.numero)}`, desc: `${esc(l.problema || '')} ${l.conclusao ? `<span class="badge ${CONCLUSAO_CLS[l.conclusao] || ''}">${esc(CONCLUSAO_TXT[l.conclusao].split(' –')[0])}</span>` : ''} <span class="badge ${STATUS_CLS[l.status]}">${STATUS_TXT[l.status]}</span>`, acao: `<a class="btn small" href="#laudo/${esc(l.id)}">Abrir laudo</a>` })),
    ];
    // reparos e serviços registrados nas etiquetas numeradas deste patrimônio
    const [ficha, ...dets] = await Promise.all([o.patrimonio ? lerFicha(o.patrimonio) : null, ...o.etiquetas.map(t => pegaJson('api/etiquetas-num/' + t.n))]);
    // com ficha, esses registros entram no painel de atendimentos; sem ficha, na tabela
    const outros = [];
    for (const t of dets.filter(Boolean)) for (const sv of t.servicos.filter(x => x.tipo !== 'vinculo'))
      if (ficha) outros.push({ s: sv, extra: ` <a class="muted" href="#etiqueta/${t.n}">· etiqueta ${fmtNumEtq(t.n)}</a>` });
      else linhas.push({ t: sv.t, tipo: esc(ETQ_SERV_TXT[sv.tipo] || sv.tipo), desc: esc(sv.texto) + (sv.por ? ` <small class="muted">· ${esc(sv.por)}</small>` : ''), acao: `<a class="btn small" href="#etiqueta/${t.n}">Etiqueta ${fmtNumEtq(t.n)}</a>` });
    linhas.sort((a, b) => String(b.t).localeCompare(String(a.t)));
    el.innerHTML = `<div class="panel">
      <div class="head-row"><div><a href="#equip" class="btn small ghost">← Equipamentos</a>
        <h2 style="display:inline-block;margin:0 0 0 10px">${o.patrimonio ? 'Patrimônio ' + esc(o.patrimonio) : esc([...o.computadores][0] || '')}</h2></div>
        <div class="filters" style="margin:0">${o.patrimonio ? `<a class="btn ghost" href="#etiquetas~e:${encodeURIComponent(o.patrimonio)}">${IC('qr')}Etiqueta QR</a>` : ''}<button class="btn" id="eqNovo">Novo laudo para este equipamento</button></div></div>
      <p class="muted">Nomes de computador: ${[...o.computadores].map(esc).join(', ') || '—'}${o.etiquetas.length ? ' · etiqueta(s) ' + o.etiquetas.map(t => `<a href="#etiqueta/${t.n}">${fmtNumEtq(t.n)}</a>`).join(', ') : ''}</p>
      ${o.patrimonio ? '<div id="eqFicha" class="eq-ficha"></div>' : ''}
      ${ficha ? '' : linhas.length ? simpleTable(['Data', 'Registro', 'Descrição', ''], linhas.map(x => [fmt(new Date(x.t)), x.tipo, x.desc, x.acao]), true) : '<p class="muted">Nenhuma coleta, laudo ou reparo registrado ainda.</p>'}
    </div>
    ${ficha ? `<div class="panel" id="eqAtd"></div>${linhas.length ? `<div class="panel"><div class="head-row"><h2>Coletas e laudos</h2></div>${simpleTable(['Data', 'Registro', 'Descrição', ''], linhas.map(x => [fmt(new Date(x.t)), x.tipo, x.desc, x.acao]), true)}</div>` : ''}` : ''}`;
    if (o.patrimonio) blocoFicha($('#eqFicha'), o.patrimonio, { ficha, coletas: o.coletas, aoSalvar: () => renderEquip(sel) });
    if (ficha) blocoAtendimentos($('#eqAtd'), ficha, { outros, aoMudar: () => renderEquip(sel) });
    $('#eqNovo').addEventListener('click', () => {
      const ult = o.coletas.slice().sort((a, b) => b.recebidoEm.localeCompare(a.recebidoEm))[0];
      pendingNovo = { coletaId: ult ? ult.id : '', campos: { patrimonio: o.patrimonio, computador: [...o.computadores][0] || '' } };
      LD.cur = null; location.hash = 'laudo/novo';
    });
    el.querySelectorAll('[data-eqcol]').forEach(b => b.addEventListener('click', () => { location.hash = ''; showModule('coletas'); openFromServer(b.dataset.eqcol, b); }));
    return;
  }
  el.innerHTML = `<div class="panel"><div class="head-row"><h2>Todos os equipamentos</h2>
      <div class="filters" style="margin:0"><input type="search" id="eqQ" placeholder="patrimônio, PC, modelo, série, local">
        <label>Organizar por <select id="eqOrdem">${Object.entries(EQ_ORDENS).map(([v, t]) => `<option value="${v}" ${EQ_ORD.ordem === v ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
        <button type="button" class="btn ghost small" id="eqInv" title="Inverter a ordem">${EQ_ORD.inv ? '↑ invertida' : '↓ normal'}</button>${podeFicha() ? `<button class="btn" id="eqNovoCad">${IC('mais')}Cadastrar equipamento</button>` : ''}</div></div>
      <p class="muted">Equipamentos com ficha, coleta, laudo ou etiqueta. Para cadastrar sem rodar script: escaneie uma etiqueta numerada com o celular e preencha a ficha, ou use <i>Cadastrar equipamento</i>.</p>
      <div id="eqCad" hidden></div><div id="eqTable"></div></div>`;
  if ($('#eqNovoCad')) $('#eqNovoCad').onclick = async () => {
    const box = $('#eqCad'); box.hidden = false; $('#eqNovoCad').hidden = true;
    if (typeof dadosBusca === 'function') await dadosBusca().catch(() => null); // locais para a lista
    box.innerHTML = fichaFormHtml({});
    const f = await ligarFichaForm(box.querySelector('form'), { onCancelar: () => { box.hidden = true; box.innerHTML = ''; $('#eqNovoCad').hidden = false; } });
    location.hash = 'equip/' + encodeURIComponent('P:' + f.patrimonio);
  };
  const draw = q => {
    q = (q || '').trim().toLowerCase();
    const textoEq = o => { const f = o.ficha || {}; return semAcento([o.patrimonio, ...o.computadores, f.marca, f.modelo, f.serie, f.localNome, f.setor, f.responsavel, f.ip, f.nomePc, redeDe(f) === 'dhcp' ? 'dhcp' : '', EQ_TIPOS[f.tipo], ...o.etiquetas.map(t => String(t.n).padStart(6, '0'))].join(' ')); };
    const rows = ordenarEquips(equips.filter(o => !q || textoEq(o).includes(semAcento(q))));
    $('#eqTable').innerHTML = !equips.length ? vazioHtml('monitor', 'Nenhum equipamento ainda', 'Cadastre pelo botão acima ou escaneando uma etiqueta numerada; coletas e laudos também aparecem aqui.') : `<div class="tablewrap"><table class="clickable" data-sem-ordem><thead><tr><th class="nosort">Patrimônio</th><th class="nosort">Equipamento</th><th class="nosort">Local</th><th class="nosort">Computador</th><th class="nosort">Coletas</th><th class="nosort">Laudos</th><th class="nosort">Último laudo</th><th class="nosort">Última atividade</th></tr></thead><tbody>
      ${rows.map(o => { const ul = o.laudos.slice().sort((a, b) => String(b.criadoEm).localeCompare(String(a.criadoEm)))[0];
        const f = o.ficha;
        return `<tr data-eq="${esc(o.k)}"><td><b>${esc(o.patrimonio || '—')}</b>${o.etiquetas.length ? `<br><small class="muted">etq. ${o.etiquetas.map(t => fmtNumEtq(t.n)).join(', ')}</small>` : ''}</td>
        <td>${f ? `${esc(tituloFicha(f))}${f.situacao && f.situacao !== 'uso' ? ` <span class="badge ${EQ_SIT_CLS[f.situacao]}">${EQ_SIT[f.situacao]}</span>` : ''}${f.ultimoServico ? `<br><small class="muted">${esc(ATD_TXT[f.ultimoServico.tipo] || f.ultimoServico.tipo)} em ${dataBr(f.ultimoServico.t)}</small>` : ''}` : '<span class="muted">sem ficha</span>'}</td>
        <td>${f ? esc([f.localNome, f.setor].filter(Boolean).join(' · ')) || '—' : '—'}</td><td>${[...o.computadores].map(esc).join('<br>')}${f && (f.ip || redeDe(f)) ? `${o.computadores.size ? '<br>' : ''}<small class="muted mono">${redeDe(f) === 'dhcp' ? `DHCP${f.ip ? ' · ' + esc(f.ip) : ''}` : esc(f.ip)}</small>` : ''}</td><td>${o.coletas.length}</td><td>${o.laudos.length}</td>
        <td>${ul ? `${esc(ul.numero)} ${ul.conclusao ? `<span class="badge ${CONCLUSAO_CLS[ul.conclusao] || ''}">${esc(CONCLUSAO_TXT[ul.conclusao].split(' –')[0])}</span>` : ''}` : '—'}</td>
        <td class="t">${o.ultima ? fmt(new Date(o.ultima)).slice(0, 10) : '—'}</td></tr>`; }).join('')}
      </tbody></table></div>`;
    $('#eqTable').querySelectorAll('[data-eq]').forEach(tr => tr.addEventListener('click', () => { location.hash = 'equip/' + encodeURIComponent(tr.dataset.eq); }));
  };
  $('#eqQ').addEventListener('input', e => draw(e.target.value));
  const guardar = () => { try { localStorage.setItem('diagEqOrdem', JSON.stringify(EQ_ORD)); } catch { /* sem armazenamento */ } };
  $('#eqOrdem').addEventListener('change', e => { EQ_ORD.ordem = e.target.value; guardar(); draw($('#eqQ').value); });
  $('#eqInv').addEventListener('click', e => { EQ_ORD.inv = !EQ_ORD.inv; e.currentTarget.textContent = EQ_ORD.inv ? '↑ invertida' : '↓ normal'; guardar(); draw($('#eqQ').value); });
  draw('');
}
