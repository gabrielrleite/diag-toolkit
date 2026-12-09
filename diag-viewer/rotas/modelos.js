'use strict';
/*
  Modelos de laudo (Configurações › Modelos de laudo): seções, campos extras, testes e textos padrão.
  Os modelos de fábrica (MODELOS_PADRAO) são criados na primeira execução (seedModelos). Dados em DATA/modelos/.
  Rotas: /api/modelos, /api/modelos/:id, POST /api/modelos/:id/restaurar.
*/
const fs = require('fs');
const fsp = require('fs').promises;
const path = require('path');
const crypto = require('crypto');
const { DATA, audit, ipOf, json, readJsonBody, txt, writeJsonAtomic } = require('../lib/base');
const { canRead } = require('../lib/acesso');
const mLaudos = () => require('./laudos'); // carregado depois deste (evita ciclo): CONCLUSOES, pick

// ------------------------------------------------------------------ modelos de laudo
const MDIR = path.join(DATA, 'modelos');
fs.mkdirSync(MDIR, { recursive: true });
const MID_RE = /^[a-z0-9_-]{2,40}$/;
const SECOES = ['identificacao', 'solicitacao', 'diagnostico', 'testes', 'coleta', 'achados', 'analise', 'servicos', 'pecas', 'conclusao', 'recomendacoes', 'observacoes', 'anexos'];
const SECOES_CAMPO = ['identificacao', 'solicitacao', 'diagnostico', 'servicos', 'conclusao'];
const TIPOS_CAMPO = ['texto', 'textarea', 'data', 'selecao'];
const TEXTOS_MODELO = ['problema', 'diagnostico', 'solucao', 'justificativa', 'recomendacoes', 'observacoes'];

