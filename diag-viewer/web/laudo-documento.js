'use strict';
/*
  Documento do laudo (o que vai para a impressão e para o PDF assinado): blocos por seção, campos extras e anexos.
  Depende de laudos.js.
*/

// ================================================================== documento do laudo
function extrasPaper(M, L, secao) {
  const cs = (M.camposExtras || []).filter(c => c.secao === secao);
  if (!cs.length) return '';
  const val = c => { const v = (L.campos || {})[c.id] || ''; return c.tipo === 'data' ? (v ? dataBR(v) : '—') : (v ? para(subst(v, L)) : '—'); };
  return `<table class="r-kv">${cs.map(c => `<tr><th>${esc(c.rotulo)}</th><td colspan="3">${val(c)}</td></tr>`).join('')}</table>`;
}

function blocosLaudo(M, L) {
  const S = L.snapshot, B = [];
  const on = k => secOn(M, k);
  if (on('identificacao')) B.push({ k: 'identificacao' });
  if (on('solicitacao')) B.push({ k: 'solicitacao' });
  const diag = ['testes', 'coleta', 'achados', 'analise'].filter(k => on(k) &&
    (k === 'testes' ? (L.testes || []).some(t => t.nome && t.resultado) : k === 'coleta' ? !!S : k === 'achados' ? !!(S && S.temSaude) : true));
  const diagExtras = M.camposExtras.some(c => c.secao === 'diagnostico');
  if (on('diagnostico') && (diag.length || diagExtras)) B.push({ k: 'diagnostico', filhos: diag, extras: diagExtras });
  else diag.forEach(k => B.push({ k }));
  const pecas = on('pecas') && (L.pecas || []).some(p => p.item);
  if (on('servicos')) B.push({ k: 'servicos', filhos: pecas ? ['pecas'] : [] });
  else if (pecas) B.push({ k: 'pecas' });
  if (on('conclusao')) B.push({ k: 'conclusao', filhos: on('recomendacoes') && L.recomendacoes ? ['recomendacoes'] : [] });
  else if (on('recomendacoes') && L.recomendacoes) B.push({ k: 'recomendacoes' });
  if (on('observacoes') && L.observacoes) B.push({ k: 'observacoes' });
  if (on('anexos') && LD.anexos.length) B.push({ k: 'anexos' });
  return B;
}

