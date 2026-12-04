# App Android da Central diag

WebView que roda a interface de `diag-viewer/web` dentro do app:

- arquivos da interface servidos de `https://appassets.androidplatform.net` (origem segura: IndexedDB, cópia offline e
  fila funcionam) — primeiro os baixados do servidor (`files/web`), senão os que vieram no APK (`assets/web`);
- `GET` para o que não está no app (`api/`, `vendor/`, downloads) é repassado ao servidor configurado;
- chamadas da página à API passam pelo Android (`DiagApp.http`), sem CORS nem bloqueio de rede local;
- ao abrir, baixa do servidor só os arquivos que mudaram (`app/manifesto.json`);
- câmera/galeria para `<input type=file>`, impressão (`DiagApp.imprimir`), botão Voltar;
- atualização do próprio app: consulta `app/versao.json` no servidor, baixa `app/central-diag.apk` (rede local), confere o
  sha256 e instala pelo `PackageInstaller` por cima (mantém os dados). Com `USER_ACTION_NOT_REQUIRED` (Android 12+), quando o
  app já é o instalador dele mesmo (a partir da 2ª atualização), não pergunta nada: aplica no `onStop` ou ao abrir e o
  Android reabre o app. Senão, o Android pede a confirmação. Na 1ª vez o Android pede a permissão *instalar apps desta
  fonte*: ao voltar com ela, a instalação continua sozinha. O download segue redirecionamentos (http → https). O app 1.2
  (sem o atualizador) precisa instalar uma última vez pelo arquivo. O `versionCode` é
  o número da execução do workflow, o mesmo `N` da tag `app-android-1.N`.

Montagem: `.github/workflows/android.yml` (GitHub Actions). Copia `diag-viewer/web` (sem `vendor`, `coleta`,
`download`, `agente`, `assinador`) para `app/src/main/assets/web`, monta com Gradle 8.10 / AGP 8.7 e publica
`central-diag.apk` nas releases (`app-android-1.N`).

Assinatura: `assinatura.jks.enc` é a chave cifrada (AES-256, PBKDF2). A senha fica no segredo
`ANDROID_CHAVE_SENHA` do repositório. **Guarde a senha**: sem ela não dá para publicar atualizações que o Android
aceite por cima do app instalado (seria preciso desinstalar e instalar de novo).

Montar localmente (com Android SDK): copie a interface para `app/src/main/assets/web` e rode `gradle assembleRelease`
(sem `CHAVE_ARQUIVO`/`CHAVE_SENHA` assina com a chave de debug).

Tema: o app desliga o escurecimento forçado do Android (`forceDarkAllowed=false`; WebView no Android 10–12) — a página já tem tema claro e escuro. No Android 10+, `isLightTheme` (values-v29 / values-night-v29) informa à página o modo do celular, e o tema *Automático* segue o sistema.
