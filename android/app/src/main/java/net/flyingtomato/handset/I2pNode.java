package net.flyingtomato.handset;

import android.app.Activity;
import android.webkit.WebView;
import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Locale;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import org.json.JSONObject;

/** Starts the packaged i2pd binary and speaks SAM to that process only. */
public final class I2pNode {
    private final Activity activity;
    private final SeedGate seeds;
    private volatile WebView webView;
    private volatile String hello = "";
    private volatile String destination = "";
    private volatile String b32 = "";
    private volatile String error = "";
    private volatile String lastLog = "";
    private volatile boolean started;
    private volatile boolean stopped;
    private volatile Thread runner;
    private volatile Socket sessionSocket;
    private final java.util.Set<Socket> acceptSockets = java.util.concurrent.ConcurrentHashMap.newKeySet();

    public I2pNode(Activity activity, SeedGate seeds) {
        this.activity = activity;
        this.seeds = seeds;
    }

    public void attach(WebView webView) {
        this.webView = webView;
    }

    public synchronized void start() {
        if (started && !stopped) return;
        stopped = false;
        started = true;
        Thread thread = new Thread(this::run, "i2pd");
        thread.setDaemon(true);
        runner = thread;
        thread.start();
    }

    /** Stops the embedded i2pd router, closes all SAM/stream/acceptor sockets, and releases port 7656. */
    public synchronized void stop() {
        stopped = true;
        started = false;
        generation.incrementAndGet();
        webView = null;
        Socket currentSession = sessionSocket;
        sessionSocket = null;
        if (currentSession != null) {
            try {
                currentSession.close();
            } catch (Exception ignored) {
                // already closed
            }
        }
        for (String id : streams.keySet()) {
            streamClose(id);
        }
        for (Socket acceptor : acceptSockets) {
            try {
                acceptor.close();
            } catch (Exception ignored) {
                // already closed
            }
        }
        acceptSockets.clear();
        Thread t = runner;
        runner = null;
        if (t != null) {
            t.interrupt();
        }
        Process running = router;
        router = null;
        if (running != null) {
            running.destroy();
            try {
                if (!running.waitFor(500, TimeUnit.MILLISECONDS)) {
                    running.destroyForcibly();
                }
            } catch (InterruptedException interrupted) {
                running.destroyForcibly();
                Thread.currentThread().interrupt();
            }
        }
        b32 = "";
        destination = "";
        hello = "";
    }

    public String statusJson() {
        JSONObject json = new JSONObject();
        try {
            json.put("hello", hello);
            json.put("b32", b32);
            json.put("error", error);
            // The public destination only. The private key never leaves the files directory.
            json.put("destination", destination);
            json.put("anchored", anchored);
            json.put("anchorError", anchorError);
            json.put("acceptors", live.get());
            json.put("present", present);
            json.put("streams", streams.size());
            json.put("bandwidth", runningBand.isEmpty() ? bandClass() : runningBand);
            json.put("transit", false);
        } catch (Exception ignored) {
            // status is best-effort
        }
        return json.toString();
    }

    /** Version 0.01 entry point. It always meant POST, so it still does. */
    public String dins(String destination, String path, String body) {
        return dins("POST", destination, path, body);
    }

    /** One request to a container over I2P. GET, POST and PUT are the only verbs the route list uses. */
    public String dins(String method, String destination, String path, String body) {
        try {
            String verb = DinsWire.verb(method);
            if (verb == null) return DinsWire.refused("That method is not part of the protocol.");
            if (!DinsWire.pathOk(path)) return DinsWire.refused("That route is not part of the protocol.");
            seeds.assertClear(path);
            seeds.assertClear(body == null ? "" : body);
            if (!DirectWire.fullDestination(destination)) return DinsWire.refused("That destination is not a container.");
            // Building an I2P tunnel can take a while. The read timeout is per read, not per request.
            Socket socket = openSam(60000);
            try {
                String greeted = exchange(socket, HELLO);
                if (!greeted.contains("RESULT=OK")) return DinsWire.refused("The router did not answer.");
                String ready = exchange(socket, "STREAM CONNECT ID=ft DESTINATION=" + destination.trim() + " SILENT=false\n");
                if (!ready.contains("RESULT=OK")) return DinsWire.refused("The container did not accept the stream.");
                byte[] payload = verb.equals("GET") ? new byte[0] : (body == null ? "{}" : body).getBytes(StandardCharsets.UTF_8);
                OutputStream out = socket.getOutputStream();
                out.write(DinsWire.head(verb, path, payload.length));
                out.write(payload);
                out.flush();
                String reply = DinsWire.body(socket.getInputStream());
                return reply == null ? DinsWire.refused("The container's reply was larger than this phone reads.") : reply;
            } finally {
                socket.close();
            }
        } catch (Exception err) {
            return DinsWire.refused("The container did not answer.");
        }
    }