function conteudoBloco(k, M, L) {
  const S = L.snapshot;
  switch (k) {
    case 'identificacao': return `<table class="r-kv">
        <tr><th>Patrimônio</th><td>${esc(L.patrimonio || '—')}</td><th>Nome do computador</th><td>${esc(L.computador || '—')}</td></tr>
        <tr><th>Fabricante / modelo</th><td>${esc(S ? S.fabricanteModelo : '') || '—'}</td><th>Nº de série (BIOS)</th><td>${esc(S ? S.serial : '') || '—'}</td></tr>
        <tr><th>Processador</th><td>${esc(S ? S.cpu : '') || '—'}</td><th>Memória</th><td>${S && S.memoriaGB ? `${S.memoriaGB} GB${S.modulos && S.modulos.length ? ` (${S.modulos.length} módulo${S.modulos.length > 1 ? 's' : ''})` : ''}` : '—'}</td></tr>
        <tr><th>Sistema operacional</th><td colspan="3">${esc(S ? S.sistema : '') || '—'}</td></tr>
        <tr><th>Setor</th><td>${esc(L.setor || '—')}</td><th>Local</th><td>${esc(L.local || '—')}</td></tr>
      </table>${extrasPaper(M, L, 'identificacao')}`;
    case 'solicitacao': return `<table class="r-kv">
        <tr><th>Solicitante</th><td>${esc(L.solicitante || '—')}</td><th>Data de abertura</th><td>${dataBR(L.dataAbertura)}</td></tr>
        ${L.chamado ? `<tr><th>Chamado / OS</th><td colspan="3">${esc(L.chamado)}</td></tr>` : ''}
      </table>${extrasPaper(M, L, 'solicitacao')}
      <p><b>Problema relatado:</b><br>${para(subst(L.problema, L)) || '—'}</p>`;
    case 'testes': {
      const testes = (L.testes || []).filter(t => t.nome && t.resultado);
      return `<table class="r-table"><thead><tr><th>Teste</th><th>Resultado</th><th>Observação</th></tr></thead><tbody>
        ${testes.map(t => `<tr><td>${esc(t.nome)}</td><td>${t.resultado === 'falha' ? `<b class="r-bad">${RESULTADO_TXT[t.resultado]}</b>` : RESULTADO_TXT[t.resultado]}</td><td>${esc(t.obs)}</td></tr>`).join('')}
      </tbody></table>`;
    }
    case 'coleta': {
      const ev = S.eventos || null;
      return `<p class="r-small">${S.tipoColeta === 'diagnostico' ? 'Diagnóstico' : 'Coleta diag-hardware'} de ${esc(S.horaColeta || '—')}${S.coletadoPor ? ', executada por ' + esc(S.coletadoPor) : ''}${S.pacoteSha256 ? ` · SHA-256 do pacote <span class="r-mono">${esc(S.pacoteSha256)}</span>` : ''}.</p>
      ${S.discos && S.discos.length ? `<table class="r-table"><thead><tr><th>Disco</th><th>Tipo</th><th>Capacidade</th><th>Saúde</th><th>Temp.</th><th>Desgaste</th><th>Horas ligado</th></tr></thead><tbody>
        ${S.discos.map(d => `<tr><td>${esc(d.nome)}</td><td>${esc(d.tipo || '—')}</td><td>${d.gb != null ? d.gb + ' GB' : '—'}</td><td>${d.saude ? (/^healthy$/i.test(d.saude) ? 'Saudável' : `<b class="r-bad">${esc(d.saude)}</b>`) : '—'}</td><td>${d.temperatura != null ? d.temperatura + ' °C' : '—'}</td><td>${d.desgastePct != null ? d.desgastePct + '%' : '—'}</td><td>${d.horasLigado != null ? d.horasLigado : '—'}</td></tr>`).join('')}
      </tbody></table>` : ''}
      ${S.volumes && S.volumes.length ? `<p class="r-small">Unidades: ${S.volumes.map(x => `${esc(x.letra)} ${x.livreGB} GB livres de ${x.totalGB} GB (${x.livrePct}%)`).join(' · ')}</p>` : ''}
      ${ev ? `<table class="r-kv">${EVENTOS_SAUDE.filter(([k]) => ev[k] != null).map(([k, l]) => `<tr><th>${esc(l)}</th><td>${ev[k]}</td></tr>`).join('')}</table>
        <p class="r-small">Eventos registrados pelo Windows no período coberto pela coleta.</p>` : ''}
      ${(S.testesAuto || []).length ? `<h4>Testes automáticos${S.profundoEm ? ' – ' + esc(S.profundoEm) : ''}</h4><table class="r-table"><thead><tr><th>Teste</th><th>Resultado</th><th>Detalhes</th></tr></thead><tbody>
        ${S.testesAuto.map(t => `<tr><td>${esc(t.nome)}</td><td>${t.resultado === 'falha' ? '<b class="r-bad">Falha</b>' : t.resultado === 'alerta' ? '<b>Atenção</b>' : 'OK'}</td><td>${esc(t.obs)}</td></tr>`).join('')}
      </tbody></table>` : ''}`;
    }
    case 'achados': return (S.achados || []).length
      ? `<ul class="r-list">${S.achados.map(a => `<li><b>${NIVEL[a.nivel].label}:</b> ${esc(a.texto)}</li>`).join('')}</ul>`
      : '<p class="r-small">Nenhum problema identificado automaticamente nos dados coletados.</p>';
    case 'analise': return `<p>${para(subst(L.diagnostico, L)) || '—'}</p>`;
    case 'servicos': return `<p>${para(subst(L.solucao, L)) || '—'}</p>`;
    case 'pecas': return `<table class="r-table"><thead><tr><th>Peça / item</th><th>Qtd</th><th>Situação</th><th>Observação</th></tr></thead><tbody>
        ${L.pecas.filter(p => p.item).map(p => `<tr><td>${esc(p.item)}</td><td>${esc(p.qtd)}</td><td>${ACAO_TXT[p.acao] || '—'}</td><td>${esc(p.obs)}</td></tr>`).join('')}</tbody></table>`;
    case 'conclusao': return `<div class="r-window r-conc ${CONCLUSAO_CLS[L.conclusao] || ''}">
        <div class="r-window-l">${esc(secTit(M, 'conclusao'))}</div>
        <div class="r-window-v">${esc(CONCLUSAO_TXT[L.conclusao] || '—')}</div>
        ${L.justificativa ? `<div class="r-window-s">${para(subst(L.justificativa, L))}</div>` : ''}
      </div>${extrasPaper(M, L, 'conclusao')}`;
    case 'recomendacoes': return `<p>${para(subst(L.recomendacoes, L))}</p>`;
    case 'observacoes': return `<p class="r-obs">${para(subst(L.observacoes, L))}</p>`;
    case 'anexos': return `<table class="r-table r-hash"><thead><tr><th>Nº</th><th>Descrição</th><th>Arquivo</th><th>Data</th><th>SHA-256</th></tr></thead><tbody>
      ${LD.anexos.map((a, n) => `<tr><td>${n + 1}</td><td>${esc(a.legenda || '—')}</td><td>${esc(a.nome)}<br><span class="r-small">${tamanhoTxt(a.tamanho)}</span></td><td class="r-small">${anexoDataTxt(a)}</td><td class="r-mono">${esc(a.sha256)}</td></tr>`).join('')}
      </tbody></table>`;
  }
  return '';
}

