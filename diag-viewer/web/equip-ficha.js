/* =====================================================================
  Ficha do equipamento (cadastro manual, sem rodar script no PC) e atendimentos
  Preenchida pelo celular, normalmente escaneando a etiqueta numerada. A ficha tem identificação, local e usuário,
  hardware, rede, software e aquisição/garantia, com foto. Cada atendimento registra o que foi feito (ou que foi
  "apenas cadastro"), serviços marcados, peças, resultado e nº do chamado; as alterações da ficha entram sozinhas.
===================================================================== */
const EQ_TIPOS = { desktop: 'Desktop', notebook: 'Notebook', allinone: 'All-in-one', monitor: 'Monitor', impressora: 'Impressora/scanner', nobreak: 'Nobreak',
  estabilizador: 'Estabilizador', rede: 'Rede (switch, roteador, AP)', projetor: 'Projetor', tablet: 'Tablet/celular', outro: 'Outro' };
const EQ_SIT = { uso: 'Em uso', reserva: 'Reserva', manutencao: 'Em manutenção', baixa: 'Baixado' };
const EQ_SIT_CLS = { uso: 'ok', reserva: '', manutencao: 'warn', baixa: 'err' };
const EQ_COMPUTADOR = ['desktop', 'notebook', 'allinone'];
// campos da ficha por seção: [chave, rótulo, opções] — pc: só para computadores; max: igual ao servidor
const EQ_GRUPOS = [
  { id: 'ident', t: 'Identificação', aberto: true, campos: [['marca', 'Marca', { list: 'eqfMarcas', ph: 'ex.: Dell, Lenovo, Positivo', max: 60 }], ['modelo', 'Modelo', { ph: 'ex.: OptiPlex 3080', max: 80 }],
    ['serie', 'Nº de série / service tag', { max: 60 }], ['nomePc', 'Nome do PC', { pc: 1, ph: 'ex.: ESC-SEC-01', max: 40 }]] },
  { id: 'local', t: 'Local e usuário', aberto: true, campos: [['localNome', 'Local', { list: 'eqfLocais', ph: 'escola, unidade...', max: 160 }], ['setor', 'Setor / sala', { ph: 'ex.: Secretaria', max: 80 }],
    ['responsavel', 'Responsável', { max: 80 }], ['ramal', 'Ramal / contato', { max: 40 }], ['usuarioLogin', 'Usuário (login)', { pc: 1, max: 60 }]] },
  { id: 'hw', t: 'Hardware', campos: [['processador', 'Processador', { ph: 'ex.: i5-10400', max: 80, pc: 1 }], ['perifericos', 'Periféricos / acessórios', { ph: 'teclado, mouse, webcam, carregador...', max: 200 }],
    ['memorias', 'Memória', { lista: 1, pc: 1 }], ['discos', 'Armazenamento', { lista: 1, pc: 1 }], ['videos', 'Placa de vídeo', { lista: 1, pc: 1 }], ['monitores', 'Monitores', { lista: 1, pc: 1 }]] },
  { id: 'rede', t: 'Rede', campos: [['rede', 'Tipo de IP', { opts: 'EQ_REDE' }], ['ip', 'IP', { ph: 'ex.: 192.168.59.25', max: 45 }], 
    ['ponto', 'Ponto de rede / porta do switch', { max: 40 }], ['dominio', 'Domínio / grupo de trabalho', { max: 60, pc: 1 }], ['redes', 'Placas de rede', { lista: 1 }]] },
  { id: 'sw', t: 'Software', pc: 1, campos: [['sistema', 'Sistema', { list: 'eqfSistemas', ph: 'ex.: Windows 11 Pro', max: 60 }], ['licencaWin', 'Licença do Windows', { list: 'eqfLicencas', max: 60 }],
    ['office', 'Office', { list: 'eqfOffice', max: 60 }], ['antivirus', 'Antivírus', { max: 60 }], ['programas', 'Outros programas', { area: 1, ph: 'sistemas da escola, leitores, navegadores...', max: 500 }]] },
  { id: 'aq', t: 'Aquisição e garantia', campos: [['aquisicao', 'Data de aquisição', { date: 1 }], ['fornecedor', 'Fornecedor', { max: 120 }], ['notaFiscal', 'Nota fiscal', { max: 40 }],
    ['garantia', 'Garantia até', { date: 1 }]] },
];
// PC nem sempre tem IP fixo (impressora tem): '' não informado, fixo, ou automático (DHCP), que muda sozinho
const EQ_REDE = { '': 'Não informado', fixo: 'Fixo', dhcp: 'Automático (DHCP)' };
const EQ_IP_ROT = { '': 'IP', fixo: 'IP fixo', dhcp: 'Último IP visto (muda sozinho)' };
const ehIpv4 = s => /^\d{1,3}(\.\d{1,3}){3}$/.test(String(s || '').trim());
// fichas antigas sem o tipo: deduz pelo que foi escrito no campo IP
const redeDe = f => f.rede || (/^(dhcp|autom)/i.test(f.ip || '') ? 'dhcp' : '');
const EQ_CHAVES = EQ_GRUPOS.flatMap(g => g.campos.filter(c => !(c[2] || {}).lista).map(c => c[0])).concat('obs');
// Componentes que podem ser vários: 2 SSDs, pentes de memória, vídeo integrado + dedicado, 2 monitores, cabo + Wi-Fi.
// velho: campo de texto das fichas antigas (vira o 1º item ao editar); o servidor grava o resumo nesse campo.
const EQ_LISTAS = {
  discos: { velho: 'armazenamento', item: 'SSD / HD', inicial: 1, campos: [['tipo', 'Tipo', { opts: { ssd_nvme: 'SSD NVMe (M.2)', ssd_sata: 'SSD SATA', hd: 'HD', emmc: 'eMMC', outro: 'Outro' } }],
    ['cap', 'Capacidade', { ph: 'ex.: 256 GB', max: 20, list: 'eqfCapDisco' }], ['modelo', 'Marca / modelo', { ph: 'ex.: Kingston NV2', max: 60 }], ['serie', 'Nº de série', { max: 60 }],
    ['obs', 'Obs.', { ph: 'ex.: sistema, dados, saúde 90%', max: 80 }]] },
  memorias: { velho: 'memoria', item: 'pente', inicial: 1, campos: [['cap', 'Capacidade', { ph: 'ex.: 8 GB', max: 20, list: 'eqfCapMem' }],
    ['tipo', 'Tipo', { opts: { '': '—', ddr3: 'DDR3', ddr4: 'DDR4', ddr5: 'DDR5', lpddr: 'LPDDR (soldada)' } }], ['freq', 'Frequência', { ph: 'ex.: 3200 MHz', max: 20 }],
    ['obs', 'Slot / obs.', { ph: 'ex.: slot 2, soldada', max: 60 }]] },
  videos: { velho: 'video', item: 'placa de vídeo', campos: [['tipo', 'Tipo', { opts: { integrada: 'Integrada', dedicada: 'Dedicada' } }],
    ['modelo', 'Modelo', { ph: 'ex.: Intel UHD 630, GT 1030', max: 80 }], ['mem', 'Memória', { ph: 'ex.: 2 GB', max: 20 }]] },
  monitores: { velho: 'monitor', item: 'monitor', campos: [['modelo', 'Marca / modelo', { max: 80 }], ['pol', 'Tamanho', { ph: 'ex.: 21,5"', max: 10 }],
    ['patrimonio', 'Patrimônio', { max: 40 }], ['serie', 'Nº de série', { max: 60 }],
    ['conexao', 'Conexão', { opts: { '': '—', hdmi: 'HDMI', dp: 'DisplayPort', vga: 'VGA', dvi: 'DVI', usbc: 'USB-C' } }]] },
  redes: { velho: 'mac', item: 'placa de rede', campos: [['tipo', 'Tipo', { opts: { cabo: 'Cabo (Ethernet)', wifi: 'Wi-Fi', usb: 'Adaptador USB' } }],
    ['mac', 'MAC', { ph: 'AA:BB:CC:DD:EE:FF', max: 20 }], ['obs', 'Obs.', { max: 60 }]] },
};
// "8 GB" / "1 TB" / "512" -> GB
const eqCapGb = s => { const m = /^\s*(\d+(?:[.,]\d+)?)\s*(tb|gb|mb)?\b/i.exec(s || ''); if (!m) return null; const n = parseFloat(m[1].replace(',', '.')), u = (m[2] || 'gb').toLowerCase(); return u === 'tb' ? n * 1024 : u === 'mb' ? n / 1024 : n; };
const eqFmtGb = g => (g >= 1024 ? Math.round(g / 1024 * 100) / 100 + ' TB' : Math.round(g * 10) / 10 + ' GB').replace('.', ',');
// itens da ficha (ou o texto antigo como 1º item)
function itensLista(f, nome) {
  const L = EQ_LISTAS[nome];
  if (Array.isArray(f[nome]) && f[nome].length) return f[nome];
  const v = f[L.velho];
  if (!v) return [];
  const cap = (/(\d+(?:[.,]\d+)?)\s*(gb|tb)\b/i.exec(v) || [])[0] || '';
  // separa por "+" ou "/" ("SSD 240 GB + HD 1 TB", "2x 4 GB")
  const partes = v.split(/\s*(?:\+|\/|;| e )\s*/).filter(Boolean);
  if (nome === 'discos') return partes.map(p => {
    const c = (/(\d+(?:[.,]\d+)?)\s*(gb|tb)\b/i.exec(p) || [])[0] || '';
    const tipo = /nvme|m\.2/i.test(p) ? 'ssd_nvme' : /ssd/i.test(p) ? 'ssd_sata' : /\bhdd?\b/i.test(p) ? 'hd' : /emmc/i.test(p) ? 'emmc' : 'outro';
    const resto = p.replace(c, '').replace(/nvme|m\.2|ssd|\bhdd?\b|emmc|sata/ig, '').replace(/[()·,-]+/g, ' ').trim();
    return { tipo, cap: c.replace(/\s*(gb|tb)/i, m => ' ' + m.trim().toUpperCase()), modelo: resto.length > 1 ? resto : '' };
  });
  if (nome === 'memorias') {
    const tipo = (/ddr[345]|lpddr/i.exec(v) || [''])[0].toLowerCase(), freq = (/\d{3,4}\s*mhz/i.exec(v) || [''])[0];
    const vezes = /(\d)\s*[x×]\s*(\d+\s*gb)/i.exec(v);
    if (vezes) return Array.from({ length: +vezes[1] }, () => ({ cap: vezes[2].toUpperCase().replace(/(\d)\s*GB/, '$1 GB'), tipo, freq }));
    return cap ? [{ cap: cap.toUpperCase().replace(/(\d)\s*(GB|TB)/, '$1 $2'), tipo, freq }] : [{ obs: v }];
  }
  if (nome === 'redes') {
    const macs = v.match(/([0-9a-f]{2}[:-]){5}[0-9a-f]{2}/ig) || [];
    return macs.length ? macs.map(mac => ({ tipo: 'cabo', mac: mac.toUpperCase() })) : [{ tipo: 'cabo', obs: v }];
  }
  if (nome === 'videos') return partes.map(p => ({ tipo: /integrad|intel|uhd|hd graphics|vega/i.test(p) ? 'integrada' : 'dedicada', modelo: p }));
  return partes.map(p => ({ modelo: p }));
}
// total de capacidade (memória e discos), se todos os itens tiverem número
function totalLista(itens) {
  const cs = itens.map(x => eqCapGb(x.cap)).filter(x => x != null);
  return itens.length > 1 && cs.length === itens.length ? eqFmtGb(cs.reduce((a, b) => a + b, 0)) : '';
}
function itemListaTxt(nome, x) {
  const L = EQ_LISTAS[nome];
  return L.campos.map(([k, rot, op = {}]) => {
    const v = x[k]; if (!v) return '';
    const t = op.opts ? op.opts[v] : v;
    if (!t || (nome === 'discos' && v === 'outro')) return '';
    return k === 'serie' ? 'nº ' + t : k === 'patrimonio' ? 'pat. ' + t : t;
  }).filter(Boolean).join(' · ');
}