    /** Version 0.01 entry point for invite links: one line to a .b32.i2p name. Kept for older pages. */
    public String connect(String name, String line) {
        String reply = ask(name, line == null ? "" : line.replace("\n", " "));
        return reply.startsWith("FT1 unreachable") || reply.startsWith("FT1 offline") ? "Waiting for others to join the network." : reply;
    }

    // ------------------------------------------------------------------ the router and the session

    private static final String HELLO = "HELLO VERSION MIN=3.1 MAX=3.1\n";
    private static final int ACCEPTORS = 3;
    private static final int CONTROL_MAX = 8192;
    private final AtomicInteger generation = new AtomicInteger();
    private final DirectWire limiter = DirectWire.limiter();
    private volatile Process router;
    private volatile boolean present;
    private volatile boolean anchored;
    private volatile String anchorError = "";
    private final AtomicInteger live = new AtomicInteger();

    private File dataDir() {
        return new File(activity.getFilesDir(), "i2pd");
    }

    /** Keeps the router and the session up for as long as the screen lives. A lost session is rebuilt with backoff. */
    private void run() {
        long wait = 2000L;
        while (!stopped && !activity.isFinishing()) {
            try {
                ensureRouter();
                if (stopped) return;
                serveSession();
                wait = 2000L;
            } catch (Exception err) {
                if (stopped) return;
                String message = err.getMessage() == null ? "" : err.getMessage();
                if (message.contains("not in this build")
                        || message.contains("not executable")
                        || message.contains("already in use")) {
                    error = message;
                }
            }
            if (stopped) return;
            try {
                Thread.sleep(wait);
            } catch (InterruptedException interrupted) {
                Thread.currentThread().interrupt();
                return;
            }
            wait = Math.min(60000L, wait * 2);
        }
    }

    private void ensureRouter() throws Exception {
        if (stopped) return;
        Process running = router;
        if (running != null && running.isAlive() && portOpen()) return;
        File dir = dataDir();
        if (!dir.mkdirs() && !dir.isDirectory()) throw new IllegalStateException("No data directory.");
        copyAssets("i2pd/certificates", new File(dir, "certificates"));
        File conf = new File(dir, "i2pd.conf");
        File logFile = new File(dir, "i2pd.log");
        String band = bandClass();
        write(conf, DirectWire.routerConf(band, logFile.getAbsolutePath()));
        runningBand = band;
        // Remove any legacy writable-directory binary copy left by earlier builds (Android 10+ W^X blocks exec there).
        File legacyExec = new File(dir, "i2pd.bin");
        if (legacyExec.isFile()) legacyExec.delete();
        // Execute the packaged binary directly from nativeLibraryDir (read-only SELinux apk_data_file context).
        File packed = new File(activity.getApplicationInfo().nativeLibraryDir, "libi2pd.so");
        if (!packed.isFile()) {
            throw new IllegalStateException("The I2P router binary (libi2pd.so) is not in this build.");
        }
        if (!packed.canExecute()) {
            throw new IllegalStateException("The I2P router binary (libi2pd.so) is not executable on this device.");
        }
        // Another app's SAM port is never used: it could read every stream this phone opens.
        if (portOpen()) throw new IllegalStateException("Port 7656 is already in use, so this phone did not start its own router.");
        ProcessBuilder builder =
                new ProcessBuilder(packed.getAbsolutePath(), "--datadir", dir.getAbsolutePath(), "--conf", conf.getAbsolutePath());
        builder.directory(dir);
        builder.redirectErrorStream(true);
        Process process = builder.start();
        router = process;
        Thread logger =
                new Thread(
                        () -> {
                            try (BufferedReader reader = new BufferedReader(new InputStreamReader(process.getInputStream()))) {
                                String line;
                                while ((line = reader.readLine()) != null) remember(line);
                            } catch (Exception ignored) {
                                // the router process ended
                            }
                        },
                        "i2pd-log");
        logger.setDaemon(true);
        logger.start();
        long deadline = System.currentTimeMillis() + 90000L;
        while (System.currentTimeMillis() < deadline && !portOpen()) {
            if (stopped || activity.isFinishing()) {
                process.destroy();
                return;
            }
            if (!process.isAlive()) throw new IllegalStateException("The router stopped while starting.");
            Thread.sleep(400);
        }
        if (stopped) {
            process.destroy();
            return;
        }
        if (!portOpen()) throw new IllegalStateException("The router did not open its port.");
        hello = sam(HELLO.trim() + "\n", 20000);
    }

