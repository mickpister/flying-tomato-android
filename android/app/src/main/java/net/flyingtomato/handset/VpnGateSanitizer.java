package net.flyingtomato.handset;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Pure-JVM (zero Android dependencies) anti-RCE sanitizer for OpenVPN / WireGuard Exit VPN profiles
 * and deterministic DINS virtual subnet mapper (`10.250.<1..254>.<2..254>`).
 *
 * Parity with desktop `exit-vpn.mjs` and `dins-subnet-bridge.mjs`.
 */
public final class VpnGateSanitizer {
    public static final String TSUKUBA_LOG_WARNING =
            "ACADEMIC DISCLOSURE: University of Tsukuba VPN Gate volunteer relays log source IPs, "
                    + "timestamps, destination hostnames/IPs/ports, and byte counts for at least 3 months. "
                    + "Never route .tomato or VoDINS traffic through VPN Gate.";

    private static final Set<String> SAFE_OVPN = Collections.unmodifiableSet(new HashSet<>(Arrays.asList(
            "client", "dev", "proto", "remote", "resolv-retry", "nobind", "persist-key",
            "persist-tun", "cipher", "data-ciphers", "data-ciphers-fallback", "auth", "verb",
            "remote-cert-tls", "tls-client", "key-direction", "mssfix", "tun-mtu", "fragment",
            "auth-nocache", "comp-lzo", "compress", "ncp-ciphers", "tls-version-min",
            "reneg-sec", "keepalive", "ping", "ping-restart")));

    private static final Set<String> SAFE_OVPN_BLOCKS = Collections.unmodifiableSet(new HashSet<>(Arrays.asList(
            "ca", "cert", "key", "tls-auth", "tls-crypt", "tls-crypt-v2")));

    private static final Set<String> SAFE_WG_IFACE = Collections.unmodifiableSet(new HashSet<>(Arrays.asList(
            "privatekey", "address", "mtu", "listenport")));

    private static final Set<String> SAFE_WG_PEER = Collections.unmodifiableSet(new HashSet<>(Arrays.asList(
            "publickey", "presharedkey", "endpoint", "allowedips", "persistentkeepalive")));

    /** All 15 verified VPN providers with official API + programmatic WireGuard/OpenVPN key provisioning. */
    public static final Set<String> API_VPN_PROVIDERS = Collections.unmodifiableSet(new LinkedHashSet<>(Arrays.asList(
            "mullvad", "ivpn", "airvpn", "protonvpn", "windscribe",
            "pia", "azirevpn", "mozilla", "nordvpn", "surfshark",
            "ovpn", "warp", "tailscale", "hideme", "njalla")));

    public static final Set<String> ALL_KNOWN_PROVIDERS = Collections.unmodifiableSet(new LinkedHashSet<>(Arrays.asList(
            "mullvad", "ivpn", "airvpn", "protonvpn", "windscribe",
            "pia", "azirevpn", "mozilla", "nordvpn", "surfshark",
            "ovpn", "warp", "tailscale", "hideme", "njalla",
            "custom-wireguard", "custom-openvpn", "vpngate-tsukuba")));

    public static boolean isApiKeyProvider(String provider) {
        if (provider == null) return false;
        return API_VPN_PROVIDERS.contains(provider.trim().toLowerCase(Locale.US));
    }

    public static boolean isKnownProvider(String provider) {
        if (provider == null) return false;
        return ALL_KNOWN_PROVIDERS.contains(provider.trim().toLowerCase(Locale.US));
    }

    /** Normalizes exit relay visibility mode (`private` default, or `public` shared mesh exit). */
    public static String normalizeExitMode(String mode) {
        if (mode != null && mode.trim().equalsIgnoreCase("public")) return "public";
        return "private";
    }

    /** Auto-detects WireGuard vs OpenVPN format and runs strict anti-RCE sanitization. */
    public static SanitizedProfile sanitizeForProvider(String provider, String rawConfig) {
        String prov = provider == null ? "" : provider.trim().toLowerCase(Locale.US);
        if (!isKnownProvider(prov)) {
            throw new IllegalArgumentException("Unsupported Exit VPN provider: " + provider);
        }
        String text = rawConfig == null ? "" : rawConfig;
        if (prov.equals("custom-openvpn") || prov.equals("vpngate-tsukuba")) {
            return sanitizeOvpn(text);
        }
        if (prov.equals("custom-wireguard")) {
            return sanitizeWireGuard(text);
        }
        // API VPN providers support WireGuard (preferred) or OpenVPN fallback profiles
        if (text.contains("[Interface]") && text.contains("[Peer]")) {
            return sanitizeWireGuard(text);
        }
        return sanitizeOvpn(text);
    }

    private static final Pattern BLOCK_OPEN = Pattern.compile("^<([a-z0-9-]+)>$", Pattern.CASE_INSENSITIVE);
    private static final Pattern IPV4_RE = Pattern.compile("^(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})$");
    private static final Pattern WG_KEY_RE = Pattern.compile("^[A-Za-z0-9+/]{42,44}={0,2}$");
    private static final Pattern WG_EP_RE = Pattern.compile("^(\\[?[0-9a-zA-Z.:-]+\\]?):(\\d{1,5})$");