const TESTES_BASE = ['Inicialização (POST / BIOS)', 'Fonte de alimentação', 'Memória RAM', 'Armazenamento (SMART / leitura)', 'Temperatura e ventilação', 'Vídeo / monitor', 'Rede', 'Periféricos (teclado, mouse, USB)', 'Sistema operacional'];
const sec = (on, titulo) => ({ on, titulo });
const SECOES_BASE = () => ({
  identificacao: sec(true, 'Identificação do equipamento'), solicitacao: sec(true, 'Solicitação'),
  diagnostico: sec(true, 'Diagnóstico'), testes: sec(true, 'Testes realizados'), coleta: sec(true, 'Dados coletados automaticamente'),
  achados: sec(true, 'Achados automáticos'), analise: sec(true, 'Análise técnica'),
  servicos: sec(true, 'Serviços executados'), pecas: sec(true, 'Peças'),
  conclusao: sec(true, 'Conclusão'), recomendacoes: sec(true, 'Recomendações'),
  observacoes: sec(true, 'Observações'), anexos: sec(true, 'Anexos'),
});
const MODELOS_PADRAO = [
  {
    id: 'completo', ordem: 1, nome: 'Laudo técnico completo', descricao: 'Diagnóstico completo com testes, dados da coleta, serviços, peças e conclusão.',
    titulo: 'Laudo Técnico', subtitulo: 'Manutenção de equipamento de informática', rotuloNumero: 'Laudo nº',
    secoes: SECOES_BASE(), testes: TESTES_BASE,
    conclusoes: ['reparado', 'aguardando_peca', 'garantia', 'sem_defeito', 'antieconomico', 'baixa'], conclusaoPadrao: '',
    textos: {}, camposExtras: [], encaminhamento: '', assinaturasExtras: [],
  },
  {
    id: 'baixa', ordem: 2, nome: 'Laudo de baixa patrimonial', descricao: 'Fundamenta a inservibilidade ou o reparo antieconômico para baixa do bem.',
    titulo: 'Laudo Técnico de Inservibilidade', subtitulo: 'Subsídio para baixa patrimonial de equipamento de informática', rotuloNumero: 'Laudo nº',
    secoes: { ...SECOES_BASE(), servicos: sec(false, 'Serviços executados'), pecas: sec(true, 'Componentes com defeito'), conclusao: sec(true, 'Parecer técnico') },
    testes: TESTES_BASE,
    conclusoes: ['antieconomico', 'baixa'], conclusaoPadrao: 'baixa',
    textos: {
      justificativa: 'O equipamento de patrimônio nº {patrimonio} apresenta defeito(s) cujo reparo é tecnicamente inviável ou economicamente desvantajoso em relação ao valor de um equipamento equivalente novo, considerando a idade, a obsolescência e a disponibilidade de peças.',
    },
    camposExtras: [
      { id: 'conservacao', rotulo: 'Estado de conservação', tipo: 'selecao', opcoes: ['Bom', 'Regular', 'Ruim', 'Sucata'], secao: 'conclusao', obrigatorio: true },
      { id: 'destinacao', rotulo: 'Destinação sugerida', tipo: 'selecao', opcoes: ['Reaproveitamento de peças', 'Leilão', 'Doação', 'Descarte ambientalmente adequado'], secao: 'conclusao', obrigatorio: true },
      { id: 'aquisicao', rotulo: 'Ano de aquisição (aprox.)', tipo: 'texto', opcoes: [], secao: 'identificacao', obrigatorio: false },
    ],
    encaminhamento: 'Encaminha-se ao Setor de Patrimônio para as providências de baixa do bem, conforme as normas internas aplicáveis.',
    assinaturasExtras: ['Responsável pelo setor de origem'],
  },
  {
    id: 'garantia', ordem: 3, nome: 'Encaminhamento para garantia / assistência', descricao: 'Registra o defeito e os dados da compra para acionar a garantia ou a assistência técnica.',
    titulo: 'Laudo Técnico para Garantia', subtitulo: 'Encaminhamento de equipamento à assistência técnica', rotuloNumero: 'Laudo nº',
    secoes: { ...SECOES_BASE(), servicos: sec(false, 'Serviços executados'), pecas: sec(true, 'Componentes com defeito'), recomendacoes: sec(false, 'Recomendações') },
    testes: TESTES_BASE,
    conclusoes: ['garantia'], conclusaoPadrao: 'garantia',
    textos: { justificativa: 'Defeito constatado em equipamento dentro do prazo de garantia. Não foram realizadas intervenções que comprometam a garantia do fabricante.' },
    camposExtras: [
      { id: 'fornecedor', rotulo: 'Fornecedor / assistência técnica', tipo: 'texto', opcoes: [], secao: 'identificacao', obrigatorio: true },
      { id: 'notafiscal', rotulo: 'Nota fiscal nº', tipo: 'texto', opcoes: [], secao: 'identificacao', obrigatorio: false },
      { id: 'datacompra', rotulo: 'Data da compra', tipo: 'data', opcoes: [], secao: 'identificacao', obrigatorio: false },
      { id: 'garantiaate', rotulo: 'Garantia válida até', tipo: 'data', opcoes: [], secao: 'identificacao', obrigatorio: false },
      { id: 'protocolo', rotulo: 'Protocolo de atendimento do fornecedor', tipo: 'texto', opcoes: [], secao: 'conclusao', obrigatorio: false },
    ],
    encaminhamento: 'Solicita-se o acionamento da garantia junto ao fornecedor indicado.',
    assinaturasExtras: [],
  },
  {
    id: 'atendimento', ordem: 4, nome: 'Registro de atendimento', descricao: 'Versão curta para atendimentos do dia a dia: problema, o que foi feito e situação final.',
    titulo: 'Registro de Atendimento Técnico', subtitulo: 'Suporte e manutenção de informática', rotuloNumero: 'Atendimento nº',
    secoes: { ...SECOES_BASE(), testes: sec(false, 'Testes realizados'), coleta: sec(false, 'Dados coletados automaticamente'), achados: sec(false, 'Achados automáticos'), analise: sec(true, 'Diagnóstico'), diagnostico: sec(false, 'Diagnóstico'), pecas: sec(false, 'Peças'), recomendacoes: sec(false, 'Recomendações'), conclusao: sec(true, 'Situação final') },
    testes: [],
    conclusoes: ['reparado', 'sem_defeito', 'aguardando_peca'], conclusaoPadrao: 'reparado',
    textos: {}, camposExtras: [], encaminhamento: '', assinaturasExtras: ['Usuário / solicitante (ciência)'],
  },
  {
    id: 'pecas', ordem: 5, nome: 'Requisição de peças', descricao: 'Justifica tecnicamente a aquisição de peças ou componentes.',
    titulo: 'Laudo Técnico para Aquisição de Peças', subtitulo: 'Manutenção de equipamento de informática', rotuloNumero: 'Laudo nº',
    secoes: { ...SECOES_BASE(), servicos: sec(false, 'Serviços executados'), pecas: sec(true, 'Peças necessárias'), recomendacoes: sec(false, 'Recomendações') },
    testes: TESTES_BASE,
    conclusoes: ['aguardando_peca'], conclusaoPadrao: 'aguardando_peca',
    textos: { justificativa: 'A substituição das peças relacionadas restabelece o funcionamento do equipamento de patrimônio nº {patrimonio}, sendo o reparo tecnicamente viável e economicamente vantajoso.' },
    camposExtras: [
      { id: 'estimativa', rotulo: 'Estimativa de custo', tipo: 'texto', opcoes: [], secao: 'conclusao', obrigatorio: false },
      { id: 'urgencia', rotulo: 'Urgência', tipo: 'selecao', opcoes: ['Baixa', 'Média', 'Alta – serviço parado'], secao: 'conclusao', obrigatorio: true },
    ],
    encaminhamento: 'Solicita-se a aquisição das peças relacionadas acima.',
    assinaturasExtras: ['Chefia do setor de TI'],
  },
];

