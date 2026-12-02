package net.kckern.daylight.cap.mediaservice;

import org.json.JSONObject;

import java.io.IOException;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

class FakeMediaApi implements MediaApi {
    final Map<String, String> responses = new HashMap<>();
    final List<String> calls = Collections.synchronizedList(new ArrayList<String>());
    final List<JSONObject> logged = Collections.synchronizedList(new ArrayList<JSONObject>());
    volatile boolean down;
    volatile int logStatus = 200;

    private JSONObject answer(String route, String call) throws Exception {
        calls.add(call);
        if (down) throw new IOException("no route to host");
        String body = responses.get(call);
        if (body == null) throw new Refused(route, 404);
        return new JSONObject(body);
    }

    @Override public JSONObject rootList() throws Exception { return answer("list", "rootList"); }
    @Override public JSONObject list(String contentId, int take, int skip) throws Exception { return answer("list", "list " + contentId + " " + take + " " + skip); }
    @Override public JSONObject listExpanded(String contentId, int take, int skip) throws Exception {
        return answer("list", "listExpanded " + contentId + " " + take + " " + skip);
    }
    @Override public JSONObject libraries() throws Exception { return answer("libraries", "libraries"); }
    @Override public JSONObject recent(int limit) throws Exception { return answer("recent", "recent " + limit); }
    @Override public JSONObject audioSources() throws Exception { return answer("audio list sources", "audioSources"); }
    @Override public JSONObject audioLists(String source, int cursor) throws Exception {
        return answer("audio list catalog", "audioLists " + source + " " + cursor);
    }
    @Override public JSONObject queue(String contentId) throws Exception { return answer("queue", "queue " + contentId); }
    /** The shuffle flag of each unfiltered queue asked, in order. */
    boolean interruptUnfiltered;
    final List<Boolean> unfilteredShuffles = new java.util.ArrayList<>();
    @Override public JSONObject queueUnfiltered(String contentId, boolean shuffle) throws Exception {
        unfilteredShuffles.add(shuffle);
        if (interruptUnfiltered) throw new InterruptedException("test");
        return answer("queue", "queueUnfiltered " + contentId);
    }
    @Override public JSONObject play(String contentId, boolean resume) throws Exception {
        return answer("play", "play " + contentId + (resume ? "" : "?resume=false"));
    }
    @Override public JSONObject levels(String contentId, int samples) throws Exception {
        String call = "levels " + contentId + " " + samples;
        if ("none".equals(responses.get(call))) { calls.add(call); return null; }
        return answer("levels", call);
    }
    @Override public JSONObject lyrics(String contentId) throws Exception {
        String call = "lyrics " + contentId;
        if ("none".equals(responses.get(call))) { calls.add(call); return null; }
        return answer("lyrics", call);
    }
    @Override public JSONObject chapters(String contentId) throws Exception {
        String call = "chapters " + contentId;
        if ("none".equals(responses.get(call))) { calls.add(call); return null; }
        return answer("chapters", call);
    }
    /** GET info: answered when a response is set for "info <id>", none otherwise (as before). */
    @Override public JSONObject info(String contentId) throws Exception {
        String call = "info " + contentId;
        if (!responses.containsKey(call)) return null;
        return answer("info", call);
    }
    /** The last Save as playlist body. */
    volatile JSONObject savedPlaylist;
    @Override public JSONObject savePlaylist(String title, org.json.JSONArray items) throws Exception {
        if (down) throw new IOException("no route to host");
        savedPlaylist = new JSONObject().put("title", title).put("items", items);
        return new JSONObject().put("ok", true).put("id", "menu:queue").put("title", title).put("count", items.length());
    }
    /** Plex's half of a search fails as unreachable while the rest of home answers. */
    volatile boolean plexDown;
    @Override public JSONObject search(String text, int take) throws Exception {
        if (plexDown) { calls.add("search " + text + " " + take); throw new IOException("plex unreachable"); }
        return answer("search", "search " + text + " " + take);
    }
    @Override public JSONObject audioLibraries() throws Exception { return answer("audio libraries", "audioLibraries"); }
    final List<String> hides = Collections.synchronizedList(new ArrayList<String>());
    volatile int hideStatus = 200;
    @Override public void hideContinue(String contentId, boolean hidden) throws Exception {
        calls.add("hide " + contentId + " " + hidden);
        if (down) throw new IOException("no route to host");
        if (hideStatus != 200) throw new Refused("continue hide", hideStatus);
        hides.add((hidden ? "+" : "-") + contentId);
    }
    volatile String checkAnswer = "{\"state\":\"readable\"}";
    final List<String> checked = Collections.synchronizedList(new ArrayList<String>());
    @Override public JSONObject mediaSourceCheck(String contentId) throws Exception {
        if (down) throw new IOException("no route to host");
        checked.add(contentId);
        return new JSONObject(checkAnswer);
    }
    final List<String> stopped = Collections.synchronizedList(new ArrayList<String>());
    @Override public void stopPlexSession(String uuid) throws Exception {
        if (down) throw new IOException("no route to host");
        stopped.add(uuid);
    }
    volatile int carryStatus;
    /** Run while a carry-on answer is being fetched (a hide that lands mid-read). */
    volatile Runnable duringCarryOn;
    @Override public JSONObject carryOn(int limit) throws Exception {
        Runnable during = duringCarryOn;
        if (during != null) during.run();
        if (carryStatus > 0) { calls.add("carryOn " + limit); throw new Refused("carry-on", carryStatus); }
        return answer("carry-on", "carryOn " + limit);
    }
    volatile int continueStatus;
    volatile boolean continueBoom;
    @Override public JSONObject continueListening(int limit) throws Exception {
        if (continueBoom) throw new IllegalStateException("a bug, not a network");
        if (continueStatus > 0) throw new Refused("continue", continueStatus);
        return answer("continue", "continue " + limit);
    }
    @Override public JSONObject continueReview() throws Exception { return answer("continue review", "continueReview"); }
    final List<String> decisions = Collections.synchronizedList(new ArrayList<String>());
    @Override public JSONObject decideContinueReview(String contentId, boolean all, String decision) throws Exception {
        if (down) throw new IOException("no route to host");
        decisions.add((all ? "*" : contentId) + "=" + decision);
        return new JSONObject().put("decided", new org.json.JSONArray().put(all ? "plex:600" : contentId)).put("decision", decision);
    }
    final List<String> marked = Collections.synchronizedList(new ArrayList<String>());
    @Override public void markWatched(String contentId, boolean watched) throws Exception {
        if (down) throw new IOException("no route to host");
        marked.add(contentId + "=" + watched);
    }
    /** What play/log answers (e.g. {response:{stale:true, seconds:900}}). */
    JSONObject logAnswer = new JSONObject();
    @Override public JSONObject log(JSONObject body) throws Exception {
        if (down) throw new IOException("no route to host");
        if (logStatus != 200) throw new Refused("play/log", logStatus);
        logged.add(body);
        return logAnswer;
    }

