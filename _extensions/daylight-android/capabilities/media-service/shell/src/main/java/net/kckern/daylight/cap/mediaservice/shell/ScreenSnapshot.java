package net.kckern.daylight.cap.mediaservice.shell;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/**
 * One answer to "what is this screen doing", as the payload's screen-session op gave
 * it (the backend's SessionSnapshot, __docs/reference/media/media-app-technical.md
 * §9.2). Plain values only, so the player can be built from it on any thread and a
 * JVM test can read a captured live snapshot.
 *
 * The screen owns the session: nothing here is kept between answers. A queue entry is
 * known by its queueItemId, so the same content twice is two entries and a jump or a
 * remove names the one that was tapped.
 */
final class ScreenSnapshot {
    /** Where the answer stands, from the backend's status. */
    enum Reach { PLAYING_OR_PAUSED, IDLE, OFF, NOT_ON, UNREACHABLE, ERROR }

    static final class Entry {
        final String queueItemId;
        final String contentId;
        final String title;
        final String thumbnail;
        final long durationMs;
        /** The item's format as the screen says it: video, hls_video, dash_video, audio… or "". */
        final String format;
        /** A film, an episode or a shared video: it shows a picture, never music's controls. */
        boolean video;
        /**
         * The share the item carries ({@code currentItem.share}, or the queue item's {@code share}): a shared video plays
         * under its own id, and this says which share brought it. Null for none.
         */
        ShareRef share;
        /** What the snapshot says about who made it and where it is from; "" when it does not. */
        final String channel, provider;
        /** The item's landscape art when the snapshot carries it ("backdrop"); "" when it does not. */
        String backdrop = "";
        /** A playlist item's place (the queue item's {@code playlist:{id,index,count,title}}): count 0 when it is not one. */
        String playlistId = "", playlistTitle = "";
        int playlistIndex, playlistCount;
        /**
         * The item's text kind (scripture, talk, poem, hymn) or "". The snapshot carries no {@code textKind},
         * so it is read from the id by home's own rule ({@link TextIds#kindOf}). A text item is never a video
         * here: the phone shows its text following the screen, never a picture (spec 7.7).
         */
        final String textKind;
        /** A talk: a spoken item with a picture (the screen shows it; the phone does not). */
        final boolean picture;

        /**
         * The id the phone knows this item by: a text item's canonical id (a legacy id on the screen asks its
         * text, and warms it, under the same id as everywhere else), any other item's own id.
         */
        String mediaId() { return textKind.isEmpty() ? contentId : TextIds.leafCanonical(contentId); }

        Entry(String queueItemId, String contentId, String title, String thumbnail, long durationMs) {
            this(queueItemId, contentId, title, thumbnail, durationMs, "", "", "");
        }

        Entry(String queueItemId, String contentId, String title, String thumbnail, long durationMs,
              String format, String channel, String provider) {
            this.queueItemId = queueItemId;
            this.contentId = contentId;
            this.title = title;
            this.thumbnail = thumbnail;
            this.durationMs = durationMs;
            this.format = format == null ? "" : format;
            this.textKind = TextIds.kindOf(contentId);
            this.picture = "talk".equals(textKind);
            this.video = textKind.isEmpty() && (isVideoFormat(this.format) || (contentId != null && contentId.startsWith("share:")));
            this.channel = channel == null ? "" : channel;
            this.provider = provider == null ? "" : provider;
        }

        /** Sets the item's share; a shared video is a video whatever its format says. */
        void share(ShareRef s) {
            share = s;
            if (s != null) video = true;
        }

        /** The item's share: its metadata, else the share a legacy id names ("share:<job>", "share:pl-<id>:<i>"); null for none. */
        ShareRef shareOf() { return share != null ? share : ShareRef.ofLegacy(contentId); }
    }

    final Reach reach;
    /** The screen's own state word: playing, paused, buffering, loading, stalled, ready, ended, error, idle. */
    final String state;
    final List<Entry> entries;
    /** Index into entries of what is on screen; -1 when nothing is. */
    final int current;
    final long positionMs;
    final boolean shuffle;
    final String repeat;
    final int volume;
    /** The screen's playback rate (1.0 normal) when its snapshot carries one; -1 when it does not (speed is not offered then). */
    float rate = -1f;
    /** The current item is a live stream or an embedded page: its speed cannot change. */
    boolean rateLocked;
    /**
     * The controls this target says it cannot take ({@code config.locked}: shuffle, repeat, queueEdit, rate,
     * subtitles, input). A hub speaker sends it; a screen does not, and then it is empty.
     */
    java.util.Set<String> locked = Collections.emptySet();
    /** The snapshot named its state (a missing one reads as "idle" in {@link #state}). */
    boolean stateGiven;
    /** The newest note the screen shows ("Paused by Phone"), or empty. */
    final String note;
    /** The newest note's kind ("replaced", "paused"…) and the session's origin kind ("routine", "device"…); "" when absent. */
    final String noteKind, originKind, originName;
    /** When the screen last reported, for an OFF screen; else empty. */
    final String lastSeenAt;

