# Arquitetura da Central diag

Este documento é o mapa do código: o que fica onde, como um pedido percorre o servidor, onde os dados são gravados e as regras que o código segue. O *como usar* de cada função está no [README da Central](../diag-viewer/README.md).

## Visão geral

```
PCs Windows                         Servidor (Docker)                       Navegador / app Android
─────────────                       ─────────────────                       ───────────────────────
diag-scripts/*.ps1  ── .zip ──────▶ diag-viewer/server.js  ◀── API JSON ──  diag-viewer/web/ (interface)
consultar-pc.bat    ── JSON ──────▶   lib/   rotas/                         android/ (WebView com a
                                      DATA_DIR (arquivos JSON)               mesma interface)
impressoras ◀── ping / SNMP ──────    diag-ocr (opcional, TrOCR)
```

| Pasta | O que é |
|---|---|
| `diag-viewer/` | **Central diag**: o servidor (Node.js 22, sem dependências externas) e a interface web (HTML/CSS/JS puro, sem build). |
| `diag-viewer/web/coleta/` | Scripts que os PCs rodam (diagnóstico, remoção de hardware, consulta da config do PC). A Central monta os pacotes .zip com eles. |
| `diag-scripts/` | Cópia dos scripts de coleta para uso avulso (pendrive). **Têm de ser idênticos** aos de `web/coleta/` (o teste `scripts-iguais.test.js` confere). |
| `diag-ocr/` | Serviço opcional de OCR de letra à mão (Python + ONNX Runtime), chamado pelo servidor. |
| `android/` | App Android: WebView com uma cópia da interface, leitura de QR e impressão. |
| `docs/` | Instalação (Portainer) e este documento. |

## Servidor (`diag-viewer/`)

`server.js` só cria o servidor HTTP e encaminha cada pedido para o módulo do assunto. Ordem de um pedido:

1. **CORS do app Android**: só a origem do app (`https://appassets.androidplatform.net`) é liberada.
2. **Rotas públicas** (sem login): `/pc/CODIGO[.zip]` (consulta do PC, protegida pelo código), `/q/tipo/id` (etiquetas QR), `/mapa/ruas/...` (com login ativo, só com a chave do dia `?k=`; limite de imagens novas por IP e por dia), `/app/...`, `/api/info`, `/api/sessao`, `POST /api/coletas` (token de envio) e `/api/assinatura/:ticket` (ticket próprio).
3. **Porteiro da API**: para o resto de `/api/`, `lib/acesso.js › autenticar()` confere a sessão e `usuarios.js › regraDaRota()` diz qual módulo e nível a rota exige (GET = ver, o resto = alterar). Sem permissão: 403 com o motivo.
4. **Rota do assunto** (`rotas/*.js`).
5. **Arquivos estáticos** da interface (`lib/estaticos.js`).

### Módulos

