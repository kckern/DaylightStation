package net.kckern.daylight.cap.quickinput;

import net.kckern.daylight.cap.quickinput.ShareDestinations.Cache;
import net.kckern.daylight.cap.quickinput.ShareDestinations.Dest;
import net.kckern.daylight.cap.quickinput.ShareDestinations.Result;
import net.kckern.daylight.cap.quickinput.ShareDestinations.Screen;
import net.kckern.daylight.cap.quickinput.ShareDestinations.Target;
import net.kckern.daylight.core.backend.Http;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.Callable;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.function.Function;
import java.util.function.LongSupplier;
import java.util.function.Supplier;

/**
 * Fetches what {@link ShareDestinations} merges: the backend's share targets, the media
 * service's screens (its payload port, in process) and each target's session (the same
 * on or off answer the Play on sheet uses), and keeps the offline cache and the last
 * destination in one small state file. Never throws: anything unreachable is an input the
 * merge already has a rule for.
 *
 * Quick-input does not depend on the media service being installed: with no media port
 * attached the list is the backend's targets, all available.
 */
final class ShareDirectory {
    /** The media service's payload op names (MediaServiceCapability). */
    private static final String SCREENS = "screens", SESSION = "screen-session";
    /** The whole live check; a screen that has not answered by then is taken as available. */
    static final long CHECK_MS = 3000;
    /** The targets request's budget: past it the cache (or the fallback) is used, never a stop. */
    static final long TARGETS_MS = 3000;
    /** The longest load() can take (the targets, then the live check), for the shell's wait to be set above. */
    static final long WORST_CASE_MS = TARGETS_MS + CHECK_MS + 2500;

    /** One call to the media service's port: a request JSON in, an answer JSON out. */
    interface Media { String call(String request) throws Exception; }

    private final Http http;
    private final Function<String, String> url;
    private final Media media;
    private final File stateFile;
    private final LongSupplier clock;
    private final Supplier<Dest> fallback;
    private final Object lock = new Object();
    private final long targetsMs;

    ShareDirectory(Http http, Function<String, String> url, Media media, File stateFile, LongSupplier clock, Supplier<Dest> fallback) {
        this(http, url, media, stateFile, clock, fallback, TARGETS_MS);
    }

    ShareDirectory(Http http, Function<String, String> url, Media media, File stateFile, LongSupplier clock, Supplier<Dest> fallback,
                   long targetsMs) {
        this.targetsMs = targetsMs;
        this.http = http;
        this.url = url;
        this.media = media;
        this.stateFile = stateFile;
        this.clock = clock;
        this.fallback = fallback;
    }

    /** The destinations now. A reachable backend refreshes the offline cache. */
    Result load() {
        long now = clock.getAsLong();
        JSONObject saved = read();
        Cache cache = saved.optJSONObject("cache") == null ? null : Cache.fromJson(saved.optJSONObject("cache").toString());
        String last = saved.optString("last", null);
        List<Target> targets = null;
        String defaultTarget = null;
        boolean phoneOffered = false;
        try {
            final String targetsUrl = url.apply("/api/v1/share/targets");
            Http.Reply r = within(targetsMs, () -> http.get(targetsUrl));
            if (r != null && r.ok()) {
                JSONObject body = new JSONObject(r.body);
                JSONArray list = body.getJSONArray("targets");
                targets = new ArrayList<>();
                for (int i = 0; i < list.length(); i++) {
                    JSONObject t = list.optJSONObject(i);
                    if (t != null) targets.add(new Target(t.optString("id"), t.optString("label")));
                }
                defaultTarget = body.optString("defaultTarget", "");
                // The server says whether it can play on a phone (older ones say nothing, and refuse after the tap).
                phoneOffered = body.optBoolean("phone", false);
            }
        } catch (Exception offline) {
            targets = null;
        }
        List<Screen> live = targets == null ? null : liveScreens(targets);
        Result result = ShareDestinations.merge(targets, defaultTarget, live, cache, last, now, fallback.get(), phoneOffered);
        if (targets != null) saveCache(result.toCache(now));
        return result;
    }

    private static final ExecutorService ASKS = Executors.newCachedThreadPool(r -> {
        Thread t = new Thread(r, "Daylight-share-targets");
        t.setDaemon(true);
        return t;
    });

    /** The call's answer, or null when it has not come in {@code ms} (the call is let go, never waited for). */
    private static Http.Reply within(long ms, Callable<Http.Reply> call) throws Exception {
        Future<Http.Reply> f = ASKS.submit(call);
        try {
            return f.get(Math.max(1, ms), TimeUnit.MILLISECONDS);
        } catch (TimeoutException slow) {
            f.cancel(true);
            return null;
        } catch (ExecutionException failed) {
            if (failed.getCause() instanceof Exception) throw (Exception) failed.getCause();
            throw failed;
        }
    }