    private ScreenSnapshot(Reach reach, String state, List<Entry> entries, int current, long positionMs,
            boolean shuffle, String repeat, int volume, String note, String lastSeenAt) {
        this(reach, state, entries, current, positionMs, shuffle, repeat, volume, note, "", "", "", lastSeenAt);
    }

    private ScreenSnapshot(Reach reach, String state, List<Entry> entries, int current, long positionMs,
            boolean shuffle, String repeat, int volume, String note, String noteKind, String originKind, String originName, String lastSeenAt) {
        this.originName = originName;
        this.noteKind = noteKind;
        this.originKind = originKind;
        this.reach = reach;
        this.state = state;
        this.entries = Collections.unmodifiableList(entries);
        this.current = current;
        this.positionMs = positionMs;
        this.shuffle = shuffle;
        this.repeat = repeat;
        this.volume = volume;
        this.note = note;
        this.lastSeenAt = lastSeenAt;
    }

    static ScreenSnapshot unreachable() {
        return unreachable("");
    }

    /** @param why the line to show ("Daylight is starting"); empty: "Can't reach home" */
    static ScreenSnapshot unreachable(String why) {
        return new ScreenSnapshot(Reach.UNREACHABLE, "idle", new ArrayList<>(), -1, 0, false, "off", -1,
                why == null ? "" : why, "");
    }

    /** No answer about the screen at all: the phone, the network or the backend failed, not the screen. */
    boolean failed() { return reach == Reach.UNREACHABLE || reach == Reach.ERROR; }