    /** The phrase-anchored key when the page has given one, otherwise a key this phone made once and kept. */
    private String sessionKey(boolean useAnchor) throws Exception {
        File anchorFile = new File(dataDir(), "anchor.key");
        if (useAnchor && anchorFile.isFile()) {
            String priv = read(anchorFile);
            if (DirectWire.fullDestination(priv)) return priv;
        }
        File kept = new File(dataDir(), "kept.key");
        String priv = kept.isFile() ? read(kept) : "";
        if (DirectWire.fullDestination(priv)) return priv;
        String made = sam("DEST GENERATE SIGNATURE_TYPE=7 CRYPTO_TYPE=4\n", 20000);
        priv = field(made, "PRIV");
        if (!DirectWire.fullDestination(priv)) throw new IllegalStateException("The router did not make a key.");
        writeAtomic(kept, priv);
        return priv;
    }

    private void serveSession() throws Exception {
        boolean tryAnchor = new File(dataDir(), "anchor.key").isFile();
        Socket session = openSam(120000);
        try {
            if (!exchange(session, HELLO).contains("RESULT=OK")) throw new IllegalStateException("SAM hello failed.");
            String priv = sessionKey(tryAnchor);
            String created = exchange(session, "SESSION CREATE STYLE=STREAM ID=ft DESTINATION=" + priv + " SIGNATURE_TYPE=7\n");
            if (!created.contains("RESULT=OK")) {
                if (tryAnchor && created.contains("INVALID_KEY")) {
                    // A key the router will not load is set aside, and the kept key takes over on the next round.
                    new File(dataDir(), "anchor.key").renameTo(new File(dataDir(), "anchor.refused"));
                    anchorError = "The router refused the address made from the recovery phrase.";
                }
                throw new IllegalStateException("The router refused the session.");
            }
            String named = exchange(session, "NAMING LOOKUP NAME=ME\n");
            String pub = field(named, "VALUE");
            if (!DirectWire.fullDestination(pub)) throw new IllegalStateException("The router did not name this phone.");
            destination = pub;
            b32 = base32(sha256(i2p64(pub))) + ".b32.i2p";
            anchored = tryAnchor;
            if (tryAnchor) anchorError = "";
            sessionSocket = session;
            int gen = generation.incrementAndGet();
            for (int i = 0; i < ACCEPTORS; i++) {
                Thread thread = new Thread(() -> acceptLoop(gen), "i2p-accept");
                thread.setDaemon(true);
                thread.start();
            }
            session.setSoTimeout(0);
            InputStream in = session.getInputStream();
            while (!stopped && !activity.isFinishing()) {
                String line = readControl(in);
                if (line == null) break; // the router dropped the session
                if (line.startsWith("PING")) {
                    session.getOutputStream().write(("PONG" + line.substring(4) + "\n").getBytes(StandardCharsets.UTF_8));
                    session.getOutputStream().flush();
                }
            }
        } finally {
            generation.incrementAndGet();
            sessionSocket = null;
            b32 = "";
            destination = "";
            try {
                session.close();
            } catch (Exception ignored) {
                // already closed
            }
        }
    }

    /** Takes the phrase-anchored private key from the page. The session is rebuilt with it when it differs. */
    public String anchor(String priv) {
        try {
            if (!DirectWire.fullDestination(priv) || priv.trim().length() < 600) return "refused";
            File dir = dataDir();
            if (!dir.mkdirs() && !dir.isDirectory()) return "refused";
            File anchorFile = new File(dir, "anchor.key");
            if (anchorFile.isFile() && read(anchorFile).equals(priv.trim())) return anchored ? "same" : "pending";
            writeAtomic(anchorFile, priv.trim());
            new File(dir, "anchor.refused").delete();
            Socket current = sessionSocket;
            if (current != null) current.close();
            return "changed";
        } catch (Exception err) {
            return "refused";
        }
    }