    private VpnGateSanitizer() {}

    public static final class SanitizedProfile {
        public final String protocol;
        public final String sanitized;
        public final String endpointHost;
        public final int endpointPort;
        public final String transportProto;
        public final List<String> strippedDirectives;

        public SanitizedProfile(String protocol, String sanitized, String endpointHost, int endpointPort,
                String transportProto, List<String> strippedDirectives) {
            this.protocol = protocol;
            this.sanitized = sanitized;
            this.endpointHost = endpointHost;
            this.endpointPort = endpointPort;
            this.transportProto = transportProto;
            this.strippedDirectives = Collections.unmodifiableList(strippedDirectives);
        }
    }

    /** SSRF guard: returns true if the IPv4/IPv6 literal or hostname is loopback, RFC-1918, CGNAT, link-local, or ULA. */
    public static boolean isPrivateHostOrIp(String raw) {
        if (raw == null) return true;
        String clean = raw.trim().toLowerCase(Locale.US);
        if (clean.isEmpty() || clean.equals("localhost") || clean.endsWith(".local") || clean.endsWith(".internal")) {
            return true;
        }
        if (clean.startsWith("::ffff:")) clean = clean.substring(7);
        Matcher m = IPV4_RE.matcher(clean);
        if (m.matches()) {
            int a = Integer.parseInt(m.group(1));
            int b = Integer.parseInt(m.group(2));
            int c = Integer.parseInt(m.group(3));
            int d = Integer.parseInt(m.group(4));
            if (a > 255 || b > 255 || c > 255 || d > 255) return true;
            if (a == 0 || a == 10 || a == 127) return true;
            if (a == 100 && b >= 64 && b <= 127) return true;
            if (a == 169 && b == 254) return true;
            if (a == 172 && b >= 16 && b <= 31) return true;
            if (a == 192 && b == 168) return true;
            if (a >= 224) return true;
            return false;
        }
        if (clean.contains(":")) {
            return clean.equals("::") || clean.equals("::1")
                    || clean.startsWith("fc") || clean.startsWith("fd")
                    || clean.startsWith("fe8") || clean.startsWith("fe9")
                    || clean.startsWith("fea") || clean.startsWith("feb");
        }
        return false;
    }

    /** Sanitizes an OpenVPN `.ovpn` profile using a strict transport-only allowlist (zero shell RCE). */
    public static SanitizedProfile sanitizeOvpn(String rawOvpn) {
        if (rawOvpn == null || rawOvpn.trim().isEmpty()) {
            throw new IllegalArgumentException("OpenVPN profile is empty.");
        }
        String[] lines = rawOvpn.replace("\r\n", "\n").split("\n");
        List<String> out = new ArrayList<>();
        Set<String> stripped = new LinkedHashSet<>();
        String inBlock = null;
        String remoteHost = null;
        int remotePort = 1194;
        String transportProto = "udp";

        for (String rawLine : lines) {
            String line = rawLine.trim();
            if (line.isEmpty() || line.startsWith("#") || line.startsWith(";")) continue;
            if (inBlock != null) {
                if (line.equals("</" + inBlock + ">")) {
                    out.add(line);
                    inBlock = null;
                } else {
                    out.add(rawLine.replace("\r", ""));
                }
                continue;
            }
            Matcher bm = BLOCK_OPEN.matcher(line);
            if (bm.matches()) {
                String tag = bm.group(1).toLowerCase(Locale.US);
                if (SAFE_OVPN_BLOCKS.contains(tag)) {
                    inBlock = tag;
                    out.add("<" + tag + ">");
                } else {
                    stripped.add("<" + tag + ">");
                }
                continue;
            }
            String[] toks = line.split("\\s+");
            String dir = toks[0].toLowerCase(Locale.US);
            if (!SAFE_OVPN.contains(dir)) {
                stripped.add(dir);
                continue;
            }
            if (dir.equals("remote")) {
                if (toks.length < 2) throw new IllegalArgumentException("Invalid OpenVPN remote directive.");
                String host = toks[1];
                int port = toks.length >= 3 ? Integer.parseInt(toks[2]) : 1194;
                if (port < 1 || port > 65535) throw new IllegalArgumentException("Invalid OpenVPN port.");
                if (isPrivateHostOrIp(host)) {
                    throw new IllegalArgumentException("Refused private/loopback OpenVPN remote: " + host);
                }
                if (remoteHost == null) {
                    remoteHost = host;
                    remotePort = port;
                }
            }
            if (dir.equals("proto") && toks.length >= 2 && toks[1].toLowerCase(Locale.US).startsWith("tcp")) {
                transportProto = "tcp";
            }
            out.add(String.join(" ", toks));
        }

        if (inBlock != null) throw new IllegalArgumentException("Unterminated OpenVPN block <" + inBlock + ">.");
        if (remoteHost == null) throw new IllegalArgumentException("OpenVPN profile contains no valid public remote.");

        StringBuilder sb = new StringBuilder();
        sb.append("# Flying Tomato v0.01 Sanitized Android Exit VPN Profile (Zero-Script / Fail-Closed)\n");
        sb.append("script-security 0\n");
        sb.append("route-nopull\n");
        sb.append("pull-filter ignore \"redirect-gateway\"\n");
        sb.append("pull-filter ignore \"dhcp-option\"\n");
        sb.append("auth-nocache\n");
        for (String l : out) sb.append(l).append('\n');

        return new SanitizedProfile("openvpn", sb.toString(), remoteHost, remotePort, transportProto,
                new ArrayList<>(stripped));
    }

