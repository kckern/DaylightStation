package net.kckern.daylight.cap.widgets.shell;

import android.content.SharedPreferences;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Where a playlist widget plays: this phone (almost always) or a household hub speaker
 * (a {@code type: speaker} target from the Play on list). Kept per widget beside its
 * assignment ({@code button.<id>.target}, {@code button.<id>.targetName}); absent or
 * {@code local} is this phone, so every widget placed before this existed stays local.
 *
 * A speaker widget's tap starts the playlist on that speaker with no window: media-service's
 * SpeakerStartService (named by string, because this module cannot see that one) does what
 * Now playing does for the same start and says how it went on the card (shell-kit
 * SpeakerWidgetState). A local widget keeps its play service path, unchanged. Pure apart
 * from the preference reads and writes, so a JVM test covers each rule.
 */
final class WidgetTarget {
    static final String LOCAL = "local";
    /** media-service's Now playing, by name: what the media notifications open (for the identity rule below). */
    static final String NOW_PLAYING = "net.kckern.daylight.cap.mediaservice.shell.NowPlayingActivity";
    /** media-service's background start for a speaker widget, by name (this shell depends only on shell-kit). */
    static final String SPEAKER_SERVICE = "net.kckern.daylight.cap.mediaservice.shell.SpeakerStartService";

    // SpeakerStartService's extras (SpeakerStart.EXTRA_*): checked against those constants by
    // media-service's SpeakerStartTest.
    static final String EXTRA_WIDGET = "widget";
    static final String EXTRA_TARGET = "target";
    static final String EXTRA_TARGET_NAME = "targetName";
    static final String EXTRA_SHUFFLE = "starting.shuffle";
    static final String EXTRA_ID = "starting.id";
    static final String EXTRA_TITLE = "starting.title";
    static final String EXTRA_ART = "starting.art";

    /**
     * A speaker widget's tap has its own action and data, one per widget: Intent.filterEquals
     * ignores extras, and the media notifications' PendingIntents set neither (request codes 0
     * and 1), so with these no widget's tap can ever be taken for another widget's or for a
     * notification's. The service reads only the extras; an explicit component needs no
     * intent-filter.
     */
    static final String SPEAKER_ACTION = "net.kckern.daylight.action.SPEAKER_WIDGET";

    static String speakerData(int widgetId) { return "daylight-widget://speaker/" + widgetId; }

    /** What Intent.filterEquals compares for these intents (action, data, component; none sets a type or categories). */
    static String identity(String component, String action, String data) {
        return component + "|" + (action == null ? "" : action) + "|" + (data == null ? "" : data);
    }

    static String speakerIdentity(int widgetId) { return identity(SPEAKER_SERVICE, SPEAKER_ACTION, speakerData(widgetId)); }

    private WidgetTarget() { }

    /**
     * Where the chooser starts: a new placement on this phone; a reconfigured widget on its
     * stored speaker while that speaker is still in the list (else this phone, which is what
     * the chooser then shows). {target, name}.
     */
    static String[] initial(SharedPreferences prefs, int widgetId, boolean reconfiguring, List<Speaker> speakers) {
        if (!reconfiguring) return new String[] { LOCAL, "" };
        String stored = target(prefs, widgetId);
        if (remote(stored) && speakers != null) {
            for (Speaker s : speakers) if (s.id.equals(stored)) return new String[] { stored, s.name };
        }
        return new String[] { LOCAL, "" };
    }

    static String targetKey(int widgetId) { return "button." + widgetId + ".target"; }
    static String nameKey(int widgetId) { return "button." + widgetId + ".targetName"; }

    /** A device id names a speaker; empty, null and "local" are this phone. */
    static boolean remote(String target) {
        return target != null && !target.isEmpty() && !LOCAL.equals(target);
    }

    /** The widget's destination: a device id, or {@link #LOCAL} (also for an assignment made before destinations). */
    static String target(SharedPreferences prefs, int widgetId) {
        String t = prefs == null ? null : prefs.getString(targetKey(widgetId), LOCAL);
        return remote(t) ? t : LOCAL;
    }

    /** The speaker's name as it was when chosen (for drawing); the id when none was kept. */
    static String targetName(SharedPreferences prefs, int widgetId) {
        String target = target(prefs, widgetId);
        if (!remote(target)) return "";
        String n = prefs.getString(nameKey(widgetId), "");
        return n == null || n.trim().isEmpty() ? target : n.trim();
    }