// ---- atendimentos
const ATD_TIPOS = { cadastro: 'Apenas cadastro (inventário)', manutencao: 'Manutenção preventiva', reparo: 'Reparo / conserto', instalacao: 'Instalação / configuração',
  upgrade: 'Upgrade / troca de peça', movimentacao: 'Mudança de local / entrega', obs: 'Observação' };
const ATD_TXT = { ...ATD_TIPOS, cadastro: 'Cadastro', ficha: 'Ficha alterada' };
const ATD_CLS = { reparo: 'warn', manutencao: 'ok', instalacao: 'ok', upgrade: 'ok', movimentacao: '', cadastro: '', obs: '', ficha: '' };
const ATD_FEITOS = [
  ['Limpeza', ['Limpeza interna', 'Troca de pasta térmica', 'Limpeza de teclado/mouse', 'Limpeza do monitor']],
  ['Sistema', ['Formatação', 'Instalação do Windows', 'Atualização do Windows', 'Ativação do Windows', 'Instalação de drivers', 'Instalação do Office', 'Ativação do Office',
    'Instalação de programas', 'Remoção de vírus/malware', 'Antivírus instalado/atualizado', 'Backup de dados', 'Restauração de dados', 'Criação/ajuste de usuário', 'Inclusão no domínio']],
  ['Hardware', ['Troca de HD/SSD', 'Upgrade de memória', 'Troca de fonte', 'Troca de placa-mãe', 'Troca de processador', 'Troca da bateria (CMOS)', 'Troca de bateria (notebook)',
    'Troca de tela', 'Troca de cabo', 'Troca de teclado', 'Troca de mouse', 'Troca de monitor', 'Teste de hardware']],
  ['Rede e periféricos', ['Configuração de rede', 'Configuração de impressora', 'Configuração de e-mail', 'Mapeamento de pastas', 'Configuração de scanner']],
];
const ATD_RES = { ok: 'Funcionando', pendente: 'Pendente', aguardando_peca: 'Aguardando peça', sem_conserto: 'Sem conserto (sugerir baixa)' };
const ATD_RES_CLS = { ok: 'ok', pendente: 'warn', aguardando_peca: 'warn', sem_conserto: 'err' };

