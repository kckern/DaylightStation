package net.kckern.daylight.core;

import java.util.Locale;

/**
 * Whether this install runs on an Android emulator (the SDK images), and the identity it
 * then uses with home. An emulator reaches the real household backend, so it never speaks
 * as the device whose build it runs: every request carries {@code <id>-emulator}
 * (Backend.deviceHeader), the id its play inbox already polled as. Found 2026-12-01: an
 * emulator on a laptop sent {@code fleet:phone}, so its plays read as a second engine on
 * the owner's phone.
 */
public final class Emulator {
    private Emulator() { }

    /** The suffix an emulator's id carries. */
    public static final String SUFFIX = "-emulator";
    /** The longest id after "fleet:" the backend accepts. */
    private static final int MAX_ID = 96;

    private static volatile Boolean forced;

    /** An Android emulator, from Build fields. Pure. */
    public static boolean is(String fingerprint, String hardware, String product, String model) {
        String f = lower(fingerprint), h = lower(hardware), p = lower(product), m = lower(model);
        return f.startsWith("generic") || f.contains("/sdk_gphone") || f.contains("emulator")
                || h.equals("ranchu") || h.equals("goldfish")
                || p.startsWith("sdk_gphone") || p.contains("emulator") || p.equals("sdk")
                || m.contains("android sdk built for") || m.startsWith("sdk_gphone");
    }

    /** This install: from android.os.Build, false in a JVM test unless a test forced it. */
    public static boolean running() {
        Boolean f = forced;
        if (f != null) return f;
        try {
            return is(android.os.Build.FINGERPRINT, android.os.Build.HARDWARE, android.os.Build.PRODUCT, android.os.Build.MODEL);
        } catch (Throwable noAndroid) {
            return false;
        }
    }

    /** For tests: what {@link #running()} answers; null goes back to Build. */
    public static void forceForTests(Boolean emulator) { forced = emulator; }

    /** An id as an emulator speaks it: {@code <id>-emulator}, once, within the backend's length. */
    public static String twin(String id) {
        if (id == null || id.isEmpty() || id.endsWith(SUFFIX)) return id;
        String base = id.length() > MAX_ID - SUFFIX.length() ? id.substring(0, MAX_ID - SUFFIX.length()) : id;
        return base + SUFFIX;
    }

    private static String lower(String s) { return s == null ? "" : s.toLowerCase(Locale.ROOT); }
}
