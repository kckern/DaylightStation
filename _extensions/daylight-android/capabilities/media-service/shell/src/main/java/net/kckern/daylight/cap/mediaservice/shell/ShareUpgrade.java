package net.kckern.daylight.cap.mediaservice.shell;

import org.json.JSONObject;

/**
 * The "HD" upgrading mark on Now playing (ops:docs/superpowers/specs/2026-11-28-share-upgrade-indicator.md, requirement
 * 6). A long share starts from the service's stream (often 360p) while its 1080p file downloads, then swaps to the file.
 * While that is so ({@code quickstart} and not {@code fileReady}), Now playing says the picture is provisional: an "HD"
 * mark with the fetch's progress near the picture, and on this phone's own playback the picture inset. It clears at the
 * swap.
 *
 * <p>Fed the item the player holds ({@link #watch}). Mirroring a screen, the mark is exactly what the screen shows: its
 * session's {@code currentItem.share.upgrade} ({@link #onScreen}; absent is no mark), and nothing is polled. A share
 * playing on this phone is followed through the share status op ({@link #onReply}, {@code /share/jobs/<job>}, every
 * 3 s). It decides; the activity polls, draws and logs. Never shown when no upgrade is coming: the stream already as
 * tall as the file, the file ready before playback, the fetch failed or cancelled for good (the video stays on the
 * stream, no failure is shown), or (this phone) a playlist item, which the phone never swaps. Pure.
 */
final class ShareUpgrade {
    /** How often the job is asked while the mark could show (the screen's intro asks every 3 s too). */
    static final long POLL_MS = 3_000;

    enum Event {
        NONE,
        /** The mark appeared. */
        SHOWN,
        /** The file is ready while this phone plays the stream: reload the item at its place (the swap), then {@link #swapped}. */
        SWAP,
        /** The mark went (see {@link #clearReason}). */
        CLEARED
    }

    private String key = "";
    private ShareRef ref;
    private boolean local;
    private boolean showing, done, swapping;
    private float progress = -1f;
    private long shownAt = -1, nextAskAt;
    private String clearReason = "";
    private long shownForMs;

    /**
     * The item the player holds now: its share ({@code null}: not a share, nothing to watch) and whether it plays on this
     * phone. A different item ends the watch of the one before (CLEARED "moved" when the mark was up).
     */
    Event watch(ShareRef share, boolean onThisPhone, long now) {
        String k = share == null ? "" : (onThisPhone ? "phone:" : "screen:") + share.key();
        if (k.equals(key)) return Event.NONE;
        boolean was = showing;
        long had = shownAt;
        key = k;
        ref = share;
        local = onThisPhone;
        showing = false;
        swapping = false;
        progress = -1f;
        shownAt = -1;
        nextAskAt = now;
        // This phone never swaps a playlist item (its media route hands it the stream or the file once): no mark. A
        // screen is never polled: it says itself what it shows (onScreen).
        done = share == null || !onThisPhone || share.playlist() || share.jobId.isEmpty();
        if (was) return clear("moved", now, had);
        return Event.NONE;
    }

    /**
     * A screen's item as its session says it now ({@code currentItem.share.upgrade}: present while the screen shows the
     * provisional frame, with its progress or null; absent: no mark). The mark mirrors exactly what the screen shows;
     * it goes when the screen drops the upgrade (its swap, or a fetch given up). Call after {@link #watch} with the same item.
     */
    Event onScreen(ShareRef share, long now) {
        if (local || share == null || ref == null || !share.key().equals(ref.key())) return Event.NONE;
        if (share.upgrade) {
            progress = share.upgradeProgress < 0 ? -1f : Math.max(progress, Math.min(0.99f, share.upgradeProgress));
            if (showing) return Event.NONE;
            showing = true;
            shownAt = now;
            return Event.SHOWN;
        }
        if (!showing) return Event.NONE;
        return clear("screen-swapped", now, shownAt);
    }

    /** Whether a status question is due now. */
    boolean mayAsk(long now) { return !done && ref != null && now >= nextAskAt; }

    /** The share being watched (its status id and place), or null. */
    ShareRef ref() { return done ? null : ref; }

