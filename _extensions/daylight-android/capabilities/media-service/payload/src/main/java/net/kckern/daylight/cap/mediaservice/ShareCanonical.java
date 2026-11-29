package net.kckern.daylight.cap.mediaservice;

import java.util.LinkedHashMap;
import java.util.Map;
import java.util.regex.Pattern;

/**
 * The video's own content id of each share job this process has seen ("s0123456789ab" -> "youtube:abc"), from the
 * share status the phone polls (its {@code canonicalContentId}). A share played on this phone is asked of home as its
 * job ({@code share:<job>}: that id keeps it ephemeral here, and the share source serves the stream, then the file).
 * When home no longer knows the job (a restart forgets it), the play is asked again as the video's own id, which the
 * backend's own source serves: the fetched file when its file index has it, else the stream (Resolver). Bounded; in
 * memory only. Pure.
 */
final class ShareCanonical {
    private ShareCanonical() { }

    private static final Pattern JOB = Pattern.compile("s[0-9a-f]{12}");
    private static final int MAX = 32;

    private static final Map<String, String> IDS = new LinkedHashMap<String, String>(16, 0.75f, true) {
        @Override protected boolean removeEldestEntry(Map.Entry<String, String> eldest) { return size() > MAX; }
    };

    /** Records {@code canonical} ("" or null: nothing known, nothing changes) for {@code jobId}. */
    static synchronized void note(String jobId, String canonical) {
        if (jobId == null || !JOB.matcher(jobId).matches()) return;
        String c = SharePlaylistFollow.canonical(canonical);
        if (!c.isEmpty()) IDS.put(jobId, c);
    }

    /** The video's own id for a legacy share content id ("share:s0123456789ab"), or "" when not known. */
    static synchronized String of(String contentId) {
        if (contentId == null || !contentId.startsWith("share:")) return "";
        String c = IDS.get(contentId.substring(6));
        return c == null ? "" : c;
    }

    static synchronized void clearForTests() { IDS.clear(); }
}
