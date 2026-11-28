package net.kckern.daylight.cap.mediaservice.shell;

import androidx.media3.common.PlaybackException;

import java.util.List;
import java.util.Map;
import java.util.function.LongSupplier;

/**
 * What the phone does after a video error, as the web player does (ops:docs and
 * __docs/reference/player/media-source-healing.md). Pure and clock-injected.
 *
 * <ul>
 *   <li>A refusal (the stream proxy's 503 {@code source-unreadable} with or without
 *       {@code Retry-After}, or its own 502/504 when it cannot reach Plex): home is repairing the
 *       file. The screen says "Fixing this video… · m:ss", the backend is asked once to check
 *       ({@code POST /api/v1/media-source/check}), and playback is prepared again after
 *       {@code Retry-After} (5 s when none). The player keeps its place.</li>
 *   <li>A decoder error: one retry preferring software decoders.</li>
 *   <li>A stream error (the network): a retry in 2 s.</li>
 *   <li>Anything else (a 404, an unsupported format): the plain error with Try again, at once.</li>
 * </ul>
 * Bounded: {@link #MAX_TRIES} tries within a {@link #BUDGET_MS} budget, then the plain error; 30 s
 * of stable play starts the count over. It never loops.
 */
final class VideoErrorLadder {
    enum Action { WAIT_RETRY, RETRY_NOW, RETRY_SOFTWARE, GIVE_UP }

    static final int MAX_TRIES = 3;
    static final long BUDGET_MS = 90_000, STABLE_MS = 30_000;
    static final long DEFAULT_RETRY_AFTER_MS = 5_000, MAX_RETRY_AFTER_MS = 30_000, STREAM_RETRY_MS = 2_000;

    static final class Decision {
        final Action action;
        /** When to prepare again, from now. */
        final long delayMs;
        /** Ask the backend to check the file (once per episode). */
        final boolean check;
        /** Prefer software decoders for this retry. */
        final boolean software;
        /** What the stage says meanwhile; "" for the plain spinner. */
        final String notice;
        Decision(Action action, long delayMs, boolean check, boolean software, String notice) {
            this.action = action;
            this.delayMs = delayMs;
            this.check = check;
            this.software = software;
            this.notice = notice;
        }
    }

    private final LongSupplier clock;
    private int tries;
    private long episodeStart = -1, playingSince = -1;
    private boolean checked, softwareUsed, healing;

    VideoErrorLadder(LongSupplier clock) { this.clock = clock; }

    synchronized Decision onError(int errorCode, int httpStatus, long retryAfterMs) {
        long now = clock.getAsLong();
        if (playingSince >= 0 && now - playingSince >= STABLE_MS) reset();
        if (episodeStart < 0) episodeStart = now;
        tries++;
        boolean refusal = errorCode == PlaybackException.ERROR_CODE_IO_BAD_HTTP_STATUS
                && (httpStatus == 502 || httpStatus == 503 || httpStatus == 504);
        boolean decoder = isDecoder(errorCode);
        boolean stream = isStream(errorCode);
        if ((!refusal && !decoder && !stream) || tries > MAX_TRIES || now - episodeStart > BUDGET_MS) return giveUp();
        if (refusal) {
            long wait = retryAfterMs > 0 ? Math.min(retryAfterMs, MAX_RETRY_AFTER_MS) : DEFAULT_RETRY_AFTER_MS;
            boolean check = !checked;
            checked = true;
            healing = true;
            return new Decision(Action.WAIT_RETRY, wait, check, false, notice());
        }
        // A decoder swap or a network retry is also the ladder working: the stage says so, never "couldn't play".
        healing = true;
        if (decoder && !softwareUsed) {
            softwareUsed = true;
            return new Decision(Action.RETRY_SOFTWARE, 0, false, true, notice());
        }
        return new Decision(Action.RETRY_NOW, STREAM_RETRY_MS, false, softwareUsed, notice());
    }

    private Decision giveUp() {
        healing = false;
        return new Decision(Action.GIVE_UP, 0, false, false, "");
    }

    /** The player is playing: the wait is over, and stable play is counted from now. */
    synchronized void onPlaying() {
        healing = false;
        if (playingSince < 0) playingSince = clock.getAsLong();
    }

    /** Paused, buffering, ended or errored: not stable play. */
    synchronized void onNotPlaying() { playingSince = -1; }

    /** A new item: nothing carries over. */
    synchronized void reset() {
        tries = 0;
        episodeStart = -1;
        playingSince = -1;
        checked = false;
        softwareUsed = false;
        healing = false;
    }

    synchronized boolean healing() { return healing; }

    /** "Fixing this video… · m:ss" while a refusal is being repaired, else "". */
    synchronized String notice() {
        if (!healing || episodeStart < 0) return "";
        return "Fixing this video… · " + clock(clock.getAsLong() - episodeStart);
    }

    static String clock(long ms) {
        long s = Math.max(0, ms) / 1000;
        return (s / 60) + ":" + (s % 60 < 10 ? "0" : "") + (s % 60);
    }

    /** {@code Retry-After} in ms from response headers (seconds only; a date is not read); -1 for none. */
    static long retryAfterMs(Map<String, List<String>> headers) {
        if (headers == null) return -1;
        for (Map.Entry<String, List<String>> e : headers.entrySet()) {
            if (e.getKey() == null || !"retry-after".equalsIgnoreCase(e.getKey()) || e.getValue() == null) continue;
            for (String v : e.getValue()) {
                try {
                    long seconds = Long.parseLong(v.trim());
                    if (seconds > 0) return seconds * 1000;
                } catch (NumberFormatException notSeconds) { /* a date: not read */ }
            }
        }
        return -1;
    }

    private static boolean isDecoder(int code) {
        switch (code) {
            case PlaybackException.ERROR_CODE_DECODER_INIT_FAILED:
            case PlaybackException.ERROR_CODE_DECODING_FAILED:
            case PlaybackException.ERROR_CODE_DECODER_QUERY_FAILED:
                return true;
            default:
                return false;
        }
    }

    private static boolean isStream(int code) {
        switch (code) {
            case PlaybackException.ERROR_CODE_IO_UNSPECIFIED:
            case PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED:
            case PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT:
            case PlaybackException.ERROR_CODE_BEHIND_LIVE_WINDOW:
                return true;
            default:
                return false;
        }
    }
}