    // ------------------------------------------------------------- bandwidth class

    /** The class the running router was started with, for the Node screen. */
    private volatile String runningBand = "";

    private String bandClass() {
        try {
            File file = new File(dataDir(), "bandwidth.txt");
            String cls = file.isFile() ? DirectWire.bandClass(read(file)) : null;
            return cls == null ? "L" : cls;
        } catch (Exception err) {
            return "L";
        }
    }

    /**
     * Takes the class the page chose from measured throughput. The router restarts only when the class changes:
     * "same" when it is already the class, "changed" when it was saved and the router is restarting, "refused" else.
     */
    public String setBandwidth(String value) {
        String cls = DirectWire.bandClass(value);
        if (cls == null) return "refused";
        try {
            if (cls.equals(bandClass()) && (runningBand.isEmpty() || cls.equals(runningBand))) return "same";
            File dir = dataDir();
            if (!dir.mkdirs() && !dir.isDirectory()) return "refused";
            writeAtomic(new File(dir, "bandwidth.txt"), cls);
            Process running = router;
            if (running != null && !cls.equals(runningBand)) {
                // the session loop sees the router gone and starts it again with the new configuration
                running.destroy();
                // let the old router let go of its port before the session loop starts the new one
                running.waitFor(5, TimeUnit.SECONDS);
                Socket current = sessionSocket;
                if (current != null) current.close();
            }
            return "changed";
        } catch (Exception err) {
            return "refused";
        }
    }

    /** Whether someone is signed in on this phone. A ping is answered "away" otherwise. */
    public void setPresent(boolean on) {
        present = on;
    }

    private void acceptLoop(int gen) {
        live.incrementAndGet();
        try {
            while (!stopped && !activity.isFinishing() && gen == generation.get()) {
                Socket socket = null;
                try {
                    socket = openSam(0);
                    acceptSockets.add(socket);
                    if (!exchange(socket, HELLO).contains("RESULT=OK")) throw new IllegalStateException("hello");
                    // SILENT=false: a silent accept sends no status line. The caller's destination line is read and dropped.
                    String accepted = exchange(socket, "STREAM ACCEPT ID=ft SILENT=false\n");
                    if (!accepted.contains("RESULT=OK")) throw new IllegalStateException(accepted);
                    socket.setSoTimeout(0);
                    InputStream in = socket.getInputStream();
                    String caller = DirectWire.readLine(in, CONTROL_MAX);
                    if (caller == null || caller.isEmpty()) continue;
                    // A caller that connects and then says nothing would hold this acceptor forever.
                    socket.setSoTimeout(30000);
                    String first = DirectWire.readLine(in, DirectWire.LINE_MAX);
                    boolean wantsStream = first != null && "stream".equals(DirectWire.verb(first));
                    String id = wantsStream ? "i" + streamSeq.incrementAndGet() : "";
                    String reply = wantsStream && streams.size() >= STREAMS_MAX ? "FT1 busy" : answer(first, id);
                    OutputStream out = socket.getOutputStream();
                    out.write((reply + "\n").getBytes(StandardCharsets.UTF_8));
                    out.flush();
                    if (wantsStream && reply.startsWith("FT1 stream-ok")) {
                        // This socket now belongs to the stream's own reader; this acceptor goes back to accepting.
                        acceptSockets.remove(socket);
                        adopt(id, socket);
                        socket = null;
                    }
                } catch (Exception err) {
                    if (stopped) return;
                    try {
                        Thread.sleep(2000);
                    } catch (InterruptedException interrupted) {
                        Thread.currentThread().interrupt();
                        return;
                    }
                } finally {
                    if (socket != null) {
                        acceptSockets.remove(socket);
                        try {
                            socket.close();
                        } catch (Exception ignored) {
                            // already closed
                        }
                    }
                }
            }
        } finally {
            live.decrementAndGet();
        }
    }

    /** One inbound line, one reply. The page decides; this side only checks size, rate and the recovery phrase. */
    private String answer(String line) {
        return answer(line, "");
    }

    private String answer(String line, String streamId) {
        if (line == null) return "FT1 refused too-large";
        if (!limiter.admit(System.currentTimeMillis())) return "FT1 busy";
        if (seeds.leaves(line)) return "FT1 refused";
        if (DirectWire.verb(line).isEmpty()) return "FT1 unknown";
        if (!present && "ping".equals(DirectWire.verb(line))) return "FT1 away";
        String reply = askPage(line, streamId);
        return seeds.leaves(reply) ? "FT1 refused" : reply;
    }

