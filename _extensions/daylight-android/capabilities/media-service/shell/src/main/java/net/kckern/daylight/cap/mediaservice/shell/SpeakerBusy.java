package net.kckern.daylight.cap.mediaservice.shell;

import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.Set;

/**
 * A playlist widget's start on a hub speaker never replaces what the speaker is already
 * doing, and is never sent blind. Now playing reads the speaker's session first (READ_MS)
 * and decides:
 *
 *  - free (an allow-list: idle, ended, stopped, error; or a 204 idle, off or not on answer):
 *    the start is sent;
 *  - anything else (loading, ready, playing, paused, buffering, stalled, a missing or
 *    unknown state): nothing is sent; the speaker's own item shows with "<speaker> is
 *    already playing · Play <list> here";
 *  - the read did not answer in time or failed: nothing is sent; "Couldn't check <speaker> ·
 *    Play <list> there" lets the person decide;
 *  - home unreachable: the usual "Can't reach home", nothing sent.
 *
 * The wording is neutral: the hub's snapshot names a track, not the list it came from, so the
 * same list and another one cannot be told apart. Pure, so each rule has a JVM test.
 */
final class SpeakerBusy {
    /** How long the speaker's session read may take before the start is offered instead. */
    static final long READ_MS = 5_000;
    /** How long an offer stays up (Snack): long enough to read and decide. */
    static final long OFFER_MS = 30_000;
    /** A second tap of the same widget within this long is the same start (Gate). */
    static final long REPEAT_MS = 10_000;

    /** The session states with nothing in hand: a start replaces nothing. Any other state is offered. */
    static final Set<String> FREE = Collections.unmodifiableSet(new HashSet<>(Arrays.asList(
            "idle", "ended", "stopped", "error")));

    enum Decision { SEND, OFFER_BUSY, OFFER_UNCHECKED, UNREACHABLE }

    private SpeakerBusy() { }

    /** @param snap the speaker's session as read, or null when the read timed out or failed */
    static Decision decide(ScreenSnapshot snap) {
        if (snap == null) return Decision.OFFER_UNCHECKED;
        switch (snap.reach) {
            case UNREACHABLE: return Decision.UNREACHABLE;
            case ERROR: return Decision.OFFER_UNCHECKED;
            case PLAYING_OR_PAUSED:
                return snap.stateGiven && FREE.contains(snap.state) ? Decision.SEND : Decision.OFFER_BUSY;
            default: return Decision.SEND;   // idle, off, not on: the load wakes or starts it
        }
    }

    /** The line while the read is out. */
    static String checking(String speakerName) { return "Checking " + speakerName + "…"; }

    static String line(Decision d, String speakerName) {
        return d == Decision.OFFER_BUSY ? speakerName + " is already playing" : "Couldn't check " + speakerName;
    }

    static String action(Decision d, String listTitle) {
        String t = listTitle == null ? "" : listTitle.trim();
        return "Play " + (t.isEmpty() ? "this playlist" : t) + (d == Decision.OFFER_BUSY ? " here" : " there");
    }

    /** Sends nothing when the screen that asked is gone or stopped by the time the read returns. */
    static boolean mayAct(boolean finishing, boolean started, String askedFor, String targetNow) {
        return !finishing && started && askedFor != null && askedFor.equals(targetNow);
    }

    /**
     * One start per widget tap: a second tap of the same list on the same speaker while the
     * first is being checked (REPEAT_MS) or its offer is up (held until done) is not a new
     * start; Now playing brings the offer back to the front instead.
     */
    static final class Gate {
        private String key = "";
        private long at;
        private boolean held;

        boolean admit(String device, String listId, long now) {
            String k = device + "|" + listId;
            if (k.equals(key) && (held || now - at < REPEAT_MS)) return false;
            key = k;
            at = now;
            held = false;
            return true;
        }

        /** The offer is up: the same tap is held until done(), however long it stays. */
        void hold() { held = true; }

        /** The start was sent, or its offer was dismissed or expired: the next tap is a new start. */
        void done() { key = ""; held = false; }
    }
}