    /** Writes the destination into the same edit as the assignment: a local one removes the keys. */
    static SharedPreferences.Editor put(SharedPreferences.Editor edit, int widgetId, String target, String name) {
        if (!remote(target)) return edit.remove(targetKey(widgetId)).remove(nameKey(widgetId));
        return edit.putString(targetKey(widgetId), target)
                .putString(nameKey(widgetId), name == null || name.trim().isEmpty() ? target : name.trim());
    }

    /** Everything a widget keeps, removed when Android deletes it (onDeleted). */
    static SharedPreferences.Editor forget(SharedPreferences.Editor edit, int widgetId) {
        String action = ButtonFace.storeKey(widgetId);
        return edit.remove(action).remove(action + ".label").remove(targetKey(widgetId)).remove(nameKey(widgetId));
    }

    // ── the chooser's destinations ───────────────────────────────────────────

    /** A speaker the chooser offers. {@code off}: its last session read said it is off or not on. */
    static final class Speaker {
        final String id, name;
        boolean off;

        Speaker(String id, String name) {
            this.id = id;
            this.name = name;
        }
    }

    /**
     * The speakers in the phone home's cached target list ({@code daylight.home} "screens":
     * [{id, name, type}]), in its order. Unreadable: none.
     */
    static List<Speaker> speakers(String screensJson) {
        List<Speaker> out = new ArrayList<>();
        if (screensJson == null || screensJson.isEmpty()) return out;
        try {
            JSONArray items = new JSONArray(screensJson);
            for (int i = 0; i < items.length(); i++) {
                JSONObject o = items.optJSONObject(i);
                if (o == null || !"speaker".equals(o.optString("type", ""))) continue;
                String id = o.optString("id", "");
                if (!remote(id)) continue;
                String name = o.optString("name", "").trim();
                out.add(new Speaker(id, name.isEmpty() ? id : name));
            }
        } catch (Exception unreadable) {
            return Collections.emptyList();
        }
        return out;
    }

    /**
     * The chooser's speakers once the household's list answered: the fresh list replaces the
     * cached one (a renamed speaker takes its new name, a removed one goes, a new one is added),
     * keeping each still-listed speaker's "Off" mark. A fresh list that could not be read leaves
     * the cached one as it was.
     */
    static List<Speaker> refreshed(List<Speaker> cached, String freshJson) {
        if (freshJson == null) return cached == null ? new ArrayList<>() : cached;
        List<Speaker> fresh = speakers(freshJson);
        if (fresh.isEmpty() && !listParses(freshJson)) return cached == null ? new ArrayList<>() : cached;
        if (cached != null) {
            for (Speaker f : fresh) for (Speaker c : cached) if (c.id.equals(f.id)) f.off = c.off;
        }
        return fresh;
    }

    private static boolean listParses(String json) {
        try {
            new JSONArray(json);
            return true;
        } catch (Exception unreadable) {
            return false;
        }
    }

    /** The items of a payload "screens" reply ({ok, items:[…]}) as JSON text; null when it has no list. */
    static String screensItems(String reply) {
        try {
            JSONObject r = new JSONObject(reply);
            if (!r.optBoolean("ok", true)) return null;
            JSONArray items = r.optJSONArray("items");
            return items == null ? null : items.toString();
        } catch (Exception unreadable) {
            return null;
        }
    }

    /**
     * The name a speaker widget is drawn with: the speaker's name in the latest list when it is
     * there (a renamed speaker shows its new name), else the name kept when it was chosen.
     */
    static String currentName(String target, String keptName, List<Speaker> listed) {
        if (listed != null) for (Speaker s : listed) if (s.id.equals(target)) return s.name;
        return keptName == null || keptName.isEmpty() ? target : keptName;
    }

    /**
     * A pick from the destination list, checked against the speakers listed now: a speaker
     * still listed, under its current name; this phone for this phone or a speaker that left
     * the list. {target, name}.
     */
    static String[] pickable(String id, String name, List<Speaker> listed) {
        if (!remote(id)) return new String[] { LOCAL, "" };
        if (listed != null) for (Speaker s : listed) if (s.id.equals(id)) return new String[] { s.id, s.name };
        return new String[] { LOCAL, "" };
    }

    /** The destination chip is there only when the household has a speaker to send to. */
    static boolean chipShown(List<Speaker> speakers) { return speakers != null && !speakers.isEmpty(); }