    private String askPage(String line, String streamId) {
        WebView view = webView;
        if (view == null) return "FT1 away";
        String quoted = JSONObject.quote(line) + "," + JSONObject.quote(streamId);
        // Pages from before this version only have __i2pInbound, which shows a notice and returns nothing.
        String script =
                "(function(){try{if(window.__i2pLine)return String(window.__i2pLine(" + quoted + "));"
                        + "if(window.__i2pInbound){window.__i2pInbound(" + JSONObject.quote(line) + ");return 'FT1 accepted';}"
                        + "return 'FT1 away';}catch(e){return 'FT1 refused';}})()";
        CountDownLatch done = new CountDownLatch(1);
        AtomicReference<String> value = new AtomicReference<>(null);
        activity.runOnUiThread(
                () ->
                        view.evaluateJavascript(
                                script,
                                result -> {
                                    value.set(result);
                                    done.countDown();
                                }));
        try {
            if (!done.await(8, TimeUnit.SECONDS)) return "FT1 busy";
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            return "FT1 busy";
        }
        return DirectWire.pageReply(value.get(), "FT1 away");
    }

    // ------------------------------------------------------------- open streams

    /** Calls and large files keep one stream open instead of building a tunnel per line. */
    private static final int STREAMS_MAX = 8;
    /** A stream with no line either way for this long is closed. A call sends many lines a second. */
    private static final int STREAM_IDLE_MS = 120000;
    private final java.util.concurrent.ConcurrentHashMap<String, Socket> streams = new java.util.concurrent.ConcurrentHashMap<>();
    private final AtomicInteger streamSeq = new AtomicInteger();

    /** Resolves a full destination or a .b32.i2p name to the full destination, or "" when it cannot. */
    private String resolve(String target) throws Exception {
        String dest = target == null ? "" : target.trim();
        if (DirectWire.b32Address(dest)) {
            String lookup = sam("NAMING LOOKUP NAME=" + dest.toLowerCase(Locale.US) + "\n", 30000);
            dest = lookup.contains("RESULT=OK") ? field(lookup, "VALUE") : "";
        }
        return DirectWire.fullDestination(dest) ? dest : "";
    }

    /**
     * Opens a stream to another phone with a first line ("FT1 stream ...") and keeps it if that phone answers
     * "FT1 stream-ok". Returns "FT1 open <id> <their reply>" or the refusal. Blocking.
     */
    public String streamOpen(String target, String first) {
        Socket socket = null;
        try {
            if (!DirectWire.lineOk(first) || !"stream".equals(DirectWire.verb(first))) return "FT1 refused";
            seeds.assertClear(first);
            if (b32.isEmpty()) return "FT1 offline";
            if (streams.size() >= STREAMS_MAX) return "FT1 busy";
            String dest = resolve(target);
            if (dest.isEmpty()) return "FT1 unreachable";
            if (dest.equals(destination)) return "FT1 refused self";
            socket = openSam(60000);
            if (!exchange(socket, HELLO).contains("RESULT=OK")) return "FT1 unreachable";
            String ready = exchange(socket, "STREAM CONNECT ID=ft DESTINATION=" + dest + " SILENT=false\n");
            if (!ready.contains("RESULT=OK")) return "FT1 unreachable";
            OutputStream out = socket.getOutputStream();
            out.write((first + "\n").getBytes(StandardCharsets.UTF_8));
            out.flush();
            String reply = DirectWire.readLine(socket.getInputStream(), DirectWire.LINE_MAX);
            if (reply == null || !reply.startsWith("FT1 stream-ok")) return reply == null || reply.isEmpty() ? "FT1 unreachable" : reply;
            String id = "o" + streamSeq.incrementAndGet();
            adopt(id, socket);
            socket = null;
            return "FT1 open " + id + " " + reply;
        } catch (SecurityException refused) {
            return "FT1 refused";
        } catch (Exception err) {
            return "FT1 unreachable";
        } finally {
            if (socket != null) {
                try {
                    socket.close();
                } catch (Exception ignored) {
                    // already closed
                }
            }
        }
    }