    /** Keeps the destination a share was last sent to (This phone or a "share-…" id). */
    void remember(String id) {
        if (id == null || !(ShareDestinations.PHONE_ID.equals(id) || Destinations.ID.matcher(id).matches())) return;
        synchronized (lock) {
            JSONObject saved = read();
            try { store(id, saved.optJSONObject("cache")); } catch (Exception ignored) { }
        }
    }

    // ── live screens ──────────────────────────────────────────────────────────

    /**
     * The media service's live screens with each target's on or off; null when the list cannot
     * be had. The whole check is bounded by CHECK_MS: a screen that has not answered is taken as
     * available, a list that has not come is no list.
     */
    private List<Screen> liveScreens(final List<Target> targets) {
        long deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(CHECK_MS);
        ExecutorService pool = Executors.newCachedThreadPool(r -> {
            Thread t = new Thread(r, "Daylight-share-screens");
            t.setDaemon(true);
            return t;
        });
        try {
            Future<List<Screen>> listed = pool.submit(() -> {
                JSONObject answer = new JSONObject(media.call(new JSONObject().put("op", SCREENS).toString()));
                if (!answer.optBoolean("ok")) return null;
                List<Screen> found = new ArrayList<>();
                JSONArray items = answer.optJSONArray("items");
                for (int i = 0; items != null && i < items.length(); i++) {
                    JSONObject s = items.optJSONObject(i);
                    if (s != null) found.add(new Screen(s.optString("id"), s.optString("name"), s.optString("type"), false));
                }
                return found;
            });
            List<Screen> screens;
            try {
                screens = listed.get(Math.max(1, remainingMs(deadline)), TimeUnit.MILLISECONDS);
            } catch (ExecutionException | TimeoutException unavailable) {
                return null;
            }
            if (screens == null) return null;
            // Only the targets are checked: a live screen with no share route is never offered.
            List<Callable<Screen>> checks = new ArrayList<>();
            for (final Screen s : screens) {
                boolean target = false;
                for (Target t : targets) if (t.id.equals(s.id)) target = true;
                if (target) checks.add(() -> new Screen(s.id, s.name, s.type, off(s.id)));
            }
            List<Screen> out = new ArrayList<>(screens);
            for (Future<Screen> f : pool.invokeAll(checks, Math.max(1, remainingMs(deadline)), TimeUnit.MILLISECONDS)) {
                if (f.isCancelled()) continue;
                try {
                    Screen checked = f.get();
                    for (int i = 0; i < out.size(); i++) if (out.get(i).id.equals(checked.id)) out.set(i, checked);
                } catch (ExecutionException failed) { /* taken as available */ }
            }
            return out;
        } catch (InterruptedException stop) {
            Thread.currentThread().interrupt();
            return null;
        } finally {
            pool.shutdownNow();
        }
    }

    private static long remainingMs(long deadlineNanos) {
        return TimeUnit.NANOSECONDS.toMillis(deadlineNanos - System.nanoTime());
    }

    /** Whether a screen's session says it is off (503) or not on (404): the same reading as the Play on sheet. */
    private boolean off(String id) throws Exception {
        JSONObject answer = new JSONObject(media.call(new JSONObject().put("op", SESSION).put("device", id).toString()));
        if (!answer.optBoolean("ok")) return false;
        int status = answer.optInt("status", 0);
        return status == 503 || status == 404;
    }

    // ── state ─────────────────────────────────────────────────────────────────

    private JSONObject read() {
        synchronized (lock) {
            try {
                if (stateFile == null || !stateFile.isFile()) return new JSONObject();
                return new JSONObject(new String(Files.readAllBytes(stateFile.toPath()), StandardCharsets.UTF_8));
            } catch (Exception unreadable) {
                return new JSONObject();
            }
        }
    }

    /** Replaces the cache and keeps whatever destination was remembered meanwhile. */
    private void saveCache(Cache cache) {
        synchronized (lock) {
            try { store(read().optString("last", null), cache.toJson()); } catch (Exception ignored) { }
        }
    }

    private void store(String last, JSONObject cache) throws Exception {
        if (stateFile == null) return;
        JSONObject out = new JSONObject();
        if (last != null && !last.isEmpty()) out.put("last", last);
        if (cache != null) out.put("cache", cache);
        File dir = stateFile.getParentFile();
        if (dir != null) dir.mkdirs();
        File tmp = new File(stateFile.getPath() + ".tmp");
        try (FileOutputStream f = new FileOutputStream(tmp)) { f.write(out.toString().getBytes(StandardCharsets.UTF_8)); }
        if (!tmp.renameTo(stateFile)) { stateFile.delete(); tmp.renameTo(stateFile); }
    }
}