const podeFicha = () => typeof podeVer !== 'function' || podeVer('laudos.equip', 2);
const tituloFicha = f => [EQ_TIPOS[f.tipo] || '', [f.marca, f.modelo].filter(Boolean).join(' ')].filter(Boolean).join(' · ');
const eqHoje = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
const dataBr = d => d ? new Date(d.length === 10 ? d + 'T12:00:00' : d).toLocaleDateString('pt-BR') : '';
const meuNome = () => (typeof ACESSO !== 'undefined' && ACESSO.eu && (ACESSO.eu.nome || ACESSO.eu.login)) || '';
const jsonApi = async (url, metodo, corpo) => {
  const r = await api(url, { method: metodo, headers: { 'Content-Type': 'application/json' }, body: corpo === undefined ? undefined : JSON.stringify(corpo) }).catch(() => null);
  const j = r ? await r.json().catch(() => ({})) : {};
  if (!r || !r.ok) { const e = new Error(j.erro || 'Sem conexão com o servidor.'); e.status = r ? r.status : 0; e.dados = j; throw e; }
  return j;
};

async function lerFicha(patr) {
  const r = await api('api/equipamentos/' + encodeURIComponent(patr)).catch(() => null);
  return r && r.ok ? r.json() : null;
}
// a foto precisa do login (cabeçalho), então vem por api() e vira um blob
async function mostrarFotoFicha(raiz) {
  for (const img of raiz.querySelectorAll('img[data-eq-foto]')) {
    const r = await api('api/equipamentos/' + encodeURIComponent(img.dataset.eqFoto) + '/foto').catch(() => null);
    if (r && r.ok) { img.src = URL.createObjectURL(await r.blob()); img.hidden = false; }
  }
}

function fichaResumoHtml(f, { editar = true } = {}) {
  const pc = EQ_COMPUTADOR.includes(f.tipo);
  const val = (k, op = {}) => {
    const v = f[k]; if (!v) return '';
    if (k === 'patrimonio' && (f.antigos || []).length) return esc(v) + ` <small class="muted">(antes: ${f.antigos.map(esc).join(', ')})</small>`;
    if (k === 'rede') return `<span class="badge ${v === 'fixo' ? 'ok' : ''}">${EQ_REDE[v] || esc(v)}</span>`;
    if (op.date) { const venc = k === 'garantia' && v < eqHoje(); return esc(dataBr(v)) + (k === 'garantia' ? ` <span class="badge ${venc ? 'err' : 'ok'}">${venc ? 'vencida' : 'em garantia'}</span>` : ''); }
    return esc(v);
  };
  const grupos = EQ_GRUPOS.map(g => {
    const itens = (g.id === 'ident' ? [['patrimonio', 'Patrimônio']] : []).concat(g.campos)
      .filter(([k, , op = {}]) => op.lista ? itensLista(f, k).length : f[k] && (pc || !op.pc || f[k]))
      .map(([k, rot, op = {}]) => {
        if (op.lista) {
          const its = itensLista(f, k), tot = totalLista(its);
          return `<div class="eqf-dl-lista"><dt>${rot}${its.length > 1 ? ` <small>(${its.length}${tot ? ' · total ' + tot : ''})</small>` : ''}</dt><dd>${its.map(x => `<span>${esc(itemListaTxt(k, x))}</span>`).join('')}</dd></div>`;
        }
        return `<div><dt>${k === 'ip' ? EQ_IP_ROT[redeDe(f)] : rot}</dt><dd>${val(k, op)}</dd></div>`;
      }).join('');
    return itens ? `<div class="eqf-grupo"><h4>${g.t}</h4><dl>${itens}</dl></div>` : '';
  }).join('');
  return `<div class="eqf-resumo">
    ${f.foto ? `<a class="eqf-foto" href="#" data-eq-ampliar title="Ampliar foto"><img data-eq-foto="${esc(f.patrimonio)}" alt="Foto do equipamento" hidden></a>` : ''}
    <div class="eqf-dados">
      <div class="eqf-tit"><b>${esc(tituloFicha(f) || 'Equipamento')}</b> <span class="badge ${EQ_SIT_CLS[f.situacao] || ''}">${EQ_SIT[f.situacao] || ''}</span>
        ${editar && podeFicha() ? '<button type="button" class="btn ghost small" data-eq-editar>Editar ficha</button>' : ''}</div>
      ${grupos}
      ${f.obs ? `<div class="eqf-grupo"><h4>Observação</h4><p class="eqf-obs-txt">${esc(f.obs)}</p></div>` : ''}
      <small class="muted">ficha ${f.criadoPor ? 'criada por ' + esc(f.criadoPor) + ' em ' : 'de '}${new Date(f.criadoEm).toLocaleDateString('pt-BR')}${f.atualizadoEm !== f.criadoEm ? ` · alterada em ${new Date(f.atualizadoEm).toLocaleDateString('pt-BR')}${f.atualizadoPor ? ' por ' + esc(f.atualizadoPor) : ''}` : ''}</small>
    </div></div>`;
}

// campos de um atendimento (dentro da ficha nova ou num formulário próprio); inicial: "apenas cadastro" é a 1ª opção
function atendimentoCamposHtml({ inicial = false, situacao = '' } = {}) {
  const tipos = Object.entries(ATD_TIPOS).filter(([k]) => inicial || k !== 'cadastro');
  return `<div class="atd-campos">
    <div class="atd-tipos" role="radiogroup">${tipos.map(([k, t], i) => `<label class="atd-tipo"><input type="radio" name="atdTipo" value="${k}" ${i === 0 ? 'checked' : ''}><span>${t}</span></label>`).join('')}</div>
    <div class="atd-det">
      <div class="eqf-grade">
        <label>Data <input type="date" name="atdData" value="${eqHoje()}" max="${eqHoje()}"></label>
        <label>Nº do chamado <input name="atdChamado" maxlength="40" autocomplete="off" placeholder="do sistema de chamados"></label>
        <label>Técnico <input name="atdTecnico" maxlength="80" value="${esc(meuNome())}"></label>
        <label>Resultado <select name="atdResultado"><option value="">—</option>${Object.entries(ATD_RES).map(([k, t]) => `<option value="${k}">${t}</option>`).join('')}</select></label>
      </div>
      <div class="atd-feitos"><span class="atd-rot">O que foi feito <small class="muted">(marque quantos quiser)</small></span>
        ${ATD_FEITOS.map(([g, itens]) => `<div class="atd-grupo"><small>${g}</small><div class="atd-chips">${itens.map(x => `<label class="atd-chip"><input type="checkbox" name="atdFeito" value="${esc(x)}"><span>${esc(x)}</span></label>`).join('')}</div></div>`).join('')}
        <label class="atd-outro">Outro serviço <input name="atdOutro" maxlength="60" placeholder="escreva e ele entra na lista deste registro"></label>
      </div>
      <label>Peças trocadas / instaladas <input name="atdPecas" maxlength="500" placeholder="ex.: SSD Kingston 240 GB (o HD antigo ficou no estoque)"></label>
      ${situacao !== null ? `<label>Situação do equipamento depois <select name="atdSituacao"><option value="">não mudar${situacao ? ' (' + esc(EQ_SIT[situacao]) + ')' : ''}</option>${Object.entries(EQ_SIT).map(([k, t]) => `<option value="${k}">${t}</option>`).join('')}</select></label>` : ''}
    </div>
    <label>Descrição <textarea name="atdTexto" rows="3" maxlength="3000" placeholder="defeito relatado, diagnóstico, o que foi feito, pendências..."></textarea></label>
  </div>`;
}
function ligarAtendimento(raiz) {
  const tp = () => (raiz.querySelector('input[name=atdTipo]:checked') || {}).value;
  const ajustar = () => { const so = tp() === 'cadastro'; raiz.querySelector('.atd-det').hidden = so; raiz.querySelector('[name=atdTexto]').placeholder = so ? 'opcional: observação do cadastro (estado, onde estava, quem recebeu...)' : 'defeito relatado, diagnóstico, o que foi feito, pendências...'; };
  raiz.querySelectorAll('input[name=atdTipo]').forEach(x => x.addEventListener('change', ajustar)); ajustar();
}
function lerAtendimento(raiz) {
  const q = n => raiz.querySelector(`[name=${n}]`);
  const feitos = [...raiz.querySelectorAll('input[name=atdFeito]:checked')].map(x => x.value);
  if (q('atdOutro').value.trim()) feitos.push(q('atdOutro').value.trim());
  const tipo = (raiz.querySelector('input[name=atdTipo]:checked') || {}).value;
  const dia = q('atdData').value || eqHoje();
  return { tipo, quando: dia === eqHoje() ? new Date().toISOString() : dia + 'T12:00:00', chamado: q('atdChamado').value.trim(), tecnico: q('atdTecnico').value.trim(), resultado: q('atdResultado').value,
    feitos: tipo === 'cadastro' ? [] : feitos, pecas: tipo === 'cadastro' ? '' : q('atdPecas').value.trim(), texto: q('atdTexto').value.trim(), situacao: q('atdSituacao') ? q('atdSituacao').value : '' };
}