    /** @param reply the payload's screen-session answer: {ok, status, snapshot?, lastSeenAt?} */
    static ScreenSnapshot parse(JSONObject reply) {
        if (reply == null || !reply.optBoolean("ok", false)) return unreachable();
        int status = reply.optInt("status", 0);
        JSONObject snap = reply.optJSONObject("snapshot");
        Reach reach;
        if (status == 200) reach = Reach.PLAYING_OR_PAUSED;
        else if (status == 204) reach = Reach.IDLE;
        else if (status == 503) reach = Reach.OFF;
        else if (status == 404) reach = Reach.NOT_ON;
        else if (status >= 500) return new ScreenSnapshot(Reach.ERROR, "idle", new ArrayList<>(), -1, 0, false, "off", -1, "", "");
        else return unreachable();
        if (snap == null) {
            return new ScreenSnapshot(reach, "idle", new ArrayList<>(), -1, 0, false, "off", -1, "",
                    reply.optString("lastSeenAt", ""));
        }

        JSONObject currentItem = snap.optJSONObject("currentItem");
        JSONObject queue = snap.optJSONObject("queue");
        JSONArray items = queue == null ? null : queue.optJSONArray("items");
        int currentIndex = queue == null ? -1 : queue.optInt("currentIndex", -1);
        List<Entry> entries = new ArrayList<>();
        // One entry per queueItemId: the player's playlist refuses a repeated id (it would
        // throw on the main thread at every answer), so a repeat in a snapshot is dropped.
        java.util.Set<String> seen = new java.util.HashSet<>();
        for (int i = 0; items != null && i < items.length(); i++) {
            JSONObject item = items.optJSONObject(i);
            if (item == null) continue;
            String id = item.optString("queueItemId", "");
            if (id.isEmpty() || !seen.add(id)) continue;
            boolean playing = i == currentIndex && currentItem != null;
            // The current item's own fields are the screen's best word on it (its title comes
            // from the play route); a queue entry may still carry a placeholder title.
            JSONObject best = playing ? currentItem : item;
            Entry made = new Entry(id, item.optString("contentId", best.optString("contentId", "")),
                    title(best, item), best.optString("thumbnail", item.optString("thumbnail", "")),
                    seconds(best.opt("duration"), seconds(item.opt("duration"), -1)),
                    first(best, item, "format"), first(best, item, "channel"), first(best, item, "provider"));
            made.backdrop = first(best, item, "backdrop");
            JSONObject pl = best.optJSONObject("playlist") != null ? best.optJSONObject("playlist") : item.optJSONObject("playlist");
            if (pl != null) {
                made.playlistId = pl.optString("id", "");
                made.playlistTitle = pl.optString("title", "");
                made.playlistIndex = pl.optInt("index", 0);
                made.playlistCount = pl.optInt("count", 0);
            }
            made.share(ShareRef.parse(best.optJSONObject("share") != null ? best.optJSONObject("share") : item.optJSONObject("share")));
            entries.add(made);
            if (playing) currentIndex = entries.size() - 1;
        }
        if (currentIndex >= entries.size()) currentIndex = -1;
        // The queue's index may be missing or off while the current item names its entry.
        if (currentIndex < 0 && currentItem != null && !currentItem.optString("queueItemId", "").isEmpty()) {
            String named = currentItem.optString("queueItemId", "");
            for (int i = 0; i < entries.size(); i++) if (entries.get(i).queueItemId.equals(named)) { currentIndex = i; break; }
        }
        // A screen may play an item that is not in its queue (a brief, a direct load).
        if (currentIndex < 0 && currentItem != null) {
            String id = currentItem.optString("queueItemId", "");
            Entry made = new Entry(id.isEmpty() ? "current:" + currentItem.optString("contentId", "") : id,
                    currentItem.optString("contentId", ""), title(currentItem, null),
                    currentItem.optString("thumbnail", ""), seconds(currentItem.opt("duration"), -1),
                    first(currentItem, null, "format"), first(currentItem, null, "channel"), first(currentItem, null, "provider"));
            made.share(ShareRef.parse(currentItem.optJSONObject("share")));
            entries.add(0, made);
            currentIndex = 0;
        }

        JSONObject config = snap.optJSONObject("config");
        int volume = config == null ? -1 : config.optInt("volume", -1);
        ScreenSnapshot parsed = new ScreenSnapshot(reach, snap.optString("state", "idle"), entries, currentIndex,
                Math.max(0, Math.round(snap.optDouble("position", 0) * 1000)),
                config != null && config.optBoolean("shuffle", false),
                config == null ? "off" : config.optString("repeat", "off"),
                volume > 100 ? 100 : volume, newestNote(snap.optJSONObject("controls")),
                newestNoteKind(snap.optJSONObject("controls")), originKind(snap.optJSONObject("meta")), originName(snap.optJSONObject("meta")),
                reply.optString("lastSeenAt", ""));
        // The element's real rate is snapshot.config.playbackRate.
        double rate = config == null ? -1 : config.optDouble("playbackRate", -1);
        JSONObject cur = snap.optJSONObject("currentItem");
        parsed.rateLocked = cur != null && (cur.optBoolean("isLive", false) || cur.optBoolean("embed", false)
                || "embed".equals(cur.optString("format", "")) || "iframe".equals(cur.optString("format", "")));
        parsed.locked = locked(config);
        parsed.stateGiven = !snap.optString("state", "").isEmpty();
        parsed.rate = rate > 0 && !Double.isNaN(rate) && !Double.isInfinite(rate) ? (float) rate : -1f;
        return parsed;
    }

    /** {@code config.locked} as a set of words; absent or not a list of strings: empty. */
    static java.util.Set<String> locked(JSONObject config) {
        JSONArray list = config == null ? null : config.optJSONArray("locked");
        if (list == null) return Collections.emptySet();
        java.util.Set<String> out = new java.util.HashSet<>();
        for (int i = 0; i < list.length(); i++) {
            Object v = list.opt(i);
            if (v instanceof String && !((String) v).isEmpty()) out.add((String) v);
        }
        return out.isEmpty() ? Collections.emptySet() : Collections.unmodifiableSet(out);
    }

    /** The target refuses this control (see {@link #locked}). */
    boolean locks(String control) { return locked.contains(control); }

    boolean online() { return reach == Reach.PLAYING_OR_PAUSED || reach == Reach.IDLE; }

    Entry currentEntry() { return current >= 0 && current < entries.size() ? entries.get(current) : null; }

    /** The line the player shows under the transport when it is not plain playback. */
    String statusLine(String screenName) { return statusLine(screenName, false); }

    /** {@code startedHere}: this phone started the share on the screen (its note then says so). */
    String statusLine(String screenName, boolean startedHere) {
        switch (reach) {
            case OFF: return screenName + " is off";
            case NOT_ON: return screenName + " is not on";
            case UNREACHABLE: return note.isEmpty() ? "Can't reach home" : note;
            case ERROR: return "Home could not answer for " + screenName;
            case IDLE: return "Nothing playing on " + screenName;
            // A note says why playback stopped ("Paused by Phone"); while the screen plays it is history.
            default: {
                // A skip to the next item of a YouTube playlist whose job is not playing yet: the item and its place.
                String skip = playlistStarting();
                if (!skip.isEmpty()) return skip;
                return "playing".equals(state) ? "" : pausedWords(noteLine(startedHere), noteKind, screenName);
            }
        }
    }