    /** What the share status and retry routes answer: a status code and a body (text, so a non-JSON page can be tried). */
    volatile int shareStatusCode = 200;
    volatile String shareStatusBody = "{}";
    volatile int shareRetryCode = 200;
    volatile String shareRetryBody = "{}";
    final List<String> shareRetries = Collections.synchronizedList(new ArrayList<String>());
    volatile long shareRetryAfterMs;
    volatile int sharePlaylistCode = 200;
    volatile String sharePlaylistBody = "{}";
    @Override public ShareReply sharePlaylist(String playlistId) throws Exception {
        calls.add("sharePlaylist " + playlistId);
        if (down) throw new IOException("no route to host");
        return new ShareReply(sharePlaylistCode, sharePlaylistBody, shareRetryAfterMs);
    }
    @Override public ShareReply shareStatus(String jobId) throws Exception {
        calls.add("shareStatus " + jobId);
        if (down) throw new IOException("no route to host");
        return new ShareReply(shareStatusCode, shareStatusBody, shareRetryAfterMs);
    }
    @Override public ShareReply shareRetry(String jobId, String target) throws Exception {
        shareRetries.add(jobId + " " + target);
        if (down) throw new IOException("no route to host");
        return new ShareReply(shareRetryCode, shareRetryBody);
    }

