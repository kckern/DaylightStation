package net.kckern.daylight.cap.onetap.shell;

import static org.junit.Assert.*;

import org.junit.Test;

import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.nio.charset.StandardCharsets;

/** A game switch on Android 14+: the open RetroArch is asked to QUIT over its command port. */
public class RetroArchCommandTest {
    /** A RetroArch stand-in: answers GET_STATUS until it gets QUIT, then closes its port. */
    private static Thread fake(DatagramSocket s, boolean[] gotQuit) {
        Thread t = new Thread(() -> {
            byte[] buf = new byte[64];
            try {
                while (true) {
                    DatagramPacket p = new DatagramPacket(buf, buf.length);
                    s.receive(p);
                    String cmd = new String(p.getData(), 0, p.getLength(), StandardCharsets.US_ASCII);
                    if ("QUIT".equals(cmd)) { gotQuit[0] = true; s.close(); return; }
                    byte[] out = "GET_STATUS PLAYING super_nes,Goof Troop".getBytes(StandardCharsets.US_ASCII);
                    s.send(new DatagramPacket(out, out.length, p.getAddress(), p.getPort()));
                }
            } catch (Exception closed) { /* the port went */ }
        });
        t.start();
        return t;
    }

    @Test public void anOpenRetroArchIsAskedToQuitAndWaitedFor() throws Exception {
        DatagramSocket s = new DatagramSocket(0, InetAddress.getLoopbackAddress());
        boolean[] gotQuit = { false };
        fake(s, gotQuit);
        int port = s.getLocalPort();
        assertTrue(RetroArchCommand.answers(port, 500));
        assertTrue(RetroArchCommand.quitAndWait(port, 3000));
        assertTrue(gotQuit[0]);
        assertFalse(RetroArchCommand.answers(port, 200));
    }

    @Test public void nothingOpenMeansNoQuitAndNoWait() throws Exception {
        int free;
        try (DatagramSocket probe = new DatagramSocket(0, InetAddress.getLoopbackAddress())) { free = probe.getLocalPort(); }
        long t0 = System.currentTimeMillis();
        assertFalse(RetroArchCommand.quitAndWait(free, 3000));
        assertTrue("returns at once", System.currentTimeMillis() - t0 < 1500);
    }
}
