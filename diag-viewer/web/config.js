'use strict';
// Configurações do sistema (GET/PUT api/config): intervalos, limites, alertas, mapa e envios, editáveis pela interface.
// O valor salvo aqui passa por cima da variável da stack; "Restaurar" volta à stack (ou ao padrão).
const CFG_GRUPOS = [
  ['impressoras', 'Impressoras: verificação e leitura', 'impressora'],
  ['limites', 'Limites dos alertas e das trocas', 'alerta'],
  ['alertas', 'Envio dos alertas', 'raio'],
  ['intensivo', 'Monitoramento intensivo', 'pulso'],
  ['mapa', 'Mapa e endereços', 'local'],
  ['envios', 'Envios e anexos', 'upload'],
];
const numBr = v => String(v).replace('.', ',');
const valorTxt = (it, v) => it.tipo === 'bool' ? (v ? 'ligado' : 'desligado') : it.tipo === 'lista' ? v.join(', ') : v === '' ? '(vazio)' : (it.tipo === 'num' ? numBr(v) : v) + (it.un ? ' ' + it.un : '');

async function renderConfigSistema(box) {
  box.innerHTML = '<div class="panel"><p class="muted">Carregando as configurações…</p></div>';
  const r = await api('api/config').catch(() => null);
  const j = r && r.ok ? await r.json().catch(() => null) : null;
  if (!j) { box.innerHTML = `<div class="panel"><p class="muted">${r && r.status === 401 ? 'Informe o token de leitura para ver as configurações.' : 'As configurações do sistema precisam de conexão com o servidor.'}</p></div>`; return; }
  desenharConfigSistema(box, j);
}

function campoCfg(it) {
  const id = 'cfg_' + it.k, v = it.valor;
  let campo;
  if (it.tipo === 'bool') campo = `<label class="cfg-bool"><input type="checkbox" id="${id}" ${v ? 'checked' : ''}><span>${esc(it.rotulo)}</span></label>`;
  else {
    const inp = it.tipo === 'hora' ? `<input id="${id}" type="time" value="${esc(v)}">`
      : it.tipo === 'int' || it.tipo === 'num'
      ? `<input id="${id}" type="number" inputmode="decimal" min="${it.min}" max="${it.max}" step="${it.tipo === 'num' ? 'any' : 1}" value="${esc(String(v))}">`
      : `<input id="${id}" type="${it.tipo === 'url' ? 'url' : 'text'}" value="${esc(it.tipo === 'lista' ? v.join(', ') : String(v))}" maxlength="500"${it.tipo === 'url' ? ' class="cfg-url" placeholder="https://…"' : ''}>`;
    campo = `<label class="cfg-rot" for="${id}">${esc(it.rotulo)}</label><div class="cfg-in">${inp}${it.un ? `<span class="cfg-un">${esc(it.un)}</span>` : ''}</div>`;
  }
  const origem = it.origem === 'interface'
    ? `<span class="badge ok">alterado aqui</span> <small class="muted">${it.stack != null ? 'stack' : 'padrão'}: ${esc(valorTxt(it, it.stack != null ? it.stack : it.padrao))}</small> <button type="button" class="linklike" data-cfg-rest="${esc(it.k)}">Restaurar</button>`
    : it.origem === 'stack' ? `<span class="badge">da stack</span> <small class="muted">${esc(it.env)} · padrão: ${esc(valorTxt(it, it.padrao))}</small>`
      : `<small class="muted">padrão${it.env ? ` · também pela stack: ${esc(it.env)}` : ''}</small>`;
  return `<div class="cfg-campo${it.tipo === 'bool' ? ' cfg-campo-bool' : ''}" data-cfg="${esc(it.k)}">${campo}
    ${it.ajuda ? `<small class="cfg-ajuda">${esc(it.ajuda)}</small>` : ''}<div class="cfg-origem">${origem}</div></div>`;
}

