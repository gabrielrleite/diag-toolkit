'use strict';
/*
  Aba "Relatório" da coleta: formulário (órgão, processo, responsável...), o documento impresso com as constatações,
  os dados pedidos ao imprimir e os anexos (fotos/PDF, guardados no servidor quando a coleta veio de lá).
  Termina carregando a lista de coletas do servidor (loadServerList, de analise.js).
  Depende de comum.js, servidor.js e analise.js.
*/

// ------------------------------------------------------------------ relatorio
const REP_FIELDS = [
  ['orgao', 'Órgão / setor', 'ex.: Departamento de TI'],
  ['processo', 'Processo / memorando nº', ''],
  ['solicitante', 'Solicitante', ''],
  ['local', 'Local do equipamento', 'sala / setor'],
];
const rep = { orgao: '', processo: '', solicitante: '', responsavel: '', cargo: '', matricula: '', local: '', cidade: '', obs: '' };
try { Object.assign(rep, JSON.parse(localStorage.getItem('diagReport') || '{}')); } catch { /* ok */ }
function saveRep() { try { localStorage.setItem('diagReport', JSON.stringify({ orgao: rep.orgao, responsavel: rep.responsavel, cargo: rep.cargo, matricula: rep.matricula, cidade: rep.cidade })); } catch { /* ok */ } }

const SMBIOS_TXT = { 'Sem violacao': 'Sem violação', 'Tentativa de violacao': 'Tentativa de violação', 'Violacao detectada': 'Violação detectada', 'Nao informado pela BIOS': 'Não informado pela BIOS', 'Outro': 'Outro', 'Desconhecido': 'Desconhecido' };
const smbiosTxt = v => SMBIOS_TXT[v] || v || '—';

function constatacoes() {
  const out = [];
  const gpus = state.windows.filter(w => w.dev.classe === 'Display');
  const outros = state.windows.filter(w => w.dev.classe !== 'Display');
  if (!state.windows.length) {
    out.push('Não há, nos registros de dispositivos do sistema operacional, adaptador de vídeo ou dispositivo PCI com status "não presente".');
  } else {
    out.push(`Dispositivos com status "não presente": ${state.windows.length} (${gpus.length} adaptador(es) de vídeo${outros.length ? `, ${outros.length} outro(s) dispositivo(s) PCI` : ''}).`);
  }
  for (const w of state.windows) {
    if (!w.last) {
      out.push(`<b>${esc(w.dev.nome)}</b>: sem datas de instalação/detecção no registro; intervalo não estimado.`);
      continue;
    }
    let t = `<b>${esc(w.dev.nome)}</b>: intervalo estimado de remoção de <b>${fmt(w.start)}</b> a <b>${w.end ? fmt(w.end) : 'data da coleta'}</b>`;
    if (w.end) t += ` (${dur(w.end - w.start)})`;
    t += w.basis === 'shutdown' ? ', com o equipamento desligado.' : '.';
    if (w.substitutes.length) t += ` Adaptador de vídeo ativo após o intervalo: ${w.substitutes.map(x => esc(x.nome)).join(', ')}.`;
    if (w.crash) t += ` Registrado desligamento não controlado próximo ao intervalo (ID ${w.crash.id}).`;
    out.push(t);
  }
  const ch = state.info['Intrusao no chassis'] || '';
  if (/violacao|tentativa/i.test(ch)) out.push(`Sensor de intrusão do chassi (SMBIOS): <b>${esc(smbiosTxt(ch))}</b>.`);
  const del = state.pnp.filter(p => p.id === 420);
  if (del.length) out.push(`Eventos de exclusão de dispositivo (Kernel-PnP ID 420) no período dos logs: ${del.length}.`);
  const ig = state.integ;
  if (ig && ig.results.length) out.push(ig.bad ? `<b>Integridade:</b> ${ig.bad} de ${ig.results.length} arquivo(s) divergem do hash SHA-256 registrado na coleta.` : `Integridade: os ${ig.ok} arquivos da coleta conferem com os hashes SHA-256 registrados no momento da coleta.`);
  return out;
}