    /** One answer of the share status op for the watched item; null when none came. */
    Event onReply(JSONObject reply, long now) {
        if (done || ref == null) return Event.NONE;
        nextAskAt = now + POLL_MS;
        if (reply == null || !reply.optBoolean("ok", false)) return Event.NONE;
        String result = reply.optString("result", "");
        if ("limited".equals(result)) { nextAskAt = now + Math.max(1000, reply.optLong("retryAfterMs", 60_000)); return Event.NONE; }
        if ("gone".equals(result)) return end("gone", now);
        JSONObject job = "ok".equals(result) ? reply.optJSONObject("job") : null;
        if (job == null) return Event.NONE;
        String state = job.optString("state", "");
        if ("failed".equals(state)) return end("failed", now);
        boolean quickstart = job.optBoolean("quickstart", false);
        boolean fileReady = job.optBoolean("fileReady", false);
        String fetch = job.isNull("backgroundFetch") ? "" : job.optString("backgroundFetch", "");
        if (fileReady) {
            if (!showing) return end("", now);
            if (local) {
                swapping = true;
                done = true;
                return Event.SWAP;
            }
            return end("file-ready", now);
        }
        // Not a quickstart: downloading before playback (nothing provisional on screen yet: ask again), or the file
        // itself, or a stream after a failed fetch (no file is coming): nothing to show, for good.
        if (!quickstart) return "ready".equals(state) || "streaming".equals(state) ? end("", now) : Event.NONE;
        if ("failed".equals(fetch) || "cancelled".equals(fetch)) return end("fetch-" + fetch, now);
        // A quickstart plays from the stream once the job reads streaming (a playlist item with no job yet reads
        // "downloading" with quickstart: nothing plays yet).
        if (!"streaming".equals(state)) return Event.NONE;
        if (tallEnough(job)) return end("stream-as-tall-as-file", now);
        if (job.has("progress") && !job.isNull("progress")) {
            double p = job.optDouble("progress", Double.NaN);
            if (!Double.isNaN(p) && !Double.isInfinite(p)) progress = Math.max(progress, (float) Math.max(0, Math.min(0.99, p)));
        }
        if (!showing) {
            showing = true;
            shownAt = now;
            return Event.SHOWN;
        }
        return Event.NONE;
    }

    /** After a swap that could not be made (the file not ready in time), the next try. */
    static final long RETRY_MS = 30_000;

    /**
     * The swap could not be made (the file was not ready in time, home did not answer): the stream plays on, the mark
     * and the inset stay, and the job is asked again in {@link #RETRY_MS}; its next "file ready" answer swaps again.
     */
    void swapFailed(long now) {
        if (!swapping) return;
        swapping = false;
        done = false;
        nextAskAt = now + RETRY_MS;
    }

    /** The swap was made (the file presents at the same place): the mark goes. */
    Event swapped(long now) {
        if (!swapping) return Event.NONE;
        swapping = false;
        return clear("file-ready", now, shownAt);
    }

    /** The stream is already as tall as the file: no swap (the screen skips it too). Both heights unknown: it swaps. */
    private static boolean tallEnough(JSONObject job) {
        int stream = job.optInt("streamHeight", 0), file = job.optInt("fileHeight", 0);
        return stream > 0 && file > 0 && stream >= file;
    }

    private Event end(String reason, long now) {
        done = true;
        if (!showing) return Event.NONE;
        return clear(reason, now, shownAt);
    }

    private Event clear(String reason, long now, long since) {
        showing = false;
        clearReason = reason;
        shownForMs = since < 0 ? 0 : Math.max(0, now - since);
        return Event.CLEARED;
    }

    /** Whether the mark shows (and, on this phone, the picture is inset). True through a swap until {@link #swapped}. */
    boolean showing() { return showing; }

    /** Whether the picture is inset: this phone's own playback while the mark shows. */
    boolean inset() { return showing && local; }

    /** The fetch's progress as a whole percent (0..99), or -1 when not known (an indeterminate bar). */
    int percent() { return progress < 0 ? -1 : Math.round(progress * 100); }

    /** The mark's words: "HD 42%", or "HD" while the progress is not known. */
    String words() { int p = percent(); return p < 0 ? "HD" : "HD " + p + "%"; }

    /** What a screen reader hears for the mark. */
    String description() {
        int p = percent();
        return p < 0 ? "Getting the HD version" : "Getting the HD version, " + p + " percent";
    }

    /** Why the mark last went: file-ready, moved, gone, failed, fetch-failed, fetch-cancelled, stream-as-tall-as-file. */
    String clearReason() { return clearReason; }

    /** How long the mark showed before it last went, in ms. */
    long shownForMs() { return shownForMs; }

    /** What the logs name: the job (or playlist and index) being watched. */
    String key() { return ref == null ? "" : ref.key(); }
}
