# Revisão completa da Central diag — dezembro de 2026

Revisão ponto a ponto do servidor (`diag-viewer/`), da interface web, dos scripts do Windows, do app Android, do
serviço de OCR, da stack do Portainer e do CI. O que precisava de correção foi corrigido neste mesmo PR, com testes;
o resto está em **Recomendações**, com o motivo de não ter sido mudado agora.

## Como foi feita

1. **Leitura do código**, rota por rota: `server.js` (porteiro), `lib/` (base, login, permissões, configurações),
   os 21 módulos de `rotas/`, `usuarios.js`, `snmp.js`, `arquivo.js`, `zipler.js`.
2. **Testes com o servidor de verdade** (pasta de dados vazia, pedidos reais):
   - **concorrência**: 60 logins ao mesmo tempo; reenvios simultâneos da mesma entrega;
   - **entradas malformadas**: 94 caminhos × 4 métodos × 8 corpos ruins (JSON quebrado, `null`, listas, textos de
     100 mil caracteres, tipos trocados, ids inexistentes, `%` inválido no endereço) — procurando erro 500 ou queda;
   - **HTML injetado na interface**: textos com HTML em todos os campos dos cadastros (locais, SELBs, estoque,
     etiquetas, fichas, atendimentos, laudos, entregas, usuários, pausas) e as 33 telas abertas no navegador, com
     login, contando elementos injetados.
3. **Assinatura digital**: PDFs assinados de verdade (openssl, cadeia de teste e certificado autoassinado) passados
   pela conferência do servidor.
4. Leitura dos scripts `.ps1`/`.bat`, do `MainActivity.java`, do `diag-ocr/servico.py`, do `portainer-stack.yml` e
   dos workflows.

**Resultado dos testes dinâmicos:** nenhuma rota devolveu erro 500 com entradas malformadas; nenhuma tela transformou
texto cadastrado em HTML (todos os textos aparecem escapados, e a CSP bloqueia scripts de qualquer forma); o servidor
continuou de pé em todos os casos. O problema grave apareceu na concorrência (item 1 abaixo).

## Corrigido neste PR

| # | Gravidade | Onde | Problema | Correção |
|---|---|---|---|---|
| 1 | **Alta** | `lib/base.js` `writeJsonAtomic` | Toda gravação usava o mesmo `arquivo.tmp`. Duas gravações do mesmo arquivo ao mesmo tempo se atropelavam: **60 logins simultâneos → 59 respostas "Erro interno"** (comprovado). O mesmo valia para as leituras de suprimentos (rodada normal e intensiva gravam `suprimentos.json` sem trava), onde o JSON podia sair misturado. | Um `.tmp` próprio por gravação e fila por arquivo (a última pedida é a que fica). Teste: 20 logins simultâneos sem erro. |
| 2 | Média | `rotas/equipamentos.js` | Depois de **trocar o número do patrimônio**, editar a ficha apagava a lista de números antigos: o número antigo (etiqueta QR já impressa, coletas e laudos antigos) parava de achar a ficha. | A edição mantém `antigos`. Teste. |
| 3 | Média | `rotas/consulta.js`, `rotas/equipamentos.js` | Consulta do PC, foto e atendimento pedidos pelo **número antigo** criavam uma ficha nova com o número antigo (consulta) ou davam 404 (foto, atendimento). | Resolvidos para a ficha atual. Teste. |
| 4 | Média | `rotas/recebimentos.js` correção em lote | A cópia da revisão (`.rN.json.bak`) era gravada **depois** de alterar as linhas: o histórico guardava o valor novo, e o antigo se perdia. | O `.bak` guarda o arquivo como estava. Teste. |
| 5 | Média | `rotas/assinatura.js` | A assinatura era conferida só com o certificado que vem dentro do PDF: um **certificado autoassinado**, com qualquer nome e CPF, passava como "assinado digitalmente". | Autoassinado é recusado. Com raízes em `DATA_DIR/assinatura-raizes/` (ex.: ICP-Brasil), a cadeia precisa chegar a uma delas; sem raízes, o laudo avisa que a cadeia não foi conferida. Testes com PDFs assinados (`test/assinatura.test.js`). |
| 6 | Média | `rotas/equipamentos.js` apagar ficha | Apagar a ficha apagava junto todo o histórico de atendimentos, sem cópia. | A ficha apagada fica em `removidos` (últimas 500) e a foto é renomeada, não apagada. |
| 7 | Baixa | `usuarios.js` | Hash de senha com tamanho diferente (arquivo editado à mão) **derrubava o servidor** no login daquele usuário (exceção dentro de um callback). | Tamanho conferido antes da comparação. |
| 8 | Baixa | `usuarios.js` | A lista de tentativas de login erradas nunca era limpa (cada login digitado vira uma chave). | Entradas vencidas saem quando a lista passa de 5 000; login limitado a 100 caracteres. |
| 9 | Baixa | `rotas/recebimentos.js` entrega manual | Corpo aceito até 12 anexos inteiros (~430 MB em base64 na memória), qualquer que fosse a configuração; dois reenvios simultâneos da mesma entrega (fila offline) podiam virar duas folhas. | Limite pelas fotos configuradas + assinatura; conferir e gravar dentro de uma trava. Teste: 3 reenvios simultâneos → 1 folha. |
| 10 | Baixa | `rotas/etiquetas.js` | Pedido de lote sem quantidade criava um lote de 1 etiqueta (consumia numeração). | Recusado (400). Teste. |
| 11 | Baixa | `rotas/monitor.js` | A cada impressora que caía/voltava, o local era buscado lendo **todas** as folhas; numa queda geral da rede, uma leitura completa por impressora. | Uma leitura por rodada, só se houver mudança. |
| 12 | Baixa | `rotas/assinatura.js` | Laudo apontando para um PDF assinado que sumiu do disco dava erro 500. | 404 com mensagem. |
| 13 | Limpeza | `rotas/etiquetas.js` | Cabeçalho de comentário de outro módulo (estoque) esquecido no arquivo. | Removido. |

