package net.kckern.daylight.cap.mediaservice.shell;

import net.kckern.daylight.shellkit.SpeakerWidgetState.Phase;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * The rules of a speaker widget's background start (SpeakerStartService), pure so each has a
 * JVM test. The steps are the ones Now playing takes for the same widget tap
 * (NowPlayingActivity.startUnlessBusy then startOnScreen): read the speaker's session
 * (SpeakerBusy), send {@code screen-command load queue} only when it is free, and say the
 * load's own sentence when it is refused. What differs is where the answer is shown: on the
 * widget's card (shell-kit SpeakerWidgetState), never in a window.
 */
final class SpeakerStart {
    /** The tap's intent: its action, and the per-widget data that keeps each widget's PendingIntent its own. */
    static final String ACTION = "net.kckern.daylight.action.SPEAKER_WIDGET";
    static final String DATA_PREFIX = "daylight-widget://speaker/";

    // Extras the widgets shell sets by name (WidgetTarget): checked by SpeakerStartTest.
    static final String EXTRA_WIDGET = "widget";
    static final String EXTRA_DEVICE = "target";
    static final String EXTRA_NAME = "targetName";
    static final String EXTRA_LIST = "starting.id";
    static final String EXTRA_TITLE = "starting.title";
    static final String EXTRA_SHUFFLE = "starting.shuffle";
    static final String EXTRA_ART = "starting.art";

    /** How often the speaker's session is read while it starts. */
    static final long POLL_MS = 2_000;
    /** How long the household list read at a tap may take when the cached list lacks the speaker. */
    static final long LIST_MS = 4_000;

    private SpeakerStart() { }

    /** A registry device id the remote accepts (RemoteControlService's TARGET rule, devices only). */
    static boolean validDevice(String device) {
        return device != null && device.matches("[a-z0-9][a-z0-9-]{0,63}");
    }

    /** The list a widget starts: "c:plex:1" → "plex:1"; null for anything that is not a list. */
    static String listId(String mediaId) {
        String[] load = Starting.screenLoad(mediaId);
        return load != null && "queue".equals(load[0]) ? load[1] : null;
    }

    /**
     * Whether {@code device} is in a screen list ({@code [{id, name, type}]}, the payload's
     * "screens" items). Null when the list cannot be read or is empty: not known, so not "gone".
     */
    static Boolean listed(String screensJson, String device) {
        if (screensJson == null || screensJson.isEmpty()) return null;
        try {
            JSONArray items = new JSONArray(screensJson);
            if (items.length() == 0) return null;
            for (int i = 0; i < items.length(); i++) {
                JSONObject o = items.optJSONObject(i);
                if (o != null && device.equals(o.optString("id", ""))) return true;
            }
            return false;
        } catch (Exception unreadable) {
            return null;
        }
    }

    /** The items of a payload "screens" reply as JSON text, or null when it did not answer with a list. */
    static String items(String reply) {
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
     * What a load that did not take says, as Now playing words it (its startLine): "" when
     * accepted; the backend's own sentence (a hub speaker's refusal says why); else "has not
     * answered yet" or "could not start it".
     */
    static String refusal(JSONObject reply, String name) {
        if (reply == null) return "Can't reach home";
        if (reply.optBoolean("accepted", false)) return "";
        if ("no_answer".equals(reply.optString("code"))) return name + " has not answered yet";
        String said = ScreenPlayer.sentence(reply);
        return said.isEmpty() ? name + " couldn't start it" : said;
    }

    /** The speaker reports playing: a session with a snapshot whose state is "playing". */
    static boolean playing(ScreenSnapshot snap) {
        return snap != null && snap.reach == ScreenSnapshot.Reach.PLAYING_OR_PAUSED && snap.stateGiven
                && "playing".equals(snap.state);
    }

    /** The card's phase for a busy-check decision that sends nothing. */
    static Phase phaseFor(SpeakerBusy.Decision decision) {
        switch (decision) {
            case OFFER_BUSY: return Phase.BUSY;
            case OFFER_UNCHECKED: return Phase.UNCHECKED;
            case UNREACHABLE: return Phase.REFUSED;
            default: return Phase.STARTING;
        }
    }

    /** After a load was accepted: still starting, playing, or out of time ({@code elapsed} since the tap). */
    static Phase afterSend(boolean playing, long elapsedMs) {
        if (playing) return Phase.PLAYING;
        return elapsedMs >= net.kckern.daylight.shellkit.SpeakerWidgetState.START_MS ? Phase.TIMEOUT : Phase.STARTING;
    }
}
