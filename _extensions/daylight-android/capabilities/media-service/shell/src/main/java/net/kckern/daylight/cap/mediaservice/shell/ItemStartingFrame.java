package net.kckern.daylight.cap.mediaservice.shell;

import org.json.JSONObject;

import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * The display-only frame for ONE item of a YouTube playlist that its player (a screen, or this phone) has moved on to
 * but is not playing yet: the item's words ("3 of 24 · Piano lessons"), its job's progress line and bar. It is driven
 * by what the player reports (the item's share: a screen's {@code currentItem.share.playlist} beside the video's own id,
 * or a legacy content id {@code share:pl-<id>:<i>}; whether it plays, its position), and it polls only that item's job
 * through the playlist status op, which picks the item by its index and the video it shows. It never sends a command: no play, no seek, nothing to
 * a screen. It ends when the position advances past {@link #LAND_MS} while playing, and a different item starts a new
 * frame. Pure; the activity feeds it and does the polling.
 */
final class ItemStartingFrame {
    static final long LAND_MS = 1500;
    private static final Pattern ITEM = Pattern.compile("share:(pl-[0-9a-f]{8}):([0-9]{1,4})");

    /** The playlist item content id inside a player's media id ("share:pl-1a2b3c4d:2", also "p:share:pl-1a2b3c4d:2|c:..."), or "". */
    static String contentIdOf(String mediaId) {
        if (mediaId == null) return "";
        Matcher m = Pattern.compile("share:pl-[0-9a-f]{8}:[0-9]{1,4}").matcher(mediaId);
        return m.find() ? m.group() : "";
    }

    private String playlistId = "";
    private int index = -1;
    /** The item (content id) already landed: its frame does not come back when the player pauses and loads again. */
    private String landedItem = "";
    private boolean active;
    private ShareJobState job = ShareJobState.start();
    private long nextAskAt;

    /** Whether a question about the job may go now (not inside a Retry-After pause). */
    boolean mayAsk(long now) { return active && now >= nextAskAt; }

    /**
     * What the player reports now. {@code playing}: it is playing; {@code loading}: it is loading or buffering;
     * {@code positionMs}: its position in the item. Returns whether the frame is showing.
     */
    boolean onPlayer(String contentId, boolean playing, boolean loading, long positionMs) {
        return onPlayer(contentId, null, playing, loading, positionMs);
    }

    /**
     * As above; {@code share} is the share the player's item carries as metadata (a screen's {@code currentItem.share}).
     * A screen plays a shared playlist's items under the videos' own ids, so the item is the share's playlist and index
     * ({@code share.playlist}); an item under a legacy id ("share:pl-<id>:<i>") names them itself.
     */
    boolean onPlayer(String contentId, ShareRef share, boolean playing, boolean loading, long positionMs) {
        ShareRef item = share != null && share.playlist() ? share : null;
        if (item == null) {
            Matcher m = contentId == null ? null : ITEM.matcher(contentId);
            if (m == null || !m.matches()) { active = false; return false; }
            item = ShareRef.of(null, m.group(1), Integer.parseInt(m.group(2)));
            if (item == null) { active = false; return false; }
        }
        String pl = item.playlistId;
        int i = item.index;
        String key = item.key();
        boolean changed = !pl.equals(playlistId) || i != index;
        if (changed) {
            playlistId = pl;
            index = i;
            job = ShareJobState.start();
            // A new item gets its frame unless it is the one that already landed.
            active = !key.equals(landedItem);
        }
        shownId = contentId == null || contentId.startsWith("share:") ? "" : contentId;
        if (active && playing && positionMs >= LAND_MS) {
            active = false;
            landedItem = key;
        } else if (!active && !key.equals(landedItem) && loading && !playing) {
            // Back to loading on an item that has not landed (a retry): the frame returns.
            active = true;
        }
        return active;
    }

    boolean active() { return active; }

    /** The playlist to ask about, "" when no frame is showing. */
    String pollPlaylist() { return active ? playlistId : ""; }

    /** The legacy {@code held} ("pl-<id>:<i>"), for an older payload; the item is followed by {@link #heldIndex} now. */
    String heldContentId() { return active ? playlistId + ":" + index : ""; }

    /** The item's place in its playlist (the screen session's {@code share.playlist.index}), -1 when no frame is showing. */
    int heldIndex() { return active ? index : -1; }

    /** The video's own id the player shows for the item ("youtube:abc"), "" when it shows a legacy id or nothing. */
    String shownContentId() { return active ? shownId : ""; }

    private String shownId = "";

    /** One answer of the playlist status op (the current item's job with its playlist place). */
    void onReply(JSONObject reply, long now) {
        if (!active) return;
        // Rate limited: no asks until Retry-After has passed; the words stay.
        if (reply != null && "limited".equals(reply.optString("result", ""))) {
            nextAskAt = now + Math.max(1000, reply.optLong("retryAfterMs", 60_000));
            return;
        }
        job = job.next(reply, now);
    }

    /** The job's progress for the bar; 0 while there is nothing to show (quickstart, no job yet). */
    float fraction() { return active ? ScreenShareLanding.fraction(job) : 0f; }

    /** The words: the job's line ("Getting the video · 40%", "Starting on Office…"), then the playlist place on a second line. */
    String words(String screenName) {
        if (!active) return "";
        String line = ShareWords.line(job, false, screenName);
        String place = ShareWords.playlistLine(job);
        return place.isEmpty() ? line : line + "\n" + place;
    }

    /** The job read as failed or gone: the words say so plainly (the screen's own error shows too). */
    boolean failed() { return active && job.terminal(); }
}