    /** The chip's words for the chosen destination. */
    static String chipLabel(String targetName) {
        return targetName == null || targetName.isEmpty() ? "On this phone ▾" : "On " + targetName + " ▾";
    }

    /** A speaker whose session read answered off (503) or not on (404) is listed "Off". */
    static boolean offIn(JSONObject sessionReply) {
        if (sessionReply == null || !sessionReply.optBoolean("ok", false)) return false;
        int status = sessionReply.optInt("status", 0);
        return status == 503 || status == 404;
    }

    // ── drawing ──────────────────────────────────────────────────────────────

    /** What a playlist widget shows for its destination. */
    static final class Face {
        final boolean badge;
        final String badgeWord;
        final String description;

        Face(boolean badge, String badgeWord, String description) {
            this.badge = badge;
            this.badgeWord = badgeWord;
            this.description = description;
        }
    }

    /**
     * @param localAction the local widget's spoken action ("Play playlist", "playing. Pause playback")
     */
    static Face face(String target, String targetName, String label, String localAction) {
        if (!remote(target)) return new Face(false, "", label + ", " + localAction);
        String name = targetName == null || targetName.isEmpty() ? target : targetName;
        return new Face(true, firstWord(name), label + ", on " + name + ". Plays there");
    }

    /** What a speaker widget's card shows for its start's phase (shell-kit SpeakerWidgetState). */
    static final class Card {
        enum Mark { PLAY, LOADING, PLAYING, PROBLEM }
        final Mark mark;
        /** The short words over the cover (SpeakerWidgetState.CARD_WORDS_MAX); "" for the plain card. */
        final String words;
        /** What a screen reader says for the whole card. */
        final String description;

        Card(Mark mark, String words, String description) {
            this.mark = mark;
            this.words = words;
            this.description = description;
        }
    }

    static Card card(net.kckern.daylight.shellkit.SpeakerWidgetState.Phase shown, String label, String speakerName,
                     String sentence) {
        net.kckern.daylight.shellkit.SpeakerWidgetState.Phase p =
                shown == null ? net.kckern.daylight.shellkit.SpeakerWidgetState.Phase.READY : shown;
        String name = speakerName == null || speakerName.isEmpty() ? "the speaker" : speakerName;
        String words = net.kckern.daylight.shellkit.SpeakerWidgetState.words(p, sentence);
        String spoken = net.kckern.daylight.shellkit.SpeakerWidgetState.spoken(p, speakerName, sentence);
        Card.Mark mark;
        switch (p) {
            case READY: mark = Card.Mark.PLAY; break;
            case STARTING: mark = Card.Mark.LOADING; break;
            case PLAYING: mark = Card.Mark.PLAYING; break;
            default: mark = Card.Mark.PROBLEM;
        }
        String head = label + ", on " + name;
        // The card shows the short words; a screen reader hears the whole sentence (a refusal's own words too).
        String description = spoken.isEmpty() ? head + ". Plays there" : head + ". " + spoken;
        return new Card(mark, words, description);
    }

    /** "Bedroom Bulb Speaker" → "Bedroom": the badge has room for one word. */
    static String firstWord(String name) {
        String n = name == null ? "" : name.trim();
        if (n.isEmpty()) return "Speaker";
        int space = n.indexOf(' ');
        return space < 0 ? n : n.substring(0, space);
    }

    // ── the tap ──────────────────────────────────────────────────────────────

    /**
     * The extras of a speaker widget's tap: start the list {@code c:<contentId>} on {@code
     * target} for widget {@code widgetId}, shuffled as the playlist is saved. In order, for a
     * test to read.
     */
    static Map<String, Object> startExtras(int widgetId, String target, String targetName, String contentId, String label,
                                           boolean shuffle, String art) {
        Map<String, Object> extras = new LinkedHashMap<>();
        extras.put(EXTRA_WIDGET, widgetId);
        extras.put(EXTRA_TARGET, target);
        extras.put(EXTRA_TARGET_NAME, targetName == null || targetName.isEmpty() ? target : targetName);
        extras.put(EXTRA_SHUFFLE, shuffle);
        extras.put(EXTRA_ID, "c:" + contentId);
        extras.put(EXTRA_TITLE, label == null ? "" : label.trim());
        extras.put(EXTRA_ART, art == null ? "" : art);
        return extras;
    }

    /** For the log line: the destination as a word, never a name. */
    static String kind(String target) { return remote(target) ? "speaker" : LOCAL; }
}