    // ── text (readalong B3) ──
    /** How long a call waits before answering, by its call string ("search-text x"). */
    final Map<String, Long> delayMs = new java.util.concurrent.ConcurrentHashMap<>();
    /** Ids whose text route answers like a home older than the route. */
    final java.util.Set<String> routeMissing = java.util.Collections.synchronizedSet(new java.util.HashSet<String>());
    /** A status the text route refuses with, by id (502: home failed on that one). */
    final Map<String, Integer> textStatus = new java.util.concurrent.ConcurrentHashMap<>();
    /** The ETag the text route sends, by id (none when absent). */
    final Map<String, String> textEtags = new java.util.concurrent.ConcurrentHashMap<>();
    /** The If-None-Match each text call carried, in order ("" for none). */
    final List<String> textIfNoneMatch = Collections.synchronizedList(new ArrayList<String>());
    /** What the anchor route answers: 200 (the response for "text-anchor <id>", or {timing:{}}), 409, 5xx. */
    volatile int anchorStatus = 200;
    volatile String anchorWhy = "order";
    /** Thrown by the anchor route when set (a send that never went out, or a timeout after sending). */
    volatile IOException anchorThrows;
    /** The threads the text searches ran on, and the most that ran at once. */
    final List<String> textSearchThreads = Collections.synchronizedList(new ArrayList<String>());
    private final java.util.concurrent.atomic.AtomicInteger textSearchesRunning = new java.util.concurrent.atomic.AtomicInteger();
    final java.util.concurrent.atomic.AtomicInteger textSearchesAtOnce = new java.util.concurrent.atomic.AtomicInteger();
    final List<JSONObject> anchorBodies = Collections.synchronizedList(new ArrayList<JSONObject>());

    private void delay(String call) throws InterruptedException {
        Long ms = delayMs.get(call);
        if (ms != null && ms > 0) Thread.sleep(ms);
    }

    @Override public TextReply text(String contentId, String etag) throws Exception {
        String call = "text " + contentId;
        calls.add(call);
        textIfNoneMatch.add(etag == null ? "" : etag);
        delay(call);
        if (down) throw new IOException("no route to host");
        if (routeMissing.contains(contentId)) throw new Refused("text", 404, true, "");
        Integer status = textStatus.get(contentId);
        if (status != null) throw new Refused("text", status);
        String body = responses.get(call);
        if ("none".equals(body)) return null;
        if (body == null) throw new Refused("text", 404, false, "");
        String tag = textEtags.get(contentId);
        if (tag != null && tag.equals(etag)) return new TextReply(null, tag, true);
        return new TextReply(new JSONObject(body), tag, false);
    }

    @Override public JSONObject textAnchor(String contentId, JSONObject body) throws Exception {
        String call = "text-anchor " + contentId;
        calls.add(call);
        if (down) throw new IOException("no route to host");
        if (anchorThrows != null) throw anchorThrows;
        if (anchorStatus == 409) throw new Refused("text-anchor", 409, false, anchorWhy);
        if (anchorStatus != 200) throw new Refused("text-anchor", anchorStatus);
        anchorBodies.add(body);
        String answer = responses.get(call);
        return new JSONObject(answer == null ? "{\"timing\":{\"source\":\"anchored\"}}" : answer);
    }

    @Override public JSONObject textBrowse(String path) throws Exception { return answer("text-browse", "text-browse " + path); }

    @Override public JSONObject textCollections() throws Exception { return answer("text-collections", "text-collections"); }

    /** The text sources' search: the response for "search-text <text>", or no items when none is set. */
    @Override public JSONObject searchText(String text, int take) throws Exception {
        String call = "search-text " + text;
        calls.add(call);
        textSearchThreads.add(Thread.currentThread().getName());
        int running = textSearchesRunning.incrementAndGet();
        textSearchesAtOnce.accumulateAndGet(running, Math::max);
        try { delay(call); } finally { textSearchesRunning.decrementAndGet(); }
        if (down) throw new IOException("no route to host");
        String body = responses.get(call);
        return new JSONObject(body == null ? "{\"items\":[]}" : body);
    }
}
