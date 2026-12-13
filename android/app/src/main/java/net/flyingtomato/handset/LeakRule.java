package net.flyingtomato.handset;

import java.util.Set;

/**
 * The phone's phrase and wallet-file gate, with no Android dependency so the JVM tests run it against the shared
 * vectors in tests/leak-vectors.json. Same rule as vault.ts phraseMaterial: the text is split into lower-case letter
 * runs, runs shorter than three letters are skipped, and twelve dictionary words in a row mark a recovery phrase.
 */
public final class LeakRule {
    public static final int RUN = 12;

    private LeakRule() {}

    public static boolean phrase(Set<String> words, String text) {
        if (text == null || text.isEmpty()) return false;
        String lower = text.toLowerCase(java.util.Locale.ROOT);
        StringBuilder token = new StringBuilder();
        int run = 0;
        for (int i = 0; i <= lower.length(); i++) {
            char at = i == lower.length() ? ' ' : lower.charAt(i);
            if (at >= 'a' && at <= 'z') {
                token.append(at);
                continue;
            }
            if (token.length() >= 3) {
                if (words.contains(token.toString())) {
                    run += 1;
                    if (run >= RUN) return true;
                } else run = 0;
            }
            token.setLength(0);
        }
        return false;
    }

    /** Both wallet-file markers the phone writes. The check is case-sensitive, as in vault.ts. */
    public static boolean walletFile(String text) {
        return text != null && (text.contains("FLYING-TOMATO-WALLET-DAT") || text.contains("FLYINGTOMATO-WALLET-DAT"));
    }
}