    /**
     * "Paused by Phone" is the backend's label for who paused it; on the phone it reads as a place:
     * "Paused from this phone" when this phone did it, "Paused on Office Screen" when anyone else did.
     */
    static String pausedWords(String line, String noteKind, String screenName) {
        if (!"paused".equals(noteKind) || line == null || line.isEmpty()) return line;
        return line.toLowerCase(java.util.Locale.ROOT).contains("phone") ? "Paused from this phone" : "Paused on " + screenName;
    }

    /**
     * "Starting “Three” · 3 of 24" while the screen has moved on to an item of a playlist and is still loading it
     * (its job is being made: no picture yet); "" otherwise.
     */
    String playlistStarting() {
        Entry e = currentEntry();
        if (e == null || e.playlistCount <= 0) return "";
        boolean loading = "loading".equals(state) || "buffering".equals(state) || "stalled".equals(state);
        if (!loading) return "";
        String place = (e.playlistIndex + 1) + " of " + e.playlistCount;
        return e.title.isEmpty() ? "Starting \u00b7 " + place : "Starting \u201c" + e.title + "\u201d \u00b7 " + place;
    }

    static boolean isVideoFormat(String format) {
        return "video".equals(format) || "hls_video".equals(format) || "dash_video".equals(format);
    }

    private static String first(JSONObject best, JSONObject fallback, String key) {
        String v = best == null ? "" : best.optString(key, "");
        if (v.isEmpty() && fallback != null) v = fallback.optString(key, "");
        return v == null || "null".equals(v) ? "" : v;
    }

    private static String originName(JSONObject meta) {
        JSONObject origin = meta == null ? null : meta.optJSONObject("origin");
        String name = origin == null || !"share".equals(origin.optString("kind", "")) ? "" : origin.optString("name", "");
        return name == null || "null".equals(name) ? "" : name.trim();
    }

    /** The note's words on the phone: see {@link #noteWords}. */
    String noteLine(boolean startedHere) { return noteWords(note, noteKind, currentEntry(), startedHere, originName); }

    private static String originKind(JSONObject meta) {
        JSONObject origin = meta == null ? null : meta.optJSONObject("origin");
        return origin == null ? "" : origin.optString("kind", "");
    }

    private static String newestNoteKind(JSONObject controls) {
        JSONArray notes = controls == null ? null : controls.optJSONArray("notes");
        String kind = "", at = "";
        for (int i = 0; notes != null && i < notes.length(); i++) {
            JSONObject n = notes.optJSONObject(i);
            if (n == null) continue;
            String when = n.optString("at", "");
            if (kind.isEmpty() || when.compareTo(at) > 0) { kind = n.optString("kind", ""); at = when; }
        }
        return kind;
    }

    /**
     * What a note says on the phone. "Replaced by Automation" names a routine, not a person: for a shared
     * video it is the share ("Shared from this phone" when this phone started it). Any other note is the
     * backend's own label.
     */
    static String noteWords(String label, String noteKind, Entry current, boolean startedHere) {
        return noteWords(label, noteKind, current, startedHere, "");
    }

    /** {@code sharer}: the name the backend gives for who shared it, when it does. */
    static String noteWords(String label, String noteKind, Entry current, boolean startedHere, String sharer) {
        if ("replaced".equals(noteKind) && current != null && current.shareOf() != null) {
            if (startedHere) return "Shared from this phone";
            return sharer == null || sharer.isEmpty() ? "Shared from a phone" : "Shared from " + sharer + "\u2019s phone";
        }
        return label;
    }

    private static String title(JSONObject best, JSONObject fallback) {
        String t = best.optString("title", "");
        if (t.isEmpty() && fallback != null) t = fallback.optString("title", "");
        return t.isEmpty() ? best.optString("contentId", "") : t;
    }

    private static long seconds(Object value, long otherwise) {
        if (!(value instanceof Number)) return otherwise;
        double s = ((Number) value).doubleValue();
        return s > 0 && !Double.isInfinite(s) ? Math.round(s * 1000) : otherwise;
    }

    private static String newestNote(JSONObject controls) {
        JSONArray notes = controls == null ? null : controls.optJSONArray("notes");
        String newest = "";
        String at = "";
        for (int i = 0; notes != null && i < notes.length(); i++) {
            JSONObject n = notes.optJSONObject(i);
            if (n == null) continue;
            String when = n.optString("at", "");
            if (newest.isEmpty() || when.compareTo(at) > 0) { newest = n.optString("label", ""); at = when; }
        }
        return newest;
    }
}
