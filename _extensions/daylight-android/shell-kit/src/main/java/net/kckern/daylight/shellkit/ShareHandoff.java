package net.kckern.daylight.shellkit;

import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;

import java.util.LinkedHashMap;
import java.util.Map;
import java.util.regex.Pattern;

/**
 * The hand-off from the share sheet (quick-input) to Now playing (media-service): after a
 * share was accepted, the sheet starts Now playing with the job it got, so the owner sees
 * the video arrive. The two capabilities live in different shell halves, so the activity is
 * named by class and the contract (the extra names) is here, where both can read it.
 *
 * <p>The job and the target are required; everything the preview knew (title, art, channel,
 * length) is optional and absent when the preview had none. An activity that does not know
 * the extras opens as it always does.
 */
public final class ShareHandoff {
    /** Now playing's class (not exported: only this app can start it). */
    public static final String NOW_PLAYING = "net.kckern.daylight.cap.mediaservice.shell.NowPlayingActivity";

    /** String: the share job's id, "s" and twelve hex digits. Required. */
    public static final String EXTRA_SHARE_JOB = "net.kckern.daylight.EXTRA_SHARE_JOB";
    /** String: the backend's target id, or "phone". Required. */
    public static final String EXTRA_SHARE_TARGET = "net.kckern.daylight.EXTRA_SHARE_TARGET";
    /** String: the video's title from the preview. Optional. */
    public static final String EXTRA_SHARE_TITLE = "net.kckern.daylight.EXTRA_SHARE_TITLE";
    /** String: the preview's thumbnail URL. Optional. */
    public static final String EXTRA_SHARE_ART = "net.kckern.daylight.EXTRA_SHARE_ART";
    /** String: the channel's name. Optional. */
    public static final String EXTRA_SHARE_CHANNEL = "net.kckern.daylight.EXTRA_SHARE_CHANNEL";
    /** Int: the video's length in whole seconds. Optional; absent when unknown. */
    public static final String EXTRA_SHARE_DURATION_SEC = "net.kckern.daylight.EXTRA_SHARE_DURATION_SEC";
    /**
     * String: the share's own content id, what a screen plays for it ("youtube:abc" for a video, "youtube:list/PL…" for
     * a playlist), so Now playing knows the share when the screen shows it. Optional: an older server names none, and the
     * job id alone is followed then. Never a legacy "share:" id.
     */
    public static final String EXTRA_SHARE_CONTENT_ID = "net.kckern.daylight.EXTRA_SHARE_CONTENT_ID";

    private static final Pattern JOB = Pattern.compile("s[0-9a-f]{12}|pl-[0-9a-f]{8}");
    private static final Pattern TARGET = Pattern.compile("[a-z0-9][a-z0-9-]{0,31}");
    private static final Pattern CONTENT = Pattern.compile("[a-z][a-z0-9-]{0,31}:[A-Za-z0-9_./-]{1,260}");

    /** {@code id} when it is a share's own content id as the backend names one; "" otherwise (a legacy "share:" id too). */
    public static String contentId(String id) {
        if (id == null) return "";
        String s = id.trim();
        return s.length() <= 300 && !s.startsWith("share:") && CONTENT.matcher(s).matches() ? s : "";
    }

    private ShareHandoff() { }

    /**
     * The extras of one hand-off, or null when there is nothing to hand off (no job, a job id
     * that is not a share job's, or no target). A blank text is left out; a duration of 0 or
     * less is left out.
     */
    public static Map<String, Object> extras(String jobId, String target, String title, String art, String channel, int durationSec) {
        return extras(jobId, target, title, art, channel, durationSec, null);
    }

    /** As above, with the share's own content id ({@link #EXTRA_SHARE_CONTENT_ID}); one that is not one is left out. */
    public static Map<String, Object> extras(String jobId, String target, String title, String art, String channel, int durationSec,
                                             String contentId) {
        if (jobId == null || !JOB.matcher(jobId).matches()) return null;
        if (target == null || !TARGET.matcher(target).matches()) return null;
        Map<String, Object> out = new LinkedHashMap<>();
        out.put(EXTRA_SHARE_JOB, jobId);
        out.put(EXTRA_SHARE_TARGET, target);
        put(out, EXTRA_SHARE_TITLE, title);
        put(out, EXTRA_SHARE_ART, art);
        put(out, EXTRA_SHARE_CHANNEL, channel);
        if (durationSec > 0) out.put(EXTRA_SHARE_DURATION_SEC, durationSec);
        put(out, EXTRA_SHARE_CONTENT_ID, contentId(contentId));
        return out;
    }

    private static void put(Map<String, Object> out, String name, String value) {
        if (value != null && !value.trim().isEmpty()) out.put(name, value.trim());
    }

    /** The intent that opens Now playing for a share; null when there is nothing to hand off. */
    public static Intent intent(Context context, String jobId, String target, String title, String art, String channel, int durationSec) {
        return intent(context, jobId, target, title, art, channel, durationSec, null);
    }

    /** As above, with the share's own content id. */
    public static Intent intent(Context context, String jobId, String target, String title, String art, String channel, int durationSec,
                                String contentId) {
        Map<String, Object> extras = extras(jobId, target, title, art, channel, durationSec, contentId);
        if (extras == null) return null;
        Intent intent = new Intent().setClassName(context, NOW_PLAYING).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        for (Map.Entry<String, Object> e : extras.entrySet()) {
            if (e.getValue() instanceof Integer) intent.putExtra(e.getKey(), (int) (Integer) e.getValue());
            else intent.putExtra(e.getKey(), (String) e.getValue());
        }
        return intent;
    }

    /** Whether this build has Now playing (a build without media-service has none). */
    public static boolean installed(Context context) {
        try {
            context.getPackageManager().getActivityInfo(new ComponentName(context, NOW_PLAYING), 0);
            return true;
        } catch (PackageManager.NameNotFoundException | RuntimeException absent) {
            return false;
        }
    }
}
