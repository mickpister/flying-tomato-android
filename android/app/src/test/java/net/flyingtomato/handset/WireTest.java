package net.flyingtomato.handset;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.io.ByteArrayInputStream;
import java.nio.charset.StandardCharsets;
import org.junit.Test;

/** The bridge's own rules, on a plain JVM: what may leave for a container or a phone, and what may come back. */
public class WireTest {
    private static ByteArrayInputStream in(String text) {
        return new ByteArrayInputStream(text.getBytes(StandardCharsets.UTF_8));
    }

    @Test
    public void containerRequestsUseOnlyProtocolVerbsAndCleanPaths() {
        assertEquals("POST", DinsWire.verb(null));
        assertEquals("GET", DinsWire.verb(" get "));
        assertNull(DinsWire.verb("DELETE"));
        assertTrue(DinsWire.pathOk("/v1/mailbox?to=ab&ts=1"));
        assertFalse(DinsWire.pathOk("/v2/x"));
        assertFalse(DinsWire.pathOk("/v1/x HTTP/1.1\r\nHost: evil"));
        assertFalse(DinsWire.pathOk("/v1/" + "a".repeat(2100)));
        String head = new String(DinsWire.head("POST", "/v1/discover", 12), StandardCharsets.US_ASCII);
        assertTrue(head.startsWith("POST /v1/discover HTTP/1.1\r\n"));
        assertTrue(head.contains("Content-Length: 12\r\n"));
        assertEquals("{\"error\":\"say \\\"no\\\"\"}", DinsWire.refused("say \"no\""));
    }

    @Test
    public void containerRepliesAreReadWholeOrNotAtAll() throws Exception {
        assertEquals("{\"ok\":true}", DinsWire.body(in("HTTP/1.1 200 OK\r\nContent-Length: 11\r\n\r\n{\"ok\":true}")));
        byte[] huge = new byte[DinsWire.REPLY_CAP + 10];
        assertNull(DinsWire.body(new ByteArrayInputStream(huge)));
    }

    @Test
    public void phoneLinesAreOneFt1LineWithinTheCap() {
        assertTrue(DirectWire.lineOk("FT1 ping"));
        assertFalse(DirectWire.lineOk("ping"));
        assertFalse(DirectWire.lineOk("FT1 wire {}\nFT1 ping"));
        assertFalse(DirectWire.lineOk("FT1 " + "x".repeat(DirectWire.LINE_MAX)));
        assertEquals("wire", DirectWire.verb("FT1 wire {}"));
        assertEquals("ping", DirectWire.verb("FT1 ping"));
        assertEquals("", DirectWire.verb("GET / HTTP/1.1"));
    }

    @Test
    public void anOverlongLineIsRefusedNotCut() throws Exception {
        assertEquals("FT1 ping", DirectWire.readLine(in("FT1 ping\r\nmore"), 64));
        assertNull(DirectWire.readLine(in("FT1 " + "x".repeat(100) + "\n"), 64));
        assertEquals("", DirectWire.readLine(in(""), 64));
    }

    @Test
    public void streamLinesEndCleanlyAndAnOverlongOneEndsTheStream() throws Exception {
        ByteArrayInputStream in = in("FT1 ack 1\nFT1 ack 2\n");
        assertEquals("FT1 ack 1", DirectWire.readStreamLine(in, 64));
        assertEquals("FT1 ack 2", DirectWire.readStreamLine(in, 64));
        assertNull(DirectWire.readStreamLine(in, 64));
        try {
            DirectWire.readStreamLine(in("FT1 " + "x".repeat(100) + "\n"), 64);
            throw new AssertionError("an overlong line must end the stream");
        } catch (java.io.IOException expected) {
            // the stream cannot find the next line boundary safely, so it ends
        }
    }

    @Test
    public void onlyAValidReplyLineFromThePageIsPassedOn() {
        assertEquals("FT1 pong", DirectWire.pageReply("\"FT1 pong\"", "FT1 away"));
        assertEquals("FT1 away", DirectWire.pageReply("null", "FT1 away"));
        assertEquals("FT1 away", DirectWire.pageReply(null, "FT1 away"));
        assertEquals("FT1 away", DirectWire.pageReply("42", "FT1 away"));
        assertEquals("FT1 away", DirectWire.pageReply("\"FT1 a\\nFT1 b\"", "FT1 away"));
        assertEquals("FT1 away", DirectWire.pageReply("\"hello\"", "FT1 away"));
        assertEquals("FT1 away", DirectWire.pageReply("{broken", "FT1 away"));
    }

    @Test
    public void destinationsAndShortNamesAreRecognised() {
        String dest = "A".repeat(520) + "==";
        assertTrue(DirectWire.fullDestination(dest));
        assertFalse(DirectWire.fullDestination("A".repeat(100)));
        assertFalse(DirectWire.fullDestination("A".repeat(400) + "=A"));
        assertFalse(DirectWire.fullDestination("A".repeat(400) + "+"));
        assertTrue(DirectWire.b32Address("abcdefghijklmnopqrstuvwxyz234567abcdefghijklmnopqrst.b32.i2p"));
        assertFalse(DirectWire.b32Address("example.i2p"));
    }

    @Test
    public void inboundLinesAreLimitedPerMinute() {
        DirectWire gate = DirectWire.limiter();
        for (int i = 0; i < DirectWire.PER_MINUTE; i++) assertTrue(gate.admit(1000));
        assertFalse(gate.admit(1001));
        assertTrue(gate.admit(61000));
    }

    @Test
    public void theBandwidthClassIsLOOrPAndTransitStaysOff() {
        assertEquals("O", DirectWire.bandClass("O"));
        assertEquals("P", DirectWire.bandClass(" P "));
        assertEquals(null, DirectWire.bandClass("X"));
        assertEquals(null, DirectWire.bandClass("L\nnotransit=false"));
        assertEquals(null, DirectWire.bandClass(null));
        for (String cls : new String[] {"L", "O", "P", "X", null}) {
            String conf = DirectWire.routerConf(cls, "/data/i2pd.log");
            assertTrue(conf.contains("\nnotransit=true\n"));
            assertFalse(conf.contains("notransit=false"));
            assertTrue(conf.contains("\nbandwidth=" + (DirectWire.bandClass(cls) == null ? "L" : cls) + "\n"));
        }
    }
}
