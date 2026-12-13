package net.flyingtomato.handset;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertTrue;

import org.json.JSONObject;
import org.junit.Test;

/** The device anchor's pure part: a stable material string, a 128-hex SHA-512, and no raw identifier in the output. */
public class AnchorTest {
    @Test
    public void materialIsStableAndHashedWithoutRawIdentifiers() throws Exception {
        String m = AnchorMaterial.material("vendor/model/1:13/TP1A/1:user/release-keys", "a1b2c3", "read", "356938035643809", "3059abcd");
        assertEquals("firmware:vendor/model/1:13/TP1A/1:user/release-keys\nandroid:a1b2c3\nimei:read:356938035643809\nkey:3059abcd", m);
        JSONObject out = new JSONObject(AnchorMaterial.json(m, "read", true));
        String hash = out.getString("hash");
        assertEquals(128, hash.length());
        assertTrue(hash.matches("[0-9a-f]{128}"));
        assertEquals(hash, new JSONObject(AnchorMaterial.json(m, "read", true)).getString("hash"));
        assertEquals("read", out.getString("imei"));
        assertTrue(out.getBoolean("keystore"));
        String text = out.toString();
        assertFalse(text.contains("356938035643809"));
        assertFalse(text.contains("a1b2c3"));
        // a known vector: SHA-512 of "abc"
        assertEquals("ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f", AnchorMaterial.sha512("abc"));
    }

    @Test
    public void everyPartChangesTheHash() throws Exception {
        String base = AnchorMaterial.sha512(AnchorMaterial.material("f", "a", "read", "1", "k"));
        assertNotEquals(base, AnchorMaterial.sha512(AnchorMaterial.material("f2", "a", "read", "1", "k")));
        assertNotEquals(base, AnchorMaterial.sha512(AnchorMaterial.material("f", "a2", "read", "1", "k")));
        assertNotEquals(base, AnchorMaterial.sha512(AnchorMaterial.material("f", "a", "refused", "1", "k")));
        assertNotEquals(base, AnchorMaterial.sha512(AnchorMaterial.material("f", "a", "read", "2", "k")));
        assertNotEquals(base, AnchorMaterial.sha512(AnchorMaterial.material("f", "a", "read", "1", "k2")));
        // a null from the OS is the same as empty, never the word "null"
        assertEquals(AnchorMaterial.material("f", "", "empty", "", "k"), AnchorMaterial.material("f", null, "empty", null, "k"));
    }
}
