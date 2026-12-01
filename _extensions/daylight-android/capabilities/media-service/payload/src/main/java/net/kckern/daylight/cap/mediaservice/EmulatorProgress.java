package net.kckern.daylight.cap.mediaservice;

/**
 * What an Android emulator running this build may do to the household. An emulator reaches
 * the real household backend, so by default it writes nothing there: no progress report
 * (the place is kept on the emulator only, as when home is not reached, and nothing is
 * queued to go out later), no watched mark, Continue hide or review decision, no saved
 * playlist, no command to a screen. A test that needs them opts in by creating the file
 * {@link #OPT_IN} in the app's files dir. Opted in or not, every request of the media
 * service names the emulator, never the phone: {@code X-Daylight-Device:
 * fleet:<device id>-emulator} (the id its inbox already polls as, InboxIdentity), and its
 * reports carry session ids {@code phone-emulator-<8 hex>}. A real device is unchanged.
 *
 * Found 2026-12-01: an emulator on a laptop sent {@code fleet:phone} and {@code phone-}
 * session ids, so its plays read as a second engine on the owner's phone. Pure.
 */
final class EmulatorProgress {
    private EmulatorProgress() { }

    /** The opt-in, a file in the app's files dir: {@code adb shell run-as <package> touch files/emulatorprogress}. */
    static final String OPT_IN = "emulatorprogress";

    /** Whether progress reports go home: always from a device, from an emulator only when a test opted in. */
    static boolean posts(boolean emulator, boolean optedIn) {
        return !emulator || optedIn;
    }

    /** The report's session id for this payload's run ({@code run}: 8 hex). */
    static String sessionId(boolean emulator, String run) {
        return (emulator ? "phone-emulator-" : "phone-") + run;
    }

    /**
     * The X-Daylight-Device a report carries: null on a device (the ordinary header stands),
     * {@code fleet:<device id>-emulator} on an emulator.
     */
    static String deviceHeader(boolean emulator, String deviceId) {
        if (!emulator || deviceId == null || deviceId.isEmpty()) return null;
        return "fleet:" + InboxIdentity.inboxDeviceId(deviceId, true);
    }
}