function desenharConfigSistema(box, j) {
  const por = g => j.itens.filter(i => i.grupo === g);
  const S = j.sistema;
  box.innerHTML = CFG_GRUPOS.map(([g, t, ic]) => `<div class="panel cfg-grupo" data-grupo="${g}">
      <div class="head-row"><h2>${IC(ic)}${esc(t)}</h2></div>
      <div class="cfg-campos">${por(g).map(campoCfg).join('')}</div>
      <div class="dlg-actions">${g === 'alertas' ? '<button type="button" class="btn ghost" data-cfg-teste>Enviar alerta de teste</button>' : ''}<small class="muted cfg-msg"></small><button type="button" class="btn" data-cfg-salvar>Salvar</button></div>
    </div>`).join('') + `
    <div class="panel"><div class="head-row"><h2>${IC('engrenagem')}Servidor (definido na stack)</h2></div>
      <p class="muted">Estes só mudam nas variáveis de ambiente da stack (Portainer › Stack › Environment variables) e com "Update the stack".</p>
      <dl class="cfg-sistema">
        <dt>Porta</dt><dd>${esc(String(S.porta))}</dd>
        <dt>Pasta de dados</dt><dd class="mono">${esc(S.dados)}</dd>
        <dt>Token de leitura (READ_TOKEN)</dt><dd>${S.leituraProtegida ? '<span class="badge ok">definido</span>' : '<span class="badge warn">sem token: qualquer um na rede lê</span>'}</dd>
        <dt>Envio das coletas (UPLOAD_TOKEN)</dt><dd>${S.envioAtivo ? '<span class="badge ok">ativo</span>' : '<span class="badge">desativado</span>'}</dd>
        <dt>OCR no servidor (OCR_URL)</dt><dd>${S.ocr ? esc(S.ocr) : '<span class="muted">não usado (OCR no navegador)</span>'}</dd>
        <dt>App Android (APP_APK_URL)</dt><dd class="mono">${esc(S.apk)}</dd>
      </dl></div>`;
  if (typeof tornarRecolhivel === 'function') tornarRecolhivel(box, 'config');
  // salvar um grupo: só os campos alterados
  box.querySelectorAll('[data-cfg-salvar]').forEach(b => b.onclick = async () => {
    const painel = b.closest('.cfg-grupo'), msg = painel.querySelector('.cfg-msg'), valores = {};
    for (const it of por(painel.dataset.grupo)) {
      const el = document.getElementById('cfg_' + it.k);
      const v = it.tipo === 'bool' ? el.checked : el.value.trim();
      const atual = it.tipo === 'lista' ? it.valor.join(', ') : String(it.valor);
      if (it.tipo === 'bool' ? v !== it.valor : (it.tipo === 'int' || it.tipo === 'num' ? +String(v).replace(',', '.') !== +it.valor : v !== atual)) valores[it.k] = v;
    }
    if (!Object.keys(valores).length) { msg.textContent = 'Nada mudou.'; return; }
    b.disabled = true; msg.textContent = 'Salvando…';
    const r = await api('api/config', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ valores }) }).catch(() => null);
    const jj = r ? await r.json().catch(() => ({})) : {};
    b.disabled = false;
    if (!r || !r.ok) { msg.textContent = ''; return alert('Não foi possível salvar: ' + (jj.erro || 'sem conexão com o servidor.')); }
    desenharConfigSistema(box, jj);
    const m = box.querySelector(`.cfg-grupo[data-grupo="${painel.dataset.grupo}"] .cfg-msg`);
    if (m) { m.innerHTML = `${IC('check')} Salvo — já está valendo.`; m.classList.add('ok'); }
    aplicarConfigNaTela(jj);
  });
  box.querySelectorAll('[data-cfg-rest]').forEach(b => b.onclick = async () => {
    const it = j.itens.find(x => x.k === b.dataset.cfgRest);
    if (!confirm(`Voltar "${it.rotulo}" para ${it.stack != null ? 'o valor da stack' : 'o padrão'} (${valorTxt(it, it.stack != null ? it.stack : it.padrao)})?`)) return;
    const r = await api('api/config', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ restaurar: [it.k] }) }).catch(() => null);
    const jj = r ? await r.json().catch(() => ({})) : {};
    if (!r || !r.ok) return alert('Não foi possível restaurar: ' + (jj.erro || 'sem conexão com o servidor.'));
    desenharConfigSistema(box, jj); aplicarConfigNaTela(jj);
  });
  const teste = box.querySelector('[data-cfg-teste]');
  if (teste) teste.onclick = async () => {
    teste.disabled = true;
    const r = await api('api/monitor/alerta-teste', { method: 'POST' }).catch(() => null);
    const jj = r ? await r.json().catch(() => ({})) : {};
    teste.disabled = false;
    alert(r && r.ok && jj.enviado !== false ? 'Alerta de teste enviado. Confira no Teams, Chat, Discord ou ntfy.' : 'Não foi enviado: ' + (jj.erro || (jj.status ? 'o webhook respondeu ' + jj.status : 'confira o endereço do webhook e salve antes de testar.')));
  };
}
// limites novos valem já nas telas abertas (sem esperar a próxima leitura)
function aplicarConfigNaTela(j) {
  const v = k => (j.itens.find(i => i.k === k) || {}).valor;
  if (typeof LIMITE_SUP !== 'undefined') { LIMITE_SUP = v('limiteBaixo'); LIMITE_VAZIO = v('limiteVazio'); }
  if (typeof INT !== 'undefined') INT.dados = null;
}
