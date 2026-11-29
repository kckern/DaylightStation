package net.kckern.daylight.cap.mediaservice.shell;

import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.function.IntUnaryOperator;

/**
 * What the queue prepares ahead of the item playing (ops:docs/superpowers/specs/
 * 2026-11-28-phone-queue-preload.md). Pure: the player's order, the items and the phone's
 * conditions go in, the window comes out. Preloader carries it out.
 *
 * The window follows the kind of the item playing: music prepares the next few tracks
 * (whole files when small), a book or talk only the next part's first minutes, a video the
 * next item's start only (and nothing of a Plex HLS stream, whose opening starts a
 * transcode at home). Covers and titles are prepared for every item in the window, in every
 * mode but OFF. The order is the player's own (shuffle and repeat respected): the caller
 * passes ExoPlayer's next index.
 */
final class PreloadPlan {
    enum Kind { MUSIC, LONG_FORM, VIDEO }

    /** How much the phone may prepare now (conditions): see {@link #mode}. */
    enum Mode {
        /** The whole window per kind. */
        FULL,
        /** Two music tracks' starts and the next part's first minute; no video bytes. */
        LEAN,
        /** Covers and titles only: no media bytes. */
        COVERS,
        /** Nothing (no network). */
        OFF
    }

    /** The phone's config (devices/phone.yml media.preload*), with its defaults. */
    static final class Limits {
        final int musicCount;
        final int longFormMin;
        final int videoSec;
        final long cacheBytes;
        /** On metered data: full, lean or covers. */
        final String metered;

        Limits(int musicCount, int longFormMin, int videoSec, long cacheBytes, String metered) {
            this.musicCount = Math.max(0, Math.min(20, musicCount));
            this.longFormMin = Math.max(0, Math.min(30, longFormMin));
            this.videoSec = Math.max(0, Math.min(300, videoSec));
            this.cacheBytes = Math.max(MB, cacheBytes);
            this.metered = metered == null ? "full" : metered;
        }

        static Limits defaults() { return new Limits(5, 3, 30, 512 * MB, "full"); }
    }

    /** One queue item, as far as preparing it goes. */
    static final class Item {
        final String id;
        final Kind kind;
        final long durationMs;
        /** It has a stream this phone may open ahead (not a minted HLS stream, not a share item). */
        final boolean mediaAhead;

        Item(String id, Kind kind, long durationMs, boolean mediaAhead) {
            this.id = id == null ? "" : id;
            this.kind = kind;
            this.durationMs = durationMs;
            this.mediaAhead = mediaAhead;
        }
    }

    /** One item to prepare: its cover always, its media when {@code media}. */
    static final class Target {
        final int index;
        final String id;
        final Kind kind;
        final boolean media;
        /** How much of the start to cache, in ms of play; WHOLE for the whole file. */
        final long wantMs;
        final long durationMs;

        Target(int index, String id, Kind kind, boolean media, long wantMs, long durationMs) {
            this.index = index;
            this.id = id;
            this.kind = kind;
            this.media = media;
            this.wantMs = wantMs;
            this.durationMs = durationMs;
        }

        @Override public String toString() { return index + ":" + id + (media ? "+media" : ""); }
    }

    static final long MB = 1024L * 1024L;
    static final long WHOLE = Long.MAX_VALUE;
    /** A music file at most this big is cached whole; a bigger one (a live set) its first two minutes. */
    static final long WHOLE_MAX_BYTES = 40 * MB;
    /** The least start worth caching: the container's header and the first seconds. */
    static final long MIN_START_BYTES = 256 * 1024L;
    /** Without a length to scale by: what a start is taken to be. */
    static final long FALLBACK_LONG_FORM_BYTES = 4 * MB;
    static final long FALLBACK_VIDEO_BYTES = 8 * MB;
    static final long FALLBACK_LEAN_BYTES = 512 * 1024L;
    /** Covers are prepared this far ahead whatever the kind (the queue view's rows). */
    static final int COVERS_AHEAD_MIN = 3;
    /** Storage below this: no media bytes (COVERS). */
    static final long LOW_STORAGE_BYTES = 1024 * MB;

    private PreloadPlan() { }

    /**
     * The indices after {@code current} in play order, at most {@code count}: {@code next}
     * is the player's next index (C.INDEX_UNSET, any negative, ends the walk). Stops at the
     * current item or any index seen (Repeat All wraps once), so a short repeated queue is
     * never asked twice.
     */
    static List<Integer> order(int current, IntUnaryOperator next, int count, int size) {
        if (count <= 0 || size <= 0 || current < 0 || current >= size) return Collections.emptyList();
        Set<Integer> seen = new LinkedHashSet<>();
        int at = current;
        for (int step = 0; step < size && seen.size() < count; step++) {
            int n = next.applyAsInt(at);
            if (n < 0 || n >= size || n == current || !seen.add(n)) break;
            at = n;
        }
        return new ArrayList<>(seen);
    }

