'use strict';
/*
  Erros pelo painel web da impressora: o monitor busca a página de status (o caminho da marca, ajustável) e procura
  no texto visível as mensagens de erro em português, inglês e espanhol (atolamento, sem papel, tampa aberta, sem
  tinta, caixa de manutenção cheia, chamada de serviço...). Complementa o SNMP (snmp.interpretarEstado), que é a
  fonte principal; o painel pega o que a impressora mostra e não informa pela rede.
  Para não confundir histórico/contadores com erro atual, linhas de contagem ("Atolamentos: 3", "Jam count") e de
  registro (log, histórico) são ignoradas.
*/

// texto visível da página (HTML ou XML), sem scripts/estilos, uma linha por bloco
function textoVisivel(buf, tipo = '') {
  // codificação: a do cabeçalho; sem ela, UTF-8 se for válido, senão Latin-1 (páginas antigas, como as da Ricoh)
  let t;
  if (!Buffer.isBuffer(buf)) t = String(buf || '');
  else if (/charset=(iso-8859-1|latin1|windows-1252)/i.test(tipo)) t = buf.toString('latin1');
  else { t = buf.toString('utf8'); if (t.includes('\ufffd') && !/charset=utf-?8/i.test(tipo) && !buf.includes(Buffer.from([0xef, 0xbf, 0xbd]))) t = buf.toString('latin1'); }
  t = t.replace(/<(script|style|noscript)[\s\S]*?<\/\1>/gi, ' ').replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(br|\/p|\/div|\/tr|\/li|\/h\d|\/td|\/th|\/dt|\/dd|\/option)[^>]*>/gi, '\n')
    // XML do painel (ex.: HP): o nome das marcações também diz o estado (<StatusCategory>jam</StatusCategory>)
    .replace(/<([a-z:]*(?:status|category|state|alert)[a-z]*)[^>]*>([^<]{1,80})<\/\1>/gi, '\n$1 $2\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n));
  return t.split(/\n+/).map(l => l.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n');
}

// mensagens de erro (ordem importa: a primeira que casar define o código da linha)
const REGRAS = [
  ['atolamento', 'Atolamento de papel', 'critico', /atolament|atasco|obstru[çc][ãa]o de papel|paper\s*jam|\bjam(med)?\b|papierstau/i],
  ['sem_papel', 'Sem papel', 'critico', /sem papel|falta de papel|carregue (o )?papel|coloque papel|abaste[çc]a .*papel|out of paper|paper (is )?out|load paper|no paper|sin papel|cargue papel|tray empty|bandeja vazia/i],
  ['tampa_aberta', 'Porta/tampa aberta', 'critico', /(tampa|porta|cobertura|unidade do scanner)[^.\n]{0,30}abert|(cover|door|lid)[^.\n]{0,20}open|open[^.\n]{0,10}(cover|door)|cubierta abierta|puerta abierta/i],
  ['caixa_cheia', 'Caixa de manutenção cheia', 'critico', /(caixa|bandeja) de manuten[çc][ãa]o[^.\n]{0,40}(cheia|fim|substitu|trocar)|maintenance box[^.\n]{0,40}(full|replace|end)|ink pad[^.\n]{0,30}(end|full)|almofada[^.\n]{0,30}(fim|cheia)|caja de mantenimiento[^.\n]{0,30}(llena|reempl)/i],
  ['sem_toner', 'Sem tinta/toner', 'critico', /(substitu|troque|trocar)[^.\n]{0,25}(cartucho|toner|tinta|reservat)|sem (tinta|toner)|fim d[ao] (tinta|toner)|(ink|toner)[^.\n]{0,15}(empty|expended|out\b|depleted)|replace[^.\n]{0,20}(ink|toner|cartridge)|reemplace[^.\n]{0,20}(cartucho|t[óo]ner|tinta)|sin (tinta|t[óo]ner)/i],
  ['cartucho', 'Problema no cartucho/suprimento', 'critico', /cartucho[^.\n]{0,30}(n[ãa]o (reconhecido|detectado|instalado)|ausente|incorreto)|(cartridge|supply)[^.\n]{0,30}(not (recognized|detected|installed)|missing|incompatible)/i],
  ['servico', 'Erro da impressora / chamar assistência', 'critico', /erro (da|de) impressora|printer error|chamad[ao] de servi[çc]o|service (call|required|error)|assist[êe]ncia t[ée]cnica|contate o suporte|error (code )?[a-z]?-?\d{2,}|c[óo]digo de erro|erro [a-z]?-?\d{2,}|sc\d{3}/i],
  ['toner_baixo', 'Tinta/toner baixo', 'aviso', /(tinta|toner)[^.\n]{0,15}(baixo|baixa|acabando|no fim)|n[íi]vel baixo|(ink|toner)[^.\n]{0,15}(low|is low)|low (ink|toner)|(tinta|t[óo]ner) bajo/i],
  ['caixa_quase_cheia', 'Caixa de manutenção quase cheia', 'aviso', /(caixa|bandeja) de manuten[çc][ãa]o[^.\n]{0,40}(quase|perto do fim)|maintenance box[^.\n]{0,30}(near|almost)/i],
  ['pouco_papel', 'Pouco papel', 'aviso', /pouco papel|papel (baixo|acabando)|paper (low|is low)|low paper|poco papel/i],
  // offline: só a impressora em si ("Impressora offline", "Status: Offline"), não um acessório desconectado
  ['offline', 'Impressora offline/pausada', 'aviso', /(impressora|printer|equipamento|dispositivo|status)[^.\n]{0,25}(off-?line|pausad[ao]|paused)|^\s*(off-?line|pausad[ao]|paused)\s*\.?$/i],
];
// linhas que falam de contagem/histórico, não do estado de agora
// (inclui rótulos de tabela, "Atolamentos de papel:", cujo valor vem na linha de baixo, e plurais de contagem)
const IGNORAR = /contador|contagem|count|n[úu]mero de|hist[óo]ric|history|\blog\b|registro de|total de|vezes|\batolamentos\b|\bjams\b|:\s*$|:\s*\d+\s*$|=\s*\d+\s*$|\b(ok|normal|pronta|ready|dispon[íi]vel|available|idle|sleep|em espera|ocioso|sin error|no error|sem erro)\b\s*$/i;

// acessórios e recursos à parte (leitor de cartão, fax, Wi-Fi, USB, Bluetooth, NFC...): a mensagem deles não é erro de
// impressão (ex.: "Leitor de cartão desconectado"); vale para o painel e para os alertas por SNMP (snmp.js)
const ACESSORIO = /leitor de cart|card ?reader|ic ?card|cart[ãa]o (ic|de proximidade|de acesso)|\bnfc\b|proximity|crach[áa]|autentica[çc]|\bfax\b|wi-?fi|wireless|\bwlan\b|sem fio|bluetooth|\busb\b|pen ?-?drive|mem[óo]ria (externa|usb)|cart[ãa]o (de mem[óo]ria|sd)|memory card|\bsd card|e-?mail|smtp|\bldap\b|scan to|digitaliza[çc][ãa]o para|pasta de rede|smb|ftp|ntp|rel[óo]gio|clock|firmware|atualiza[çc][ãa]o dispon/i;
const ehAcessorio = t => ACESSORIO.test(String(t || ''));

function errosNoTexto(texto) {
  const erros = [], vistos = new Set();
  for (const linha of String(texto || '').split('\n')) {
    if (linha.length > 300 || IGNORAR.test(linha) || ehAcessorio(linha)) continue;
    for (const [codigo, rotulo, gravidade, re] of REGRAS) {
      if (!re.test(linha)) continue;
      if (!vistos.has(codigo)) { vistos.add(codigo); erros.push({ origem: 'painel', codigo, texto: rotulo, gravidade, detalhe: linha.slice(0, 200) }); }
      break;
    }
  }
  return erros;
}

// página de status de cada marca (ajustável em Impressoras › Status › "Página de status por marca"); a confirmar em cada modelo
const STATUS_PADRAO = {
  HP: '/DevMgmt/ProductStatusDyn.xml',
  Epson: '/PRESENTATION/ADVANCED/INFO_PRTINFO/TOP',
  Brother: '/general/status.html',
  Ricoh: '/web/guest/pt/websys/webArch/getStatus.cgi',
};

module.exports = { textoVisivel, errosNoTexto, ehAcessorio, STATUS_PADRAO, REGRAS };
