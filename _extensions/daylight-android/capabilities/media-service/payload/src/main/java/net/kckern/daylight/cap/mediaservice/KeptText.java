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

    /** At most this many kept texts are held parsed for search (a book is 63 chapters). */
    static final int CACHED = 160;

    private static final class Cached {
        final long modified, length;
        final JSONObject kept;
        Cached(long modified, long length, JSONObject kept) { this.modified = modified; this.length = length; this.kept = kept; }
    }

    /** Parsed kept texts by track id, the least recently read dropped first. */
    private final java.util.Map<String, Cached> cache = new java.util.LinkedHashMap<String, Cached>(16, 0.75f, true) {
        @Override protected boolean removeEldestEntry(java.util.Map.Entry<String, Cached> e) { return size() > CACHED; }
    };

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

    /**
     * {@link #read} for search, which asks on every keystroke: the same parsed object while the
     * file is unchanged (its time and size, and every write and forget here), read again once it
     * changes. Callers never change what it answers. Synchronized with write and forget, so a read never holds a text a write replaced.
     */
    synchronized JSONObject readCached(String trackId) {
        if (!ContentId.valid(trackId)) return null;
        File f = fileFor(trackId);
        if (!f.isFile()) {
            synchronized (cache) { cache.remove(trackId); }
            return null;
        }
        long modified = f.lastModified(), length = f.length();
        synchronized (cache) {
            Cached c = cache.get(trackId);
            if (c != null && c.modified == modified && c.length == length) return c.kept;
        }
        JSONObject kept = read(trackId);
        synchronized (cache) {
            if (kept == null) cache.remove(trackId);
            else cache.put(trackId, new Cached(modified, length, kept));
        }
        return kept;
    }

    private void uncache(String trackId) {
        synchronized (cache) { cache.remove(trackId); }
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
        // Again after the rename: a search between the first and the rename held the old text.
        uncache(trackId);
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
            uncache(id);
            if (fileFor(id).delete()) gone++;
        }
        return gone;
    }
}