// formulário da ficha; patrFixo: editando (o patrimônio é a chave e não muda); atendimento: cadastro novo pergunta o que foi feito
function fichaFormHtml(f = {}, { patrFixo = false, semPatr = '', cancelar = true, atendimento = !patrFixo, destacar = [] } = {}) {
  const mud = k => destacar.includes(k) ? ' eqf-mudou' : '';
  const v = k => esc(k === 'ip' && /^(dhcp|autom)/i.test(f.ip || '') ? '' : f[k] || ''), sel = (o, atual) => Object.entries(o).map(([k, t]) => `<option value="${k}" ${k === atual ? 'selected' : ''}>${t}</option>`).join('');
  const locais = ((typeof BUSCA !== 'undefined' && BUSCA.todos) || []).filter(x => x.tipo === 'local');
  const campo = ([k, rot, op = {}]) => op.opts ? `<label class="${mud(k).trim()}">${rot} <select name="${k}">${sel(EQ_REDE, k === 'rede' ? redeDe(f) : f[k] || '')}</select></label>`
    : `<label class="${op.pc ? 'eqf-pc' : ''}${op.area ? ' eqf-larga' : ''}${mud(k)}" data-rot="${k}"><span>${k === 'ip' ? EQ_IP_ROT[redeDe(f)] : rot}</span> ${op.area ? `<textarea name="${k}" rows="2" maxlength="${op.max}" placeholder="${esc(op.ph || '')}">${v(k)}</textarea>`
    : `<input name="${k}" ${op.date ? 'type="date"' : `maxlength="${op.max}"`} value="${v(k)}" ${op.list ? `list="${op.list}"` : ''} autocomplete="off" placeholder="${esc(op.ph || '')}">`}</label>`;
  const preenchido = g => g.campos.some(([k, , op = {}]) => destacar.includes(k) || (op.lista ? itensLista(f, k).length : f[k]));
  const campoLista = ([k, rot, op = {}]) => {
    const L = EQ_LISTAS[k], its = itensLista(f, k);
    const lista = its.length ? its : L.inicial && !f.patrimonio ? [{}] : [];
    return `<div class="eqf-larga eqf-lista${op.pc ? ' eqf-pc' : ''}${mud(k)}" data-lista="${k}"><div class="eqf-lista-cab"><b>${rot}</b> <small class="muted" data-lista-tot></small></div>
      <div class="eqf-itens">${lista.map(x => itemListaHtml(k, x)).join('')}</div>
      <button type="button" class="btn ghost small" data-lista-add>${IC('mais')}Adicionar ${L.item}</button></div>`;
  };
  return `<form class="eqf-form" novalidate>
    <div class="eqf-grade">
      <label>Patrimônio ${patrFixo ? `<input name="patrimonio" value="${v('patrimonio')}" readonly>` : `<input name="patrimonio" value="${v('patrimonio')}" maxlength="40" autocomplete="off" placeholder="nº da plaqueta de patrimônio">`}</label>
      ${!patrFixo && semPatr ? `<label class="eqf-check"><input type="checkbox" name="semPatr"> Sem patrimônio (usar ${esc(semPatr)})</label>` : ''}
      <label class="${mud('tipo').trim()}">Tipo <select name="tipo">${sel(EQ_TIPOS, f.tipo || 'desktop')}</select></label>
      <label>Situação <select name="situacao">${sel(EQ_SIT, f.situacao || 'uso')}</select></label>
    </div>
    ${EQ_GRUPOS.map(g => `<details class="eqf-sec ${g.pc ? 'eqf-pc' : ''}" ${g.aberto || preenchido(g) ? 'open' : ''}><summary>${g.t}</summary><div class="eqf-grade">${g.campos.map(c => (c[2] || {}).lista ? campoLista(c) : campo(c)).join('')}</div></details>`).join('')}
    <details class="eqf-sec" open><summary>Foto e observação</summary><div class="eqf-grade">
      <label class="eqf-foto-in">Foto (plaqueta ou equipamento)${f.foto ? ' <small class="muted">— já tem; escolha outra para trocar</small>' : ''} <input type="file" name="foto" accept="image/*" capture="environment"></label>
      <label class="eqf-larga">Observação <textarea name="obs" rows="2" maxlength="1000" placeholder="estado de conservação, avarias, acessórios faltando...">${v('obs')}</textarea></label></div></details>
    ${atendimento ? `<fieldset class="eqf-atd"><legend>O que foi feito agora?</legend>${atendimentoCamposHtml({ inicial: true, situacao: null })}</fieldset>` : ''}
    <datalist id="eqfLocais">${locais.map(l => `<option value="${esc(l.titulo)}"></option>`).join('')}</datalist>
    <datalist id="eqfMarcas">${['Dell', 'Lenovo', 'HP', 'Positivo', 'Daten', 'Multilaser', 'Acer', 'Samsung', 'LG', 'AOC', 'Philips', 'SMS', 'APC', 'Intelbras', 'TP-Link', 'Epson', 'Brother'].map(m => `<option value="${m}"></option>`).join('')}</datalist>
    <datalist id="eqfSistemas">${['Windows 11 Pro', 'Windows 11 Home', 'Windows 10 Pro', 'Windows 10 Home', 'Windows 7', 'Linux', 'ChromeOS', 'Android'].map(m => `<option value="${m}"></option>`).join('')}</datalist>
    <datalist id="eqfLicencas">${['Ativado (OEM)', 'Ativado (volume/KMS)', 'Ativado (digital)', 'Não ativado', 'Sem licença'].map(m => `<option value="${m}"></option>`).join('')}</datalist>
    <datalist id="eqfCapDisco">${['120 GB', '128 GB', '240 GB', '256 GB', '480 GB', '500 GB', '512 GB', '1 TB', '2 TB'].map(m => `<option value="${m}"></option>`).join('')}</datalist>
    <datalist id="eqfCapMem">${['2 GB', '4 GB', '8 GB', '16 GB', '32 GB'].map(m => `<option value="${m}"></option>`).join('')}</datalist>
    <datalist id="eqfOffice">${['Microsoft 365', 'Office 2021', 'Office 2019', 'Office 2016', 'LibreOffice', 'Não tem'].map(m => `<option value="${m}"></option>`).join('')}</datalist>
    <p class="err" data-eqf-erro hidden></p>
    <div class="dlg-actions">${cancelar ? '<button type="button" class="btn ghost" data-eqf-cancelar>Cancelar</button>' : ''}<button type="submit" class="btn">Salvar ficha</button></div>
  </form>`;
}