| Arquivo | Responsabilidade |
|---|---|
| `server.js` | Servidor HTTP e roteamento. |
| `lib/base.js` | Constantes do ambiente e pastas de dados, utilidades HTTP (`json`, `readJsonBody`, `SEC`), travas (`withLock`), gravação atômica (`writeJsonAtomic`), auditoria (`audit`), texto (`txt`, `normRec`), `criarZip`. |
| `lib/config.js` | Configurações (interface > variável da stack > padrão), `ciclo()` para tarefas periódicas. |
| `lib/acesso.js` | Login, sessões, permissões, usuários, visitante, consulta da auditoria e do arquivo. |
| `lib/estaticos.js` | Serve `web/`. |
| `rotas/coletas.js` | Recebimento das coletas dos PCs e anexos (de coletas, laudos e folhas). |
| `rotas/laudos.js`, `rotas/modelos.js`, `rotas/assinatura.js` | Laudos (numeração, revisões), modelos de laudo, assinatura digital/física. |
| `rotas/recebimentos.js` | Folhas de recebimento (OCR), entregas manuais assinadas, correção em lote. |
| `rotas/locais.js` | Locais com endereço, categorias, CEP e mapa (Nominatim), textos personalizáveis. |
| `rotas/selbs.js` | Cadastro das impressoras/scanners (SELBs). |
| `rotas/monitor.js` | Ping das impressoras, quedas, pausas e alertas. **Só IPs de impressoras: PCs nunca são pingados.** |
| `rotas/suprimentos.js` | Níveis de tinta/toner e contador de páginas por SNMP, trocas, contadores por período, códigos por modelo, monitoramento intensivo. |
| `rotas/estoque.js` | Estoque de suprimentos e movimentações. |
| `rotas/etiquetas.js` | Etiquetas numeradas (QR em branco), vínculos, serviços. |
| `rotas/equipamentos.js` | Ficha do equipamento (patrimônio), componentes, atendimentos, foto. |
| `rotas/consulta.js` | Consulta da configuração do PC (código de uso único). |
| `rotas/qr.js` | Etiqueta QR abrindo o app Android. |
| `rotas/ocr.js`, `rotas/treino.js` | Repasse ao diag-ocr e modo treinamento. |
| `rotas/coleta-site.js`, `rotas/downloads.js` | Pacote de coleta e downloads personalizados. |
| `rotas/coletores.js`, `coletor-cifra.js` | Unidades (impressoras de outras redes): cadastro, pacote do coletor, envio direto `POST /coletor/:id`, leitura da caixa postal (ntfy) e lista cifrada de volta; envelope AES-256-CBC + HMAC. O coletor fica em `web/coletor/` (PowerShell). |
| `rotas/rede.js` | Varredura de rede sob demanda (nmap ou varredura simples), uma por vez, só faixas internas; cruza com SELBs e fichas; identifica roteadores (SNMP, fabricante, portas) e confere com os confiáveis (MAC ou IP). |
| `rotas/backup.js` | Backup automático diário (zip gravado arquivo por arquivo), cópia para a pasta extra, lista e download (só administrador). |
| `rotas/mapa.js`, `rotas/app.js` | Imagens do mapa (OpenStreetMap) e app Android (APK, manifesto). |
| `usuarios.js` | Contas, senhas (scrypt), sessões e o catálogo de módulos/permissões (`MODULOS`, `regraDaRota`). |
| `consulta-pc.js` | Leitura dos dados enviados pelo PC (ou de uma coleta) e a sugestão para a ficha. |
| `snmp.js` | Cliente SNMP v1/v2c mínimo e a leitura da Printer MIB. |
| `erros-painel.js` | Erros pelo painel web: texto visível da página de status e as mensagens de erro (pt/en/es), ignorando contagens e histórico. Os erros por SNMP ficam em `snmp.js` (`interpretarEstado`). |
| `impressora-web.js` | Busca a página (e os arquivos) do site de uma impressora para a captura da página de contadores: só GET, só o IP pedido, limite de tamanho e tempo. |
| `arquivo.js` | Arquivo dos dados que passam do prazo (`.jsonl.gz` por mês) e CSV. |
| `zipler.js`, `interface-ps1.js` | Leitura de .zip e edição dos textos/cores dos scripts com janela (downloads). |

**Dependências entre módulos.** Cada módulo importa por desestruturação o que vem de módulos carregados antes dele. Quando precisa de algo de um módulo carregado depois (para evitar ciclos), usa `const mX = () => require('./x')` e chama `mX().nome` na hora. Os valores de configuração mudam com o servidor rodando: leia sempre `config.NOME` (ex.: `config.MONITOR_MIN`) no momento do uso, nunca copie para uma variável no carregamento.

### Regras do código

- **Sem dependências externas** no servidor: só módulos do Node.js.
- **Gravação**: todo arquivo de dados é lido e gravado dentro de `withLock('<chave>')` e gravado com `writeJsonAtomic()`. Assim, dois pedidos ao mesmo tempo não se atropelam e o arquivo nunca fica pela metade. `writeJsonAtomic()` grava num `.tmp` próprio de cada gravação e põe as gravações do mesmo arquivo em fila: mesmo quem grava sem `withLock` (sessões, leituras de suprimentos) não disputa o temporário.
- **Entrada**: todo texto vindo do navegador passa por `txt(valor, máximo)` e listas de opções são conferidas (`['a','b'].includes(x) ? x : padrão`). `readJsonBody(req, limite)` recusa corpo grande demais ou que não seja objeto/lista.
- **Edição simultânea** (fichas de equipamento): a ficha tem `rev`, que sobe a cada gravação. O formulário manda o `rev` que abriu (ou `novo: true`); se mudou, o servidor responde **409** com `conflito`, quem e quando, e a tela pergunta antes de gravar por cima. Ficha nova parecida com outra (mesma série, ou patrimônio igual sem pontuação e zeros à esquerda) também volta 409 (`parecida`) até confirmar (`ignorarParecida`).
- **Patrimônio trocado**: a chave da ficha é o patrimônio. Ao trocar (`POST /api/equipamentos/:patr/patrimonio`), o número antigo vai para `antigos`; o servidor acha a ficha também por ele (GET) e atualiza os vínculos das etiquetas numeradas. Na interface, `chaveEquip()` passa o número antigo para o atual (`EQ_ALIAS`, preenchido por `registrarAliasEquip()` sempre que a lista de fichas é lida): coletas e laudos guardam o número que tinham na época e não são reescritos.
- **Links com login**: o que vai em `<a href>` ou `<img src>` (não manda cabeçalho) usa `?token=` com o **token de link** (`tokUrl()` em `servidor.js`), não a sessão: vem em `/api/eu` (`link`), só permite GET, vale 24 h e cai junto com a sessão. As imagens do mapa usam a chave do dia (`/api/mapa/chave`, `?k=`).
- **Auditoria**: toda alteração chama `audit({ acao, ... })`. O usuário vem sozinho do pedido (`quem`).
- **Respostas**: `json(res, código, objeto)`; erro sempre como `{ erro: 'mensagem para a pessoa' }`.
- **Nomes em português**, como o resto do projeto.

