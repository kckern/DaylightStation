package net.kckern.daylight.cap.quickinput;

import net.kckern.daylight.core.Replies;
import net.kckern.daylight.core.backend.Backend;
import net.kckern.daylight.core.backend.Http;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.File;
import java.io.IOException;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.Callable;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.function.LongSupplier;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * The share sheet's two direct calls to the backend (ops share-preview and share-send):
 *
 * <ul>
 * <li>{@link #preview}: what the shared link is (title, channel, thumbnail, length), asked of
 *     {@code GET /api/v1/share/preview?url=}. An older server has no such route: that, a link
 *     nothing handles, a slow answer and any failure are all "no preview". It never throws.
 * <li>{@link #send}: the online fast path. The share goes straight to the destination's route
 *     with the draft's input id, so the backend's once-only ledger holds (a send that was
 *     received but not answered, then queued, comes back as a duplicate with the same job).
 *     A refusal of the share itself (422) is final and is not queued; every other trouble
 *     (no network, a timeout, a bad answer, any other status) is {@code queued}: the caller
 *     puts the draft in the queue, which sends it as it always did.
 * </ul>
 *
 * Nothing here logs or keeps the text, the link or the answer's body.
 */
final class ShareClient {
    /** The server's own limit, as it enforces it: a share older than this is not played. */
    static final long STALE_MS = 10 * 60_000L;
    /**
     * How long a preview may take. A playlist's first read is a flat listing and takes about 3 s cold (3.1 s measured),
     * so a 3 s budget lost every new playlist's card. The sheet shows its own fallback at 3.5 s and a late preview still
     * replaces it until Send (ShareSheetState), so a longer budget costs nothing on screen.
     */
    static final long PREVIEW_MS = 8000;
    static final long SEND_MS = 15_000;
    /** Tells the backend this phone expands YouTube playlists: without it a playlist link plays as the one video (or is refused for the phone). */
    static final String FEATURES_HEADER = "X-Daylight-Share-Features";
    static final String FEATURES = "playlist";

    /** The one place the share request headers come from: every share request (preview, send, a queued send) carries the features. */
    static java.util.Map<String, String> withFeatures(java.util.Map<String, String> headers) {
        headers.put(FEATURES_HEADER, FEATURES);
        return headers;
    }

    private static final Pattern URL = Pattern.compile("https?://[^\\s<>\"'()\\[\\]{}]+", Pattern.CASE_INSENSITIVE);
    private static final Pattern JOB = Pattern.compile("s[0-9a-f]{12}");
    private static final Pattern PLAYLIST = Pattern.compile("pl-[0-9a-f]{8}");
    private static final Pattern WORD = Pattern.compile("[a-z0-9][a-z0-9-]{0,31}");
    /** The video's (or playlist's) own content id, what a screen plays for the share: "youtube:abc", "youtube:list/PL…". */
    private static final Pattern CONTENT = Pattern.compile("[a-z][a-z0-9-]{0,31}:[A-Za-z0-9_./-]{1,260}");
    private static final Pattern STAMPED = Pattern.compile("^([0-9]{13})-.*");
    private static final String TRAILING = ".,;:!?";

    private static final ExecutorService POOL = Executors.newCachedThreadPool(r -> {
        Thread t = new Thread(r, "Daylight-share-call");
        t.setDaemon(true);
        return t;
    });

    private final Backend backend;
    private final Http http;
    private final LongSupplier clock;
    private final File tempDir;
    private final long previewMs, sendMs;

    ShareClient(Backend backend, Http http, LongSupplier clock, File tempDir) {
        this(backend, http, clock, tempDir, PREVIEW_MS, SEND_MS);
    }

    ShareClient(Backend backend, Http http, LongSupplier clock, File tempDir, long previewMs, long sendMs) {
        this.backend = backend;
        this.http = http;
        this.clock = clock;
        this.tempDir = tempDir;
        this.previewMs = previewMs;
        this.sendMs = sendMs;
    }

    /** The first http(s) link in a shared text, without the punctuation that ends a sentence; null when none. */
    static String firstUrl(String text) {
        if (text == null) return null;
        Matcher m = URL.matcher(text);
        if (!m.find()) return null;
        String url = m.group();
        while (!url.isEmpty() && TRAILING.indexOf(url.charAt(url.length() - 1)) >= 0) url = url.substring(0, url.length() - 1);
        return url.length() > 8 ? url : null;
    }

    // ── preview ───────────────────────────────────────────────────────────────

    /** {@code {ok:true, preview:{provider?, title?, channel?, thumbnail?, durationSec?}|null}}. */
    JSONObject preview(String text) {
        JSONObject none = Replies.ok();
        try {
            none.put("preview", JSONObject.NULL);
            String link = firstUrl(text);
            // A link is asked by its address; shared text with no link only says "it's text" (?text=1): the text itself
            // never goes into a URL, and the server answers with where text can go (the Journal). The sheet keeps its
            // own decision from the text as the fallback (ShareDecision).
            boolean plainText = link == null;
            if (plainText && (text == null || text.trim().isEmpty())) return none;
            final String url = backend.url(plainText ? "/api/v1/share/preview?text=1"
                    : "/api/v1/share/preview?url=" + URLEncoder.encode(link, "UTF-8"));
            Http.Reply reply;
            try { reply = within(previewMs, () -> http.get(url, withFeatures(new HashMap<>()))); }
            catch (java.util.concurrent.TimeoutException slow) { return none; }
            if (reply == null || reply.status != 200) return none;
            JSONObject body = IntakeJson.parse(reply.body);
            JSONObject out = new JSONObject();
            copyString(body, out, "provider", 32);
            copyString(body, out, "title", 300);
            copyString(body, out, "channel", 200);
            copyString(body, out, "thumbnail", 600);
            // Where it can go: castable false (a page, a Plex link, a note) names the Journal (destination null: nowhere to save).
            if (body.opt("castable") instanceof Boolean && !body.getBoolean("castable")) {
                out.put("kind", "text").put("castable", false);
                JSONObject dest = body.optJSONObject("destination");
                String id = dest == null ? "" : dest.optString("id", ""), label = dest == null ? "" : dest.optString("label", "");
                if (WORD.matcher(id).matches()) {
                    out.put("destination", new JSONObject().put("id", id).put("label", label.isEmpty() ? id : (label.length() > 40 ? label.substring(0, 40) : label)));
                }
                return Replies.ok().put("preview", out);
            }
            if (plainText) return none;
            // A YouTube playlist (kind playlist: its own count and note) or a video inside one (the video's preview
            // plus its playlist): the sheet says so and offers the whole-playlist switch.
            if ("playlist".equals(body.optString("kind", ""))) {
                out.put("kind", "playlist");
                if (body.opt("count") instanceof Number) out.put("count", ((Number) body.opt("count")).intValue());
                out.put("capped", body.optBoolean("capped", false));
                copyString(body, out, "note", 200);
                copyString(body, out, "failure", 40);
                copyString(body, out, "message", 200);
            }
            JSONObject pl = body.optJSONObject("playlist");
            if (pl != null && pl.opt("count") instanceof Number) {
                JSONObject keep = new JSONObject().put("count", ((Number) pl.opt("count")).intValue()).put("capped", pl.optBoolean("capped", false));
                copyString(pl, keep, "id", 40);
                copyString(pl, keep, "title", 300);
                out.put("playlist", keep);
            }
            Object d = body.opt("durationSec");
            if (d instanceof Number && ((Number) d).doubleValue() > 0) out.put("durationSec", ((Number) d).intValue());
            if (out.length() == 0) return none;
            return Replies.ok().put("preview", out);
        } catch (Exception anything) {
            return none;
        }
    }

    private static void copyString(JSONObject from, JSONObject to, String key, int max) throws JSONException {
        Object v = from.opt(key);
        if (!(v instanceof String)) return;
        String s = ((String) v).trim();
        if (s.isEmpty()) return;
        // The thumbnail is read by an image loader: only a web address.
        if ("thumbnail".equals(key) && !s.regionMatches(true, 0, "https://", 0, 8)) return;
        to.put(key, s.length() > max ? s.substring(0, max) : s);
    }

    // ── send ──────────────────────────────────────────────────────────────────

    /**
     * Sends one share. {@code {ok:true,state:'sent',duplicate,share}}, {@code {ok:true,state:'queued'}}, {@code {ok:true,state:'unclear'}} (the call timed out: it may already be playing),
     * {@code {ok:false,state:'refused',reason:'stale'|'no_video'|'unusable'}} or
     * {@code {ok:false,state:'failed',reason:'phone_unsupported'|'needs_connection'}} (This phone is never queued). Never throws.
     */
    JSONObject send(final Destinations.Destination dest, final String text, final String inputId) {
        JSONObject answer = sendOnce(dest, text, inputId);
        // This phone is never queued: sent later, the server would fetch for a phone with no Now playing
        // attached and the job would sit orphaned. It needs the connection now.
        if (isPhone(dest) && answer != null && answer.optBoolean("ok") && ("queued".equals(answer.optString("state")) || "unclear".equals(answer.optString("state")))) {
            try { return new JSONObject().put("ok", false).put("state", "failed").put("reason", "needs_connection"); }
            catch (JSONException impossible) { return answer; }
        }
        return answer;
    }

    private static boolean isPhone(Destinations.Destination dest) {
        return dest != null && (ShareDestinations.PHONE_ID.equals(dest.id) || (dest.route != null && dest.route.endsWith("/to/phone/text")));
    }

    private JSONObject sendOnce(final Destinations.Destination dest, final String text, final String inputId) {
        try {
            if (dest == null || text == null || text.trim().isEmpty() || inputId == null || !InputInbox.ID.matcher(inputId).matches()) {
                return Replies.err("bad_request");
            }
            if (InputUploader.blocked(backend) != null) return queued();
            Http.Reply reply;
            try { reply = within(sendMs, () -> post(dest, text, inputId)); }
            catch (java.util.concurrent.TimeoutException slow) { return unclear(); }
            if (reply == null) return queued();
            return answer(reply, dest, text, inputId);
        } catch (Exception anything) {
            try { return queued(); } catch (JSONException impossible) { return Replies.err("bad_request"); }
        }
    }

    private Http.Reply post(Destinations.Destination dest, String text, String inputId) throws Exception {
        Backend.SiteUser pair = backend.siteUser();
        String url = pair.origin + Backend.checkedPath(dest.route + "?user=" + URLEncoder.encode(pair.user, "UTF-8").replace("+", "%20"));
        if (!tempDir.isDirectory() && !tempDir.mkdirs() && !tempDir.isDirectory()) throw new IOException("no temporary space");
        File file = Files.createTempFile(tempDir.toPath(), "share-", ".txt").toFile();
        try {
            Files.write(file.toPath(), text.getBytes(StandardCharsets.UTF_8));
            Map<String, String> headers = new HashMap<>();
            headers.put("X-Daylight-Input-Id", inputId);
            withFeatures(headers);
            headers.put("X-Daylight-Recorded-At", String.valueOf(clock.getAsLong()));
            return http.postFile(url, Destinations.Kind.TEXT.contentType(null), file, headers);
        } finally {
            file.delete();
        }
    }

    private JSONObject answer(Http.Reply reply, Destinations.Destination dest, String text, String inputId) throws JSONException {
        if (reply.status == 200) {
            try {
                JSONObject receipt = IntakeJson.parse(reply.body);
                if (Boolean.TRUE.equals(receipt.opt("ok")) && receipt.opt("duplicate") instanceof Boolean && inputId.equals(receipt.opt("inputId"))) {
                    JSONObject out = Replies.ok().put("state", "sent").put("duplicate", receipt.getBoolean("duplicate"));
                    JSONObject sh = receipt.optJSONObject("share");
                    out.put("share", sh != null && "journal".equals(sh.optString("kind", "")) ? new JSONObject().put("kind", "journal") : shareOf(sh));
                    return out;
                }
            } catch (JSONException notAReceipt) {
                // Not the intake's answer: the queue sends it again under the same id.
            }
            return queued();
        }
        String code = errorOf(reply.body);
        // The journal is down or its allowance is used: said at once, not queued.
        boolean journal = dest.route.endsWith("/to/journal/text");
        if (journal && reply.status == 503) {
            return new JSONObject().put("ok", false).put("state", "failed").put("reason", "unavailable");
        }
        // The Journal's daily allowance is used (never queued: a retry before Retry-After would only be refused again).
        if (journal && reply.status == 429) {
            return new JSONObject().put("ok", false).put("state", "failed").put("reason", "daily_limit");
        }
        if (journal && reply.status == 403 && "device_not_allowed".equals(code)) {
            return new JSONObject().put("ok", false).put("state", "failed").put("reason", "device_not_allowed");
        }
        if (reply.status == 422 && "not-castable".equals(failureOf(reply.body))) {
            return new JSONObject().put("ok", false).put("state", "refused").put("reason", "not_castable");
        }
        if (reply.status == 422 && ("unusable_input".equals(code) || "empty_transcription".equals(code))) {
            return refused(reply.body, text, inputId);
        }
        if (reply.status == 404 && dest.route.endsWith("/to/phone/text") && !"unknown_user".equals(code)) {
            // An older server has no route for This phone: nothing to retry later.
            return new JSONObject().put("ok", false).put("state", "failed").put("reason", "phone_unsupported");
        }
        return queued();
    }

    private JSONObject refused(String body, String text, String inputId) throws JSONException {
        String reason;
        String said = null;
        try { said = IntakeJson.parse(body).optString("reason", null); } catch (JSONException ignored) { }
        Matcher stamp = STAMPED.matcher(inputId);
        boolean old = stamp.matches() && clock.getAsLong() - Long.parseLong(stamp.group(1)) > STALE_MS;
        if ("stale".equals(said) || old) reason = "stale";
        else reason = firstUrl(text) == null ? "unusable" : "no_video";
        return new JSONObject().put("ok", false).put("state", "refused").put("reason", reason);
    }

    private static Object shareOf(JSONObject s) throws JSONException {
        if (s == null) return JSONObject.NULL;
        String job = s.optString("jobId", ""), target = s.optString("target", ""), kind = s.optString("kind", "");
        String provider = s.optString("provider", "");
        // A playlist has no single job: its playlist id is what Now playing follows (the shell's ShareAnswers.send).
        if ("playlist".equals(kind)) {
            String pl = s.optString("playlistId", "");
            if (!PLAYLIST.matcher(pl).matches() || !WORD.matcher(target).matches()) return JSONObject.NULL;
            return withContent(new JSONObject().put("kind", "playlist").put("provider", WORD.matcher(provider).matches() ? provider : "")
                    .put("playlistId", pl).put("target", target), s);
        }
        if (!JOB.matcher(job).matches() || !WORD.matcher(target).matches()) return JSONObject.NULL;
        return withContent(new JSONObject().put("kind", WORD.matcher(kind).matches() ? kind : "video")
                .put("provider", WORD.matcher(provider).matches() ? provider : "")
                .put("jobId", job).put("target", target), s);
    }

    /** The share's own content id when the server named one (a legacy "share:" id never: that is the job's). */
    static JSONObject withContent(JSONObject out, JSONObject share) throws JSONException {
        String id = share.optString("canonicalContentId", "");
        if (id.length() <= 300 && !id.startsWith("share:") && CONTENT.matcher(id).matches()) out.put("canonicalContentId", id);
        return out;
    }

    private static String failureOf(String body) {
        try {
            Object e = IntakeJson.parse(body).opt("failure");
            return e instanceof String ? (String) e : null;
        } catch (JSONException notJson) {
            return null;
        }
    }

    private static String errorOf(String body) {
        try {
            Object e = IntakeJson.parse(body).opt("error");
            return e instanceof String ? (String) e : null;
        } catch (JSONException notJson) {
            return null;
        }
    }

    private static JSONObject queued() throws JSONException {
        return Replies.ok().put("state", "queued");
    }

    /** The send did not answer in its budget: it may already be playing, so it is saved but not said to be queued. */
    private static JSONObject unclear() throws JSONException {
        return Replies.ok().put("state", "unclear");
    }

    /** Runs the call on its own thread and gives up at the budget (the call may still finish; its answer is dropped). */
    private static <T> T within(long ms, Callable<T> call) throws Exception {
        Future<T> f = POOL.submit(call);
        try {
            return f.get(ms, TimeUnit.MILLISECONDS);
        } catch (java.util.concurrent.TimeoutException slow) {
            f.cancel(true);
            throw slow;
        } catch (java.util.concurrent.ExecutionException failed) {
            return null;
        } catch (InterruptedException interrupted) {
            f.cancel(true);
            Thread.currentThread().interrupt();
            return null;
        }
    }
}
