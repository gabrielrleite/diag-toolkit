package br.diag.central;

import android.app.Activity;
import android.content.ContentValues;
import android.app.PendingIntent;
import android.content.Intent;
import android.content.pm.PackageInstaller;
import android.provider.Settings;
import android.content.SharedPreferences;
import android.content.res.AssetManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.print.PrintManager;
import android.provider.MediaStore;
import android.view.Window;
import android.view.WindowInsets;
import android.widget.FrameLayout;
import android.webkit.CookieManager;
import android.webkit.GeolocationPermissions;
import android.content.pm.PackageManager;
import android.webkit.JavascriptInterface;
import android.webkit.MimeTypeMap;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * Central diag (Android). A interface web roda dentro do app, servida de
 * https://appassets.androidplatform.net (origem segura: IndexedDB, cópia offline e fila funcionam):
 *  - arquivos da interface: primeiro os baixados do servidor (files/web), senão os que vieram no APK (assets/web);
 *  - /api/... e o que não existe aqui (bibliotecas grandes, downloads): GET repassado ao servidor configurado;
 *  - POST/PUT/DELETE a página faz direto no servidor (CORS liberado para esta origem).
 * Ao abrir, baixa do servidor os arquivos da interface que mudaram (app/manifesto.json).
 */
public class MainActivity extends Activity {
    static final String HOST = "appassets.androidplatform.net";
    static final String INICIO = "https://" + HOST + "/index.html";
    static final int ESCOLHER_ARQUIVO = 7;
    static final String ACAO_INSTALAR = "br.diag.central.INSTALOU";
    private volatile long ultimaVerificacao = 0;
    private volatile boolean aplicarAoSair = false;
    // foi pedir a permissão "instalar apps desta fonte": ao voltar com ela, continua a atualização
    private boolean instalarAoVoltar = false;

    private WebView web;
    private SharedPreferences prefs;
    private ValueCallback<Uri[]> retornoArquivo;
    private Uri fotoCamera;
    private GeolocationPermissions.Callback retornoGps;
    private String origemGps;
    static final int PEDIR_LOCALIZACAO = 8;
    static final int PEDIR_CAMERA = 9;        // leitor de QR ao vivo (getUserMedia na página)
    static final int PEDIR_CAMERA_FOTO = 10;  // foto pelo app da câmera: com CAMERA declarada, o Android exige a permissão
    private PermissionRequest pedidoCamera;
    private Runnable depoisCameraFoto;
    private final Set<String> noApk = new HashSet<>();

