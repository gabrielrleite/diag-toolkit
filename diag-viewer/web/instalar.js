'use strict';
// ================================================================== instalar como app (celular e computador)
// A Central diag é um PWA: manifest.webmanifest + service worker (sw.js). Instalada, abre como app (tela cheia,
// ícone na tela inicial) e a parte das impressoras funciona sem conexão (offline.js).
// Os navegadores só instalam como app (e só abrem sem servidor) em HTTPS ou localhost.
const INST = { prompt: null };
const ehApp = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const ehIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const ehAndroid = () => /android/i.test(navigator.userAgent);
const ehCelular = () => ehIOS() || ehAndroid() || matchMedia('(max-width: 700px)').matches;
const lerFlag = k => { try { return localStorage.getItem(k); } catch { return null; } };
const gravarFlag = (k, v) => { try { localStorage.setItem(k, v); } catch { /* sem storage */ } };

window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); INST.prompt = e; atualizarInstalar(); });
window.addEventListener('appinstalled', () => { INST.prompt = null; gravarFlag('appInstalado', '1'); atualizarInstalar(); });

function atualizarInstalar() {
  const b = document.getElementById('btnInstalar');
  if (APP) { if (b) b.hidden = true; const ja0 = document.getElementById('instAviso'); if (ja0) ja0.remove(); return; } // já é o app Android
  if (b) b.hidden = ehApp() || location.protocol === 'file:';
  // no celular, um aviso (uma vez, dispensável) no topo do conteúdo
  const ja = document.getElementById('instAviso');
  const mostrar = ehCelular() && !ehApp() && location.protocol !== 'file:' && !lerFlag('instalarDispensado') && !lerFlag('appInstalado');
  if (!mostrar) { if (ja) ja.remove(); return; }
  if (ja) return;
  const main = document.querySelector('main');
  if (!main) return;
  const d = document.createElement('div');
  d.id = 'instAviso'; d.className = 'inst-aviso noprint';
  d.innerHTML = `<img src="icons/icon-192.png" alt="" width="40" height="40">
    <div><b>${ehAndroid() ? 'Instale o app da Central diag' : 'Instale a Central diag no celular'}</b><br><small>${ehAndroid() ? 'App Android: abre em tela cheia e funciona sem conexão, mesmo fora da rede do servidor.' : 'Abre como app, e impressoras, SELBs e suprimentos funcionam mesmo sem conexão.'}</small></div>
    <div class="inst-acoes"><button type="button" class="btn small" id="instSim">Instalar</button><button type="button" class="btn ghost small" id="instNao">Agora não</button></div>`;
  main.prepend(d);
  d.querySelector('#instSim').onclick = () => instalarApp();
  d.querySelector('#instNao').onclick = () => { gravarFlag('instalarDispensado', '1'); d.remove(); };
}

async function instalarApp() {
  if (ehAndroid()) return ajudaInstalar(); // Android: o app (APK) funciona melhor que o atalho do navegador
  if (INST.prompt) {
    const p = INST.prompt; INST.prompt = null;
    p.prompt();
    const r = await p.userChoice.catch(() => null);
    if (r && r.outcome === 'accepted') gravarFlag('appInstalado', '1');
    atualizarInstalar();
    return;
  }
  ajudaInstalar();
}

