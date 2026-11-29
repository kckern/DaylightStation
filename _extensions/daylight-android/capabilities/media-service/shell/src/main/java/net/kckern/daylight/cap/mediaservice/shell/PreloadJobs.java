package net.kckern.daylight.cap.mediaservice.shell;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * The preloader's work list: one job runs at a time, the rest wait nearest first. A new
 * window replaces the list (a queue change, a shuffle, the next track): what fell out is
 * cancelled, what is still wanted keeps its place, and a job already running for an item
 * still wanted is not restarted. Pure and thread-safe; Preloader's worker takes from it.
 */
final class PreloadJobs<T> {
    interface Id<T> { String of(T t); }

    static final class Job<T> {
        final T target;
        final String id;
        private final AtomicBoolean cancelled = new AtomicBoolean();

        Job(T target, String id) { this.target = target; this.id = id; }

        boolean cancelled() { return cancelled.get(); }
        void cancel() { cancelled.set(true); }
    }

    private final Id<T> id;
    private final Deque<Job<T>> pending = new ArrayDeque<>();
    private Job<T> running;

    PreloadJobs(Id<T> id) { this.id = id; }

    /** The window is now {@code wanted}, nearest first. Answers the ids dropped (cancelled or no longer waiting). */
    synchronized List<String> replace(List<T> wanted) {
        Set<String> keep = new HashSet<>();
        for (T t : wanted) keep.add(id.of(t));
        List<String> dropped = new ArrayList<>();
        for (Job<T> j : pending) if (!keep.contains(j.id)) dropped.add(j.id);
        pending.clear();
        String runningId = running == null ? null : running.id;
        if (running != null && !keep.contains(runningId)) {
            running.cancel();
            dropped.add(runningId);
            runningId = null;
        }
        Set<String> queued = new HashSet<>();
        for (T t : wanted) {
            String i = id.of(t);
            if (i.equals(runningId) || !queued.add(i)) continue;
            pending.add(new Job<>(t, i));
        }
        return dropped;
    }

    /** Cancels everything (the service is going, the mode went to OFF). */
    synchronized void clear() { replace(new ArrayList<>()); }

    /** The next job to run, or null; it is running until {@link #done}. */
    synchronized Job<T> take() {
        if (running != null) return null;
        running = pending.poll();
        return running;
    }

    synchronized void done(Job<T> j) { if (running == j) running = null; }

    synchronized int waiting() { return pending.size(); }

    synchronized boolean busy() { return running != null; }

    /** The ids waiting, in order (for the log and the tests). */
    synchronized List<String> waitingIds() {
        List<String> out = new ArrayList<>();
        for (Job<T> j : pending) out.add(j.id);
        return out;
    }
}
