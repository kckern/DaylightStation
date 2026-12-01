package net.kckern.daylight.cap.mediaservice;

/**
 * What an Android emulator running this build does with playback progress. An emulator
 * reaches the real household backend, so by default it posts no {@code /api/v1/play/log}:
 * the place is kept on the emulator only (its own resume point), as when home is not
 * reached, and nothing is queued to go out later. A test that needs the reports opts in
 * by creating the file {@link #OPT_IN} in the app's files dir; the reports then go out
 * under the emulator's own identity, never the phone's: session ids
 * {@code phone-emulator-<8 hex>} and {@code X-Daylight-Device: fleet:<device id>-emulator}
 * (the id its inbox already polls as, InboxIdentity). A real device is unchanged.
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