function renderRelatorio() {
  const el = $('#tab-relatorio');
  if (!el || !state.devices) return;
  const i = state.info, ig = state.integ || { results: [], ok: 0, bad: 0 };
  const now = new Date();
  const hasW = state.windows.length > 0;
  const sec = (() => { let n = 0; return () => ++n; })();
  const formHtml = `<div class="panel noprint rep-form">
      <h2>Dados do relatório</h2>
      <div class="rep-grid">${REP_FIELDS.map(([k, l, ph]) => `<label>${l}<input data-rep="${k}" value="${esc(rep[k])}" placeholder="${esc(ph)}"></label>`).join('')}</div>
      <label class="rep-obs">Observações do técnico<textarea data-rep="obs" rows="3" placeholder="ex.: lacre do gabinete rompido; imagens do DVR solicitadas em ...">${esc(rep.obs)}</textarea></label>
      ${anexosFormHtml()}
      <div class="filters" style="margin:10px 0 0"><button class="btn" id="repPrint">Imprimir / salvar PDF</button>
      <small>Responsável, cargo, matrícula, cidade e data são pedidos ao imprimir. No diálogo de impressão, escolha "Salvar como PDF" e ative "Gráficos de plano de fundo".</small></div>
    </div>`;

  const sIdent = sec(), sMet = sec(), sRes = sec(), sDet = hasW ? sec() : 0, sInt = sec(), sAnx = state.anexos.length ? sec() : 0, sLim = sec(), sObs = rep.obs ? sec() : 0;

  const windowsHtml = state.windows.map((w, n) => {
    const d = w.dev;
    const evs = w.last ? state.events.filter(e => e.t >= new Date(w.last.getTime() - 3600000) && e.t <= new Date((w.end || now).getTime() + 3600000) &&
      (e.tipo !== 'pnp' || /PCI\\|DISPLAY/i.test(e.det))).slice(0, 60) : [];
    const inW = e => w.last && e.t >= w.start && (!w.end || e.t <= w.end);
    const criterio = w.basis === 'shutdown'
      ? 'Início: último desligamento (ID 6006/1074) após a última detecção. Fim: primeira inicialização (ID 6005) sem o dispositivo.'
      : 'Início: última detecção do dispositivo (sem desligamento registrado depois dela). Fim: primeira inicialização (ID 6005) sem o dispositivo.';
    return `<div class="r-block">
      <h3>${sDet}.${n + 1} ${esc(d.nome)}</h3>
      <table class="r-kv">
        <tr><th>Classe</th><td>${esc(d.classe)}</td><th>Status</th><td><b class="r-bad">Não presente</b></td></tr>
        <tr><th>InstanceId</th><td colspan="3" class="r-mono">${esc(d.id)}</td></tr>
        <tr><th>Primeira instalação</th><td>${fmt(d.first)}</td><th>Última detecção</th><td>${fmt(w.last)}</td></tr>
        <tr><th>Último desligamento após a detecção</th><td>${w.shut ? `${fmt(w.shut.t)} <span class="r-small">(ID ${w.shut.id})</span>` : '—'}</td><th>Primeira inicialização sem o dispositivo</th><td>${fmt(w.end)}</td></tr>
        <tr><th>Remoção registrada pelo SO</th><td>${d.removal ? fmt(d.removal) : 'não registrada'}</td><th>Adaptador de vídeo ativo após</th><td>${w.substitutes.map(x => esc(x.nome)).join(', ') || '—'}</td></tr>
      </table>
      ${w.last ? `<div class="r-window">
        <div class="r-window-l">Intervalo estimado</div>
        <div class="r-window-v">${fmt(w.start)} &nbsp;→&nbsp; ${w.end ? fmt(w.end) : 'data da coleta'}</div>
        <div class="r-window-s">Duração: ${w.end ? dur(w.end - w.start) : '—'}${state.offsetMin ? ` · Com defasagem de ${state.offsetMin > 0 ? '+' : ''}${state.offsetMin} min: ${fmt(toDvr(w.start))} → ${w.end ? fmt(toDvr(w.end)) : '—'}` : ''}</div>
        <div class="r-window-s">Critério: ${criterio}</div>
      </div>` : '<p>Datas insuficientes no registro para estimar o intervalo.</p>'}
      ${evs.length ? `<h4>Eventos de 1 h antes da última detecção até 1 h após a primeira inicialização sem o dispositivo</h4>
      <table class="r-table"><thead><tr><th>Data/hora (equipamento)</th>${state.offsetMin ? '<th>Data/hora ajustada</th>' : ''}<th>Origem</th><th>ID</th><th>Evento</th><th>Detalhe</th></tr></thead>
      <tbody>${evs.map(e => `<tr class="${inW(e) ? 'r-in' : ''}"><td class="r-dt">${fmt(e.t)}</td>${state.offsetMin ? `<td class="r-dt">${fmt(toDvr(e.t))}</td>` : ''}<td>${TIPOS[e.tipo].label}</td><td class="r-dt">${e.code || '—'}</td><td>${esc(e.titulo.replace(/^PnP \d+ · /, ''))}</td><td class="r-small">${esc(e.det)}</td></tr>`).join('')}</tbody></table>
      <p class="r-small">Linhas destacadas: eventos dentro do intervalo estimado.</p>` : ''}
    </div>`;
  }).join('');

  const origem = state.origin && state.origin.tipo === 'servidor'
    ? `Recebido pelo servidor em ${fmt(new Date(state.origin.meta.recebidoEm))} · id ${esc(state.origin.meta.id)} · origem ${esc(state.origin.meta.ip)}`
    : 'Arquivo aberto localmente';
  const fuso = i['Fuso horario'] ? esc(i['Fuso horario']) : 'não informado';

  const paper = `<article class="paper">
    <header class="r-head">
      <div>
        <div class="r-org">${esc(rep.orgao || 'Tecnologia da Informação')}</div>
        <h1>Relatório Técnico</h1>
        <div class="r-sub">Diagnóstico de hardware: verificação de ausência de componente</div>
      </div>
      <table class="r-meta">
        <tr><th>Processo</th><td>${esc(rep.processo || '—')}</td></tr>
        <tr><th>Emissão</th><td>${fmt(now).slice(0, 10)}</td></tr>
        <tr><th>Patrimônio</th><td><b>${esc(i['Patrimonio'] || '—')}</b></td></tr>
      </table>
    </header>

    <section>
      <h2>${sIdent}. Identificação do equipamento</h2>
      <table class="r-kv">
        <tr><th>Nome do computador</th><td>${esc(i['Computador'] || '—')}</td><th>Patrimônio</th><td>${esc(i['Patrimonio'] || '—')}${i['Origem patrimonio'] ? `<br><span class="r-small">${esc(i['Origem patrimonio'])}</span>` : ''}</td></tr>
        <tr><th>Fabricante / modelo</th><td>${esc(i['Fabricante / Modelo'] || '—')}</td><th>Número de série (BIOS)</th><td>${esc(i['Serial (BIOS)'] || '—')}</td></tr>
        <tr><th>Sistema operacional</th><td>${esc(i['Sistema'] || '—')}</td><th>Instalação do SO</th><td>${esc(i['Instalacao do SO'] || '—')}</td></tr>
        <tr><th>Localização</th><td>${esc(rep.local || '—')}</td><th>Solicitante</th><td>${esc(rep.solicitante || '—')}</td></tr>
        <tr><th>Sensor de intrusão (SMBIOS)</th><td colspan="3">${esc(smbiosTxt(i['Intrusao no chassis']))}</td></tr>
      </table>
    </section>

    <section>
      <h2>${sMet}. Coleta e método</h2>
      <table class="r-kv">
        <tr><th>Data/hora da coleta</th><td>${esc(i['Hora da coleta'] || '—')}</td><th>Executada por</th><td>${esc(i['Coletado por'] || '—')}</td></tr>
        <tr><th>Fuso horário</th><td>${fuso}</td><th>Período coberto pelos logs</th><td>${state.coverage ? `${fmt(state.coverage.from)} a ${fmt(state.coverage.to)}` : '—'}</td></tr>
        <tr><th>Origem do pacote</th><td colspan="3">${origem}</td></tr>
      </table>
      <p>Coleta automatizada em modo somente leitura (script diag-hardware), com cálculo de hash SHA-256 de cada arquivo no momento da coleta. Fontes analisadas:</p>
      <table class="r-table">
        <thead><tr><th>Fonte</th><th>Dados utilizados</th></tr></thead>
        <tbody>
          <tr><td>Registro de dispositivos Plug and Play</td><td>Status de presença e datas de primeira instalação, última detecção e remoção (DEVPKEY_Device_FirstInstallDate, LastArrivalDate, LastRemovalDate)</td></tr>
          <tr><td>Log System</td><td>Inicialização (ID 6005), desligamento (6006, 1074) e desligamento não controlado (6008, 41)</td></tr>
          <tr><td>Log Microsoft-Windows-Kernel-PnP/Configuration</td><td>Configuração, inicialização e exclusão de dispositivos (ID 400, 410, 420, 430)</td></tr>
          <tr><td>Log Security</td><td>Logons interativos, desbloqueio e remotos (ID 4624, tipos 2, 7, 10 e 11)</td></tr>
          <tr><td>SMBIOS / WMI</td><td>Identificação do equipamento e estado do sensor de intrusão do chassi</td></tr>
        </tbody>
      </table>
    </section>

    <section>
      <h2>${sRes}. Resultados</h2>
      <ol class="r-list">${constatacoes().map(c => `<li>${c}</li>`).join('')}</ol>
    </section>

    ${hasW ? `<section><h2>${sDet}. Detalhamento por dispositivo</h2>${windowsHtml}</section>` : ''}

    <section class="r-break-avoid">
      <h2>${sInt}. Integridade da coleta</h2>
      <table class="r-kv">
        <tr><th>Pacote</th><td colspan="3">${state.zip ? `${esc(state.zip.name)} · ${(state.zip.size / 1048576).toFixed(2)} MB` : 'aberto como pasta (sem verificação do pacote)'}</td></tr>
        ${state.zip ? `<tr><th>SHA-256 do pacote</th><td colspan="3" class="r-mono">${state.zip.hash}</td></tr>` : ''}
        ${ig.srvMeta ? `<tr><th>Verificação no recebimento</th><td colspan="3">${ig.srvMeta.sha256 === (state.zip && state.zip.hash) ? 'hash idêntico ao registrado pelo servidor' : '<b class="r-bad">hash diferente do registrado pelo servidor</b>'} em ${fmt(new Date(ig.srvMeta.recebidoEm))}</td></tr>` : ''}
        ${ig.shaTxt ? `<tr><th>Arquivo .sha256.txt</th><td colspan="3">${ig.shaTxt === (state.zip && state.zip.hash) ? 'hash idêntico' : '<b class="r-bad">hash diferente</b>'}</td></tr>` : ''}
        <tr><th>Arquivos internos</th><td colspan="3">${ig.results.length ? (ig.bad ? `<b class="r-bad">${ig.bad} divergente(s)</b> de ${ig.results.length}` : `${ig.ok} de ${ig.results.length} idênticos ao registrado na coleta`) : 'lista de hashes não encontrada'}</td></tr>
      </table>
      ${ig.results.length ? `<table class="r-table r-hash"><thead><tr><th>Arquivo</th><th>Verificação</th><th>SHA-256</th></tr></thead><tbody>
        ${ig.results.map(r => `<tr><td>${esc(r.arq)}</td><td>${r.st === 'ok' ? 'idêntico' : r.st === 'falta' ? '<b class="r-bad">ausente</b>' : '<b class="r-bad">divergente</b>'}</td><td class="r-mono">${esc(r.got || r.exp)}</td></tr>`).join('')}
      </tbody></table>` : ''}
    </section>

    ${state.anexos.length ? `<section class="r-break-avoid">
      <h2>${sAnx}. Anexos</h2>
      <table class="r-table r-hash"><thead><tr><th>Nº</th><th>Descrição</th><th>Arquivo</th><th>Data</th><th>SHA-256</th></tr></thead><tbody>
      ${state.anexos.map((a, n) => `<tr><td>${n + 1}</td><td>${esc(a.legenda || '—')}</td><td>${esc(a.nome)}<br><span class="r-small">${tamanhoTxt(a.tamanho)}</span></td><td class="r-small">${anexoDataTxt(a)}</td><td class="r-mono">${esc(a.sha256)}</td></tr>`).join('')}
      </tbody></table>
      <p class="r-small">Os anexos de imagem estão reproduzidos ao final deste relatório.${state.anexos.some(a => a.tipo === 'application/pdf') ? ' Documentos PDF são entregues em separado; a integridade pode ser conferida pelo SHA-256.' : ''}</p>
    </section>` : ''}

    ${rep.obs ? '' : '<div class="r-break-avoid">'}
    <section class="r-break-avoid">
      <h2>${sLim}. Escopo e limitações do método</h2>
      <ol class="r-list r-small">
        <li><b>Referência de tempo.</b> Os horários são do relógio do equipamento (fuso ${fuso}). A correlação com outras fontes, como CFTV ou controle de acesso, depende da defasagem entre os relógios${state.offsetMin ? `; defasagem aplicada neste relatório: ${state.offsetMin > 0 ? '+' : ''}${state.offsetMin} min` : ''}.</li>
        <li><b>Natureza do intervalo.</b> O intervalo indica quando o dispositivo deixou de ser enumerado pelo sistema operacional. O método não identifica autoria nem motivo da alteração.</li>
        <li><b>Registro de remoção.</b> A data de remoção (LastRemovalDate) nem sempre é gravada quando o componente é retirado com o equipamento desligado; nesses casos o intervalo é delimitado pelos eventos de desligamento e inicialização.</li>
        <li><b>Retenção dos logs.</b> Os logs do Windows têm tamanho máximo e são sobrescritos de forma circular. Eventos anteriores a ${state.coverage ? fmt(state.coverage.from) : 'o período coberto'} não estão disponíveis nesta coleta.</li>
        <li><b>Histórico removido.</b> Reinstalação do sistema, exclusão de dispositivos (ID 420) ou limpeza de drivers eliminam o histórico de dispositivos anteriores.</li>
        <li><b>Componente idêntico.</b> Dispositivos PCI são identificados por fabricante, modelo, subsistema e posição no barramento. A substituição por componente idêntico no mesmo slot não altera o identificador e não é detectável por este método.</li>
        <li><b>Registros de logon.</b> Os eventos 4624 indicam sessões abertas no equipamento e não estabelecem relação com a alteração de hardware.</li>
        <li><b>Conferência complementar.</b> Recomenda-se confrontar os resultados com o cadastro patrimonial e com as ordens de serviço de manutenção do equipamento.</li>
      </ol>
    </section>

    ${rep.obs ? `<div class="r-break-avoid"><section><h2>${sObs}. Observações</h2><p class="r-obs">${esc(rep.obs).replace(/\n/g, '<br>')}</p></section>` : ''}

    <footer class="r-sign">
      <div class="r-sign-line">
        <div class="r-sign-name">${esc(rep.responsavel || 'Responsável técnico')}</div>
        <div class="r-sign-role">${esc(rep.cargo || 'Cargo')}</div>
        <div class="r-small">${rep.matricula ? 'Matrícula ' + esc(rep.matricula) : 'Matrícula'}</div>
      </div>
      <div class="r-sign-date">${esc(rep.cidade || '__________________')}, ${rep.data ? esc(dataExtenso(rep.data)) : '____ / ____ / ________'}</div>
    </footer>
    </div>
    <div class="r-foot r-small">Gerado em ${fmt(now)} pela Central diag <br>SHA-256 do pacote: <span class="r-mono">${state.zip ? state.zip.hash : '—'}</span></div>
    ${state.anexos.length ? `<section class="r-anexos"><h2>Reprodução dos anexos</h2>${state.anexos.map((a, n) => `<figure class="r-anexo">
      <figcaption><b>Anexo ${n + 1}</b>${a.legenda ? ' – ' + esc(a.legenda) : ''}</figcaption>
      ${a.tipo.startsWith('image/') ? `<img src="${esc(a.url)}" alt="Anexo ${n + 1}">` : `<div class="r-pdf">Documento PDF entregue em separado: <b>${esc(a.nome)}</b></div>`}
      <div class="r-small">${esc(a.nome)} · ${tamanhoTxt(a.tamanho)} · ${anexoDataTxt(a)}<br>SHA-256 <span class="r-mono">${esc(a.sha256)}</span></div>
    </figure>`).join('')}</section>` : ''}
  </article>`;

  const active = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.rep : null;
  el.innerHTML = formHtml + paper;
  el.querySelectorAll('[data-rep]').forEach(inp => inp.addEventListener('change', () => {
    rep[inp.dataset.rep] = inp.value; saveRep(); renderRelatorio();
  }));
  if (active) { const a = el.querySelector(`[data-rep="${active}"]`); if (a) a.focus(); }
  $('#repPrint').addEventListener('click', askPrint);
  bindAnexos(el);
}