// um item de lista (SSD, pente, monitor...) no formulário; os campos usam data-k (não entram em form.elements por nome)
function itemListaHtml(nome, x = {}) {
  const L = EQ_LISTAS[nome];
  return `<div class="eqf-item"><div class="eqf-grade">${L.campos.map(([k, rot, op = {}]) => `<label>${rot} ${op.opts
    ? `<select data-k="${k}">${Object.entries(op.opts).map(([v, t]) => `<option value="${v}" ${v === (x[k] || Object.keys(op.opts)[0]) ? 'selected' : ''}>${t}</option>`).join('')}</select>`
    : `<input data-k="${k}" maxlength="${op.max}" value="${esc(x[k] || '')}" placeholder="${esc(op.ph || '')}" ${op.list ? `list="${op.list}"` : ''} autocomplete="off">`}</label>`).join('')}</div>
    <button type="button" class="btn ghost small eqf-tirar" data-lista-tirar title="Remover ${L.item}" aria-label="Remover ${L.item}">✕</button></div>`;
}
function lerLista(box) {
  return [...box.querySelectorAll('.eqf-item')].map(it => { const o = {}; it.querySelectorAll('[data-k]').forEach(c => { o[c.dataset.k] = c.value.trim(); }); return o; })
    .filter(o => EQ_LISTAS[box.dataset.lista].campos.some(([k, , op = {}]) => !op.opts && o[k]));
}
function ligarListas(form) {
  form.querySelectorAll('.eqf-lista').forEach(box => {
    const nome = box.dataset.lista, itens = box.querySelector('.eqf-itens');
    const total = () => { const t = box.querySelector('[data-lista-tot]'); const its = lerLista(box); const tot = totalLista(its);
      t.textContent = its.length > 1 ? `${its.length} ${EQ_LISTAS[nome].item === 'pente' ? 'pentes' : 'itens'}${tot ? ' · total ' + tot : ''}` : ''; };
    box.querySelector('[data-lista-add]').onclick = () => { itens.insertAdjacentHTML('beforeend', itemListaHtml(nome)); const n = itens.lastElementChild.querySelector('input'); if (n) n.focus(); total(); };
    itens.addEventListener('click', e => { const b = e.target.closest('[data-lista-tirar]'); if (b) { b.closest('.eqf-item').remove(); total(); } });
    itens.addEventListener('input', total); itens.addEventListener('change', total);
    total();
  });
}

// reduz a foto do celular (12 MP) para ~1600 px em JPG antes de enviar
async function fotoParaJpeg(arq, max = 1600) {
  const img = new Image(); const url = URL.createObjectURL(arq);
  try { img.src = url; await img.decode(); } finally { setTimeout(() => URL.revokeObjectURL(url), 1000); }
  const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
  const cv = document.createElement('canvas'); cv.width = Math.round(img.naturalWidth * k); cv.height = Math.round(img.naturalHeight * k);
  cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
  return cv.toDataURL('image/jpeg', 0.82);
}

