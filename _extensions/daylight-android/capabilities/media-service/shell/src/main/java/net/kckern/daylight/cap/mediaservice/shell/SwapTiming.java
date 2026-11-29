package net.kckern.daylight.cap.mediaservice.shell;

/**
 * When a share's seamless upgrade switches from the stream to the file (SeamlessUpgrade). The file is prepared in a
 * second, muted player a little ahead of where the stream is ({@link #LEAD_MS}) and held there; the switch is made the
 * moment the stream reaches that place, so the picture and the sound go on from the same frame. Paused (or stalled),
 * the file is prepared at the stream's own place and switched to as soon as it is ready. Not ready within
 * {@link #BUDGET_MS}: the stream stays and the upgrade is tried again later. Pure: positions and time come in.
 */
final class SwapTiming {
    private SwapTiming() { }

    /** How far ahead of the playing stream the file is prepared. */
    static final long LEAD_MS = 1_500;
    /** How long the file may take to be ready to show. */
    static final long BUDGET_MS = 15_000;
    /** The stream passed the prepared place by more than this: prepare again, further on. */
    static final long LATE_MS = 250;
    /** Switch this close before the prepared place (a main-thread tick's worth). */
    static final long EARLY_MS = 15;

    enum Step { WAIT, SEEK, SWITCH, GIVE_UP }

    /**
     * @param target      where the file waits, ms
     * @param streamPos   where the stream is now, ms
     * @param advancing   the stream is playing (its position moves)
     * @param fileReady   the file's player is ready at {@code target}
     * @param elapsedMs   since the upgrade began
     */
    static Step decide(long target, long streamPos, boolean advancing, boolean fileReady, long elapsedMs) {
        if (elapsedMs > BUDGET_MS) return Step.GIVE_UP;
        if (!advancing) {
            // Paused or stalled: the file must wait exactly where the stream stands.
            if (Math.abs(streamPos - target) > LATE_MS) return Step.SEEK;
            return fileReady ? Step.SWITCH : Step.WAIT;
        }
        if (streamPos > target + LATE_MS) return Step.SEEK;
        if (!fileReady) return Step.WAIT;
        return streamPos >= target - EARLY_MS ? Step.SWITCH : Step.WAIT;
    }

    /** Where to prepare the file for a stream at {@code streamPos}. */
    static long targetFor(long streamPos, boolean advancing) {
        return Math.max(0, advancing ? streamPos + LEAD_MS : streamPos);
    }

    /** How long to wait before looking again: until the stream reaches the target, in small steps. */
    static long nextLookMs(long target, long streamPos, boolean advancing, boolean fileReady, float speed) {
        if (!advancing || !fileReady) return 50;
        float s = speed > 0 ? speed : 1f;
        long left = (long) ((target - EARLY_MS - streamPos) / s);
        return Math.max(2, Math.min(50, left));
    }
}
