package net.kckern.daylight.cap.quickinput.shell;

import net.kckern.daylight.cap.quickinput.shell.ShareActivity.Group;
import net.kckern.daylight.cap.quickinput.shell.ShareActivity.Target;

import org.json.JSONObject;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.Iterator;
import java.util.List;
import java.util.Map;

/**
 * Direct Share: the household's screens in the top row of Android's share sheet, beside contacts, so
 * sharing is one tap. One dynamic shortcut per target the sheet lists (This phone, the screens that are on, and those that are off: a share wakes them),
 * labelled with the screen's own name, at most {@link #CAP}, the most recently used first. A shortcut's
 * id names its target ("send:share-office"); the share sheet hands that id back as
 * {@code Intent.EXTRA_SHORTCUT_ID} and the share goes straight to that screen. An id that is not ours,
 * or whose screen is gone, is the full sheet. Pure.
 */
final class DirectShare {
    private DirectShare() { }

    /** The share-target category the shortcuts carry (res/xml/share_shortcuts.xml). */
    static final String CATEGORY = "net.kckern.daylight.phone.SHARE_TARGET";
    static final String ID_PREFIX = "send:";
    /** Android shows about four to eight direct targets. */
    static final int CAP = 4;
    /** How many last-used stamps are kept. */
    static final int KEEP = 24;

    static final class Entry {
        final String id, targetId, label, type;
        final int rank;
        Entry(String id, String targetId, String label, String type, int rank) {
            this.id = id;
            this.targetId = targetId;
            this.label = label;
            this.type = type;
            this.rank = rank;
        }
    }

    /** The shortcuts to publish: playable targets, most recently used first (ties in the list's own order), at most {@code cap}. */
    static List<Entry> shortcuts(List<Target> targets, Map<String, Long> lastUsed, int cap) {
        List<Target> playable = new ArrayList<>();
        // Every target the sheet lists: a screen that is off is wakeable (a share wakes it), so it is published too.
        for (Target t : targets) if (t.label != null && !t.label.trim().isEmpty()) playable.add(t);
        final Map<String, Long> used = lastUsed == null ? new HashMap<String, Long>() : lastUsed;
        final List<Target> order = playable;
        List<Target> sorted = new ArrayList<>(playable);
        // Most recently used first; then a screen that is on before one that is off; then the list's own order (the sort is stable).
        java.util.Collections.sort(sorted, (a, b) -> {
            int byUse = Long.compare(used.getOrDefault(ID_PREFIX + b.id, 0L), used.getOrDefault(ID_PREFIX + a.id, 0L));
            if (byUse != 0) return byUse;
            return Boolean.compare(a.group == Group.OFF, b.group == Group.OFF);
        });
        List<Entry> out = new ArrayList<>();
        for (int i = 0; i < sorted.size() && i < cap; i++) {
            Target t = sorted.get(i);
            out.add(new Entry(ID_PREFIX + t.id, t.id, t.label.trim(), iconKey(t.type, t.group), i));
        }
        return out;
    }

    /** The target id a shortcut id names, or null when it is not ours. */
    static String targetIdOf(String shortcutId) {
        if (shortcutId == null || !shortcutId.startsWith(ID_PREFIX) || shortcutId.length() == ID_PREFIX.length()) return null;
        return shortcutId.substring(ID_PREFIX.length());
    }

    /** The target a shortcut id resolves to in {@code list}, or null: the full sheet is shown instead. */
    static Target resolve(String shortcutId, List<Target> list) {
        String id = targetIdOf(shortcutId);
        if (id == null || list == null) return null;
        for (Target t : list) if (t.id.equals(id)) return t;
        return null;
    }

    /** "phone", "tablet" or "tv": the glyph of the shortcut. */
    static String iconKey(String type, Group group) {
        if (group == Group.PHONE) return "phone";
        String t = type == null ? "" : type.toLowerCase(java.util.Locale.ROOT);
        return t.contains("tablet") ? "tablet" : "tv";
    }

    /** {@code used} with {@code shortcutId} stamped at {@code now}, the oldest dropped past {@link #KEEP}. */
    static Map<String, Long> touch(Map<String, Long> used, String shortcutId, long now) {
        Map<String, Long> out = new HashMap<>(used == null ? new HashMap<String, Long>() : used);
        out.put(shortcutId, now);
        while (out.size() > KEEP) {
            String oldest = null;
            long at = Long.MAX_VALUE;
            for (Map.Entry<String, Long> e : out.entrySet()) if (e.getValue() < at) { at = e.getValue(); oldest = e.getKey(); }
            out.remove(oldest);
        }
        return out;
    }

    static String toJson(Map<String, Long> used) {
        JSONObject o = new JSONObject();
        try { for (Map.Entry<String, Long> e : used.entrySet()) o.put(e.getKey(), e.getValue()); }
        catch (org.json.JSONException impossible) { /* finite keys and longs */ }
        return o.toString();
    }

    static Map<String, Long> parse(String json) {
        Map<String, Long> out = new HashMap<>();
        if (json == null) return out;
        try {
            JSONObject o = new JSONObject(json);
            for (Iterator<String> k = o.keys(); k.hasNext(); ) { String key = k.next(); out.put(key, o.optLong(key, 0)); }
        } catch (org.json.JSONException notOurs) { out.clear(); }
        return out;
    }
}