// liga o formulário; resolve com a ficha salva (cancelar não resolve)
function ligarFichaForm(form, { semPatr = '', onCancelar } = {}) {
  const campo = n => form.elements[n];
  const tipoPc = () => { const pc = EQ_COMPUTADOR.includes(campo('tipo').value); form.querySelectorAll('.eqf-pc').forEach(x => { x.hidden = !pc; }); };
  campo('tipo').addEventListener('change', tipoPc); tipoPc();
  ligarListas(form);
  // tipo de IP: muda o rótulo do campo e só cobra formato quando é fixo
  const rotIp = () => { const s = form.querySelector('[data-rot="ip"] > span'); if (s) s.textContent = EQ_IP_ROT[campo('rede').value]; campo('ip').placeholder = campo('rede').value === 'dhcp' ? 'opcional — ex.: 192.168.59.130' : 'ex.: 192.168.59.25'; };
  campo('rede').addEventListener('change', rotIp); rotIp();
  if (campo('semPatr')) campo('semPatr').addEventListener('change', e => { campo('patrimonio').disabled = e.target.checked; campo('patrimonio').value = e.target.checked ? semPatr : ''; });
  const atd = form.querySelector('.eqf-atd'); if (atd) ligarAtendimento(atd);
  const cancelar = form.querySelector('[data-eqf-cancelar]');
  if (cancelar) cancelar.onclick = () => onCancelar && onCancelar();
  return new Promise(resolve => {
    form.onsubmit = async e => {
      e.preventDefault();
      const erro = m => { const p = form.querySelector('[data-eqf-erro]'); p.hidden = !m; p.textContent = m || ''; if (m) p.scrollIntoView({ block: 'center', behavior: 'smooth' }); };
      const patr = (campo('semPatr') && campo('semPatr').checked ? semPatr : campo('patrimonio').value).trim();
      if (!patr) return erro(semPatr ? 'Informe o patrimônio ou marque "Sem patrimônio".' : 'Informe o patrimônio.');
      const corpo = { tipo: campo('tipo').value, situacao: campo('situacao').value };
      for (const n of EQ_CHAVES) corpo[n] = campo(n).value.trim();
      form.querySelectorAll('.eqf-lista').forEach(box => { corpo[box.dataset.lista] = lerLista(box); });
      if (form.dataset.consulta) corpo.consultaAplicada = true;
      if (!EQ_COMPUTADOR.includes(corpo.tipo)) for (const g of EQ_GRUPOS) for (const [k, , op = {}] of g.campos) if (g.pc || op.pc) corpo[k] = op.lista ? [] : '';
      const macRuim = (corpo.redes || []).find(r => r.mac && !/^([0-9a-f]{2}[:-]){5}[0-9a-f]{2}$/i.test(r.mac));
      if (macRuim) return erro(`MAC inválido: ${macRuim.mac}. Use o formato AA:BB:CC:DD:EE:FF.`);
      if (corpo.rede === 'fixo' && !ehIpv4(corpo.ip)) return erro('IP fixo: informe o endereço (ex.: 192.168.59.25) ou escolha "Automático (DHCP)".');
      if (corpo.ip && !ehIpv4(corpo.ip)) return erro('IP inválido. Use o formato 192.168.x.x ou deixe em branco.');
      const L = ((typeof BUSCA !== 'undefined' && BUSCA.todos) || []).find(x => x.tipo === 'local' && semAcento(x.titulo) === semAcento(corpo.localNome));
      corpo.local = L ? L.id : '';
      if (atd) { corpo.atendimento = lerAtendimento(atd); if (corpo.atendimento.tipo !== 'cadastro' && !corpo.atendimento.texto && !corpo.atendimento.feitos.length && !corpo.atendimento.pecas) return erro('Diga o que foi feito: marque os serviços ou escreva a descrição (ou escolha "Apenas cadastro").'); }
      const btn = form.querySelector('button[type=submit]'); btn.disabled = true; erro('');
      try {
        // versão da ficha que está no formulário: o servidor recusa (409) se ela mudou depois
        if (form.dataset.editando) corpo.rev = +form.dataset.rev || 0;
        else {
          const ja = await lerFicha(patr);
          if (ja && !confirm(`O patrimônio ${patr} já tem ficha (${tituloFicha(ja) || 'sem descrição'}). Substituir pelos dados deste formulário? O histórico continua.`)) return;
          if (ja) corpo.rev = ja.rev || 0; else corpo.novo = true;
        }
        // o servidor pode recusar com 409: ficha nova parecida com outra (mesma série ou patrimônio escrito de outro
        // jeito) ou ficha alterada depois que o formulário abriu. Pergunta e, confirmando, grava de novo.
        const dataTxt = iso => new Date(iso).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
        let ficha = null, perguntouConflito = false;
        while (!ficha) {
          try { ficha = await jsonApi('api/equipamentos/' + encodeURIComponent(patr), 'PUT', corpo); } catch (x) {
            const d = x.dados || {};
            if (x.status === 409 && d.parecida && !corpo.ignorarParecida) {
              const desc = [d.titulo, d.local].filter(Boolean).join(' · ');
              if (!confirm(`Já existe a ficha do patrimônio ${d.patrimonio}${desc ? ' (' + desc + ')' : ''} com ${d.motivo === 'serie' ? 'o mesmo número de série' : d.motivo === 'antigo' ? 'este número como patrimônio antigo' : 'um patrimônio parecido'}.\n\nOK: criar a ficha ${patr} mesmo assim.\nCancelar: voltar (se for o mesmo equipamento, use a ficha ${d.patrimonio}).`))
                return erro(`Não salvo: confira a ficha ${d.patrimonio}.`);
              corpo.ignorarParecida = true; continue;
            }
            if (x.status === 409 && d.conflito && !perguntouConflito) {
              perguntouConflito = true;
              const quem = [d.por && 'por ' + d.por, d.em && 'em ' + dataTxt(d.em)].filter(Boolean).join(' ');
              if (!confirm(`A ficha ${patr} foi alterada${quem ? ' ' + quem : ''} depois que você abriu este formulário (outra pessoa ou a consulta do PC).\n\nOK: salvar o que está aqui por cima (a alteração anterior continua no histórico da ficha).\nCancelar: voltar ao formulário sem salvar.`))
                return erro('Não salvo: a ficha mudou enquanto você editava. Para ver a versão atual, cancele e abra a ficha de novo (o que você digitou aqui se perde).');
              delete corpo.novo; corpo.rev = d.rev; continue;
            }
            return erro(x.message);
          }
        }
        const arq = campo('foto').files[0];
        if (arq) {
          btn.textContent = 'Enviando foto...';
          try { ficha = await jsonApi('api/equipamentos/' + encodeURIComponent(patr) + '/foto', 'PUT', { foto: await fotoParaJpeg(arq) }); }
          catch { alert('A ficha foi salva, mas a foto não foi enviada. Tente de novo em Editar ficha.'); }
        }
        if (typeof BUSCA !== 'undefined') BUSCA.em = 0;
        resolve(ficha);
      } finally { btn.disabled = false; btn.textContent = 'Salvar ficha'; }
    };
  });
}

// foto ampliada
function ligarAmpliarFoto(raiz) {
  raiz.querySelectorAll('[data-eq-ampliar]').forEach(a => a.onclick = e => {
    e.preventDefault(); const img = a.querySelector('img'); if (!img || !img.src) return;
    const d = document.createElement('dialog'); d.className = 'dlg eqf-zoom';
    d.innerHTML = `<img src="${img.src}" alt="Foto do equipamento"><div class="dlg-actions"><button class="btn">Fechar</button></div>`;
    document.body.appendChild(d); d.addEventListener('close', () => d.remove()); d.querySelector('button').onclick = () => d.close(); d.showModal();
  });
}

// ---- consulta da configuração do PC (servidor: consulta-pc.js)
// O que a consulta mudaria na ficha: [chave, rótulo]
const EQ_ROT_CONSULTA = { tipo: 'Tipo', marca: 'Marca', modelo: 'Modelo', serie: 'Série', nomePc: 'Nome do PC', usuarioLogin: 'Usuário', processador: 'Processador',
  memorias: 'Memória', discos: 'Armazenamento', videos: 'Vídeo', monitores: 'Monitores', redes: 'Placas de rede', rede: 'Tipo de IP', ip: 'IP', dominio: 'Domínio',
  sistema: 'Sistema', licencaWin: 'Licença do Windows', office: 'Office', antivirus: 'Antivírus' };
