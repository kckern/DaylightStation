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
    /**
     * A "playing" nobody has refreshed in this long is not trusted. The phone's remote refreshes
     * it about once a minute while it reads the speaker playing (stillPlaying); a card for a
     * speaker the remote no longer reads goes plain after this, by an alarm (schedule).
     */
    public static final long PLAYING_MAX_MS = 10 * 60_000L;
    /** How often a playing card's time is refreshed at most (a preference write each time). */
    static final long REFRESH_EVERY_MS = 60_000;
    /** The longest card words; the card is 50 dp wide at its smallest, nine-point type, four lines. */
    public static final int CARD_WORDS_MAX = 32;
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

    /** Whether a playing card set at {@code at} is due its refresh at {@code now} (stillPlaying). */
    static boolean refreshDue(long at, long now) { return now - at >= REFRESH_EVERY_MS; }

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
            case PLAYING:
                return age < PLAYING_MAX_MS ? PLAYING_MAX_MS - age : -1;
            default:
                return -1;
        }
    }

    /**
     * The card's words for a shown phase, short enough for the smallest card (CARD_WORDS_MAX);
     * "" for the plain card. The whole sentence is {@link #spoken}, for the content description.
     * {@code sentence}: a refusal's own words, which never go on the card (a server sentence
     * does not fit); "Can't reach home" is the one kept, being short and the reason.
     */
    public static String words(Phase shown, String sentence) {
        switch (shown) {
            case STARTING: return "Starting\u2026";
            case PLAYING: return "Playing";
            case BUSY: return "Already playing \u00b7 tap to replace";
            case UNCHECKED: return "Couldn't check \u00b7 tap to play";
            case REFUSED: return UNREACHABLE.equals(sentence == null ? "" : sentence.trim()) ? UNREACHABLE : "Couldn't start";
            case TIMEOUT: return "Didn't start";
            case GONE: return "Speaker gone \u00b7 choose another";
            default: return "";
        }
    }

    /** What a refused start says when home did not answer. */
    public static final String UNREACHABLE = "Can't reach home";

    /**
     * The card's state as a whole sentence, for a screen reader (and the log's reading of it):
     * {@code name} the speaker's name, {@code sentence} what home or the speaker said.
     */
    public static String spoken(Phase shown, String name, String sentence) {
        String n = name == null || name.trim().isEmpty() ? "The speaker" : name.trim();
        String said = sentence == null ? "" : sentence.trim();
        switch (shown) {
            case STARTING: return "Starting on " + n;
            case PLAYING: return "Playing on " + n;
            case BUSY: return n + " is already playing something else. Tap again to replace it with this playlist.";
            case UNCHECKED: return "Couldn't check " + n + ". Tap again to play this there.";
            case REFUSED: return said.isEmpty() ? n + " couldn't start it" : said;
            case TIMEOUT: return n + " didn't start playing";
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
        schedule(context, widgetId, phase, System.currentTimeMillis());
    }

    /**
     * A redraw when the card next changes on its own (a "Starting…" whose service died turns
     * into the timeout card at 65 s; a refusal settles; a playing card nobody refreshed goes
     * plain). An inexact, non-waking alarm (RTC with setAndAllowWhileIdle): it never wakes the
     * phone, and while the phone sleeps it fires at the next wake, which is soon enough, as
     * nobody sees the card before then. One per widget: a later one replaces it. Nothing to
     * wait for: any earlier alarm is cancelled.
     */
    static void schedule(Context context, int widgetId, Phase phase, long at) {
        try {
            android.app.AlarmManager alarms = context.getSystemService(android.app.AlarmManager.class);
            if (alarms == null) return;
            android.app.PendingIntent pi = redrawIntent(context, widgetId, android.app.PendingIntent.FLAG_UPDATE_CURRENT);
            long in = nextChangeIn(phase, at, System.currentTimeMillis());
            if (in < 0) { alarms.cancel(pi); return; }
            alarms.setAndAllowWhileIdle(android.app.AlarmManager.RTC, System.currentTimeMillis() + in + 500, pi);
        } catch (RuntimeException refused) {
            android.util.Log.w("Daylight-Widget", "speaker widget redraw not scheduled: " + refused.getClass().getSimpleName());
        }
    }

    private static android.app.PendingIntent redrawIntent(Context context, int widgetId, int flags) {
        android.content.Intent redraw = new android.content.Intent(PlaylistWidgetState.CHANGED,
                android.net.Uri.parse(redrawData(widgetId))).setClassName(context, PlaylistWidgetState.PROVIDER);
        return android.app.PendingIntent.getBroadcast(context, widgetId, redraw, android.app.PendingIntent.FLAG_IMMUTABLE | flags);
    }

    /** The redraw alarm's data: one per widget, so no two widgets' alarms are the same PendingIntent. */
    static String redrawData(int widgetId) { return "daylight-widget://speaker-redraw/" + widgetId; }

    /**
     * The phone's remote reads {@code device} playing: a widget whose card says it plays there
     * keeps saying so (its time is refreshed at most once a minute, with its alarm).
     */
    public static void stillPlaying(Context context, String device) {
        SharedPreferences p = prefs(context);
        if (p == null || device == null || device.isEmpty()) return;
        long now = System.currentTimeMillis();
        for (java.util.Map.Entry<String, ?> e : p.getAll().entrySet()) {
            String k = e.getKey();
            if (!k.startsWith("w.") || !k.endsWith(".phase") || !Phase.PLAYING.name().equals(e.getValue())) continue;
            String base = k.substring(0, k.length() - "phase".length());
            if (!device.equals(p.getString(base + "device", ""))) continue;
            if (!refreshDue(p.getLong(base + "at", 0), now)) continue;
            p.edit().putLong(base + "at", now).apply();
            try {
                int id = Integer.parseInt(base.substring(2, base.length() - 1));
                schedule(context, id, Phase.PLAYING, now);
            } catch (NumberFormatException notAWidget) {
                // Not one of ours.
            }
        }
    }

    /** Removes what a deleted widget kept, and its redraw alarm. */
    public static void forget(Context context, int widgetId) {
        SharedPreferences p = prefs(context);
        if (p == null) return;
        try {
            android.app.PendingIntent pi = redrawIntent(context, widgetId, android.app.PendingIntent.FLAG_NO_CREATE);
            android.app.AlarmManager alarms = context.getSystemService(android.app.AlarmManager.class);
            if (pi != null && alarms != null) { alarms.cancel(pi); pi.cancel(); }
        } catch (RuntimeException ignored) {
            // Nothing scheduled, or no alarm service: nothing to cancel.
        }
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