    /** One line on an open stream. False when the stream is gone or the line is not allowed. */
    public boolean streamWrite(String id, String line) {
        Socket socket = id == null ? null : streams.get(id);
        if (socket == null || !DirectWire.lineOk(line) || seeds.leaves(line)) return false;
        try {
            synchronized (socket) {
                OutputStream out = socket.getOutputStream();
                out.write((line + "\n").getBytes(StandardCharsets.UTF_8));
                out.flush();
            }
            return true;
        } catch (Exception err) {
            streamClose(id);
            return false;
        }
    }

    public void streamClose(String id) {
        Socket socket = id == null ? null : streams.remove(id);
        if (socket == null) return;
        try {
            socket.close();
        } catch (Exception ignored) {
            // already closed
        }
    }

    /** Registers the socket and reads its lines on a thread of its own, handing each to the page in order. */
    private void adopt(String id, Socket socket) {
        streams.put(id, socket);
        Thread reader =
                new Thread(
                        () -> {
                            try {
                                socket.setSoTimeout(STREAM_IDLE_MS);
                                InputStream in = socket.getInputStream();
                                while (streams.get(id) == socket) {
                                    String line = DirectWire.readStreamLine(in, DirectWire.LINE_MAX);
                                    if (line == null) break; // closed, idle too long, or a line over the cap
                                    if (line.isEmpty() || seeds.leaves(line)) continue;
                                    toPage(id, line);
                                }
                            } catch (Exception ended) {
                                // the stream ended
                            } finally {
                                streamClose(id);
                                toPage(id, null);
                            }
                        },
                        "i2p-stream");
        reader.setDaemon(true);
        reader.start();
    }

    private void toPage(String id, String line) {
        WebView view = webView;
        if (view == null) return;
        String script =
                "window.__i2pStream&&window.__i2pStream(" + JSONObject.quote(id) + "," + (line == null ? "null" : JSONObject.quote(line)) + ")";
        activity.runOnUiThread(() -> view.evaluateJavascript(script, null));
    }

    /** One line to another phone and its one-line answer. Blocking: callers run it off the page's thread. */
    public String ask(String target, String line) {
        try {
            if (!DirectWire.lineOk(line)) return "FT1 refused";
            seeds.assertClear(line);
            if (b32.isEmpty()) return "FT1 offline";
            String dest = resolve(target);
            if (dest.isEmpty()) return "FT1 unreachable";
            if (dest.equals(destination)) return "FT1 refused self";
            Socket socket = openSam(60000);
            try {
                if (!exchange(socket, HELLO).contains("RESULT=OK")) return "FT1 unreachable";
                String ready = exchange(socket, "STREAM CONNECT ID=ft DESTINATION=" + dest + " SILENT=false\n");
                if (!ready.contains("RESULT=OK")) return "FT1 unreachable";
                OutputStream out = socket.getOutputStream();
                out.write((line + "\n").getBytes(StandardCharsets.UTF_8));
                out.flush();
                String reply = DirectWire.readLine(socket.getInputStream(), DirectWire.LINE_MAX);
                return reply == null || reply.isEmpty() ? "FT1 unreachable" : reply;
            } finally {
                socket.close();
            }
        } catch (SecurityException refused) {
            return "FT1 refused";
        } catch (Exception err) {
            return "FT1 unreachable";
        }
    }

    private String sam(String command, int timeoutMs) throws Exception {
        Socket socket = openSam(timeoutMs);
        try {
            String greeted = exchange(socket, HELLO);
            if (!greeted.contains("RESULT=OK")) return greeted;
            return exchange(socket, command);
        } finally {
            socket.close();
        }
    }

    private Socket openSam(int timeoutMs) throws Exception {
        Socket socket = new Socket();
        socket.connect(new InetSocketAddress("127.0.0.1", 7656), Math.max(timeoutMs, 5000));
        socket.setSoTimeout(timeoutMs == 0 ? 0 : timeoutMs);
        return socket;
    }

    private static String exchange(Socket socket, String command) throws Exception {
        OutputStream out = socket.getOutputStream();
        out.write(command.getBytes(StandardCharsets.UTF_8));
        out.flush();
        return readLine(socket);
    }

    private static String readLine(Socket socket) throws Exception {
        String line = DirectWire.readLine(socket.getInputStream(), CONTROL_MAX);
        return line == null ? "" : line;
    }