function difConsulta(f, sug) {
  const lst = (k, v) => (v || []).map(x => itemListaTxt(k, x)).join(' | ');
  return Object.keys(EQ_ROT_CONSULTA).filter(k => sug[k] != null && sug[k] !== '' &&
    (EQ_LISTAS[k] ? lst(k, sug[k]) !== lst(k, itensLista(f, k)) : k === 'rede' ? sug.rede !== redeDe(f) : String(sug[k]) !== String(f[k] || '')));
}
const quandoBr = t => { const d = new Date(t); return isNaN(d) ? '' : d.toLocaleDateString('pt-BR') + ' ' + d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }); };
function consultaAvisoHtml(f) {
  const c = f.consulta; if (!c || !podeFicha()) return '';
  const orig = c.via === 'coleta' ? 'coleta de diagnóstico' : 'consulta do PC';
  if (c.aplicadaEm) return `<p class="eqf-consulta-ok muted"><small>${IC('check')}Configuração da ${orig}${c.computador ? ' (' + esc(c.computador) + ')' : ''} em ${quandoBr(c.em)} — aplicada</small></p>`;
  const dif = difConsulta(f, c.sugestao || {});
  return `<div class="eqf-consulta">${IC('monitor')}<div><b>Configuração recebida da ${orig}${c.computador ? ' (' + esc(c.computador) + ')' : ''}</b> <small class="muted">${quandoBr(c.em)}</small><br>
    <span class="muted">${dif.length ? `Diferente da ficha: ${dif.map(k => EQ_ROT_CONSULTA[k]).join(', ')}.` : 'Igual ao que já está na ficha.'}</span></div>
    <div class="eqf-consulta-acoes">${dif.length ? '<button type="button" class="btn small" data-consulta-aplicar>Aplicar na ficha…</button>' : ''}<button type="button" class="btn ghost small" data-consulta-descartar>${dif.length ? 'Descartar' : 'OK'}</button></div></div>`;
}
// ficha + sugestão da consulta (o formulário mostra marcado o que mudou)
function fichaComConsulta(f) {
  const sug = (f.consulta && f.consulta.sugestao) || {}, mud = difConsulta(f, sug), out = { ...f };
  for (const k of mud) out[k] = sug[k];
  return { ficha: out, mudou: mud };
}
// janela "Consultar config do PC": comando de uso único + coletas de diagnóstico já recebidas
async function dialogoConsulta(patr, { coletas = [], aoReceber } = {}) {
  let j;
  try { j = await jsonApi('api/equipamentos/' + encodeURIComponent(patr) + '/consulta', 'POST', { gerar: true }); } catch (x) { return alert(x.message); }
  const base = new URL((typeof srv !== 'undefined' && srv.base) || '', location.href.split('#')[0]).href.replace(/[^/]*$/, '');
  const cod = j.codigo.slice(0, 5) + '-' + j.codigo.slice(5);
  const zip = `${base}pc/${j.codigo}.zip?base=${encodeURIComponent(base.replace(/\/$/, ''))}`;
  const diag = coletas.filter(c => c.tipo === 'diagnostico').sort((a, b) => String(b.recebidoEm).localeCompare(String(a.recebidoEm)));
  const d = document.createElement('dialog'); d.className = 'dlg eqf-consulta-dlg';
  d.innerHTML = `<h2>${IC('monitor')}Consultar config do PC</h2>
    <p>No PC do patrimônio <b>${esc(patr)}</b>:</p>
    <ol class="eqf-passos">
      <li><a class="btn" href="${esc(zip)}" download>${IC('download')}Baixar consultar-pc.zip</a> <span class="muted">(já vem com o código)</span></li>
      <li>Extraia e dê dois cliques em <b>consultar-pc.bat</b>.</li>
    </ol>
    <p class="muted"><small>Já tem a pasta do <b>diagnóstico</b> no pendrive ou na rede? Rode o <b>consultar-pc.bat</b> de lá e digite o código:</small></p>
    <div class="eqf-codigo"><span class="mono" aria-label="Código">${cod}</span><button type="button" class="btn ghost small" data-copiar>${IC('copiar')}Copiar</button></div>
    <p class="muted"><small>Lê processador, memória, discos, vídeo, monitores, placas de rede, IP, Windows, Office e antivírus — só leitura, sem instalar nada e sem administrador. O código vale <b>uma vez</b> por ${j.minutos} min. O servidor não acessa o PC: é o PC que envia.</small></p>
    <p class="eqf-espera" data-status>${IC('relogio')}Aguardando o PC…</p>
    ${diag.length ? `<div class="eqf-coletas"><b>Ou use uma coleta de diagnóstico já recebida:</b>${diag.slice(0, 3).map(c => `<button type="button" class="btn ghost small" data-coleta="${esc(c.id)}">${esc(c.computador || '')} · ${quandoBr(c.recebidoEm)}</button>`).join('')}</div>` : ''}
    <div class="dlg-actions"><button type="button" class="btn ghost" data-fechar>Fechar</button></div>`;
  document.body.appendChild(d);
  let vivo = true;
  const fim = nova => { vivo = false; d.close(); if (nova && aoReceber) aoReceber(nova); };
  d.addEventListener('close', () => { vivo = false; d.remove(); });
  d.querySelector('[data-fechar]').onclick = () => fim();
  d.querySelector('[data-copiar]').onclick = async e => { const b = e.currentTarget; try { await navigator.clipboard.writeText(cod); b.lastChild.textContent = 'Copiado'; } catch { prompt('Código:', cod); } };
  d.querySelectorAll('[data-coleta]').forEach(b => b.onclick = async () => {
    b.disabled = true; d.querySelector('[data-status]').textContent = 'Lendo a coleta…';
    try { fim(await jsonApi('api/equipamentos/' + encodeURIComponent(patr) + '/consulta', 'POST', { coleta: b.dataset.coleta })); }
    catch (x) { b.disabled = false; d.querySelector('[data-status]').textContent = x.message; }
  });
  d.showModal();
  // espera o PC enviar (a ficha ganha consulta.em mais nova)
  const ini = Date.now() - 5000, limite = Date.parse(j.expira);
  while (vivo && Date.now() < limite) {
    await new Promise(r => setTimeout(r, 3000));
    if (!vivo) return;
    const f = await lerFicha(patr).catch(() => null);
    if (f && f.consulta && Date.parse(f.consulta.em) >= ini) { d.querySelector('[data-status]').innerHTML = `${IC('check')}Recebido de ${esc(f.consulta.computador || 'PC')}!`; setTimeout(() => fim(f), 900); return; }
  }
  if (vivo) d.querySelector('[data-status]').textContent = 'O código venceu. Feche e gere outro.';
}

// troca o número do patrimônio: a ficha (foto, atendimentos, histórico) e as etiquetas numeradas passam para o número
// novo; o antigo fica guardado e continua achando a ficha (coletas e laudos antigos, etiqueta QR já impressa)
async function trocarPatrimonio(fc) {
  const novo = (prompt(`Trocar o número do patrimônio ${fc.patrimonio} para:`, fc.patrimonio) || '').trim();
  if (!novo || novo === fc.patrimonio) return;
  if (!confirm(`Trocar o patrimônio ${fc.patrimonio} por ${novo}?\n\nA ficha, a foto, os atendimentos e as etiquetas numeradas passam para o número novo. O número antigo continua achando esta ficha.`)) return;
  try {
    const nova = await jsonApi('api/equipamentos/' + encodeURIComponent(fc.patrimonio) + '/patrimonio', 'POST', { novo, rev: fc.rev || 0 });
    if (nova.etiquetas) alert(`Patrimônio trocado. ${nova.etiquetas} etiqueta(s) numerada(s) atualizada(s).`);
    location.hash = '#equip/' + encodeURIComponent('P:' + nova.patrimonio);
  } catch (e) { alert(e.message); }
}