// ------------------------------------------------------------------ dados de assinatura (pedidos ao imprimir)
function dataExtenso(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('pt-BR', { day: 'numeric', month: 'long', year: 'numeric' });
}

function setPageFooter(texto) {
  let st = document.getElementById('pageFooter');
  if (!st) { st = document.createElement('style'); st.id = 'pageFooter'; document.head.appendChild(st); }
  st.textContent = `@page { @bottom-left { content: "${String(texto).replace(/["\\]/g, '')}"; font: 8pt "Segoe UI", Arial, sans-serif; color: #5d6673; } }`;
}

function askPrint(after) {
  let dlg = $('#printDlg');
  if (!dlg) {
    dlg = document.createElement('dialog');
    dlg.id = 'printDlg';
    dlg.className = 'dlg noprint';
    document.body.appendChild(dlg);
  }
  const hoje = toLocalInput(new Date()).slice(0, 10);
  dlg.innerHTML = `<form id="pf" novalidate>
      <h2>Assinatura do relatório</h2>
      <p class="muted">Estes dados vão no rodapé do relatório impresso.</p>
      <label>Responsável técnico *<input name="responsavel" required autocomplete="name" value="${esc(rep.responsavel)}"></label>
      <div class="dlg-row">
        <label>Cargo *<input name="cargo" required autocomplete="organization-title" value="${esc(rep.cargo)}" placeholder="ex.: Técnico de Informática"></label>
        <label>Matrícula *<input name="matricula" required value="${esc(rep.matricula)}"></label>
      </div>
      <div class="dlg-row">
        <label>Cidade<input name="cidade" value="${esc(rep.cidade)}"></label>
        <label>Data<input type="date" name="data" value="${esc(rep.data || hoje)}"></label>
      </div>
      <p class="err" id="pfErr" hidden>Preencha responsável, cargo e matrícula.</p>
      <div class="dlg-actions">
        <button type="button" class="btn ghost" id="pfCancel">Cancelar</button>
        <button type="submit" class="btn">Imprimir</button>
      </div>
    </form>`;
  const f = $('#pf');
  f.addEventListener('submit', e => {
    e.preventDefault();
    const v = n => f.elements[n].value.trim();
    const falta = ['responsavel', 'cargo', 'matricula'].find(n => !v(n));
    if (falta) {
      $('#pfErr').hidden = false;
      f.elements[falta].focus();
      return;
    }
    rep.responsavel = v('responsavel'); rep.cargo = v('cargo'); rep.matricula = v('matricula');
    rep.cidade = v('cidade'); rep.data = v('data');
    saveRep();
    dlg.close();
    if (typeof after === 'function') after();
    else { setPageFooter('Relatório técnico – diagnóstico de hardware'); renderRelatorio(); }
    setTimeout(async () => { await waitImages(); window.print(); }, 60);
  });
  $('#pfCancel').addEventListener('click', () => dlg.close());
  dlg.showModal();
  const first = [...f.querySelectorAll('input[required]')].find(i => !i.value) || f.querySelector('button[type=submit]');
  first.focus();
}

