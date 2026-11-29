package net.kckern.daylight.cap.mediaservice.shell;

import java.util.function.Supplier;
import java.util.function.LongSupplier;

/**
 * The intent machine for each control, with its tolerance, its cue and its words (the spec's table).
 * One instance per control per player. Pure.
 */
final class PlayerIntents {
    private PlayerIntents() { }

    /** Seek and the ten-second steps: arrived within 3 s of the place asked for. */
    static Intent<Long> seek(LongSupplier clock) {
        return new Intent<>(clock, (i, a) -> Math.abs(i - a) <= 3_000, Intent.Words.of(
                i -> "Seeking to " + PendingSeek.clock(i) + "…",
                (screen, i, a) -> screen + " didn’t move to " + PendingSeek.clock(i)));
    }

    /** Play and pause: arrived when the state is equal. */
    static Intent<Boolean> playPause(LongSupplier clock) {
        return new Intent<>(clock, (i, a) -> i.equals(a), Intent.Words.of(
                i -> i ? "Starting…" : "Pausing…",
                (screen, i, a) -> screen + (i ? " is still paused" : " is still playing")));
    }

    /** Next and previous: the intent is "<queue item id>|<title>"; arrived when the current item's id is the one asked for. */
    static Intent<String> item(LongSupplier clock) {
        return new Intent<>(clock, (i, a) -> idOf(i).equals(idOf(a)), Intent.Words.of(
                i -> "Starting " + titleOf(i) + "…",
                (screen, i, a) -> screen + " stayed on " + titleOf(a == null ? "" : a)));
    }

    /** Volume: arrived within 2. */
    static Intent<Integer> volume(LongSupplier clock) {
        return new Intent<>(clock, (i, a) -> Math.abs(i - a) <= 2, Intent.Words.of(
                i -> "Setting volume to " + i + "…",
                (screen, i, a) -> screen + "’s volume didn’t change"));
    }

    /** Speed: arrived when equal. */
    static Intent<Float> speed(LongSupplier clock) {
        return new Intent<>(clock, (i, a) -> Math.abs(i - a) < 0.01f, Intent.Words.of(
                i -> "Changing speed…",
                (screen, i, a) -> screen + " didn’t change speed"));
    }

    /** Play on… (the target): arrived when the new target reports the item. The intent is the target's name. */
    static Intent<String> target(LongSupplier clock) {
        return new Intent<>(clock, (i, a) -> i.equals(a), Intent.Words.of(
                i -> i + " · Connecting…",
                (screen, i, a) -> i + " didn’t answer"));
    }

    /** A queue edit on a screen: arrived when the snapshot's revision is the one asked for or later. */
    static Intent<Integer> queueRevision(LongSupplier clock) {
        return new Intent<>(clock, (i, a) -> a >= i, Intent.Words.of(
                i -> "Updating the queue…",
                (screen, i, a) -> screen + " didn’t take that change"));
    }

    /**
     * A share to a screen: arrived when the job is ready and the screen's position moves (ScreenShareLanding
     * decides the boolean). The cue mirrors the screen's own ceremony ("Getting the video · 40%"), given by {@code job}.
     */
    static Intent<Boolean> shareLanding(LongSupplier clock, Supplier<String> job) {
        return new Intent<>(clock, (i, a) -> a, Intent.Words.of(
                i -> job.get(),
                (screen, i, a) -> job.get()), SHARE_TIMEOUT_MS);
    }

    /** A share's gap stays open through the fetch (the job's own failure and slowness rules end it). */
    static final long SHARE_TIMEOUT_MS = 5 * 60_000;

    /** A queue edit on a screen: the intent is the order of queue ids asked for; arrived when the snapshot's order is that. */
    static Intent<String> queueEdit(LongSupplier clock) {
        return new Intent<>(clock, (i, a) -> i.equals(a), Intent.Words.of(
                i -> "Updating the queue\u2026",
                (screen, i, a) -> screen + " didn\u2019t take that change"));
    }

    /** The ids after Media3's removeMediaItems(from, to); unchanged for a range that is not in the list. */
    static java.util.List<String> afterRemove(java.util.List<String> ids, int from, int to) {
        java.util.List<String> out = new java.util.ArrayList<>(ids);
        if (from < 0 || to > ids.size() || from >= to) return out;
        out.subList(from, to).clear();
        return out;
    }

    /** The ids after Media3's moveMediaItems(from, to, newIndex): the range comes out and goes in at newIndex of what is left. */
    static java.util.List<String> afterMove(java.util.List<String> ids, int from, int to, int newIndex) {
        java.util.List<String> out = new java.util.ArrayList<>(ids);
        if (from < 0 || to > ids.size() || from >= to) return out;
        java.util.List<String> range = new java.util.ArrayList<>(out.subList(from, to));
        out.subList(from, to).clear();
        int at = Math.max(0, Math.min(newIndex, out.size()));
        out.addAll(at, range);
        return out;
    }

    static String order(java.util.List<String> ids) { return String.join(",", ids); }

    /** A queue order as one value. */
    static String order(String... ids) { return String.join(",", ids); }

    /** The queue item id and its title packed as one intent value. */
    static String pack(String queueItemId, String title) { return queueItemId + "|" + (title == null ? "" : title); }

    private static String idOf(String packed) {
        int bar = packed.indexOf('|');
        return bar < 0 ? packed : packed.substring(0, bar);
    }

    private static String titleOf(String packed) {
        int bar = packed.indexOf('|');
        return bar < 0 ? "" : packed.substring(bar + 1);
    }
}
