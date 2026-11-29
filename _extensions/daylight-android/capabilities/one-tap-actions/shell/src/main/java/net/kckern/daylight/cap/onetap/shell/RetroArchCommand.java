package net.kckern.daylight.cap.onetap.shell;

import java.io.IOException;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.SocketTimeoutException;
import java.nio.charset.StandardCharsets;

/**
 * RetroArch's network command interface on this device (UDP, network_cmd_enable in the
 * config home's handheld setup writes). From Android 14 an app may not end another app's
 * process, and RetroArch ignores a new game while one is open, so a game switch asks the
 * open one to QUIT and waits until it no longer answers GET_STATUS.
 */
final class RetroArchCommand {
    static final int PORT = 55355;

    private RetroArchCommand() { }

    /** Whether a RetroArch answers on the port within {@code timeoutMs}. */
    static boolean answers(int port, int timeoutMs) {
        try (DatagramSocket s = new DatagramSocket()) {
            s.setSoTimeout(timeoutMs);
            byte[] ask = "GET_STATUS".getBytes(StandardCharsets.US_ASCII);
            s.send(new DatagramPacket(ask, ask.length, InetAddress.getLoopbackAddress(), port));
            byte[] buf = new byte[512];
            s.receive(new DatagramPacket(buf, buf.length));
            return true;
        } catch (SocketTimeoutException quiet) {
            return false;
        } catch (IOException closed) {
            return false;
        }
    }

    /**
     * Asks an open RetroArch to quit and waits, up to {@code waitMs}, until it stops answering.
     * True when one was open and has quit; false when none answered, or it did not quit in time.
     */
    static boolean quitAndWait(int port, long waitMs) {
        if (!answers(port, 250)) return false;
        try (DatagramSocket s = new DatagramSocket()) {
            byte[] quit = "QUIT".getBytes(StandardCharsets.US_ASCII);
            s.send(new DatagramPacket(quit, quit.length, InetAddress.getLoopbackAddress(), port));
        } catch (IOException notSent) {
            return false;
        }
        long until = System.currentTimeMillis() + waitMs;
        while (System.currentTimeMillis() < until) {
            if (!answers(port, 200)) {
                // The port closes as RetroArch shuts down; give the process a moment to go.
                try { Thread.sleep(400); } catch (InterruptedException stop) { Thread.currentThread().interrupt(); }
                return true;
            }
        }
        return false;
    }
}