// ------------------------------------------------------------------ anexos do relatorio
const ANX_OK = /^(image\/(jpeg|png|webp|gif)|application\/pdf)$/;
const isServidor = () => state.origin && state.origin.tipo === 'servidor';
const anxBase = () => `api/coletas/${encodeURIComponent(state.origin.meta.id)}/anexos`;
const anxUrl = aid => `${anxBase()}/${aid}${srv.token ? '?token=' + encodeURIComponent(srv.token) : ''}`;
function tamanhoTxt(b) { return b >= 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB'; }
function anexoDataTxt(a) {
  if (a.capturada) { const d = parseDate(a.capturada); if (d) return 'Foto tirada em ' + fmt(d); }
  if (a.modificado) { const d = new Date(a.modificado); if (!isNaN(d)) return 'Arquivo modificado em ' + fmt(d); }
  return '—';
}

// Data de captura gravada pela câmera (EXIF DateTimeOriginal) em JPEG
function exifDate(u8) {
  try {
    if (u8[0] !== 0xFF || u8[1] !== 0xD8) return null;
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    let p = 2;
    while (p + 10 < u8.length) {
      if (u8[p] !== 0xFF) return null;
      const mk = u8[p + 1], len = dv.getUint16(p + 2);
      if (mk === 0xDA) return null;
      if (mk === 0xE1 && dv.getUint32(p + 4) === 0x45786966) {
        const t = p + 10, le = dv.getUint16(t) === 0x4949;
        const g16 = o => dv.getUint16(t + o, le), g32 = o => dv.getUint32(t + o, le);
        const ifd = off => { const n = g16(off), tags = {}; for (let i = 0; i < n; i++) { const e = off + 2 + i * 12; tags[g16(e)] = { count: g32(e + 4), val: g32(e + 8), pos: e + 8 }; } return tags; };
        const str = tg => { if (!tg) return null; const o = tg.count > 4 ? tg.val : tg.pos; let x = ''; for (let i = 0; i < tg.count - 1; i++) x += String.fromCharCode(u8[t + o + i]); return x; };
        const i0 = ifd(g32(4));
        let d = null;
        if (i0[0x8769]) { const ex = ifd(i0[0x8769].val); d = str(ex[0x9003]) || str(ex[0x9004]); }
        d = d || str(i0[0x0132]);
        const m = d && d.match(/^(\d{4}):(\d{2}):(\d{2}) (\d{2}:\d{2}:\d{2})/);
        return m ? `${m[1]}-${m[2]}-${m[3]} ${m[4]}` : null;
      }
      p += 2 + len;
    }
  } catch { /* sem exif */ }
  return null;
}

async function loadAnexos() {
  state.anexos.forEach(a => { if (a.local) URL.revokeObjectURL(a.url); });
  state.anexos = [];
  if (!isServidor()) return;
  try {
    const r = await api(anxBase());
    if (r.ok) state.anexos = (await r.json()).map(m => ({ ...m, url: anxUrl(m.aid) }));
  } catch { /* sem anexos */ }
}

function anexosFormHtml() {
  const list = state.anexos.map((a, n) => `<div class="anx-item">
      <div class="anx-thumb">${a.tipo.startsWith('image/') ? `<img src="${esc(a.url)}" alt="">` : '<span>PDF</span>'}</div>
      <div class="anx-info">
        <div><b>Anexo ${n + 1}</b> · ${esc(a.nome)} · ${tamanhoTxt(a.tamanho)} · <span class="muted">${anexoDataTxt(a)}</span></div>
        <div class="mono anx-hash">SHA-256 ${esc(a.sha256)}</div>
        <input data-anx="${esc(a.aid)}" value="${esc(a.legenda || '')}" maxlength="300" placeholder="Descrição (ex.: lacre de garantia do gabinete rompido)">
      </div>
      <button class="btn small ghost" data-anxdel="${esc(a.aid)}" title="Remover anexo">Remover</button>
    </div>`).join('');
  return `<div class="rep-anx">
      <div class="head-row"><h3 style="margin:0">Anexos (${state.anexos.length})</h3>
        <label class="btn small">Adicionar fotos / PDF<input id="anxIn" type="file" accept="image/jpeg,image/png,image/webp,image/gif,application/pdf" multiple hidden></label></div>
      <p class="muted" style="margin:0 0 8px">${isServidor() ? 'Os anexos ficam guardados no servidor junto com esta coleta.' : '<b>Coleta aberta localmente:</b> os anexos ficam só nesta página e se perdem ao fechar. Abra a coleta pela lista do servidor para guardá-los.'}</p>
      <p class="err" id="anxMsg" hidden></p>
      <div class="anx-list">${list}</div>
    </div>`;
}

function anxErr(msg) { const e = $('#anxMsg'); if (!e) return; e.textContent = msg; e.hidden = !msg; }

function bindAnexos(el) {
  const inp = el.querySelector('#anxIn');
  if (inp) inp.addEventListener('change', () => { const f = [...inp.files]; inp.value = ''; addAnexos(f); });
  el.querySelectorAll('[data-anx]').forEach(i => i.addEventListener('change', () => setLegenda(i.dataset.anx, i.value)));
  el.querySelectorAll('[data-anxdel]').forEach(b => b.addEventListener('click', () => removeAnexo(b.dataset.anxdel)));
}

async function addAnexos(files) {
  const erros = [];
  for (const f of files) {
    const tipo = (f.type || '').toLowerCase();
    if (!ANX_OK.test(tipo)) { erros.push(`${f.name}: tipo não suportado (use JPG, PNG, WEBP, GIF ou PDF).`); continue; }
    const u8 = new Uint8Array(await f.arrayBuffer());
    const meta = {
      nome: f.name, legenda: '', tipo, tamanho: f.size, sha256: await sha256Hex(u8),
      modificado: new Date(f.lastModified).toISOString(), capturada: tipo === 'image/jpeg' ? exifDate(u8) : null,
    };
    if (isServidor()) {
      try {
        const r = await api(anxBase(), { method: 'POST', body: u8, headers: {
          'Content-Type': tipo, 'X-Nome': encodeURIComponent(f.name), 'X-Sha256': meta.sha256,
          'X-Modificado': meta.modificado, 'X-Capturada': meta.capturada || '' } });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) { erros.push(`${f.name}: ${j.erro || 'falha no envio (' + r.status + ')'}`); continue; }
        state.anexos.push({ ...j, url: anxUrl(j.aid) });
      } catch { erros.push(`${f.name}: sem conexão com o servidor.`); }
    } else {
      state.anexos.push({ ...meta, aid: 'l' + Math.random().toString(36).slice(2, 10), local: true, url: URL.createObjectURL(f) });
    }
  }
  renderRelatorio();
  anxErr(erros.join(' '));
}

