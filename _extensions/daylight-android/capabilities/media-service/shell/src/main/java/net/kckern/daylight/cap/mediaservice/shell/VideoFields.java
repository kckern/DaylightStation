package net.kckern.daylight.cap.mediaservice.shell;

import org.json.JSONObject;

/** What makes a queue item a video: the saved queue's two keys and the MIME type rule. Pure. */
final class VideoFields {
    private VideoFields() { }

    /** Adds {@code vd} and {@code mime} to a saved item; nothing for audio. */
    static void write(JSONObject saved, boolean video, String mime) throws org.json.JSONException {
        if (!video) return;
        saved.put("vd", true);
        if (mime != null && !mime.isEmpty()) saved.put("mime", mime);
    }

    /** Restores the kind and the MIME type onto a track read from a saved item. */
    static void read(JSONObject saved, TrackAnswer.Track track) {
        track.video = saved.optBoolean("vd", false);
        String mime = saved.optString("mime", "");
        track.mime = track.video && !mime.isEmpty() ? mime : null;
    }

    /** The MIME type to give the player for a track: only a video's or a talk's mp4, and only when it has one. */
    static String mimeFor(TrackAnswer.Track track) {
        return (track.video || track.picture) && track.mime != null && !track.mime.isEmpty() ? track.mime : null;
    }
}
