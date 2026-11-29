package net.kckern.daylight.cap.mediaservice.shell;

import java.security.MessageDigest;
import java.security.SecureRandom;
import java.nio.charset.StandardCharsets;

/**
 * The picture-in-picture window's play/pause arrives as a broadcast to a receiver registered at run
 * time. Before Android 13 such a receiver cannot be marked not exported, so any app could send the
 * action; the pending intent this screen hands the window carries a token only this process knows,
 * and a broadcast without it is ignored. Pure.
 */
final class PipToken {
    private PipToken() { }

    static final String EXTRA = "pip.token";
    private static final String TOKEN = make();

    private static String make() {
        byte[] b = new byte[16];
        new SecureRandom().nextBytes(b);
        StringBuilder s = new StringBuilder();
        for (byte x : b) s.append(String.format("%02x", x));
        return s.toString();
    }

    /** This process's token, put on the window's action. */
    static String current() { return TOKEN; }

    /** Whether a received broadcast's token is this process's. */
    static boolean accepts(String expected, String got) {
        if (expected == null || got == null || expected.isEmpty()) return false;
        return MessageDigest.isEqual(expected.getBytes(StandardCharsets.UTF_8), got.getBytes(StandardCharsets.UTF_8));
    }
}
