package net.flyingtomato.handset;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class VpnBridgeTest {
    @Test
    public void sanitizesOpenVpnAndBlocksRceHooks() {
        String hostile = "client\ndev tun\nproto tcp\nremote 203.0.113.55 443\n"
                + "script-security 3\nup /bin/sh -c 'id'\ndown /tmp/evil.sh\nplugin /tmp/pwn.so\n"
                + "cipher AES-256-GCM\n";
        VpnGateSanitizer.SanitizedProfile clean = VpnGateSanitizer.sanitizeOvpn(hostile);
        assertEquals("openvpn", clean.protocol);
        assertEquals("203.0.113.55", clean.endpointHost);
        assertEquals(443, clean.endpointPort);
        assertEquals("tcp", clean.transportProto);
        assertTrue(clean.sanitized.contains("script-security 0"));
        assertTrue(clean.sanitized.contains("route-nopull"));
        assertFalse(clean.sanitized.contains("/bin/sh"));
        assertFalse(clean.sanitized.contains("plugin"));
        assertTrue(clean.strippedDirectives.contains("up"));
        assertTrue(clean.strippedDirectives.contains("plugin"));
    }

    @Test
    public void rejectsPrivateOpenVpnAndWireGuardEndpoints() {
        assertThrows(IllegalArgumentException.class,
                () -> VpnGateSanitizer.sanitizeOvpn("client\nremote 127.0.0.1 1194\n"));
        assertThrows(IllegalArgumentException.class,
                () -> VpnGateSanitizer.sanitizeWireGuard(
                        "[Interface]\nPrivateKey = AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=\n"
                                + "[Peer]\nPublicKey = BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB=\n"
                                + "Endpoint = 10.0.0.1:51820\n"));
    }

    @Test
    public void sanitizesWireGuardAndStripsShellHooks() {
        String wg = "[Interface]\nPrivateKey = AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=\n"
                + "Address = 10.64.0.2/32\nPostUp = /bin/sh -c evil\nPreDown = rm -rf /\n"
                + "[Peer]\nPublicKey = BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB=\n"
                + "Endpoint = 198.51.100.12:51820\nAllowedIPs = 0.0.0.0/0\n";
        VpnGateSanitizer.SanitizedProfile clean = VpnGateSanitizer.sanitizeWireGuard(wg);
        assertEquals("wireguard", clean.protocol);
        assertEquals("198.51.100.12", clean.endpointHost);
        assertEquals(51820, clean.endpointPort);
        assertFalse(clean.sanitized.contains("PostUp"));
        assertFalse(clean.sanitized.contains("PreDown"));
        assertTrue(clean.strippedDirectives.contains("PostUp"));
    }

    @Test
    public void mapsDinsHostsDeterministicallyToIsolatedVirtualSubnet() {
        String ip1 = VpnGateSanitizer.deriveDinsVirtualIp("apt.debian.bridge.tomato");
        String ip2 = VpnGateSanitizer.deriveDinsVirtualIp("apt.debian.bridge.tomato");
        assertEquals(ip1, ip2);
        assertTrue(ip1.startsWith("10.250."));
        assertThrows(IllegalArgumentException.class,
                () -> VpnGateSanitizer.deriveDinsVirtualIp("example.com"));
    }

    @Test
    public void registersAllFifteenVerifiedApiVpnProvidersAndExitModes() {
        assertEquals(15, VpnGateSanitizer.API_VPN_PROVIDERS.size());
        assertTrue(VpnGateSanitizer.isApiKeyProvider("mullvad"));
        assertTrue(VpnGateSanitizer.isApiKeyProvider("protonvpn"));
        assertTrue(VpnGateSanitizer.isApiKeyProvider("tailscale"));
        assertTrue(VpnGateSanitizer.isApiKeyProvider("njalla"));
        assertFalse(VpnGateSanitizer.isApiKeyProvider("vpngate-tsukuba"));
        assertTrue(VpnGateSanitizer.isKnownProvider("vpngate-tsukuba"));
        assertEquals("private", VpnGateSanitizer.normalizeExitMode(null));
        assertEquals("private", VpnGateSanitizer.normalizeExitMode("unknown"));
        assertEquals("public", VpnGateSanitizer.normalizeExitMode("PUBLIC"));
        String wg = "[Interface]\nPrivateKey = AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=\n"
                + "[Peer]\nPublicKey = BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB=\n"
                + "Endpoint = 198.51.100.77:51820\n";
        VpnGateSanitizer.SanitizedProfile autoClean = VpnGateSanitizer.sanitizeForProvider("nordvpn", wg);
        assertEquals("wireguard", autoClean.protocol);
        assertEquals("198.51.100.77", autoClean.endpointHost);
    }
}
