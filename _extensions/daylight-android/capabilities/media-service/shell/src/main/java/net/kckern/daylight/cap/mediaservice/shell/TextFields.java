package net.kckern.daylight.cap.mediaservice.shell;

import org.json.JSONObject;

/**
 * Home's text kind and a talk's picture on a queue item: the saved queue's two keys and the
 * extras' names. Pure. The kind is only ever the one home named; nothing here infers it.
 */
final class TextFields {
    /** The MediaItem extra holding the text kind ("scripture", "talk", "poem", "hymn"). */
    static final String EXTRA_TEXT = "text";
    /** The MediaItem extra set on a spoken item with a picture (a talk): never a video. */
    static final String EXTRA_PICTURE = "picture";
    /** A picture item's stream is an mp4. */
    static final String PICTURE_MIME = "video/mp4";

    private TextFields() { }

    /** One of the four kinds home names, or "". */
    static String kind(String kind) {
        return "scripture".equals(kind) || "talk".equals(kind) || "poem".equals(kind) || "hymn".equals(kind) ? kind : "";
    }

    /** Adds {@code tk} and {@code pc} to a saved item; nothing for an item that has neither. */
    static void write(JSONObject saved, String textKind, boolean picture) throws org.json.JSONException {
        String k = kind(textKind);
        if (!k.isEmpty()) saved.put("tk", k);
        if (picture) saved.put("pc", true);
    }

    /** Restores the kind and the picture onto a track read from a saved item. */
    static void read(JSONObject saved, TrackAnswer.Track track) {
        track.textKind = kind(saved.optString("tk", ""));
        track.picture = saved.optBoolean("pc", false);
        if (track.picture) {
            track.video = false;
            if (track.mime == null) track.mime = PICTURE_MIME;
        }
    }
}
