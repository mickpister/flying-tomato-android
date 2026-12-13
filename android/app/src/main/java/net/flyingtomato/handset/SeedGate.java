package net.flyingtomato.handset;

import android.content.Context;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.HashSet;
import java.util.Set;

/** Drops a recovery phrase before it can be written to a socket or a shared file. */
public final class SeedGate {
    private static final int RUN = 12;
    private final Set<String> words = new HashSet<>();

    private boolean ready;

    public SeedGate() {}

    /** Call only after the activity context is attached. A missing list does not kill the screen. */
    public void load(Context context) {
        try (BufferedReader reader =
                new BufferedReader(
                        new InputStreamReader(context.getAssets().open("bip39.txt"), StandardCharsets.UTF_8))) {
            String line;
            while ((line = reader.readLine()) != null) {
                String word = line.trim().toLowerCase(java.util.Locale.ROOT);
                if (word.length() >= 3) words.add(word);
            }
            ready = words.size() >= 2000;
        } catch (Exception err) {
            ready = false;
        }
    }

    public boolean blocked(String text) {
        if (text == null || text.isEmpty()) return false;
        if (!ready) return longEnough(text);
        return LeakRule.phrase(words, text);
    }

    /** Without the dictionary, twelve letter-tokens in a row are still refused. */
    private static boolean longEnough(String text) {
        int run = 0;
        boolean inWord = false;
        for (int i = 0; i <= text.length(); i++) {
            char at = i == text.length() ? ' ' : text.charAt(i);
            boolean letter = (at >= 'a' && at <= 'z') || (at >= 'A' && at <= 'Z');
            if (letter) inWord = true;
            else {
                if (inWord) {
                    run += 1;
                    if (run >= RUN) return true;
                }
                inWord = false;
                if (at != ' ' && at != '\n' && at != '\t') run = 0;
            }
        }
        return false;
    }

    public void assertClear(String text) {
        if (blocked(text)) throw new SecurityException("The recovery phrase stays on this phone.");
        if (walletFile(text)) throw new SecurityException("The wallet file stays on this phone.");
    }

    /** The wallet file may be saved on this phone. It may not be shared or sent. */
    public boolean walletFile(String text) {
        return LeakRule.walletFile(text);
    }

    public boolean leaves(String text) {
        return blocked(text) || walletFile(text);
    }
}
