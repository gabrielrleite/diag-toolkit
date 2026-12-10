'use strict';
/*
  Ficha dos equipamentos (patrimônio): identificação, local, hardware em listas (discos, memórias, vídeo,
  monitores, placas de rede — o servidor grava um resumo no campo de texto antigo), rede (IP fixo ou DHCP),
  software, garantia, foto da plaqueta e atendimentos. Toda alteração entra no histórico (campo: antes → depois).
  Trocar o número (POST .../patrimonio): a ficha guarda os números antigos (antigos), que continuam achando a ficha
  (GET pelo número antigo, coletas e laudos antigos, etiqueta QR do patrimônio já impressa).
  Dados em DATA/equipamentos.json e DATA/equip-fotos/. Rotas: /api/equipamentos[/:patr][/foto|/servicos[/:id]|/patrimonio].
*/
const fsp = require('fs').promises;
const path = require('path');
const crypto = require('crypto');
const { DATA, audit, ipOf, json, readJsonBody, txt, withLock, writeJsonAtomic } = require('../lib/base');
const mConsulta = () => require('./consulta'); // carregado depois deste (evita ciclo): consultaEquipRoute
const mEtiquetas = () => require('./etiquetas'); // idem: renomearVinculoEquip

// ------------------------------------------------------------------ ficha dos equipamentos (cadastro manual, sem script)
// Cadastrado pelo celular (normalmente escaneando a etiqueta numerada): patrimônio, tipo, marca/modelo, série, local,
// setor, configuração e uma foto da plaqueta. A chave é o patrimônio (sem patrimônio: ETQ-000123, da etiqueta).
const EQUIP_FILE = path.join(DATA, 'equipamentos.json');
const EQUIP_FOTOS = path.join(DATA, 'equip-fotos');
const EQUIP_TIPOS = ['desktop', 'notebook', 'allinone', 'monitor', 'impressora', 'nobreak', 'estabilizador', 'rede', 'projetor', 'tablet', 'outro'];
const EQUIP_SITUACOES = ['uso', 'reserva', 'manutencao', 'baixa'];
const EQUIP_CAMPOS = { marca: 60, modelo: 80, serie: 60, nomePc: 40, local: 40, localNome: 160, setor: 80, responsavel: 80, ramal: 40, usuarioLogin: 60,
  processador: 80, memoria: 200, armazenamento: 300, video: 200, monitor: 300, perifericos: 200,
  rede: 6, ip: 45, mac: 200, ponto: 40, dominio: 60,
  sistema: 60, licencaWin: 60, office: 60, antivirus: 60, programas: 500,
  aquisicao: 10, fornecedor: 120, notaFiscal: 40, garantia: 10, obs: 1000 };
const EQUIP_DATAS = ['aquisicao', 'garantia'];
// Componentes que podem ser vários (2 SSDs, pentes de memória, 2 monitores, cabo + Wi-Fi...). Cada lista gera um
// resumo no campo de texto antigo (armazenamento, memoria, video, monitor, mac), usado na busca, na lista e no histórico.
const EQUIP_LISTAS = {
  discos: { resumo: 'armazenamento', campos: { tipo: ['ssd_nvme', 'ssd_sata', 'hd', 'emmc', 'outro'], cap: 20, modelo: 60, serie: 60, obs: 80 } },
  memorias: { resumo: 'memoria', campos: { cap: 20, tipo: ['', 'ddr3', 'ddr4', 'ddr5', 'lpddr'], freq: 20, obs: 60 } },
  videos: { resumo: 'video', campos: { tipo: ['integrada', 'dedicada'], modelo: 80, mem: 20 } },
  monitores: { resumo: 'monitor', campos: { modelo: 80, pol: 10, patrimonio: 40, serie: 60, conexao: ['', 'hdmi', 'dp', 'vga', 'dvi', 'usbc'] } },
  redes: { resumo: 'mac', campos: { tipo: ['cabo', 'wifi', 'usb'], mac: 20, obs: 60 } },
};
const EQ_TXT = { ssd_nvme: 'SSD NVMe', ssd_sata: 'SSD SATA', hd: 'HD', emmc: 'eMMC', outro: '', ddr3: 'DDR3', ddr4: 'DDR4', ddr5: 'DDR5', lpddr: 'LPDDR',
  integrada: 'integrada', dedicada: 'dedicada', hdmi: 'HDMI', dp: 'DisplayPort', vga: 'VGA', dvi: 'DVI', usbc: 'USB-C', cabo: 'cabo', wifi: 'Wi-Fi', usb: 'USB' };
