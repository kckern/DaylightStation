package net.kckern.daylight.cap.mediaservice.shell;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.Collections;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.TreeMap;

/**
 * "The reading is here" anchors made on this phone (spec 4.4), per item and text rev (block →
 * position ms), until home has them. Held in memory and saved as JSON in the playback prefs
 * ({@link #PREF}) so a restart keeps an anchor home has not heard about yet. An anchor that
 * would put blocks out of order (with this phone's anchors or home's) is refused where it is
 * made: home refuses the same. One rev per item (a newer text drops the older one's anchors, as
 * home does); at most {@link #MAX_ITEMS} items, the oldest going first. Pure.
 */
final class TextAnchors {
    static final String PREF = "text.anchors";
    static final int MAX_ITEMS = 50;

    private static final class Entry {
        final String rev;
        final TreeMap<Integer, Long> at = new TreeMap<>();
        Entry(String rev) { this.rev = rev; }
    }

    /** Insertion order is age: a changed item moves to the end. */
    private final LinkedHashMap<String, Entry> items = new LinkedHashMap<>();

    /** {@link #put(String, String, int, long, long[])} with no home anchors to check against. */
    boolean put(String id, String rev, int block, long positionMs) {
        return put(id, rev, block, positionMs, null);
    }

    /**
     * Records an anchor; false (nothing changes) when it would sit at or before an earlier
     * block's start or at or after a later one's, among this phone's anchors and {@code home}
     * (home's own anchors, -1 where none; null when home has none). The same block is replaced.
     */
    boolean put(String id, String rev, int block, long positionMs, long[] home) {
        if (id == null || id.isEmpty() || rev == null || rev.isEmpty() || block < 0 || positionMs < 0) return false;
        Entry e = items.get(id);
        if (e != null && !e.rev.equals(rev)) e = null;   // a newer text: the old anchors go
        if (e != null) {
            for (Map.Entry<Integer, Long> a : e.at.entrySet()) {
                if (outOfOrder(a.getKey(), a.getValue(), block, positionMs)) return false;
            }
        }
        if (home != null) {
            for (int b = 0; b < home.length; b++) {
                if (home[b] < 0 || (e != null && e.at.containsKey(b))) continue;   // a local anchor stands for that block
                if (outOfOrder(b, home[b], block, positionMs)) return false;
            }
        }
        if (e == null) e = new Entry(rev);
        e.at.put(block, positionMs);
        items.remove(id);
        items.put(id, e);
        while (items.size() > MAX_ITEMS) {
            Iterator<String> oldest = items.keySet().iterator();
            oldest.next();
            oldest.remove();
        }
        return true;
    }

    private static boolean outOfOrder(int other, long otherMs, int block, long ms) {
        if (other == block) return false;
        return other < block ? otherMs >= ms : otherMs <= ms;
    }

    /** This item's anchors for {@code rev} (block → ms), empty when none. A copy. */
    Map<Integer, Long> of(String id, String rev) {
        Entry e = id == null ? null : items.get(id);
        if (e == null || !e.rev.equals(rev)) return Collections.emptyMap();
        return Collections.unmodifiableMap(new TreeMap<>(e.at));
    }

    /**
     * Drops the anchor a refusal was about: only while the block still holds {@code positionMs}
     * (a newer press on the same block stays). True when it was there.
     */
    boolean remove(String id, String rev, int block, long positionMs) {
        Entry e = id == null ? null : items.get(id);
        if (e == null || !e.rev.equals(rev)) return false;
        Long at = e.at.get(block);
        if (at == null || at != positionMs) return false;
        e.at.remove(block);
        if (e.at.isEmpty()) items.remove(id);
        return true;
    }

    /** Drops every anchor of an item (home refused one sent later; which one is not said). */
    boolean clear(String id) {
        return id != null && items.remove(id) != null;
    }

    /**
     * Home's text for {@code id} arrived: anchors of an older rev go (home dropped them too), and
     * an anchor home now has ({@code homeStarts[block]} equal to it) is no longer this phone's to keep.
     * True when something was dropped.
     */
    boolean reconcile(String id, String rev, long[] homeStarts) {
        Entry e = id == null ? null : items.get(id);
        if (e == null) return false;
        if (!e.rev.equals(rev)) {
            items.remove(id);
            return true;
        }
        if (homeStarts == null) return false;
        boolean changed = e.at.entrySet().removeIf(a ->
                a.getKey() < homeStarts.length && homeStarts[a.getKey()] == a.getValue());
        if (e.at.isEmpty()) items.remove(id);
        return changed;
    }

    boolean isEmpty() { return items.isEmpty(); }

    /** {"items":[{"id","rev","anchors":{"<block>":ms}}]}, oldest first. */
    JSONObject toJson() {
        JSONArray out = new JSONArray();
        try {
            for (Map.Entry<String, Entry> it : items.entrySet()) {
                JSONObject at = new JSONObject();
                for (Map.Entry<Integer, Long> a : it.getValue().at.entrySet()) at.put(String.valueOf(a.getKey()), a.getValue().longValue());
                out.put(new JSONObject().put("id", it.getKey()).put("rev", it.getValue().rev).put("anchors", at));
            }
            return new JSONObject().put("items", out);
        } catch (Exception never) {
            return new JSONObject();
        }
    }

    /** What {@link #toJson} wrote; empty for anything unreadable. */
    static TextAnchors fromJson(JSONObject saved) {
        TextAnchors a = new TextAnchors();
        JSONArray list = saved == null ? null : saved.optJSONArray("items");
        if (list == null) return a;
        for (int i = 0; i < list.length(); i++) {
            JSONObject it = list.optJSONObject(i);
            JSONObject at = it == null ? null : it.optJSONObject("anchors");
            if (at == null) continue;
            String id = it.optString("id", ""), rev = it.optString("rev", "");
            for (Iterator<String> k = at.keys(); k.hasNext(); ) {
                String key = k.next();
                try { a.put(id, rev, Integer.parseInt(key), at.getLong(key)); } catch (Exception skip) { }
            }
        }
        return a;
    }

    /** The saved string read (null or unreadable: none). */
    static TextAnchors parse(String saved) {
        if (saved == null || saved.isEmpty()) return new TextAnchors();
        try { return fromJson(new JSONObject(saved)); } catch (Exception unreadable) { return new TextAnchors(); }
    }
}
