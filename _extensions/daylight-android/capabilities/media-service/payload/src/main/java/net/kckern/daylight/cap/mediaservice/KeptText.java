package net.kckern.daylight.cap.mediaservice;

import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.Collection;

/**
 * The text kept with a kept track (readalong plan P14): one file per track,
 * {@code <dir>/<KeptCollections.fileName(trackId)>}, holding
 * {@code {id, etag, text, savedAt}}: the route's answer as received and home's ETag for it
 * (the ETag, not {@code text.rev}, says whether the timing changed too). Written by keeping
 * (MediaServiceCapability.keepTexts); deleted only for a track whose audio may be deleted
 * ({@link KeptCollections#deletable()}), never otherwise. Plain java.io; a file that cannot be
 * read is no text.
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

    /** How many times this instance wrote or forgot each track's text: part of its stamp, so a write never reads as unchanged. */
    private final java.util.Map<String, Integer> generation = new java.util.HashMap<>();

    /**
     * What says whether a track's kept text changed, without reading it (offline search keeps
     * its parse while this is the same): the file's time and size and this instance's writes and
     * forgets of it. Null when no text is kept for it.
     */
    synchronized String stamp(String trackId) {
        if (!ContentId.valid(trackId)) return null;
        File f = fileFor(trackId);
        if (!f.isFile()) return null;
        Integer g = generation.get(trackId);
        return f.lastModified() + ":" + f.length() + ":" + (g == null ? 0 : g);
    }

    private void changed(String trackId) {
        Integer g = generation.get(trackId);
        generation.put(trackId, g == null ? 1 : g + 1);
    }

    /**
     * Keeps {@code text} (home's answer as received) and its ETag for that track: written beside,
     * synced, then renamed, so a crash leaves the old text or the new one, never half of one.
     */
    synchronized void write(String trackId, JSONObject text, String etag, long savedAt) throws Exception {
        if (!ContentId.valid(trackId) || text == null) throw new IllegalArgumentException("no text to keep");
        //noinspection ResultOfMethodCallIgnored
        dir.mkdirs();
        String body = new JSONObject().put("id", trackId).put("etag", etag == null ? "" : etag)
                .put("text", text).put("savedAt", savedAt).toString();
        File f = fileFor(trackId), tmp = new File(dir, f.getName() + ".tmp");
        try (FileOutputStream out = new FileOutputStream(tmp)) {
            out.write(body.getBytes(StandardCharsets.UTF_8));
            out.getFD().sync();
        }
        if (!tmp.renameTo(f)) {
            //noinspection ResultOfMethodCallIgnored
            tmp.delete();
            throw new java.io.IOException("could not replace " + f.getName());
        }
        changed(trackId);
    }

    /** Removes {@code .tmp} files a write left when the process died before its rename; answers how many. */
    synchronized int sweep() {
        File[] stray = dir.listFiles((d, n) -> n.endsWith(".tmp"));
        int gone = 0;
        if (stray != null) for (File f : stray) if (f.delete()) gone++;
        return gone;
    }

    /** The bytes the track's kept text takes on the phone (0 when none): the kept size line counts it. */
    long bytes(String trackId) {
        if (!ContentId.valid(trackId)) return 0;
        File f = fileFor(trackId);
        return f.isFile() ? f.length() : 0;
    }

    /**
     * Deletes the kept text of each of {@code deletable}: the tracks an explicit removal released
     * and no kept collection holds ({@link KeptCollections#deletable()}, the audio's own rule).
     * Only a file that names that id goes (another id may share its file name). Answers how many went.
     */
    synchronized int forget(Collection<String> deletable) {
        int gone = 0;
        if (deletable == null) return 0;
        for (String id : deletable) {
            if (read(id) == null) continue;
            if (fileFor(id).delete()) gone++;
            changed(id);
        }
        return gone;
    }
}
