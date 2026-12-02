package net.kckern.daylight.cap.mediaservice;

import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.List;

/**
 * "The reading is here" anchors made while home could not take them (readalong spec 4.4):
 * {id, block, positionMs, rev, observedAt}, the newest per item and block, sent when home
 * answers. The file handling is PendingProgress's: written beside, synced and renamed, so a
 * crash leaves the old file or the new one; a file that cannot be read is set aside, never
 * overwritten. Past {@link #MAX}, the anchor made longest ago goes first. Plain java.io;
 * thread-safe.
 */
final class PendingAnchors {
    static final int MAX = 200;
    private final File file;
    /** How many wait, as last read or written; -1 until the file is first read. */
    private int count = -1;

    PendingAnchors(File file) { this.file = file; }

    static String key(String contentId, int block) { return contentId + "#" + block; }

    /** Keeps {@code anchor}; a newer one for the same item and block replaces it, an older one never does. */
    synchronized void keep(JSONObject anchor) {
        String id = anchor.optString("id", "");
        int block = anchor.optInt("block", -1);
        if (!ContentId.valid(id) || block < 0) return;
        JSONObject all = read();
        if (all == null) return;   // unreadable and could not be set aside: change nothing
        try {
            String k = key(id, block);
            JSONObject before = all.optJSONObject(k);
            if (before != null && before.optLong("observedAt", 0) > anchor.optLong("observedAt", 0)) return;
            all.put(k, anchor);
            while (all.length() > MAX) all.remove(oldest(all));
            write(all);
        } catch (Exception notKept) { /* the reading is still corrected on the phone */ }
    }

    /** The anchor for that item and block went to home, or home refused it: it no longer waits. */
    synchronized void sent(String contentId, int block) {
        JSONObject all = read();
        if (all != null && all.remove(key(contentId, block)) != null) { try { write(all); } catch (Exception ignored) { } }
    }

    /** Oldest first, so home sees them in the order they were made (home refuses one out of order). */
    synchronized List<JSONObject> waiting() {
        List<JSONObject> out = new ArrayList<>();
        JSONObject all = read();
        if (all == null) return out;
        for (Iterator<String> k = all.keys(); k.hasNext(); ) {
            JSONObject a = all.optJSONObject(k.next());
            if (a != null) out.add(a);
        }
        out.sort((x, y) -> Long.compare(x.optLong("observedAt", 0), y.optLong("observedAt", 0)));
        return out;
    }

    /** Whether none waits: from memory once the file has been read (asked on every flushSoon). */
    synchronized boolean isEmpty() {
        if (count < 0) {
            JSONObject all = read();
            count = all == null ? 0 : all.length();
        }
        return count == 0;
    }

    private static String oldest(JSONObject all) {
        String oldest = null;
        long at = Long.MAX_VALUE;
        for (Iterator<String> k = all.keys(); k.hasNext(); ) {
            String key = k.next();
            JSONObject a = all.optJSONObject(key);
            long when = a == null ? 0 : a.optLong("observedAt", 0);
            if (oldest == null || when < at) { at = when; oldest = key; }
        }
        return oldest;
    }

    /** The anchors, or null when the file exists, cannot be read and could not be set aside. */
    private JSONObject read() {
        JSONObject all;
        if (!file.isFile()) all = new JSONObject();
        else {
            try {
                all = new JSONObject(new String(Files.readAllBytes(file.toPath()), StandardCharsets.UTF_8));
            } catch (Exception unreadable) {
                File aside = new File(file.getParentFile(), file.getName() + ".unreadable-" + System.currentTimeMillis());
                all = file.renameTo(aside) ? new JSONObject() : null;
            }
        }
        count = all == null ? 0 : all.length();
        return all;
    }

    private void write(JSONObject all) throws Exception {
        File dir = file.getParentFile();
        if (dir != null) //noinspection ResultOfMethodCallIgnored
            dir.mkdirs();
        File tmp = new File(dir, file.getName() + ".tmp");
        try (FileOutputStream out = new FileOutputStream(tmp)) {
            out.write(all.toString().getBytes(StandardCharsets.UTF_8));
            out.getFD().sync();
        }
        if (!tmp.renameTo(file)) throw new java.io.IOException("could not replace " + file.getName());
        count = all.length();
    }
}
