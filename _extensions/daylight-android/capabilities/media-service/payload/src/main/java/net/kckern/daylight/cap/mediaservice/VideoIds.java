package net.kckern.daylight.cap.mediaservice;

import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * The content ids the phone has listed as video (a Movies or Shows level, Continue watching, a
 * search result). The backend's audio-only profile answers a video season or film as mp3 renditions
 * of it, so a request for such an id that did not say "video" (Play next, a retry, a first tap)
 * would play a picture-less copy at the audiobook speed. Asking for an id listed here is video,
 * whatever the caller said. Bounded; thread-safe.
 */
final class VideoIds {
    private final Map<String, Boolean> ids = new LinkedHashMap<String, Boolean>(64, 0.75f, true) {
        @Override protected boolean removeEldestEntry(Map.Entry<String, Boolean> eldest) { return size() > 2000; }
    };

    synchronized void note(String contentId) {
        if (ContentId.valid(contentId)) ids.put(contentId, Boolean.TRUE);
    }

    void noteAll(List<String> contentIds) { for (String id : contentIds) note(id); }

    synchronized boolean has(String contentId) { return contentId != null && ids.containsKey(contentId); }

    /** Whether any of the media ids asked for (or the container a leaf is asked inside) is a listed video. */
    boolean any(List<String> mediaIds) {
        for (String raw : mediaIds == null ? Collections.<String>emptyList() : mediaIds) {
            MediaId id;
            try { id = MediaId.parse(raw); } catch (IllegalArgumentException notOurs) { continue; }
            if (has(id.contentId) || has(id.parent)) return true;
        }
        return false;
    }
}
