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
    /** How long the household list read at a tap may take before the cached list is used instead. */
    static final long LIST_MS = 2_000;
    /** After "playing": how long the starting notice waits for the remote's own notification to take the foreground. */
    static final long HANDOFF_MS = 15_000;
    /** While the starting notice stands in for a refused remote notification: how often the speaker is read. */
    static final long STANDIN_POLL_MS = 10_000;
    /** Reads in a row that find the speaker stopped before the stand-in notice goes. */
    static final int STANDIN_MISSES = 2;
    /** Reads in a row that get no answer (home unreachable) before the stand-in notice goes. */
    static final int STANDIN_UNANSWERED = 3;

    /**
     * The stand-in notice's reads of the speaker (main thread). A read that finds it stopped
     * (SpeakerStart.stopped) counts towards STANDIN_MISSES; playing, paused or loading resets
     * that; a read with no answer counts towards STANDIN_UNANSWERED, so the notice never stays
     * up for ever while home cannot be reached. Paused (with a Play button) or any other state that
     * is not playing is kept up to PAUSED_MAX_MS, then the notice goes.
     */
    static final class StandIn {
        /** A speaker paused this long has been left: the notice goes, as the remote rests after ten idle minutes. */
        static final long PAUSED_MAX_MS = 10 * 60_000L;
        enum Step { KEEP, END_STOPPED, END_UNANSWERED, END_PAUSED }
        int stopped, unanswered;
        boolean paused;
        private long pausedSince = -1;

        Step read(ScreenSnapshot snap, long now) {
            if (snap == null || snap.failed()) {
                unanswered++;
                return unanswered >= STANDIN_UNANSWERED ? Step.END_UNANSWERED : Step.KEEP;
            }
            unanswered = 0;
            if (SpeakerStart.stopped(snap)) {
                stopped++;
                return stopped >= STANDIN_MISSES ? Step.END_STOPPED : Step.KEEP;
            }
            stopped = 0;
            paused = snap.reach == ScreenSnapshot.Reach.PLAYING_OR_PAUSED && "paused".equals(snap.state);
            // Only playing keeps the notice without limit: paused, and any other answered state
            // (loading, buffering, stalled, none) a hub could stay stuck in, runs the same clock.
            boolean playing = snap.reach == ScreenSnapshot.Reach.PLAYING_OR_PAUSED && "playing".equals(snap.state);
            if (playing) { pausedSince = -1; return Step.KEEP; }
            if (pausedSince < 0) pausedSince = now;
            return now - pausedSince >= PAUSED_MAX_MS ? Step.END_PAUSED : Step.KEEP;
        }
    }

    /** What the foreground notice shows: the newest start's text first, then the hold's, then nothing (it goes). */
    enum Notice { NEWEST_START, STAND_IN, HOLD_STARTING, NONE }

    static Notice noticeFor(boolean anyStart, boolean hold, boolean standingIn) {
        if (anyStart) return Notice.NEWEST_START;
        if (hold) return standingIn ? Notice.STAND_IN : Notice.HOLD_STARTING;
        return Notice.NONE;
    }

    /** The service may stop only with no start under way and no hold up. */
    static boolean mayStop(int starts, boolean hold) { return starts == 0 && !hold; }

    /** The stand-in notice's button: none until the remote is connected, then Pause, or Play while paused. */
    enum Button { NONE, PAUSE, PLAY }

    static Button button(boolean connected, boolean paused) {
        if (!connected) return Button.NONE;
        return paused ? Button.PLAY : Button.PAUSE;
    }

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

    /**
     * Whether the speaker has left the household's list, from the freshest list there is: the
     * payload's list when it answered (LIST_MS), else the cached one. Neither readable: not
     * known, so not gone (the start goes on and says what home says).
     */
    static boolean gone(String freshJson, String cachedJson, String device) {
        Boolean fresh = listed(freshJson, device);
        if (fresh != null) return !fresh;
        return Boolean.FALSE.equals(listed(cachedJson, device));
    }

    /**
     * A real read says the speaker stopped: idle (204), off (503), not on (404), or a snapshot
     * whose state is idle, ended, stopped or error. Never a failed read, a paused speaker, or a
     * snapshot with no state (those keep a playing card as it is).
     */
    static boolean stopped(ScreenSnapshot snap) {
        if (snap == null || snap.failed()) return false;
        switch (snap.reach) {
            case IDLE: case OFF: case NOT_ON: return true;
            case PLAYING_OR_PAUSED: return snap.stateGiven && SpeakerBusy.FREE.contains(snap.state);
            default: return false;
        }
    }

    /**
     * A tap on a card that already says this widget's list plays on the speaker: the speaker
     * still has something in hand (a busy answer) is this list playing, and nothing is sent or
     * replaced; the card keeps "Playing". A free speaker gets the start as usual.
     */
    static boolean alreadyPlayingOwn(boolean cardSaidPlaying, SpeakerBusy.Decision decision) {
        return cardSaidPlaying && decision == SpeakerBusy.Decision.OFFER_BUSY;
    }

    /** What the starting notice does while it waits for the remote to take over after "playing". */
    enum Handoff { WAIT, DONE, FAILED_REFUSED, FAILED_TIMEOUT }

    /**
     * @param remoteForeground the remote holds the foreground (its notification is up)
     * @param refusedAt when Android last refused the remote's foreground start (elapsedRealtime, 0 never)
     * @param since when the wait began (elapsedRealtime)
     */
    static Handoff handoff(boolean remoteForeground, long refusedAt, long since, long now) {
        if (remoteForeground) return Handoff.DONE;
        if (refusedAt > 0 && refusedAt >= since) return Handoff.FAILED_REFUSED;
        return now - since >= HANDOFF_MS ? Handoff.FAILED_TIMEOUT : Handoff.WAIT;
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
