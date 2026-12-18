'use strict';
/*
  Manutenção de TI › "Varredura de rede": quem responde numa faixa de IPs (e, se pedido, as portas comuns abertas),
  cruzado com o cadastro (SELBs e fichas de equipamento). Só roda quando alguém pede, uma por vez, em faixas da rede
  interna e com no máximo 1024 IPs. A faixa vem de um local (sugestões montadas pelos IPs cadastrados naquele local)
  ou é digitada. Roteadores identificados na varredura são conferidos com a lista dos confiáveis (pelo MAC, ou pelo
  IP quando não se sabe o MAC); a lista fica no painel "Roteadores confiáveis".
  Rota #rede[/id]. API: /api/rede/varredura[/:id] e /api/rede/roteadores[/:id] (rotas/rede.js).
  Depende de comum.js (esc, IC, $), servidor.js (api), acesso.js (podeVer) e modulos.js (needServer).
*/
const RD = { dados: null, timer: null, roteadores: [], filtro: '' };
const rdQuando = iso => iso ? new Date(iso).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'medium' }) : '';
const rdEstado = j => ({ rodando: `<span class="badge warn">${j.fase === 'roteadores' ? 'identificando roteadores' : `rodando ${j.progresso || 0}%`}</span>`, concluida: '<span class="badge ok">concluída</span>',
  cancelada: '<span class="badge">cancelada</span>', erro: '<span class="badge bad">erro</span>' }[j.estado] || esc(j.estado));
const rdJson = async (caminho, op) => { const r = await api(caminho, op).catch(() => null); const j = r ? await r.json().catch(() => null) : null; return { ok: !!(r && r.ok), status: r ? r.status : 0, j }; };
const rdEnviar = (metodo, caminho, corpo) => rdJson(caminho, { method: metodo, headers: { 'Content-Type': 'application/json' }, body: corpo ? JSON.stringify(corpo) : undefined });
// selo de confiança de um roteador (ou de um IP que está na lista dos confiáveis)
function rdConfianca(h) {
  const c = h.confianca;
  if (!c) return '';
  if (c.estado === 'confiavel') return `<span class="badge ok" title="${esc(c.por === 'mac' ? 'Conferido pelo MAC' : 'Conferido só pelo IP: sem o MAC não dá para garantir que é o mesmo equipamento')}${c.aviso ? ' · ' + esc(c.aviso) : ''}">confiável${c.por === 'ip' ? ' (pelo IP)' : ''}: ${esc(c.nome)}</span>${c.aviso ? `<br><small class="muted">${esc(c.aviso)}</small>` : ''}`;
  if (c.estado === 'mac_diferente') return `<span class="badge bad" title="${esc(c.aviso)}">MAC diferente do confiável ${esc(c.nome)}</span><br><small class="muted">${esc(c.aviso)}</small>`;
  return '<span class="badge bad" title="Parece um roteador e não está na lista dos confiáveis">não cadastrado</span>';
}
const rdMacs = h => [...new Set([h.mac, ...((h.snmp && h.snmp.macs) || [])].filter(Boolean))];

