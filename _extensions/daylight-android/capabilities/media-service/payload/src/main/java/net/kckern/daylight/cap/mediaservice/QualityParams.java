package net.kckern.daylight.cap.mediaservice;

import java.util.regex.Pattern;

/**
 * Video quality on a metered link (the contract's {@code maxResolution} and {@code maxVideoBitrate},
 * shared/contracts/media/playbackQuality.mjs). A cap makes the server transcode, so it is asked for
 * ONLY on a metered link (a film would otherwise eat the data limit, D6); on any other link the
 * server keeps its own policy (direct play where it can). A direct file part cannot be capped, so on
 * a metered link it is minted as a capped Plex stream instead. Pure.
 */
final class QualityParams {
    private QualityParams() { }

    static final String MAX_RESOLUTION = "720";
    static final int MAX_VIDEO_BITRATE_KBPS = 4000;
    private static final String STREAM = "/api/v1/proxy/plex/stream/";
    private static final String PARTS = "/api/v1/proxy/plex/library/parts/";
    private static final Pattern PLEX_ID = Pattern.compile("plex:[0-9]+");

    /** The query pair for a link, "" for an unmetered one. */
    static String query(boolean metered) {
        return metered ? "maxResolution=" + MAX_RESOLUTION + "&maxVideoBitrate=" + MAX_VIDEO_BITRATE_KBPS : "";
    }

    static String rewrite(String url, String contentId, boolean metered) { return rewrite(url, contentId, metered, null); }

    /**
     * {@code url} for {@code contentId} (a Plex video) with the cap, or unchanged: a stream mint gets the
     * cap (any earlier one replaced), a direct part becomes a capped mint (with {@code session} when
     * given, so the proxy keeps one client), anything else is left alone.
     */
    static String rewrite(String url, String contentId, boolean metered, String session) {
        if (url == null || !metered || contentId == null || !PLEX_ID.matcher(contentId).matches()) return url;
        int mint = url.indexOf(STREAM);
        if (mint >= 0) {
            int q = url.indexOf('?');
            String base = q < 0 ? url : url.substring(0, q);
            StringBuilder kept = new StringBuilder();
            if (q >= 0) {
                for (String pair : url.substring(q + 1).split("&")) {
                    if (pair.isEmpty() || pair.startsWith("maxResolution=") || pair.startsWith("maxVideoBitrate=")) continue;
                    kept.append(kept.length() == 0 ? "" : "&").append(pair);
                }
            }
            return base + "?" + (kept.length() == 0 ? "" : kept + "&") + query(true);
        }
        int part = url.indexOf(PARTS);
        if (part >= 0) {
            return url.substring(0, part) + STREAM + contentId.substring("plex:".length()) + "?"
                    + (session == null || session.isEmpty() ? "" : "session=" + ContentPath.encode(session) + "&") + query(true);
        }
        return url;
    }

    /** Whether a capped item is an HLS mint: a Plex video on a metered link, from a stream or a direct part. */
    static boolean mintsHls(String url, String contentId, boolean metered) {
        return metered && url != null && contentId != null && PLEX_ID.matcher(contentId).matches()
                && (url.contains(STREAM) || url.contains(PARTS));
    }
}
