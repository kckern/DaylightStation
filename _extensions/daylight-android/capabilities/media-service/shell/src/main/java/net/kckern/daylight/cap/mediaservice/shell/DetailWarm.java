package net.kckern.daylight.cap.mediaservice.shell;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Which tracks' Now playing detail (waveform and quality, lyrics) the preloader asks for ahead,
 * so a change of track paints them from the payload's DetailCache. Only items with a content
 * id, never a video (no waveform or lyrics are shown for one); a track asked lately is not
 * asked again (the payload keeps an answer an hour; this asks again after half that, so a
 * warm answer is never about to expire). Pure; Preloader's cover thread calls it.
 *
 * <p>A text item (home's {@code textKind}) also has its text asked (track-text, spec 5.7), for
 * the next text item in the window only: one text ask per window, made one at a time on the
 * preloader's background thread, so a slow text (up to 10 s) never holds Now playing's own
 * asks. A talk asks its text only (its stage is the picture or the text, never a waveform or
 * lyrics). The text has its own ledger, so an item warmed earlier without it still gets it.
 */
final class DetailWarm {
    static final long AGAIN_MS = 30 * 60_000L;
    static final int MAX = 128;

    static final String LEVELS = "levels", LYRICS = "lyrics", TEXT = "text";
    private static final List<String> DETAIL = Collections.unmodifiableList(Arrays.asList(LEVELS, LYRICS));

    /** One item in the window: its media id, kind and home's text kind ("" for none). */
    static final class Item {
        final String id;
        final PreloadPlan.Kind kind;
        final String textKind;
        Item(String id, PreloadPlan.Kind kind) { this(id, kind, ""); }
        Item(String id, PreloadPlan.Kind kind, String textKind) {
            this.id = id == null ? "" : id;
            this.kind = kind;
            this.textKind = textKind == null ? "" : textKind;
        }
    }

    /** What to ask for one item: some of {@link #LEVELS}, {@link #LYRICS}, {@link #TEXT}, in that order. */
    static final class Ask {
        final String id;
        final List<String> what;
        Ask(String id, List<String> what) { this.id = id; this.what = Collections.unmodifiableList(what); }
        boolean wants(String part) { return what.contains(part); }
    }

    private final Map<String, Long> asked = new LinkedHashMap<String, Long>(16, 0.75f, true) {
        @Override protected boolean removeEldestEntry(Map.Entry<String, Long> e) { return size() > MAX; }
    };

    /** The ids worth warming among {@code window} (nearest first); null or empty for none. */
    static List<String> candidates(List<Item> window, PreloadPlan.Mode mode) {
        List<String> out = new ArrayList<>();
        if (window == null || mode == PreloadPlan.Mode.OFF) return out;
        for (Item i : window) {
            if (i.kind == PreloadPlan.Kind.VIDEO || i.id.indexOf(':') <= 0 || out.contains(i.id)) continue;
            out.add(i.id);
        }
        return out;
    }

    /**
     * The asks for {@code window} (nearest first): {@link #candidates}' items, each with the
     * waveform and lyrics (none for a talk), and the text for the nearest text item only.
     */
    static List<Ask> asks(List<Item> window, PreloadPlan.Mode mode) {
        List<Ask> out = new ArrayList<>();
        if (window == null) return out;
        List<String> ids = candidates(window, mode);
        boolean textAsked = false;
        for (String id : ids) {
            Item i = firstWith(window, id);
            List<String> what = new ArrayList<>();
            if (!"talk".equals(i.textKind)) what.addAll(DETAIL);
            if (!textAsked && !i.textKind.isEmpty()) { what.add(TEXT); textAsked = true; }
            if (!what.isEmpty()) out.add(new Ask(id, what));
        }
        return out;
    }

    private static Item firstWith(List<Item> window, String id) {
        for (Item i : window) if (i.id.equals(id) && i.kind != PreloadPlan.Kind.VIDEO) return i;
        throw new IllegalStateException(id);
    }

    /**
     * Of {@code asks}, the parts not asked in the last {@link #AGAIN_MS} (the waveform and lyrics
     * by the item's id, as {@link #due(List, long)}; the text by its own entry); they are marked
     * asked now. Asks with nothing due are left out.
     */
    synchronized List<Ask> dueAsks(List<Ask> asks, long now) {
        List<Ask> out = new ArrayList<>();
        for (Ask a : asks) {
            List<String> what = new ArrayList<>();
            if (a.wants(LEVELS) || a.wants(LYRICS)) {
                if (mark(a.id, now)) for (String p : a.what) if (!TEXT.equals(p)) what.add(p);
            }
            if (a.wants(TEXT) && mark(textKey(a.id), now)) what.add(TEXT);
            if (!what.isEmpty()) out.add(new Ask(a.id, what));
        }
        return out;
    }

    private boolean mark(String key, long now) {
        Long at = asked.get(key);
        if (at != null && now - at < AGAIN_MS) return false;
        asked.put(key, now);
        return true;
    }

    private static String textKey(String id) { return "text|" + id; }

    /** Of {@code ids}, those not asked in the last {@link #AGAIN_MS}; they are marked asked now. */
    synchronized List<String> due(List<String> ids, long now) {
        List<String> out = new ArrayList<>();
        for (String id : ids) if (mark(id, now)) out.add(id);
        return out;
    }

    /** An ask that failed (home unreachable): it may be asked again at the next window. */
    synchronized void failed(String id) { asked.remove(id); }

    /** A text ask that failed: the text may be asked again at the next window. */
    synchronized void failedText(String id) { asked.remove(textKey(id)); }
}