async function renderRede(id) {
  clearTimeout(RD.timer);
  const el = $('#mod-rede');
  el.innerHTML = '<div class="panel">Carregando...</div>';
  if (!(await needServer(el))) return;
  const [{ ok, j }, rot] = await Promise.all([rdJson('api/rede/varredura'), rdJson('api/rede/roteadores')]);
  if (!ok || !j) { el.innerHTML = '<div class="panel"><p class="err">Não foi possível carregar (sem conexão com o servidor ou sem permissão).</p></div>'; return; }
  RD.dados = j; RD.roteadores = (rot.ok && rot.j && rot.j.roteadores) || [];
  const altera = podeVer('rede.varredura', 2);
  const locais = j.sugestoes || [];
  let lembrado = {}; try { lembrado = JSON.parse(localStorage.getItem('diagRede') || '{}') || {}; } catch { /* sem armazenamento */ }
  el.innerHTML = `
    <div class="panel">
      <div class="head-row"><h2>${IC('busca')}Varredura de rede</h2></div>
      <p class="muted">Mostra quais IPs respondem numa faixa da rede, o que já está cadastrado em cada um e quais parecem <b>roteadores</b>
        (conferidos com a lista dos confiáveis). <b>Só roda quando alguém pede</b> (o monitoramento automático continua lendo apenas as impressoras),
        uma de cada vez, em faixas da rede interna e com no máximo ${j.maxIps} IPs. Fica registrada na auditoria.</p>
      <p class="muted"><small>${j.nmap && j.nmap.ok ? `Usando nmap ${esc(j.nmap.versao)}${j.nmap.privilegiado ? '' : ' sem privilégio de rede (só conexões TCP; equipamentos que não aceitam conexão podem não aparecer)'}.`
        : 'nmap não está instalado no servidor: usando uma varredura simples (ping e conexão nas portas comuns), mais lenta e sem fabricante da placa de rede.'}</small></p>
      ${altera ? `<div class="rd-form">
        <label>Local <select id="rdLocal"><option value="">— digitar a faixa —</option>${locais.map(l => { const ls = l.locais || [l.local], nome = ls.length > 3 ? ls.slice(0, 3).join(' / ') + ` e mais ${ls.length - 3}` : ls.join(' / ');
          return `<option value="${esc(l.local)}" title="${esc(ls.join(', '))}">${esc(nome)} (${l.faixas.map(esc).join(', ')})</option>`; }).join('')}</select></label>
        <label>Faixa <input id="rdAlvo" class="mono" placeholder="192.168.12.0/24 ou 192.168.12.10-80" maxlength="40" value="${esc(lembrado.alvo || '')}"></label>
        <label>Tipo <select id="rdTipo">
          <option value="rapida">Rápida: quem está ligado</option>
          <option value="portas"${lembrado.tipo === 'portas' ? ' selected' : ''}>Com portas: também o que cada um oferece (impressão, compartilhamento, administração de roteador...)</option></select></label>
        <label title="Para ler o modelo e as placas de rede (MAC) dos roteadores por SNMP. Não fica guardada.">Comunidade SNMP dos roteadores
          <input id="rdCom" type="password" autocomplete="off" placeholder="a padrão das impressoras" maxlength="64"></label>
        <label title="O roteador principal, switch central ou firewall desta rede conhece o MAC de todos os equipamentos dela (tabela ARP). Precisa de SNMP ligado nele, com a comunidade ao lado.">Ler MACs do gateway (SNMP)
          <span class="rd-gw"><input id="rdGw" class="mono" placeholder="ex.: 192.168.13.1" maxlength="15" value="${esc(lembrado.gateway || '')}">
          <button type="button" class="btn ghost small" id="rdGwTestar">Testar</button></span></label>
        <button type="button" class="btn" id="rdIniciar"${j.andamento ? ' disabled' : ''}>${IC('busca')}Iniciar varredura</button>
      </div><p class="muted" id="rdGwRes" hidden></p><p class="err" id="rdErro" hidden></p>` : '<p class="muted">Você pode ver as varreduras, mas não iniciar uma.</p>'}
    </div>
    <div id="rdResultado"></div>
    <div class="panel"><h3 style="margin-top:0">Últimas varreduras</h3>
      ${(j.varreduras || []).length ? `<div class="tablewrap"><table><thead><tr><th>Quando</th><th>Faixa</th><th>Local</th><th>Tipo</th><th>Por</th><th>Resultado</th></tr></thead><tbody>
        ${j.varreduras.map(v => `<tr><td><a href="#rede/${esc(v.id)}">${esc(rdQuando(v.inicio))}</a></td><td class="mono">${esc(v.faixa)}</td><td>${esc(v.local || '')}</td><td>${v.tipo === 'portas' ? 'com portas' : 'rápida'}</td>
          <td>${esc(v.por || '')}</td><td>${rdEstado(v)}${v.encontrados != null && v.estado === 'concluida' ? ` ${v.encontrados} de ${v.n}` : ''}
          ${v.roteadores && (v.roteadores.desconhecidos || v.roteadores.macDiferente) ? ` <span class="badge bad">${v.roteadores.desconhecidos + v.roteadores.macDiferente} roteador(es) a conferir</span>` : ''}</td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">Nenhuma varredura ainda.</p>'}
    </div>
    <div class="panel" id="rdConfiaveis"></div>`;
  desenharConfiaveis();
  if (altera) {
    const sel = $('#rdLocal'), alvo = $('#rdAlvo');
    if (lembrado.local && locais.some(l => l.local === lembrado.local)) sel.value = lembrado.local;
    sel.onchange = () => { const l = locais.find(x => x.local === sel.value); if (l) alvo.value = l.faixas[0]; };
    $('#rdGwTestar').onclick = async () => {
      const box = $('#rdGwRes'), bt = $('#rdGwTestar');
      bt.disabled = true; box.hidden = false; box.className = 'muted'; box.textContent = 'Consultando o gateway por SNMP...';
      const r = await rdEnviar('POST', 'api/rede/snmp-teste', { ip: $('#rdGw').value.trim(), comunidade: $('#rdCom').value });
      bt.disabled = false;
      if (!r.ok || !r.j) { box.className = 'err'; box.textContent = (r.j && r.j.erro) || 'Não foi possível testar.'; return; }
      if (!r.j.ok) { box.className = 'err'; box.textContent = `${r.j.ip}: ${r.j.erro}`; return; }
      box.className = 'ok-txt';
      box.textContent = `${r.j.ip} respondeu: ${r.j.descr || r.j.nome || 'sem descrição'}. ${r.j.arp ? `${r.j.arp} MAC(s) na tabela ARP (ex.: ${r.j.exemplo.join(', ')}).` : 'Mas a tabela ARP veio vazia: o SNMP dele pode estar limitado (view) ou ele não é o gateway desta rede.'}`;
    };
    $('#rdIniciar').onclick = async () => {
      const corpo = { alvo: alvo.value.trim(), tipo: $('#rdTipo').value, local: sel.value, gateway: $('#rdGw').value.trim() };
      try { localStorage.setItem('diagRede', JSON.stringify(corpo)); } catch { /* sem armazenamento */ }
      const r = await rdEnviar('POST', 'api/rede/varredura', { ...corpo, comunidade: $('#rdCom').value });
      if (!r.ok) { const e = $('#rdErro'); e.textContent = (r.j && r.j.erro) || 'Não foi possível iniciar.'; e.hidden = false; return; }
      location.hash = '#rede/' + r.j.id;
    };
  }
  const abrir = id || (j.andamento && j.andamento.id);
  if (abrir) mostrarVarredura(abrir);
}

// painel "Roteadores confiáveis": lista, cadastro manual, editar e remover
function desenharConfiaveis() {
  const box = $('#rdConfiaveis');
  if (!box) return;
  const altera = podeVer('rede.roteadores', 2), lista = RD.roteadores;
  box.innerHTML = `<h3 style="margin-top:0">${IC('escudo')}Roteadores confiáveis</h3>
    <p class="muted">Roteadores conhecidos da rede. Na varredura, cada roteador encontrado é conferido com esta lista: <b>pelo MAC</b>
      (recomendado: o IP pode ser repetido ou trocado) e, quando não se sabe o MAC, pelo IP. Um roteador que não está aqui, ou que responde
      no IP de um confiável com outro MAC, aparece em vermelho.</p>
    <p class="muted"><small>A Central só enxerga o MAC dos equipamentos da mesma rede do servidor, ou os que o próprio roteador informa por SNMP.
      Para os outros, digite o MAC (fica na etiqueta do roteador ou na página de administração dele).</small></p>
    ${lista.length ? `<div class="tablewrap"><table><thead><tr><th>Nome</th><th>MAC</th><th>IP</th><th>Local</th><th>Visto pela última vez</th>${altera ? '<th></th>' : ''}</tr></thead><tbody>
      ${lista.map(t => `<tr data-rt="${esc(t.id)}"><td>${esc(t.nome)}${t.obs ? `<br><small class="muted">${esc(t.obs)}</small>` : ''}</td><td class="mono">${esc(t.mac || '—')}</td><td class="mono">${esc(t.ip || '—')}</td>
        <td>${esc(t.local || '')}</td><td>${t.visto ? `${esc(rdQuando(t.visto.em))}<br><small class="muted mono">${esc(t.visto.ip)}</small>` : '<span class="muted">ainda não</span>'}</td>
        ${altera ? '<td><button type="button" class="btn ghost small" data-rt-editar>Editar</button> <button type="button" class="btn ghost small" data-rt-remover>Remover</button></td>' : ''}</tr>`).join('')}</tbody></table></div>`
      : '<p class="muted">Nenhum roteador cadastrado ainda. Marque os da varredura como confiáveis ou cadastre abaixo.</p>'}
    ${altera ? `<details class="rd-novo"${lista.length ? '' : ' open'}><summary>Cadastrar roteador confiável</summary>
      <div class="rd-form"><label>Nome <input id="rtNome" maxlength="80" placeholder="ex.: MikroTik da Secretaria"></label>
        <label>MAC <input id="rtMac" class="mono" maxlength="17" placeholder="64:D1:54:12:34:56"></label>
        <label>IP <input id="rtIp" class="mono" maxlength="15" placeholder="192.168.12.1"></label>
        <label>Local <input id="rtLocal" maxlength="160"></label>
        <button type="button" class="btn small" id="rtSalvar">${IC('mais')}Cadastrar</button></div><p class="err" id="rtErro" hidden></p></details>` : ''}`;
  if (!altera) return;
  const erro = m => { const e = $('#rtErro'); if (e) { e.textContent = m; e.hidden = !m; } };
  $('#rtSalvar').onclick = async () => {
    const r = await rdEnviar('POST', 'api/rede/roteadores', { nome: $('#rtNome').value, mac: $('#rtMac').value, ip: $('#rtIp').value, local: $('#rtLocal').value });
    if (!r.ok) return erro((r.j && r.j.erro) || 'Não foi possível cadastrar.');
    await recarregarConfiaveis();
  };
  box.querySelectorAll('[data-rt-remover]').forEach(b => b.onclick = async () => {
    const t = lista.find(x => x.id === b.closest('tr').dataset.rt);
    if (!t || !confirm(`Remover "${t.nome}" dos roteadores confiáveis?`)) return;
    await rdEnviar('DELETE', 'api/rede/roteadores/' + t.id);
    await recarregarConfiaveis();
  });
  box.querySelectorAll('[data-rt-editar]').forEach(b => b.onclick = async () => {
    const t = lista.find(x => x.id === b.closest('tr').dataset.rt);
    if (!t) return;
    const nome = prompt('Nome', t.nome); if (nome === null) return;
    const mac = prompt('MAC (vazio = conferir só pelo IP)', t.mac || ''); if (mac === null) return;
    const ip = prompt('IP', t.ip || ''); if (ip === null) return;
    const r = await rdEnviar('PUT', 'api/rede/roteadores/' + t.id, { ...t, nome, mac, ip });
    if (!r.ok) return alert((r.j && r.j.erro) || 'Não foi possível salvar.');
    await recarregarConfiaveis();
  });
}
async function recarregarConfiaveis() {
  const r = await rdJson('api/rede/roteadores');
  RD.roteadores = (r.ok && r.j && r.j.roteadores) || RD.roteadores;
  desenharConfiaveis();
  const m = /^#rede\/([0-9a-f]{10})/.exec(location.hash);
  if (m) mostrarVarredura(m[1]); // os selos de confiança são recalculados pelo servidor
}

async function mostrarVarredura(id) {
  clearTimeout(RD.timer);
  const box = $('#rdResultado');
  if (!box) return;
  const { ok, j } = await rdJson('api/rede/varredura/' + encodeURIComponent(id));
  if (!$('#rdResultado')) return; // saiu da página
  if (!ok || !j) { box.innerHTML = '<div class="panel"><p class="err">Varredura não encontrada.</p></div>'; return; }
  if (j.estado === 'rodando') {
    box.innerHTML = `<div class="panel"><div class="head-row"><h3 style="margin:0">Varrendo ${esc(j.faixa)} (${j.n} IPs)${j.fase === 'roteadores' ? ' · identificando roteadores' : ''}</h3>
      ${podeVer('rede.varredura', 2) ? '<button type="button" class="btn ghost small" id="rdCancelar">Cancelar</button>' : ''}</div>
      <div class="rd-barra"><span style="width:${j.progresso || 0}%"></span></div><p class="muted"><small>${esc(j.metodo)} · iniciada ${esc(rdQuando(j.inicio))}${j.por ? ' por ' + esc(j.por) : ''}</small></p></div>`;
    const c = $('#rdCancelar');
    if (c) c.onclick = async () => { c.disabled = true; await rdJson('api/rede/varredura/' + encodeURIComponent(id), { method: 'DELETE' }); };
    RD.rodando = id;
    RD.timer = setTimeout(() => (location.hash.startsWith('#rede') ? mostrarVarredura(id) : null), 2000);
    const b = $('#rdIniciar'); if (b) b.disabled = true;
    return;
  }
  // acabou de terminar: redesenha a página (lista das últimas e "visto pela última vez" dos confiáveis)
  if (RD.rodando === id) { RD.rodando = null; return renderRede(id); }
  const b = $('#rdIniciar'); if (b) b.disabled = false;
  const hosts = j.hosts || [], confia = podeVer('rede.roteadores', 2);
  const cad = h => (h.cadastro || []).map(c => c.tipo === 'selb'
    ? `<a class="chip" href="#receb/impressoras~${encodeURIComponent(c.id)}">${IC('impressora')}${esc(c.id)}${c.texto ? ' <small>' + esc(c.texto) + '</small>' : ''}</a>`
    : `<a class="chip" href="#equip/${encodeURIComponent(c.id)}">${IC('monitor')}${esc(c.id)}${c.texto ? ' <small>' + esc(c.texto) + '</small>' : ''}</a>`).join(' ');
  const semCad = hosts.filter(h => !(h.cadastro || []).length && !(h.confianca && h.confianca.estado === 'confiavel')).length;
  const rots = hosts.filter(h => h.roteador || h.confianca), alerta = rots.filter(h => h.confianca && h.confianca.estado !== 'confiavel');
  const ident = h => (h.snmp && h.snmp.descr) || (h.onvif && [h.onvif.nome, h.onvif.modelo].filter(Boolean).join(' ')) || (h.web && h.web.resumo) || (h.so && h.so.nome) || (h.upnp && h.upnp.servidor) || '';
  const provavel = h => h.roteador
    ? `<span class="badge">roteador</span>${ident(h) ? `<br><small class="muted">${esc(ident(h).slice(0, 80))}</small>` : ''}
      <br><small class="muted">por: ${esc(h.roteador.motivos.join(' · '))}</small>`
    : esc(h.provavel || '') + (h.sinais && h.sinais.motivos.length ? `<br><small class="muted" title="Precisa de 3 pontos para contar como roteador">sinais fracos (${h.sinais.pontos}): ${esc(h.sinais.motivos.join(' · '))}${h.sinais.menos ? ' · descartado: ' + esc(h.sinais.menos) : ''}</small>` : '')
      + (!h.roteador && ident(h) ? `<br><small class="muted">${esc(ident(h).slice(0, 80))}</small>` : '');
  // diagnóstico: o que respondeu, para entender por que um roteador não foi identificado ou o MAC não apareceu
  const d = j.diag, semMac = hosts.length && !hosts.some(h => rdMacs(h).length);
  const diagHtml = !d || !hosts.length ? '' : `<details class="rd-diag"${!rots.length || semMac ? ' open' : ''}><summary>Diagnóstico desta varredura</summary><ul>
    <li><b>SNMP:</b> ${d.snmpResponderam} de ${d.snmpConsultados} consultados responderam${d.snmpResponderam ? '' : ' — nenhum respondeu com essa comunidade (SNMP desligado nos roteadores, comunidade diferente ou bloqueado pelo firewall). Com SNMP a identificação e o MAC ficam bem mais confiáveis'}.</li>
    <li><b>Página de administração:</b> lida em ${d.web} equipamento(s) (título, servidor e janela de senha).</li>
    ${d.arpServidor ? `<li><b>Tabela ARP do servidor:</b> ${d.arpServidor.lida === 'host'
      ? `${d.arpServidor.macs} MAC(s) desta varredura (a tabela tinha ${d.arpServidor.entradas} entrada(s), ${d.arpServidor.completas} com MAC; cópia de ${d.arpServidor.idadeSeg} s atrás)${d.arpServidor.respondeu ? '' : ' — <b>o serviço arp-host não respondeu ao pedido</b> (parado?); foi usada a última cópia'}`
      : 'não disponível: falta o serviço <span class="mono">arp-host</span> na stack (veja docs/INSTALAR-PORTAINER.txt). Com ele, os MACs da rede do próprio servidor aparecem sem SNMP'}.</li>` : ''}
    ${d.macsNetbios != null ? `<li><b>MAC perguntado ao próprio equipamento</b> (vale para outras redes): ${d.macsNetbios} pelo NetBIOS (PCs Windows), ${d.macsSnmpEquip} pelo SNMP (impressoras, switches...)${d.macsOnvif != null ? `, ${d.macsOnvif} pelo ONVIF (câmeras e gravadores), ${d.macsUpnp} pelo UPnP` : ''}. O que não responde a nenhum desses (SNMP, ONVIF e UPnP desligados) não informa o MAC fora da rede dele.</li>` : ''}
    ${d.gateway ? `<li><b>Gateway ${esc(d.gateway.ip)}:</b> ${d.gateway.entradas ? d.gateway.entradas + ' MAC(s) na tabela ARP dele' : 'não respondeu ao SNMP com essa comunidade (ligue o SNMP de leitura nele e libere o acesso a partir do servidor da Central)'}.</li>` : ''}
    <li><b>MAC:</b> ${d.macsArp} pela rede (ARP)${d.macsSnmp ? `, ${d.macsSnmp} pelo SNMP${d.arpRoteadores.length ? ' (tabela ARP de ' + d.arpRoteadores.map(esc).join(', ') + ')' : ''}` : ''}.
      ${semMac ? 'Nenhum MAC visível: o servidor só enxerga o MAC por ARP dos equipamentos da mesma rede física dele (e, rodando na rede interna do Docker, nem esses). Informe em <b>Ler MACs do gateway</b> o IP do roteador principal, switch central ou firewall desta rede, com SNMP ligado nele: a tabela ARP dele traz o MAC de todos. Ou digite o MAC no cadastro do confiável.' : ''}</li>
    ${j.tipo !== 'portas' ? '<li>Na varredura <b>com portas</b> o nmap também identifica o tipo de equipamento (roteador, ponto de acesso, firewall) quando tem permissão de rede.</li>' : ''}
  </ul></details>`;
  box.innerHTML = `<div class="panel">
    <div class="head-row"><div><h3 style="margin:0">${esc(j.faixa)}${j.local ? ' · ' + esc(j.local) : ''}</h3>
      <p class="muted" style="margin:4px 0 0">${rdEstado(j)} ${hosts.length} de ${j.n} IPs responderam · ${semCad} sem cadastro · ${rots.length} roteador(es) · ${esc(j.metodo)} ·
        ${esc(rdQuando(j.inicio))}${j.por ? ' por ' + esc(j.por) : ''}</p></div>
      ${hosts.length ? `<div class="filters" style="margin:0"><select id="rdFiltro">
          <option value="">Mostrar: todos</option><option value="sem">só sem cadastro</option><option value="rot">só roteadores</option><option value="alerta">roteadores a conferir</option></select>
        <button type="button" class="btn ghost small" id="rdCsv">${IC('download')}Planilha (CSV)</button></div>` : ''}</div>
    ${j.erro ? `<p class="err">${esc(j.erro)}</p>` : ''}
    ${diagHtml}
    ${alerta.length ? `<p class="rd-alerta">${IC('alerta')}<b>${alerta.length} roteador(es) a conferir:</b> ${alerta.map(h => `<span class="mono">${esc(h.ip)}</span>`).join(', ')}.
      Pode ser um roteador ligado sem autorização na rede (ou um confiável trocado). Se for conhecido, marque como confiável.</p>` : ''}
    ${hosts.length ? `<div class="tablewrap"><table id="rdTab"><thead><tr><th>IP</th><th>Provável</th><th>Roteador confiável?</th><th>Nome</th><th>Placa de rede (MAC)</th>${j.tipo === 'portas' ? '<th>Portas abertas</th>' : ''}<th>No cadastro</th></tr></thead><tbody>
      ${hosts.map((h, k) => { const macs = rdMacs(h); return `<tr data-k="${k}" data-sem="${(h.cadastro || []).length || (h.confianca && h.confianca.estado === 'confiavel') ? 0 : 1}" data-rot="${h.roteador || h.confianca ? 1 : 0}" data-alerta="${h.confianca && h.confianca.estado !== 'confiavel' ? 1 : 0}">
        <td class="mono">${esc(h.ip)}</td>
        <td>${provavel(h)}</td>
        <td>${rdConfianca(h)}${confia && h.roteador && (!h.confianca || h.confianca.estado !== 'confiavel') ? ` <button type="button" class="btn ghost small" data-confiar>${IC('check')}Confiar</button>` : ''}</td>
        <td>${esc(h.nome || h.netbios || (h.snmp && h.snmp.nome) || '')}</td>
        <td>${macs.length ? macs.map(m => `<span class="mono">${esc(m)}</span>`).join('<br>') + (h.fabricante ? '<br><small class="muted">' + esc(h.fabricante) + '</small>' : '') + (h.macFonte ? '<br><small class="muted">' + esc(h.macFonte) + '</small>' : !h.mac && macs.length ? '<br><small class="muted">informado pelo SNMP</small>' : '') : ''}${!macs.length && ((h.onvif && h.onvif.uuid) || (h.upnp && h.upnp.uuid)) ? `<small class="muted mono" title="Identificador que o equipamento informou (sem MAC reconhecível)">${h.onvif && h.onvif.uuid ? 'ONVIF: ' + esc(h.onvif.uuid) : ''}${h.onvif && h.onvif.uuid && h.upnp && h.upnp.uuid ? '<br>' : ''}${h.upnp && h.upnp.uuid ? 'UPnP: ' + esc(h.upnp.uuid) : ''}</small>` : ''}</td>
        ${j.tipo === 'portas' ? `<td class="mono">${h.portas.map(p => esc(String(p.porta))).join(', ')}</td>` : ''}
        <td>${cad(h) || '<span class="muted">—</span>'}</td></tr>`; }).join('')}</tbody></table></div>`
      : j.estado === 'concluida' ? '<p class="muted">Nenhum IP respondeu nessa faixa.</p>' : ''}
    ${j.tipo !== 'portas' && hosts.length ? '<p class="muted"><small>Roteadores, "Provável" e o nome ficam mais completos na varredura com portas.</small></p>' : ''}
  </div>`;
  const filtro = $('#rdFiltro');
  if (filtro) {
    const aplicar = () => { RD.filtro = filtro.value; for (const tr of $('#rdTab').tBodies[0].rows) tr.hidden = !!filtro.value && tr.dataset[filtro.value] !== '1'; };
    filtro.value = RD.filtro || ''; filtro.onchange = aplicar; aplicar();
  }
  box.querySelectorAll('[data-confiar]').forEach(bt => bt.onclick = async () => {
    const h = hosts[+bt.closest('tr').dataset.k], macs = rdMacs(h);
    const nome = prompt('Nome do roteador confiável', (h.snmp && h.snmp.nome) || h.nome || h.fabricante || ('Roteador ' + h.ip));
    if (nome === null) return;
    let mac = h.mac || macs[0] || '';
    if (!mac) {
      const m = prompt('A Central não conseguiu o MAC deste roteador (fica na etiqueta dele ou na página de administração).\nDigite o MAC, ou deixe vazio para conferir só pelo IP:', '');
      if (m === null) return; mac = m;
    }
    const r = await rdEnviar('POST', 'api/rede/roteadores', { nome, mac, ip: h.ip, local: j.local || '' });
    if (!r.ok) return alert((r.j && r.j.erro) || 'Não foi possível cadastrar.');
    await recarregarConfiaveis();
  });
  const csv = $('#rdCsv');
  if (csv) csv.onclick = () => {
    const q = v => `"${String(v == null ? '' : v).replace(/"/g, '""')}"`;
    const conf = h => !h.confianca ? '' : h.confianca.estado === 'confiavel' ? 'confiável: ' + h.confianca.nome : h.confianca.estado === 'mac_diferente' ? 'MAC diferente do confiável ' + h.confianca.nome : 'roteador não cadastrado';
    const linhas = [['IP', 'Nome', 'MAC', 'Origem do MAC', 'Fabricante', 'Portas abertas', 'Provável', 'Roteador confiável?', 'No cadastro', 'Identificador ONVIF', 'Escopos ONVIF', 'Identificador UPnP', 'Servidor UPnP'].map(q).join(';'),
      ...hosts.map(h => [h.ip, h.nome || h.netbios || (h.snmp && h.snmp.nome) || '', rdMacs(h).join(' '), h.macFonte || '', h.fabricante, (h.portas || []).map(p => p.porta).join(' '), h.provavel, conf(h),
        (h.cadastro || []).map(c => (c.tipo === 'selb' ? 'SELB ' : 'Patrimônio ') + c.id).join(' / '),
        h.onvif && h.onvif.uuid, h.onvif && h.onvif.escopos, h.upnp && h.upnp.uuid, h.upnp && h.upnp.servidor].map(q).join(';'))];
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['\ufeff' + linhas.join('\r\n')], { type: 'text/csv;charset=utf-8' }));
    a.download = `varredura-${j.faixa.replace(/[^\d.-]+/g, '_')}-${(j.inicio || '').slice(0, 10)}.csv`;
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  };
}
