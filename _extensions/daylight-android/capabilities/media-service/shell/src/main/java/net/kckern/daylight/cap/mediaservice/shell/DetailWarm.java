package net.kckern.daylight.cap.mediaservice.shell;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Which tracks' Now playing detail (waveform and quality, lyrics) the preloader asks for ahead,
 * so a change of track paints them from the payload's DetailCache. Only items with a content
 * id, never a video (no waveform or lyrics are shown for one); a track asked lately is not
 * asked again (the payload keeps an answer an hour; this asks again after half that, so a
 * warm answer is never about to expire). Pure; Preloader's cover thread calls it.
 */
final class DetailWarm {
    static final long AGAIN_MS = 30 * 60_000L;
    static final int MAX = 128;

    /** One item in the window: its media id and kind. */
    static final class Item {
        final String id;
        final PreloadPlan.Kind kind;
        Item(String id, PreloadPlan.Kind kind) { this.id = id == null ? "" : id; this.kind = kind; }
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

    /** Of {@code ids}, those not asked in the last {@link #AGAIN_MS}; they are marked asked now. */
    synchronized List<String> due(List<String> ids, long now) {
        List<String> out = new ArrayList<>();
        for (String id : ids) {
            Long at = asked.get(id);
            if (at != null && now - at < AGAIN_MS) continue;
            asked.put(id, now);
            out.add(id);
        }
        return out;
    }

    /** An ask that failed (home unreachable): it may be asked again at the next window. */
    synchronized void failed(String id) { asked.remove(id); }
}