    /** The kind of the window: the item playing decides it. */
    static int mediaWindow(Kind current, Mode mode, Limits l) {
        if (mode == Mode.OFF || mode == Mode.COVERS) return 0;
        switch (current) {
            case MUSIC: return mode == Mode.LEAN ? Math.min(2, l.musicCount) : l.musicCount;
            case LONG_FORM: return l.longFormMin > 0 ? 1 : 0;
            default: return mode == Mode.LEAN || l.videoSec == 0 ? 0 : 1;
        }
    }

    /** How many items ahead get their cover and title. */
    static int coverWindow(Kind current, Mode mode, Limits l) {
        if (mode == Mode.OFF) return 0;
        return Math.max(COVERS_AHEAD_MIN, current == Kind.MUSIC ? l.musicCount : 1);
    }

    /**
     * The targets, nearest first. The window's first {@code mediaWindow} items get media
     * (each by its own kind: a talk queued after songs gets a talk's start); the rest of the
     * cover window only their covers.
     */
    static List<Target> plan(List<Item> items, int current, IntUnaryOperator next, Kind currentKind, Mode mode, Limits l) {
        List<Target> out = new ArrayList<>();
        if (items == null || items.isEmpty() || mode == Mode.OFF) return out;
        int media = mediaWindow(currentKind, mode, l);
        int covers = Math.max(media, coverWindow(currentKind, mode, l));
        List<Integer> ahead = order(current, next, covers, items.size());
        for (int rank = 0; rank < ahead.size(); rank++) {
            int i = ahead.get(rank);
            Item it = items.get(i);
            boolean withMedia = rank < media && it.mediaAhead && wantMs(it.kind, mode, l) != 0;
            out.add(new Target(i, it.id, it.kind, withMedia, withMedia ? wantMs(it.kind, mode, l) : 0, it.durationMs));
        }
        return out;
    }

    /** The start worth caching for an item of {@code kind}, in ms of play (WHOLE for music in FULL; 0 for none). */
    static long wantMs(Kind kind, Mode mode, Limits l) {
        if (mode == Mode.OFF || mode == Mode.COVERS) return 0;
        switch (kind) {
            case MUSIC: return mode == Mode.LEAN ? 30_000 : WHOLE;
            case LONG_FORM: return mode == Mode.LEAN ? Math.min(60_000, l.longFormMin * 60_000L) : l.longFormMin * 60_000L;
            default: return mode == Mode.LEAN ? 0 : l.videoSec * 1000L;
        }
    }

    /**
     * Bytes to cache for {@code t}, once its length is known ({@code contentLength}, -1 when the
     * server did not say). Scaled from the play time by the item's length; never more than a
     * quarter of the cache, so one item cannot push the others out.
     */
    static long bytesFor(Target t, long contentLength, Limits l) {
        if (!t.media || t.wantMs == 0) return 0;
        long cap = l.cacheBytes / 4;
        long want;
        if (t.wantMs == WHOLE) {
            if (contentLength > 0 && contentLength <= WHOLE_MAX_BYTES) want = contentLength;
            else if (contentLength > 0 && t.durationMs > 0) want = scaled(contentLength, 120_000, t.durationMs);
            else want = WHOLE_MAX_BYTES;
        } else if (contentLength > 0 && t.durationMs > 0) {
            want = scaled(contentLength, t.wantMs, t.durationMs);
        } else {
            want = t.kind == Kind.VIDEO ? FALLBACK_VIDEO_BYTES
                    : t.wantMs <= 60_000 ? FALLBACK_LEAN_BYTES : FALLBACK_LONG_FORM_BYTES;
        }
        want = Math.max(want, MIN_START_BYTES);
        if (contentLength > 0) want = Math.min(want, contentLength);
        return Math.min(want, cap);
    }

    private static long scaled(long length, long wantMs, long durationMs) {
        if (wantMs >= durationMs) return length;
        return (long) Math.ceil(length * (wantMs / (double) durationMs));
    }

    /**
     * What the phone may prepare now. No network: nothing. Low storage: covers only. The
     * data saver on a metered link: covers only. Metered otherwise: the configured choice
     * (full by default; those bytes are fetched on play anyway). Low battery or battery
     * saver (not charging): lean.
     */
    static Mode mode(boolean connected, boolean metered, boolean dataSaver, boolean batteryLow,
                     boolean powerSave, long freeBytes, String meteredSetting) {
        if (!connected) return Mode.OFF;
        if (freeBytes >= 0 && freeBytes < LOW_STORAGE_BYTES) return Mode.COVERS;
        Mode m = Mode.FULL;
        if (metered) {
            if (dataSaver || "covers".equals(meteredSetting)) return Mode.COVERS;
            if ("lean".equals(meteredSetting)) m = Mode.LEAN;
        }
        if (batteryLow || powerSave) m = Mode.LEAN;
        return m;
    }
}