// passo a passo conforme o aparelho (quando o navegador não oferece o botão de instalar direto)
function ajudaInstalar() {
  const endereco = location.origin + location.pathname.replace(/index\.html$/, '');
  const seguro = window.isSecureContext;
  const passos = ehIOS()
    ? ['Abra este endereço no <b>Safari</b> (no iPhone, só o Safari instala).', 'Toque em <b>Compartilhar</b> (quadrado com a seta para cima).', 'Toque em <b>Adicionar à Tela de Início</b> e depois em <b>Adicionar</b>.']
    : ehAndroid()
      ? ['Abra este endereço no <b>Chrome</b>.', 'Toque no menu <b>⋮</b> (canto superior direito).', 'Toque em <b>Instalar app</b> (ou <b>Adicionar à tela inicial</b> → <b>Instalar</b>).']
      : ['No <b>Chrome</b> ou <b>Edge</b>: clique no ícone de instalar na barra de endereço (monitor com seta), ou menu <b>⋮</b> → <b>Instalar Central diag</b>.', 'No celular: abra o endereço abaixo e siga o passo a passo que aparece lá.'];
  const d = document.createElement('dialog');
  d.className = 'dlg dlg-largo';
  // Android: app próprio (APK), que abre sem servidor e sem barra do navegador, mesmo em http
  if (ehAndroid()) {
    d.innerHTML = `<h2>App Android da Central diag</h2>
      <p>O app abre em <b>tela cheia</b> e <b>funciona sem conexão</b>, mesmo fora do Wi-Fi da rede: Entregas, Locais, SELBs, Impressoras, Suprimentos e Estoque com a cópia salva; o que você fizer é enviado quando o servidor responder. A interface se atualiza sozinha quando conecta ao servidor.</p>
      <ol class="inst-passos"><li>Toque em <b>Baixar o app</b> (arquivo <code>central-diag.apk</code>).</li>
        <li>Abra o arquivo baixado. Se o Android pedir, permita <b>instalar apps desta fonte</b> (o app não é da Play Store).</li>
        <li>Abra o app <b>Central diag</b>, informe o endereço do servidor (<code>${esc(location.origin)}</code>) e o token de leitura.</li></ol>
      <div class="dlg-actions"><button type="button" class="btn ghost" id="instOk">Fechar</button><a class="btn" href="app/central-diag.apk" id="instApk">${IC('download')}Baixar o app</a></div>`;
    document.body.appendChild(d);
    d.addEventListener('close', () => d.remove());
    d.querySelector('#instOk').onclick = () => d.close();
    d.querySelector('#instApk').onclick = () => gravarFlag('instalarDispensado', '1');
    d.showModal();
    return;
  }
  d.innerHTML = `<h2>Instalar a Central diag</h2>
    <p>Instalada, ela abre como um app (ícone na tela inicial, tela cheia). <b>Impressoras, SELBs e Suprimentos</b> funcionam mesmo sem conexão com o servidor: o que você alterar fica guardado e é enviado quando a conexão voltar.</p>
    <ol class="inst-passos">${passos.map(x => `<li>${x}</li>`).join('')}</ol>
    <label>Endereço para abrir no celular <span class="inst-end"><input id="instEnd" value="${esc(endereco)}" readonly><button type="button" class="btn ghost small" id="instCopiar">Copiar</button></span></label>
    ${seguro ? '' : `<div class="inst-alerta"><b>Atenção: este endereço é http (sem cadeado).</b> Nele o navegador só cria um atalho: o app precisa do servidor para abrir e o modo offline funciona só com a página já aberta.
      Para instalar de verdade, a Central precisa ser acessada por <b>HTTPS</b>.
      ${ehIOS() ? '' : `<br>Alternativa no <b>Android</b> (Chrome): abra <code>chrome://flags</code>, procure <b>Insecure origins treated as secure</b>, adicione <code>${esc(location.origin)}</code>, ative (<b>Enabled</b>) e toque em <b>Relaunch</b>. Depois volte aqui e instale.`}</div>`}
    <div class="dlg-actions"><button type="button" class="btn" id="instOk">Entendi</button></div>`;
  document.body.appendChild(d);
  d.addEventListener('close', () => d.remove());
  d.querySelector('#instOk').onclick = () => d.close();
  d.querySelector('#instCopiar').onclick = async e => {
    const i = d.querySelector('#instEnd');
    try { await navigator.clipboard.writeText(i.value); } catch { i.select(); document.execCommand && document.execCommand('copy'); }
    e.target.textContent = 'Copiado';
  };
  d.showModal();
}

