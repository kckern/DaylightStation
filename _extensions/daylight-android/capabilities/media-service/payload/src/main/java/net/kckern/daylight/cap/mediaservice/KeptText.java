package net.kckern.daylight.cap.mediaservice;

import org.json.JSONObject;

import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;

/**
 * The text kept with a kept track (readalong plan P14): one file per track,
 * {@code <dir>/<KeptCollections.fileName(trackId)>}, holding
 * {@code {id, etag, text, savedAt}}: the route's answer as received and home's ETag for it
 * (the ETag, not {@code text.rev}, says whether the timing changed too). The read side; the
 * write side comes with keeping (B16). Plain java.io; a file that cannot be read is no text.
 */
final class KeptText {
    private final File dir;

    KeptText(File dir) { this.dir = dir; }

    File fileFor(String trackId) { return new File(dir, KeptCollections.fileName(trackId)); }

    /** The kept {id, etag, text, savedAt} for that track, or null when none is kept (or it names another id). */
    JSONObject read(String trackId) {
        if (!ContentId.valid(trackId)) return null;
        File f = fileFor(trackId);
        if (!f.isFile()) return null;
        try {
            JSONObject kept = new JSONObject(new String(Files.readAllBytes(f.toPath()), StandardCharsets.UTF_8));
            // Two ids can share a file name ("a:b" and "a_b"): the file says whose it is.
            if (!trackId.equals(kept.optString("id")) || kept.optJSONObject("text") == null) return null;
            return kept;
        } catch (Exception unreadable) {
            return null;
        }
    }
}
