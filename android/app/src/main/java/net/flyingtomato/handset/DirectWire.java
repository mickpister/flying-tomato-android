package net.flyingtomato.handset;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import org.json.JSONArray;

/**
 * Rules for the phone-to-phone line protocol, kept free of Android types so they can be tested on their own.
 *
 * One stream carries one line each way. The caller writes "FT1 <verb> [body]\n" and the answering phone writes one
 * reply line. Verbs: ping, hello, card, wire. The page decides every reply; this class only checks shape and size.
 */
public final class DirectWire {
    /** A sealed note is at most 48,000 characters of JSON. The verb and a little room fit inside this. */
    public static final int LINE_MAX = 65536;
    /** Inbound lines accepted per minute, all callers together. I2P hides callers, so there is no per-caller count. */
    public static final int PER_MINUTE = 120;

    private static final String I2P64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-~";

    private long windowStart;
    private int windowCount;

    private DirectWire() {}

    public static DirectWire limiter() {
        return new DirectWire();
    }

    /** Fixed one-minute window. Returns false once the minute's allowance is spent. */
    public synchronized boolean admit(long nowMs) {
        if (nowMs - windowStart >= 60000L) {
            windowStart = nowMs;
            windowCount = 0;
        }
        if (windowCount >= PER_MINUTE) return false;
        windowCount += 1;
        return true;
    }

    /** A full public destination in I2P base64. Type 7 keys are 524 characters; older types are shorter. */
    public static boolean fullDestination(String value) {
        if (value == null) return false;
        String v = value.trim();
        if (v.length() < 387 || v.length() > 1200) return false;
        int pad = 0;
        for (int i = 0; i < v.length(); i++) {
            char c = v.charAt(i);
            if (c == '=') {
                pad += 1;
                continue;
            }
            if (pad > 0 || I2P64.indexOf(c) < 0) return false;
        }
        return pad <= 2;
    }

    /** A 52-character .b32.i2p address, the short form an invite link carries. */
    public static boolean b32Address(String value) {
        return value != null && value.trim().toLowerCase(java.util.Locale.US).matches("[a-z2-7]{52}\\.b32\\.i2p");
    }

    /** What may be written to a peer: one FT1 line, no line breaks, not larger than the reader on the far side takes. */
    public static boolean lineOk(String line) {
        if (line == null || !line.startsWith("FT1 ") || line.length() > LINE_MAX) return false;
        for (int i = 0; i < line.length(); i++) {
            char c = line.charAt(i);
            if (c == '\n' || c == '\r' || c == 0) return false;
        }
        return true;
    }

    /**
     * Reads one line. Returns null when the line is longer than max instead of cutting it, because a cut note is a
     * different note: the signature would fail far away from the cause.
     */
    public static String readLine(InputStream in, int max) throws java.io.IOException {
        ByteArrayOutputStream raw = new ByteArrayOutputStream();
        while (true) {
            int next = in.read();
            if (next < 0) break;
            if (next == '\n') break;
            if (next == '\r') continue;
            if (raw.size() >= max) return null;
            raw.write(next);
        }
        return new String(raw.toByteArray(), StandardCharsets.UTF_8);
    }

    /**
     * One line from an open stream. Null at the end of the stream; an overlong line ends the stream (throws), since a
     * stream cannot skip to the next line boundary safely once it has lost one.
     */
    public static String readStreamLine(InputStream in, int max) throws java.io.IOException {
        ByteArrayOutputStream raw = new ByteArrayOutputStream();
        boolean any = false;
        while (true) {
            int next = in.read();
            if (next < 0) return any ? new String(raw.toByteArray(), StandardCharsets.UTF_8) : null;
            any = true;
            if (next == '\n') return new String(raw.toByteArray(), StandardCharsets.UTF_8);
            if (next == '\r') continue;
            if (raw.size() >= max) throw new java.io.IOException("line over the cap");
            raw.write(next);
        }
    }

    /**
     * evaluateJavascript hands back the script's value as JSON: a quoted string, "null", or something else.
     * Only a string that is itself a valid reply line is passed on.
     */
    public static String pageReply(String value, String fallback) {
        if (value == null || value.isEmpty() || "null".equals(value)) return fallback;
        try {
            Object item = new JSONArray("[" + value + "]").get(0);
            if (!(item instanceof String)) return fallback;
            String text = (String) item;
            return lineOk(text) ? text : fallback;
        } catch (Exception err) {
            return fallback;
        }
    }

    /** The verb of an inbound line, or "" when it is not an FT1 line. */
    public static String verb(String line) {
        if (line == null || !line.startsWith("FT1 ")) return "";
        int end = line.indexOf(' ', 4);
        return end < 0 ? line.substring(4) : line.substring(4, end);
    }

    /**
     * The i2pd bandwidth class, when the page asks for one the phone may use: L (32 KB/s), O (256 KB/s) or P
     * (2048 KB/s). The page picks it from measured throughput (bandwidth.ts). Anything else is null.
     */
    public static String bandClass(String value) {
        if (value == null) return null;
        String v = value.trim();
        return "L".equals(v) || "O".equals(v) || "P".equals(v) ? v : null;
    }

    /**
     * The router's configuration. notransit=true whatever the class: a phone carries traffic for its own contacts
     * only, never general I2P transit. An unknown class falls back to L.
     */
    public static String routerConf(String band, String logPath) {
        String cls = bandClass(band);
        return "ipv4=true\nipv6=false\nnotransit=true\nbandwidth="
                + (cls == null ? "L" : cls)
                + "\nnat=false\nupnp.enabled=false\n"
                + "sam.enabled=true\nsam.address=127.0.0.1\nsam.port=7656\n"
                + "log=file\nloglevel=warn\nlogfile="
                + logPath
                + "\ndaemon=false\n";
    }
}