// "8 GB", "8", "1 TB", "512GB" -> GB (null se não der)
const capGb = s => { const m = /^\s*(\d+(?:[.,]\d+)?)\s*(tb|gb|mb)?\b/i.exec(s || ''); if (!m) return null; const n = parseFloat(m[1].replace(',', '.')); const u = (m[2] || 'gb').toLowerCase(); return u === 'tb' ? n * 1024 : u === 'mb' ? n / 1024 : n; };
const fmtGb = g => (g >= 1024 ? Math.round(g / 1024 * 100) / 100 + ' TB' : Math.round(g * 10) / 10 + ' GB').replace('.', ',');
function limparLista(nome, v) {
  const def = EQUIP_LISTAS[nome];
  return (Array.isArray(v) ? v : []).slice(0, 16).map(x => {
    const o = {};
    for (const [k, r] of Object.entries(def.campos)) {
      const val = txt(x && x[k], Array.isArray(r) ? 20 : r).replace(/[\r\n\t]+/g, ' ').trim();
      o[k] = Array.isArray(r) ? (r.includes(val) ? val : r[0]) : val;
    }
    if (o.mac) o.mac = o.mac.toUpperCase().replace(/-/g, ':');
    return o;
  }).filter(o => Object.entries(o).some(([k, val]) => val && !Array.isArray(def.campos[k])));
}
function resumoLista(nome, l) {
  if (!l.length) return '';
  const j = (...p) => p.filter(Boolean).join(' ');
  if (nome === 'discos') return l.map(d => j(EQ_TXT[d.tipo], d.cap, d.modelo && `(${d.modelo})`) || d.obs || d.serie).join(' + ');
  if (nome === 'memorias') {
    const caps = l.map(m => capGb(m.cap)), tot = caps.every(c => c != null) ? caps.reduce((a, c) => a + c, 0) : null;
    const pecas = l.map(m => j(m.cap, EQ_TXT[m.tipo], m.freq) || m.obs);
    const iguais = pecas.every(x => x === pecas[0]);
    const det = iguais && l.length > 1 ? `${l.length}× ${pecas[0]}` : pecas.join(' + ');
    return tot != null && l.length > 1 ? `${fmtGb(tot)} (${det})` : det;
  }
  if (nome === 'videos') return l.map(v => j(v.modelo || (v.tipo === 'integrada' ? 'Integrada' : 'Dedicada'), v.mem, v.modelo && `(${EQ_TXT[v.tipo]})`)).join(' + ');
  if (nome === 'monitores') return l.map(m => j(m.modelo, m.pol, m.patrimonio && `pat. ${m.patrimonio}`) || m.serie).join(' + ');
  if (nome === 'redes') return l.filter(r => r.mac).map(r => `${r.mac} (${EQ_TXT[r.tipo]})`).join(', ');
  return '';
}
const EQUIP_ROTULOS = { tipo: 'tipo', situacao: 'situação', marca: 'marca', modelo: 'modelo', serie: 'série', nomePc: 'nome do PC', localNome: 'local', setor: 'setor', responsavel: 'responsável',
  ramal: 'ramal', usuarioLogin: 'usuário', processador: 'processador', memoria: 'memória', armazenamento: 'armazenamento', video: 'vídeo', monitor: 'monitor', perifericos: 'periféricos',
  rede: 'tipo de IP', ip: 'IP', mac: 'MAC', ponto: 'ponto de rede', dominio: 'domínio', sistema: 'sistema', licencaWin: 'licença do Windows', office: 'Office', antivirus: 'antivírus', programas: 'programas',
  aquisicao: 'aquisição', fornecedor: 'fornecedor', notaFiscal: 'nota fiscal', garantia: 'garantia', obs: 'observação' };
