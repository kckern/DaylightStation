package net.kckern.daylight.shellkit;

import android.content.Context;
import android.content.SharedPreferences;

/**
 * What a playlist widget aimed at a hub speaker shows on its card, per widget id. Written by
 * media-service's SpeakerStartService (the tap's background start) and RemoteControlService
 * (the speaker stopped), read by the widgets shell when it draws the card. Kept on disk
 * ({@link #PREFS}) because the start outlives a cold widget process; each phase carries the
 * wall-clock time it was set, and an old one settles back to the plain card when drawn
 * ({@link #shown}), so a start whose service died never says "Starting…" for ever.
 *
 * Plain sentences only: the card never shows a code, an id or a status number.
 */
public final class SpeakerWidgetState {
    public static final String PREFS = "daylight.speaker-widget";

    /**
     * READY: the plain card. STARTING: the tap was taken, the speaker has not started yet.
     * PLAYING: the speaker reported playing after this widget's start. BUSY: the speaker
     * already plays something else (nothing was sent). UNCHECKED: the speaker's state could
     * not be read (nothing was sent). REFUSED: home or the speaker said no, with its sentence.
     * TIMEOUT: sent, but the speaker never reported playing in time. GONE: the speaker is no
     * longer in the household's list.
     */
    public enum Phase { READY, STARTING, PLAYING, BUSY, UNCHECKED, REFUSED, TIMEOUT, GONE }

    /** A speaker start takes 15 to 20 s; after this with no "playing" it is a timeout. */
    public static final long START_MS = 60_000;
    /** How long a refusal, a busy speaker or a timeout stays on the card before it settles. */
    public static final long SETTLE_MS = 30_000;
    /** A "playing" nobody has refreshed in this long is not trusted (the remote stops reading after 10 min idle). */
    public static final long PLAYING_MAX_MS = 6 * 60 * 60_000L;
    /** A STARTING whose service died: drawn as a timeout for SETTLE_MS past START_MS. */
    static final long START_GRACE_MS = 5_000;

    public final Phase phase;
    public final String device;
    public final String sentence;
    public final long at;

    public SpeakerWidgetState(Phase phase, String device, String sentence, long at) {
        this.phase = phase == null ? Phase.READY : phase;
        this.device = device == null ? "" : device;
        this.sentence = sentence == null ? "" : sentence.trim();
        this.at = at;
    }

    static final SpeakerWidgetState NONE = new SpeakerWidgetState(Phase.READY, "", "", 0);

    // ── pure rules ───────────────────────────────────────────────────────────

    /**
     * The phase the card shows at {@code now}: a STARTING past START_MS (its service gone) is a
     * TIMEOUT, then READY; a BUSY, UNCHECKED, REFUSED or TIMEOUT settles to READY after
     * SETTLE_MS; a PLAYING after PLAYING_MAX_MS. GONE stays until the next tap checks again.
     */
    public static Phase shown(Phase phase, long at, long now) {
        if (phase == null) return Phase.READY;
        long age = now - at;
        switch (phase) {
            case STARTING:
                if (age < START_MS + START_GRACE_MS) return Phase.STARTING;
                return age < START_MS + START_GRACE_MS + SETTLE_MS ? Phase.TIMEOUT : Phase.READY;
            case PLAYING:
                return age < PLAYING_MAX_MS ? Phase.PLAYING : Phase.READY;
            case BUSY: case UNCHECKED: case REFUSED: case TIMEOUT:
                return age < SETTLE_MS ? phase : Phase.READY;
            default:
                return phase;
        }
    }

    /** When the card next changes on its own (ms from {@code now}), or -1 when it does not. */
    public static long nextChangeIn(Phase phase, long at, long now) {
        if (phase == null) return -1;
        long age = now - at;
        switch (phase) {
            case STARTING:
                if (age < START_MS + START_GRACE_MS) return START_MS + START_GRACE_MS - age;
                return age < START_MS + START_GRACE_MS + SETTLE_MS ? START_MS + START_GRACE_MS + SETTLE_MS - age : -1;
            case BUSY: case UNCHECKED: case REFUSED: case TIMEOUT:
                return age < SETTLE_MS ? SETTLE_MS - age : -1;
            default:
                return -1;
        }
    }