    @Override
    protected void onCreate(Bundle salvo) {
        super.onCreate(salvo);
        prefs = getSharedPreferences("central-diag", MODE_PRIVATE);
        Window w = getWindow();
        w.setStatusBarColor(Color.parseColor("#0f1630"));
        listarAssets("web", "");

        web = new WebView(this);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(true);
        s.setMediaPlaybackRequiresUserGesture(true);
        s.setGeolocationEnabled(true);
        // Android 10 a 12: a WebView não escurece a página por conta própria (ela já tem tema claro e escuro;
        // o escurecimento forçado deixava texto escuro sobre fundo escuro). No 13+, isso já vem desligado.
        if (Build.VERSION.SDK_INT >= 29 && Build.VERSION.SDK_INT < 33) setForceDarkDesligado(s);
        // a página é https (dentro do app) e o servidor da rede local é http
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        s.setUserAgentString(s.getUserAgentString() + " CentralDiagApp/" + versao());
        CookieManager.getInstance().setAcceptCookie(true);
        web.addJavascriptInterface(new Ponte(), "DiagApp");
        web.setWebViewClient(new Cliente());
        web.setWebChromeClient(new Chrome());
        web.setDownloadListener((url, ua, disp, mime, tam) -> abrirFora(paraServidor(url)));
        web.setBackgroundColor(Color.parseColor("#0f1630"));
        // Android 15 desenha atrás das barras do sistema: o contêiner dá o espaço da barra de status,
        // da navegação, do recorte da câmera e do teclado (o campo digitado não fica escondido)
        FrameLayout caixa = new FrameLayout(this);
        caixa.setBackgroundColor(Color.parseColor("#0f1630"));
        caixa.addView(web, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        if (Build.VERSION.SDK_INT >= 30) {
            caixa.setOnApplyWindowInsetsListener((v, ins) -> {
                android.graphics.Insets b = ins.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                v.setPadding(b.left, b.top, b.right, b.bottom);
                return WindowInsets.CONSUMED;
            });
        }
        setContentView(caixa);
        if (salvo != null) web.restoreState(salvo);
        else { String h = hashDoQr(getIntent()); web.loadUrl(h == null ? INICIO : INICIO + "#" + h); }
        // atualização já baixada de outra vez e silenciosa: aplica ao abrir, antes de começar a usar
        if (salvo == null && apkNovo().isFile() && prefs.getInt("apkCodigo", 0) > versaoCodigo() && atualizaSozinho()) instalarAtualizacao();
        else if (prefs.getInt("apkCodigo", 0) <= versaoCodigo()) apkNovo().delete();
        sincronizarAoFundo();
    }

    @Override
    protected void onStop() {
        super.onStop();
        // saiu do app com atualização pronta (e silenciosa): aplica agora; o Android reabre o app já atualizado
        if (aplicarAoSair && apkNovo().isFile()) { aplicarAoSair = false; instalarAtualizacao(); }
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (instalarAoVoltar) {
            instalarAoVoltar = false;
            if (getPackageManager().canRequestPackageInstalls()) instalarAtualizacao();
            else web.evaluateJavascript("window.appAvisoInstalacao && window.appAvisoInstalacao('permissão para instalar não concedida')", null);
        }
        // voltou ao app (talvez na rede do servidor): procura interface e app novos, no máximo a cada 30 min
        if (System.currentTimeMillis() - ultimaVerificacao > 30 * 60000) sincronizarAoFundo();
    }

    // resultado da instalação da atualização (PackageInstaller): confirma com o usuário quando o Android pede
    @Override
    protected void onNewIntent(Intent i) {
        super.onNewIntent(i);
        // etiqueta QR lida com o app já aberto: vai direto ao item
        String h = hashDoQr(i);
        if (h != null) { web.evaluateJavascript("location.hash = " + JSONObject.quote(h), null); return; }
        if (!ACAO_INSTALAR.equals(i.getAction())) return;
        int st = i.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
        if (st == PackageInstaller.STATUS_PENDING_USER_ACTION) {
            Intent confirmar = i.getParcelableExtra(Intent.EXTRA_INTENT);
            if (confirmar != null) { confirmar.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK); startActivity(confirmar); }
        } else if (st != PackageInstaller.STATUS_SUCCESS) {
            String msg = i.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE);
            web.evaluateJavascript("window.appAvisoInstalacao && window.appAvisoInstalacao(" + JSONObject.quote(msg == null ? "não instalado" : msg) + ")", null);
        }
    }

    // centraldiag://q/tipo/id (vem da página /q/tipo/id do servidor) -> "qr/tipo/id" (a Central escolhe a página)
    static String hashDoQr(Intent i) {
        if (i == null || !Intent.ACTION_VIEW.equals(i.getAction()) || i.getData() == null) return null;
        Uri u = i.getData();
        if (!"centraldiag".equals(u.getScheme()) || !"q".equals(u.getHost())) return null;
        java.util.List<String> seg = u.getPathSegments();
        if (seg.size() != 2 || !seg.get(0).matches("[ilen]") || seg.get(1).isEmpty() || seg.get(1).length() > 80) return null;
        return "qr/" + seg.get(0) + "/" + Uri.encode(seg.get(1));
    }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        web.saveState(out);
    }

    @Override
    public void onBackPressed() {
        if (web.canGoBack()) web.goBack();
        else super.onBackPressed();
    }

    String servidor() { return prefs.getString("servidor", ""); }

    String versao() {
        try { return getPackageManager().getPackageInfo(getPackageName(), 0).versionName; } catch (Exception e) { return "?"; }
    }

    // ---------------------------------------------------------------- arquivos da interface
    private void listarAssets(String dir, String rel) {
        try {
            String[] itens = getAssets().list(dir);
            if (itens == null) return;
            for (String n : itens) {
                String sub = dir + "/" + n, r = rel.isEmpty() ? n : rel + "/" + n;
                String[] filhos = getAssets().list(sub);
                if (filhos != null && filhos.length > 0) listarAssets(sub, r);
                else noApk.add(r);
            }
        } catch (IOException ignored) { }
    }

    private File pastaWeb() { return new File(getFilesDir(), "web"); }

    private InputStream abrirLocal(String rel) throws IOException {
        File f = new File(pastaWeb(), rel);
        if (f.isFile()) return new FileInputStream(f);
        if (noApk.contains(rel)) return getAssets().open("web/" + rel, AssetManager.ACCESS_STREAMING);
        return null;
    }

    static String tipo(String rel) {
        String ext = rel.contains(".") ? rel.substring(rel.lastIndexOf('.') + 1).toLowerCase(Locale.ROOT) : "";
        switch (ext) {
            case "html": return "text/html";
            case "js": return "text/javascript";
            case "css": return "text/css";
            case "svg": return "image/svg+xml";
            case "json": case "webmanifest": return "application/json";
            case "png": return "image/png";
            case "woff2": return "font/woff2";
            default: {
                String m = MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext);
                return m != null ? m : "application/octet-stream";
            }
        }
    }

    // endereço dentro do app -> mesmo caminho no servidor
    String paraServidor(String url) {
        String base = servidor();
        if (base.isEmpty() || url == null) return url;
        String pre = "https://" + HOST + "/";
        return url.startsWith(pre) ? base + url.substring(pre.length()) : url;
    }

    private void abrirFora(String url) {
        try { startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url))); } catch (Exception ignored) { }
    }

    class Cliente extends WebViewClient {
        @Override
        public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest req) {
            Uri u = req.getUrl();
            if (!HOST.equals(u.getHost())) return null;
            String rel = u.getPath() == null ? "" : u.getPath().replaceFirst("^/+", "");
            if (rel.isEmpty()) rel = "index.html";
            if (!rel.startsWith("api/") && !rel.startsWith("app/")) {
                try {
                    InputStream in = abrirLocal(rel);
                    if (in != null) {
                        Map<String, String> h = new HashMap<>();
                        h.put("Cache-Control", "no-cache");
                        String t = tipo(rel);
                        return new WebResourceResponse(t, t.startsWith("text/") || t.contains("json") || t.contains("svg") ? "utf-8" : null, 200, "OK", h, in);
                    }
                } catch (IOException ignored) { }
            }
            // não está no app: pede ao servidor (só leitura); sem servidor, erro de rede para a página
            String m = req.getMethod();
            if (!"GET".equals(m) && !"HEAD".equals(m)) return null;
            return repassar(req, rel + (u.getEncodedQuery() != null ? "?" + u.getEncodedQuery() : ""));
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest req) {
            Uri u = req.getUrl();
            if (HOST.equals(u.getHost())) {
                String p = u.getPath() == null ? "" : u.getPath();
                // páginas do servidor (Downloads etc.) abrem no navegador
                if (p.equals("/") || p.equals("/index.html")) return false;
                if (!noApk.contains(p.replaceFirst("^/+", "")) && !new File(pastaWeb(), p).isFile()) { abrirFora(paraServidor(u.toString())); return true; }
                return false;
            }
            abrirFora(u.toString());
            return true;
        }
    }

    private WebResourceResponse repassar(WebResourceRequest req, String rel) {
        String base = servidor();
        if (base.isEmpty()) return null;
        try {
            HttpURLConnection c = (HttpURLConnection) new URL(base + rel).openConnection();
            c.setConnectTimeout(6000);
            c.setReadTimeout(30000);
            for (Map.Entry<String, String> e : req.getRequestHeaders().entrySet()) {
                String k = e.getKey();
                if (k.equalsIgnoreCase("X-Token") || k.equalsIgnoreCase("Accept") || k.equalsIgnoreCase("Range")) c.setRequestProperty(k, e.getValue());
            }
            int st = c.getResponseCode();
            String ct = c.getContentType() == null ? "application/octet-stream" : c.getContentType();
            String mime = ct.split(";")[0].trim(), cod = ct.toLowerCase(Locale.ROOT).contains("charset=") ? ct.substring(ct.toLowerCase(Locale.ROOT).indexOf("charset=") + 8).trim() : null;
            Map<String, String> h = new HashMap<>();
            for (String k : new String[]{"Content-Disposition", "X-Sha256", "Cache-Control"}) if (c.getHeaderField(k) != null) h.put(k, c.getHeaderField(k));
            h.put("Access-Control-Allow-Origin", "*");
            InputStream in = st >= 400 ? c.getErrorStream() : c.getInputStream();
            String motivo = c.getResponseMessage() == null || c.getResponseMessage().isEmpty() ? "OK" : c.getResponseMessage();
            return new WebResourceResponse(mime, cod, st, motivo, h, in == null ? new java.io.ByteArrayInputStream(new byte[0]) : in);
        } catch (Exception e) {
            return null; // sem servidor: a página trata como offline
        }
    }

    @SuppressWarnings("deprecation")
    private static void setForceDarkDesligado(WebSettings s) { s.setForceDark(WebSettings.FORCE_DARK_OFF); }

    // ---------------------------------------------------------------- atualização da interface
    private void sincronizarAoFundo() { new Thread(this::sincronizar, "sincroniza-interface").start(); }

    private void sincronizar() {
        String base = servidor();
        if (base.isEmpty()) return;
        ultimaVerificacao = System.currentTimeMillis();
        try { sincronizarInterface(base); } catch (Exception ignored) { }
        try { verificarApp(base); } catch (Exception ignored) { }
    }

    // ---------------------------------------------------------------- atualização do próprio app (APK pelo servidor)
    private File apkNovo() { return new File(getCacheDir(), "atualizacao.apk"); }

    private int versaoCodigo() {
        try {
            android.content.pm.PackageInfo pi = getPackageManager().getPackageInfo(getPackageName(), 0);
            return Build.VERSION.SDK_INT >= 28 ? (int) pi.getLongVersionCode() : pi.versionCode;
        } catch (Exception e) { return 0; }
    }

    // o servidor guarda o APK mais novo; se for mais novo que este, baixa (rede local) e oferece instalar
    private void verificarApp(String base) throws Exception {
        JSONObject v = new JSONObject(ler(base + "app/versao.json", 8000));
        int cod = v.optInt("versaoCodigo", 0);
        if (cod <= versaoCodigo()) { apkNovo().delete(); return; }
        String sha = v.optString("sha256", "");
        File f = apkNovo();
        boolean pronto = f.isFile() && !sha.isEmpty() && sha.equals(sha256(lerTudo(new FileInputStream(f))));
        if (!pronto) {
            byte[] b = baixar(base + "app/central-diag.apk", 300000);
            if (!sha.isEmpty() && !sha.equals(sha256(b))) throw new IOException("APK diferente do anunciado");
            try (OutputStream o = new FileOutputStream(f)) { o.write(b); }
        }
        final String nome = v.optString("versaoNome", "nova");
        prefs.edit().putInt("apkCodigo", cod).apply();
        // dá para atualizar sozinho: aplica quando o app sair da tela (ou na próxima abertura), sem atrapalhar o uso
        if (atualizaSozinho()) {
            aplicarAoSair = true;
            runOnUiThread(() -> web.evaluateJavascript("window.appNovaVersao && window.appNovaVersao(" + JSONObject.quote(nome) + ", true)", null));
        } else {
            runOnUiThread(() -> web.evaluateJavascript("window.appNovaVersao && window.appNovaVersao(" + JSONObject.quote(nome) + ", false)", null));
        }
    }

    // este app já é o instalador dele mesmo? (aí a atualização vai sem confirmação no Android 12+)
    boolean atualizaSozinho() {
        if (Build.VERSION.SDK_INT < 31 || !getPackageManager().canRequestPackageInstalls()) return false;
        try { return getPackageName().equals(getPackageManager().getInstallSourceInfo(getPackageName()).getInstallingPackageName()); } catch (Exception e) { return false; }
    }

    // instala o APK baixado por cima (mantém os dados). Sem confirmação quando possível; senão o Android pergunta
    // (e, na 1ª vez, pede para permitir esta fonte). Depois de instalado, o Android reabre o app.
    void instalarAtualizacao() {
        File f = apkNovo();
        if (!f.isFile()) return;
        if (!getPackageManager().canRequestPackageInstalls()) {
            // 1ª vez: o Android pede para permitir que este app instale atualizações; ao voltar, continua sozinho
            instalarAoVoltar = true;
            web.evaluateJavascript("window.appPedePermissao && window.appPedePermissao()", null);
            try { startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + getPackageName()))); }
            catch (Exception e) { instalarAoVoltar = false; }
            return;
        }
        try {
            PackageInstaller pi = getPackageManager().getPackageInstaller();
            PackageInstaller.SessionParams sp = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
            sp.setAppPackageName(getPackageName());
            // Android 12+: se este app é o instalador dele mesmo (depois da 1ª atualização), atualiza sem perguntar
            if (Build.VERSION.SDK_INT >= 31) sp.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED);
            int id = pi.createSession(sp);
            try (PackageInstaller.Session ses = pi.openSession(id)) {
                try (OutputStream o = ses.openWrite("central-diag.apk", 0, f.length()); InputStream in = new FileInputStream(f)) {
                    byte[] buf = new byte[65536];
                    int n;
                    while ((n = in.read(buf)) > 0) o.write(buf, 0, n);
                    ses.fsync(o);
                }
                Intent volta = new Intent(this, MainActivity.class).setAction(ACAO_INSTALAR);
                int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0);
                ses.commit(PendingIntent.getActivity(this, id, volta, flags).getIntentSender());
            }
        } catch (Exception e) {
            web.evaluateJavascript("window.appAvisoInstalacao && window.appAvisoInstalacao(" + JSONObject.quote(String.valueOf(e.getMessage())) + ")", null);
        }
    }

    private void sincronizarInterface(String base) throws Exception {
        {
            JSONObject man = new JSONObject(ler(base + "app/manifesto.json", 8000));
            File local = new File(getFilesDir(), "web-manifesto.json");
            JSONObject atual = local.isFile() ? new JSONObject(new String(lerTudo(new FileInputStream(local)), StandardCharsets.UTF_8)) : new JSONObject();
            if (man.optString("versao").equals(atual.optString("versao"))) return;
            Map<String, String> tinha = new HashMap<>();
            JSONArray aa = atual.optJSONArray("arquivos");
            if (aa != null) for (int i = 0; i < aa.length(); i++) tinha.put(aa.getJSONObject(i).getString("p"), aa.getJSONObject(i).getString("sha"));
            // baixa tudo o que mudou numa pasta temporária; só depois troca (nada fica pela metade)
            File tmp = new File(getFilesDir(), "web-novo");
            apagar(tmp);
            JSONArray arqs = man.getJSONArray("arquivos");
            List<String> novos = new ArrayList<>();
            for (int i = 0; i < arqs.length(); i++) {
                JSONObject a = arqs.getJSONObject(i);
                String p = a.getString("p"), sha = a.getString("sha");
                if (p.contains("..")) continue;
                if (sha.equals(tinha.get(p)) && new File(pastaWeb(), p).isFile()) continue;
                byte[] b = baixar(base + p);
                if (!sha.equals(sha256(b))) throw new IOException("arquivo diferente do manifesto: " + p);
                File f = new File(tmp, p);
                f.getParentFile().mkdirs();
                try (OutputStream o = new FileOutputStream(f)) { o.write(b); }
                novos.add(p);
            }
            for (String p : novos) {
                File de = new File(tmp, p), para = new File(pastaWeb(), p);
                para.getParentFile().mkdirs();
                if (para.exists()) para.delete();
                if (!de.renameTo(para)) throw new IOException("não foi possível gravar " + p);
            }
            apagar(tmp);
            try (OutputStream o = new FileOutputStream(local)) { o.write(man.toString().getBytes(StandardCharsets.UTF_8)); }
            if (!novos.isEmpty()) runOnUiThread(() -> web.evaluateJavascript("window.appAtualizado && window.appAtualizado()", null));
        }
    }

    private static String ler(String url, int timeout) throws IOException { return new String(baixar(url, timeout), StandardCharsets.UTF_8); }
    private static byte[] baixar(String url) throws IOException { return baixar(url, 20000); }

    private static byte[] baixar(String url, int timeout) throws IOException {
        // segue redirecionamentos, inclusive de http para https (ex.: servidor sem o APK manda para o GitHub)
        URL u = new URL(url);
        for (int i = 0; i < 6; i++) {
            HttpURLConnection c = (HttpURLConnection) u.openConnection();
            c.setConnectTimeout(6000);
            c.setReadTimeout(timeout);
            c.setUseCaches(false);
            c.setInstanceFollowRedirects(false);
            int st = c.getResponseCode();
            if (st >= 300 && st < 400 && c.getHeaderField("Location") != null) { u = new URL(u, c.getHeaderField("Location")); c.disconnect(); continue; }
            if (st != 200) throw new IOException("HTTP " + st + " em " + url);
            try (InputStream in = c.getInputStream()) { return lerTudo(in); }
        }
        throw new IOException("redirecionamentos demais em " + url);
    }

    private static byte[] lerTudo(InputStream in) throws IOException {
        ByteArrayOutputStream o = new ByteArrayOutputStream();
        byte[] buf = new byte[16384];
        int n;
        while ((n = in.read(buf)) > 0) o.write(buf, 0, n);
        in.close();
        return o.toByteArray();
    }

    private static String sha256(byte[] b) throws Exception {
        StringBuilder s = new StringBuilder();
        for (byte x : MessageDigest.getInstance("SHA-256").digest(b)) s.append(String.format(Locale.ROOT, "%02x", x));
        return s.toString();
    }

    private static void apagar(File f) {
        if (f.isDirectory()) { File[] l = f.listFiles(); if (l != null) for (File x : l) apagar(x); }
        f.delete();
    }

    // ---------------------------------------------------------------- ponte com a página (window.DiagApp)
    class Ponte {
        @JavascriptInterface public String servidor() { return MainActivity.this.servidor(); }
        @JavascriptInterface public String versao() { return MainActivity.this.versao(); }
        @JavascriptInterface public void instalarAtualizacao() { runOnUiThread(MainActivity.this::instalarAtualizacao); }
        @JavascriptInterface public void verificarAtualizacao() { sincronizarAoFundo(); }

        @JavascriptInterface public void definirServidor(String url) {
            String u = url == null ? "" : url.trim();
            if (!u.isEmpty() && !u.endsWith("/")) u += "/";
            prefs.edit().putString("servidor", u).apply();
            sincronizarAoFundo();
        }

        @JavascriptInterface public void imprimir() {
            runOnUiThread(() -> {
                PrintManager pm = (PrintManager) getSystemService(PRINT_SERVICE);
                if (pm != null) pm.print("Central diag", web.createPrintDocumentAdapter("Central diag"), null);
            });
        }

        @JavascriptInterface public void abrirNoNavegador(String url) { abrirFora(paraServidor(url)); }

        // requisição ao servidor feita pelo Android (a página não precisa de CORS nem de acesso à rede local):
        // corpo e resposta em base64; responde com window.__diagResp(id, status, cabeçalhos, corpo, erro)
        @JavascriptInterface public void http(final int id, final String metodo, final String url, final String cabecalhos, final String corpo64) {
            new Thread(() -> {
                String js;
                try {
                    HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
                    c.setConnectTimeout(6000);
                    c.setReadTimeout(60000);
                    c.setUseCaches(false);
                    c.setRequestMethod(metodo);
                    JSONObject h = new JSONObject(cabecalhos == null || cabecalhos.isEmpty() ? "{}" : cabecalhos);
                    for (java.util.Iterator<String> it = h.keys(); it.hasNext(); ) { String k = it.next(); c.setRequestProperty(k, h.getString(k)); }
                    byte[] corpo = corpo64 == null || corpo64.isEmpty() ? null : android.util.Base64.decode(corpo64, android.util.Base64.DEFAULT);
                    if (corpo != null && !"GET".equals(metodo) && !"HEAD".equals(metodo)) {
                        c.setDoOutput(true);
                        c.setFixedLengthStreamingMode(corpo.length);
                        try (OutputStream o = c.getOutputStream()) { o.write(corpo); }
                    }
                    int st = c.getResponseCode();
                    InputStream in = st >= 400 ? c.getErrorStream() : c.getInputStream();
                    byte[] resp = in == null ? new byte[0] : lerTudo(in);
                    JSONObject rh = new JSONObject();
                    for (String k : new String[]{"Content-Type", "Content-Disposition", "X-Sha256"}) if (c.getHeaderField(k) != null) rh.put(k, c.getHeaderField(k));
                    js = "window.__diagResp(" + id + "," + st + "," + JSONObject.quote(rh.toString()) + ",\"" + android.util.Base64.encodeToString(resp, android.util.Base64.NO_WRAP) + "\",null)";
                } catch (Exception e) {
                    js = "window.__diagResp(" + id + ",0,null,null," + JSONObject.quote(String.valueOf(e.getMessage())) + ")";
                }
                final String fim = js;
                runOnUiThread(() -> web.evaluateJavascript(fim, null));
            }, "http-" + id).start();
        }
    }

    // ---------------------------------------------------------------- fotos (câmera ou galeria) para <input type=file>
    class Chrome extends WebChromeClient {
        // "Usar minha localização" (posição do local no mapa): pede a permissão de localização do Android
        @Override
        public void onGeolocationPermissionsShowPrompt(String origem, GeolocationPermissions.Callback cb) {
            if (checkSelfPermission(android.Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED) { cb.invoke(origem, true, false); return; }
            retornoGps = cb; origemGps = origem;
            requestPermissions(new String[]{android.Manifest.permission.ACCESS_FINE_LOCATION, android.Manifest.permission.ACCESS_COARSE_LOCATION}, PEDIR_LOCALIZACAO);
        }

        // câmera ao vivo pedida pela página (leitor de QR): só a interface do próprio app, com a permissão do Android
        @Override
        public void onPermissionRequest(PermissionRequest req) {
            boolean video = false;
            for (String r : req.getResources()) video |= PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(r);
            if (!video || !HOST.equals(req.getOrigin().getHost())) { req.deny(); return; }
            if (checkSelfPermission(android.Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) { req.grant(new String[]{PermissionRequest.RESOURCE_VIDEO_CAPTURE}); return; }
            if (pedidoCamera != null) pedidoCamera.deny();
            pedidoCamera = req;
            requestPermissions(new String[]{android.Manifest.permission.CAMERA}, PEDIR_CAMERA);
        }

        @Override
        public void onPermissionRequestCanceled(PermissionRequest req) {
            if (req == pedidoCamera) pedidoCamera = null;
        }

        @Override
        public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb, FileChooserParams p) {
            if (retornoArquivo != null) retornoArquivo.onReceiveValue(null);
            retornoArquivo = cb;
            // foto: com a permissão CAMERA declarada, o app da câmera só abre com ela concedida (pede uma vez)
            String[] tipos = p.getAcceptTypes();
            boolean ehImagem = tipos == null || tipos.length == 0 || tipos[0].isEmpty() || tipos[0].startsWith("image/");
            if (ehImagem && checkSelfPermission(android.Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED && depoisCameraFoto == null) {
                depoisCameraFoto = () -> abrirEscolha(p);
                requestPermissions(new String[]{android.Manifest.permission.CAMERA}, PEDIR_CAMERA_FOTO);
                return true;
            }
            return abrirEscolha(p);
        }
    }

    // galeria + (com permissão) foto nova pelo app da câmera
    boolean abrirEscolha(WebChromeClient.FileChooserParams p) {
        {
            Intent galeria = new Intent(Intent.ACTION_GET_CONTENT);
            galeria.addCategory(Intent.CATEGORY_OPENABLE);
            String[] aceita = p.getAcceptTypes();
            galeria.setType(aceita != null && aceita.length > 0 && !aceita[0].isEmpty() ? aceita[0] : "*/*");
            if (p.getMode() == WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE) galeria.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
            Intent escolha = Intent.createChooser(galeria, "Escolher foto");
            fotoCamera = null;
            boolean imagem = galeria.getType().startsWith("image/");
            if (imagem && Build.VERSION.SDK_INT >= 29 && checkSelfPermission(android.Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                // foto nova vai para a galeria (Imagens/Central diag)
                ContentValues cv = new ContentValues();
                cv.put(MediaStore.Images.Media.DISPLAY_NAME, "entrega-" + System.currentTimeMillis() + ".jpg");
                cv.put(MediaStore.Images.Media.MIME_TYPE, "image/jpeg");
                cv.put(MediaStore.Images.Media.RELATIVE_PATH, "Pictures/Central diag");
                fotoCamera = getContentResolver().insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, cv);
                if (fotoCamera != null) {
                    Intent cam = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
                    cam.putExtra(MediaStore.EXTRA_OUTPUT, fotoCamera);
                    cam.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
                    if (p.isCaptureEnabled()) escolha = cam;
                    else escolha.putExtra(Intent.EXTRA_INITIAL_INTENTS, new Intent[]{cam});
                }
            }
            try {
                startActivityForResult(escolha, ESCOLHER_ARQUIVO);
            } catch (Exception e) {
                if (retornoArquivo != null) retornoArquivo.onReceiveValue(null);
                retornoArquivo = null;
            }
            return true;
        }
    }

    @Override
    public void onRequestPermissionsResult(int pedido, String[] permissoes, int[] resultados) {
        super.onRequestPermissionsResult(pedido, permissoes, resultados);
        boolean ok = false;
        for (int r : resultados) ok |= r == PackageManager.PERMISSION_GRANTED;
        if (pedido == PEDIR_CAMERA) {
            if (pedidoCamera != null) { if (ok) pedidoCamera.grant(new String[]{PermissionRequest.RESOURCE_VIDEO_CAPTURE}); else pedidoCamera.deny(); }
            pedidoCamera = null; return;
        }
        if (pedido == PEDIR_CAMERA_FOTO) {
            Runnable r = depoisCameraFoto; depoisCameraFoto = null;
            if (r != null) r.run(); // sem a permissão: só a galeria
            return;
        }
        if (pedido != PEDIR_LOCALIZACAO || retornoGps == null) return;
        retornoGps.invoke(origemGps, ok, false);
        retornoGps = null;
    }

    @Override
    protected void onActivityResult(int pedido, int resultado, Intent dados) {
        super.onActivityResult(pedido, resultado, dados);
        if (pedido != ESCOLHER_ARQUIVO || retornoArquivo == null) return;
        Uri[] r = null;
        if (resultado == RESULT_OK) {
            if (dados != null && dados.getClipData() != null) {
                r = new Uri[dados.getClipData().getItemCount()];
                for (int i = 0; i < r.length; i++) r[i] = dados.getClipData().getItemAt(i).getUri();
            } else if (dados != null && dados.getData() != null) {
                r = new Uri[]{dados.getData()};
            } else if (fotoCamera != null) {
                r = new Uri[]{fotoCamera};
            }
        } else if (fotoCamera != null) {
            getContentResolver().delete(fotoCamera, null, null); // câmera cancelada: tira o arquivo vazio
        }
        retornoArquivo.onReceiveValue(r);
        retornoArquivo = null;
        fotoCamera = null;
    }
}