// atendimentos (o que foi feito no equipamento): "cadastro" = só inventário; "ficha" = alteração da ficha (automático)
const ATD_TIPOS = ['cadastro', 'manutencao', 'reparo', 'instalacao', 'upgrade', 'movimentacao', 'obs'];
const ATD_RESULTADOS = ['', 'ok', 'pendente', 'aguardando_peca', 'sem_conserto'];
function limparAtendimento(b, por, agora) {
  if (!b || typeof b !== 'object' || !ATD_TIPOS.includes(b.tipo)) return null;
  const feitos = [...new Set((Array.isArray(b.feitos) ? b.feitos : []).map(x => txt(x, 60).replace(/[\r\n\t]+/g, ' ').trim()).filter(Boolean))].slice(0, 40);
  const a = { id: crypto.randomBytes(5).toString('hex'), tipo: b.tipo, feitos, texto: txt(b.texto, 3000).replace(/\r/g, '').trim(), pecas: txt(b.pecas, 500).replace(/[\r\n\t]+/g, ' ').trim(),
    resultado: ATD_RESULTADOS.includes(b.resultado) ? b.resultado : '', chamado: txt(b.chamado, 40).replace(/[\r\n\t]+/g, ' ').trim(), tecnico: txt(b.tecnico, 80).replace(/[\r\n\t]+/g, ' ').trim() };
  a.t = /^\d{4}-\d{2}-\d{2}/.test(b.quando || '') && Date.parse(b.quando) <= Date.now() + 86400000 ? new Date(b.quando).toISOString() : agora;
  a.por = por; a.registradoEm = agora;
  if (a.tipo !== 'cadastro' && !a.texto && !a.feitos.length && !a.pecas) return { erro: 'Diga o que foi feito (marque os serviços ou descreva).' };
  return a;
}
const addServico = (item, s) => { item.servicos = (item.servicos || []).concat(s).sort((x, y) => x.t.localeCompare(y.t)).slice(-1000); };
async function lerEquipamentos() { try { const e = JSON.parse(await fsp.readFile(EQUIP_FILE, 'utf8')); return { itens: e.itens || {}, ...(e.removidos ? { removidos: e.removidos } : {}) }; } catch { return { itens: {} }; } }
const chavePatr = v => txt(v, 40).replace(/[\r\n\t/\\]+/g, ' ').replace(/\s+/g, ' ').trim();
// número antigo (patrimônio trocado) -> chave atual da ficha; sem ficha, o próprio número
const chaveAtual = (e, patr) => e.itens[patr] ? patr : ((Object.values(e.itens).find(x => (x.antigos || []).includes(patr)) || {}).patrimonio || patr);
const arqFotoEquip = patr => path.join(EQUIP_FOTOS, crypto.createHash('sha1').update(patr).digest('hex') + '.jpg');
async function equipamentosRoute(req, res, url, patr, acao, sid) {
  const ip = ipOf(req), por = req.acesso && req.acesso.usuario ? req.acesso.usuario.login : '';
  if (patr) { try { patr = chavePatr(decodeURIComponent(patr)); } catch { patr = ''; } if (!patr) { req.resume(); return json(res, 400, { erro: 'Patrimônio inválido.' }); } }
  if (req.method === 'GET') {
    req.resume();
    if (acao === 'foto') {
      const buf = await fsp.readFile(arqFotoEquip(chaveAtual(await lerEquipamentos(), patr))).catch(() => null);
      if (!buf) return json(res, 404, { erro: 'Sem foto.' });
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=60' }); return res.end(buf);
    }
    const e = await lerEquipamentos();
    if (!patr) return json(res, 200, Object.values(e.itens).map(({ servicos, consulta, ...f }) => { const sv = (servicos || []).filter(x => !x.sistema); return { ...f, nServicos: sv.length, ultimoServico: sv.slice(-1)[0] || null, consultaEm: consulta ? consulta.em : null }; }));
    // número antigo (patrimônio trocado): devolve a ficha atual; quem chamou vê o número novo em .patrimonio
    const f = e.itens[patr] || Object.values(e.itens).find(x => (x.antigos || []).includes(patr));
    return f ? json(res, 200, f) : json(res, 404, { erro: 'Equipamento sem ficha.' });
  }
  let b = {};
  if (acao === 'consulta') return mConsulta().consultaEquipRoute(req, res, patr, por, ip);
  if (req.method !== 'DELETE') { try { b = await readJsonBody(req, acao === 'foto' ? 4 * 1048576 : 40000); } catch { return json(res, 400, { erro: 'Dados inválidos (foto grande demais?).' }); } } else req.resume();
  if (!patr) return json(res, 405, { erro: 'Método não permitido.' });
  const out = await withLock('equipamentos', async () => {
    const e = await lerEquipamentos(), agora = new Date().toISOString();
    // foto e atendimentos pelo número antigo (link ou etiqueta antiga) vão para a ficha atual; PUT/DELETE/troca usam o número exato
    if (acao === 'foto' || acao === 'servicos') patr = chaveAtual(e, patr);
    const atual = e.itens[patr];
    if (acao === 'foto') {
      if (!atual) return { code: 404, erro: 'Salve a ficha antes da foto.' };
      if (req.method === 'DELETE') { await fsp.rm(arqFotoEquip(patr), { force: true }); atual.foto = false; }
      else {
        const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(String(b.foto || ''));
        const buf = m && Buffer.from(m[1], 'base64');
        if (!buf || buf.length < 100 || buf[0] !== 0xff || buf[1] !== 0xd8) return { code: 400, erro: 'Foto inválida (envie JPG).' };
        await fsp.mkdir(EQUIP_FOTOS, { recursive: true }); await fsp.writeFile(arqFotoEquip(patr), buf); atual.foto = true;
      }
      atual.atualizadoEm = agora; atual.atualizadoPor = por;
      await writeJsonAtomic(EQUIP_FILE, e);
      return { code: 200, obj: atual, audit: { acao: req.method === 'DELETE' ? 'equip_foto_removida' : 'equip_foto', patrimonio: patr } };
    }
    if (acao === 'patrimonio') {
      // troca o número do patrimônio (digitado errado, plaqueta nova): a ficha muda de chave e leva foto, atendimentos
      // e histórico; o número antigo vai para "antigos". As etiquetas numeradas vinculadas são atualizadas logo depois.
      if (req.method !== 'POST') return { code: 405, erro: 'Método não permitido.' };
      if (!atual) return { code: 404, erro: 'Equipamento sem ficha.' };
      const novoP = chavePatr(b.novo);
      if (!novoP) return { code: 400, erro: 'Informe o número novo.' };
      if (novoP === patr) return { code: 400, erro: 'O número novo é igual ao atual.' };
      const rev = Number.isInteger(b.rev) ? b.rev : null;
      if (rev != null && rev !== (atual.rev || 0)) return { code: 409, erro: 'A ficha foi alterada depois que foi aberta. Recarregue e tente de novo.', extra: { conflito: true, rev: atual.rev || 0, por: atual.atualizadoPor || '', em: atual.atualizadoEm || '' } };
      if (e.itens[novoP]) return { code: 409, erro: `O patrimônio ${novoP} já tem ficha.`, extra: { existe: true, patrimonio: novoP } };
      const dono = Object.values(e.itens).find(x => x !== atual && (x.antigos || []).includes(novoP));
      if (dono) return { code: 409, erro: `O número ${novoP} já foi de outro equipamento (hoje patrimônio ${dono.patrimonio}).`, extra: { existe: true, patrimonio: dono.patrimonio } };
      const item = { ...atual, patrimonio: novoP, antigos: [...new Set([...(atual.antigos || []), patr])].filter(x => x !== novoP),
        rev: (atual.rev || 0) + 1, atualizadoEm: agora, atualizadoPor: por };
      addServico(item, { id: crypto.randomBytes(5).toString('hex'), t: agora, tipo: 'ficha', sistema: true, feitos: [], texto: `Patrimônio alterado: ${patr} → ${novoP}` + (txt(b.motivo, 200).trim() ? ' — ' + txt(b.motivo, 200).trim() : ''), por, registradoEm: agora });
      if (atual.foto) { await fsp.mkdir(EQUIP_FOTOS, { recursive: true }); await fsp.rename(arqFotoEquip(patr), arqFotoEquip(novoP)).catch(() => { item.foto = false; }); }
      delete e.itens[patr]; e.itens[novoP] = item;
      await writeJsonAtomic(EQUIP_FILE, e);
      return { code: 200, obj: item, renomear: [patr, novoP], audit: { acao: 'equip_patrimonio_alterado', patrimonio: novoP, antes: patr } };
    }
    if (acao === 'servicos') {
      if (!atual) return { code: 404, erro: 'Equipamento sem ficha.' };
      if (req.method === 'POST' && !sid) {
        const a = limparAtendimento(b, por, agora);
        if (!a || a.erro) return { code: 400, erro: (a && a.erro) || 'Escolha o tipo de atendimento.' };
        addServico(atual, a);
        if (EQUIP_SITUACOES.includes(b.situacao) && b.situacao !== atual.situacao) atual.situacao = b.situacao;
        await writeJsonAtomic(EQUIP_FILE, e);
        return { code: 201, obj: atual, audit: { acao: 'equip_atendimento', patrimonio: patr, tipo: a.tipo, feitos: a.feitos.length } };
      }
      if (req.method === 'DELETE' && sid) {
        const i = (atual.servicos || []).findIndex(x => x.id === sid);
        if (i < 0) return { code: 404, erro: 'Registro não encontrado.' };
        const [x] = atual.servicos.splice(i, 1);
        await writeJsonAtomic(EQUIP_FILE, e);
        return { code: 200, obj: atual, audit: { acao: 'equip_atendimento_removido', patrimonio: patr, tipo: x.tipo } };
      }
      return { code: 405, erro: 'Método não permitido.' };
    }
    if (req.method === 'PUT') {
      // edição simultânea: o formulário manda a versão (rev) que abriu, ou novo: true; se a ficha mudou (outra pessoa, a
      // consulta do PC), devolve 409 com quem/quando mudou, e o formulário pergunta antes de gravar por cima.
      // Sem rev nem novo (versões antigas da interface), grava como antes.
      const rev = Number.isInteger(b.rev) ? b.rev : null;
      if (atual && (b.novo === true || (rev != null && rev !== (atual.rev || 0)))) {
        return { code: 409, erro: b.novo === true ? 'Este patrimônio já tem ficha (criada enquanto o formulário estava aberto).' : 'A ficha foi alterada depois que o formulário foi aberto.',
          extra: { conflito: true, rev: atual.rev || 0, por: atual.atualizadoPor || '', em: atual.atualizadoEm || '' } };
      }
      // ficha nova parecida com outra (mesmo nº de série, ou o mesmo patrimônio escrito de outro jeito: 026586 / 26586 /
      // 02658-6): pergunta antes de criar uma segunda ficha para o mesmo equipamento
      if (!atual && b.novo === true && !b.ignorarParecida) {
        const cmp = s => String(s || '').toUpperCase().replace(/[^0-9A-Z]/g, '').replace(/^0+/, '');
        const serie = txt(b.serie, 60).trim().toUpperCase();
        const mesmaSerie = x => serie.length >= 4 && String(x.serie || '').trim().toUpperCase() === serie;
        const antigo = x => (x.antigos || []).includes(patr);
        const par = Object.values(e.itens).find(x => antigo(x) || mesmaSerie(x) || (cmp(patr) && cmp(x.patrimonio) === cmp(patr)));
        if (par) return { code: 409, erro: 'Já existe uma ficha parecida.', extra: { parecida: true, patrimonio: par.patrimonio, motivo: antigo(par) ? 'antigo' : mesmaSerie(par) ? 'serie' : 'patrimonio',
          titulo: [par.marca, par.modelo].filter(Boolean).join(' '), local: par.localNome || '' } };
      }
      const f = { patrimonio: patr, tipo: EQUIP_TIPOS.includes(b.tipo) ? b.tipo : 'outro', situacao: EQUIP_SITUACOES.includes(b.situacao) ? b.situacao : 'uso' };
      for (const [k, max] of Object.entries(EQUIP_CAMPOS)) f[k] = txt(b[k], max).replace(k === 'obs' ? /\r/g : /[\r\n\t]+/g, k === 'obs' ? '' : ' ').trim();
      f.nomePc = f.nomePc.toUpperCase(); f.mac = f.mac.toUpperCase();
      // listas de componentes: quando vêm, o texto antigo passa a ser o resumo delas
      for (const [nome, def] of Object.entries(EQUIP_LISTAS)) {
        if (!(nome in b)) { if (atual && atual[nome]) f[nome] = atual[nome]; continue; }
        f[nome] = limparLista(nome, b[nome]);
        f[def.resumo] = txt(resumoLista(nome, f[nome]), EQUIP_CAMPOS[def.resumo]);
      }
      // PC nem sempre tem IP fixo: rede = 'fixo' | 'dhcp' | '' (não informado); "DHCP" escrito no campo IP vira rede automática
      if (/^(dhcp|autom[aá]tico)$/i.test(f.ip)) { f.rede = 'dhcp'; f.ip = ''; }
      if (!['dhcp', 'fixo'].includes(f.rede)) f.rede = '';
      for (const k of EQUIP_DATAS) if (!/^\d{4}-\d{2}-\d{2}$/.test(f[k])) f[k] = '';
      const novo = !atual;
      let atd = null;
      if (b.atendimento) { atd = limparAtendimento(b.atendimento, por, agora); if (atd && atd.erro) return { code: 400, erro: atd.erro }; }
      const item = { ...f, rev: ((atual && atual.rev) || 0) + 1, foto: !!(atual && atual.foto), servicos: (atual && atual.servicos) || [], criadoEm: atual ? atual.criadoEm : agora, criadoPor: atual ? atual.criadoPor : por, atualizadoEm: agora, atualizadoPor: por };
      if (atual && atual.antigos && atual.antigos.length) item.antigos = atual.antigos; // números antigos (troca de patrimônio) continuam achando a ficha
      if (atual && atual.consulta) item.consulta = b.consultaAplicada ? { ...atual.consulta, aplicadaEm: agora, aplicadaPor: por } : atual.consulta;
      // histórico: o cadastro e cada alteração da ficha (campo: antes → depois)
      if (novo) addServico(item, { id: crypto.randomBytes(5).toString('hex'), t: agora, tipo: 'cadastro', sistema: true, feitos: [], texto: 'Ficha criada', por, registradoEm: agora });
      else {
        const mud = Object.keys(EQUIP_ROTULOS).filter(k => String(atual[k] || '') !== String(f[k] || ''))
          .map(k => {
            if (k === 'obs' || k === 'programas') return EQUIP_ROTULOS[k] + ' alterado(a)';
            const v = x => (k === 'rede' ? { dhcp: 'automático (DHCP)', fixo: 'fixo' }[x] : x) || '—';
            return `${EQUIP_ROTULOS[k]}: ${v(atual[k])} → ${v(f[k])}`;
          });
        if (mud.length) addServico(item, { id: crypto.randomBytes(5).toString('hex'), t: agora, tipo: 'ficha', sistema: true, feitos: [], texto: 'Ficha alterada — ' + mud.join('; '), por, registradoEm: agora });
      }
      if (atd && !(novo && atd.tipo === 'cadastro' && !atd.texto)) addServico(item, atd);
      e.itens[patr] = item;
      await writeJsonAtomic(EQUIP_FILE, e);
      return { code: novo ? 201 : 200, obj: e.itens[patr], audit: { acao: novo ? 'equip_cadastrado' : 'equip_alterado', patrimonio: patr, tipo: f.tipo, modelo: [f.marca, f.modelo].filter(Boolean).join(' ') } };
    }
    if (req.method === 'DELETE') {
      if (!atual) return { code: 404, erro: 'Equipamento sem ficha.' };
      // a ficha apagada (com o histórico de atendimentos) fica guardada em removidos, como os SELBs; a foto vai junto para o lixo
      e.removidos = [...(e.removidos || []), { ...atual, removidoEm: agora, removidoPor: por }].slice(-500);
      delete e.itens[patr];
      if (atual.foto) await fsp.rename(arqFotoEquip(patr), arqFotoEquip(patr).replace(/\.jpg$/, `.${Date.now()}.removida.jpg`)).catch(() => {});
      await writeJsonAtomic(EQUIP_FILE, e);
      return { code: 200, obj: { ok: true }, audit: { acao: 'equip_ficha_apagada', patrimonio: patr } };
    }
    return { code: 405, erro: 'Método não permitido.' };
  });
  if (out.renomear) out.obj = { ...out.obj, etiquetas: await mEtiquetas().renomearVinculoEquip(...out.renomear) };
  if (out.audit) await audit({ ...out.audit, ip });
  return json(res, out.code, out.erro ? { erro: out.erro, ...(out.extra || {}) } : out.obj);
}

Object.assign(module.exports, {
  EQUIP_CAMPOS, EQUIP_FILE, EQUIP_LISTAS, EQUIP_TIPOS, addServico, chaveAtual, equipamentosRoute, lerEquipamentos, limparLista, resumoLista,
});
