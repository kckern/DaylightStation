package net.kckern.daylight.cap.mediaservice;

import org.json.JSONObject;

/**
 * The text kept with a kept track, for offline search (readalong B15, spec 10.6): home's text
 * answer, or the kept file's {@code {id, etag, text, savedAt}} around it; null when none is kept.
 */
interface KeptTextSource {
    JSONObject text(String trackId);

    /**
     * What says whether that text changed, without reading it (KeptText.stamp: the file's time,
     * size and writes). Search keeps its parse while this is the same; null (unknown) reads the
     * text every time.
     */
    default String stamp(String trackId) { return null; }
}
