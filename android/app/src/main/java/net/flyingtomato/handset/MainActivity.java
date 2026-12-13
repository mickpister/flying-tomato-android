package net.flyingtomato.handset;

import android.Manifest;
import android.app.Activity;
import android.content.pm.PackageManager;
import android.content.ContentValues;
import android.content.Intent;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.media.MediaPlayer;
import android.media.Ringtone;
import android.media.RingtoneManager;
import android.net.Uri;
import android.database.Cursor;
import android.hardware.biometrics.BiometricPrompt;
import android.os.Build;
import android.os.Bundle;
import android.os.CancellationSignal;
import android.provider.ContactsContract;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import java.io.InputStream;
import java.security.KeyStore;
import java.util.Arrays;
import java.util.Locale;
import java.util.concurrent.Executor;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import android.os.Environment;
import android.provider.MediaStore;
import android.webkit.JavascriptInterface;
import android.app.AlertDialog;
import android.view.View;
import android.widget.FrameLayout;
import android.widget.Toast;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.OutputStream;
import java.math.BigDecimal;
import java.math.BigInteger;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.atomic.AtomicBoolean;
import android.webkit.PermissionRequest;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import androidx.webkit.WebViewAssetLoader;
import androidx.webkit.WebViewClientCompat;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import java.util.Collections;
import java.util.HashSet;

/**
 * On-device Flying Tomato handset. The client is loaded from packaged assets over a
 * secure https origin so WebCrypto is available. Network is used only for the
 * published chain endpoints and for mesh calls the page itself makes.
 */
