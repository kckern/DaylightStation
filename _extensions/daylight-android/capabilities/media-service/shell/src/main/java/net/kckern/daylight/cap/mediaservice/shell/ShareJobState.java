package net.kckern.daylight.cap.mediaservice.shell;

import org.json.JSONObject;

/**
 * Where a shared video's job is, as the status route said last. Immutable; {@link #next} folds
 * in one answer of the payload's {@code share-status} op ({ok, result:"ok", job} | "gone" |
 * "error"), or a failure to get one (null, or {ok:false}). Rules: progress only moves forward
 * and stays under 1 until the job is ready; failed and gone are final; a job that is ready or
 * streaming does not go back to fetching (a screen's wake can still fail it); an older
 * server's shape (no channel, thumbnail, failure, target or stage) is read as absent fields.
 * Pure.
 */
final class ShareJobState {
    enum Kind { FETCHING, STREAMING, READY, FAILED, GONE, UNREACHABLE }

    static final float MAX_WHILE_FETCHING = 0.99f;

    final Kind kind;
    final float progress;
    /** FAILED: one of unavailable, fetch-failed, screen-unreachable, stale, other. */
    final String failure;
    /** UNREACHABLE: home did not answer and the poll is still trying. */
    final boolean retrying;
    final String title, channel, thumbnail, stage, target;
    final int durationSec;
    /** Answers in a row that did not come, and when the streak began (ms on the caller's clock). */
    final int errors;
    final long errorSince;
    /** When the job first read ready or streaming; -1 before. */
    final long readyAt;
    /** A quickstart share: the screen starts streaming within about a second and swaps to the file itself, so there is no download to show. */
    final boolean quickstart;
    /** A playlist share's place: the current item's index (0-based), the count and the playlist's title; count 0 when this is not a playlist. */
    final int playlistIndex, playlistCount;
    final String playlistTitle;

    private ShareJobState(Kind kind, float progress, String failure, boolean retrying, String title, String channel, String thumbnail,
                          String stage, String target, int durationSec, int errors, long errorSince, long readyAt, boolean quickstart,
                          int playlistIndex, int playlistCount, String playlistTitle) {
        this.quickstart = quickstart;
        this.playlistIndex = playlistIndex;
        this.playlistCount = playlistCount;
        this.playlistTitle = playlistTitle == null ? "" : playlistTitle;
        this.kind = kind;
        this.progress = progress;
        this.failure = failure == null ? "" : failure;
        this.retrying = retrying;
        this.title = title == null ? "" : title;
        this.channel = channel == null ? "" : channel;
        this.thumbnail = thumbnail == null ? "" : thumbnail;
        this.stage = stage == null ? "" : stage;
        this.target = target == null ? "" : target;
        this.durationSec = durationSec;
        this.errors = errors;
        this.errorSince = errorSince;
        this.readyAt = readyAt;
    }

    /** A job just started: fetching, from nothing. */
    static ShareJobState start() {
        return new ShareJobState(Kind.FETCHING, 0f, "", false, "", "", "", "", "", 0, 0, -1, -1, false, 0, 0, "");
    }

    boolean terminal() { return kind == Kind.FAILED || kind == Kind.GONE; }

    boolean handOff() { return kind == Kind.READY || kind == Kind.STREAMING; }

    private ShareJobState with(Kind k, float p, String failure, boolean retrying, int errors, long errorSince, long readyAt) {
        return new ShareJobState(k, p, failure, retrying, title, channel, thumbnail, stage, target, durationSec, errors, errorSince, readyAt, quickstart, playlistIndex, playlistCount, playlistTitle);
    }

    /** The same live job asked for again (a retry that reused it): what was known stays, the error streak and the ready clock start again. */
    ShareJobState reused() {
        return with(Kind.FETCHING, progress, "", false, 0, -1, -1);
    }

    /** Back in the activity after a time away: the error streak starts again; what was known stays. */
    ShareJobState afterReturn() {
        return with(kind == Kind.UNREACHABLE ? Kind.FETCHING : kind, progress, failure, false, 0, -1, readyAt);
    }

    ShareJobState next(JSONObject reply, long now) {
        if (terminal()) return this;
        if (reply == null || !reply.optBoolean("ok", false)) return failedToAsk(now);
        String result = reply.optString("result", "");
        // Rate limited (the backend bounds the asks): nothing was learnt, and it is no failure to ask: the state stays as it was.
        if ("limited".equals(result)) return this;
        if ("gone".equals(result)) return with(Kind.GONE, progress, "", false, 0, -1, readyAt);
        JSONObject job = "ok".equals(result) ? reply.optJSONObject("job") : null;
        if (job == null) return failedToAsk(now);

        String state = job.optString("state", "");
        float p = progress;
        if (job.has("progress") && !job.isNull("progress")) {
            double v = job.optDouble("progress", Double.NaN);
            if (!Double.isNaN(v)) p = Math.max(p, (float) Math.max(0, Math.min(MAX_WHILE_FETCHING, v)));
        }
        ShareJobState words = new ShareJobState(kind, p, failure, false,
                text(job, "title", title), text(job, "channel", channel), text(job, "thumbnail", thumbnail),
                text(job, "stage", stage), text(job, "target", target), seconds(job, durationSec), 0, -1, readyAt,
                quickstart || job.optBoolean("quickstart", false),
                job.optJSONObject("playlist") != null ? job.optJSONObject("playlist").optInt("index", 0) : playlistIndex,
                job.optJSONObject("playlist") != null ? job.optJSONObject("playlist").optInt("count", 0) : playlistCount,
                job.optJSONObject("playlist") != null ? job.optJSONObject("playlist").optString("title", "") : playlistTitle);
        switch (state) {
            case "failed": {
                String code = job.isNull("failure") ? "other" : job.optString("failure", "other");
                return words.with(Kind.FAILED, p, known(code) ? code : "other", false, 0, -1, readyAt);
            }
            case "ready":
                return words.with(Kind.READY, p, "", false, 0, -1, readyAt >= 0 ? readyAt : now);
            case "streaming":
                return words.with(Kind.STREAMING, p, "", false, 0, -1, readyAt >= 0 ? readyAt : now);
            default:
                // downloading, or a state this phone does not know: still fetching. Never back from ready.
                if (handOff()) return words.with(kind, p, "", false, 0, -1, readyAt);
                return words.with(Kind.FETCHING, p, "", false, 0, -1, readyAt);
        }
    }

    private ShareJobState failedToAsk(long now) {
        int n = errors + 1;
        long since = errors > 0 ? errorSince : now;
        // A job already handed on stays what it was: the screen watch only loses a look.
        return with(handOff() ? kind : Kind.UNREACHABLE, progress, "", true, n, since, readyAt);
    }

    static boolean known(String code) {
        return "unavailable".equals(code) || "fetch-failed".equals(code) || "screen-unreachable".equals(code)
                || "stale".equals(code) || "superseded".equals(code) || "other".equals(code);
    }

    private static String text(JSONObject o, String key, String before) {
        if (o.isNull(key)) return before;
        Object v = o.opt(key);
        if (!(v instanceof String)) return before;
        String t = ((String) v).trim();
        return t.isEmpty() ? before : t;
    }

    private static int seconds(JSONObject o, int before) {
        double v = o.isNull("durationSec") ? 0 : o.optDouble("durationSec", 0);
        return v > 0 && v < 7 * 24 * 3600 ? (int) Math.round(v) : before;
    }
}
