package net.kckern.daylight.cap.mediaservice.shell;

import java.util.HashMap;
import java.util.Map;

/**
 * The step back on a start from home's resume position (readalong spec 5.9): a talk left for a
 * day starts 30 s before its place, by the same table a pause in this session uses
 * ({@link LongForm#resumeRewindMs}). Home says when the place was heard ({@code lastPlayedAt});
 * the time away is now minus that.
 *
 * <p>Once per resume: a start that stepped back is recorded in the {@link Ledger}, and
 * {@link LongFormPolicy} does not add its own for a pause before that start; a pause the session
 * already stepped back for (its step back is after home last heard the item) is not stepped back
 * again here. Only the start position a payload answer names is stepped back: a caller's own
 * position (a block, Play from the start, a seek) is used as given. Pure apart from the ledger.
 */
final class ResumeStepBack {
    private ResumeStepBack() { }

    /**
     * Where a long item that home resumes at {@code resumeMs} starts: that place less the step back
     * for the time since {@code lastPlayedAtMs} (wall clock, epoch ms), never below 0. Unchanged with
     * no place, no time, a time after now (two clocks apart), music, or when the session stepped back
     * at {@code localStepBackAtMs} (wall clock) after home last heard it.
     */
    static long startMs(long resumeMs, boolean longForm, long lastPlayedAtMs, long nowMs, long localStepBackAtMs) {
        if (resumeMs <= 0 || !longForm || lastPlayedAtMs <= 0 || nowMs < lastPlayedAtMs) return resumeMs;
        if (localStepBackAtMs > 0 && localStepBackAtMs >= lastPlayedAtMs) return resumeMs;
        return Math.max(0, resumeMs - LongForm.resumeRewindMs(nowMs - lastPlayedAtMs));
    }

    /**
     * The start position of a payload answer (its {@code startPositionMs}, 0 for the beginning), stepped
     * back for its start track; a step back is recorded in {@code ledger} at {@code nowElapsedMs}.
     */
    static long start(TrackAnswer r, Ledger ledger, long nowWallMs, long nowElapsedMs) {
        if (r == null) return 0;
        if (r.startPositionMs <= 0 || r.startIndex < 0 || r.startIndex >= r.tracks.size()) return Math.max(0, r.startPositionMs);
        TrackAnswer.Track t = r.tracks.get(r.startIndex);
        long at = startMs(r.startPositionMs, t.longForm, t.lastPlayedAtMs, nowWallMs, ledger == null ? 0 : ledger.localAt(t.id));
        if (at != r.startPositionMs && ledger != null) ledger.remote(t.id, nowElapsedMs);
        return at;
    }

    /**
     * The session's last step back per item: the pause step back ({@link LongFormPolicy}, wall clock)
     * and the start step back (this class, elapsed realtime). Thread-safe (starts are worked out off
     * the main thread). Holds only the last few items.
     */
    static final class Ledger {
        private static final int MAX = 16;
        private final Map<String, Long> local = new HashMap<>();
        private final Map<String, Long> remote = new HashMap<>();

        /** The session stepped back on resuming item {@code id} after a pause, at {@code wallMs}. */
        synchronized void local(String id, long wallMs) {
            if (id == null || id.isEmpty()) return;
            if (local.size() >= MAX) local.clear();
            local.put(id, wallMs);
        }

        /** When the session last stepped back for {@code id} after a pause (wall clock), 0 for never. */
        synchronized long localAt(String id) {
            Long at = id == null ? null : local.get(id);
            return at == null ? 0 : at;
        }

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
