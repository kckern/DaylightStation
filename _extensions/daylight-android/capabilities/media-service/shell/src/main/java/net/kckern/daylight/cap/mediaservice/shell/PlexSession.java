package net.kckern.daylight.cap.mediaservice.shell;

import java.net.URI;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Plex's HLS transcode session (the web's plexHlsSessionCleanup.js): it keeps running on the server
 * until it is told to stop, so a video that ends, is left or is released asks for it to stop. Only a
 * session named in a URL the player itself resolved (a segment or playlist on this backend) is owned;
 * a client id in a query string says nothing. Pure.
 */
final class PlexSession {
    private PlexSession() { }

    private static final Pattern SESSION_PATH = Pattern.compile(
            "^/api/v1/proxy/plex/video/:/transcode/universal/session/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/",
            Pattern.CASE_INSENSITIVE);
    private static final Pattern UUID = Pattern.compile("[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", Pattern.CASE_INSENSITIVE);

    /** The session uuid in {@code resolvedUrl} when it is on {@code origin} (this backend), lower case; null otherwise. */
    static String uuidOf(String origin, String resolvedUrl) {
        if (origin == null || resolvedUrl == null) return null;
        try {
            URI url = new URI(resolvedUrl), base = new URI(origin);
            if (url.getUserInfo() != null || url.getScheme() == null || url.getHost() == null) return null;
            if (!url.getScheme().equalsIgnoreCase(base.getScheme()) || !url.getHost().equalsIgnoreCase(base.getHost())
                    || url.getPort() != base.getPort()) return null;
            Matcher m = SESSION_PATH.matcher(url.getRawPath() == null ? "" : url.getRawPath());
            return m.find() ? m.group(1).toLowerCase(Locale.ROOT) : null;
        } catch (java.net.URISyntaxException | RuntimeException unusable) {
            return null;
        }
    }

    /** The backend path that stops a session; null for anything that is not a uuid. */
    static String stopPath(String uuid) {
        return uuid != null && UUID.matcher(uuid).matches() ? "/api/v1/proxy/plex/video/:/transcode/universal/stop?session=" + uuid : null;
    }

    /** Which sessions each item owns; the ones to stop are handed out once. Bounded. */
    static final class Ledger {
        static final int MAX = 20;
        private final Map<String, String> owner = new LinkedHashMap<>();

        synchronized void observe(String itemId, String uuid) {
            if (itemId == null || uuid == null) return;
            owner.put(uuid, itemId);
            while (owner.size() > MAX) owner.remove(owner.keySet().iterator().next());
        }

        /** The sessions of every item but {@code keepItemId}, released. */
        synchronized List<String> leaving(String keepItemId) {
            List<String> out = new ArrayList<>();
            for (java.util.Iterator<Map.Entry<String, String>> i = owner.entrySet().iterator(); i.hasNext(); ) {
                Map.Entry<String, String> e = i.next();
                if (!e.getValue().equals(keepItemId)) { out.add(e.getKey()); i.remove(); }
            }
            return out;
        }

        /** Every session, released. */
        synchronized List<String> all() {
            List<String> out = new ArrayList<>(owner.keySet());
            owner.clear();
            return out;
        }
    }
}