### Dados (`DATA_DIR`, volume `/data`)

| Caminho | Conteúdo |
|---|---|
| `coletas/<id>.zip` + `.json` | Coletas recebidas e metadados; `<id>.anexos/` com fotos/PDFs. |
| `laudos/` | Um JSON por laudo, revisões (`.rN.json.bak`), PDFs preparados/assinados, `seq-AAAA.txt`. |
| `modelos/` | Modelos de laudo. |
| `recebimentos/` | Folhas (uma por arquivo), `locais.json`, `selbs.json`, `estoque.json`, `codigos.json`, `textos.json`, `entrega-campos.json`. |
| `recebimentos/monitor/` | Ping por dia (`ping-AAAA-MM-DD.jsonl`), quedas, alertas, suprimentos, histórico mensal (com o contador de páginas), trocas, intensivo, `contador-paginas.json`. |
| `equipamentos.json`, `equip-fotos/` | Fichas dos equipamentos (`itens`; as apagadas ficam em `removidos`, últimas 500) e fotos das plaquetas. |
| `etiquetas.json` | Etiquetas numeradas, lotes e vínculos. |
| `usuarios.json` | Contas, sessões e acesso de visitante. |
| `config.json` | Configurações alteradas pela interface. |
| `audit.log` | Auditoria do mês corrente (uma linha JSON por ação). |
| `arquivo/<tipo>/` | Meses antigos (auditoria, pings, alertas...) em `.jsonl.gz`. |
| `downloads/`, `treino/`, `mapa-ruas/`, `app/` | Downloads personalizados, treino do OCR, imagens do mapa, APK. |
| `coletores.json` | Unidades: chave e tópico de cada coletor, último envio, envios já recebidos (anti-repetição). |
| `rede/varreduras.json` | Últimas 20 varreduras de rede (faixa, quem pediu, resultado). |
| `rede/roteadores.json` | Roteadores confiáveis (nome, MAC, IP, local, visto pela última vez). |
| `backups/` | Backups automáticos (`central-AAAA-MM-DD-HHMM.zip`) e `estado.json` (último resultado). Feitos por `rotas/backup.js`. |
| `assinatura-raizes/` | Opcional: certificados raiz confiáveis (`.crt`/`.cer`/`.pem`, ex.: ICP-Brasil). Com eles, a assinatura digital do laudo só é aceita se a cadeia do certificado chegar a uma dessas raízes. |
| `mapa-segredo` | Segredo que gera a chave diária das imagens do mapa (criado sozinho). |

### Tarefas em segundo plano

Agendadas com `ciclo()` (`lib/config.js`), com o intervalo vindo da configuração: ping das impressoras (`rotas/monitor.js`), leitura de suprimentos e monitoramento intensivo (`rotas/suprimentos.js`), caixa postal dos coletores das unidades (`rotas/coletores.js`, a cada 2 min), geocodificação dos locais (`rotas/locais.js`), rotação da auditoria e arquivamento, atualização do APK (`rotas/app.js`).

## Interface (`diag-viewer/web/`)

JavaScript puro, um arquivo por tela, carregados por `index.html` na ordem certa (os arquivos compartilham funções globais). Rotas por `#hash`.

