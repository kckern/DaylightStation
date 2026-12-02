package net.kckern.daylight.cap.mediaservice.shell;

import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.Uri;
import android.os.BatteryManager;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.os.StatFs;
import android.os.SystemClock;
import android.util.Log;

import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MimeTypes;
import androidx.media3.common.Player;
import androidx.media3.common.Timeline;
import androidx.media3.datasource.DataSource;
import androidx.media3.datasource.DataSpec;
import androidx.media3.datasource.DefaultDataSource;
import androidx.media3.datasource.DefaultHttpDataSource;
import androidx.media3.datasource.FileDataSource;
import androidx.media3.datasource.cache.CacheDataSink;
import androidx.media3.datasource.cache.CacheDataSource;
import androidx.media3.datasource.cache.ContentMetadata;
import androidx.media3.datasource.cache.SimpleCache;

import net.kckern.daylight.shellkit.PlaylistArtwork;
import net.kckern.daylight.shellkit.UiTelemetry;

import org.json.JSONObject;

import java.io.File;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * The one preloader (ops:docs/superpowers/specs/2026-11-28-phone-queue-preload.md): while
 * something plays, the next items of the queue in play order are prepared, so Next, Previous
 * and a natural change find their cover, title and sound on the phone.
 *
 * <ul>
 *   <li>Media goes to its own bounded cache ({@code cacheDir/media-preload}, a SimpleCache with
 *   PreloadEvictor: least recently used out, at the configured size). The Keep store's cache is
 *   another directory with its own evictor and is never touched or counted here.</li>
 *   <li>The player reads through it ({@link #readThrough}): Keep store first, then this cache,
 *   then the network. It never writes here while playing; only the preloader does, so the
 *   item playing cannot push the prepared ones out.</li>
 *   <li>One media fetch at a time, on a background-priority thread, held while the item
 *   playing is buffering or just started; covers on a second such thread. A failure costs
 *   nothing: the player opens the stream as before.</li>
 * </ul>
 *
 * The screen remote uses only {@link #screenAhead}: covers and detail of the screen's next items
 * (the next text item's text first), with its own wanted sets (the screen preloads its own media). Android Auto and the lock screen are the local session.
 */
final class Preloader {
    private static final String TAG = "Daylight-Media";
    static final String PREFS = "daylight.preload";
    private static final int CHUNK = 64 * 1024;
    /** Media waits this long after an item starts, so its own first seconds have the link. */
    static final long SETTLE_MS = 1500;
    private static final long CONDITIONS_MS = 30_000;
    private static final int COVER_BIG = 900, COVER_SMALL = 160;

    private static Preloader instance;

    static synchronized Preloader get(Context context) {
        if (instance == null) instance = new Preloader(context.getApplicationContext());
        return instance;
    }

    private final Context app;
    private final SimpleCache cache;
    private final PreloadEvictor evictor;
    private final DataSource.Factory http;
    private final PreloadJobs<Work> jobs = new PreloadJobs<>(w -> w.key);
    private final ExecutorService mediaIo = background("Daylight-preload");
    private final ExecutorService coverIo = background("Daylight-preload-art");
    private final Handler main = new Handler(Looper.getMainLooper());
    private volatile Set<String> wantedKeys = Collections.emptySet();
    /**
     * What one caller still wants: the covers and the detail ids of its latest window. A queued warm
     * for anything else is dropped. This phone's queue ({@link #plan}) and a screen's ({@link #screenAhead})
     * each have their own, so neither drops the other's warms (a screen's next talk keeps its text warm
     * while this phone's queue moves).
     */
    private static final class Wanted {
        volatile Set<String> art = Collections.emptySet();
        volatile Set<String> detail = Collections.emptySet();
        void clear() { art = Collections.emptySet(); detail = Collections.emptySet(); }
    }
    private final Wanted local = new Wanted(), screen = new Wanted();
    private volatile long limitBytes;
    private volatile PreloadPlan.Mode mode = PreloadPlan.Mode.FULL;
    private volatile long conditionsAt = -CONDITIONS_MS;
    private volatile boolean currentBuffering;
    private volatile long holdUntil;
    private volatile boolean draining;
    /** The default network as its callback last said: {connected, metered}; null before the first answer. */
    private volatile boolean[] link;
    private Runnable replan;

    private static ExecutorService background(String name) {
        return Executors.newSingleThreadExecutor(r -> {
            Thread t = new Thread(() -> {
                android.os.Process.setThreadPriority(android.os.Process.THREAD_PRIORITY_BACKGROUND);
                r.run();
            }, name);
            t.setDaemon(true);
            return t;
        });
    }

    private Preloader(Context app) {
        this.app = app;
        http = new DefaultDataSource.Factory(app, new DefaultHttpDataSource.Factory()
                .setAllowCrossProtocolRedirects(true).setConnectTimeoutMs(8000).setReadTimeoutMs(8000));
        limitBytes = limits().cacheBytes;
        evictor = new PreloadEvictor(() -> limitBytes, key -> wantedKeys.contains(key));
        SimpleCache c;
        try {
            // Its own directory and a file index (no database shared with the Keep store).
            c = new SimpleCache(new File(app.getCacheDir(), "media-preload"), evictor, null, null, false, true);
        } catch (RuntimeException broken) {
            Log.w(TAG, "preload: the cache did not open; streaming only (" + broken.getClass().getSimpleName() + ")");
            c = null;
        }
        cache = c;
        watchNetwork();
    }

    /** A network change is read at once (not at the next 30 s check): Wi-Fi back, the window refills. */
    @android.annotation.SuppressLint("MissingPermission")
    private void watchNetwork() {
        try {
            ConnectivityManager cm = (ConnectivityManager) app.getSystemService(Context.CONNECTIVITY_SERVICE);
            cm.registerDefaultNetworkCallback(new ConnectivityManager.NetworkCallback() {
                // The callback's own answer is what counts: asking the manager right after onLost can still see the old network.
                @Override public void onLost(Network n) {
                    Log.i(TAG, "preload: network lost");
                    link = new boolean[] { false, true };
                    changed(true);
                }
                @Override public void onCapabilitiesChanged(Network n, NetworkCapabilities caps) {
                    boolean[] before = link;
                    boolean[] now = { caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET),
                            !caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED) };
                    link = now;
                    changed(before == null || before[0] != now[0] || before[1] != now[1]);
                }
                private void changed(boolean always) {
                    // Capabilities change often (signal strength): at most one re-read per 2 s for those.
                    if (!always && SystemClock.elapsedRealtime() - conditionsAt < 2000) return;
                    conditionsAt = -CONDITIONS_MS;
                    refreshConditionsSoon();
                }
            });
        } catch (RuntimeException unwatched) { /* the 30 s check still runs */ }
    }

    // ── config ──────────────────────────────────────────────────────────────

    /** Stores the phone's limits (the payload's playerRules answer: devices/phone.yml media.preload*). */
    static void remember(Context context, JSONObject rules) {
        if (rules == null || !rules.has("preloadMusic")) return;
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
                .putInt("music", rules.optInt("preloadMusic", 5))
                .putInt("longFormMin", rules.optInt("preloadLongFormMin", 3))
                .putInt("videoSec", rules.optInt("preloadVideoSec", 30))
                .putInt("cacheMb", rules.optInt("preloadCacheMb", 512))
                .putString("metered", rules.optString("preloadMetered", "full"))
                .apply();
    }

    PreloadPlan.Limits limits() {
        SharedPreferences p = app.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        PreloadPlan.Limits d = PreloadPlan.Limits.defaults();
        return new PreloadPlan.Limits(p.getInt("music", d.musicCount), p.getInt("longFormMin", d.longFormMin),
                p.getInt("videoSec", d.videoSec), p.getInt("cacheMb", (int) (d.cacheBytes / PreloadPlan.MB)) * PreloadPlan.MB,
                p.getString("metered", d.metered));
    }

    // ── the player's source ────────────────────────────────────────────────

    /** {@code upstream} read through the preload cache (read only); {@code upstream} itself when the cache is broken. */
    DataSource.Factory readThrough(DataSource.Factory upstream) {
        if (cache == null) return upstream;
        return new CacheDataSource.Factory()
                .setCache(cache)
                .setUpstreamDataSourceFactory(upstream)
                .setCacheWriteDataSinkFactory(null)
                .setFlags(CacheDataSource.FLAG_IGNORE_CACHE_ON_ERROR);
    }

    /** The network as the preloader opens it (the player's own upstream is the same kind). */
    DataSource.Factory network() { return http; }

    // ── the player's state ──────────────────────────────────────────────────

    /** The item playing changed: media waits until it plays and has settled. */
    void itemChanged() {
        currentBuffering = true;
        holdUntil = SystemClock.elapsedRealtime() + SETTLE_MS;
    }

    /** Whether the item playing needs the link now (buffering, or not yet playing after a change). */
    void playing(boolean playing, int state) {
        boolean buffering = state == Player.STATE_BUFFERING;
        if (playing && !buffering) {
            if (currentBuffering) holdUntil = Math.max(holdUntil, SystemClock.elapsedRealtime() + SETTLE_MS);
            currentBuffering = false;
        } else if (buffering) {
            currentBuffering = true;
        }
    }

    // ── the window ─────────────────────────────────────────────────────────

    /** What one job prepares: its target and where its bytes are. */
    static final class Work {
        final PreloadPlan.Target target;
        final Uri uri;
        final String key;
        final String art;

        Work(PreloadPlan.Target target, Uri uri, String key, String art) {
            this.target = target; this.uri = uri; this.key = key; this.art = art;
        }
    }

    static PreloadPlan.Kind kindOf(MediaItem item) {
        return kindOf(NodeItems.isVideo(item), NodeItems.textKind(item), NodeItems.listId(item),
                NodeItems.durationMs(item, C.TIME_UNSET));
    }

    /** As above, from the item's fields: a single talk is long-form, a hymn from a list is music. Pure. */
    static PreloadPlan.Kind kindOf(boolean video, String textKind, String listId, long durationMs) {
        if (video) return PreloadPlan.Kind.VIDEO;
        return CarControls.longForm(false, textKind, listId, durationMs) ? PreloadPlan.Kind.LONG_FORM : PreloadPlan.Kind.MUSIC;
    }

    /** A stream this phone may open ahead: http(s), not a minted HLS stream (a transcode at home), not a share item. */
    static boolean mediaAhead(MediaItem item) {
        if (item == null || item.localConfiguration == null) return false;
        Uri u = item.localConfiguration.uri;
        String scheme = u.getScheme();
        if (!"https".equals(scheme) && !"http".equals(scheme)) return false;
        String mime = item.localConfiguration.mimeType;
        String path = u.getPath() == null ? "" : u.getPath();
        if (MimeTypes.APPLICATION_M3U8.equals(mime) || path.endsWith(".m3u8")) return false;
        try { if (PlaylistItemGate.isItemMedia(java.net.URI.create(u.toString()))) return false; }
        catch (IllegalArgumentException odd) { return false; }
        return true;
    }

    static String keyOf(MediaItem item) {
        if (item.localConfiguration == null) return item.mediaId == null ? "" : item.mediaId;
        String custom = item.localConfiguration.customCacheKey;
        return custom != null ? custom : item.localConfiguration.uri.toString();
    }

    /** The next indices in the player's own order (Repeat One navigates as Off, as ExoPlayer's Next does). */
    static java.util.function.IntUnaryOperator nextOf(Player p) {
        Timeline t = p.getCurrentTimeline();
        int repeat = p.getRepeatMode() == Player.REPEAT_MODE_ONE ? Player.REPEAT_MODE_OFF : p.getRepeatMode();
        boolean shuffle = p.getShuffleModeEnabled();
        return i -> t.isEmpty() ? C.INDEX_UNSET : t.getNextWindowIndex(i, repeat, shuffle);
    }

    /** The local player's window: recomputed at every change (main thread). */
    void plan(Player p, Runnable replan) {
        this.replan = replan;
        if (p == null || p.getMediaItemCount() == 0 || p.getCurrentMediaItemIndex() < 0) { stop(); return; }
        refreshConditionsSoon();
        final int n = p.getMediaItemCount();
        // Read only for the indices in the window (a queue can hold 500 items).
        List<PreloadPlan.Item> items = new java.util.AbstractList<PreloadPlan.Item>() {
            @Override public PreloadPlan.Item get(int i) {
                MediaItem m = p.getMediaItemAt(i);
                return new PreloadPlan.Item(keyOf(m), kindOf(m), NodeItems.durationMs(m, C.TIME_UNSET), mediaAhead(m));
            }
            @Override public int size() { return n; }
        };
        PreloadPlan.Kind kind = kindOf(p.getCurrentMediaItem());
        PreloadPlan.Limits l = limits();
        PreloadPlan.Mode m = mode;
        List<PreloadPlan.Target> targets = PreloadPlan.plan(items, p.getCurrentMediaItemIndex(), nextOf(p), kind, m, l);
        List<Work> media = new ArrayList<>();
        List<String> art = new ArrayList<>();
        Set<String> keys = new HashSet<>();
        List<DetailWarm.Item> detail = new ArrayList<>();
        for (PreloadPlan.Target t : targets) {
            MediaItem item = p.getMediaItemAt(t.index);
            detail.add(new DetailWarm.Item(item.mediaId, t.kind, NodeItems.textKind(item)));
            Uri a = item.mediaMetadata.artworkUri;
            String artUrl = a == null ? "" : a.toString();
            if (!artUrl.isEmpty()) art.add(artUrl);
            if (!t.media) continue;
            Work w = new Work(t, item.localConfiguration.uri, keyOf(item), artUrl);
            media.add(w);
            keys.add(w.key);
        }
        wantedKeys = keys;
        List<String> dropped = jobs.replace(media);
        covers(art, local);
        details(DetailWarm.asks(detail, m), local);
        Log.i(TAG, "preload: window " + targets.size() + " (" + kind.name().toLowerCase(java.util.Locale.ROOT) + ", "
                + m.name().toLowerCase(java.util.Locale.ROOT) + "): " + media.size() + " media, " + art.size() + " covers"
                + (dropped.isEmpty() ? "" : "; dropped " + dropped.size()));
        drain();
    }

    /** The screen remote: covers of the screen's next items and their detail, the next text item's text first (it preloads its own media). */
    void screenAhead(Player p) {
        if (p == null || p.getMediaItemCount() == 0 || p.getCurrentMediaItemIndex() < 0) { screen.clear(); return; }
        refreshConditionsSoon();
        if (mode == PreloadPlan.Mode.OFF) return;
        PreloadPlan.Limits l = limits();
        List<Integer> ahead = PreloadPlan.order(p.getCurrentMediaItemIndex(), nextOf(p),
                Math.max(PreloadPlan.COVERS_AHEAD_MIN, l.musicCount), p.getMediaItemCount());
        List<String> art = new ArrayList<>();
        List<DetailWarm.Item> detail = new ArrayList<>();
        for (int i : ahead) {
            MediaItem m = p.getMediaItemAt(i);
            detail.add(new DetailWarm.Item(m.mediaId, screenKind(NodeItems.isVideo(m), NodeItems.textKind(m)), NodeItems.textKind(m)));
            if (m.mediaMetadata.artworkUri != null) art.add(m.mediaMetadata.artworkUri.toString());
            android.os.Bundle x = m.mediaMetadata.extras;
            String backdrop = x == null ? "" : x.getString(NodeItems.EXTRA_BACKDROP, "");
            if (backdrop != null && !backdrop.isEmpty()) art.add(backdrop);
        }
        covers(art, screen);
        details(DetailWarm.asks(detail, mode), screen);
    }

    /** A screen item's warm kind: a text item (a talk too) is spoken, never a video, so its text is warmed. Pure. */
    static PreloadPlan.Kind screenKind(boolean video, String textKind) {
        return video && (textKind == null || textKind.isEmpty()) ? PreloadPlan.Kind.VIDEO : PreloadPlan.Kind.MUSIC;
    }

    /** Everything stops (the queue emptied, the service is going). */
    void stop() {
        wantedKeys = Collections.emptySet();
        local.clear();
        screen.clear();
        jobs.clear();
    }

    /** Whether a browse page may prefetch its neighbours now (BrowseActivity.prefetchNeighbours): not with no network. */
    boolean neighboursAllowed() {
        refreshConditionsSoon();
        return mode != PreloadPlan.Mode.OFF;
    }

    /** Whether the neighbours' row covers may come too: not when the data saver or low storage holds the preload to covers. */
    boolean neighbourRowsAllowed() {
        return mode == PreloadPlan.Mode.FULL || mode == PreloadPlan.Mode.LEAN;
    }

    private void covers(List<String> urls, Wanted wanted) {
        if (urls.isEmpty()) return;
        Set<String> want = new HashSet<>(urls);
        wanted.art = want;
        for (String u : urls) {
            if (!u.startsWith("https://")) continue;
            if (PlaylistArtwork.cached(u, COVER_BIG) != null && PlaylistArtwork.cached(u, COVER_SMALL) != null) continue;
            try {
                coverIo.execute(() -> {
                    if (!wanted.art.contains(u) || mode == PreloadPlan.Mode.OFF) return;
                    PlaylistArtwork.load(u, COVER_BIG);
                    PlaylistArtwork.load(u, COVER_SMALL);
                });
            } catch (RuntimeException stopping) { return; }
        }
    }

    /**
     * Now playing's detail for the tracks ahead (the waveform at its sample count, the lyrics,
     * and the next text item's text), asked of the payload, which keeps the answers
     * (DetailCache): a change of track paints them from memory, and a queue advance on the text
     * stage replaces the text in one frame (spec 5.8). Small, so in every mode but OFF, on the
     * cover thread after the covers: one ask at a time at background priority, never on Now
     * playing's own detail threads. An item the payload already holds answers from memory.
     */
    private void details(List<DetailWarm.Ask> asks, Wanted wanted) {
        Set<String> want = new HashSet<>();
        for (DetailWarm.Ask a : asks) want.add(a.id);
        wanted.detail = want;
        if (asks.isEmpty()) return;
        try {
            coverIo.execute(() -> {
                // The window may have moved on while this waited behind the covers: only what it still holds.
                List<DetailWarm.Ask> due = warmed.dueAsks(DetailWarm.stillWanted(asks, wanted.detail),
                        SystemClock.elapsedRealtime(), mode);
                if (due.isEmpty()) return;
                long t0 = SystemClock.elapsedRealtime();
                int detail = 0, detailOk = 0, text = 0, textOk = 0;
                for (DetailWarm.Ask a : due) {
                    boolean gone = !wanted.detail.contains(a.id) || mode == PreloadPlan.Mode.OFF;
                    boolean hasDetail = a.wants(DetailWarm.LEVELS) || a.wants(DetailWarm.LYRICS);
                    if (gone) {
                        // Not asked after all: the next window may ask it again.
                        if (a.wants(DetailWarm.TEXT)) warmed.failedText(a.id);
                        if (hasDetail) warmed.failed(a.id);
                        continue;
                    }
                    boolean detailFailed = false;
                    if (hasDetail) detail++;
                    if (a.wants(DetailWarm.TEXT)) text++;
                    for (String part : a.what) {
                        if (DetailWarm.TEXT.equals(part)) {
                            try {
                                detailMedia.warmTrackText(a.id, 10_000);
                                textOk++;
                            } catch (Exception notNow) { warmed.failedText(a.id); }
                        } else if (!detailFailed) {
                            try {
                                if (DetailWarm.LEVELS.equals(part)) detailMedia.trackLevels(a.id, TrackDetail.WAVE_SAMPLES, 8000);
                                else detailMedia.trackLyrics(a.id, 10000);
                            } catch (Exception notNow) { warmed.failed(a.id); detailFailed = true; }
                        }
                    }
                    if (hasDetail && !detailFailed) detailOk++;
                }
                Log.i(TAG, "preload: detail warmed " + detailOk + " of " + detail + " (waveform, lyrics), text "
                        + textOk + " of " + text + " in " + (SystemClock.elapsedRealtime() - t0) + " ms");
            });
        } catch (RuntimeException stopping) { /* going */ }
    }

    private final DetailWarm warmed = new DetailWarm();
    private final PayloadMedia detailMedia = new PayloadMedia();

    // ── what is ready ──────────────────────────────────────────────────────

    /** How ready {@code item} is now (main thread: in-memory lookups only). */
    PreloadMeter.Ready readiness(MediaItem item) {
        if (item == null) return PreloadMeter.Ready.MISS;
        String key = keyOf(item);
        try { if (KeepStore.get(app).cachedStart(key, PreloadPlan.MIN_START_BYTES)) return PreloadMeter.Ready.KEPT; }
        catch (RuntimeException noStore) { /* not kept */ }
        if (cache == null) return PreloadMeter.Ready.MISS;
        long length = ContentMetadata.getContentLength(cache.getContentMetadata(key));
        if (length > 0 && cache.isCached(key, 0, length)) return PreloadMeter.Ready.WHOLE;
        long start = length > 0 ? Math.min(length, PreloadPlan.MIN_START_BYTES) : PreloadPlan.MIN_START_BYTES;
        return cache.isCached(key, 0, start) ? PreloadMeter.Ready.START : PreloadMeter.Ready.MISS;
    }

    /** Whether the item's Now playing cover is in memory now. */
    static boolean coverReady(MediaItem item) {
        Uri a = item == null ? null : item.mediaMetadata.artworkUri;
        return a == null || PlaylistArtwork.cached(a.toString(), COVER_BIG) != null;
    }

    /** Logs one measured transition (logcat and the household log store). */
    static void report(Context context, PreloadPlan.Kind kind, PreloadMeter.Record r) {
        Log.i(TAG, PreloadMeter.line(r));
        JSONObject d = new JSONObject();
        try {
            d.put("how", r.how).put("ready", r.ready.name().toLowerCase(java.util.Locale.ROOT)).put("hit", r.hit())
                    .put("cover", r.cover).put("ms", r.ms).put("kind", kind.name().toLowerCase(java.util.Locale.ROOT))
                    .put("hits", r.hits).put("count", r.count);
            if (r.auto()) d.put("gapless", r.gapless);
        } catch (Exception ignored) { }
        UiTelemetry.event(context, "Media", "media.transition", d);
    }

    // ── the worker ─────────────────────────────────────────────────────────

    private void drain() {
        if (cache == null || draining) return;
        draining = true;
        try {
            mediaIo.execute(() -> {
                try {
                    PreloadJobs.Job<Work> job;
                    while ((job = jobs.take()) != null) {
                        try { fetch(job); }
                        catch (Exception failed) {
                            String why = failed instanceof androidx.media3.datasource.HttpDataSource.InvalidResponseCodeException
                                    ? "HTTP " + ((androidx.media3.datasource.HttpDataSource.InvalidResponseCodeException) failed).responseCode
                                    : failed.getClass().getSimpleName();
                            Log.i(TAG, "preload: +" + job.target.target.index + " not prepared (" + why + "); it streams on play as before");
                        }
                        finally { jobs.done(job); }
                    }
                } finally {
                    draining = false;
                    if (jobs.waiting() > 0) main.post(this::drain);
                }
            });
        } catch (RuntimeException stopping) { draining = false; }
    }

    /** Waits while the item playing needs the link; false when the job was cancelled meanwhile. */
    private boolean waitForQuiet(PreloadJobs.Job<Work> job) throws InterruptedException {
        while (currentBuffering || SystemClock.elapsedRealtime() < holdUntil) {
            if (job.cancelled()) return false;
            Thread.sleep(250);
        }
        return !job.cancelled();
    }

    private void fetch(PreloadJobs.Job<Work> job) throws Exception {
        Work w = job.target;
        refreshConditions();
        PreloadPlan.Mode m = mode;
        PreloadPlan.Limits l = limits();
        long wantMs = Math.min(w.target.wantMs, PreloadPlan.wantMs(w.target.kind, m, l));
        if (wantMs <= 0 || m == PreloadPlan.Mode.COVERS || m == PreloadPlan.Mode.OFF) return;
        PreloadPlan.Target t = new PreloadPlan.Target(w.target.index, w.target.id, w.target.kind, true, wantMs, w.target.durationMs);
        try {
            if (KeepStore.get(app).cachedStart(w.key, PreloadPlan.MIN_START_BYTES)) return;   // kept: plays from the Keep store
        } catch (RuntimeException noStore) { /* not kept */ }
        long known = ContentMetadata.getContentLength(cache.getContentMetadata(w.key));
        if (known > 0) {
            long want = PreloadPlan.bytesFor(t, known, l);
            if (cache.getCachedBytes(w.key, 0, want) >= want) return;
        }
        if (!waitForQuiet(job)) return;
        long started = SystemClock.elapsedRealtime();
        CacheDataSource src = new CacheDataSource(cache, http.createDataSource(), new FileDataSource(),
                new CacheDataSink(cache, CacheDataSink.DEFAULT_FRAGMENT_SIZE), 0, null);
        long read = 0, want = 0;
        boolean cut = false;
        try {
            long opened = src.open(new DataSpec.Builder().setUri(w.uri).setKey(w.key).build());
            long length = opened > 0 ? opened : -1;
            want = PreloadPlan.bytesFor(t, length, l);
            byte[] buf = new byte[CHUNK];
            while (read < want) {
                if (job.cancelled()) { cut = true; break; }
                if (currentBuffering && !waitForQuiet(job)) { cut = true; break; }
                int n = src.read(buf, 0, (int) Math.min(buf.length, want - read));
                if (n == C.RESULT_END_OF_INPUT) break;
                read += n;
            }
        } finally {
            try { src.close(); } catch (Exception closing) { /* what was written stays */ }
        }
        limitBytes = PreloadEvictor.budget(l.cacheBytes, freeBytes(), evictor.size());
        Log.i(TAG, "preload: " + (cut ? "dropped" : "prepared") + " +" + (t.index) + " " + t.kind.name().toLowerCase(java.util.Locale.ROOT)
                + " " + (read / 1024) + " KB" + (want > 0 && read >= want ? "" : " of " + (want / 1024)) + " in "
                + (SystemClock.elapsedRealtime() - started) + " ms; cache " + (evictor.size() / PreloadPlan.MB) + " of "
                + (limitBytes / PreloadPlan.MB) + " MB");
    }

    // ── conditions ─────────────────────────────────────────────────────────

    private void refreshConditionsSoon() {
        if (SystemClock.elapsedRealtime() - conditionsAt < CONDITIONS_MS) return;
        try { coverIo.execute(this::refreshConditions); } catch (RuntimeException stopping) { /* going */ }
    }

    private long freeBytes() {
        try { return new StatFs(app.getCacheDir().getPath()).getAvailableBytes(); } catch (RuntimeException unknown) { return -1; }
    }

    // ACCESS_NETWORK_STATE is media-service's own permission (capability.yml).
    @android.annotation.SuppressLint("MissingPermission")
    private void refreshConditions() {
        long now = SystemClock.elapsedRealtime();
        if (now - conditionsAt < CONDITIONS_MS) return;
        conditionsAt = now;
        boolean connected = false, metered = true, saver = false, low = false, powerSave = false;
        try {
            ConnectivityManager cm = (ConnectivityManager) app.getSystemService(Context.CONNECTIVITY_SERVICE);
            Network n = cm.getActiveNetwork();
            NetworkCapabilities caps = n == null ? null : cm.getNetworkCapabilities(n);
            connected = caps != null && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET);
            metered = cm.isActiveNetworkMetered();
            boolean[] said = link;
            if (said != null) { connected = said[0]; metered = said[1]; }
            saver = cm.getRestrictBackgroundStatus() == ConnectivityManager.RESTRICT_BACKGROUND_STATUS_ENABLED;
        } catch (RuntimeException unknown) { /* treated as metered */ }
        try {
            Intent b = app.registerReceiver(null, new IntentFilter(Intent.ACTION_BATTERY_CHANGED));
            if (b != null) {
                int level = b.getIntExtra(BatteryManager.EXTRA_LEVEL, -1), scale = b.getIntExtra(BatteryManager.EXTRA_SCALE, 100);
                int status = b.getIntExtra(BatteryManager.EXTRA_STATUS, -1);
                boolean charging = status == BatteryManager.BATTERY_STATUS_CHARGING || status == BatteryManager.BATTERY_STATUS_FULL;
                low = !charging && level >= 0 && scale > 0 && level * 100 / scale <= 15;
            }
            PowerManager pm = (PowerManager) app.getSystemService(Context.POWER_SERVICE);
            powerSave = pm != null && pm.isPowerSaveMode();
        } catch (RuntimeException unknown) { /* full */ }
        long free = freeBytes();
        PreloadPlan.Limits l = limits();
        PreloadPlan.Mode before = mode;
        PreloadPlan.Mode now2 = PreloadPlan.mode(connected, metered, saver, low, powerSave, free, l.metered);
        mode = now2;
        limitBytes = PreloadEvictor.budget(l.cacheBytes, free, evictor.size());
        if (now2 != before) {
            Log.i(TAG, "preload: mode " + now2.name().toLowerCase(java.util.Locale.ROOT)
                    + (!connected ? " (no network)" : metered ? " (metered" + (saver ? ", data saver" : "") + ")" : "")
                    + (free >= 0 && free < PreloadPlan.LOW_STORAGE_BYTES ? " (storage low)" : "")
                    + (low ? " (battery low)" : "") + (powerSave ? " (battery saver)" : ""));
            Runnable r = replan;
            if (r != null) main.post(r);
        }
    }
}
