package net.flyingtomato.handset;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.HashSet;
import java.util.Set;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;

/** The phrase and wallet gate agrees with vault.ts on every shared vector (tests/leak-vectors.json in both repos). */
public class LeakTest {
    /** Gradle runs unit tests in android/app; -Dft.root=<phone repo> overrides that. */
    private static File root() {
        String given = System.getProperty("ft.root");
        return given != null ? new File(given) : new File("../..");
    }

    @Test
    public void sharedVectorsAgree() throws Exception {
        File base = root();
        Set<String> words = new HashSet<>();
        for (String line : Files.readAllLines(new File(base, "android/app/src/main/assets/bip39.txt").toPath(), StandardCharsets.UTF_8)) {
            String word = line.trim().toLowerCase();
            if (word.length() >= 3) words.add(word);
        }
        assertTrue(words.size() >= 2000);
        String json = new String(Files.readAllBytes(new File(base, "tests/leak-vectors.json").toPath()), StandardCharsets.UTF_8);
        JSONArray vectors = new JSONObject(json).getJSONArray("vectors");
        assertTrue(vectors.length() >= 10);
        for (int i = 0; i < vectors.length(); i++) {
            JSONObject v = vectors.getJSONObject(i);
            String text = v.getString("text");
            assertEquals("phrase: " + text, v.getBoolean("phrase"), LeakRule.phrase(words, text));
            assertEquals("wallet: " + text, v.getBoolean("wallet"), LeakRule.walletFile(text));
        }
    }
}
