package net.kckern.daylight.cap.mediaservice.shell;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.LinkedHashSet;
import java.util.Set;

/**
 * The items of a shared playlist that home knows the service refuses ("Video unavailable": private, removed). The
 * playlist status says them ({@code GET /share/playlists/<pl>} marks each {@code state:'failed', failure:'unavailable'};
 * the payload's share-status answer lists their ids as {@code job.unavailable}, the videos' own ids and the legacy item
 * ids). A screen skips them; wherever the phone lists the playlist's items (the queue), they are greyed out with
 * {@link #WORDS} instead of looking playable. Learnt from every playlist status answer this process reads; bounded.
 * Pure.
 */
final class ShareUnavailable {
    private ShareUnavailable() { }

    static final String WORDS = "Not available";
    private static final int MAX = 400;
    private static final Set<String> IDS = new LinkedHashSet<>();

    /** Reads one share-status answer ({ok, result:"ok", job:{unavailable:[ids]}}); anything else changes nothing. */
    static synchronized void note(JSONObject reply) {
        JSONObject job = reply == null || !"ok".equals(reply.optString("result", "")) ? null : reply.optJSONObject("job");
        JSONArray ids = job == null ? null : job.optJSONArray("unavailable");
        for (int i = 0; ids != null && i < ids.length(); i++) {
            String id = ids.optString(i, "");
            if (id.isEmpty() || id.length() > 300) continue;
            IDS.remove(id);
            IDS.add(id);
            while (IDS.size() > MAX) IDS.remove(IDS.iterator().next());
        }
    }

    /** Whether the item a player holds under {@code mediaId} ("youtube:abc", "share:pl-<id>:3", "p:…") is known refused. */
    static synchronized boolean has(String mediaId) {
        if (mediaId == null || mediaId.isEmpty() || IDS.isEmpty()) return false;
        String id = mediaId.indexOf('|') < 0 ? mediaId : mediaId.substring(0, mediaId.indexOf('|'));
        if (id.length() > 2 && id.charAt(1) == ':' && (id.charAt(0) == 'p' || id.charAt(0) == 'c')) id = id.substring(2);
        return IDS.contains(id);
    }

    static synchronized void clearForTests() { IDS.clear(); }
}