public class MainActivity extends Activity {
    private static final String START = "https://appassets.androidplatform.net/assets/www/index.html"
            + ("seed".equals(BuildConfig.FLAVOR) ? "#seed" : "");
    private WebView webView;
    private WebView dappView;
    private FrameLayout frame;
    private Ringtone ringtone;
    private MediaPlayer player;
    private String pendingLink;
    private SeedGate seeds;
    private I2pNode i2p;
    private volatile boolean vaultUnlocked = false;
    /** Container calls wait on I2P, so they run here and never on the page's own thread. */
    private final ExecutorService dinsPool =
            Executors.newFixedThreadPool(
                    3,
                    task -> {
                        Thread thread = new Thread(task, "dins");
                        thread.setDaemon(true);
                        return thread;
                    });

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        seeds = new SeedGate();
        seeds.load(this);
        i2p = new I2pNode(this, seeds);
        try {
            if (checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED
                    || checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED
                    || checkSelfPermission(Manifest.permission.READ_PHONE_STATE) != PackageManager.PERMISSION_GRANTED) {
                requestPermissions(
                        new String[] {
                            Manifest.permission.CAMERA,
                            Manifest.permission.RECORD_AUDIO,
                            Manifest.permission.READ_PHONE_STATE
                        },
                        1);
            }
        } catch (Exception ignored) {
            // A phone that refuses the request still opens the screen.
        }
        WebViewAssetLoader loader =
                new WebViewAssetLoader.Builder()
                        .addPathHandler("/assets/", new WebViewAssetLoader.AssetsPathHandler(this))
                        .build();
        webView = new WebView(this);
        frame = new FrameLayout(this);
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setUseWideViewPort(true);
        settings.setLoadWithOverviewMode(true);
        settings.setSupportZoom(true);
        settings.setBuiltInZoomControls(true);
        settings.setDisplayZoomControls(false);
        settings.setTextZoom(100);
        settings.setMediaPlaybackRequiresUserGesture(true);
        settings.setCacheMode(WebSettings.LOAD_NO_CACHE);
        webView.clearCache(true);
        webView.setWebViewClient(
                new WebViewClientCompat() {
                    @Override
                    public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                        return loader.shouldInterceptRequest(request.getUrl());
                    }

                    @Override
                    public void onPageFinished(WebView view, String url) {
                        if (pendingLink != null) deliverLink(pendingLink);
                    }

                    @Override
                    public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                        String url = request.getUrl().toString();
                        if (url.startsWith("sms:") || url.startsWith("smsto:") || url.startsWith("whatsapp:")) {
                            startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
                            return true;
                        }
                        if (url.startsWith("flyingtomato:") || url.regionMatches(true, 0, "dins:", 0, 5)) {
                            deliverLink(url);
                            return true;
                        }
                        if (handOff(url)) return true;
                        return false;
                    }
                });
        webView.addJavascriptInterface(new Saver(), "Tomato");
        i2p.attach(webView);
        i2p.start();
        webView.setWebChromeClient(
                new WebChromeClient() {
                    @Override
                    public void onPermissionRequest(PermissionRequest request) {
                        runOnUiThread(
                                () -> {
                                    java.util.ArrayList<String> grant = new java.util.ArrayList<>();
                                    for (String resource : request.getResources()) {
                                        if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(resource)) {
                                            grant.add(PermissionRequest.RESOURCE_VIDEO_CAPTURE);
                                        }
                                        if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resource)) {
                                            grant.add(PermissionRequest.RESOURCE_AUDIO_CAPTURE);
                                        }
                                    }
                                    if (grant.isEmpty()) request.deny();
                                    else request.grant(grant.toArray(new String[0]));
                                });
                    }
                });
        setContentView(frame);
        frame.addView(webView, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        if (getIntent().getData() != null) pendingLink = getIntent().getData().toString();
        webView.loadUrl(START);
    }

    private void deliverLink(String url) {
        pendingLink = url;
        if (webView == null) return;
        String quoted = JSONObject.quote(url);
        webView.evaluateJavascript("window.__tomatoOpen && window.__tomatoOpen(" + quoted + ")", null);
    }

    /** Phantom and MetaMask links are not pages this screen can show. The phone opens the app, or the store. */
    private boolean handOff(String url) {
        Uri uri = Uri.parse(url);
        String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.US);
        String host = uri.getHost() == null ? "" : uri.getHost().toLowerCase(Locale.US);
        boolean wallet =
                scheme.equals("market")
                        || scheme.equals("intent")
                        || scheme.equals("phantom")
                        || scheme.equals("solana")
                        || scheme.equals("ethereum")
                        || scheme.equals("metamask")
                        || host.equals("phantom.app")
                        || host.endsWith(".phantom.app")
                        || host.equals("metamask.app.link")
                        || host.equals("link.metamask.io");
        if (!wallet) return false;
        try {
            Intent intent =
                    scheme.equals("intent")
                            ? Intent.parseUri(url, Intent.URI_INTENT_SCHEME)
                            : new Intent(Intent.ACTION_VIEW, uri);
            intent.addCategory(Intent.CATEGORY_BROWSABLE);
            intent.setComponent(null);
            intent.setSelector(null);
            startActivity(intent);
        } catch (Exception err) {
            if (scheme.equals("market")) {
                String id = uri.getQueryParameter("id");
                if (id != null && id.matches("[a-zA-Z0-9_.]+")) {
                    startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse("https://play.google.com/store/apps/details?id=" + id)));
                    return true;
                }
            }
            Toast.makeText(this, "That wallet app is not installed on this phone.", Toast.LENGTH_LONG).show();
        }
        return true;
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        if (intent.getData() != null) deliverLink(intent.getData().toString());
    }

    public class Saver {
        @JavascriptInterface
        public void save(String name, String text) {
            if (seeds.blocked(name) || seeds.blocked(text)) {
                runOnUiThread(
                        () ->
                                Toast.makeText(
                                                MainActivity.this,
                                                "The recovery phrase stays on this phone",
                                                Toast.LENGTH_LONG)
                                        .show());
                return;
            }
            runOnUiThread(
                    () -> {
                        try {
                            if (Build.VERSION.SDK_INT < 29) {
                                // MediaStore.Downloads is Android 10+. Before that, the app's own downloads folder needs no permission.
                                java.io.File dir = getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
                                if (dir == null || (!dir.mkdirs() && !dir.isDirectory())) throw new IllegalStateException("no folder");
                                String safe = name == null ? "flyingtomato.txt" : name.replaceAll("[^A-Za-z0-9._-]", "_");
                                try (OutputStream out = new java.io.FileOutputStream(new java.io.File(dir, safe))) {
                                    out.write(text.getBytes(StandardCharsets.UTF_8));
                                }
                                Toast.makeText(MainActivity.this, "Saved in Flying Tomato's Downloads folder", Toast.LENGTH_LONG).show();
                                return;
                            }
                            ContentValues values = new ContentValues();
                            values.put(MediaStore.Downloads.DISPLAY_NAME, name);
                            values.put(MediaStore.Downloads.MIME_TYPE, "application/octet-stream");
                            values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
                            Uri uri = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                            if (uri == null) throw new IllegalStateException("no file");
                            try (OutputStream out = getContentResolver().openOutputStream(uri)) {
                                if (out == null) throw new IllegalStateException("no stream");
                                out.write(text.getBytes(StandardCharsets.UTF_8));
                            }
                            Toast.makeText(MainActivity.this, "Saved to Downloads", Toast.LENGTH_LONG).show();
                        } catch (Exception err) {
                            Toast.makeText(MainActivity.this, "Could not save the file", Toast.LENGTH_LONG).show();
                        }
                    });
        }

        @JavascriptInterface
        public void saveAsset(String asset, String name) {
            runOnUiThread(() -> writeStream(asset, name));
        }

        @JavascriptInterface
        public void pickContact(String body) {
            if (seeds.leaves(body)) {
                runOnUiThread(
                        () ->
                                Toast.makeText(
                                                MainActivity.this,
                                                "The recovery phrase stays on this phone",
                                                Toast.LENGTH_LONG)
                                        .show());
                return;
            }
            runOnUiThread(
                    () -> {
                        getIntent().putExtra("inviteBody", body);
                        startActivityForResult(
                                new Intent(Intent.ACTION_PICK, ContactsContract.CommonDataKinds.Phone.CONTENT_URI),
                                7);
                    });
        }

        @JavascriptInterface
        public void shareText(String app, String text) {
            if (seeds.leaves(text)) {
                runOnUiThread(
                        () ->
                                Toast.makeText(
                                                MainActivity.this,
                                                "The recovery phrase stays on this phone",
                                                Toast.LENGTH_LONG)
                                        .show());
                return;
            }
            runOnUiThread(
                    () -> {
                        Intent send = new Intent(Intent.ACTION_SEND);
                        send.setType("text/plain");
                        send.putExtra(Intent.EXTRA_TEXT, text);
                        if ("whatsapp".equals(app)) send.setPackage("com.whatsapp");
                        try {
                            startActivity(Intent.createChooser(send, "Invite"));
                        } catch (Exception err) {
                            Toast.makeText(MainActivity.this, "That app is not installed", Toast.LENGTH_LONG).show();
                        }
                    });
        }

        @JavascriptInterface
        public String deviceAnchor() {
            return DeviceAnchor.json(MainActivity.this);
        }

        @JavascriptInterface
        public void openSite(String url) {
            if (url == null || !url.startsWith("https://") || seeds.leaves(url)) return;
            runOnUiThread(() -> showSite(url));
        }

        @JavascriptInterface
        public void closeSite() {
            runOnUiThread(() -> teardownSite());
        }

        @JavascriptInterface
        public void web3Ask(String body) {
            handleWeb3Ask(body, false);
        }

        @JavascriptInterface
        public void web3Answer(String id, String ok, String payload) {
            final String requestId = id == null ? "" : id;
            final String good = ok == null ? "0" : ok;
            final String text = payload == null ? "" : payload;
            runOnUiThread(() -> answerSite(requestId, good, text));
        }

        @JavascriptInterface
        public void requestNotify() {
            if (Build.VERSION.SDK_INT >= 33
                    && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                requestPermissions(new String[] {Manifest.permission.POST_NOTIFICATIONS}, 2);
            }
            runOnUiThread(() -> ensureChannels());
        }

        @JavascriptInterface
        public void notify(String channel, String title, String body) {
            if (title == null || body == null || !canNotify()) return;
            if (seeds.leaves(title) || seeds.leaves(body)) return;
            final String lane = channel == null ? "pay" : channel;
            runOnUiThread(() -> showNote(lane, title, body));
        }

        @JavascriptInterface
        public void keepAwake(boolean on) {
            runOnUiThread(
                    () -> {
                        Intent intent = new Intent(MainActivity.this, ListenService.class);
                        if (on) {
                            if (Build.VERSION.SDK_INT >= 26) startForegroundService(intent);
                            else startService(intent);
                        } else {
                            stopService(intent);
                        }
                    });
        }

        @JavascriptInterface
        public void ring() {
            runOnUiThread(() -> playRing());
        }

        @JavascriptInterface
        public void silence() {
            runOnUiThread(() -> stopRing());
        }

        @JavascriptInterface
        public void pickRingtone() {
            runOnUiThread(
                    () -> {
                        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                        intent.addCategory(Intent.CATEGORY_OPENABLE);
                        intent.setType("audio/*");
                        startActivityForResult(intent, 44);
                    });
        }

        @JavascriptInterface
        public void openExternal(String url) {
            if (url == null || seeds.leaves(url)) return;
            runOnUiThread(() -> handOff(url));
        }

        @JavascriptInterface
        public String i2pStatus() {
            return i2p.statusJson();
        }

        /** The router's bandwidth class (L, O or P) from the page's measurements. Restarts the router only on a change. */
        @JavascriptInterface
        public String i2pBandwidth(String cls) {
            return i2p.setBandwidth(cls);
        }

        @JavascriptInterface
        public String dinsAdmin(String dest, String path, String body) {
            if (seeds.leaves(path) || seeds.leaves(body)) return "{\"error\":\"Refused.\"}";
            return i2p.dins(dest, path, body);
        }

        /** Same as dinsAdmin with the verb the route list names (GET, POST or PUT). */
        @JavascriptInterface
        public String dinsCall(String method, String dest, String path, String body) {
            if (seeds.leaves(path) || seeds.leaves(body)) return "{\"error\":\"Refused.\"}";
            return i2p.dins(method, dest, path, body);
        }

        /** Same call without freezing the page. The answer arrives as window.__ftDins(ticket, text). */
        @JavascriptInterface
        public void dinsAsk(String ticket, String method, String dest, String path, String body) {
            final String id = ticket == null ? "" : ticket;
            if (!id.matches("[A-Za-z0-9_.-]{1,64}")) return;
            dinsPool.execute(
                    () -> {
                        String reply =
                                seeds.leaves(path) || seeds.leaves(body)
                                        ? "{\"error\":\"Refused.\"}"
                                        : i2p.dins(method, dest, path, body);
                        runOnUiThread(
                                () -> {
                                    if (webView != null) {
                                        webView.evaluateJavascript(
                                                "window.__ftDins&&window.__ftDins(" + JSONObject.quote(id) + "," + JSONObject.quote(reply) + ")",
                                                null);
                                    }
                                });
                    });
        }

        /**
         * One line to another phone, peer to peer, with no container in between. The answer arrives as
         * window.__ftDins(ticket, text), the same way container answers do.
         */
        @JavascriptInterface
        public void i2pAsk(String ticket, String dest, String line) {
            final String id = ticket == null ? "" : ticket;
            if (!id.matches("[A-Za-z0-9_.-]{1,64}")) return;
            dinsPool.execute(
                    () -> {
                        String reply = seeds.leaves(line) ? "FT1 refused" : i2p.ask(dest, line);
                        runOnUiThread(
                                () -> {
                                    if (webView != null) {
                                        webView.evaluateJavascript(
                                                "window.__ftDins&&window.__ftDins(" + JSONObject.quote(id) + "," + JSONObject.quote(reply) + ")",
                                                null);
                                    }
                                });
                    });
        }

        /**
         * Opens a stream to another phone for a call or a large file. The answer ("FT1 open <id> ..." or a refusal)
         * arrives as window.__ftDins(ticket, text); lines from the other phone arrive as window.__i2pStream(id, line).
         */
        @JavascriptInterface
        public void i2pStreamOpen(String ticket, String dest, String first) {
            final String id = ticket == null ? "" : ticket;
            if (!id.matches("[A-Za-z0-9_.-]{1,64}")) return;
            dinsPool.execute(
                    () -> {
                        String reply = seeds.leaves(first) ? "FT1 refused" : i2p.streamOpen(dest, first);
                        runOnUiThread(
                                () -> {
                                    if (webView != null) {
                                        webView.evaluateJavascript(
                                                "window.__ftDins&&window.__ftDins(" + JSONObject.quote(id) + "," + JSONObject.quote(reply) + ")",
                                                null);
                                    }
                                });
                    });
        }

        @JavascriptInterface
        public boolean i2pStreamWrite(String id, String line) {
            return i2p.streamWrite(id, line);
        }

        @JavascriptInterface
        public void i2pStreamClose(String id) {
            i2p.streamClose(id);
        }

        /** The phrase-anchored I2P key, so restoring the 24 words restores this phone's address. */
        @JavascriptInterface
        public String i2pAnchor(String priv) {
            return i2p.anchor(priv);
        }

        /** Signed in or not. While nobody is signed in, a ping is answered "away". */
        @JavascriptInterface
        public void i2pPresent(boolean on) {
            i2p.setPresent(on);
        }

        @JavascriptInterface
        public String i2pConnect(String name, String line) {
            if (seeds.leaves(name) || seeds.leaves(line)) {
                return "ERROR The recovery phrase stays on this phone.";
            }
            return i2p.connect(name, line);
        }

        @JavascriptInterface
        public void saveLockKey(String hex) {
            if (hex == null || !hex.matches("[0-9a-fA-F]{64}")) return;
            byte[] raw = hexToBytes(hex);
            runOnUiThread(() -> enrollFingerprint(raw));
        }

        @JavascriptInterface
        public void clearLockKey() {
            runOnUiThread(() -> {
                getPreferences(MODE_PRIVATE).edit().remove("lockIv").remove("lockCt").apply();
                try {
                    KeyStore keys = KeyStore.getInstance("AndroidKeyStore");
                    keys.load(null);
                    if (keys.containsAlias("flying-tomato-screen")) {
                        keys.deleteEntry("flying-tomato-screen");
                    }
                } catch (Exception ignored) {
                    // Preferences were cleared; keystore alias may not exist on older devices.
                }
            });
        }

        @JavascriptInterface
        public void setVaultUnlocked(boolean unlocked) {
            vaultUnlocked = unlocked;
            if (!unlocked) {
                runOnUiThread(() -> {
                    if (dappView != null) {
                        dappView.evaluateJavascript("window.__ftDisconnect&&window.__ftDisconnect('Wallet locked.')", null);
                    }
                });
            }
        }

        @JavascriptInterface
        public void bioUnlock() {
            runOnUiThread(() -> openFingerprint());
        }

        @JavascriptInterface
        public void openContainerTerminal() {
            runOnUiThread(() -> startActivity(new Intent(MainActivity.this, ContainerActivity.class)));
        }

        @JavascriptInterface
        public String vpnBridgeStatus() {
            JSONObject combined = TomatoVpnService.statusJson();
            try {
                combined.put("tiers", ContainerActivity.detectContainerTiers(MainActivity.this));
            } catch (Exception ignored) {}
            return combined.toString();
        }

        @JavascriptInterface
        public void startDinsVpnBridge() {
            runOnUiThread(() -> {
                Intent prep = android.net.VpnService.prepare(MainActivity.this);
                if (prep != null) {
                    startActivityForResult(prep, 77);
                } else {
                    Intent start = new Intent(MainActivity.this, TomatoVpnService.class);
                    start.setAction(TomatoVpnService.ACTION_START);
                    startService(start);
                }
            });
        }

        @JavascriptInterface
        public void stopDinsVpnBridge() {
            runOnUiThread(() -> {
                Intent stop = new Intent(MainActivity.this, TomatoVpnService.class);
                stop.setAction(TomatoVpnService.ACTION_STOP);
                startService(stop);
            });
        }

        @JavascriptInterface
        public String configureExitVpn(String provider, String configText, boolean ackTsukuba) {
            return TomatoVpnService.configureExitVpn(provider, configText, ackTsukuba).toString();
        }

        @JavascriptInterface
        public String configureExitVpnFull(
                String provider,
                String exitMode,
                boolean allowFallback,
                boolean publicAck,
                String configText,
                boolean ackTsukuba) {
            return TomatoVpnService.configureExitVpn(
                            provider, configText, ackTsukuba, exitMode, allowFallback, publicAck)
                    .toString();
        }

        @JavascriptInterface
        public String disableExitVpn() {
            TomatoVpnService.disableExitVpn();
            return TomatoVpnService.statusJson().toString();
        }
    }

    /**
     * What a website opened in the dApp view may call. Only the wallet request and read-only RPC,
     * which never touch container secrets, lock keys, fingerprint, files, or recovery phrases.
     */
    public class SiteBridge {
        @JavascriptInterface
        public void web3Ask(String body) {
            handleWeb3Ask(body, true);
        }

        @JavascriptInterface
        public void web3Rpc(String body) {
            handleWeb3Rpc(body);
        }
    }

    private void handleWeb3Rpc(String body) {
        if (body == null || seeds.leaves(body)) return;
        runOnUiThread(() -> {
            if (dappView == null || dappView.getVisibility() != View.VISIBLE) return;
            final JSONObject json;
            final String requestId;
            try {
                json = new JSONObject(body);
                requestId = json.optString("id");
                if (requestId.isEmpty()) return;
                String nativeOrigin = originOf(dappView.getUrl());
                if (!nativeOrigin.isEmpty()) json.put("origin", nativeOrigin);
            } catch (Exception ignored) {
                return;
            }
            if (webView != null) {
                webView.evaluateJavascript(
                        "window.__tomatoRpc&&window.__tomatoRpc(" + JSONObject.quote(json.toString()) + ")",
                        null);
            }
        });
    }

    private void handleWeb3Ask(String body, boolean fromDapp) {
        if (body == null || seeds.leaves(body)) return;
        runOnUiThread(() -> {
            if (fromDapp && (dappView == null || dappView.getVisibility() != View.VISIBLE)) return;
            final String requestId;
            final String method;
            final JSONObject json;
            try {
                json = new JSONObject(body);
                requestId = json.optString("id");
                method = json.optString("method", "request");
            } catch (Exception ignored) {
                return;
            }
            if (requestId.isEmpty()) return;
            if (!vaultUnlocked) {
                answerSite(requestId, "0", "{\"code\":4100,\"message\":\"Unlock Flying Tomato first.\"}");
                return;
            }
            String lower = method.toLowerCase(Locale.US);
            if ("eth_sign".equals(lower)) {
                answerSite(
                        requestId,
                        "0",
                        "{\"code\":4200,\"message\":\"Legacy eth_sign is disabled for security. Use personal_sign or eth_signTypedData_v4.\"}");
                return;
            }
            // Prefer the native dappView URL origin so an untrusted page cannot spoof its own origin string.
            String nativeOrigin = fromDapp && dappView != null ? originOf(dappView.getUrl()) : "";
            String payloadOrigin = json.optString("origin", "").trim();
            String displayOrigin = !nativeOrigin.isEmpty() ? nativeOrigin : (!payloadOrigin.isEmpty() ? payloadOrigin : "Unknown site");
            try {
                json.put("origin", displayOrigin);
            } catch (Exception ignored) {
                // keep existing json
            }
            final String verifiedBody = json.toString();
            String prompt = formatWeb3Prompt(displayOrigin, method, json);
            AtomicBoolean decided = new AtomicBoolean(false);
            new AlertDialog.Builder(MainActivity.this)
                    .setTitle(web3Title(method))
                    .setMessage(prompt)
                    .setNegativeButton("Reject", (dialog, which) -> {
                        if (decided.compareAndSet(false, true)) {
                            answerSite(requestId, "0", "{\"code\":4001,\"message\":\"User rejected the request.\"}");
                        }
                    })
                    .setPositiveButton("Approve", (dialog, which) -> {
                        if (decided.compareAndSet(false, true) && webView != null) {
                            webView.bringToFront();
                            webView.evaluateJavascript("window.__tomatoSign&&window.__tomatoSign(" + JSONObject.quote(verifiedBody) + ")", null);
                        }
                    })
                    .setOnCancelListener(dialog -> {
                        if (decided.compareAndSet(false, true)) {
                            answerSite(requestId, "0", "{\"code\":4001,\"message\":\"User rejected the request.\"}");
                        }
                    })
                    .show();
        });
    }

    private static String originOf(String url) {
        if (url == null || url.isEmpty()) return "";
        try {
            Uri uri = Uri.parse(url);
            String scheme = uri.getScheme();
            String host = uri.getHost();
            if (scheme == null || host == null) return "";
            int port = uri.getPort();
            return port > 0 ? scheme + "://" + host + ":" + port : scheme + "://" + host;
        } catch (Exception ignored) {
            return "";
        }
    }

    private static String web3Title(String method) {
        String lower = method == null ? "" : method.toLowerCase(Locale.US);
        if (lower.equals("eth_sendtransaction") || lower.equals("signandsendtransaction") || lower.equals("signtransaction")) {
            return "Approve transaction?";
        }
        if (lower.equals("personal_sign") || lower.equals("eth_sign") || lower.startsWith("eth_signtypeddata") || lower.equals("signmessage")) {
            return "Sign message?";
        }
        if (lower.equals("eth_requestaccounts") || lower.equals("wallet_requestpermissions") || lower.equals("connect")) {
            return "Connect wallet?";
        }
        return "Site wallet request";
    }

    private static String formatWeb3Prompt(String origin, String method, JSONObject json) {
        StringBuilder out = new StringBuilder();
        out.append("Site: ").append(origin).append('\n');
        out.append("Method: ").append(method).append('\n');
        String lower = method == null ? "" : method.toLowerCase(Locale.US);
        Object rawParams = json.opt("params");
        if (lower.equals("eth_requestaccounts") || lower.equals("wallet_requestpermissions") || lower.equals("connect")) {
            out.append("\nShare your public wallet address with this site. This cannot move funds.");
        } else if (lower.equals("eth_sendtransaction") || lower.equals("eth_signtransaction")) {
            JSONObject tx = null;
            if (rawParams instanceof JSONArray && ((JSONArray) rawParams).length() > 0) {
                tx = ((JSONArray) rawParams).optJSONObject(0);
            } else if (rawParams instanceof JSONObject) {
                tx = (JSONObject) rawParams;
            }
            if (tx != null) {
                String to = tx.optString("to", "").trim();
                String valueHex = tx.optString("value", "0x0").trim();
                String chainId = tx.optString("chainId", "").trim();
                String data = tx.optString("data", "").trim();
                out.append("To: ").append(to.isEmpty() ? "(contract deployment)" : to).append('\n');
                out.append("Value: ").append(formatWeiHex(valueHex)).append('\n');
                if (!chainId.isEmpty()) {
                    out.append("Chain: ").append(formatChainId(chainId)).append('\n');
                }
                if (!data.isEmpty() && !data.equals("0x") && !data.equals("0x0")) {
                    int dataBytes = Math.max(0, (data.startsWith("0x") ? data.length() - 2 : data.length()) / 2);
                    out.append("Data (").append(dataBytes).append(" bytes): ").append(truncate(data, 66)).append('\n');
                }
            } else {
                out.append("Params: ").append(truncate(String.valueOf(rawParams), 220)).append('\n');
            }
        } else if (lower.equals("personal_sign") || lower.equals("eth_sign")) {
            String message = "";
            if (rawParams instanceof JSONArray) {
                JSONArray list = (JSONArray) rawParams;
                String first = list.length() > 0 ? list.optString(0, "") : "";
                String second = list.length() > 1 ? list.optString(1, "") : "";
                boolean firstIsAddr = first.matches("^0x[0-9a-fA-F]{40}$");
                boolean secondIsAddr = second.matches("^0x[0-9a-fA-F]{40}$");
                if (firstIsAddr && !secondIsAddr && !second.isEmpty()) {
                    message = second;
                } else {
                    message = !first.isEmpty() ? first : second;
                }
            } else if (rawParams != null) {
                message = String.valueOf(rawParams);
            }
            out.append("\nMessage:\n").append(truncate(decodeHexPreview(message), 240)).append('\n');
        } else if (lower.startsWith("eth_signtypeddata")) {
            String rawTyped = "";
            if (rawParams instanceof JSONArray) {
                JSONArray list = (JSONArray) rawParams;
                for (int i = 0; i < list.length(); i++) {
                    Object item = list.opt(i);
                    if (item instanceof String && ((String) item).contains("primaryType")) {
                        rawTyped = (String) item;
                        break;
                    }
                }
                if (rawTyped.isEmpty() && list.length() > 1) rawTyped = String.valueOf(list.opt(1));
                else if (rawTyped.isEmpty() && list.length() > 0) rawTyped = String.valueOf(list.opt(0));
            } else if (rawParams != null) {
                rawTyped = String.valueOf(rawParams);
            }
            try {
                JSONObject typed = new JSONObject(rawTyped);
                String primaryType = typed.optString("primaryType", "");
                JSONObject domain = typed.optJSONObject("domain");
                if (!primaryType.isEmpty()) out.append("Type: ").append(primaryType).append('\n');
                if (domain != null) {
                    String domainName = domain.optString("name", "");
                    String domainChain = domain.optString("chainId", "");
                    String verifying = domain.optString("verifyingContract", "");
                    if (!domainName.isEmpty()) out.append("Domain: ").append(domainName).append('\n');
                    if (!domainChain.isEmpty()) out.append("Chain: ").append(formatChainId(domainChain)).append('\n');
                    if (!verifying.isEmpty()) out.append("Contract: ").append(verifying).append('\n');
                }
                Object msg = typed.opt("message");
                if (msg != null) {
                    out.append("\nMessage:\n").append(truncate(String.valueOf(msg), 220)).append('\n');
                }
            } catch (Exception ignored) {
                out.append("\nTyped data:\n").append(truncate(rawTyped, 220)).append('\n');
            }
        } else if (lower.equals("signmessage")) {
            String hexMsg = rawParams instanceof JSONObject ? ((JSONObject) rawParams).optString("message", "") : String.valueOf(rawParams);
            out.append("\nSolana message:\n").append(truncate(decodeHexPreview(hexMsg), 240)).append('\n');
        } else if (lower.equals("signtransaction") || lower.equals("signandsendtransaction")) {
            String txHex = rawParams instanceof JSONObject ? ((JSONObject) rawParams).optString("tx", "") : "";
            int txBytes = txHex.length() / 2;
            out.append("Network: Solana\n");
            out.append("Payload (").append(txBytes).append(" bytes): ").append(truncate(txHex, 64)).append('\n');
        } else if (rawParams != null) {
            out.append("\nDetails:\n").append(truncate(String.valueOf(rawParams), 220)).append('\n');
        }
        out.append("\nNothing is signed until you tap Approve.");
        return out.toString();
    }

    private static String formatWeiHex(String raw) {
        if (raw == null || raw.isEmpty() || raw.equals("0") || raw.equals("0x") || raw.equals("0x0")) {
            return "0 ETH";
        }
        try {
            String clean = raw.startsWith("0x") || raw.startsWith("0X") ? raw.substring(2) : raw;
            BigInteger wei = new BigInteger(clean, raw.startsWith("0x") || raw.startsWith("0X") ? 16 : 10);
            BigDecimal eth = new BigDecimal(wei).movePointLeft(18).stripTrailingZeros();
            return eth.toPlainString() + " ETH (" + raw + ")";
        } catch (Exception ignored) {
            return raw;
        }
    }

    private static String formatChainId(String raw) {
        try {
            long id = raw.startsWith("0x") || raw.startsWith("0X")
                    ? Long.parseLong(raw.substring(2), 16)
                    : Long.parseLong(raw);
            if (id == 1L) return "1 (Ethereum)";
            if (id == 10L) return "10 (Optimism)";
            if (id == 137L) return "137 (Polygon)";
            if (id == 8453L) return "8453 (Base)";
            if (id == 42161L) return "42161 (Arbitrum)";
            return String.valueOf(id);
        } catch (Exception ignored) {
            return raw;
        }
    }

    private static String decodeHexPreview(String raw) {
        if (raw == null) return "";
        String clean = raw.startsWith("0x") || raw.startsWith("0X") ? raw.substring(2) : raw;
        if (!clean.isEmpty() && clean.length() % 2 == 0 && clean.matches("[0-9a-fA-F]+")) {
            try {
                byte[] bytes = hexToBytes(clean);
                String text = new String(bytes, StandardCharsets.UTF_8);
                boolean printable = true;
                for (int i = 0; i < text.length(); i++) {
                    char ch = text.charAt(i);
                    if (ch < 0x20 && ch != '\n' && ch != '\r' && ch != '\t') {
                        printable = false;
                        break;
                    }
                }
                if (printable && !text.isEmpty()) return text;
            } catch (Exception ignored) {
                // fall back to hex display
            }
        }
        return raw;
    }

    private static String truncate(String text, int max) {
        if (text == null) return "";
        return text.length() > max ? text.substring(0, max) + "..." : text;
    }

    private SecretKey screenKey() throws Exception {
        KeyStore keys = KeyStore.getInstance("AndroidKeyStore");
        keys.load(null);
        if (!keys.containsAlias("flying-tomato-screen")) {
            KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
            KeyGenParameterSpec.Builder spec =
                    new KeyGenParameterSpec.Builder("flying-tomato-screen", KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                            .setKeySize(256)
                            .setUserAuthenticationRequired(true);
            if (Build.VERSION.SDK_INT >= 30) {
                spec.setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG);
            }
            generator.init(spec.build());
            generator.generateKey();
            keys.load(null);
        }
        return (SecretKey) keys.getKey("flying-tomato-screen", null);
    }

    private void enrollFingerprint(byte[] raw) {
        if (Build.VERSION.SDK_INT < 28) {
            Arrays.fill(raw, (byte) 0);
            return;
        }
        try {
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, screenKey());
            Executor executor = getMainExecutor();
            BiometricPrompt prompt =
                    new BiometricPrompt.Builder(this)
                            .setTitle("Save fingerprint unlock")
                            .setSubtitle("The PIN and password still open the phone")
                            .setNegativeButton("Skip", executor, (dialog, which) -> {
                                Arrays.fill(raw, (byte) 0);
                                dialog.dismiss();
                            })
                            .build();
            prompt.authenticate(
                    new BiometricPrompt.CryptoObject(cipher),
                    new CancellationSignal(),
                    executor,
                    new BiometricPrompt.AuthenticationCallback() {
                        @Override
                        public void onAuthenticationSucceeded(BiometricPrompt.AuthenticationResult result) {
                            try {
                                Cipher open = result.getCryptoObject() != null ? result.getCryptoObject().getCipher() : cipher;
                                byte[] sealed = open.doFinal(raw);
                                getPreferences(MODE_PRIVATE)
                                        .edit()
                                        .putString("lockIv", Base64.encodeToString(open.getIV(), Base64.NO_WRAP))
                                        .putString("lockCt", Base64.encodeToString(sealed, Base64.NO_WRAP))
                                        .apply();
                            } catch (Exception ignored) {
                                Toast.makeText(MainActivity.this, "Fingerprint was not saved. The PIN and password still work.", Toast.LENGTH_LONG).show();
                            } finally {
                                Arrays.fill(raw, (byte) 0);
                            }
                        }

                        @Override
                        public void onAuthenticationError(int errorCode, CharSequence errString) {
                            Arrays.fill(raw, (byte) 0);
                        }
                    });
        } catch (Exception ignored) {
            Arrays.fill(raw, (byte) 0);
            Toast.makeText(this, "Fingerprint was not saved. The PIN and password still work.", Toast.LENGTH_LONG).show();
        }
    }

    private void openFingerprint() {
        if (Build.VERSION.SDK_INT < 28 || webView == null) return;
        String iv = getPreferences(MODE_PRIVATE).getString("lockIv", "");
        String ct = getPreferences(MODE_PRIVATE).getString("lockCt", "");
        if (iv.isEmpty() || ct.isEmpty()) {
            Toast.makeText(this, "Save the screen lock and confirm a fingerprint first.", Toast.LENGTH_LONG).show();
            return;
        }
        try {
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, screenKey(), new GCMParameterSpec(128, Base64.decode(iv, Base64.NO_WRAP)));
            Executor executor = getMainExecutor();
            BiometricPrompt prompt =
                    new BiometricPrompt.Builder(this)
                            .setTitle("Unlock Flying Tomato")
                            .setSubtitle("Fingerprint")
                            .setNegativeButton("Cancel", executor, (dialog, which) -> dialog.dismiss())
                            .build();
            prompt.authenticate(
                    new BiometricPrompt.CryptoObject(cipher),
                    new CancellationSignal(),
                    executor,
                    new BiometricPrompt.AuthenticationCallback() {
                        @Override
                        public void onAuthenticationSucceeded(BiometricPrompt.AuthenticationResult result) {
                            try {
                                Cipher open = result.getCryptoObject() != null ? result.getCryptoObject().getCipher() : cipher;
                                byte[] plain = open.doFinal(Base64.decode(ct, Base64.NO_WRAP));
                                String hex = bytesToHex(plain);
                                Arrays.fill(plain, (byte) 0);
                                if (webView != null) {
                                    webView.evaluateJavascript("window.__tomatoBio&&window.__tomatoBio(" + JSONObject.quote(hex) + ")", null);
                                }
                            } catch (Exception ignored) {
                                Toast.makeText(MainActivity.this, "The fingerprint did not open the lock.", Toast.LENGTH_LONG).show();
                            }
                        }
                    });
        } catch (Exception ignored) {
            Toast.makeText(this, "The fingerprint did not open the lock.", Toast.LENGTH_LONG).show();
        }
    }

    private static byte[] hexToBytes(String hex) {
        byte[] out = new byte[hex.length() / 2];
        for (int i = 0; i < out.length; i++) out[i] = (byte) Integer.parseInt(hex.substring(i * 2, i * 2 + 2), 16);
        return out;
    }

    private static String bytesToHex(byte[] raw) {
        StringBuilder out = new StringBuilder(raw.length * 2);
        for (byte value : raw) out.append(String.format(Locale.US, "%02x", value));
        return out.toString();
    }

    private void teardownSite() {
        if (dappView != null) {
            dappView.loadUrl("about:blank");
            dappView.clearHistory();
            dappView.setVisibility(View.GONE);
        }
    }

    private void answerSite(String id, String ok, String payload) {
        if (dappView == null) return;
        boolean good = "1".equals(ok);
        if (dappView.getVisibility() == View.VISIBLE) {
            dappView.bringToFront();
        }
        dappView.evaluateJavascript(
                "window.__ftResult&&window.__ftResult("
                        + JSONObject.quote(id)
                        + ","
                        + (good ? "true" : "false")
                        + ","
                        + JSONObject.quote(payload == null ? "" : payload)
                        + ")",
                null);
    }

    private void showSite(String url) {
        if (dappView == null) {
            dappView = new WebView(this);
            WebSettings siteSettings = dappView.getSettings();
            siteSettings.setJavaScriptEnabled(true);
            siteSettings.setDomStorageEnabled(true);
            siteSettings.setAllowFileAccess(false);
            siteSettings.setAllowContentAccess(false);
            dappView.addJavascriptInterface(new SiteBridge(), "Tomato");
            boolean hasDocStart = WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT);
            if (hasDocStart) {
                WebViewCompat.addDocumentStartJavaScript(
                        dappView,
                        SITE_WALLET,
                        new HashSet<>(Collections.singletonList("*")));
            }
            dappView.setWebViewClient(
                    new WebViewClient() {
                        @Override
                        public boolean shouldOverrideUrlLoading(WebView view, android.webkit.WebResourceRequest request) {
                            android.net.Uri uri = request != null ? request.getUrl() : null;
                            String scheme = uri != null && uri.getScheme() != null ? uri.getScheme().toLowerCase(java.util.Locale.ROOT) : "";
                            return !"https".equals(scheme);
                        }

                        @Override
                        public void onPageStarted(WebView view, String page, android.graphics.Bitmap icon) {
                            if (!hasDocStart) {
                                view.evaluateJavascript(SITE_WALLET, null);
                            }
                        }
                    });
            frame.addView(
                    dappView,
                    new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        }
        dappView.setVisibility(View.VISIBLE);
        dappView.bringToFront();
        dappView.loadUrl(url);
    }

    private static final String SITE_WALLET =
            "(function(){if(window.__ftAsk)return;var pending={};var READ_ONLY={"
                    + "eth_chainid:1,net_version:1,eth_accounts:1,eth_call:1,eth_getbalance:1,eth_blocknumber:1,"
                    + "eth_estimategas:1,eth_gasprice:1,eth_maxpriorityfeepergas:1,eth_feehistory:1,eth_getcode:1,"
                    + "eth_getlogs:1,eth_getstorageat:1,eth_gettransactionbyhash:1,eth_gettransactionreceipt:1,"
                    + "eth_gettransactioncount:1,eth_getblockbynumber:1,eth_getblockbyhash:1,wallet_getpermissions:1,web3_clientversion:1};"
                    + "function mkErr(payload){try{var parsed=JSON.parse(payload);if(parsed&&typeof parsed==='object'&&typeof parsed.code==='number'){"
                    + "var e=new Error(parsed.message||'Request failed.');e.code=parsed.code;if(parsed.data!==undefined)e.data=parsed.data;return e;}}catch(_){}"
                    + "var f=new Error(payload||'Rejected.');f.code=4001;return f;}"
                    + "window.__ftResult=function(id,ok,payload){var job=pending[id];if(!job)return;delete pending[id];"
                    + "if(ok){try{job.ok(JSON.parse(payload));}catch(e){job.ok(payload);}}else job.no(mkErr(payload));};"
                    + "window.__ftAsk=function(method,params,chain){var id=Math.random().toString(16).slice(2)+Date.now().toString(16);"
                    + "return new Promise(function(ok,no){pending[id]={ok:ok,no:no};"
                    + "var msg=JSON.stringify({id:id,origin:location.origin,chain:chain||'eth',method:method,params:params});"
                    + "if(chain!=='sol'&&READ_ONLY[String(method||'').toLowerCase()]&&Tomato.web3Rpc){Tomato.web3Rpc(msg);}else{Tomato.web3Ask(msg);}});};"
                    + "function emitter(){var map={};return{on:function(e,fn){(map[e]=map[e]||[]).push(fn);},"
                    + "once:function(e,fn){var w=function(){this.off(e,w);fn.apply(this,arguments);};this.on(e,w);},"
                    + "off:function(e,fn){var a=map[e];if(!a)return;var i=a.indexOf(fn);if(i>=0)a.splice(i,1);},"
                    + "emit:function(e){var a=(map[e]||[]).slice();var args=Array.prototype.slice.call(arguments,1);for(var i=0;i<a.length;i++)try{a[i].apply(null,args);}catch(_){}}};}"
                    + "var ethEv=emitter(),ethChain='0x1',ethAccounts=[],ethConn=true;"
                    + "var eth={isFlyingTomato:true,isMetaMask:true,isConnected:function(){return ethConn;},"
                    + "get chainId(){return ethChain;},get networkVersion(){return String(parseInt(ethChain,16)||1);},"
                    + "get selectedAddress(){return ethAccounts[0]||null;},"
                    + "request:function(args){var m=args&&args.method,p=args&&args.params;"
                    + "if(String(m||'').toLowerCase()==='eth_sign'){var er=new Error('Legacy eth_sign is disabled.');er.code=4200;return Promise.reject(er);}"
                    + "return window.__ftAsk(m,p===undefined?[]:p,'eth').then(function(res){"
                    + "if(m==='eth_requestAccounts'&&Array.isArray(res)){ethAccounts=res.slice();ethEv.emit('accountsChanged',ethAccounts.slice());}"
                    + "if(m==='wallet_switchEthereumChain'&&p&&p[0]&&p[0].chainId){ethChain=String(p[0].chainId).toLowerCase();ethEv.emit('chainChanged',ethChain);}"
                    + "if(m==='wallet_addEthereumChain'&&p&&p[0]&&p[0].chainId){ethChain=String(p[0].chainId).toLowerCase();ethEv.emit('chainChanged',ethChain);}"
                    + "if(m==='wallet_revokePermissions'){ethAccounts=[];ethEv.emit('accountsChanged',[]);}"
                    + "return res;});},"
                    + "send:function(a,b){if(typeof a==='string')return eth.request({method:a,params:b});if(typeof b==='function'){eth.sendAsync(a,b);return;}return eth.request(a).then(function(r){return{jsonrpc:'2.0',id:a.id||1,result:r};});},"
                    + "sendAsync:function(p,cb){eth.request(p).then(function(r){cb(null,{jsonrpc:'2.0',id:p&&p.id||1,result:r});},function(e){cb(e,{jsonrpc:'2.0',id:p&&p.id||1,error:{code:e.code||-32603,message:e.message}});});},"
                    + "on:function(e,f){ethEv.on(e,f);return eth;},once:function(e,f){ethEv.once(e,f);return eth;},"
                    + "addListener:function(e,f){ethEv.on(e,f);return eth;},removeListener:function(e,f){ethEv.off(e,f);return eth;},off:function(e,f){ethEv.off(e,f);return eth;}};"
                    + "window.ethereum=eth;"
                    + "var info=Object.freeze({uuid:'f171a700-70a7-4000-8000-000000000001',name:'Flying Tomato',rdns:'app.flyingtomato',icon:'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A//www.w3.org/2000/svg%22%20viewBox%3D%220%200%2064%2064%22%3E%3Crect%20width%3D%2264%22%20height%3D%2264%22%20rx%3D%2214%22%20fill%3D%22%23e10600%22/%3E%3C/svg%3E'});"
                    + "function announce(){window.dispatchEvent(new CustomEvent('eip6963:announceProvider',{detail:Object.freeze({info:info,provider:eth})}));}"
                    + "window.addEventListener('eip6963:requestProvider',announce);announce();"
                    + "function b58(s){var A='123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';var z=0;while(s[z]==='1')z++;var n=[];var len=0;"
                    + "for(var i=z;i<s.length;i++){var carry=A.indexOf(s[i]);if(carry<0)throw new Error('bad');for(var j=0;j<len;j++){carry+=n[j]*58;n[j]=carry&255;carry>>=8;}while(carry){n[len++]=carry&255;carry>>=8;}}"
                    + "var out=new Uint8Array(z+len);for(var k=0;k<len;k++)out[z+k]=n[len-1-k];return out;}"
                    + "function hex0x(bytes){var out='0x';for(var i=0;i<bytes.length;i++){var h=bytes[i].toString(16);out+=h.length<2?'0'+h:h;}return out;}"
                    + "function serTx(tx){if(tx instanceof Uint8Array)return tx;try{return tx.serialize({requireAllSignatures:false,verifySignatures:false});}catch(_){return tx.serialize();}}"
                    + "var solEv=emitter(),solKey=null,solConn=false;"
                    + "function mkPub(addr){var bytes=b58(addr);return{toBytes:function(){return bytes.slice();},toString:function(){return addr;},toBase58:function(){return addr;}};}"
                    + "var sol={isPhantom:true,isFlyingTomato:true,get isConnected(){return solConn;},get publicKey(){return solKey;},"
                    + "connect:function(opts){return window.__ftAsk('connect',{onlyIfTrusted:!!(opts&&opts.onlyIfTrusted)},'sol').then(function(addr){solKey=mkPub(addr);solConn=true;solEv.emit('connect',solKey);return{publicKey:solKey};});},"
                    + "disconnect:function(){solKey=null;solConn=false;solEv.emit('disconnect');return Promise.resolve();},"
                    + "signMessage:function(message,display){return window.__ftAsk('signMessage',{message:hex0x(message),display:display||'utf8'},'sol').then(function(enc){return{signature:b58(enc),publicKey:solKey};});},"
                    + "signTransaction:function(tx){var raw=serTx(tx);return window.__ftAsk('signTransaction',{tx:hex0x(raw)},'sol').then(function(enc){var sb=b58(enc);return{serialize:function(){return sb.slice();}};});},"
                    + "signAllTransactions:function(txs){return window.__ftAsk('signAllTransactions',{txs:txs.map(function(t){return hex0x(serTx(t));})},'sol').then(function(arr){return arr.map(function(enc){var sb=b58(enc);return{serialize:function(){return sb.slice();}};});});},"
                    + "signAndSendTransaction:function(tx,opts){var raw=serTx(tx);return window.__ftAsk('signAndSendTransaction',{tx:hex0x(raw),sendOptions:opts},'sol').then(function(sig){return{signature:sig,publicKey:solKey};});},"
                    + "on:function(e,f){solEv.on(e,f);},once:function(e,f){solEv.once(e,f);},off:function(e,f){solEv.off(e,f);}};"
                    + "window.solana=sol;window.phantom={solana:sol};"
                    + "var wsAccts=[],wsL=[];function wsEmit(){for(var i=0;i<wsL.length;i++)try{wsL[i]({accounts:wsAccts.slice()});}catch(_){}}"
                    + "function syncWs(){wsAccts=solKey?[Object.freeze({address:solKey.toBase58(),publicKey:solKey.toBytes(),chains:['solana:mainnet'],features:['solana:signTransaction','solana:signAndSendTransaction','solana:signMessage']})]:[];wsEmit();}"
                    + "sol.on('connect',syncWs);sol.on('disconnect',syncWs);"
                    + "var stdW=Object.freeze({version:'1.0.0',name:'Flying Tomato',icon:info.icon,chains:['solana:mainnet'],get accounts(){return wsAccts;},features:Object.freeze({"
                    + "'standard:connect':{version:'1.0.0',connect:function(i){return sol.connect({onlyIfTrusted:!!(i&&i.silent)}).then(function(){syncWs();return{accounts:wsAccts};});}},"
                    + "'standard:disconnect':{version:'1.0.0',disconnect:function(){return sol.disconnect();}},"
                    + "'standard:events':{version:'1.0.0',on:function(e,fn){if(e==='change')wsL.push(fn);return function(){var idx=wsL.indexOf(fn);if(idx>=0)wsL.splice(idx,1);};}},"
                    + "'solana:signTransaction':{version:'1.0.0',supportedTransactionVersions:['legacy',0],signTransaction:function(){var ins=Array.prototype.slice.call(arguments);return sol.signAllTransactions(ins.map(function(x){return x.transaction;})).then(function(rs){return rs.map(function(r){return{signedTransaction:r.serialize()};});});}},"
                    + "'solana:signAndSendTransaction':{version:'1.0.0',supportedTransactionVersions:['legacy',0],signAndSendTransaction:function(){var ins=Array.prototype.slice.call(arguments);return Promise.all(ins.map(function(x){return sol.signAndSendTransaction(x.transaction,x.options).then(function(r){return{signature:b58(r.signature)};});}));}},"
                    + "'solana:signMessage':{version:'1.0.0',signMessage:function(){var ins=Array.prototype.slice.call(arguments);return Promise.all(ins.map(function(x){return sol.signMessage(x.message).then(function(r){return{signedMessage:x.message,signature:r.signature};});}));}}})});"
                    + "function regWs(api){if(api&&typeof api.register==='function')api.register(stdW);}"
                    + "window.addEventListener('wallet-standard:app-ready',function(e){if(e&&e.detail)regWs(e.detail);});"
                    + "window.dispatchEvent(new CustomEvent('wallet-standard:register-wallet',{detail:regWs}));"
                    + "window.__ftDisconnect=function(msg){ethAccounts=[];ethConn=false;ethEv.emit('accountsChanged',[]);ethEv.emit('disconnect',{code:4900,message:msg||'Disconnected.'});sol.disconnect();};})();";

    private boolean canNotify() {
        if (Build.VERSION.SDK_INT < 33) return true;
        return checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED;
    }

    private void ensureChannels() {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationManager manager = getSystemService(NotificationManager.class);
        String[] ids = {"pay", "people", "market", "forum", "calls"};
        String[] names = {"Payments", "People", "Marketplace", "Forum", "Calls"};
        for (int i = 0; i < ids.length; i++) {
            if (manager.getNotificationChannel(ids[i]) != null) continue;
            int importance = "calls".equals(ids[i]) || "pay".equals(ids[i]) ? NotificationManager.IMPORTANCE_HIGH : NotificationManager.IMPORTANCE_DEFAULT;
            manager.createNotificationChannel(new NotificationChannel(ids[i], names[i], importance));
        }
    }

    private void showNote(String channel, String title, String body) {
        ensureChannels();
        NotificationManager manager = getSystemService(NotificationManager.class);
        Notification note =
                new Notification.Builder(this, channel)
                        .setContentTitle(title)
                        .setContentText(body)
                        .setSmallIcon(android.R.drawable.stat_notify_chat)
                        .setAutoCancel(true)
                        .build();
        manager.notify(title.hashCode() ^ body.hashCode(), note);
    }

    private java.io.File ringFile() {
        return new java.io.File(getFilesDir(), "ringtone");
    }

    private void playRing() {
        stopRing();
        try {
            if (ringFile().isFile()) {
                player = new MediaPlayer();
                player.setDataSource(ringFile().getAbsolutePath());
                player.setLooping(true);
                player.prepare();
                player.start();
                return;
            }
            ringtone = RingtoneManager.getRingtone(this, RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE));
            if (ringtone != null) ringtone.play();
        } catch (Exception err) {
            Toast.makeText(this, "The ring did not play", Toast.LENGTH_LONG).show();
        }
    }

    private void stopRing() {
        if (player != null) {
            player.stop();
            player.release();
            player = null;
        }
        if (ringtone != null) {
            ringtone.stop();
            ringtone = null;
        }
    }

    private void writeStream(String asset, String name) {
        if (Build.VERSION.SDK_INT < 29) {
            Toast.makeText(this, "Saving needs a newer Android", Toast.LENGTH_LONG).show();
            return;
        }
        try (InputStream in = getAssets().open(asset)) {
            ContentValues values = new ContentValues();
            values.put(MediaStore.Downloads.DISPLAY_NAME, name);
            values.put(MediaStore.Downloads.MIME_TYPE, "application/zip");
            values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
            Uri uri = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
            if (uri == null) throw new IllegalStateException("no file");
            try (OutputStream out = getContentResolver().openOutputStream(uri)) {
                if (out == null) throw new IllegalStateException("no stream");
                byte[] buffer = new byte[8192];
                int read;
                while ((read = in.read(buffer)) >= 0) out.write(buffer, 0, read);
            }
            Toast.makeText(this, "Saved to Downloads", Toast.LENGTH_LONG).show();
        } catch (Exception err) {
            Toast.makeText(this, "Could not save the file", Toast.LENGTH_LONG).show();
        }
    }

    @Override
    protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request == 77) {
            if (result == RESULT_OK) {
                Intent start = new Intent(this, TomatoVpnService.class);
                start.setAction(TomatoVpnService.ACTION_START);
                startService(start);
            }
            return;
        }
        if (result != RESULT_OK || data == null || data.getData() == null) return;
        if (request == 44) {
            Uri picked = data.getData();
            try (InputStream in = getContentResolver().openInputStream(picked);
                    OutputStream out = new java.io.FileOutputStream(ringFile())) {
                if (in == null) return;
                byte[] buf = new byte[8192];
                int n;
                while ((n = in.read(buf)) >= 0) out.write(buf, 0, n);
                Toast.makeText(this, "Ring saved on this phone", Toast.LENGTH_LONG).show();
            } catch (Exception err) {
                Toast.makeText(this, "That sound was not saved", Toast.LENGTH_LONG).show();
            }
            return;
        }
        if (request != 7) return;
        try (Cursor cursor = getContentResolver().query(data.getData(), new String[] {ContactsContract.CommonDataKinds.Phone.NUMBER}, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                String number = cursor.getString(0);
                String saved = getIntent().getStringExtra("inviteBody");
                String body = saved == null || saved.isEmpty()
                        ? "Join me on Flying Tomato. Search my @name after you install. It is not on Google Play."
                        : saved;
                startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse("sms:" + number + "?body=" + Uri.encode(body))));
            }
        } catch (Exception err) {
            Toast.makeText(this, "That contact could not be opened", Toast.LENGTH_LONG).show();
        }
    }

    @Override
    public void onBackPressed() {
        if (dappView != null && dappView.getVisibility() == View.VISIBLE) {
            if (dappView.canGoBack()) {
                dappView.goBack();
                return;
            }
            teardownSite();
            return;
        }
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
            return;
        }
        super.onBackPressed();
    }

    @Override
    protected void onDestroy() {
        stopRing();
        if (i2p != null) {
            i2p.attach(null);
            if (!ListenService.isRunning()) {
                i2p.stop();
            }
        }
        dinsPool.shutdownNow();
        if (dappView != null) {
            dappView.destroy();
            dappView = null;
        }
        if (webView != null) {
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }
}
