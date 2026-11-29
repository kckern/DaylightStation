package net.kckern.daylight.cap.mediaservice.shell;

import org.json.JSONObject;

import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * The share an item carries, beside the video's own content id: a screen's session says it as
 * {@code currentItem.share} ({@code { jobId|null, playlist?: {id, index}, state?, progress? }},
 * __docs/reference/core/share.md, "Shares play the video's own id"). A shared video plays as itself
 * ({@code youtube:<id>}); this is what says which share brought it, so the phone follows the screen by
 * it and never by the content id alone (the same video from a menu has no share and is never the
 * share). An item under a legacy id ({@code share:<job>}, {@code share:pl-<id>:<i>}) names its share
 * in the id itself: {@link #ofLegacy}. Immutable; anything malformed is no share. Pure.
 */
final class ShareRef {
    private static final Pattern JOB = Pattern.compile("s[0-9a-f]{12}");
    private static final Pattern PLAYLIST = Pattern.compile("pl-[0-9a-f]{8}");
    private static final Pattern LEGACY_ITEM = Pattern.compile("(?:p:|c:)?share:(pl-[0-9a-f]{8}):([0-9]{1,4})");
    private static final Pattern LEGACY_JOB = Pattern.compile("(?:p:|c:)?share:(s[0-9a-f]{12})");

    /** Metadata extras of a screen's item (ScreenPlayer): the share's job, playlist id and index. */
    static final String EXTRA_JOB = "daylight.share.job";
    static final String EXTRA_PLAYLIST = "daylight.share.playlist";
    static final String EXTRA_INDEX = "daylight.share.index";

    /** The job the share follows ("" for a playlist item whose job is not known yet). */
    final String jobId;
    /** The shared playlist ("pl-" and eight hex digits), "" for a single share. */
    final String playlistId;
    /** The item's place in the shared playlist, -1 for a single share. */
    final int index;
    /** While the screen's intro holds the request: the job's state and progress (0..1); "" and -1 otherwise. */
    final String state;
    final float progress;
    /**
     * The screen shows the item provisionally (its stream) while the HD file downloads: the session's
     * {@code currentItem.share.upgrade = { progress: 0..1 | null }}. Absent: no upgrade is pending, no mark.
     */
    boolean upgrade;
    /** That upgrade's progress (0..1), -1 when the screen says null. */
    float upgradeProgress = -1f;

    static final String EXTRA_UPGRADE = "daylight.share.upgrade";
    static final String EXTRA_UPGRADE_PROGRESS = "daylight.share.upgradeProgress";

    private ShareRef(String jobId, String playlistId, int index, String state, float progress) {
        this.jobId = jobId;
        this.playlistId = playlistId;
        this.index = index;
        this.state = state;
        this.progress = progress;
    }

    /** This share with the screen's upgrade state (the extras of a screen's item); {@code progress} below 0 is unknown. */
    ShareRef withUpgrade(boolean pending, float progress) {
        upgrade = pending;
        upgradeProgress = pending && progress >= 0 && progress <= 1 ? progress : -1f;
        return this;
    }

    /** A share from its parts (the extras of a screen's item); null when it names neither a job nor a playlist item. */
    static ShareRef of(String jobId, String playlistId, int index) {
        String j = jobId != null && JOB.matcher(jobId).matches() ? jobId : "";
        boolean pl = playlistId != null && PLAYLIST.matcher(playlistId).matches() && index >= 0 && index < 10_000;
        if (j.isEmpty() && !pl) return null;
        return new ShareRef(j, pl ? playlistId : "", pl ? index : -1, "", -1f);
    }

    /** {@code currentItem.share} (or a queue item's {@code share}), read defensively; null for none or a malformed one. */
    static ShareRef parse(JSONObject share) {
        if (share == null) return null;
        Object job = share.opt("jobId");
        JSONObject pl = share.optJSONObject("playlist");
        Object idx = pl == null ? null : pl.opt("index");
        int index = idx instanceof Number && ((Number) idx).doubleValue() == Math.rint(((Number) idx).doubleValue()) ? ((Number) idx).intValue() : -1;
        ShareRef base = of(job instanceof String ? (String) job : null, pl == null ? null : pl.optString("id", ""), index);
        if (base == null) return null;
        Object st = share.opt("state");
        double p = share.optDouble("progress", Double.NaN);
        float progress = Double.isNaN(p) || Double.isInfinite(p) || p < 0 || p > 1 ? -1f : (float) p;
        ShareRef out = new ShareRef(base.jobId, base.playlistId, base.index, st instanceof String ? ((String) st).trim() : "", progress);
        JSONObject up = share.optJSONObject("upgrade");
        if (up != null) {
            double u = up.isNull("progress") ? Double.NaN : up.optDouble("progress", Double.NaN);
            out.withUpgrade(true, Double.isNaN(u) || Double.isInfinite(u) ? -1f : (float) u);
        }
        return out;
    }

    /** The share a legacy id names ("share:s…", "share:pl-…:3", or a media id carrying one); null for any other id. */
    static ShareRef ofLegacy(String id) {
        if (id == null) return null;
        String first = id.indexOf('|') < 0 ? id : id.substring(0, id.indexOf('|'));
        Matcher m = LEGACY_ITEM.matcher(first);
        if (m.matches()) return of(null, m.group(1), Integer.parseInt(m.group(2)));
        m = LEGACY_JOB.matcher(first);
        return m.matches() ? of(m.group(1), null, -1) : null;
    }

    boolean playlist() { return !playlistId.isEmpty(); }

    /**
     * The id the share status op is asked with: the playlist for an item of one (its job may not be known), else the job.
     */
    String statusId() { return playlist() ? playlistId : jobId; }

    /** What one item of one share is: a new key is a different item (a Next, a new share), the same key the same item. */
    String key() { return playlist() ? playlistId + ":" + index : jobId; }

    @Override public String toString() { return key(); }
}
