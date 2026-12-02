package net.kckern.daylight.cap.mediaservice.shell;

import java.util.HashMap;
import java.util.Map;

/**
 * The step back on a start from home's resume position (readalong spec 5.9): a talk left for a
 * day starts 30 s before its place, by the same table a pause in this session uses
 * ({@link LongForm#resumeRewindMs(long, boolean)}: a video at most 5 s). Home says when the place
 * was heard ({@code lastPlayedAt}); a kept item's place says when the phone heard it. The time away
 * is now minus that.
 *
 * <p>Once per resume: a start that stepped back is recorded in the {@link Ledger}, and
 * {@link LongFormPolicy} does not add its own for a pause before that start. Only the start
 * position a payload answer names is stepped back: a caller's own position (a block, Play from the
 * start, a seek) is used as given. Pure apart from the ledger.
 */
final class ResumeStepBack {
    private ResumeStepBack() { }

    /**
     * Where an item that home resumes at {@code resumeMs} starts: that place less the step back for
     * the time since {@code lastPlayedAtMs} (wall clock, epoch ms), never below 0. Unchanged with no
     * place, no time, a time after now (two clocks apart), or music (neither long nor a video).
     */
    static long startMs(long resumeMs, boolean longForm, boolean video, long lastPlayedAtMs, long nowMs) {
        if (resumeMs <= 0 || !(longForm || video) || lastPlayedAtMs <= 0 || nowMs < lastPlayedAtMs) return resumeMs;
        return Math.max(0, resumeMs - LongForm.resumeRewindMs(nowMs - lastPlayedAtMs, video));
    }

    /**
     * The start position of a payload answer (its {@code startPositionMs}, 0 for the beginning), stepped
     * back for its start track; a step back is recorded in {@code ledger} at {@code nowElapsedMs}.
     */
    static long start(TrackAnswer r, Ledger ledger, long nowWallMs, long nowElapsedMs) {
        if (r == null) return 0;
        if (r.startPositionMs <= 0 || r.startIndex < 0 || r.startIndex >= r.tracks.size()) return Math.max(0, r.startPositionMs);
        TrackAnswer.Track t = r.tracks.get(r.startIndex);
        long at = startMs(r.startPositionMs, t.longForm, t.video, t.lastPlayedAtMs, nowWallMs);
        if (at != r.startPositionMs && ledger != null) ledger.remote(t.id, nowElapsedMs);
        return at;
    }

    /**
     * The session's start step backs per item (elapsed realtime), so the pause rule
     * ({@link LongFormPolicy}) does not step back a second time for a pause before one. Thread-safe
     * (starts are worked out off the main thread). Holds only the last few items.
     */
    static final class Ledger {
        private static final int MAX = 16;
        private final Map<String, Long> remote = new HashMap<>();

        /** A start of {@code id} stepped back from home's place at {@code elapsedMs}. */
        synchronized void remote(String id, long elapsedMs) {
            if (id == null || id.isEmpty()) return;
            if (remote.size() >= MAX) remote.clear();
            remote.put(id, elapsedMs);
        }

        /**
         * Whether a start of {@code id} stepped back from home's place at or after a pause that began
         * at {@code pausedAtElapsedMs}: that pause has had its step back.
         */
        synchronized boolean remoteSince(String id, long pausedAtElapsedMs) {
            Long at = id == null || pausedAtElapsedMs <= 0 ? null : remote.get(id);
            return at != null && at >= pausedAtElapsedMs;
        }
    }
}