// ---------------------------------------------------------------- dentro do app Android
// endereço do servidor (salvo no app): pedido na primeira vez e no botão "Servidor" do menu
function configurarServidorApp(primeiraVez = false) {
  const d = document.createElement('dialog');
  d.className = 'dlg';
  d.innerHTML = `<form method="dialog"><h2>${primeiraVez ? 'Bem-vindo à Central diag' : 'Servidor da Central diag'}</h2>
    <p>${primeiraVez ? 'Informe o endereço do servidor (o mesmo que vocês abrem no navegador). ' : ''}O app guarda uma cópia dos dados e funciona sem conexão; quando o servidor responder, envia o que foi feito e atualiza a interface.</p>
    <label>Endereço do servidor <input id="apSrv" value="${esc(srv.base.replace(/\/$/, ''))}" placeholder="http://192.168.0.2" inputmode="url" autocapitalize="off" autocomplete="off"></label>
    <p class="muted" id="apMsg"></p>
    ${primeiraVez ? '' : `<p class="muted"><small>App versão ${esc(DiagApp.versao())} · <button type="button" class="linklike" id="apVer">procurar atualização</button></small></p>`}
    <div class="dlg-actions">${primeiraVez ? '' : '<button class="btn ghost" value="x" formnovalidate>Cancelar</button>'}<button class="btn" value="ok" id="apOk">Testar e salvar</button></div></form>`;
  document.body.appendChild(d);
  d.querySelector('#apOk').addEventListener('click', async e => {
    e.preventDefault();
    let u = d.querySelector('#apSrv').value.trim();
    if (!u) return;
    if (!/^https?:\/\//i.test(u)) u = 'http://' + u;
    u = u.replace(/\/+$/, '') + '/';
    const msg = d.querySelector('#apMsg');
    msg.textContent = 'Testando…';
    try {
      const r = await (typeof DiagApp.http === 'function' ? viaApp(u + 'api/info', { signal: AbortSignal.timeout(6000) }) : fetch(u + 'api/info', { signal: AbortSignal.timeout(6000), cache: 'no-store' }));
      if (!r.ok) throw new Error('HTTP ' + r.status);
      await r.json();
    } catch (err) {
      msg.innerHTML = `<span class="err">O servidor não respondeu (${esc(err.message)}). Confira o endereço e se o celular está no Wi-Fi da rede.</span> <button class="linklike" id="apMesmo">salvar mesmo assim</button>`;
      d.querySelector('#apMesmo').onclick = ev => { ev.preventDefault(); DiagApp.definirServidor(u); location.reload(); };
      return;
    }
    DiagApp.definirServidor(u);
    location.reload();
  });
  if (d.querySelector('#apVer')) d.querySelector('#apVer').onclick = ev => { ev.preventDefault(); DiagApp.verificarAtualizacao(); ev.target.textContent = 'procurando… (avisa se houver)'; };
  d.addEventListener('cancel', ev => { if (primeiraVez) ev.preventDefault(); });
  d.addEventListener('close', () => d.remove());
  d.showModal();
}
// o app baixou arquivos novos da interface: avisa para recarregar
window.appAtualizado = () => {
  if (document.getElementById('appNovo')) return;
  const t = document.createElement('div');
  t.id = 'appNovo'; t.className = 'app-novo noprint';
  t.innerHTML = `<span>Nova versão da Central diag baixada.</span><button class="btn small" type="button">Recarregar</button>`;
  t.querySelector('button').onclick = () => location.reload();
  document.body.appendChild(t);
};
// o app baixou do servidor uma versão nova dele mesmo (APK). Se ele já se atualiza sozinho, só avisa (aplica ao
// sair do app); senão, oferece instalar por cima (o Android confirma; os dados ficam)
window.appNovaVersao = (nome, sozinho) => {
  if (document.getElementById('appApk')) return;
  const t = document.createElement('div');
  t.id = 'appApk'; t.className = 'app-novo noprint';
  t.innerHTML = sozinho
    ? `<span>App ${esc(nome)} baixado: atualiza sozinho quando você sair do app.</span><button class="btn small" type="button">Atualizar agora</button><button class="btn ghost small" type="button" aria-label="Fechar">OK</button>`
    : `<span>Atualização do app (versão ${esc(nome)}) pronta.</span><button class="btn small" type="button">Atualizar</button><button class="btn ghost small" type="button" aria-label="Depois">Depois</button>`;
  const [inst, dep] = t.querySelectorAll('button');
  inst.onclick = () => { DiagApp.instalarAtualizacao(); t.remove(); };
  dep.onclick = () => t.remove();
  document.body.appendChild(t);
};
// o Android vai pedir a permissão para o app instalar a própria atualização (só na 1ª vez)
window.appPedePermissao = () => {
  const t = document.createElement('div');
  t.className = 'app-novo noprint';
  t.innerHTML = '<span>Na tela seguinte, ligue <b>Permitir desta fonte</b> e volte para o app: a atualização continua sozinha (sem baixar nada).</span>';
  document.body.appendChild(t); setTimeout(() => t.remove(), 15000);
};
window.appAvisoInstalacao = msg => alert('A atualização do app não foi instalada: ' + msg + '. Ela será oferecida de novo na próxima vez que o app conectar ao servidor.');
// app 1.2 (ainda sem o atualizador): a interface, que já chega sozinha, oferece a versão nova pelo servidor
// (a partir da 1.4 o próprio app baixa e instala: este aviso não aparece)
async function verificarAppAntigo() {
  const atual = parseInt(String(DiagApp.versao()).split('.')[1], 10) || 0;
  if (typeof DiagApp.instalarAtualizacao === 'function' || atual >= 4 || !srv.base) return;
  if (+lerFlag('appAntigoDepois') > Date.now()) return; // "Depois": pergunta de novo amanhã
  const r = await api('app/versao.json').catch(() => null);
  const v = r && r.ok ? await r.json().catch(() => null) : null;
  if (!v || !(v.versaoCodigo > atual) || document.getElementById('appApk')) return;
  const t = document.createElement('div');
  t.id = 'appApk'; t.className = 'app-novo noprint';
  t.innerHTML = `<span>Este app (${esc(DiagApp.versao())}) ainda não se atualiza sozinho: instale a ${esc(v.versaoNome)} <b>uma última vez</b> pelo arquivo. Depois dela, as atualizações chegam pelo próprio app, sem baixar nada.</span><button class="btn small" type="button">Baixar ${esc(v.versaoNome)}</button><button class="btn ghost small" type="button">Depois</button>`;
  const [at, dep] = t.querySelectorAll('button');
  at.onclick = () => { DiagApp.abrirNoNavegador(srv.base + 'app/central-diag.apk'); t.innerHTML = '<span>Baixando… abra o arquivo e toque em <b>Atualizar</b> (os dados ficam).</span>'; setTimeout(() => t.remove(), 12000); };
  dep.onclick = () => { gravarFlag('appAntigoDepois', String(Date.now() + 86400000)); t.remove(); };
  document.body.appendChild(t);
}
function iniciarApp() {
  if (!APP) return;
  setTimeout(() => verificarAppAntigo(), 4000);
  const pe = document.querySelector('.side-pe');
  if (pe && !document.getElementById('btnServidorApp')) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'btn ghost instalar-btn'; b.id = 'btnServidorApp';
    b.title = 'Endereço do servidor do app'; b.setAttribute('aria-label', 'Servidor');
    b.innerHTML = `${IC('raio')}<span>Servidor</span>`;
    b.onclick = () => configurarServidorApp();
    pe.appendChild(b);
  }
  if (!srv.base) configurarServidorApp(true);
}

document.addEventListener('DOMContentLoaded', () => {
  const b = document.getElementById('btnInstalar');
  if (b) b.addEventListener('click', instalarApp);
  atualizarInstalar();
  iniciarApp();
});
if (document.readyState !== 'loading') { const b = document.getElementById('btnInstalar'); if (b) b.addEventListener('click', instalarApp); atualizarInstalar(); iniciarApp(); }