    /** Sanitizes a WireGuard `.conf` profile, stripping PreUp/PostUp/PreDown/PostDown RCE hooks. */
    public static SanitizedProfile sanitizeWireGuard(String rawWg) {
        if (rawWg == null || rawWg.trim().isEmpty()) {
            throw new IllegalArgumentException("WireGuard profile is empty.");
        }
        String[] lines = rawWg.replace("\r\n", "\n").split("\n");
        StringBuilder sb = new StringBuilder("# Flying Tomato v0.01 Sanitized WireGuard Exit Profile\n");
        Set<String> stripped = new LinkedHashSet<>();
        String section = null;
        String endpointHost = null;
        int endpointPort = 51820;
        boolean hasPriv = false;
        boolean hasPub = false;

        for (String rawLine : lines) {
            String line = rawLine.trim();
            if (line.isEmpty() || line.startsWith("#")) continue;
            if (line.equalsIgnoreCase("[Interface]")) {
                section = "interface";
                sb.append("[Interface]\n");
                continue;
            }
            if (line.equalsIgnoreCase("[Peer]")) {
                section = "peer";
                sb.append("[Peer]\n");
                continue;
            }
            int eq = line.indexOf('=');
            if (eq < 1 || section == null) continue;
            String keyRaw = line.substring(0, eq).trim();
            String key = keyRaw.toLowerCase(Locale.US);
            String val = line.substring(eq + 1).trim();
            Set<String> allowed = section.equals("interface") ? SAFE_WG_IFACE : SAFE_WG_PEER;
            if (!allowed.contains(key)) {
                stripped.add(keyRaw);
                continue;
            }
            if (key.equals("privatekey") || key.equals("publickey") || key.equals("presharedkey")) {
                if (!WG_KEY_RE.matcher(val).matches()) {
                    throw new IllegalArgumentException("Invalid WireGuard base64 key for " + keyRaw);
                }
                if (key.equals("privatekey")) hasPriv = true;
                if (key.equals("publickey")) hasPub = true;
            }
            if (key.equals("endpoint")) {
                Matcher em = WG_EP_RE.matcher(val);
                if (!em.matches()) throw new IllegalArgumentException("Invalid WireGuard Endpoint: " + val);
                String host = em.group(1).replace("[", "").replace("]", "");
                int port = Integer.parseInt(em.group(2));
                if (port < 1 || port > 65535) throw new IllegalArgumentException("Invalid WireGuard port.");
                if (isPrivateHostOrIp(host)) {
                    throw new IllegalArgumentException("Refused private/loopback WireGuard Endpoint: " + host);
                }
                endpointHost = host;
                endpointPort = port;
            }
            sb.append(keyRaw).append(" = ").append(val).append('\n');
        }
        if (!hasPriv || !hasPub || endpointHost == null) {
            throw new IllegalArgumentException("WireGuard profile requires PrivateKey, Peer PublicKey, and public Endpoint.");
        }
        return new SanitizedProfile("wireguard", sb.toString(), endpointHost, endpointPort, "udp",
                new ArrayList<>(stripped));
    }

    /**
     * Deterministically maps a `.tomato` or `.b32.i2p` host into the isolated DINS TUN range
     * `10.250.<1..254>.<2..254>` for the Android VpnService translating bridge.
     */
    public static String deriveDinsVirtualIp(String dinsHost) {
        if (dinsHost == null || dinsHost.trim().isEmpty()) {
            throw new IllegalArgumentException("DINS hostname required.");
        }
        String clean = dinsHost.trim().toLowerCase(Locale.US);
        if (!clean.endsWith(".tomato") && !clean.endsWith(".b32.i2p")) {
            throw new IllegalArgumentException("Only .tomato and .b32.i2p hosts map to DINS virtual subnets.");
        }
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] digest = md.digest(("flying-tomato/dins-tun-ip/v1|" + clean).getBytes(StandardCharsets.UTF_8));
            int o3 = 1 + ((digest[0] & 0xff) % 254);
            int o4 = 2 + ((digest[1] & 0xff) % 253);
            return "10.250." + o3 + "." + o4;
        } catch (Exception err) {
            throw new IllegalStateException("SHA-256 unavailable", err);
        }
    }
}
