package net.kckern.daylight.shellkit;

import android.content.Context;
import android.content.SharedPreferences;
import java.util.ArrayList;
import java.util.Calendar;
import java.util.List;

/** Device-local rules shared by phone setup and the native media session. */
public final class DrivingRadioSettings {
    public static final String MEDIA_ID = "driving-radio";
    public static final String PLAYLIST_PREFS = "daylight_buttons";
    public static final String STAGED = "staged_playlist.";
    public static final String SHUFFLE = "playlist_shuffle.";
    private static final String STAPLE = "drive_staple.";
    private static final String ART = "staged_art.";
    /** When a playlist was last picked, for the "Recent" sort. */
    private static final String ADDED = "staged_at.";
    private static final String PLACED = "playlist_placed_at.";
    /** The one last-played item, kept so the system can offer to resume it. */
    private static final String LAST_ID = "resume.id";
    private static final String LAST_TITLE = "resume.title";
    private static final String LAST_SUBTITLE = "resume.subtitle";
    private static final String LAST_ART = "resume.art";
    private static final String LAST_LONG = "resume.long";
    private static final String LAST_VIDEO = "resume.video";
    private static final String RADIO = "driving_radio.";
    public static final int DEFAULT = 0;
    private final SharedPreferences prefs;

    public DrivingRadioSettings(Context context) {
        prefs = context.getSharedPreferences(PLAYLIST_PREFS, Context.MODE_PRIVATE);
    }

    public static final class Staple {
        public final String id;
        public final String title;
        /** An https thumbnail, or "" when none was captured yet. */
        public final String art;

        Staple(String id, String title, String art) {
            this.id = id;
            this.title = title;
            this.art = art;
        }
    }

    public List<Staple> staged() {
        List<Staple> items = new ArrayList<>();
        prefs.getAll().forEach((key, value) -> {
            if (key.startsWith(STAGED) && value instanceof String) {
                String id = key.substring(STAGED.length());
                items.add(new Staple(id, (String) value, prefs.getString(ART + id, "")));
            }
        });
        items.sort(java.util.Comparator.comparing((Staple item) -> item.title,
                String.CASE_INSENSITIVE_ORDER).thenComparing(item -> item.id));
        return items;
    }

    public boolean isStaple(String id) {
        return isStaged(id) && prefs.getBoolean(STAPLE + id, false);
    }

    public void setStaple(String id, boolean selected) {
        if (isStaged(id)) prefs.edit().putBoolean(STAPLE + id, selected).apply();
    }

    public static boolean affectsDrive(String key) {
        return key == null || key.startsWith(STAPLE) || key.startsWith(STAGED) || key.startsWith(RADIO)
                || key.startsWith(ART);
    }

    /** Remember a playlist's thumbnail for the Drive grid. Only an https address is kept. */
    public void setArt(String id, String url) {
        if (!isStaged(id) || url == null || !url.startsWith("https://") || url.length() > 600) return;
        if (!url.equals(prefs.getString(ART + id, ""))) prefs.edit().putString(ART + id, url).apply();
    }

    public String art(String id) {
        return prefs.getString(ART + id, "");
    }

    public void clearArt(String id) {
        prefs.edit().remove(ART + id).apply();
    }

    public void rememberLast(String id, String title, String subtitle, String art) {
        rememberLast(id, title, subtitle, art, false);
    }

    /** @param longForm a book or a talk: Now playing's Starting frame is a book's from the first draw */
    public void rememberLast(String id, String title, String subtitle, String art, boolean longForm) {
        rememberLast(id, title, subtitle, art, longForm, false);
    }

    public void rememberLast(String id, String title, String subtitle, String art, boolean longForm, boolean video) {
        if (id == null || id.isEmpty()) return;
        // A shared video is ephemeral: it is never what "played last" offers to resume.
        if (EphemeralIds.isShare(id)) return;
        prefs.edit().putString(LAST_ID, id).putString(LAST_TITLE, title == null ? "" : title)
                .putString(LAST_SUBTITLE, subtitle == null ? "" : subtitle)
                .putString(LAST_ART, art == null ? "" : art).putBoolean(LAST_LONG, longForm).putBoolean(LAST_VIDEO, video).apply();
    }

    /** Whether the last item played was long (a book, a talk). */
    /** Whether the last item played was a video (its resume tile shows a video glyph, not a blank). */
    public boolean lastWasVideo() { return prefs.getBoolean(LAST_VIDEO, false); }

    public boolean lastWasLong() { return prefs.getBoolean(LAST_LONG, false); }

    /** {id, title, subtitle, art}, or null when nothing has played. */
    public String[] last() {
        String id = prefs.getString(LAST_ID, "");
        if (id.isEmpty()) return null;
        return new String[]{id, prefs.getString(LAST_TITLE, ""), prefs.getString(LAST_SUBTITLE, ""),
                prefs.getString(LAST_ART, "")};
    }

    /**
     * Keep what the car and the widgets need to draw a playlist with no backend: its title
     * and, when known, its picture. The shuffle default is set only for a new record, so
     * picking a playlist again never undoes a choice made for it.
     */
    public void remember(String id, String title, String art) {
        if (id == null || id.isEmpty() || title == null || title.trim().isEmpty()) return;
        SharedPreferences.Editor edit = prefs.edit().putString(STAGED + id, title)
                .putLong(ADDED + id, System.currentTimeMillis());
        if (!prefs.contains(SHUFFLE + id)) edit.putBoolean(SHUFFLE + id, true);
        edit.apply();
        setArt(id, art);
    }

    public boolean inUse(String id) {
        return PlaylistUse.inUse(prefs.getAll(), id);
    }

    /** Drop the record when nothing uses it any more. Returns true when it was dropped. */
    public boolean forgetIfUnused(String id) {
        if (id == null || id.isEmpty() || !isStaged(id) || inUse(id)) return false;
        prefs.edit().remove(STAGED + id).remove(SHUFFLE + id).remove(ART + id).remove(STAPLE + id).remove(ADDED + id).apply();
        return true;
    }

    /** The last time this playlist was picked or placed on a widget, 0 when never. */
    public long usedAt(String id) {
        return Math.max(prefs.getLong(ADDED + id, 0L), prefs.getLong(PLACED + id, 0L));
    }

    public java.util.Map<String, ?> snapshot() {
        return prefs.getAll();
    }

    /** Adds a playlist to Your playlists (the same as the widget picker's staging). */
    public void stage(String id, String title, boolean shuffle) {
        prefs.edit().putString(STAGED + id, title).putBoolean(SHUFFLE + id, shuffle).apply();
    }

    public boolean isStaged(String id) {
        return !id.isEmpty() && prefs.contains(STAGED + id);
    }

    public String get(int day) {
        String id = prefs.getString(RADIO + day, "");
        return isStaged(id) ? id : "";
    }

    public void set(int day, String playlist) {
        if (playlist.isEmpty() || prefs.contains(STAGED + playlist)) {
            prefs.edit().putString(RADIO + day, playlist).apply();
        }
    }

    public List<String> today() {
        return priority(get(Calendar.getInstance().get(Calendar.DAY_OF_WEEK)), get(DEFAULT));
    }

    public boolean shuffle(String playlist) {
        return prefs.getBoolean(SHUFFLE + playlist, true);
    }

    public static List<String> priority(String today, String fallback) {
        List<String> choices = new ArrayList<>(2);
        if (!today.isEmpty()) choices.add(today);
        if (!fallback.isEmpty() && !fallback.equals(today)) choices.add(fallback);
        return choices;
    }
}