Documentação atualizada: `docs/ARQUITETURA.md` (gravação, `removidos`, `assinatura-raizes/`) e `diag-viewer/README.md`
(assinatura digital).

## Recomendações (não mudadas agora)

| Gravidade | Assunto | Por que não agora / o que fazer |
|---|---|---|
| **Alta (operação)** | **Produção puxa a `main`** a cada reinício da stack. | Não precisa de código: a stack já aceita `VERSAO`. Crie uma tag a cada versão boa (ex.: `v2026.12.1`) e defina `VERSAO=v2026.12.1` nas variáveis da stack no Portainer; um merge só entra no ar quando você trocar a tag. |
| Média | **Modo aberto** (sem usuários): qualquer pessoa na rede usa tudo e pode criar o primeiro administrador. | É o comportamento escolhido para começar sem login. Cadastre os usuários logo na instalação; com usuários, tudo passa a exigir login. |
| Média | **Raízes ICP-Brasil** para a assinatura. | Depende de você baixar as raízes no site do ITI e pôr em `DATA_DIR/assinatura-raizes/`. Até lá, autoassinado já é recusado, mas uma AC qualquer (não ICP) ainda passa. |
| Baixa | `/api/suprimentos/testar` faz SNMP em qualquer IP digitado. | É o botão "Testar leitura" do cadastro, antes de salvar; exige permissão de alterar Impressoras e fica na auditoria. Não é ping de PC. |
| Baixa | App Android: a ponte `DiagApp.http` aceita qualquer endereço. | Só as páginas do próprio app (origem `appassets`) chamam a ponte, e a navegação para fora abre no navegador. Restringir ao servidor configurado exige um novo APK testado num aparelho. |
| Baixa | `baixar-sensores.ps1` baixa a versão mais nova do LibreHardwareMonitor sem conferir o arquivo. | Roda no PC do técnico, por HTTPS do GitHub. Melhor: fixar a versão e conferir o SHA-256. |
| Baixa | O cadastro de SELBs devolve a comunidade SNMP a quem só tem leitura. | Comunidade de leitura das impressoras; esconder exige mudar a tela de cadastro. |
| Baixa | Um registro de "vínculo" no histórico da etiqueta pode ser apagado por quem altera etiquetas. | Fica na auditoria. Se quiser, restringir a administradores. |
| Baixa | Duplicidade de coleta é conferida lendo todos os metadados a cada envio. | Só pesa com dezenas de milhares de coletas; um índice resolveria. |
| Baixa | Imagens antigas do treino do OCR e fotos de fichas apagadas ficam no disco. | Ocupam pouco; uma limpeza periódica pode vir junto do backup. |
| Info | Um `PUT` de laudo sem todos os campos zera os que faltam. | A interface sempre manda o laudo inteiro; vale só para quem usar a API direto. |

## Rotas revisadas

Legenda: **porteiro** = exige login (ou token) e a permissão do módulo: ver para GET, alterar para o resto.
"Testada" = coberta pelo roteiro de ponta a ponta (`test/api-roteiro.js`, 240 passos) e pela varredura de entradas malformadas.