    /** A SAM control line, or null at the end of the stream. Overlong lines are skipped, not cut. */
    private static String readControl(InputStream in) throws Exception {
        ByteArrayOutputStream raw = new ByteArrayOutputStream();
        boolean any = false;
        boolean over = false;
        while (true) {
            int next = in.read();
            if (next < 0) return any ? (over ? "" : new String(raw.toByteArray(), StandardCharsets.UTF_8)) : null;
            any = true;
            if (next == '\n') return over ? "" : new String(raw.toByteArray(), StandardCharsets.UTF_8);
            if (next == '\r') continue;
            if (raw.size() >= CONTROL_MAX) over = true;
            else raw.write(next);
        }
    }

    private static String read(File file) throws Exception {
        try (InputStream in = new FileInputStream(file)) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            copy(in, out);
            return new String(out.toByteArray(), StandardCharsets.UTF_8).trim();
        }
    }

    /** Written beside the target and renamed over it, so a crash never leaves half a key. */
    private static void writeAtomic(File file, String text) throws Exception {
        File tmp = new File(file.getParentFile(), file.getName() + ".tmp");
        write(tmp, text);
        if (!tmp.renameTo(file)) throw new IllegalStateException("The key was not saved.");
    }

    private static String field(String line, String key) {
        String needle = key + "=";
        int at = line.indexOf(needle);
        if (at < 0) return "";
        int start = at + needle.length();
        int end = line.indexOf(' ', start);
        return end < 0 ? line.substring(start) : line.substring(start, end);
    }

    private void remember(String line) {
        String next = (lastLog + " " + line).trim();
        if (next.length() > 280) next = next.substring(next.length() - 280);
        lastLog = next;
    }

    /** A refused connect means the router has not opened the port yet. It is not a seed-phrase refusal. */
    private static boolean portOpen() {
        Socket socket = new Socket();
        try {
            socket.connect(new InetSocketAddress("127.0.0.1", 7656), 400);
            return true;
        } catch (Exception refused) {
            return false;
        } finally {
            try {
                socket.close();
            } catch (Exception ignored) {
                // already closed
            }
        }
    }


    private void copyAssets(String assetPath, File dest) throws Exception {
        String[] names = activity.getAssets().list(assetPath);
        if (names != null && names.length > 0) {
            if (!dest.mkdirs() && !dest.isDirectory()) return;
            for (String name : names) copyAssets(assetPath + "/" + name, new File(dest, name));
            return;
        }
        File parent = dest.getParentFile();
        if (parent != null) parent.mkdirs();
        try (InputStream in = activity.getAssets().open(assetPath);
                OutputStream out = new FileOutputStream(dest)) {
            copy(in, out);
        }
    }

    /** InputStream.transferTo and readAllBytes arrived in Android 13 (API 33). This app runs from Android 8 (API 26). */
    private static void copy(InputStream in, OutputStream out) throws java.io.IOException {
        byte[] buffer = new byte[16384];
        int n;
        while ((n = in.read(buffer)) > 0) out.write(buffer, 0, n);
    }

    private static void write(File file, String text) throws Exception {
        try (OutputStream out = new FileOutputStream(file)) {
            out.write(text.getBytes(StandardCharsets.UTF_8));
        }
    }

    private static final String I2P64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-~";

    private static byte[] i2p64(String text) {
        String clean = text.replace("=", "");
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        int buffer = 0;
        int bits = 0;
        for (int i = 0; i < clean.length(); i++) {
            int value = I2P64.indexOf(clean.charAt(i));
            if (value < 0) continue;
            buffer = (buffer << 6) | value;
            bits += 6;
            if (bits >= 8) {
                bits -= 8;
                out.write((buffer >> bits) & 0xff);
            }
        }
        return out.toByteArray();
    }

    private static byte[] sha256(byte[] data) throws Exception {
        return MessageDigest.getInstance("SHA-256").digest(data);
    }

    private static String base32(byte[] data) {
        String alphabet = "abcdefghijklmnopqrstuvwxyz234567";
        StringBuilder out = new StringBuilder();
        int buffer = 0;
        int bits = 0;
        for (byte item : data) {
            buffer = (buffer << 8) | (item & 0xff);
            bits += 8;
            while (bits >= 5) {
                bits -= 5;
                out.append(alphabet.charAt((buffer >> bits) & 31));
            }
        }
        if (bits > 0) out.append(alphabet.charAt((buffer << (5 - bits)) & 31));
        return out.toString().toLowerCase(Locale.US);
    }
}