// bloco da ficha (resumo + editar); f: ficha já carregada (undefined = buscar); coletas: coletas do equipamento
async function blocoFicha(box, patr, { ficha, aoSalvar, coletas = [] } = {}) {
  const f = ficha === undefined ? await lerFicha(patr) : ficha;
  const btnConsulta = `<button type="button" class="btn ghost small" data-eq-consultar title="Puxa processador, memória, discos, rede, Windows... direto do PC">${IC('monitor')}Consultar config do PC</button>`;
  const mostrar = fc => {
    if (!fc) box.innerHTML = podeFicha() ? `<div class="eqf-vazia"><span class="muted">Este equipamento ainda não tem ficha (tipo, modelo, série, local, hardware, software, foto).</span> <button type="button" class="btn small" data-eq-editar>${IC('mais')}Preencher ficha</button>${btnConsulta}</div>` : '';
    else {
      box.innerHTML = consultaAvisoHtml(fc) + fichaResumoHtml(fc); mostrarFotoFicha(box); ligarAmpliarFoto(box);
      const tit = box.querySelector('[data-eq-editar]'); if (tit && podeFicha()) tit.insertAdjacentHTML('beforebegin', btnConsulta);
    }
    const ed = box.querySelector('[data-eq-editar]');
    if (ed) ed.onclick = () => editar(fc);
    if (fc && ed && podeFicha()) {
      ed.insertAdjacentHTML('afterend', '<button type="button" class="btn ghost small" data-eq-trocar-patr title="Número digitado errado ou plaqueta nova: leva a ficha, a foto, os atendimentos e as etiquetas">Trocar nº</button>');
      box.querySelector('[data-eq-trocar-patr]').onclick = () => trocarPatrimonio(fc);
    }
    const cq = box.querySelector('[data-eq-consultar]');
    if (cq) cq.onclick = () => dialogoConsulta(patr, { coletas, aoReceber: nova => { mostrar(nova); if (aoSalvar) aoSalvar(nova); } });
    const ap = box.querySelector('[data-consulta-aplicar]');
    if (ap) ap.onclick = () => editar(fc, true);
    const ds = box.querySelector('[data-consulta-descartar]');
    if (ds) ds.onclick = async () => { try { await jsonApi('api/equipamentos/' + encodeURIComponent(patr) + '/consulta', 'DELETE'); } catch { /* já não tinha */ } const { consulta, ...sem } = fc; mostrar(sem); };
  };
  const editar = async (fc, daConsulta) => {
    const { ficha: base, mudou } = daConsulta ? fichaComConsulta(fc) : { ficha: fc, mudou: [] };
    box.innerHTML = fichaFormHtml(base || { patrimonio: patr }, { patrFixo: true, atendimento: !fc, destacar: mudou });
    const form = box.querySelector('form'); form.dataset.editando = fc ? '1' : ''; form.dataset.rev = fc ? String(fc.rev || 0) : '';
    if (daConsulta) { form.dataset.consulta = '1'; form.insertAdjacentHTML('afterbegin', `<p class="eqf-consulta-nota">${IC('monitor')}Campos marcados vieram da consulta do PC (${mudou.map(k => EQ_ROT_CONSULTA[k]).join(', ')}). Revise e salve.</p>`); }
    form.scrollIntoView({ block: 'start', behavior: 'smooth' });
    const nova = await ligarFichaForm(form, { onCancelar: () => mostrar(fc) });
    mostrar(nova); if (aoSalvar) aoSalvar(nova);
  };
  mostrar(f);
  return f;
}

// ---- histórico de atendimentos
function atendimentoItemHtml(s, { apagar = false, extra = '' } = {}) {
  const sis = s.sistema || s.tipo === 'ficha';
  const meta = [s.chamado && 'chamado ' + esc(s.chamado), s.tecnico && semAcento(s.tecnico) !== semAcento(s.por) ? 'técnico ' + esc(s.tecnico) : '', s.por && esc(s.por)].filter(Boolean).join(' · ');
  return `<li class="${sis ? 'etqn-sis' : ''}"><span class="etqn-data">${dataBr(s.t)}</span>
    <span class="badge ${ATD_CLS[s.tipo] || ''}">${esc(ATD_TXT[s.tipo] || (typeof ETQ_SERV_TXT !== 'undefined' && ETQ_SERV_TXT[s.tipo]) || s.tipo)}</span>
    <span class="etqn-txt">${s.resultado ? `<span class="badge ${ATD_RES_CLS[s.resultado] || ''}">${ATD_RES[s.resultado]}</span> ` : ''}${s.texto ? esc(s.texto) : !sis && s.tipo === 'cadastro' ? 'Apenas cadastro' : ''}
      ${(s.feitos || []).length ? `<span class="atd-lista">${s.feitos.map(x => `<span class="atd-feito">${esc(x)}</span>`).join('')}</span>` : ''}
      ${s.pecas ? `<span class="atd-pecas"><b>Peças:</b> ${esc(s.pecas)}</span>` : ''}
      ${meta ? `<small class="muted">${meta}</small>` : ''}${extra}</span>
    ${apagar && !sis ? `<button type="button" class="btn ghost small" data-atd-del="${esc(s.id)}" title="Apagar este registro" aria-label="Apagar">${IC('fechar')}</button>` : '<span></span>'}</li>`;
}
// painel de atendimentos de um equipamento com ficha; outros: registros de fora (etiqueta antiga) a mostrar junto
function blocoAtendimentos(box, f, { outros = [], aoMudar } = {}) {
  const alt = podeFicha(), patr = f.patrimonio;
  const lista = (f.servicos || []).map(s => ({ s, ap: alt })).concat(outros.map(o => ({ s: o.s, extra: o.extra, ap: false }))).sort((a, b) => String(b.s.t).localeCompare(String(a.s.t)));
  const n = lista.filter(x => !x.s.sistema && x.s.tipo !== 'vinculo').length;
  box.innerHTML = `<div class="head-row"><h2>${IC('relogio')}Atendimentos e histórico</h2><div class="filters" style="margin:0"><span class="muted">${n} atendimento(s)</span>
      ${alt ? `<button type="button" class="btn" data-atd-novo>${IC('mais')}Registrar atendimento</button>` : ''}</div></div>
    ${alt ? `<form class="eqf-form atd-form" hidden novalidate>${atendimentoCamposHtml({ inicial: false, situacao: f.situacao })}
      <p class="err" data-atd-erro hidden></p><div class="dlg-actions"><button type="button" class="btn ghost" data-atd-cancelar>Cancelar</button><button type="submit" class="btn">Salvar atendimento</button></div></form>` : ''}
    ${lista.length ? `<ul class="etqn-hist atd-hist">${lista.map(x => atendimentoItemHtml(x.s, { apagar: x.ap, extra: x.extra || '' })).join('')}</ul>` : '<p class="muted">Nenhum registro ainda.</p>'}`;
  if (!alt) return;
  const form = box.querySelector('.atd-form'), novo = box.querySelector('[data-atd-novo]');
  ligarAtendimento(form);
  novo.onclick = () => { form.hidden = false; novo.hidden = true; form.scrollIntoView({ block: 'start', behavior: 'smooth' }); };
  box.querySelector('[data-atd-cancelar]').onclick = () => { form.hidden = true; novo.hidden = false; };
  form.onsubmit = async e => {
    e.preventDefault();
    const a = lerAtendimento(form), err = form.querySelector('[data-atd-erro]');
    if (!a.texto && !a.feitos.length && !a.pecas) { err.hidden = false; err.textContent = 'Marque o que foi feito ou escreva a descrição.'; return; }
    const btn = form.querySelector('button[type=submit]'); btn.disabled = true;
    try { const nf = await jsonApi('api/equipamentos/' + encodeURIComponent(patr) + '/servicos', 'POST', a); if (typeof BUSCA !== 'undefined') BUSCA.em = 0; if (aoMudar) aoMudar(nf); else blocoAtendimentos(box, nf, { outros, aoMudar }); }
    catch (x) { err.hidden = false; err.textContent = x.message; } finally { btn.disabled = false; }
  };
  box.querySelectorAll('[data-atd-del]').forEach(b => b.onclick = async () => {
    if (!confirm('Apagar este atendimento do histórico?')) return;
    try { const nf = await jsonApi('api/equipamentos/' + encodeURIComponent(patr) + '/servicos/' + b.dataset.atdDel, 'DELETE'); if (aoMudar) aoMudar(nf); else blocoAtendimentos(box, nf, { outros, aoMudar }); }
    catch (x) { alert(x.message); }
  });
}