| Rota | Acesso | Situação |
|---|---|---|
| `GET /api/info`, `POST/DELETE /api/sessao` | público | Login com bloqueio por tentativas (5 por usuário, 30 por IP, 15 min). Corrigidos itens 1, 7, 8. Testada. |
| `/api/eu[/senha]`, `/api/usuarios[/:id]` | porteiro (usuários: só admin) | Testada (admin, técnico limitado, visitante). |
| `/api/auditoria`, `/api/arquivo[/tipo/mês]` | porteiro (admin) | CSV com fórmulas neutralizadas. Testada. |
| `POST /api/coletas` | `UPLOAD_TOKEN` | Tamanho limitado, só .zip, SHA-256, duplicidade. Testada. |
| `GET /api/coletas`, `/api/coletas/:id/zip`, anexos de coletas/laudos/recebimentos | porteiro | Tipos de anexo em lista fechada, nome do arquivo limpo, apagar = renomear para `.removido`. Testada. |
| `/api/laudos[/:id]`, `/api/modelos[/:id][/restaurar]` | porteiro | Numeração com trava, revisões com `.bak`, conflito de versão (409). Testada. |
| `/api/laudos/:id/preparar\|assinado\|digitalizado`, `/api/assinatura/:ticket[/pdf]` | porteiro / ticket de 48 hex | PDF conferido byte a byte fora da área da assinatura. Corrigidos itens 5, 12. Testada + `assinatura.test.js`. |
| `/api/equipamentos[/:patr][/foto\|servicos\|consulta\|patrimonio]`, `/pc/CODIGO[.zip]` | porteiro / código de 10 letras (30 min, uso único) | Conflito de edição (409), ficha parecida, troca de número. Corrigidos 2, 3, 6. Testada. |
| `/api/etiquetas-num[...]`, `/api/qr-destino/:n`, `/q/tipo/id` | porteiro / público (QR) | Link secreto só para admin. Corrigido 10. Testada. |
| `/api/recebimentos[/:id]`, `/lote`, `/manual`, `/api/receb-entrega-campos`, `/api/receb-textos` | porteiro | Corrigidos 4, 9. Testada. |
| `/api/receb-locais[...]`, `/posicao`, `/api/endereco/cep\|busca` | porteiro | Geocodificação 1/s (regra do OpenStreetMap), cache de CEP e busca. Testada. |
| `/api/receb-selbs[/:selb]`, `/api/estoque[...]` | porteiro | IP repetido bloqueado; estoque com id da fila offline (sem duplicar). Testada. |
| `/api/monitor[...]`, `/api/suprimentos[...]` (inclui contadores e intensivo) | porteiro | **Só IPs do cadastro de SELBs são pingados/lidos; PCs nunca.** Corrigido 11. Testada. |
| `/api/config`, `/api/backup[/arquivo]` | porteiro (config; backup só admin) | Valores validados por tipo e faixa; nome do backup em padrão fixo. Testada. |
| `/api/downloads[...]`, `/api/coleta/pacote.zip` | porteiro (visitante: só os liberados) | Caminhos dentro do zip limpos (sem `..`, sem unidade). Testada. |
| `/api/treino[...]`, `/api/ocr[/saude]` | porteiro | Imagens do treino limitadas; OCR com limite de corpo e lote. Testada (OCR desligado). |
| `/mapa/ruas/z/x/y.png`, `/api/mapa/chave` | chave do dia / porteiro | Limite de imagens novas por IP e por dia. Testada. |
| `/app/versao.json`, `/app/manifesto.json`, `/app/central-diag.apk` | público | Só a interface e o APK publicados. Testada. |
| Arquivos da interface | público | Caminho normalizado (sem saída da pasta `web/`), CSP, `nosniff`, `frame-ancestors 'none'`. |

## Outras partes

- **Interface web**: 33 telas testadas com HTML nos cadastros: nada foi interpretado. A análise da coleta (dados que
  vêm dos PCs) escapa todos os textos; ids de eventos são números. Sem erros de JavaScript nas telas.
- **Scripts do Windows**: só leem o PC e enviam para a Central (consulta e coleta); nada é apagado no PC além dos
  temporários do próprio script. Cópias `diag-scripts/` e `web/coleta/` conferidas por teste.
- **App Android**: navegação presa à origem `appassets`; o resto abre no navegador; câmera só para a própria origem;
  ver a recomendação da ponte `http`.
- **OCR**: não publica porta na stack (só a Central fala com ele); limite de corpo e de imagens por pedido.
- **CI**: testes da Central e dos scripts do Windows em cada PR; o APK só é assinado e publicado fora de PRs, com a
  senha da chave em segredo do repositório.