| Arquivo | Tela / função |
|---|---|
| `comum.js` | Utilitários de todas as telas: `$()`, `IC()` (ícones), `esc()`, datas (`fmt`, `parseDate`), CSV, leitura de .zip e SHA-256. |
| `servidor.js` | `api()`, token/sessão (`srv`, `salvarToken`) e o caminho pelo app Android (`viaApp`). |
| `analise.js`, `relatorio.js`, `saude.js` | Coletas: análise do .zip no navegador (estado em `state`), aba Relatório com anexos, aba Saúde. |
| `modulos.js` | Rotas por `#hash` (`route`, `showModule`) e `needServer()`. Vem depois das telas que abre e termina chamando `route()`. |
| `nav.js` | Menu lateral, barra do celular, Início e Configurações. |
| `acesso.js` | Login, "Minha conta", Configurações › Usuários e visitante. |
| `tabelas.js` | Ordenar/filtrar qualquer tabela de lista. |
| `busca.js` | Busca global (Ctrl+K) e leitor de etiqueta QR. |
| `laudos.js`, `laudo-documento.js`, `laudo-modelos.js`, `assinatura.js` | Laudos: lista e editor, documento impresso, modelos, assinatura. |
| `equipamentos.js`, `equip-ficha.js` | Lista de equipamentos; ficha, atendimentos e consulta do PC. |
| `etiquetas.js` | Etiquetas QR e numeradas (impressão). |
| `monitor.js`, `receb-intensivo.js`, `receb-relatorio.js`, `receb-contadores.js`, `receb-ct-pagina.js`, `receb-unidades.js` | Impressoras: status, suprimentos, intensivo, trocas, contadores , a captura da página de contadores da impressora (limpa com DOMParser e isolada em shadow DOM) e as unidades (coletores). |
| `recebimentos.js`, `receb-importar.js`, `receb-leitura.js`, `receb-ocr.js` | Folhas de recebimento: lista e editor, importação, leitura com OCR (grade, células, motor). |
| `receb-locais.js`, `receb-selbs.js`, `receb-treino.js`, `receb-manual.js`, `receb-mapa.js`, `receb-estoque.js`, `receb-textos.js` | Locais, SELBs, treinamento do OCR, entrega manual, mapa, estoque, textos. |
| `config.js`, `downloads.js`, `auditoria.js`, `xaml-previa.js` | Configurações, downloads personalizados, auditoria, prévia das janelas dos scripts. |
| `rede.js` | Varredura de rede (`#rede`): faixa por local, progresso, resultado cruzado com o cadastro, roteadores e confiáveis, CSV. |
| `offline.js`, `sw.js`, `instalar.js`, `tema.js` | Modo offline (impressoras), service worker, instalar como app, tema. |

Cada arquivo começa com um comentário dizendo o que faz e de quais outros depende.

**Ordem de carga.** Os scripts não são módulos: cada um roda inteiro, na ordem do `index.html`, e as funções de um ficam visíveis para os seguintes. Dentro de uma função pode-se chamar qualquer outra (quando a tela é aberta, tudo já carregou). O cuidado é com o código solto no arquivo (fora de funções), que roda na hora da carga: ele só pode usar o que veio antes. Por isso `modulos.js` (que chama `route()` e abre a primeira tela) é o último dos módulos de tela. Arquivo novo: acrescente no `index.html` e no `BASE` do `sw.js`; o teste `web-scripts.test.js` acusa se faltar ou se um nome global se repetir entre arquivos.

`web/receb-ocr.js` também é usado pelo servidor (mesma lógica de SELBs e colunas). Ao mudar arquivos da interface, suba a versão do cache em `sw.js` (`central-diag-vNN`).

## Testes e CI

- `diag-viewer/test/*.test.js` (`node --test test/*.test.js`): unidades (usuários, SNMP, zip, consulta do PC, OCR...) **`web-scripts.test.js`** (scripts da interface: `index.html`, `sw.js` e nomes globais repetidos) e **`api.test.js`**, que sobe o servidor de verdade e percorre ~200 passos da API (`api-roteiro.js`).
- Para conferir que uma reorganização não mudou nada: `node test/api-roteiro.js > antes.txt` antes, o mesmo depois, e compare (a saída é normalizada: datas, ids e tokens viram marcadores).
- GitHub Actions: **Testes da Central** (todo PR e push na `main`), **Scripts do Windows** (sintaxe dos `.ps1` e a consulta do PC de ponta a ponta no Windows) e **App Android** (monta o APK).

## Publicação

A stack do Portainer (`portainer-stack.yml`) baixa a branch `VERSAO` (padrão `main`) do GitHub a cada reinício do container: **o que entra na `main` vai para produção no próximo reinício**. Só incorpore PR com os testes verdes. O `Dockerfile` (alternativa sem Portainer) copia `*.js`, `lib/`, `rotas/` e `web/`.
