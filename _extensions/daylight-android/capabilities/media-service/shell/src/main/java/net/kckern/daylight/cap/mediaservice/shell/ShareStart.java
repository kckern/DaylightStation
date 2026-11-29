package net.kckern.daylight.cap.mediaservice.shell;

import java.util.regex.Pattern;

/**
 * What the share sheet handed to Now playing (shell-kit's ShareHandoff has the extra names):
 * the job, where it plays and what the preview knew. The extras come from another screen of
 * this app, but they are checked the same: a job id is "s" and twelve hex digits, a target is a
 * short lowercase id, a cover is a web address. Anything else is no hand-off. Pure.
 */
final class ShareStart {
    private static final Pattern JOB = Pattern.compile("s[0-9a-f]{12}|pl-[0-9a-f]{8}");
    private static final Pattern TARGET = Pattern.compile("[a-z0-9][a-z0-9-]{0,31}");
    static final String DEFAULT_TITLE = "Shared video";
    private static final int MAX_DURATION_SEC = 7 * 24 * 3600;

    final String jobId;
    /** {@link NowPlayingActivity#LOCAL} for this phone, else a screen's device id. */
    final String target;
    final String title;
    /** Whether the preview gave the title (else it is the default and the status may name it). */
    final boolean titleKnown;
    final String art;
    final String channel;
    final int durationSec;
    /** The share's own content id (what a screen plays for it: "youtube:abc", "youtube:list/PL…"); "" when the hand-off had none. */
    String canonicalId = "";

    private ShareStart(String jobId, String target, String title, boolean titleKnown, String art, String channel, int durationSec) {
        this.jobId = jobId;
        this.target = target;
        this.title = title;
        this.titleKnown = titleKnown;
        this.art = art;
        this.channel = channel;
        this.durationSec = durationSec;
    }

    /** As {@link #of(String, String, String, String, String, int)}, with the share's own content id (ShareHandoff.EXTRA_SHARE_CONTENT_ID). */
    static ShareStart of(String rawJobId, String target, String title, String art, String channel, int durationSec, String contentId) {
        ShareStart s = of(rawJobId, target, title, art, channel, durationSec);
        if (s != null) s.canonicalId = net.kckern.daylight.shellkit.ShareHandoff.contentId(contentId);
        return s;
    }

    /** The hand-off, or null when the job or the target is not one. */
    static ShareStart of(String rawJobId, String target, String title, String art, String channel, int durationSec) {
        // A playlist's content id ("share:pl-1a2b3c4d") is the same hand-off as its bare id.
        String jobId = rawJobId != null && rawJobId.startsWith("share:") ? rawJobId.substring(6) : rawJobId;
        if (jobId == null || !JOB.matcher(jobId).matches()) return null;
        if (target == null || !TARGET.matcher(target).matches() || NowPlayingActivity.LOCAL.equals(target)) return null;
        String t = clean(title, 200);
        return new ShareStart(jobId, "phone".equals(target) ? NowPlayingActivity.LOCAL : target,
                t.isEmpty() ? DEFAULT_TITLE : t, !t.isEmpty(), cover(art), clean(channel, 120),
                durationSec > 0 && durationSec <= MAX_DURATION_SEC ? durationSec : 0);
    }

    /** A target id as the backend names it ("phone" for this phone), checked and as the activity names it. */
    static String targetOf(String backendTarget) {
        if (backendTarget == null || !TARGET.matcher(backendTarget).matches() || NowPlayingActivity.LOCAL.equals(backendTarget)) return null;
        return "phone".equals(backendTarget) ? NowPlayingActivity.LOCAL : backendTarget;
    }

    /** A reply's target as the activity names it, else {@code current} (a reply without one keeps the run's own). */
    static String targetOr(String backendTarget, String current) {
        String t = targetOf(backendTarget);
        return t != null ? t : current;
    }

    static String cover(String url) {
        String u = clean(url, 2000);
        return u.startsWith("https://") ? u : "";
    }

    private static String clean(String s, int max) {
        if (s == null) return "";
        String t = s.trim();
        return t.length() > max ? t.substring(0, max) : t;
    }

    /** The backend's legacy content id for this job (this phone plays a share under it; old screens show it). */
    String contentId() { return "share:" + jobId; }

    /** The play request id: a leaf with no container. */
    String mediaId() { return "p:" + contentId(); }

    /** A YouTube playlist share (pl- and eight hex digits) rather than one video's job. */
    boolean isPlaylist() { return jobId.startsWith("pl-"); }

    boolean onThisPhone() { return NowPlayingActivity.LOCAL.equals(target); }
}