function renderLaudoPaper() {
  const box = $('#ldPaper');
  if (!box || !LD.cur) return;
  const L = LD.cur, M = modeloDe(L), A = L.assinatura || {};
  const marca = L.status === 'rascunho' ? 'RASCUNHO' : L.status === 'cancelado' ? 'CANCELADO' : '';
  const blocos = blocosLaudo(M, L);
  const fechamento = blocos.length ? blocos[blocos.length - 1] : null;
  const corpo = blocos.map((b, i) => {
    const n = i + 1;
    let h = `<h2>${n}. ${esc(secTit(M, b.k))}</h2>`;
    if (b.k === 'diagnostico') {
      h += b.filhos.map((f, j) => `<h3>${n}.${j + 1} ${esc(secTit(M, f))}</h3>${conteudoBloco(f, M, L)}`).join('');
      if (b.extras) h += extrasPaper(M, L, 'diagnostico');
    } else {
      h += conteudoBloco(b.k, M, L);
      if (b.k === 'servicos') h += extrasPaper(M, L, 'servicos');
      for (const f of b.filhos || []) h += `<h3>${esc(secTit(M, f))}</h3>${conteudoBloco(f, M, L)}`;
    }
    const sec = `<section class="${['conclusao', 'observacoes', 'anexos', 'recomendacoes'].includes(b.k) ? 'r-break-avoid' : ''}">${h}</section>`;
    return b === fechamento ? `<div class="r-break-avoid">${sec}` : sec; // o último bloco fica junto da assinatura
  }).join('');
  const assin = [
    { nome: A.responsavel || 'Responsável técnico', cargo: A.cargo || 'Cargo', extra: A.matricula ? 'Matrícula ' + esc(A.matricula) : 'Matrícula' },
    ...(M.assinaturasExtras || []).map(t => ({ nome: '', cargo: t, extra: '' })),
  ];

  box.innerHTML = `<article class="paper ${marca ? 'marca' : ''}" data-marca="${marca}">
    <header class="r-head">
      <div>
        <div class="r-org">${esc(rep.orgao || 'Tecnologia da Informação')}</div>
        <h1>${esc(M.titulo)}</h1>
        ${M.subtitulo ? `<div class="r-sub">${esc(M.subtitulo)}</div>` : ''}
      </div>
      <table class="r-meta">
        <tr><th>${esc(M.rotuloNumero.replace(/\s*nº$/i, '') || 'Nº')} nº</th><td><b>${esc(L.numero || '(não salvo)')}</b>${L.revisao > 1 ? ` · rev. ${L.revisao}` : ''}</td></tr>
        <tr><th>Patrimônio</th><td><b>${esc(L.patrimonio || '—')}</b></td></tr>
        <tr><th>Chamado</th><td>${esc(L.chamado || '—')}</td></tr>
      </table>
    </header>
    ${corpo}
    ${fechamento ? '' : '<div class="r-break-avoid">'}
    ${M.encaminhamento ? `<p class="r-encaminha">${para(subst(M.encaminhamento, L))}</p>` : ''}
    <div class="r-date-line">${esc(A.cidade || '__________________')}, ${A.data ? esc(dataExtenso(A.data)) : '____ / ____ / ________'}</div>
    <div class="r-signs">${assin.map(s => `<div class="r-sign-block">
      <div class="r-sign-name">${esc(s.nome) || '&nbsp;'}</div><div class="r-sign-role">${esc(s.cargo)}</div><div class="r-small">${s.extra || '&nbsp;'}</div></div>`).join('')}</div>
    </div>
    <div class="r-foot r-small">${esc(M.rotuloNumero)} ${esc(L.numero || '(não salvo)')}${L.revisao ? ', revisão ' + L.revisao : ''} · modelo "${esc(M.nome)}" · gerado em ${fmt(new Date())} pela Central diag</div>
    ${secOn(M, 'anexos') && LD.anexos.length ? `<section class="r-anexos"><h2>Reprodução dos anexos</h2>${LD.anexos.map((a, n) => `<figure class="r-anexo">
      <figcaption><b>Anexo ${n + 1}</b>${a.legenda ? ' – ' + esc(a.legenda) : ''}</figcaption>
      ${a.tipo.startsWith('image/') ? `<img src="${esc(a.url)}" alt="Anexo ${n + 1}">` : `<div class="r-pdf">Documento PDF entregue em separado: <b>${esc(a.nome)}</b></div>`}
      <div class="r-small">${esc(a.nome)} · ${tamanhoTxt(a.tamanho)} · ${anexoDataTxt(a)}<br>SHA-256 <span class="r-mono">${esc(a.sha256)}</span></div>
    </figure>`).join('')}</section>` : ''}
  </article>`;
}