async function setLegenda(aid, legenda) {
  const a = state.anexos.find(x => x.aid === aid);
  if (!a) return;
  a.legenda = legenda;
  if (isServidor() && !a.local) {
    const r = await api(`${anxBase()}/${aid}`, { method: 'PUT', body: JSON.stringify({ legenda }), headers: { 'Content-Type': 'application/json' } }).catch(() => null);
    if (!r || !r.ok) { renderRelatorio(); anxErr('Não foi possível salvar a descrição no servidor.'); return; }
  }
  renderRelatorio();
}

async function removeAnexo(aid) {
  const a = state.anexos.find(x => x.aid === aid);
  if (!a || !window.confirm(`Remover o anexo "${a.nome}" do relatório?`)) return;
  if (isServidor() && !a.local) {
    const r = await api(`${anxBase()}/${aid}`, { method: 'DELETE' }).catch(() => null);
    if (!r || !r.ok) { anxErr('Não foi possível remover no servidor.'); return; }
  }
  if (a.local) URL.revokeObjectURL(a.url);
  state.anexos = state.anexos.filter(x => x.aid !== aid);
  renderRelatorio();
}

function waitImages(ms = 8000) {
  const imgs = [...document.querySelectorAll('.paper img')].filter(i => !i.complete);
  if (!imgs.length) return Promise.resolve();
  return Promise.race([
    Promise.all(imgs.map(i => new Promise(res => { i.addEventListener('load', res, { once: true }); i.addEventListener('error', res, { once: true }); }))),
    new Promise(res => setTimeout(res, ms)),
  ]);
}

loadServerList();
