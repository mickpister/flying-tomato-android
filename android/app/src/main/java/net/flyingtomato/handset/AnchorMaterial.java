package net.flyingtomato.handset;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Locale;
import org.json.JSONObject;

/**
 * The pure part of the device anchor: the material string and its SHA-512, with no Android dependency so the JVM
 * tests can pin the format. The IMEI itself and the Android id never leave this class except inside the hash.
 */
public final class AnchorMaterial {
    private AnchorMaterial() {}

    public static String material(String firmware, String androidId, String imeiState, String imei, String publicKey) {
        return "firmware:"
                + nz(firmware)
                + "\nandroid:"
                + nz(androidId)
                + "\nimei:"
                + nz(imeiState)
                + ":"
                + nz(imei)
                + "\nkey:"
                + nz(publicKey);
    }

    /** The object the page reads: hash (128 hex), imei state and whether the hardware key store answered. */
    public static String json(String material, String imeiState, boolean keystore) {
        JSONObject json = new JSONObject();
        try {
            json.put("hash", sha512(material));
            json.put("imei", nz(imeiState));
            json.put("keystore", keystore);
        } catch (Exception ignored) {
            // the page treats an object without a 128-character hash as no anchor
        }
        return json.toString();
    }

    public static String sha512(String material) throws Exception {
        return hex(MessageDigest.getInstance("SHA-512").digest(material.getBytes(StandardCharsets.UTF_8)));
    }

    public static String hex(byte[] raw) {
        StringBuilder out = new StringBuilder(raw.length * 2);
        for (byte item : raw) out.append(String.format(Locale.US, "%02x", item));
        return out.toString();
    }

    private static String nz(String value) {
        return value == null ? "" : value;
    }
}