function sanitizeModelo(b, base = {}) {
  b = b && typeof b === 'object' ? b : {};
  const sb = b.secoes || {};
  const secoes = {};
  for (const k of SECOES) {
    const s = sb[k] || (base.secoes || {})[k] || {};
    secoes[k] = { on: s.on !== false, titulo: txt(s.titulo, 80) || (SECOES_BASE()[k] || {}).titulo || k };
  }
  const conclusoes = (Array.isArray(b.conclusoes) ? b.conclusoes : []).filter(c => mLaudos().CONCLUSOES.includes(c) && c).filter((c, i, a) => a.indexOf(c) === i);
  if (!conclusoes.length) conclusoes.push(...mLaudos().CONCLUSOES.filter(Boolean));
  const textos = {};
  for (const k of TEXTOS_MODELO) textos[k] = txt((b.textos || {})[k], 4000);
  const ids = new Set();
  const camposExtras = (Array.isArray(b.camposExtras) ? b.camposExtras : []).slice(0, 20).map((c, i) => {
    let id = String((c && c.id) || '').toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 30) || 'campo' + (i + 1);
    while (ids.has(id)) id += '_';
    ids.add(id);
    return {
      id, rotulo: txt(c && c.rotulo, 80) || 'Campo', tipo: mLaudos().pick(c && c.tipo, TIPOS_CAMPO),
      opcoes: (Array.isArray(c && c.opcoes) ? c.opcoes : []).map(o => txt(o, 80)).filter(Boolean).slice(0, 20),
      secao: mLaudos().pick(c && c.secao, SECOES_CAMPO), obrigatorio: !!(c && c.obrigatorio),
    };
  });
  return {
    nome: txt(b.nome, 80) || 'Modelo sem nome', descricao: txt(b.descricao, 200),
    titulo: txt(b.titulo, 80) || 'Laudo Técnico', subtitulo: txt(b.subtitulo, 120), rotuloNumero: txt(b.rotuloNumero, 30) || 'Laudo nº',
    secoes, testes: (Array.isArray(b.testes) ? b.testes : []).map(t => txt(t, 120)).filter(Boolean).slice(0, 30),
    conclusoes, conclusaoPadrao: conclusoes.includes(b.conclusaoPadrao) ? b.conclusaoPadrao : '',
    textos, camposExtras, encaminhamento: txt(b.encaminhamento, 2000),
    assinaturasExtras: (Array.isArray(b.assinaturasExtras) ? b.assinaturasExtras : []).map(t => txt(t, 80)).filter(Boolean).slice(0, 4),
    ativo: b.ativo !== false, ordem: Math.max(0, Math.min(9999, parseInt(b.ordem, 10) || 100)),
  };
}

