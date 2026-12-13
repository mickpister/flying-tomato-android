package net.flyingtomato.handset;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.Locale;

/**
 * The container request and reply, with no Android types so it can be tested on any JVM.
 * The phone and the container share one route list (protocol.mjs). This class only refuses what
 * cannot be a route and frames the bytes. It never opens a socket.
 */
final class DinsWire {
    /** Same number as LIMITS.replyBytes in contract.mjs: the largest restore the phone will read. */
    static final int REPLY_CAP = 16 * 1024 * 1024;

    private DinsWire() {}

    /** Returns the upper-case verb, or null when it is not one the protocol uses. */
    static String verb(String method) {
        String verb = method == null ? "POST" : method.trim().toUpperCase(Locale.ROOT);
        return verb.equals("GET") || verb.equals("POST") || verb.equals("PUT") ? verb : null;
    }

    /** A route begins /v1/ and cannot carry a space, a line break or a control character into the request line. */
    static boolean pathOk(String path) {
        if (path == null || !path.startsWith("/v1/") || path.length() > 2048) return false;
        for (int i = 0; i < path.length(); i++) {
            char at = path.charAt(i);
            if (at <= 0x20 || at == 0x7f) return false;
        }
        return true;
    }

    static byte[] head(String verb, String path, int length) {
        String json = verb.equals("GET") ? "" : "Content-Type: application/json\r\n";
        String text = verb + " " + path + " HTTP/1.1\r\nHost: dins\r\n" + json + "Content-Length: " + length + "\r\nConnection: close\r\n\r\n";
        return text.getBytes(StandardCharsets.US_ASCII);
    }

    /** Reads the whole reply and returns the body. Returns null when the reply is larger than the cap. */
    static String body(InputStream in) throws IOException {
        ByteArrayOutputStream got = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int n;
        while ((n = in.read(buf)) >= 0) {
            got.write(buf, 0, n);
            if (got.size() > REPLY_CAP) return null;
        }
        String text = new String(got.toByteArray(), StandardCharsets.UTF_8);
        int split = text.indexOf("\r\n\r\n");
        return split >= 0 ? text.substring(split + 4) : text;
    }

    static String refused(String message) {
        return "{\"error\":\"" + message.replace("\\", "\\\\").replace("\"", "\\\"") + "\"}";
    }
}