    /**
     * The card's words for a shown phase; "" for the plain card. {@code name}: the speaker's
     * name; {@code sentence}: what home or the speaker said, for a refusal.
     */
    public static String words(Phase shown, String name, String sentence) {
        String n = name == null || name.trim().isEmpty() ? "The speaker" : name.trim();
        String said = sentence == null ? "" : sentence.trim();
        switch (shown) {
            case STARTING: return "Starting…";
            case PLAYING: return "Playing on " + n;
            case BUSY: return n + " is already playing. Tap again to play this there.";
            case UNCHECKED: return "Couldn't check " + n + ". Tap again to play this there.";
            case REFUSED: return said.isEmpty() ? n + " couldn't start it" : said;
            case TIMEOUT: return n + " hasn't started playing";
            case GONE: return n + " isn't available any more. Choose another speaker for this widget.";
            default: return "";
        }
    }

    /**
     * Whether a tap on a card showing {@code shown} plays anyway, without reading the speaker
     * first: the card said the speaker was busy or could not be checked, and the second tap is
     * the person's answer (Now playing's "Play … here" offer, on the card).
     */
    public static boolean tapPlaysAnyway(Phase shown) {
        return shown == Phase.BUSY || shown == Phase.UNCHECKED;
    }

    /** Whether a tap is the same start again while it is still under way (dropped). */
    public static boolean repeatTap(Phase shown) { return shown == Phase.STARTING; }

    // ── storage ──────────────────────────────────────────────────────────────

    static String key(int widgetId, String part) { return "w." + widgetId + "." + part; }

    public static SpeakerWidgetState get(Context context, int widgetId) {
        SharedPreferences p = prefs(context);
        if (p == null) return NONE;
        String phase = p.getString(key(widgetId, "phase"), Phase.READY.name());
        Phase parsed;
        try {
            parsed = Phase.valueOf(phase);
        } catch (IllegalArgumentException unknown) {
            parsed = Phase.READY;
        }
        return new SpeakerWidgetState(parsed, p.getString(key(widgetId, "device"), ""),
                p.getString(key(widgetId, "sentence"), ""), p.getLong(key(widgetId, "at"), 0));
    }

    /** Sets a widget's phase and asks the card to be drawn again. */
    public static void set(Context context, int widgetId, Phase phase, String device, String sentence) {
        SharedPreferences p = prefs(context);
        if (p == null) return;
        p.edit().putString(key(widgetId, "phase"), (phase == null ? Phase.READY : phase).name())
                .putString(key(widgetId, "device"), device == null ? "" : device)
                .putString(key(widgetId, "sentence"), sentence == null ? "" : sentence.trim())
                .putLong(key(widgetId, "at"), System.currentTimeMillis())
                .commit();
        PlaylistWidgetState.redraw(context);
    }

    /** Removes what a deleted widget kept. */
    public static void forget(Context context, int widgetId) {
        SharedPreferences p = prefs(context);
        if (p == null) return;
        p.edit().remove(key(widgetId, "phase")).remove(key(widgetId, "device"))
                .remove(key(widgetId, "sentence")).remove(key(widgetId, "at")).apply();
    }

    /**
     * The phone's remote saw {@code device} not playing: a widget that says it plays there goes
     * back to the plain card. Nothing else changes (a start under way keeps its "Starting…").
     */
    public static void stoppedOn(Context context, String device) {
        SharedPreferences p = prefs(context);
        if (p == null || device == null || device.isEmpty()) return;
        boolean changed = false;
        SharedPreferences.Editor edit = p.edit();
        for (java.util.Map.Entry<String, ?> e : p.getAll().entrySet()) {
            String k = e.getKey();
            if (!k.startsWith("w.") || !k.endsWith(".phase") || !Phase.PLAYING.name().equals(e.getValue())) continue;
            String base = k.substring(0, k.length() - "phase".length());
            if (!device.equals(p.getString(base + "device", ""))) continue;
            edit.putString(k, Phase.READY.name()).putLong(base + "at", System.currentTimeMillis());
            changed = true;
        }
        if (!changed) return;
        edit.apply();
        PlaylistWidgetState.redraw(context);
    }

    private static SharedPreferences prefs(Context context) {
        return context == null ? null : context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }
}
