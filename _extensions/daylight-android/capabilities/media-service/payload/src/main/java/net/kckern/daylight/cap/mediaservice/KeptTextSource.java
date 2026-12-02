package net.kckern.daylight.cap.mediaservice;

import org.json.JSONObject;

/**
 * The text kept with a kept track, for offline search (readalong B15, spec 10.6): home's text
 * answer, or the kept file's {@code {id, etag, text, savedAt}} around it; null when none is kept.
 * The same object for as long as the kept file is unchanged lets search reuse its parse.
 */
interface KeptTextSource {
    JSONObject text(String trackId);
}