async function seedModelos() {
  for (const m of MODELOS_PADRAO) {
    const f = path.join(MDIR, m.id + '.json');
    if (!fs.existsSync(f)) await writeJsonAtomic(f, { id: m.id, padrao: true, ...sanitizeModelo(m), criadoEm: new Date().toISOString() });
  }
}
async function listModelos() {
  const out = [];
  for (const n of await fsp.readdir(MDIR)) {
    if (!n.endsWith('.json') || !MID_RE.test(n.slice(0, -5))) continue;
    try { out.push(JSON.parse(await fsp.readFile(path.join(MDIR, n), 'utf8'))); } catch { /* ignora */ }
  }
  return out.sort((a, b) => (a.ordem - b.ordem) || a.nome.localeCompare(b.nome));
}

async function modeloRoute(req, res, url, id, acao) {
  if (!canRead(req, url)) { req.resume(); return json(res, 401, { erro: 'Token de leitura necessário.' }); }
  const ip = ipOf(req);
  if (!id) {
    if (req.method === 'GET') return json(res, 200, await listModelos());
    if (req.method === 'POST') {
      let body;
      try { body = await readJsonBody(req, 200000); } catch { return json(res, 400, { erro: 'Dados inválidos.' }); }
      const nid = 'm' + crypto.randomBytes(4).toString('hex');
      const m = { id: nid, padrao: false, ...sanitizeModelo(body), criadoEm: new Date().toISOString() };
      await writeJsonAtomic(path.join(MDIR, nid + '.json'), m);
      await audit({ acao: 'modelo_criado', modelo: nid, nome: m.nome, ip });
      return json(res, 201, m);
    }
    return json(res, 405, { erro: 'Método não permitido.' });
  }
  if (!MID_RE.test(id)) { req.resume(); return json(res, 400, { erro: 'id de modelo inválido' }); }
  const file = path.join(MDIR, id + '.json');
  const atual = JSON.parse(await fsp.readFile(file, 'utf8').catch(() => 'null'));
  if (!atual) { req.resume(); return json(res, 404, { erro: 'Modelo não encontrado.' }); }
  if (acao === 'restaurar' && req.method === 'POST') {
    const orig = MODELOS_PADRAO.find(m => m.id === id);
    if (!orig) return json(res, 400, { erro: 'Só modelos padrão podem ser restaurados.' });
    const m = { id, padrao: true, ...sanitizeModelo(orig), criadoEm: atual.criadoEm, atualizadoEm: new Date().toISOString() };
    await writeJsonAtomic(file, m);
    await audit({ acao: 'modelo_restaurado', modelo: id, ip });
    return json(res, 200, m);
  }
  if (acao) return json(res, 404, { erro: 'Rota não encontrada.' });
  if (req.method === 'GET') return json(res, 200, atual);
  if (req.method === 'PUT') {
    let body;
    try { body = await readJsonBody(req, 200000); } catch { return json(res, 400, { erro: 'Dados inválidos.' }); }
    const m = { id, padrao: !!atual.padrao, ...sanitizeModelo(body, atual), criadoEm: atual.criadoEm, atualizadoEm: new Date().toISOString() };
    await writeJsonAtomic(file, m);
    await audit({ acao: 'modelo_atualizado', modelo: id, ip });
    return json(res, 200, m);
  }
  if (req.method === 'DELETE') {
    if (atual.padrao) return json(res, 400, { erro: 'Modelos padrão não podem ser excluídos. Desative ou restaure.' });
    await fsp.rename(file, file + '.removido');
    await audit({ acao: 'modelo_removido', modelo: id, nome: atual.nome, ip });
    return json(res, 200, { ok: true });
  }
  json(res, 405, { erro: 'Método não permitido.' });
}

Object.assign(module.exports, {
  MID_RE, modeloRoute, sanitizeModelo, seedModelos,
});
