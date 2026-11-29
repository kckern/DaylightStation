package net.kckern.daylight.cap.mediaservice.shell;

import org.json.JSONObject;

import java.io.IOException;
import java.net.URI;
import java.util.HashMap;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Holds a YouTube playlist item's media request until its job is ready. The queue's media route for an item
 * ("/api/v1/share/playlists/<pl>/items/<i>/media") is read-only and 404s until the item's job exists and is ready, and the
 * player fetches it as soon as the item comes up (or earlier, buffering ahead). This gate sits in front of that request: it asks
 * home to play the item (which creates the item's job and the next one's), polls the job, and lets the request go only when the job is
 * ready (the file) or streaming (a quickstart: the stream address /play answered). While it waits the player is simply loading,
 * so the item frame shows. A rate limit pauses the polling for Retry-After. Only these item addresses pass through it. Pure:
 * the calls and time come in.
 */
final class PlaylistItemGate {
    interface Ops {
        /** The payload's share-item-play answer: {ok, result:"ok"|"refused", url}. */
        String play(String contentId) throws Exception;
        /** The payload's share-status answer for the playlist with the item held. */
        String status(String playlistId, String heldContentId) throws Exception;
    }

    interface Clock { long now(); }
    interface Sleeper { void sleep(long ms) throws InterruptedException; }

    static final long TIMEOUT_MS = 180_000, POLL_MS = 1500, READY_KEPT_MS = 10 * 60_000;
    private static final Pattern PATH = Pattern.compile("^.*/api/v1/share/playlists/(pl-[0-9a-f]{8})/items/([0-9]{1,4})/media$");

    private final Ops ops;
    private final Clock clock;
    private final Sleeper sleeper;
    private final Map<String, Long> readyAt = new HashMap<>();
    private final Map<String, String> readyUrl = new HashMap<>();

    PlaylistItemGate(Ops ops, Clock clock, Sleeper sleeper) {
        this.ops = ops;
        this.clock = clock;
        this.sleeper = sleeper;
    }

    /** Whether {@code uri} is a playlist item's media address (the only ones this gate holds). */
    static boolean isItemMedia(URI uri) { return uri != null && uri.getPath() != null && PATH.matcher(uri.getPath()).matches(); }

    /**
     * The address to open for {@code uri}: the same one when the job is ready, the stream address /play answered when it is
     * streaming; returns only once the job is ready or streaming. Throws when the job failed, is gone, or took too long
     * (the player's own error ladder takes it from there).
     */
    synchronized URI resolve(URI uri) throws IOException {
        if (!isItemMedia(uri)) return uri;
        Matcher m = PATH.matcher(uri.getPath());
        m.matches();
        String playlist = m.group(1), content = "share:" + playlist + ":" + m.group(2);
        long began = clock.now();
        Long ok = readyAt.get(content);
        if (ok != null && began - ok < READY_KEPT_MS) return open(uri, readyUrl.get(content));
        String url = "";
        try {
            JSONObject played = new JSONObject(ops.play(content));
            url = played.optString("url", "");
        } catch (Exception home) {
            // Home may be slow; the polling below still asks.
        }
        while (true) {
            if (clock.now() - began > TIMEOUT_MS) throw new IOException("playlist item not ready");
            JSONObject reply;
            try { reply = new JSONObject(ops.status(playlist, content)); }
            catch (Exception unreachable) { reply = null; }
            long pause = POLL_MS;
            if (reply != null) {
                String result = reply.optString("result", "");
                if ("limited".equals(result)) pause = Math.max(1000, reply.optLong("retryAfterMs", 60_000));
                else if ("gone".equals(result)) throw new IOException("playlist gone");
                else if ("ok".equals(result)) {
                    JSONObject job = reply.optJSONObject("job");
                    String state = job == null ? "" : job.optString("state", "");
                    if ("failed".equals(state)) throw new IOException("playlist item failed");
                    if ("ready".equals(state) || "streaming".equals(state)) {
                        String use = "streaming".equals(state) ? url : "";
                        readyAt.put(content, clock.now());
                        readyUrl.put(content, use);
                        return open(uri, use);
                    }
                }
            }
            try { sleeper.sleep(pause); }
            catch (InterruptedException interrupted) {
                Thread.currentThread().interrupt();
                throw new java.io.InterruptedIOException("waiting for a playlist item");
            }
        }
    }

    private static URI open(URI original, String streamUrl) {
        if (streamUrl == null || streamUrl.isEmpty() || !streamUrl.startsWith("https://")) return original;
        try { return URI.create(streamUrl); } catch (IllegalArgumentException bad) { return original; }
    }
}
