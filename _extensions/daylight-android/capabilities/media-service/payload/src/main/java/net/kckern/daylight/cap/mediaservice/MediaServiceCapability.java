package net.kckern.daylight.cap.mediaservice;

import android.content.Context;
import android.content.Intent;

import net.kckern.daylight.api.PayloadPort;
import net.kckern.daylight.core.Capability;
import net.kckern.daylight.core.CoreContext;
import net.kckern.daylight.core.LinkEffect;
import net.kckern.daylight.core.Replies;
import net.kckern.daylight.core.Requests;
import net.kckern.daylight.core.Router;
import net.kckern.daylight.core.SettingsRegistry;
import net.kckern.daylight.core.backend.Backend;
import net.kckern.daylight.core.backend.BackendHttp;
import net.kckern.daylight.core.spi.ActionList;
import net.kckern.daylight.core.spi.LinkHandler;
import net.kckern.daylight.core.spi.MediaPinner;
import net.kckern.daylight.core.spi.ShortcutPinner;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.function.LongSupplier;

/**
 * Every decision about native playback: what the browse tree holds, which stream a
 * media id resolves to, and when progress is reported. The player and the library
 * session are installed code (the shell half); they ask here through the "media"
 * PayloadPort, in process, and hand back nothing but media ids.
 *
 * What can be played is household media and nothing else: an id is asked of the
 * backend's own routes and a stream is the URL in the backend's answer, on the
 * backend's origin. No link, intent or browse request carries a URL that is played.
 *
 * Nothing about what is played is written to a log: the status holds a time, a count
 * and a route's status code.
 */
public final class MediaServiceCapability implements Capability {
    /** The PayloadPort the installed media service calls. The shell half spells the same name (PayloadMedia.PORT). */
    static final String PORT = "media";
    static final String WORKER = "Daylight-media";
    private static final String PLAY_ACTIVITY = "net.kckern.daylight.cap.mediaservice.shell.PlayActivity";
    private static final String BROWSE_ACTIVITY = "net.kckern.daylight.cap.mediaservice.shell.BrowseActivity";
    private static final String NOW_PLAYING_ACTIVITY = "net.kckern.daylight.cap.mediaservice.shell.NowPlayingActivity";
    private static final String ROOTS = "media.roots";
    /** Whether this device takes "Play on" from the household's web (the phone: long-polls the backend). */
    static final String PLAY_ON_TARGET = "media.playOnTarget";
    /** Downloads kept on this phone: the most they may take (MB; 0 for no cap), and whether mobile data may be used. */
    static final String DOWNLOAD_CAP_MB = "media.downloadCapMb";
    /** Crossfade between songs on this phone, seconds (0 = off): the household default; the person's choice in Now playing wins. */
    static final String CROSSFADE_SEC = "media.crossfadeSec";
    /** Leaving Now playing while a video plays: pip (float it, the default), pause, or audio (sound only). */
    static final String VIDEO_BACKGROUND = "media.videoBackground";
    /** The queue prepared ahead (the shell's Preloader): music tracks ahead, a book's next part's first minutes, a video's first seconds. */
    static final String PRELOAD_MUSIC = "media.preloadMusic";
    static final String PRELOAD_LONG_FORM_MIN = "media.preloadLongFormMin";
    static final String PRELOAD_VIDEO_SEC = "media.preloadVideoSec";
    /** The preload cache's size cap (MB; least recently used out). Kept items are never in it. */
    static final String PRELOAD_CACHE_MB = "media.preloadCacheMb";
    /** On metered data: full (as on Wi-Fi), lean (starts only) or covers (no media). The data saver always means covers. */
    static final String PRELOAD_METERED = "media.preloadMetered";
    static final String DOWNLOAD_ON_CELLULAR = "media.downloadOnCellular";
    /** A kept book is removed a day after it is finished (with Undo for a day). Off by default. */
    static final String REMOVE_FINISHED = "media.removeFinished";
    /** Where downloads are kept: internal, or sd (a removable card, when the phone has one). */
    static final String DOWNLOAD_LOCATION = "media.downloadLocation";
    /** Minutes from finished to removed with media.removeFinished (a day; shorter for a check). */
    static final String REMOVE_FINISHED_AFTER = "media.removeFinishedAfterMin";
    /** Kept automatically while you listen (spec §3.10): on by default; off removes nothing already kept. */
    static final String AUTO_KEEP = "media.autoKeep";
    /** Minutes of a long item heard on this phone before it is kept automatically. */
    static final String AUTO_KEEP_AFTER = "media.autoKeepAfterMin";
    private static final String RECENT_LIMIT = "media.recentLimit";
    private static final String PAGE_SIZE = "media.pageSize";
    /** How a screen's notes name this device when it pauses or skips there: "Paused by Phone". */
    static final String REMOTE_NAME = "media.remoteName";
    /** A level is asked for again after this long; until then it is served from memory. */
    private static final long FRESH_MS = 60_000;

    /** Starts the installed play screen for one media id. */
    interface Launcher {
        void play(String mediaId);
        /** Opens the player screen on a target: "local", a screen's device id, or "" for the last one used. */
        default void nowPlaying(String target) { }
        /** Opens a page of the phone's library: a container media id, its kind and title. */
        default void browse(String mediaId, String kind, String title) { }
    }

    /** An answer for the port and for a route: the body, and the status a route gives it. */
    static final class Outcome {
        final int status;
        final JSONObject body;
        Outcome(int status, JSONObject body) { this.status = status; this.body = body; }
    }

    /** Where the pins go for the installed service to read. Replaced in tests. */
    interface PinCache { void write(String json); }

    static final String PINS = "media.controllerPins";
    volatile PinCache pinCache;
    private volatile boolean started;

    private CoreContext core;
    private Backend backend;
    private MediaApi api;
    /** The phone as a screen's remote. Replaced in tests. */
    ScreenRemote screens;
    private LongSupplier clock;
    private Launcher launcher;
    private volatile ExecutorService worker;
    private final ProgressReporter reporter = new ProgressReporter();
    /** This phone's own last places, laid over home's Continue answer (audit H7). */
    private final HeardHere heardHere = new HeardHere();
    private final BrowseCache cache = new BrowseCache(64, FRESH_MS);
    private final PayloadPort port = PayloadPort.named(PORT);
    private final PayloadPort.Handler onCall = request -> {
        JSONObject parsed;
        try { parsed = new JSONObject(request); }
        catch (Exception notJson) { return failure(400, "bad_request").body.toString(); }
        return call(parsed).body.toString();
    };
    /** Whether this install runs on an Android emulator (Backend.onEmulator, set in register; EmulatorProgress). */
    boolean emulator;
    /** Whether a test opted an emulator in to posting progress: the file EmulatorProgress.OPT_IN. Set in tests. */
    java.util.function.BooleanSupplier progressOptIn = this::progressOptInFileThere;
    /** The X-Daylight-Device every request of this capability carries (set in register). */
    BackendHttp.DeviceHeader clientDevice;
    /** Where the start's identity line goes: home's client-log, through the telemetry relay's path. Set in tests. */
    java.util.function.Consumer<JSONObject> identitySink;
    private volatile long lastReportAtMs;
    private volatile String lastError = "";
    private volatile int reportsSent;

    public MediaServiceCapability() { }

    MediaServiceCapability(MediaApi api, LongSupplier clock, Launcher launcher) {
        this.api = api;
        this.clock = clock;
        this.launcher = launcher;
    }

    @Override public String name() { return "media-service"; }

    @Override public void register(final CoreContext core) {
        this.core = core;
        this.backend = Backend.from(core);
        this.emulator = backend.onEmulator();
        // Every request names the install: on an emulator, its own id (Backend.deviceHeader).
        clientDevice = backend::deviceHeader;
        // Media calls decide "is home there": a short connect timeout (captive Wi-Fi answers nothing).
        BackendHttp http = BackendHttp.fastConnect(clientDevice, CONNECT_MS);
        // Sent only from the running app, as core's telemetry relay is attached only there (a JVM test sets its own).
        if (identitySink == null && core.shell().context() != null) identitySink = event -> sendIdentity(http, event);
        // Media calls (resolve, browse, progress) give up quickly both ways; the inbox's long poll
        // and the screen remote keep the ordinary read timeout.
        if (api == null) api = new BackendMediaApi(backend, BackendHttp.fast(clientDevice, CONNECT_MS, READ_MS_MEDIA));
        if (screens == null) screens = new ScreenRemote(http, backend::url, () -> (String) core.settings().get(REMOTE_NAME));
        if (clock == null) clock = System::currentTimeMillis;
        // The tabs a car shows: "Label=target;Label=target", a target being recent,
        // catalog or a container's content id.
        core.settings().declare(ROOTS, SettingsRegistry.Type.STRING, "Recent=recent;Browse=catalog",
                value -> BrowseTree.rootsProblem((String) value));
        core.settings().declare(RECENT_LIMIT, SettingsRegistry.Type.INTEGER, 30, SettingsRegistry.range(1, 100));
        // How many entries one browse level holds. A car limits what it shows per level.
        core.settings().declare(PAGE_SIZE, SettingsRegistry.Type.INTEGER, 50, SettingsRegistry.range(10, 200));
        core.settings().declare(PLAY_ON_TARGET, SettingsRegistry.Type.BOOLEAN, false, null);
        core.settings().declare(DOWNLOAD_CAP_MB, SettingsRegistry.Type.INTEGER, 4096, SettingsRegistry.range(0, 512_000));
        core.settings().declare(CROSSFADE_SEC, SettingsRegistry.Type.INTEGER, 4, SettingsRegistry.range(0, 12));
        core.settings().declare(VIDEO_BACKGROUND, SettingsRegistry.Type.STRING, "pip",
                value -> "pip".equals(value) || "pause".equals(value) || "audio".equals(value) ? null : "media.videoBackground: pip, pause or audio");
        core.settings().declare(DOWNLOAD_ON_CELLULAR, SettingsRegistry.Type.BOOLEAN, false, null);
        core.settings().declare(PRELOAD_MUSIC, SettingsRegistry.Type.INTEGER, 5, SettingsRegistry.range(0, 20));
        core.settings().declare(PRELOAD_LONG_FORM_MIN, SettingsRegistry.Type.INTEGER, 3, SettingsRegistry.range(0, 30));
        core.settings().declare(PRELOAD_VIDEO_SEC, SettingsRegistry.Type.INTEGER, 30, SettingsRegistry.range(0, 300));
        core.settings().declare(PRELOAD_CACHE_MB, SettingsRegistry.Type.INTEGER, 512, SettingsRegistry.range(16, 8192));
        core.settings().declare(PRELOAD_METERED, SettingsRegistry.Type.STRING, "full",
                value -> "full".equals(value) || "lean".equals(value) || "covers".equals(value) ? null : "media.preloadMetered: full, lean or covers");
        core.settings().declare(REMOVE_FINISHED, SettingsRegistry.Type.BOOLEAN, false, null);
        core.settings().declare(REMOVE_FINISHED_AFTER, SettingsRegistry.Type.INTEGER, 1440, SettingsRegistry.range(1, 100_000));
        core.settings().declare(AUTO_KEEP, SettingsRegistry.Type.BOOLEAN, true, null);
        core.settings().declare(AUTO_KEEP_AFTER, SettingsRegistry.Type.INTEGER, 10, SettingsRegistry.range(1, 600));
        core.settings().declare(DOWNLOAD_LOCATION, SettingsRegistry.Type.STRING, "internal",
                value -> "internal".equals(value) || "sd".equals(value) ? null : "media.downloadLocation: internal or sd");
        if (inbox == null) {
            inbox = new PlayInbox(http, backend::url, InboxIdentity.inboxDeviceId(core.deviceId(), emulator),
                    InboxIdentity.installId(stateDir()), InboxIdentity.model(buildModel()), this::inboxToken, mediaId -> {
                Launcher l = launcher();
                if (l == null) throw new IllegalStateException("no player");
                l.play(mediaId);
            }, new PlayInbox.Keeper() {
                @Override public void keep(String contentId, String title) throws Exception {
                    Outcome o = MediaServiceCapability.this.keep(new JSONObject().put("id", contentId));
                    if (o.status != 200) throw new IllegalStateException(o.body.optString("error", "could_not_keep"));
                    signalKeeper();
                }
                @Override public void unkeep(String contentId) {
                    // The web's Remove all on a kept artist or author (spec §3.11): the group goes.
                    if (kept().group(contentId) != null) kept().removeGroup(contentId, clock.getAsLong());
                    else kept().remove(contentId, clock.getAsLong());
                    signalKeeper();
                }
            }, answered -> { if (answered) health.answered(); else health.failed(clock.getAsLong()); });
        }
        core.settings().declare(REMOTE_NAME, SettingsRegistry.Type.STRING, "Phone",
                value -> ((String) value).length() > 80 ? "media.remoteName: at most 80 characters" : null);
        // The apps that may connect to the media session beside this app and the system:
        // "package=sha256 of its signing certificate", comma-separated. Empty: none. The
        // installed service refuses a package with no pin and logs its digest.
        core.settings().declare(PINS, SettingsRegistry.Type.STRING, "", value -> ControllerPinList.problem((String) value));
        core.settings().onChange(key -> { if (PINS.equals(key) && started) writePins(); });

        core.services().provide(LinkHandler.class, new LinkHandler() {
            @Override public String kind() { return "media"; }
            @Override public JSONObject handle(String arg, Map<String, String> query) throws Exception {
                // Only the id is read, and only as a content id: never a URL, never a media id
                // of the tree. The link reached here carrying this install's key.
                if ("now-playing".equals(arg)) {
                    // The player screen (media/now-playing?target=<local|device id>). The target is
                    // only ever a device id of the registry's spelling; the screen asks the payload
                    // which screens exist.
                    String target = query.get("target") == null ? "" : query.get("target");
                    if (!target.isEmpty() && !"local".equals(target) && !ScreenRemote.ID.matcher(target).matches()
                            && !ScreenRemote.BROWSER.matcher(target).matches()) {
                        throw new IllegalArgumentException("expected media/now-playing?target=<local or a device id>");
                    }
                    Launcher l = launcher();
                    if (l == null) return LinkEffect.toast("Not available on this device");
                    l.nowPlaying(target);
                    return LinkEffect.none();
                }
                // media/<kind>/<content id>: the same as media/open?kind=&id= (spec's form).
                java.util.regex.Matcher alias = java.util.regex.Pattern.compile("(book|album|artist|playlist)/(.+)").matcher(arg == null ? "" : arg);
                if (alias.matches()) {
                    java.util.Map<String, String> q = new java.util.HashMap<>(query);
                    q.put("kind", alias.group(1));
                    q.put("id", alias.group(2));
                    query = q;
                    arg = "open";
                }
                if ("open".equals(arg)) {
                    // A page of the phone's library (media/open?kind=album&id=plex:123): a book,
                    // album, artist or playlist. The id is held to the content-id rule.
                    String kind = query.get("kind") == null ? "" : query.get("kind");
                    String cid = query.get("id");
                    if (!kind.matches("book|album|artist|playlist") || !ContentId.valid(cid)) {
                        throw new IllegalArgumentException("expected media/open?kind=<book|album|artist|playlist>&id=<content id>");
                    }
                    Launcher l = launcher();
                    if (l == null) return LinkEffect.toast("Not available on this device");
                    String title = query.get("title") == null ? "" : query.get("title");
                    l.browse(MediaId.container(cid), kind, title.length() > 120 ? title.substring(0, 120) : title);
                    return LinkEffect.none();
                }
                String id = query.get("id");
                if (!"play".equals(arg) || !ContentId.valid(id)) throw new IllegalArgumentException("expected media/play?id=<content id>");
                Launcher l = launcher();
                if (l == null) return LinkEffect.toast("Not available on this device");
                if (!backend.configured()) return LinkEffect.refused("not_configured", "The address of the household site is not set");
                l.play(MediaId.leaf(id, null));
                return LinkEffect.none();
            }
        });

        // Pinning at a page's request (the page bridge's pinMedia): the content id is held
        // to this capability's rule, then the shortcuts record and pin it.
        core.services().provide(MediaPinner.class, new MediaPinner() {
            @Override public boolean canPin() {
                ShortcutPinner shortcuts = core.services().find(ShortcutPinner.class);
                try { return shortcuts != null && shortcuts.canPin(); } catch (RuntimeException e) { return false; }
            }
            @Override public JSONObject pin(String contentId, String label) { return pinMedia(contentId, label); }
        });

        core.router().route("GET", "/media/browse", req -> respond(call(new JSONObject().put("op", "browse")
                .put("parent", Replies.strParam(req, "parent", MediaId.ROOT))
                .put("page", Requests.intQuery(req, "page", 0, 0, Integer.MAX_VALUE)))));
        core.router().route("POST", "/media/resolve", req -> respond(call(Requests.body(req).put("op", "resolve"))));
        core.router().route("POST", "/media/event", req -> respond(call(Requests.body(req).put("op", "event"))));
        core.router().route("GET", "/media/status", req -> Router.Response.json(200, Replies.ok()
                .put("lastReportAtMs", lastReportAtMs).put("lastError", lastError).put("reports", reportsSent)
                .put("writesHousehold", writesHousehold())
                .put("problems", new JSONArray(problems()))));
    }

    /**
     * Never throws on a setting: what is wrong is in GET /media/status and noted once.
     * The port needs no Android context, so it is attached in a JVM test of the whole
     * payload too.
     */
    @Override public void start() {
        worker = Executors.newSingleThreadExecutor(r -> {
            Thread t = new Thread(r, WORKER);
            t.setDaemon(true);
            return t;
        });
        for (String problem : problems()) core.shell().note("MEDIA", problem);
        started = true;
        writePins();
        port.attach(onCall);
        if (Boolean.TRUE.equals(core.settings().get(PLAY_ON_TARGET)) && inbox != null) {
            inbox.start();
            scheduleInboxJob();
            // Which inbox this install answers (an emulator never the phone's); never the token.
            core.shell().note("MEDIA", "inbox: polling as " + inbox.deviceId() + ", token " + (inboxToken().isEmpty() ? "absent" : "present"));
        }
        // An emulator not opted in drops the progress it kept to send: an older build queued it
        // under the phone's session ids, and nothing it kept is ever sent (EmulatorProgress).
        if (!writesHousehold()) {
            for (JSONObject body : pending().waiting()) pending().sent(body.optString("assetId"));
        }
        announceIdentity();
        sweepKeptTextTmp();
        // Progress kept while offline goes out as soon as the payload runs with a backend.
        ExecutorService w0 = worker;
        if (w0 != null) w0.execute(this::flushPending);
    }

    /** The event the start says which identity this install speaks as with. */
    static final String IDENTITY_EVENT = "app.identity";
    /** Process-wide (a system property survives a payload reload): the identity is said once per process. */
    static final String IDENTITY_SAID = "daylight.media.identitySaid";

    /** {device, emulator, writesHousehold}: who this install is to home, and whether it writes there. */
    JSONObject identity() {
        JSONObject o = new JSONObject();
        try {
            o.put("device", clientDevice == null ? JSONObject.NULL : clientDevice.value())
                    .put("emulator", emulator).put("writesHousehold", writesHousehold());
        } catch (Exception never) { /* put of a string and two booleans */ }
        return o;
    }

    /**
     * Once per process start, one line in the log store naming the identity in use: a real
     * device taken for an emulator would otherwise stop writing household data with nothing
     * said. A warning on an emulator, info on a device. Also noted locally.
     */
    private void announceIdentity() {
        synchronized (System.class) {
            if (System.getProperty(IDENTITY_SAID) != null) return;
            System.setProperty(IDENTITY_SAID, "1");
        }
        JSONObject id = identity();
        core.shell().note("MEDIA", "identity " + id);
        try {
            JSONObject event = net.kckern.daylight.core.backend.TelemetryRelay.event(IDENTITY_EVENT,
                    emulator ? "warn" : "info", "media-service", id, clock.getAsLong());
            java.util.function.Consumer<JSONObject> sink = identitySink;
            if (sink != null) sink.accept(event);
        } catch (Exception notSaid) {
            core.shell().note("MEDIA", "identity line not made: " + notSaid.getClass().getSimpleName());
        }
    }

    /** Off the start's thread; tried again while home is not reached (about 10 minutes), then given up. */
    private void sendIdentity(net.kckern.daylight.core.backend.Http http, JSONObject event) {
        Thread t = new Thread(() -> {
            JSONArray one = new JSONArray().put(event);
            for (int attempt = 0; attempt < 20; attempt++) {
                if (net.kckern.daylight.core.backend.TelemetryRelay.send(backend, http, one)) return;
                try { Thread.sleep(30_000); } catch (InterruptedException stopped) { return; }
            }
        }, "daylight-identity");
        t.setDaemon(true);
        t.start();
    }

    /** The installed service reads the pins from the surface cache: it may run with no payload loaded. */
    private void writePins() {
        try {
            PinCache c = pinCache;
            if (c == null) {
                final Object context = core.shell().context();
                if (context == null) return;
                c = json -> {
                    android.content.SharedPreferences prefs = ((Context) context).getSharedPreferences(
                            net.kckern.daylight.api.SurfaceKeys.PREFS, Context.MODE_PRIVATE);
                    if (prefs != null) prefs.edit().putString(PINS, json).apply();
                };
                pinCache = c;
            }
            c.write(ControllerPinList.cacheJson((String) core.settings().get(PINS)));
        } catch (RuntimeException e) {
            core.shell().note("MEDIA", "could not hand the controller pins to the media service: " + e.getClass().getSimpleName());
        }
    }

    /** May be called twice. Detaches only this payload's handler: a successor may already be attached. */
    @Override public void stop() {
        started = false;
        port.detach(onCall);
        if (inbox != null) inbox.stop();
        ExecutorService w = worker;
        worker = null;
        if (w != null) w.shutdownNow();
        ExecutorService k;
        synchronized (this) { k = textKeeper; textKeeper = null; }
        if (k != null) k.shutdownNow();
        // A pass shutdownNow dropped never runs its finally: its collection must not stay running.
        textRecheck.clearRunning();
    }

    /**
     * The waveform (and quality) or the lyrics of one track, for Now playing. {ok, none:true}
     * when the backend has none, so a screen leaves the strip or the button out rather than
     * showing an error. Only content ids are accepted: the id becomes path segments.
     */
    private Outcome trackDetail(JSONObject request, boolean levels) throws Exception {
        String id = Json.str(request, "id");
        if (!ContentId.valid(id)) return failure(400, "bad_request");
        int samples = Math.max(16, Math.min(400, request.optInt("samples", 120)));
        String key = levels ? DetailCache.levelsKey(id, samples) : DetailCache.lyricsKey(id);
        // Asked ahead by the preloader for the tracks coming up: a change of track paints from memory.
        JSONObject kept = details.get(key);
        if (kept != null) return detailReply(levels, kept, true);
        JSONObject found;
        try {
            found = levels ? api.levels(id, samples) : api.lyrics(id);
        } catch (MediaApi.Refused refused) {
            // An older backend without the route answers 404: the same as having none.
            if (refused.status != 404) throw refused;
            found = null;
        }
        details.put(key, found);
        return detailReply(levels, found == null ? DetailCache.NONE : found, false);
    }

    private static Outcome detailReply(boolean levels, JSONObject found, boolean cached) throws Exception {
        JSONObject reply = found == DetailCache.NONE ? Replies.ok().put("none", true) : Replies.ok().put(levels ? "levels" : "lyrics", found);
        if (cached) reply.put("cached", true);
        return new Outcome(200, reply);
    }

    /** Track levels and lyrics answered lately (DetailCache: 64, an hour), "none" included. */
    private final DetailCache details = new DetailCache(() -> clock == null ? System.currentTimeMillis() : clock.getAsLong());

    /** Chapters answered this session, so a replay or a reopen of Now playing asks home once. */
    private final java.util.Map<String, JSONObject> chaptersSeen = java.util.Collections.synchronizedMap(
            new java.util.LinkedHashMap<String, JSONObject>(16, 0.75f, true) {
                @Override protected boolean removeEldestEntry(java.util.Map.Entry<String, JSONObject> e) { return size() > 64; }
            });

    /**
     * One track's chapters for Now playing: {ok, chapters:{chapters, durationMs, provider}} or
     * {ok, none:true}. Home first; without home, the chapters kept with the track on this phone,
     * then the ones seen this session; never an error (spec: no chapters is just no chapter UI).
     */
    private static final java.util.regex.Pattern SHARE_JOB = java.util.regex.Pattern.compile("s[0-9a-f]{12}");
    private static final java.util.regex.Pattern SHARE_TARGET = java.util.regex.Pattern.compile("[a-z0-9][a-z0-9-]{0,31}");

    /**
     * A shared video's job, for Now playing's poll: {ok, result:"ok", job:{the status}},
     * {ok, result:"gone"} (an unknown or expired job: a 404 only), or {ok, result:"error",
     * http} (the server answered, but not with a job). Home being unreachable is the ordinary
     * 502 unreachable.
     */
    /**
     * Ask home to play one item of a playlist share ({@code contentId}: "share:pl-<id>:<i>"): the play route creates that
     * item's job and the next one's. The answer is not used (the queue's read-only media route turns ready when the job
     * is); {ok, result:"ok"} or "refused" (a bad id, or home said no).
     */
    private Outcome shareItemPlay(JSONObject request) throws Exception {
        String id = Json.str(request, "contentId");
        if (!SharePlaylistFollow.isItem(id)) return failure(400, "bad_request");
        try {
            JSONObject played = api.play(id, true);
            health.answered();
            // The play answer's own media address (a quickstart's stream); absolute, or "" when there is none.
            String url = "";
            try { url = BrowseTree.art(backend, played == null ? "" : played.optString("mediaUrl", "")); } catch (RuntimeException none) { url = null; }
            return new Outcome(200, Replies.ok().put("result", "ok").put("url", url == null ? "" : url));
        } catch (MediaApi.Refused refused) {
            return new Outcome(200, Replies.ok().put("result", "refused").put("http", refused.status));
        }
    }

    /** The backend's per-playlist ask bound (60 a minute): not an error, the poll pauses for Retry-After (a minute when it named none). */
    private Outcome limited(ShareReply r) throws Exception {
        return new Outcome(200, Replies.ok().put("result", "limited").put("retryAfterMs", r.retryAfterMs > 0 ? r.retryAfterMs : 60_000));
    }

    private Outcome shareStatus(JSONObject request) throws Exception {
        String job = Json.str(request, "jobId");
        String playlist = SharePlaylistFollow.idOf(job);
        // The screen's session names the item it is on by its share (currentItem.share.playlist.index) and its own id.
        if (!playlist.isEmpty()) {
            return playlistStatus(playlist, request.optInt("heldIndex", -1), Json.str(request, "heldContentId"), Json.str(request, "held"));
        }
        if (!SHARE_JOB.matcher(job).matches()) return failure(400, "bad_request");
        ShareReply r = api.shareStatus(job);
        health.answered();
        if (r.status == 429) return limited(r);
        // Only a 404 is a job that is gone; a 400 (or 429, 5xx) is the server not taking the question: an error, so the poll goes on.
        if (r.status == 404) return new Outcome(200, Replies.ok().put("result", "gone"));
        JSONObject body = r.status >= 200 && r.status < 300 ? parseObject(r.body) : null;
        if (body == null) return new Outcome(200, Replies.ok().put("result", "error").put("http", r.status));
        // The video's own id, kept so a play of this share on the phone still resolves after home forgets the job.
        ShareCanonical.note(job, SharePlaylistFollow.canonical(Json.str(body, "canonicalContentId")));
        return new Outcome(200, Replies.ok().put("result", "ok").put("job", body));
    }

    /**
     * A YouTube playlist share, for the same poll: the playlist's status picks the CURRENT item (the one the screen
     * is on: by {@code heldIndex} and {@code heldContentId}, the screen session's share and id; else the legacy
     * {@code held} id), and the answer is that item's own job, annotated with its place in the playlist, the item's
     * and the playlist's own ids, and the items known refused; an item whose job the screen has not created yet reads
     * as still starting. A gone playlist is "gone".
     */
    private Outcome playlistStatus(String playlist, int heldIndex, String heldContentId, String held) throws Exception {
        ShareReply pr = api.sharePlaylist(playlist);
        health.answered();
        if (pr.status == 429) return limited(pr);
        if (pr.status == 404) return new Outcome(200, Replies.ok().put("result", "gone"));
        JSONObject body = pr.status >= 200 && pr.status < 300 ? parseObject(pr.body) : null;
        if (body == null) return new Outcome(200, Replies.ok().put("result", "error").put("http", pr.status));
        org.json.JSONArray items = body.optJSONArray("items");
        int pos = SharePlaylistFollow.current(items, playlist, heldIndex, heldContentId, held);
        if (pos < 0) return new Outcome(200, Replies.ok().put("result", "ok").put("job", SharePlaylistFollow.statusFor(body, 0, null)));
        String itemJob = SharePlaylistFollow.jobOf(items, pos);
        JSONObject job = null;
        if (SHARE_JOB.matcher(itemJob).matches()) {
            ShareReply jr = api.shareStatus(itemJob);
            if (jr.status == 429) return limited(jr);
            JSONObject jb = jr.status >= 200 && jr.status < 300 ? parseObject(jr.body) : null;
            if (jb != null) job = jb;
        }
        return new Outcome(200, Replies.ok().put("result", "ok").put("job", SharePlaylistFollow.statusFor(body, pos, job)));
    }

    /**
     * Try a share again, on its own target or another ({target}: a configured id or "phone").
     * {ok, result:"ok", jobId, target, reused, previousJobId} | "gone" (+failure) | "unsupported"
     * (a home with no retry route) | "refused" (+error: unknown target, bad job id, target
     * required) | "busy" (+error: too many retries, too many shares running) | "error".
     */
    private Outcome shareRetry(JSONObject request) throws Exception {
        String job = Json.str(request, "jobId");
        String target = Json.str(request, "target");
        if (!SHARE_JOB.matcher(job).matches() || (!target.isEmpty() && !SHARE_TARGET.matcher(target).matches())) return failure(400, "bad_request");
        ShareReply r = api.shareRetry(job, target);
        health.answered();
        JSONObject body = parseObject(r.body);
        JSONObject out = Replies.ok();
        if (r.status >= 200 && r.status < 300) {
            String next = body == null ? "" : Json.str(body, "jobId");
            if (!SHARE_JOB.matcher(next).matches()) return new Outcome(200, out.put("result", "error").put("http", r.status));
            out.put("result", "ok").put("jobId", next).put("target", body.has("target") ? Json.str(body, "target") : target)
                    .put("reused", body.optBoolean("reused")).put("previousJobId", Json.str(body, "previousJobId"));
            return new Outcome(200, out);
        }
        if (r.status == 404) {
            if (body != null && "gone".equals(Json.str(body, "state"))) {
                out.put("result", "gone");
                String failure = Json.str(body, "failure");
                if (!failure.isEmpty()) out.put("failure", failure);
            } else out.put("result", "unsupported");
        } else if (r.status == 400) {
            out.put("result", "refused").put("error", body == null ? "" : Json.str(body, "error"));
        } else if (r.status == 409 && body != null && "not playable on the phone".equals(Json.str(body, "error"))) {
            out.put("result", "unplayable");
        } else if (r.status == 429) {
            out.put("result", "busy").put("error", body == null ? "" : Json.str(body, "error"));
        } else {
            out.put("result", "error").put("http", r.status);
        }
        return new Outcome(200, out);
    }

    private static JSONObject parseObject(String text) {
        try { return text == null || text.trim().isEmpty() ? null : new JSONObject(text); }
        catch (org.json.JSONException notJson) { return null; }
    }

    private Outcome trackChapters(JSONObject request) throws Exception {
        String id = Json.str(request, "id");
        if (!ContentId.valid(id)) return failure(400, "bad_request");
        JSONObject found = null;
        try {
            found = api.chapters(id);
            if (found != null) chaptersSeen.put(id, found);
            else return new Outcome(200, Replies.ok().put("none", true));
        } catch (MediaApi.Refused refused) {
            if (refused.status == 404) return new Outcome(200, Replies.ok().put("none", true));
            if (refused.status < 500) throw refused;
        } catch (java.io.IOException offline) {
            // fall through to what this phone holds
        }
        if (found == null) found = keptChapters(id);
        if (found == null) found = chaptersSeen.get(id);
        return new Outcome(200, found == null ? Replies.ok().put("none", true) : Replies.ok().put("chapters", found));
    }

    /** The chapters stored with a kept track, or null. */
    private JSONObject keptChapters(String trackId) {
        JSONObject holder = kept().holding(trackId);
        JSONArray tracks = holder == null ? null : holder.optJSONArray("tracks");
        for (int i = 0; tracks != null && i < tracks.length(); i++) {
            JSONObject t = tracks.optJSONObject(i);
            if (t != null && trackId.equals(t.optString("id")) && t.optJSONObject("chapters") != null) return t.optJSONObject("chapters");
        }
        return null;
    }

    // ── text (readalong: ops:docs/superpowers/specs/2026-12-01-phone-readalong-design.md 4.2, 4.4, 5.7, 6.2, 8) ──

    private KeptText keptText;
    private PendingAnchors anchors;
    /** Items whose waiting anchor home refused since the shell last asked for their text: it refits from home's timing. */
    private final java.util.Set<String> anchorsRefused = java.util.Collections.synchronizedSet(new java.util.HashSet<String>());
    /** When an item's text was last asked of home, per item: a background check at most once a minute. */
    private final java.util.Map<String, Long> textChecked = new java.util.concurrent.ConcurrentHashMap<>();
    static final long TEXT_CHECK_MS = 60_000;
    /**
     * The last text home sent per item ({text, etag}), kept past DetailCache's hour so a fetch
     * after it expires still sends If-None-Match (a 304 reuses this). An LRU of 64.
     */
    private final java.util.Map<String, JSONObject> textSeen = java.util.Collections.synchronizedMap(
            new java.util.LinkedHashMap<String, JSONObject>(16, 0.75f, true) {
                @Override protected boolean removeEldestEntry(java.util.Map.Entry<String, JSONObject> e) { return size() > 64; }
            });

    synchronized KeptText keptText() {
        if (keptText == null) keptText = new KeptText(new java.io.File(new java.io.File(stateDir(), "kept"), "text"));
        return keptText;
    }

    /** Fetches kept texts one at a time, off the worker (a book is 63 chapters): created at the first keep with text. */
    private ExecutorService textKeeper;
    /** Track ids whose text is being kept now (a second keep of the same book asks nothing twice). */
    private final java.util.Set<String> textKeeping = java.util.Collections.synchronizedSet(new java.util.HashSet<String>());
    /** The automatic keep over a manual one rechecks the collection's kept texts once an hour at most (B16 review). */
    private final TextRecheck textRecheck = new TextRecheck();

    private synchronized ExecutorService textKeeper() {
        if (textKeeper == null) {
            textKeeper = Executors.newSingleThreadExecutor(r -> {
                Thread t = new Thread(r, "daylight-kept-text");
                t.setDaemon(true);
                return t;
            });
        }
        return textKeeper;
    }

    /** A kept text half-written when the process died ({@code .tmp}) is removed, on the text keeper's thread. */
    private void sweepKeptTextTmp() {
        try { textKeeper().execute(() -> keptText().sweep()); }
        catch (java.util.concurrent.RejectedExecutionException stopping) { /* the next start */ }
    }

    /** The text keeping asked so far has run (tests). */
    void awaitKeptTexts() throws Exception {
        textKeeper().submit(() -> { }).get(30, java.util.concurrent.TimeUnit.SECONDS);
    }

    /**
     * Keeps the text of each text item in a kept collection's {@code tracks} (spec 6.1), in the
     * background. Each is asked of home with the kept copy's ETag (If-None-Match): a 304 keeps it,
     * a new answer replaces it (the ETag changes with the text or its timing, unlike {@code rev}).
     * A refusal, or home having no text now, leaves what is kept as it was and the next item is
     * asked; unreachable stops the pass (the next sync asks again).
     */
    private void keepTexts(JSONArray tracks) { keepTexts(tracks, null); }

    /**
     * Keeps the texts of {@code tracks}' text items. {@code recheck}: the collection an automatic
     * keep over a manual one names, paced by {@link TextRecheck} (asked only when it has text
     * tracks; the hour counts only from a pass that reached home).
     */
    private void keepTexts(JSONArray tracks, String recheck) {
        List<String> ids = new ArrayList<>();
        for (int i = 0; tracks != null && i < tracks.length(); i++) {
            JSONObject t = tracks.optJSONObject(i);
            if (t != null && Track.isTextKind(t.optString("textKind")) && ContentId.valid(t.optString("id"))) ids.add(t.optString("id"));
        }
        if (ids.isEmpty()) return;
        if (recheck != null && !textRecheck.begin(recheck, clock.getAsLong())) return;
        try {
            textKeeper().execute(() -> {
                boolean reached = false;
                try { reached = keepTextsNow(ids); }
                finally { if (recheck != null) textRecheck.done(recheck, clock.getAsLong(), reached); }
            });
        } catch (java.util.concurrent.RejectedExecutionException stopping) {
            if (recheck != null) textRecheck.done(recheck, clock.getAsLong(), false);   // the next sync
        }
    }

    /** Asks home for each text; false when it stopped because home could not be reached. */
    private boolean keepTextsNow(List<String> ids) {
        int written = 0, same = 0, failed = 0;
        boolean reached = true;
        for (String id : ids) {
            if (!textKeeping.add(id)) continue;
            try {
                JSONObject kept = keptText().read(id);
                String tag = kept == null ? "" : kept.optString("etag", "");
                MediaApi.TextReply r = api.text(id, tag.isEmpty() ? null : tag);
                health.answered();
                if (r == null || r.text == null) { same++; continue; }   // 304, or no text now: what is kept stays
                // Removed while its text was on the way: no text is kept for what no keep holds.
                if (kept().holding(id) == null) continue;
                keptText().write(id, r.text, r.etag, clock.getAsLong());
                written++;
            } catch (MediaApi.Refused refused) {
                // Home answered for this one (none, or failed on it): the others are still asked.
                if (refused.status >= 500) health.failed(clock.getAsLong());
                failed++;
            } catch (java.io.IOException unreachable) {
                health.failed(clock.getAsLong());
                failed++;
                reached = false;
                break;
            } catch (Exception notNow) {
                failed++;
            } finally {
                textKeeping.remove(id);
            }
        }
        if (core != null && (written > 0 || failed > 0)) {
            core.shell().note("MEDIA", "keep: text kept " + written + ", unchanged " + same + ", not now " + failed);
        }
        return reached;
    }

    synchronized PendingAnchors anchors() {
        if (anchors == null) anchors = new PendingAnchors(new java.io.File(stateDir(), "pending-anchors.json"));
        return anchors;
    }

    /**
     * One track's text for Now playing: {ok, text, etag, from: kept|warm|network} or {ok,
     * none:true} (home has none, or does not know the item), with {@code routeMissing} when
     * home is older than the route. A kept copy answers at once; with home answering, the
     * route is asked on the worker (If-None-Match its ETag) only to learn a newer text or
     * timing, which is kept in memory and shown at the next open, never under a reader.
     * {@code anchorRefused}: an anchor made here and sent later was refused by home.
     * {@code warm: true} (the phone's preloader, for an item ahead): the same answer and the
     * same keeping, but nothing said once is taken; the item's real open still hears it.
     */
    private Outcome trackText(JSONObject request) throws Exception {
        String id = Json.str(request, "id");
        boolean ahead = request.optBoolean("warm");
        if (!ContentId.valid(id)) return failure(400, "bad_request");
        String key = DetailCache.textKey(id);
        JSONObject warm = details.get(key);
        JSONObject kept = keptText().read(id);
        boolean reachable = !health.down(clock.getAsLong());
        if (kept != null) {
            String keptTag = kept.optString("etag", "");
            // A newer text learnt in the background over this kept one: this open shows it.
            if (warm != null && warm.optJSONObject("text") != null && warm.has("replaces") && keptTag.equals(warm.optString("replaces"))) {
                if (reachable) checkText(id, warm.optString("etag", ""), keptTag);
                return textReply(id, warm, "warm", ahead);
            }
            if (reachable) checkText(id, keptTag, keptTag);
            return textReply(id, kept, "kept", ahead);
        }
        if (warm != null) {
            if (reachable && warm.optJSONObject("text") != null) checkText(id, warm.optString("etag", ""), warm.optString("replaces", null));
            return textReply(id, warm, "warm", ahead);
        }
        JSONObject seen = textSeen.get(id);
        String seenTag = seen == null ? "" : seen.optString("etag", "");
        JSONObject found;
        try {
            MediaApi.TextReply r = api.text(id, seenTag.isEmpty() ? null : seenTag);
            if (r != null && r.notModified && seen != null) found = new JSONObject(seen.toString());
            else found = r == null || r.text == null ? new JSONObject().put("none", true)
                    : new JSONObject().put("text", r.text).put("etag", r.etag);
        } catch (MediaApi.Refused refused) {
            // 404: an unknown item (none), or a home without the route (none, said once by the shell).
            if (refused.status != 404) throw refused;
            found = new JSONObject().put("none", true);
            if (refused.routeMissing) found.put("routeMissing", true);
        } catch (java.io.IOException offline) {
            health.failed(clock.getAsLong());
            // Kept, its text not fetched yet (spec 6.2): the cover, the Text button faded and "Offline ·
            // the text was not kept yet", not a failure. Nothing is remembered: the next open asks again.
            if (kept().holding(id) != null) {
                JSONObject out = Replies.ok().put("from", "kept").put("none", true).put("notKept", true);
                if (!ahead && anchorsRefused.remove(id)) out.put("anchorRefused", true);
                return new Outcome(200, out);
            }
            throw offline;
        }
        health.answered();
        checkDue(id);   // just asked: the background check waits its minute
        remember(id, found);
        flushSoon();
        return textReply(id, found, "network", ahead);
    }

    /** Holds an item's text answer in memory (and, when it is a text, as the last one seen for If-None-Match). */
    private void remember(String id, JSONObject held) {
        details.put(DetailCache.textKey(id), held);
        if (held.optJSONObject("text") != null) textSeen.put(id, held);
    }

    /** How many items' checks are remembered (tests: entries a minute old are dropped). */
    int textCheckedSize() { return textChecked.size(); }

    /** Whether an item's text is due a check with home (and, if so, marks it checked now). Entries a minute old are dropped. */
    private boolean checkDue(String id) {
        long now = clock.getAsLong();
        textChecked.values().removeIf(at -> now - at >= TEXT_CHECK_MS || now < at);
        return textChecked.putIfAbsent(id, now) == null;
    }

    /** {@code ahead}: a warm ask, which leaves the one-time refusal for the item's real open. */
    private Outcome textReply(String id, JSONObject held, String from, boolean ahead) throws Exception {
        JSONObject out = Replies.ok().put("from", from);
        if (held.optJSONObject("text") == null) {
            out.put("none", true);
            if (held.optBoolean("routeMissing")) out.put("routeMissing", true);
        } else {
            out.put("text", held.getJSONObject("text")).put("etag", held.optString("etag", ""));
        }
        if (!ahead && anchorsRefused.remove(id)) out.put("anchorRefused", true);
        return new Outcome(200, out);
    }

    /**
     * An item's text asked of home again on the worker, If-None-Match {@code etag}, at most once
     * a minute: a newer text or timing is held in memory and shown at the next open, never under
     * a reader. {@code replaces}: the kept copy's ETag when there is one (the newer one stands
     * in for it), else null. A 304, or none now, changes nothing.
     */
    private void checkText(String id, String etag, String replaces) {
        if (!checkDue(id)) return;
        ExecutorService w = worker;
        if (w == null) return;
        try {
            w.execute(() -> {
                try {
                    MediaApi.TextReply r = api.text(id, etag == null || etag.isEmpty() ? null : etag);
                    health.answered();
                    if (r == null || r.notModified || r.text == null) return;
                    JSONObject next = new JSONObject().put("text", r.text).put("etag", r.etag);
                    if (replaces != null) next.put("replaces", replaces);
                    remember(id, next);
                } catch (MediaApi.Refused refused) {
                    if (refused.status >= 500) health.failed(clock.getAsLong());
                } catch (java.io.IOException unreachable) {
                    health.failed(clock.getAsLong());
                } catch (Exception notNow) { /* what is held stays */ }
            });
        } catch (java.util.concurrent.RejectedExecutionException stopping) { }
    }

    /**
     * "The reading is here" (spec 4.4): {ok, sent:"now", timing} when home took it,
     * {ok:false, error:"refused", refused:true, why} when home refused it (the shell refits
     * from home's timing), {ok, sent:"queued"} when home could not be reached (sent later).
     */
    private Outcome textAnchor(JSONObject request) throws Exception {
        String id = Json.str(request, "id");
        Object block = request.opt("block"), position = request.opt("positionMs");
        String rev = Json.str(request, "rev");
        if (!ContentId.valid(id) || !(block instanceof Number) || !(position instanceof Number)
                || ((Number) block).intValue() < 0 || ((Number) position).longValue() < 0
                || rev.isEmpty() || rev.length() > 200) return failure(400, "bad_request");
        // An anchor is the household's: an emulator not opted in sends none (EmulatorProgress).
        if (!writesHousehold()) return failure(403, EMULATOR_READ_ONLY);
        JSONObject anchor = new JSONObject().put("id", id).put("block", ((Number) block).intValue())
                .put("positionMs", ((Number) position).longValue()).put("rev", rev).put("observedAt", clock.getAsLong());
        try {
            JSONObject answer = sendAnchor(anchor);
            JSONObject timing = answer.optJSONObject("timing");
            return new Outcome(200, Replies.ok().put("sent", "now").put("timing", timing == null ? JSONObject.NULL : timing));
        } catch (MediaApi.Refused refused) {
            if (refused.status == 409) {
                anchors().sent(id, anchor.getInt("block"));
                return new Outcome(200, Replies.err("refused").put("refused", true).put("why", refused.why));
            }
            // Any other refusal (400, 403, 404): not queued, and its status said so the phone can name it.
            if (refused.status < 500) return new Outcome(refused.status, Replies.err(refused.status == 404 ? "not_found" : "backend_refused")
                    .put("status", refused.status).put("reason", FailureReason.ofStatus(refused.status)));
        } catch (net.kckern.daylight.core.backend.Http.NotSentException notSent) {
            health.failed(clock.getAsLong());
        } catch (java.io.IOException maybeSent) {
            // Sent and not answered in time: home may have taken it. It is queued all the same: home keeps
            // the newest anchor per block, so the same anchor again changes nothing (spec 4.4).
            health.failed(clock.getAsLong());
            anchors().keep(anchor);
            return new Outcome(200, Replies.ok().put("sent", "queued").put("maybeSent", true));
        }
        anchors().keep(anchor);
        return new Outcome(200, Replies.ok().put("sent", "queued"));
    }

    /** Posts one anchor; on success the text held in memory takes home's merged timing and new ETag. */
    private JSONObject sendAnchor(JSONObject anchor) throws Exception {
        String id = anchor.getString("id");
        int block = anchor.getInt("block");
        JSONObject answer = api.textAnchor(id, new JSONObject().put("block", block)
                .put("positionMs", anchor.getLong("positionMs")).put("rev", anchor.getString("rev")));
        health.answered();
        anchors().sent(id, block);
        JSONObject timing = answer == null ? null : answer.optJSONObject("timing");
        // Home took it. What follows only refreshes the text held in memory: nothing in it may turn the anchor into a failure.
        if (timing != null) {
            try {
                JSONObject warm = details.get(DetailCache.textKey(id));
                JSONObject kept = keptText().read(id);
                JSONObject base = warm != null && warm.optJSONObject("text") != null ? warm : kept;
                if (base != null && base.optJSONObject("text") != null) {
                    JSONObject text = new JSONObject(base.getJSONObject("text").toString()).put("timing", timing);
                    JSONObject next = new JSONObject().put("text", text).put("etag", answer.optString("etag", ""));
                    // Over a kept copy, the newer one in memory is what the next open shows (the kept file is refreshed by the keeper).
                    String replaces = kept != null ? kept.optString("etag", "") : (warm != null ? warm.optString("replaces", null) : null);
                    if (replaces != null) next.put("replaces", replaces);
                    remember(id, next);
                }
            } catch (Exception cacheOnly) {
                // the held text stays as it was; the next open asks home (If-None-Match) and learns the new timing
            }
        }
        return answer == null ? new JSONObject() : answer;
    }

    /** Anchors made while home was away, oldest first; a refused one (4xx) is dropped and reported; offline or 5xx stops. */
    private void flushAnchorsOnce() {
        for (JSONObject anchor : anchors().waiting()) {
            String id = anchor.optString("id");
            int block = anchor.optInt("block", -1);
            try {
                sendAnchor(anchor);
            } catch (MediaApi.Refused refused) {
                if (refused.status >= 500) return;
                anchors().sent(id, block);
                if (refused.status == 409) anchorsRefused.add(id);
            } catch (Exception stillOffline) {
                return;
            }
        }
    }

    /** One level of the text library (GET /text/browse/<path>), as home answers it; held a minute, the last answer offline. */
    private Outcome textBrowse(JSONObject request) throws Exception {
        String path = Json.str(request, "path");
        BackendMediaApi.browsePath(path);   // plain segments only (IllegalArgumentException: 400)
        return textLevel(BrowseCache.TEXT_PREFIX + path, () -> api.textBrowse(path));
    }

    private Outcome textLevel(String key, BrowseCache.JsonLoader loader) throws Exception {
        JSONObject answer = cache.getJson(key, clock.getAsLong(), () -> {
            try {
                JSONObject a = loader.load();
                health.answered();
                return a;
            } catch (MediaApi.Refused refused) {
                if (refused.status >= 500) health.failed(clock.getAsLong());
                throw refused;
            } catch (java.io.IOException offline) {
                health.failed(clock.getAsLong());
                throw offline;
            }
        });
        JSONObject out = Replies.ok();
        for (java.util.Iterator<String> k = answer.keys(); k.hasNext(); ) { String key2 = k.next(); out.put(key2, answer.get(key2)); }
        return new Outcome(200, out);
    }

    // ── the one entry for the port and the routes ─────────────────────────────

    Outcome call(JSONObject request) {
        try {
            String op = Json.str(request, "op");
            if ("playlistSources".equals(op)) {
                return new Outcome(200, Replies.ok().put("items", api.audioSources().getJSONArray("items")));
            }
            if ("playlists".equals(op)) return playlists(request);
            if ("browse".equals(op)) return browse(request);
            if ("resolve".equals(op)) return resolve(request);
            if ("event".equals(op)) return event(request);
            if ("action".equals(op)) return action(request);
            if ("search".equals(op)) return search(request);
            if ("lookup".equals(op)) return lookup(request);
            if ("library".equals(op)) return library(request);
            if ("parents".equals(op)) {
                String cid = Json.str(request, "id");
                if (!ContentId.valid(cid)) return failure(400, "bad_request");
                return new Outcome(200, Replies.ok().put("parents", Lookup.parents(api.info(cid), kinds())));
            }
            if ("progress".equals(op)) {
                JSONArray ids = request.optJSONArray("ids");
                java.util.Set<String> want = new java.util.HashSet<>();
                for (int i = 0; ids != null && i < ids.length() && i < 500; i++) if (ContentId.valid(ids.optString(i))) want.add(ids.optString(i));
                return new Outcome(200, Replies.ok().put("progress", Lookup.progress(api.recent(200), want)));
            }
            if ("mark-finished".equals(op)) {
                JSONArray ids = request.optJSONArray("ids");
                boolean finished = request.optBoolean("finished", true);
                int done = 0;
                for (int i = 0; ids != null && i < ids.length() && i < 200; i++) {
                    String cid = ids.optString(i);
                    if (!ContentId.valid(cid)) continue;
                    // An emulator not opted in marks nothing at home (EmulatorProgress).
                    if (!writesHousehold()) continue;
                    api.markWatched(cid, finished);
                    done++;
                }
                for (int i = 0; ids != null && i < ids.length() && i < 200; i++) {
                    if (ContentId.valid(ids.optString(i))) watchingChanged(ids.optString(i), finished);
                }
                cache.invalidatePrefix(BrowseCache.VIDEO_PREFIX);
                return new Outcome(200, Replies.ok().put("marked", done));
            }
            if ("save-playlist".equals(op)) return savePlaylist(request);
            if ("keep".equals(op)) return keep(request);
            if ("kept".equals(op)) return keptList();
            if ("kept-finished".equals(op)) {
                JSONObject recent = api.recent(100);
                health.answered();
                return new Outcome(200, Replies.ok().put("finished", finishedBooks(kept().list(), recent)));
            }
            if ("kept-restore".equals(op)) {
                int groups = kept().restoreGroups(request.optJSONArray("groups"));
                return new Outcome(200, Replies.ok().put("restored", kept().restore(request.optJSONArray("items")))
                        .put("groupsRestored", groups));
            }
            if ("keeps-report".equals(op)) {
                if (inbox != null) inbox.reportKeeps(request.optJSONArray("items") == null ? new JSONArray() : request.optJSONArray("items"));
                return new Outcome(200, Replies.ok());
            }
            if ("inbox-once".equals(op)) {
                // The background job's check with the app closed (KeepJob.INBOX_ID, every 15 min).
                if (inbox == null || !Boolean.TRUE.equals(core.settings().get(PLAY_ON_TARGET))) {
                    return new Outcome(200, Replies.ok().put("status", "off"));
                }
                String result;
                try { inbox.checkOnce(); result = "checked"; }
                catch (PlayInbox.Unauthorized refused) { result = "unauthorized"; }
                catch (PlayInbox.NotServed none) { result = "not served"; }
                catch (Exception unreachable) { result = "unreachable"; health.failed(clock.getAsLong()); }
                core.shell().note("MEDIA", "inbox: background check " + result);
                return new Outcome(200, Replies.ok().put("status", result));
            }
            if ("inbox".equals(op)) {
                return new Outcome(200, Replies.ok().put("status", inbox == null ? "none" : inbox.status())
                        .put("deviceId", inbox == null ? "" : inbox.deviceId()).put("installId", inbox == null ? "" : inbox.installId())
                        .put("homeDown", health.down(clock.getAsLong())));
            }
            if ("playerRules".equals(op)) {
                return new Outcome(200, Replies.ok().put("crossfadeSec", (Integer) core.settings().get(CROSSFADE_SEC))
                        .put("videoBackground", (String) core.settings().get(VIDEO_BACKGROUND))
                        .put("preloadMusic", (Integer) core.settings().get(PRELOAD_MUSIC))
                        .put("preloadLongFormMin", (Integer) core.settings().get(PRELOAD_LONG_FORM_MIN))
                        .put("preloadVideoSec", (Integer) core.settings().get(PRELOAD_VIDEO_SEC))
                        .put("preloadCacheMb", (Integer) core.settings().get(PRELOAD_CACHE_MB))
                        .put("preloadMetered", (String) core.settings().get(PRELOAD_METERED)));
            }
            if ("downloadRules".equals(op)) {
                return new Outcome(200, Replies.ok().put("capMb", (Integer) core.settings().get(DOWNLOAD_CAP_MB))
                        .put("onCellular", Boolean.TRUE.equals(core.settings().get(DOWNLOAD_ON_CELLULAR)))
                        .put("removeFinished", Boolean.TRUE.equals(core.settings().get(REMOVE_FINISHED)))
                        .put("removeFinishedAfterMin", (Integer) core.settings().get(REMOVE_FINISHED_AFTER))
                        .put("autoKeep", !Boolean.FALSE.equals(core.settings().get(AUTO_KEEP)))
                        .put("autoKeepAfterMin", (Integer) core.settings().get(AUTO_KEEP_AFTER))
                        .put("location", (String) core.settings().get(DOWNLOAD_LOCATION)));
            }
            if ("unkeep".equals(op)) {
                String id = Json.str(request, "id");
                if (!ContentId.valid(id)) return failure(400, "bad_request");
                JSONArray orphaned = new JSONArray();
                // From a group's row: the unit leaves the group (kept on its own too, it stays).
                boolean fromGroup = "group".equals(Json.str(request, "from"));
                boolean stays = fromGroup && kept().get(id) != null && kept().get(id).optBoolean("alone", false);
                for (String t : fromGroup ? kept().leaveGroup(id, clock.getAsLong()) : kept().remove(id, clock.getAsLong())) orphaned.put(t);
                return new Outcome(200, Replies.ok().put("orphaned", orphaned).put("stays", stays));
            }
            if ("group-preview".equals(op)) return groupPreview(request, false);
            if ("group-new".equals(op)) return groupPreview(request, true);
            if ("group-save".equals(op)) return groupSave(request);
            if ("group-remove".equals(op)) {
                String id = Json.str(request, "id");
                if (!GroupKeeps.validId(id)) return failure(400, "bad_request");
                int units = kept().unitsOf(id).size();
                JSONArray orphaned = new JSONArray();
                for (String t : kept().removeGroup(id, clock.getAsLong())) orphaned.put(t);
                return new Outcome(200, Replies.ok().put("orphaned", orphaned).put("units", units));
            }
            if ("continue".equals(op)) {
                int limit = Math.max(1, Math.min(20, request.optInt("limit", 8)));
                flushHides();
                Going going;
                boolean offline = false;
                try {
                    going = continueGoing(limit + 4);
                    health.answered();
                } catch (java.io.IOException noHome) {
                    // Home is not there (transport failure, or a 5xx: Refused is an IOException): the books
                    // kept on this phone that it started and that are wholly here. A 4xx, a bug (a
                    // RuntimeException, a bad answer) is not "home is down" and goes on as an error.
                    if (noHome instanceof MediaApi.Refused && ((MediaApi.Refused) noHome).status < 500) throw noHome;
                    health.failed(clock.getAsLong());
                    going = new Going(OfflineContinue.rows(kept().list(), id -> positions().get(id), keptReady(), limit + 4), 0);
                    offline = true;
                }
                // A hide home has not heard yet keeps its card away here (offline, or just tapped).
                JSONArray items = heardHere.patch(hides().filter(going.rows), clock.getAsLong());
                JSONArray cut = new JSONArray();
                for (int i = 0; i < items.length() && i < limit; i++) cut.put(items.get(i));
                return new Outcome(200, Replies.ok().put("items", cut).put("reviewCount", going.reviewCount).put("offline", offline));
            }
            if ("continue-watching".equals(op)) return continueWatching(request);
            if ("media-source-check".equals(op)) return mediaSourceCheck(request);
            if ("plex-session-stop".equals(op)) return plexSessionStop(request);
            if ("continue-review".equals(op)) {
                JSONObject answer = api.continueReview();
                health.answered();
                return new Outcome(200, Replies.ok().put("items", BrowseTree.continueRows(answer, backend, 100)));
            }
            if ("continue-decide".equals(op)) {
                String decision = Json.str(request, "decision");
                boolean all = request.optBoolean("all");
                if (!("keep".equals(decision) || "clear".equals(decision)) || (all && !"clear".equals(decision))) return failure(400, "bad_request");
                String id = Json.str(request, "contentId");
                if (!all && !ContentId.valid(id)) return failure(400, "bad_request");
                if (!writesHousehold()) return failure(403, EMULATOR_READ_ONLY);
                JSONObject answer = api.decideContinueReview(id, all, decision);
                health.answered();
                JSONArray decided = answer.optJSONArray("decided");
                return new Outcome(200, Replies.ok().put("decided", decided == null ? new JSONArray() : decided).put("decision", decision));
            }
            if ("continue-hide".equals(op)) return continueHide(request);
            if ("about".equals(op)) return about(request);
            if ("book-finished".equals(op)) return bookFinished(request);
            if ("track-levels".equals(op)) return trackDetail(request, true);
            if ("track-lyrics".equals(op)) return trackDetail(request, false);
            if ("track-chapters".equals(op)) return trackChapters(request);
            if ("track-text".equals(op)) return trackText(request);
            if ("text-anchor".equals(op)) return textAnchor(request);
            if ("text-browse".equals(op)) return textBrowse(request);
            if ("text-collections".equals(op)) return textLevel(BrowseCache.TEXT_PREFIX + "*collections", api::textCollections);
            if ("share-status".equals(op)) return shareStatus(request);
            if ("share-item-play".equals(op)) return shareItemPlay(request);
            if ("share-retry".equals(op)) return shareRetry(request);
            if ("screens".equals(op)) return new Outcome(200, ScreenRemote.without(screens.screens(), core.deviceId(), InboxIdentity.inboxDeviceId(core.deviceId(), emulator)));
            if ("screen-session".equals(op)) return new Outcome(200, ScreenThumbs.absolutize(screens.session(Json.str(request, "device")), ref -> backend.absolute(ref)));
            // A screen is the household's: an emulator not opted in drives none (EmulatorProgress).
            if ("screen-command".equals(op)) return writesHousehold() ? new Outcome(200, screens.command(request))
                    : failure(403, EMULATOR_READ_ONLY);
            return failure(400, "bad_request");
        } catch (IllegalArgumentException refused) {
            return failure(400, "bad_request");
        } catch (MediaApi.Refused answered) {
            Outcome o = answered.status == 404 ? failure(404, "not_found") : failure(502, "backend_refused");
            return withReason(o, FailureReason.of(answered));
        } catch (IllegalStateException notConfigured) {
            return failure(503, "not_configured");
        } catch (Exception unreachable) {
            return withReason(failure(502, "unreachable"), FailureReason.of(unreachable));
        }
    }

    private static Outcome failure(int status, String code) {
        return new Outcome(status, Replies.err(code));
    }

    /** A failed answer that also says why home did not answer (FailureReason), for the phone's words. */
    private static Outcome withReason(Outcome o, String reason) {
        try { o.body.put("reason", reason); } catch (Exception never) { }
        return o;
    }

    private static Router.Response respond(Outcome o) { return Router.Response.json(o.status, o.body); }

    private Outcome playlists(JSONObject request) throws Exception {
        final int offset = request.optInt("cursor", 0);
        if (offset < 0 || offset > MediaId.MAX_SKIP) throw new IllegalArgumentException("invalid playlist page");
        String source = Json.str(request, "source");
        if (!ContentId.valid(source)) throw new IllegalArgumentException("unknown list source");
        JSONObject result = api.audioLists(source, offset);
        JSONArray entries = result.getJSONArray("items");
        JSONArray playlists = new JSONArray();
        for (int i = 0; i < entries.length(); i++) {
            JSONObject item = entries.optJSONObject(i);
            if (item == null) continue;
            String id = item.optString("id");
            String title = item.optString("title");
            if (ContentId.valid(id) && !title.trim().isEmpty()) {
                JSONObject playlist = new JSONObject().put("contentId", id).put("title", title);
                String art = BrowseTree.art(backend, Json.str(item, "thumbnail"));
                if (art != null) playlist.put("thumbnail", art);
                playlists.put(playlist);
            }
        }
        JSONObject response = Replies.ok().put("items", playlists);
        int next = result.optInt("nextCursor", -1);
        if (next > offset && next <= MediaId.MAX_SKIP) response.put("nextCursor", next);
        return new Outcome(200, response);
    }

    private Outcome browse(JSONObject request) throws Exception {
        final String parent = Json.first(Json.str(request, "parent"), MediaId.ROOT);
        final MediaId id = MediaId.parse(parent);
        if (id.kind == MediaId.Kind.LEAF) throw new IllegalArgumentException("unknown media id");
        final int pageSize = (Integer) core.settings().get(PAGE_SIZE);
        final String videoKind = VideoLevels.of(Json.str(request, "kind"));
        List<MediaNode> nodes;
        JSONObject textSummary = null;
        // A level is one page and, in a long container, an entry that leads to the next.
        // A browser's own paging has nothing further to show.
        if (request.optInt("page", 0) > 0) {
            nodes = new ArrayList<>();
        } else if (videoKind != null && id.kind == MediaId.Kind.CONTAINER) {
            // Movies and Shows: the phone's own pages only (a car sends no kind). Video is never kept,
            // so a level that cannot be read says so; it never shows what is kept instead.
            nodes = cache.get(BrowseCache.VIDEO_PREFIX + videoKind + "|" + parent, clock.getAsLong(), () -> loadVideo(id, videoKind, pageSize));
        } else if (id.kind == MediaId.Kind.ROOT) {
            nodes = BrowseTree.roots((String) core.settings().get(ROOTS));
        } else if (id.kind == MediaId.Kind.CONTAINER && BrowseTree.isTextLevel(id.contentId)) {
            TextPage page = textLevelPage(id, pageSize);
            nodes = page.nodes;
            textSummary = page.summary;
        } else if (!BrowseCache.cacheable(id.kind)) {
            nodes = load(id, pageSize);
        } else {
            nodes = cache.get(parent, clock.getAsLong(), () -> load(id, pageSize));
        }
        JSONArray items = new JSONArray();
        for (MediaNode n : nodes) items.put(n.toJson());
        JSONObject reply = Replies.ok().put("parent", parent).put("items", items);
        // A text level's whole, for a page that shows a part of it (the book header, Resume).
        if (textSummary != null) reply.put("level", textSummary);
        return new Outcome(200, reply);
    }

    /** A video level from home: a library's movies or shows, a show's seasons, a season's episodes (with expand). */
    /** What the phone has listed as video, so a request for it that forgot to say so is still video (VideoIds). */
    private final VideoIds videoIds = new VideoIds();

    private List<MediaNode> loadVideo(MediaId id, String levelKind, int pageSize) throws Exception {
        try {
            JSONObject answer = "season".equals(levelKind) ? api.listExpanded(id.contentId, pageSize, id.skip) : api.list(id.contentId, pageSize, id.skip);
            List<MediaNode> nodes = BrowseTree.paged(BrowseTree.fromVideoList(answer, id.contentId, levelKind, backend), id.contentId, id.skip, pageSize);
            health.answered();
            videoIds.note(id.contentId);
            for (MediaNode n : nodes) {
                try { videoIds.note(MediaId.parse(n.id).contentId); } catch (IllegalArgumentException notAnId) { /* a More row */ }
            }
            return nodes;
        } catch (Exception unreachable) {
            if (unreachable instanceof IllegalArgumentException) throw unreachable;
            if (!(unreachable instanceof MediaApi.Refused) || ((MediaApi.Refused) unreachable).status >= 500) health.failed(clock.getAsLong());
            throw unreachable;
        }
    }

    private List<MediaNode> load(MediaId id, int pageSize) throws Exception {
        if (id.kind == MediaId.Kind.KEPT) return BrowseTree.keptNodes(kept().list(), pageSize, null);
        if (id.kind == MediaId.Kind.CONTAINER) {
            JSONObject k = kept().get(id.contentId);
            if (k != null && health.down(clock.getAsLong())) return BrowseTree.keptTracks(k, 0, pageSize);
        }
        try {
            List<MediaNode> nodes = loadFromHome(id, pageSize);
            health.answered();
            return nodes;
        } catch (Exception unreachable) {
            if (unreachable instanceof IllegalArgumentException) throw unreachable;
            if (unreachable instanceof MediaApi.Refused && ((MediaApi.Refused) unreachable).status < 500) throw unreachable;
            health.failed(clock.getAsLong());
            // Offline: a kept collection opens from the phone, and every other level says
            // what it can show instead of an error: what is on this phone.
            if (id.kind == MediaId.Kind.CONTAINER && kept().get(id.contentId) != null) {
                return BrowseTree.keptTracks(kept().get(id.contentId), 0, pageSize);
            }
            List<JSONObject> k = kept().list();
            if (k.isEmpty()) throw unreachable;
            return BrowseTree.keptNodes(k, pageSize, "Offline: showing what is on this phone");
        }
    }

    private List<MediaNode> loadFromHome(MediaId id, int pageSize) throws Exception {
        List<MediaNode> nodes;
        if (id.kind == MediaId.Kind.CONTINUE) {
            nodes = BrowseTree.continueNodes(hides().filter(continueGoing(8).rows), recentLists().list());
        } else if (id.kind == MediaId.Kind.RECENT) {
            nodes = BrowseTree.fromRecent(api.recent((Integer) core.settings().get(RECENT_LIMIT)), backend);
        } else if (id.kind == MediaId.Kind.CATALOG) {
            nodes = BrowseTree.fromAudioListCatalog(api.rootList(), "", 0, backend);
            nodes.add(new MediaNode(MediaId.container("audio-lists:"), "All playlists", "", null, true, false));
        } else if ("audio-lists:".equals(id.contentId)) {
            return BrowseTree.audioListSources(api.audioSources());
        } else if (id.kind == MediaId.Kind.AUDIO_SOURCE) {
            return BrowseTree.fromAudioListCatalog(api.audioLists(id.contentId, id.skip), id.contentId, id.skip, backend);
        } else if (id.kind == MediaId.Kind.AUDIO_LIST) {
            return BrowseTree.fromAudioQueue(api.queue(id.contentId), id.contentId, id.skip, pageSize, backend);
        } else {
            return BrowseTree.paged(BrowseTree.fromList(api.list(id.contentId, pageSize, id.skip), id.contentId, backend),
                    id.contentId, id.skip, pageSize);
        }
        return nodes.size() > pageSize ? new ArrayList<>(nodes.subList(0, pageSize)) : nodes;
    }

    /** A long part (20 min or more) makes a collection a book: "parts", resumed, finished. */
    static final long BOOK_PART_MS = 20 * 60_000L;
    /** A re-sync never releases more than this share of a list in one pass (a short answer is not a removal). */
    static final double MAX_RELEASE_SHARE = 0.5;

    /**
     * "Keep on this phone": the collection a play belongs to (a c: id as it is; a track's
     * album otherwise), resolved whole. {@code mode}:
     * <ul>
     * <li>preview: what it is, nothing saved ("Keep the book · 14 parts");</li>
     * <li>keep: kept (again) with its tracks, its old removal cancelled;</li>
     * <li>refresh: an existing keep resolved again (re-sync, a retry's fresh URLs); never
     *   brings back a collection removed meanwhile, never releases more than half of a list.</li>
     * </ul>
     * The answer lists the tracks (id, url) and the kind (book, album, playlist).
     */
    /**
     * The phone's Queue → Save as playlist: the queue's content ids in order become a
     * household list (POST /api/v1/media/household/playlists). Ids that are not content ids
     * are left out; the words are a title and item titles only.
     */
    private Outcome savePlaylist(JSONObject request) throws Exception {
        String title = Json.str(request, "title").trim();
        JSONArray items = request.optJSONArray("items");
        if (title.isEmpty() || title.length() > 80 || items == null) return failure(400, "bad_request");
        JSONArray clean = new JSONArray();
        for (int i = 0; i < items.length() && clean.length() < 1000; i++) {
            JSONObject it = items.optJSONObject(i);
            String cid = it == null ? "" : it.optString("id");
            if (!ContentId.valid(cid)) continue;
            clean.put(new JSONObject().put("id", cid).put("title", it.optString("title", "")));
        }
        if (clean.length() == 0) return failure(400, "bad_request");
        if (!writesHousehold()) return failure(403, EMULATOR_READ_ONLY);
        JSONObject made = api.savePlaylist(title, clean);
        return new Outcome(200, Replies.ok().put("id", made.optString("id")).put("title", made.optString("title", title))
                .put("count", made.optInt("count", clean.length())));
    }

    /** What a preview resolved, for the keep that follows it (audit H13). */
    static final class Resolved {
        final String cid, title, art, kind;
        final JSONArray tracks;
        final boolean cut;

        Resolved(String cid, String title, String art, JSONArray tracks, boolean cut, String kind) {
            this.cid = cid; this.title = title; this.art = art; this.tracks = tracks; this.cut = cut; this.kind = kind;
        }
    }

    /** The last previews by requested id, each good for ten minutes and taken once. */
    static final class PreviewMemo {
        static final long FRESH_MS = 600_000;
        private final java.util.LinkedHashMap<String, Object[]> byId = new java.util.LinkedHashMap<>();

        synchronized void put(String id, Resolved r, long now) {
            byId.remove(id);
            byId.put(id, new Object[] { r, now });
            while (byId.size() > 8) byId.remove(byId.keySet().iterator().next());
        }

        synchronized Resolved take(String id, long now) {
            Object[] e = byId.remove(id);
            if (e == null || now - (Long) e[1] > FRESH_MS || now < (Long) e[1]) return null;
            return (Resolved) e[0];
        }
    }

    private final PreviewMemo previewMemo = new PreviewMemo();

    private Outcome keep(JSONObject request) throws Exception {
        String mode = Json.first(Json.str(request, "mode"), "keep");
        String raw = Json.str(request, "id");
        String cid = raw.startsWith("c:") ? raw.substring(2) : raw.startsWith("p:") ? MediaId.parse(raw).contentId : raw;
        if (!ContentId.valid(cid)) return failure(400, "bad_request");
        boolean fromList = raw.startsWith("c:");
        if (!fromList) {
            // A track: keep its album (a book, a record), when the backend names one.
            JSONObject info = api.info(cid);
            if (groupKindOf(info, cid) != null) {
                // The web's "Keep on Phone" of an artist or author arrives as a bare id.
                if ("preview".equals(mode)) {
                    return new Outcome(200, Replies.ok().put("contentId", cid).put("kind", "group")
                            .put("groupKind", groupKindOf(info, cid)).put("title", "").put("tracks", new JSONArray()));
                }
                if ("keep".equals(mode) && !request.optBoolean("auto", false)) return keepWholeGroup(cid, groupKindOf(info, cid));
            }
            JSONObject meta = info == null ? null : info.optJSONObject("metadata");
            String album = meta == null ? "" : meta.optString("albumId", "");
            if (!album.isEmpty()) cid = ContentId.source(cid) + ":" + album;
        }
        if ("refresh".equals(mode) && (kept().get(cid) == null || kept().tombstoned(cid))) return failure(409, "not_kept");
        // An artist or an author is never flattened into one kept item (spec §3.11): a preview
        // says it is a group (the phone opens "Keep all…"); a keep from the web keeps it as one.
        if (!"refresh".equals(mode) && !request.optBoolean("auto", false) && kept().get(cid) == null) {
            String groupKind = groupKindOf(fromList ? safeInfo(cid) : null, cid);
            if (groupKind != null) {
                if ("preview".equals(mode)) {
                    return new Outcome(200, Replies.ok().put("contentId", cid).put("kind", "group").put("groupKind", groupKind)
                            .put("title", "").put("tracks", new JSONArray()));
                }
                return keepWholeGroup(cid, groupKind);
            }
        }
        // Kept automatically while listening (spec §3.10): {auto:true, only:[track ids]}. A
        // manual keep is never turned into an automatic one; a manual Keep of an automatic
        // one makes it manual (the whole collection, never removed by those rules).
        boolean auto = "keep".equals(mode) && request.optBoolean("auto", false);
        JSONObject existing = kept().tombstoned(cid) ? null : kept().get(cid);
        if (auto && existing != null && !KeptCollections.auto(existing)) {
            // Sent at every track change while listening: the texts are asked again once an hour at most.
            keepTexts(existing.optJSONArray("tracks"), cid);
            return new Outcome(200, keepAnswer(cid, existing.optString("title"), existing.optString("art", null),
                    existing.optJSONArray("tracks"), false, existing.optString("kind")).put("manual", true));
        }
        // A manual keep may be scoped too: "Keep this track" ({only:[track id]}, 2026-11-27).
        // It adds to what an earlier scoped keep holds; a whole keep (no only) widens it to all.
        List<String> manualOnly = auto ? java.util.Collections.<String>emptyList() : strings(request.optJSONArray("only"));
        if (!manualOnly.isEmpty() && "keep".equals(mode) && existing != null) {
            List<String> had = KeptCollections.only(existing);
            if (had.isEmpty()) {
                // Already kept whole: nothing narrower to do (its texts are asked again all the same).
                keepTexts(existing.optJSONArray("tracks"));
                return new Outcome(200, keepAnswer(cid, existing.optString("title"), existing.optString("art", null),
                        existing.optJSONArray("tracks"), false, existing.optString("kind")));
            }
            java.util.LinkedHashSet<String> union = new java.util.LinkedHashSet<>(had);
            union.addAll(manualOnly);
            manualOnly = new ArrayList<>(union);
        }
        List<String> scope = auto ? strings(request.optJSONArray("only"))
                : !manualOnly.isEmpty() ? manualOnly
                : "refresh".equals(mode) && !KeptCollections.only(existing).isEmpty() ? KeptCollections.only(existing) : null;
        // The whole list, not a player's 500-track window: a kept playlist is all of it.
        // A keep right after its preview takes the list the preview resolved (audit H13: resolved
        // twice). Only a plain manual keep of the same id within ten minutes; auto, refresh and
        // group units resolve afresh.
        Resolved memo = "keep".equals(mode) && !auto && scope == null && Json.str(request, "group").isEmpty()
                ? previewMemo.take(raw, clock.getAsLong()) : null;
        boolean cut;
        JSONArray tracks;
        String title, art, kind;
        if (memo != null && memo.cid.equals(cid)) {
            cut = memo.cut; tracks = memo.tracks; title = memo.title; art = memo.art; kind = memo.kind;
        } else {
            JSONObject asked = api.queue(cid, false);
            // A talk is kept as its sound alone (spec 6.1, 7.6): the .m4a rendition, never the mp4
            // picture, on every path that comes through here (Keep, automatic keeps, a kept list, a re-sync).
            List<Track> all = withRenditions(QueueMapper.fromAudioQueue(asked, backend, "daylight-" + core.deviceId()));
            // A container of only video is not kept (plays from home): say so, and write nothing.
            if (all.isEmpty() && !QueueMapper.fromQueue(asked, backend, "daylight-" + core.deviceId()).isEmpty()) {
                Outcome none = failure(404, "not_found");
                none.body.put("video", true);
                return none;
            }
            // Home's queue puts a book's heard parts last (its watched/unwatched order, for
            // shows). Kept, a book is in its own order: its first part first, its next part next
            // (a place offline moves on to the part after, never to one home has not heard).
            boolean ordered = false;
            for (Track t : all) ordered |= t.longForm;
            JSONObject listing = null;
            try { listing = api.list(cid, ordered ? Math.min(all.size(), LIST_ORDER_MAX) : 1, 0); }
            catch (Exception unnamed) { /* the first track's album and cover; home's order */ }
            if (ordered) all = inListOrder(all, listing);
            if (scope != null && !scope.isEmpty()) all = scoped(all, scope);
            if (all.isEmpty()) return failure(404, "not_found");
            cut = all.size() > MAX_KEPT_TRACKS;
            if (cut) all = new ArrayList<>(all.subList(0, MAX_KEPT_TRACKS));
            tracks = new JSONArray();
            boolean longParts = false;
            java.util.Set<String> albums = new java.util.HashSet<>();
            for (Track t : all) {
                JSONObject tj = t.toJson();
                // A long part keeps its chapters with it, so they show offline (spec §5).
                if (t.durationMs >= BOOK_PART_MS && all.size() <= 4) {
                    try {
                        JSONObject ch = api.chapters(t.id);
                        if (ch != null) { tj.put("chapters", ch); chaptersSeen.put(t.id, ch); }
                    } catch (Exception noChapters) { /* kept without; a later refresh may add them */ }
                }
                tracks.put(tj);
                if (t.durationMs >= BOOK_PART_MS) longParts = true;
                albums.add(t.album);
            }
            title = all.get(0).album; art = all.get(0).artUrl;
            String listType = "";
            if (listing != null) {
                JSONObject l = listing;
                title = Json.first(Json.str(l, "title"), Json.str(l, "label"), title);
                String image = BrowseTree.art(backend, Json.str(l, "image"));
                if (image != null) art = image;
                listType = Json.first(Json.str(l, "type"), Json.str(l, "itemType"));
            }
            kind = kindOf(longParts, albums.size(), listType);
            // A scoped preview is never the memo a whole keep of the same id would take.
            if ("preview".equals(mode) && scope == null) previewMemo.put(raw, new Resolved(cid, title, art, tracks, cut, kind), clock.getAsLong());
        }
        long now = clock.getAsLong();
        String groupId = auto ? "" : Json.str(request, "group");
        if ("keep".equals(mode) && GroupKeeps.validId(groupId)) {
            // One unit of a kept artist or author (spec §3.11): its own collection, in the group.
            kept().saveUnit(cid, title, art, tracks, now, kind, groupId);
        } else if ("keep".equals(mode)) {
            if (auto) kept().save(cid, title, art, tracks, now, kind, scope);
            else kept().saveManual(cid, title, art, tracks, now, kind, scope);
            if (auto && KeptCollections.auto(existing)) {
                // The window moved on (or a book's one part became the whole book): what it no
                // longer holds is released like a re-sync's removal, so its audio may go.
                java.util.Set<String> fresh = new java.util.HashSet<>(KeptCollections.trackIds(new JSONObject().put("tracks", tracks)));
                List<String> dropped = new ArrayList<>();
                for (String t : KeptCollections.trackIds(existing)) if (!fresh.contains(t)) dropped.add(t);
                kept().release(cid, dropped, now);
            }
        } else if ("refresh".equals(mode)) {
            JSONObject before = kept().get(cid);
            java.util.Set<String> fresh = new java.util.HashSet<>(KeptCollections.trackIds(new JSONObject().put("tracks", tracks)));
            List<String> dropped = new ArrayList<>();
            for (String t : KeptCollections.trackIds(before)) if (!fresh.contains(t)) dropped.add(t);
            int had = KeptCollections.trackIds(before).size();
            if (had > 0 && dropped.size() > had * MAX_RELEASE_SHARE) {
                // Half a list gone at once is more likely a short answer than an edit: keep it all.
                if (core != null) core.shell().note("MEDIA", "keep: download.release_refused (" + dropped.size() + " of " + had + ")");
                keepTexts(before.optJSONArray("tracks"));
                return new Outcome(200, keepAnswer(cid, title, art, before.optJSONArray("tracks"), cut, kind)
                        .put("releaseRefused", dropped.size()));
            }
            if (!kept().refreshIfKept(cid, title, art, tracks, now, kind)) return failure(409, "not_kept");
            kept().release(cid, dropped, now);
        }
        // The text of each chapter, talk, poem and hymn kept goes with it (spec 6.1), fetched after
        // this answer: the keep is ready on its audio, and a text that fails waits for the next sync.
        if ("keep".equals(mode) || "refresh".equals(mode)) keepTexts(tracks);
        JSONObject answer = keepAnswer(cid, title, art, tracks, cut, kind);
        if (auto) answer.put("auto", true);
        String member = KeptCollections.groupOf(kept().get(cid));
        if (!member.isEmpty()) answer.put("group", member);
        return new Outcome(200, answer);
    }

    // ── keeping an artist or an author (spec §3.11) ──────────────────────────

    /**
     * What "Keep all…" on an artist or author would keep, nothing saved: the group (its kind
     * and, when kept before, its switches) and each unit (album or book) with its tracks
     * (id, url: the shell reads the sizes), kind, finished, started, whether the group holds
     * it now and whether it is past the 5000-track cap; in download order (the started book
     * first, then the author's order; albums newest first). {@code onlyNew}: a re-sync of a
     * group that follows; only the units it would add now.
     */
    private Outcome groupPreview(JSONObject request, boolean onlyNew) throws Exception {
        String raw = Json.str(request, "id");
        String gid = raw.startsWith("c:") ? raw.substring(2) : raw;
        if (!GroupKeeps.validId(gid)) return failure(400, "bad_request");
        JSONObject saved = kept().group(gid);
        if (onlyNew && (saved == null || !saved.optBoolean("follow", false))) {
            return new Outcome(200, Replies.ok().put("units", new JSONArray()));
        }
        JSONObject first = api.list(gid, 100, 0);
        JSONArray items = first == null ? null : first.optJSONArray("items");
        JSONArray all = new JSONArray();
        for (int i = 0; items != null && i < items.length(); i++) all.put(items.get(i));
        int total = first == null ? 0 : first.optInt("total", all.length());
        for (int skip = all.length(); skip < Math.min(total, GroupKeeps.MAX_UNITS) && items != null && items.length() > 0; skip = all.length()) {
            JSONObject more = api.list(gid, 100, skip);
            items = more == null ? null : more.optJSONArray("items");
            for (int i = 0; items != null && i < items.length(); i++) all.put(items.get(i));
        }
        List<JSONObject> units = GroupKeeps.unitsOf(all);
        if (units.isEmpty()) return failure(404, "not_found");
        java.util.Set<String> held = new java.util.HashSet<>(kept().unitsOf(gid));
        if (onlyNew) {
            java.util.Set<String> elsewhere = new java.util.HashSet<>();
            for (JSONObject k : kept().list()) if (!gid.equals(KeptCollections.groupOf(k))) elsewhere.add(k.optString("contentId"));
            List<String> listed = new ArrayList<>();
            for (JSONObject u : units) listed.add(u.optString("contentId"));
            java.util.Set<String> fresh = new java.util.HashSet<>(GroupKeeps.newUnits(listed, held, KeptCollections.excluded(saved), elsewhere));
            List<JSONObject> keep = new ArrayList<>();
            for (JSONObject u : units) if (fresh.contains(u.optString("contentId"))) keep.add(u);
            units = keep;
            if (units.isEmpty()) return new Outcome(200, Replies.ok().put("units", new JSONArray()));
        }
        // Each unit's tracks, four at a time (an author of 36 books answers in seconds).
        java.util.concurrent.ExecutorService pool = java.util.concurrent.Executors.newFixedThreadPool(4);
        List<java.util.concurrent.Future<List<Track>>> queued = new ArrayList<>();
        for (JSONObject u : units) {
            String uid = u.optString("contentId");
            queued.add(pool.submit(() -> QueueMapper.fromAudioQueue(api.queue(uid, false), backend, "daylight-" + core.deviceId())));
        }
        java.util.Set<String> allTracks = new java.util.HashSet<>();
        List<List<Track>> tracksOf = new ArrayList<>();
        try {
            for (java.util.concurrent.Future<List<Track>> f : queued) {
                List<Track> ts;
                try { ts = f.get(30, java.util.concurrent.TimeUnit.SECONDS); } catch (Exception one) { ts = new ArrayList<>(); }
                tracksOf.add(ts);
                for (Track t : ts) allTracks.add(t.id);
            }
        } finally {
            pool.shutdownNow();
        }
        JSONObject progress = null;
        try { progress = Lookup.progress(api.recent(500), allTracks); } catch (Exception unknown) { /* none finished */ }
        List<String> kinds = new ArrayList<>();
        List<JSONObject> out = new ArrayList<>();
        for (int i = 0; i < units.size(); i++) {
            JSONObject u = units.get(i);
            List<Track> ts = tracksOf.get(i);
            if (ts.isEmpty()) continue;
            boolean longParts = false;
            java.util.Set<String> albums = new java.util.HashSet<>();
            JSONArray tj = new JSONArray();
            List<String> ids = new ArrayList<>();
            for (Track t : ts) {
                if (t.durationMs >= BOOK_PART_MS || t.longForm) longParts = true;
                albums.add(t.album);
                tj.put(new JSONObject().put("id", t.id).put("url", t.url));
                ids.add(t.id);
            }
            String kind = kindOf(longParts, albums.size(), "");
            kinds.add(kind);
            String art = BrowseTree.art(backend, u.optString("image"));
            if (art == null && !ts.isEmpty()) art = ts.get(0).artUrl;
            JSONObject o = new JSONObject().put("contentId", u.optString("contentId")).put("title", u.optString("title"))
                    .put("year", u.optInt("year")).put("index", u.optInt("index")).put("kind", kind).put("tracks", tj)
                    .put("count", ts.size()).put("finished", GroupKeeps.finished(ids, progress))
                    .put("started", GroupKeeps.started(ids, progress)).put("held", held.contains(u.optString("contentId")));
            if (art != null) o.put("art", art);
            out.add(o);
        }
        String gkind = GroupKeeps.groupKind(Json.first(Json.str(request, "kind"), saved == null ? "" : saved.optString("kind")), kinds);
        out = GroupKeeps.ordered(out, gkind);
        List<Integer> counts = new ArrayList<>();
        for (JSONObject o : out) counts.add(o.optInt("count"));
        int within = GroupKeeps.withinCap(counts, MAX_KEPT_TRACKS);
        int tracks = 0;
        JSONArray unitsJson = new JSONArray();
        for (int i = 0; i < out.size(); i++) {
            tracks += out.get(i).optInt("count");
            if (i >= within) out.get(i).put("overCap", true);
            unitsJson.put(out.get(i));
        }
        String title = Json.first(Json.str(first, "title"), Json.str(first, "label"), saved == null ? "" : saved.optString("title"));
        String gart = BrowseTree.art(backend, Json.str(first, "image"));
        JSONObject group = new JSONObject().put("id", gid).put("title", title).put("kind", gkind)
                .put("follow", saved == null ? GroupKeeps.AUTHOR.equals(gkind) : saved.optBoolean("follow"))
                .put("removeFinished", saved == null ? GroupKeeps.AUTHOR.equals(gkind) : saved.optBoolean("removeFinished"))
                .put("kept", saved != null);
        if (gart != null) group.put("art", gart);
        health.answered();
        return new Outcome(200, Replies.ok().put("group", group).put("units", unitsJson).put("totalTracks", tracks)
                .put("cap", MAX_KEPT_TRACKS).put("withinCap", within));
    }

    private JSONObject safeInfo(String cid) {
        try { return api.info(cid); } catch (Exception unknown) { return null; }
    }

    /** "artist" or "author" when {@code info} names an artist (an author is an artist of an audiobook library); null otherwise. */
    static String groupKindOf(JSONObject info, String cid) {
        if (info == null) return null;
        JSONObject meta = info.optJSONObject("metadata");
        String type = Json.first(Json.str(info, "type"), meta == null ? "" : Json.str(meta, "type")).toLowerCase(java.util.Locale.ROOT);
        if (!"artist".equals(type) && !"author".equals(type)) return null;
        String library = Json.first(Json.str(info, "librarySectionTitle"), meta == null ? "" : Json.str(meta, "librarySectionTitle"))
                .toLowerCase(java.util.Locale.ROOT);
        return "author".equals(type) || library.contains("book") ? GroupKeeps.AUTHOR : GroupKeeps.ARTIST;
    }

    /**
     * A keep of a whole artist or author without the sheet (from the web): the group with its
     * defaults, every unit not finished and within the cap kept as its own item; the phone's
     * sync then sizes and downloads each under the usual rules.
     */
    private Outcome keepWholeGroup(String gid, String kind) throws Exception {
        Outcome p = groupPreview(new JSONObject().put("id", gid).put("kind", kind), false);
        if (p.status != 200) return p;
        JSONObject group = p.body.getJSONObject("group");
        JSONArray units = p.body.getJSONArray("units");
        JSONArray chosen = new JSONArray(), listed = new JSONArray();
        for (int i = 0; i < units.length(); i++) {
            JSONObject u = units.getJSONObject(i);
            listed.put(u.optString("contentId"));
            if (!u.optBoolean("finished") && !u.optBoolean("overCap")) chosen.put(u.optString("contentId"));
        }
        groupSave(new JSONObject().put("group", group).put("chosen", chosen).put("listed", listed));
        int kept = 0;
        for (int i = 0; i < chosen.length(); i++) {
            Outcome o = keep(new JSONObject().put("id", "c:" + chosen.getString(i)).put("mode", "keep").put("group", gid));
            if (o.status == 200) kept++;
        }
        if (core != null) core.shell().note("MEDIA", "keep: group kept from a bare id (" + kept + " of " + chosen.length() + " units)");
        return new Outcome(200, Replies.ok().put("contentId", gid).put("title", group.optString("title")).put("kind", "group")
                .put("group", gid).put("units", kept).put("tracks", new JSONArray()));
    }

    /**
     * The group's record after "Keep all…" or Choose…: its switches, and the units left out
     * (listed and not chosen) so a re-sync never brings them back. The units themselves are
     * kept one by one by the shell (keep with {@code group}), in download order.
     */
    private Outcome groupSave(JSONObject request) throws Exception {
        JSONObject in = request.optJSONObject("group");
        String gid = in == null ? "" : Json.str(in, "id");
        if (!GroupKeeps.validId(gid)) return failure(400, "bad_request");
        JSONObject before = kept().group(gid);
        List<String> chosen = strings(request.optJSONArray("chosen"));
        List<String> listed = strings(request.optJSONArray("listed"));
        java.util.Set<String> excluded = GroupKeeps.excludedAfter(KeptCollections.excluded(before), listed, chosen);
        String kind = GroupKeeps.groupKind(Json.str(in, "kind"), new ArrayList<>());
        JSONObject g = new JSONObject().put("id", gid).put("title", Json.str(in, "title")).put("kind", kind)
                .put("follow", in.optBoolean("follow", GroupKeeps.AUTHOR.equals(kind)))
                .put("removeFinished", GroupKeeps.AUTHOR.equals(kind) && in.optBoolean("removeFinished", true))
                .put("keptAt", clock.getAsLong()).put("excluded", new JSONArray(new java.util.TreeSet<>(excluded)));
        if (!Json.str(in, "art").isEmpty()) g.put("art", Json.str(in, "art"));
        kept().putGroup(g);
        // Units the group held and the person now unchecked: they leave it.
        JSONArray orphaned = new JSONArray();
        int left = 0;
        java.util.Set<String> keep = new java.util.HashSet<>(chosen);
        for (String uid : kept().unitsOf(gid)) {
            if (keep.contains(uid) || !listed.contains(uid)) continue;
            for (String t : kept().leaveGroup(uid, clock.getAsLong())) orphaned.put(t);
            left++;
        }
        return new Outcome(200, Replies.ok().put("group", kept().group(gid)).put("orphaned", orphaned).put("left", left)
                .put("new", before == null));
    }

    /** The most entries of a collection's own listing read to put its parts in order. */
    static final int LIST_ORDER_MAX = 500;

    /**
     * {@code all} in the order of the collection's own listing (a book's parts as the book has
     * them); tracks the listing does not name keep their place after those it does. Unchanged
     * without a listing.
     */
    static List<Track> inListOrder(List<Track> all, JSONObject listing) {
        JSONArray items = listing == null ? null : listing.optJSONArray("items");
        if (items == null || items.length() == 0) return all;
        java.util.Map<String, Integer> at = new java.util.HashMap<>();
        for (int i = 0; i < items.length(); i++) {
            JSONObject it = items.optJSONObject(i);
            String id = it == null ? "" : Json.first(Json.str(it, "id"), Json.str(it, "contentId"));
            if (!id.isEmpty()) at.putIfAbsent(id, i);
        }
        List<Track> out = new ArrayList<>(all);
        // Stable: the unnamed stay in home's order, after the named.
        out.sort((a, b) -> Integer.compare(at.getOrDefault(a.id, Integer.MAX_VALUE), at.getOrDefault(b.id, Integer.MAX_VALUE)));
        return out;
    }

    /**
     * The tracks of a collection an automatic keep holds: those named in {@code only}, in the
     * collection's own play order (the shell downloads the current part first).
     */
    static List<Track> scoped(List<Track> all, List<String> only) {
        java.util.Set<String> want = new java.util.HashSet<>(only);
        List<Track> out = new ArrayList<>();
        for (Track t : all) if (want.contains(t.id)) out.add(t);
        return out;
    }

    private static List<String> strings(JSONArray a) {
        List<String> out = new ArrayList<>();
        for (int i = 0; a != null && i < a.length(); i++) if (ContentId.valid(a.optString(i))) out.add(a.optString(i));
        return out;
    }

    /**
     * The kept books home says are finished: a book is linear, so it is finished when its last
     * part is (marked finished, or heard to 97 %). Only books; an album is never "finished".
     */
    static JSONArray finishedBooks(List<JSONObject> kept, JSONObject recent) {
        java.util.Map<String, JSONObject> byId = new java.util.HashMap<>();
        JSONArray items = recent == null ? null : recent.optJSONArray("items");
        for (int i = 0; items != null && i < items.length(); i++) {
            JSONObject it = items.optJSONObject(i);
            if (it != null) byId.putIfAbsent(Json.str(it, "contentId"), it);
        }
        JSONArray out = new JSONArray();
        for (JSONObject k : kept) {
            if (!"book".equals(k.optString("kind"))) continue;
            List<String> ids = KeptCollections.trackIds(k);
            if (ids.isEmpty()) continue;
            JSONObject last = byId.get(ids.get(ids.size() - 1));
            if (last == null) continue;
            long played = last.optLong("playhead", 0), duration = last.optLong("duration", 0);
            if (last.optBoolean("finished") || (duration > 0 && played >= duration * 0.97)) out.put(k.optString("contentId"));
        }
        return out;
    }

    /** book (long parts), playlist (a list of several albums, or a playlist), or album. */
    static String kindOf(boolean longParts, int albums, String listType) {
        String t = listType == null ? "" : listType.toLowerCase(java.util.Locale.ROOT);
        if (longParts || t.contains("audiobook") || t.contains("book")) return "book";
        if (t.contains("playlist") || albums > 1) return "playlist";
        return "album";
    }

    private JSONObject keepAnswer(String cid, String title, String art, JSONArray tracks, boolean cut, String kind) throws Exception {
        JSONObject out = Replies.ok().put("contentId", cid).put("title", title == null ? "" : title).put("tracks", tracks)
                .put("cut", cut).put("kind", kind)
                .put("capMb", core == null ? 4096 : (Integer) core.settings().get(DOWNLOAD_CAP_MB))
                .put("onCellular", core != null && Boolean.TRUE.equals(core.settings().get(DOWNLOAD_ON_CELLULAR)));
        if (art != null) out.put("art", art);
        return out;
    }

    private Outcome keptList() throws Exception {
        JSONArray items = new JSONArray();
        for (JSONObject k : kept().list()) {
            JSONArray tracks = new JSONArray();
            long textBytes = 0;
            JSONArray held = k.optJSONArray("tracks");
            for (int i = 0; held != null && i < held.length(); i++) {
                JSONObject t = held.optJSONObject(i);
                if (t == null) continue;
                tracks.put(keptAsSound(t));
                if (Track.isTextKind(t.optString("textKind"))) textBytes += keptText().bytes(t.optString("id"));
            }
            JSONObject o = new JSONObject().put("contentId", k.optString("contentId")).put("title", k.optString("title"))
                    .put("tracks", tracks).put("keptAt", k.optLong("keptAt"));
            // The kept size line counts the text (spec 11).
            if (textBytes > 0) o.put("textBytes", textBytes);
            if (k.has("art")) o.put("art", k.optString("art"));
            if (!k.optString("kind").isEmpty()) o.put("kind", k.optString("kind"));
            if (KeptCollections.auto(k)) {
                o.put("auto", true);
                List<String> only = KeptCollections.only(k);
                if (!only.isEmpty()) o.put("only", new JSONArray(only));
            }
            if (!KeptCollections.groupOf(k).isEmpty()) {
                o.put("group", KeptCollections.groupOf(k));
                if (k.optBoolean("alone", false)) o.put("alone", true);
            }
            items.put(o);
        }
        JSONArray groups = new JSONArray();
        for (JSONObject g : kept().groups()) groups.put(g);
        // Only these tracks' audio may be deleted: ones an explicit removal released. While a
        // kept file could not be read, nothing may be (the shell is told why).
        JSONArray deletable = new JSONArray();
        List<String> bad = kept().quarantined();
        if (bad.isEmpty()) {
            java.util.Set<String> released = kept().deletable();
            for (String t : released) deletable.put(t);
            // A track's kept text goes by the audio's own rule, and by no other (spec 6.1).
            int gone = keptText().forget(released);
            if (gone > 0 && core != null) core.shell().note("MEDIA", "keep: text removed with its audio (" + gone + ")");
        }
        return new Outcome(200, Replies.ok().put("items", items).put("deletable", deletable)
                .put("quarantined", new JSONArray(bad)).put("groups", groups));
    }

    /** The flush, on the caller's thread (tests). */
    void flushPendingNow() { flushPending(); }

    /**
     * Sends progress kept while offline, oldest first; stops at the first that still cannot
     * go. One the backend calls stale (it has newer progress, from another player) is
     * dropped, not retried, and the phone's own resume point takes the backend's.
     */
    private void flushPending() {
        if (!flushing.compareAndSet(false, true)) return;   // one flush at a time: no double posts
        try { flushPendingOnce(); } finally { flushing.set(false); }
    }

    /** How long a play of a kept item waits for home's word on where it was. */
    static final long PLACE_WAIT_MS = 500;

    /**
     * A kept collection answered from the phone, with the request's own choices (a picked
     * track, shuffle), and the place: the phone's, unless home answers within a second with
     * a place and the phone has nothing unsent for it (home then knows the newer one: it was
     * heard on another screen). A late or absent answer updates the phone's places in the
     * background for the next play.
     */
    private Resolver.Resolved keptFirst(Resolver.Resolved offline, JSONObject request) {
        List<Track> tracks = new ArrayList<>(offline.tracks);
        int start = offline.startIndex;
        long at = offline.startPositionMs;
        int asked = request.optInt("startIndex", -1);
        if (request.optBoolean("shuffle")) {
            java.util.Collections.shuffle(tracks);
            start = 0;
            at = 0;
        } else if (request.optBoolean("explicitPosition") && asked >= 0 && asked < tracks.size()) {
            start = asked;
            at = 0;
        } else if (!health.down(clock.getAsLong())) {
            String id = tracks.get(start).id;
            HomePlace home = homePlace(id);
            if (home != null && pending().get(id) == null) {
                long dur = tracks.get(start).durationMs;
                at = dur > 0 && home.seconds * 1000 >= dur - 1000 ? 0 : home.seconds * 1000;
                // Home's place, with home's time when its row says one (else none: no step back).
                tracks.set(start, tracks.get(start).withId(id));
                tracks.get(start).lastPlayedAtMs = home.lastPlayedAtMs;
            }
        }
        flushSoon();
        return new Resolver.Resolved(tracks, start, Math.max(0, at), true);
    }

    /** Home's place for an item: seconds, and when it was heard (epoch ms; 0 when its row does not say, with an offset). */
    static final class HomePlace {
        final long seconds;
        final long lastPlayedAtMs;

        HomePlace(long seconds, long lastPlayedAtMs) {
            this.seconds = seconds;
            this.lastPlayedAtMs = lastPlayedAtMs;
        }
    }

    /**
     * Home's place for one item in seconds, if it answers within {@link #PLACE_WAIT_MS};
     * null otherwise. A later answer is kept as the phone's place for the next play.
     */
    private HomePlace homePlace(String contentId) {
        if (Ephemeral.isShare(contentId)) return null;
        java.util.concurrent.CompletableFuture<HomePlace> f = java.util.concurrent.CompletableFuture.supplyAsync(() -> {
            try {
                JSONObject recent = api.recent(100);
                health.answered();
                JSONArray items = recent == null ? null : recent.optJSONArray("items");
                for (int i = 0; items != null && i < items.length(); i++) {
                    JSONObject it = items.optJSONObject(i);
                    if (it == null || !contentId.equals(Json.str(it, "contentId"))) continue;
                    long seconds = it.optLong("playhead", -1);
                    if (seconds >= 0 && pending().get(contentId) == null) {
                        positions().keep(new JSONObject().put("assetId", contentId).put("seconds", seconds)
                                .put("observedAt", clock.getAsLong()).put("fromHome", true));
                    }
                    return seconds >= 0 ? new HomePlace(seconds, QueueMapper.lastPlayedAtMs(it)) : null;
                }
                return null;
            } catch (Exception unreachable) {
                health.failed(clock.getAsLong());
                return null;
            }
        });
        try { return f.get(PLACE_WAIT_MS, java.util.concurrent.TimeUnit.MILLISECONDS); }
        catch (Exception notInTime) { return null; }
    }

    /** Off the caller's thread: a play never waits on old reports going out. */
    private void flushSoon() {
        ExecutorService w = worker;
        if (w != null && (!pending().waiting().isEmpty() || !anchors().isEmpty())) {
            try { w.execute(this::flushPending); } catch (java.util.concurrent.RejectedExecutionException stopping) { }
        }
    }

    /**
     * A place heard on this phone and not yet sent is newer than anything home knows of
     * this phone's listening: a play resumes from it (home keeps the newer of the two when it
     * arrives). A position the person picked is left alone.
     */
    private Resolver.Resolved newerUnsent(Resolver.Resolved r, boolean explicitPosition) {
        if (explicitPosition || r == null || r.tracks.isEmpty() || r.startIndex < 0 || r.startIndex >= r.tracks.size()) return r;
        JSONObject unsent = pending().get(r.tracks.get(r.startIndex).id);
        if (unsent == null) return r;
        long ms = Math.max(0, unsent.optLong("seconds", 0)) * 1000;
        long dur = r.tracks.get(r.startIndex).durationMs;
        if (ms <= 0 || (dur > 0 && ms >= dur - 1000)) return r;
        // The phone's place, with the time the phone heard it (the shell's step back, spec 5.9).
        List<Track> tracks = new ArrayList<>(r.tracks);
        Track start = tracks.get(r.startIndex).withId(tracks.get(r.startIndex).id);
        start.lastPlayedAtMs = Math.max(0, unsent.optLong("observedAt", 0));
        tracks.set(r.startIndex, start);
        return new Resolver.Resolved(tracks, r.startIndex, ms, r.selectionResolved);
    }

    private void flushPendingOnce() {
        // An emulator not opted in sends nothing it kept from before (EmulatorProgress).
        if (!writesHousehold()) return;
        if (flushProgressOnce()) flushAnchorsOnce();
    }

    /** Sends the waiting play reports, oldest first; false when one still cannot go (offline, 5xx). */
    private boolean flushProgressOnce() {
        for (JSONObject body : pending().waiting()) {
            try {
                body.put("sentAt", clock.getAsLong());
                answered(body, api.log(body));
                pending().sent(body.optString("assetId"));
            } catch (MediaApi.Refused refused) {
                // A 4xx is a refusal to keep it: it will never be accepted. A 5xx: later.
                if (refused.status < 500) { pending().sent(body.optString("assetId")); continue; }
                return false;
            } catch (Exception stillOffline) {
                return false;
            }
        }
        return true;
    }

    /** Whether play/log said the report was older than what it has. */
    static boolean stale(JSONObject answer) {
        if (answer == null) return false;
        if (answer.optBoolean("stale", false)) return true;
        JSONObject r = answer.optJSONObject("response");
        return r != null && r.optBoolean("stale", false);
    }

    /** The newer position the backend holds, in seconds, when a stale answer says it; -1 otherwise. */
    static long serverSeconds(JSONObject answer) {
        JSONObject r = answer == null ? null : answer.optJSONObject("response");
        for (JSONObject o : new JSONObject[] { r, answer }) {
            if (o == null) continue;
            for (String key : new String[] { "seconds", "playhead", "currentSeconds" }) {
                if (o.has(key) && o.optLong(key, -1) >= 0) return o.optLong(key);
            }
        }
        return -1;
    }

    /** A stale answer: the phone's offline resume point follows the backend's newer one. */
    private void answered(JSONObject body, JSONObject answer) {
        if (!stale(answer)) return;
        long seconds = serverSeconds(answer);
        try {
            if (seconds >= 0) positions().keep(new JSONObject(body.toString()).put("seconds", seconds)
                    .put("observedAt", clock.getAsLong()));
        } catch (Exception ignored) { }
        if (core != null) core.shell().note("MEDIA", "play/log: newer progress on home for " + body.optString("assetId") + "; this report dropped");
    }

    private Outcome resolve(JSONObject request) throws Exception {
        JSONArray ids = request.optJSONArray("ids");
        if (ids == null || ids.length() == 0) throw new IllegalArgumentException("body needs 'ids'");
        List<String> mediaIds = new ArrayList<>();
        for (int i = 0; i < ids.length(); i++) {
            Object id = ids.opt(i);
            mediaIds.add(id instanceof String ? (String) id : null);
        }
        long began = android.os.SystemClock.elapsedRealtime();
        // Asked as video, or an id this phone listed as video (the audio-only profile would give mp3 renditions of it).
        final boolean asVideo = request.optBoolean("video") || videoIds.any(mediaIds);
        Resolver.Resolved r = null;
        Resolver.Resolved offline = mediaIds.size() == 1 ? Offline.resolve(mediaIds.get(0), kept(), positions()) : null;
        // A kept item plays from the phone first, always: home is asked only for its place
        // (a moment, then in the background), never waited on for the tracks.
        if (offline != null) r = keptFirst(offline, request);
        if (r == null) {
            try {
                r = Resolver.resolve(mediaIds, request.optInt("startIndex", -1), request.optBoolean("explicitPosition"),
                        queueCache(), backend, "daylight-" + core.deviceId(), request.optBoolean("shuffle"),
                        asVideo);
                health.answered();
                r = newerUnsent(r, request.optBoolean("explicitPosition"));
                flushSoon();
            } catch (Exception unreachable) {
                // No backend (no network, a restart): a collection kept on this phone plays from here.
                // A bad request or a 404 is an answer, not an outage.
                if (unreachable instanceof IllegalArgumentException) throw unreachable;
                if (unreachable instanceof MediaApi.Refused && ((MediaApi.Refused) unreachable).status < 500) throw unreachable;
                health.failed(clock.getAsLong());
                if (offline == null) throw unreachable;
                r = offline;
            }
        }
        // The person hid a talk's picture: its sound alone (the .m4a rendition), decided at this start only (spec 7.5).
        // A kept talk is always its rendition: the phone plays its own copy (kept under the content id's key).
        if (request.optBoolean("talkAudio")) r = withRenditions(r);
        else if (anyPicture(r)) {
            final java.util.Set<String> keptIds = keptTrackIds();
            r = withRenditions(r, t -> keptIds.contains(t.id));
        }
        // A metered link caps a Plex video (a cap makes the server transcode, so never on any other link).
        if (request.optBoolean("metered")) {
            List<Track> capped = new ArrayList<>();
            for (Track t : r.tracks) {
                String url = t.video ? QualityParams.rewrite(t.url, t.id, true, "daylight-" + core.deviceId()) : t.url;
                capped.add(!t.video || url == null || url.equals(t.url) ? t : t.withHlsUrl(url));
            }
            r = new Resolver.Resolved(capped, r.startIndex, r.startPositionMs, r.selectionResolved);
        }
        JSONArray tracks = new JSONArray();
        for (Track t : r.tracks) tracks.put(t.toJson());
        try {
            String cache = queueCache == null ? "" : queueCache.last;
            android.util.Log.i("Daylight-Media", "play answered " + (offline != null ? "from the phone" : "by home") + " in "
                    + (android.os.SystemClock.elapsedRealtime() - began) + " ms" + (cache.isEmpty() ? "" : ", list " + cache));
        } catch (Throwable jvmTest) { /* no android.util.Log in a JVM test */ }
        String first = mediaIds.isEmpty() ? null : mediaIds.get(0);
        if (first != null && first.startsWith("c:") && !r.tracks.isEmpty()) rememberList(first.substring(2));
        return new Outcome(200, Replies.ok().put("tracks", tracks).put("startIndex", r.startIndex)
                .put("startPositionMs", r.startPositionMs).put("selectionResolved", r.selectionResolved));
    }

    /** Every talk's picture swapped for its sound alone (Track.withRendition); anything else as it is. */
    static Resolver.Resolved withRenditions(Resolver.Resolved r) {
        return withRenditions(r, t -> true);
    }

    /** The talks {@code swap} names swapped for their sound alone; everything else as it is. */
    static Resolver.Resolved withRenditions(Resolver.Resolved r, java.util.function.Predicate<Track> swap) {
        List<Track> out = new ArrayList<>(r.tracks.size());
        for (Track t : r.tracks) out.add(t.picture && swap.test(t) ? t.withRendition() : t);
        return new Resolver.Resolved(out, r.startIndex, r.startPositionMs, r.selectionResolved);
    }

    /** Every talk in a list as its sound alone (what Keep downloads); anything else as it is. */
    static List<Track> withRenditions(List<Track> tracks) {
        List<Track> out = new ArrayList<>(tracks.size());
        for (Track t : tracks) out.add(t.picture ? t.withRendition() : t);
        return out;
    }

    /**
     * A kept track as the shell should download it: one kept as a talk's picture (a record written
     * before talks were kept by their sound, or restored from the shell) is answered as its
     * rendition, so the shell finds its copy stale and fetches the sound (KeepRules.staleCopy).
     */
    static JSONObject keptAsSound(JSONObject t) throws org.json.JSONException {
        if (t == null || !t.optBoolean("picture", false)) return t;
        JSONObject o = new JSONObject(t.toString());
        o.remove("picture");
        o.put("url", Track.renditionUrl(t.optString("url"))).put("mime", "audio/mp4");
        return o;
    }

    static boolean anyPicture(Resolver.Resolved r) {
        for (Track t : r.tracks) if (t.picture) return true;
        return false;
    }

    /** Every track id of every collection kept on this phone (asked only when a resolve holds a talk's picture). */
    private java.util.Set<String> keptTrackIds() {
        java.util.Set<String> ids = new java.util.HashSet<>();
        try {
            for (JSONObject c : kept().list()) ids.addAll(KeptCollections.trackIds(c));
        } catch (RuntimeException unreadable) { /* nothing known kept: the picture stays */ }
        return ids;
    }

    private QueueCache queueCache;
    private MediaApi queueCacheFor;
    private final java.util.concurrent.ExecutorService queueRefresher = java.util.concurrent.Executors.newSingleThreadExecutor(r -> {
        Thread t = new Thread(r, "daylight-queue-refresh");
        t.setDaemon(true);
        return t;
    });

    /** Music lists' last answers, played at once while home is asked again (QueueCache). */
    private synchronized MediaApi queueCache() {
        if (queueCache == null || queueCacheFor != api) {
            queueCacheFor = api;
            queueCache = new QueueCache(api, new java.io.File(stateDir(), "queue-cache"), queueRefresher, System::currentTimeMillis);
        }
        queueCache.last = "";
        return queueCache;
    }

    private RecentLists recentLists;
    private PlayInbox inbox;
    private final java.util.concurrent.ExecutorService listNamer = java.util.concurrent.Executors.newSingleThreadExecutor(r -> {
        Thread t = new Thread(r, "daylight-recent-lists");
        t.setDaemon(true);
        return t;
    });

    /** The lists played lately, kept with the payload's state; in memory only where there is none (tests). */
    private java.io.File stateDir;
    /** Where the payload keeps small state (payloads/state), or a temp dir without one (tests). */
    synchronized java.io.File stateDir() {
        if (stateDir != null) return stateDir;
        java.io.File dir = null;
        try {
            Object payloadDir = core == null ? null : core.shell().payloadDir();
            if (payloadDir instanceof java.io.File) dir = net.kckern.daylight.api.PayloadState.dir((java.io.File) payloadDir);
        } catch (RuntimeException none) { /* no state dir */ }
        if (dir == null) {
            try { dir = java.nio.file.Files.createTempDirectory("media-state").toFile(); }
            catch (java.io.IOException e) { dir = new java.io.File(System.getProperty("java.io.tmpdir")); }
        }
        stateDir = dir;
        return dir;
    }

    /** The most tracks one kept collection holds; a longer list is kept to here and says so. */
    static final int MAX_KEPT_TRACKS = 5000;
    /** Media calls give up connecting after this: offline is learnt in seconds. */
    static final int CONNECT_MS = 3_000;
    /** A media call home connected to and that answers nothing gives up after this. */
    static final int READ_MS_MEDIA = 10_000;
    private final java.util.concurrent.atomic.AtomicBoolean flushing = new java.util.concurrent.atomic.AtomicBoolean();
    final BackendHealth health = new BackendHealth();

    /** The token the shell holds for the inbox (empty when it holds none, or is too old to say). */
    private String inboxToken() {
        try {
            Object shell = core == null ? null : core.shell();
            return shell == null ? "" : ((net.kckern.daylight.api.ShellServices) shell).inboxToken();
        } catch (LinkageError olderShell) {
            return "";
        }
    }


    private static String buildModel() {
        try { return android.os.Build.MODEL; } catch (Throwable noAndroid) { return ""; }
    }

    /** Kept collections changed from here (the inbox): the shell's keeper downloads or deletes to match. */
    static final String KEEP_JOB = "net.kckern.daylight.cap.mediaservice.shell.KeepJob";
    static final int KEEP_JOB_SYNC_ID = 7_204;

    /** The shell's background inbox check (KeepJob.INBOX_ID); keep in step. */
    static final int INBOX_JOB_ID = 7_211;
    static final long INBOX_JOB_EVERY_MS = 15 * 60_000L;

    /**
     * Every 15 min with any network, persisted over reboots: the inbox checked with the app
     * closed, so a keep from the web lands without opening the app. Scheduled once; a pending
     * job is left as it is. (setPersisted needs RECEIVE_BOOT_COMPLETED, which the shell holds.)
     */
    @android.annotation.SuppressLint("MissingPermission")
    private void scheduleInboxJob() {
        Object context = core == null ? null : core.shell().context();
        if (context == null) return;
        try {
            android.content.Context c = (android.content.Context) context;
            android.app.job.JobScheduler js = (android.app.job.JobScheduler) c.getSystemService(android.content.Context.JOB_SCHEDULER_SERVICE);
            if (js.getPendingJob(INBOX_JOB_ID) != null) return;
            js.schedule(new android.app.job.JobInfo.Builder(INBOX_JOB_ID,
                    new android.content.ComponentName(c.getPackageName(), KEEP_JOB))
                    .setPeriodic(INBOX_JOB_EVERY_MS)
                    .setRequiredNetworkType(android.app.job.JobInfo.NETWORK_TYPE_ANY)
                    .setPersisted(true).build());
        } catch (Throwable noJob) {
            core.shell().note("MEDIA", "inbox: background check not scheduled (" + noJob.getClass().getSimpleName() + ")");
        }
    }

    private void signalKeeper() {
        Object context = core == null ? null : core.shell().context();
        if (context == null) return;
        try {
            android.content.Context c = (android.content.Context) context;
            android.app.job.JobScheduler js = (android.app.job.JobScheduler) c.getSystemService(android.content.Context.JOB_SCHEDULER_SERVICE);
            js.schedule(new android.app.job.JobInfo.Builder(KEEP_JOB_SYNC_ID,
                    new android.content.ComponentName(c.getPackageName(), KEEP_JOB)).setOverrideDeadline(0).build());
        } catch (Throwable noJob) {
            core.shell().note("MEDIA", "keep: could not ask the shell to sync (" + noJob.getClass().getSimpleName() + ")");
        }
    }

    private KeptCollections kept;

    /** A track or collection still kept on the phone: its place is never pushed out of the positions. */
    private boolean stillKept(String contentId) {
        try { return kept().holding(contentId) != null; } catch (RuntimeException unknown) { return true; }
    }
    private PendingProgress pending, positions;

    synchronized KeptCollections kept() {
        if (kept == null) kept = new KeptCollections(new java.io.File(stateDir(), "kept"));
        return kept;
    }

    synchronized PendingProgress pending() {
        if (pending == null) pending = new PendingProgress(new java.io.File(stateDir(), "pending-progress.json"), this::stillKept);
        return pending;
    }

    /** The last position reported for each item (sent or not): where an offline play resumes. */
    /** Which kept collections are wholly on the phone (the shell's kept index); a test sets its own. */
    private volatile java.util.function.Predicate<String> keptReadyOverride;

    void keptReadyForTest(java.util.function.Predicate<String> ready) { keptReadyOverride = ready; }

    private java.util.function.Predicate<String> keptReady() {
        java.util.function.Predicate<String> o = keptReadyOverride;
        if (o != null) return o;
        Object context = core == null ? null : core.shell().context();
        if (!(context instanceof Context)) return id -> false;
        java.io.File files = ((Context) context).getFilesDir();
        List<JSONObject> index = KeptReady.read(files);
        return id -> KeptReady.ready(index, id);
    }

    synchronized PendingProgress positions() {
        if (positions == null) positions = new PendingProgress(new java.io.File(stateDir(), "positions.json"), this::stillKept);
        return positions;
    }

    synchronized RecentLists recentLists() {
        if (recentLists != null) return recentLists;
        java.io.File dir = null;
        try {
            Object payloadDir = core == null ? null : core.shell().payloadDir();
            if (payloadDir instanceof java.io.File) dir = net.kckern.daylight.api.PayloadState.dir((java.io.File) payloadDir);
        } catch (RuntimeException none) { /* no state dir */ }
        if (dir == null) {
            try { dir = java.nio.file.Files.createTempDirectory("recent-lists").toFile(); }
            catch (java.io.IOException e) { dir = new java.io.File(System.getProperty("java.io.tmpdir")); }
        }
        recentLists = new RecentLists(new java.io.File(dir, "recent-lists.json"));
        return recentLists;
    }

    /** A list started playing: name it (its title and cover from the list route) and remember it, off the play path. */
    private void rememberList(String contentId) {
        if (!ContentId.valid(contentId) || Ephemeral.isShare(contentId)) return;
        listNamer.execute(() -> {
            try {
                JSONObject l = api.list(contentId, 1, 0);
                recentLists().record(contentId, Json.first(Json.str(l, "title"), Json.str(l, "label")),
                        BrowseTree.art(backend, Json.str(l, "image")), clock.getAsLong());
            } catch (Exception unnamed) { /* not remembered this time */ }
        });
    }

    /**
     * The installed play service was started by a tap on a widget or a tile and holds an
     * action id, nothing else. The answer is the media id of the content that action is
     * configured (or pinned) to play, or 404. Content never arrives from the tap.
     */
    private Outcome action(JSONObject request) throws Exception {
        String id = Json.str(request, "action");
        if (!net.kckern.daylight.api.SurfaceKeys.actionId(id)) throw new IllegalArgumentException("action needs an action id");
        ActionList actions = core.services().find(ActionList.class);
        String contentId = actions == null ? null : actions.mediaContentId(id);
        if (!ContentId.valid(contentId)) return failure(404, "unknown_action");
        JSONObject ok = Replies.ok().put("mediaId", MediaId.leaf(contentId, null));
        // The action's own label, so the play service's notice says what is starting.
        JSONObject described = actions.describe(id);
        String label = described == null ? "" : described.optString("label", "").trim();
        if (!label.isEmpty()) ok.put("title", label.length() > 80 ? label.substring(0, 80) : label);
        return new Outcome(200, ok);
    }

    /**
     * A car's voice search (the library session's onSearch). The query is cut and
     * cleaned (BrowseTree.searchText) and sent as one encoded parameter; an empty one
     * answers the recent list. The answer is browse entries, at most media.pageSize, and
     * "best": what "play <query>" plays. The query is never noted or logged; it is kept
     * for a minute as the key of the answer in memory, as a browse level is.
     */
    /**
     * The phone's search (ops:docs/superpowers/specs/2026-11-26-phone-lookup-and-browse.md):
     * results grouped Books, Albums, Artists, Playlists, Tracks, audio only. With no home,
     * the collections kept on this phone that match, as {offline: true}.
     */
    private Outcome lookup(JSONObject request) throws Exception {
        Object raw = request.opt("query");
        if (raw != null && raw != JSONObject.NULL && !(raw instanceof String)) throw new IllegalArgumentException("query must be text");
        final String text = BrowseTree.searchText(raw instanceof String ? (String) raw : "");
        // Movies and Shows are the phone's alone: a caller that names no surface gets audio (LibraryKinds.visibleIn).
        final String surface = Json.str(request, "surface");
        if (text.isEmpty()) return new Outcome(200, Replies.ok().put("groups", new JSONArray()).put("offline", false));
        JSONObject body;
        String reason = null, failure = null, branch = "search";
        JSONObject remembered = lookups.get(surface + "|" + text, clock.getAsLong());
        if (remembered != null) {
            // The same search a moment ago (typing back over a word, Back to the results): no new round trip.
            JSONObject out = Replies.ok();
            for (java.util.Iterator<String> k = remembered.keys(); k.hasNext(); ) { String key = k.next(); out.put(key, remembered.get(key)); }
            return new Outcome(200, out);
        }
        boolean textLate = false, plexLate = false;
        try {
            Halves halves = searchHalves(text, 60, 60);
            textLate = halves.textLate;
            if (halves.plexFailed != null) {
                // Both halves failed: home is not answering (the offline answer below). Only Plex: the text half alone.
                if (halves.textFound == null) throw halves.plexFailed;
                plexLate = true;
                if (core != null) core.shell().note("MEDIA", "search: Plex did not answer (" + FailureReason.of(halves.plexFailed) + "): the text sources only");
            }
            JSONObject found = halves.merged();
            branch = "kinds";
            LibraryKinds kinds = kinds();
            branch = "groups";
            body = Lookup.groups(found, backend, 5, kinds, surface, LibraryKinds.visibleIn(surface, LibraryKinds.MOVIES) ? videoSections() : null);
            health.answered();
            // An author found by name shows their books too (at most two authors, eight books
            // each), the authors asked at once rather than one after the other (audit).
            List<String[]> authors = Lookup.authors(found, 2, kinds);
            List<java.util.concurrent.CompletableFuture<JSONObject>> books = new ArrayList<>();
            for (String[] a : authors) {
                books.add(java.util.concurrent.CompletableFuture.supplyAsync(() -> {
                    try { return api.list(a[0], 8, 0); } catch (Exception oneAuthor) { return null; }
                }));
            }
            for (int i = 0; i < authors.size(); i++) {
                try {
                    JSONObject listed = books.get(i).get(8, java.util.concurrent.TimeUnit.SECONDS);
                    if (listed != null) Lookup.prependBooks(body, Lookup.booksOf(listed, authors.get(i)[1], backend, 8));
                } catch (Exception oneAuthor) { /* the author row still leads to them */ }
            }
            // An answer missing a half is not remembered: the next ask tries both again.
            if (textLate) body.put("textLate", true);
            if (plexLate) body.put("plexLate", true);
            if (!textLate && !plexLate) lookups.put(surface + "|" + text, body, clock.getAsLong());
            JSONArray listed = body.optJSONArray("groups");
            for (int g = 0; listed != null && g < listed.length(); g++) {
                JSONArray its = listed.getJSONObject(g).optJSONArray("items");
                for (int i = 0; its != null && i < its.length(); i++) {
                    if (its.getJSONObject(i).optBoolean("video")) videoIds.note(its.getJSONObject(i).optString("contentId"));
                }
            }
        } catch (IllegalArgumentException bad) {
            throw bad;
        } catch (Exception unreachable) {
            health.failed(clock.getAsLong());
            // Names, and with two or more words the kept texts themselves (readalong spec 10.6), held parsed while unchanged.
            KeptText keptTexts = keptText();
            body = Lookup.offline(kept().list(), text, new KeptTextSource() {
                @Override public JSONObject text(String trackId) { return keptTexts.read(trackId); }
                @Override public String stamp(String trackId) { return keptTexts.stamp(trackId); }
            }, offlineTexts, clock);
            // Why home did not answer: the phone says "Home isn't answering", not "Offline", for a slow home.
            reason = FailureReason.of(unreachable);
            failure = unreachable.getClass().getSimpleName();
        }
        JSONObject out = Replies.ok();
        if (reason != null) out.put("reason", reason).put("branch", branch).put("failure", failure);
        for (java.util.Iterator<String> k = body.keys(); k.hasNext(); ) { String key = k.next(); out.put(key, body.get(key)); }
        return new Outcome(200, out);
    }

    /** Plex's half and the text sources' half of one search (readalong P10). */
    private static final class Halves {
        JSONObject plexFound, textFound;
        Exception plexFailed;
        /** The text half did not answer in time, or failed: the answer goes on without it. */
        boolean textLate;

        /** Plex's items, then the text sources' (mergeSearch). */
        JSONObject merged() throws Exception {
            return mergeSearch(plexFound == null ? new JSONObject().put("items", new JSONArray()) : plexFound, textFound);
        }
    }

    /**
     * Asks Plex and the text sources at once: the text half on its own threads (textSearchers),
     * never waited on past TEXT_SEARCH_WAIT_MS; a late text answer is dropped (never read). Plex
     * failing is said in {@code plexFailed}, for the caller to decide; a bad request is thrown.
     */
    private Halves searchHalves(String text, int plexTake, int textTake) throws Exception {
        Halves h = new Halves();
        long askedAt = System.nanoTime();
        java.util.concurrent.CompletableFuture<JSONObject> textHalf = java.util.concurrent.CompletableFuture.supplyAsync(() -> {
            try { return api.searchText(text, textTake); }
            catch (Exception failed) { throw new java.util.concurrent.CompletionException(failed); }
        }, textSearchers);
        try {
            h.plexFound = api.search(text, plexTake);
        } catch (IllegalArgumentException bad) {
            throw bad;
        } catch (Exception failed) {
            h.plexFailed = failed;
        }
        long leftMs = TEXT_SEARCH_WAIT_MS - (System.nanoTime() - askedAt) / 1_000_000;
        try {
            h.textFound = textHalf.get(Math.max(0, leftMs), java.util.concurrent.TimeUnit.MILLISECONDS);
        } catch (Exception lateOrFailed) {
            if (lateOrFailed instanceof InterruptedException) Thread.currentThread().interrupt();
            textHalf.cancel(false);
            h.textLate = true;
            Throwable why = lateOrFailed.getCause() == null ? lateOrFailed : lateOrFailed.getCause();
            String said = lateOrFailed instanceof java.util.concurrent.TimeoutException ? "late"
                    : lateOrFailed instanceof InterruptedException ? "interrupted" : FailureReason.of(why);
            if (core != null) core.shell().note("MEDIA", "search: the text sources did not answer (" + said + ")");
        }
        return h;
    }

    /** Kept texts parsed for offline search, held while their files are unchanged (readalong B15). */
    private final Lookup.TextCache offlineTexts = new Lookup.TextCache();

    /** How long a search waits for the text sources' half (readalong P10). */
    static final long TEXT_SEARCH_WAIT_MS = 2_500;

    /**
     * The text sources' searches run here, never on the common pool the author fan-out uses: two
     * threads and four waiting; past that the oldest waiting search is dropped (its lookup has
     * moved on: it reads as late). A slow home holds these threads, nothing else.
     */
    private final java.util.concurrent.ThreadPoolExecutor textSearchers = boundedPool(2, 4, TEXT_SEARCH_THREAD);

    /** {@code threads} daemon threads named {@code name}, {@code waiting} queued; past that the oldest waiting is dropped. */
    private static java.util.concurrent.ThreadPoolExecutor boundedPool(int threads, int waiting, String name) {
        java.util.concurrent.ThreadPoolExecutor pool = new java.util.concurrent.ThreadPoolExecutor(
                threads, threads, 30, java.util.concurrent.TimeUnit.SECONDS, new java.util.concurrent.ArrayBlockingQueue<Runnable>(waiting), r -> {
                    Thread t = new Thread(r, name);
                    t.setDaemon(true);
                    return t;
                }, new java.util.concurrent.ThreadPoolExecutor.DiscardOldestPolicy());
        // Idle threads end: a payload replaced by a newer one leaves none behind.
        pool.allowCoreThreadTimeOut(true);
        return pool;
    }

    static final String TEXT_SEARCH_THREAD = "daylight-text-search";

    /** Plex's items, then the text sources' (hymns only: Lookup.groups drops other songs by Lookup.listed). */
    static JSONObject mergeSearch(JSONObject plex, JSONObject textHalf) throws Exception {
        JSONArray more = textHalf == null ? null : textHalf.optJSONArray("items");
        if (more == null || more.length() == 0) return plex;
        JSONObject out = new JSONObject(plex == null ? "{}" : plex.toString());
        JSONArray items = out.optJSONArray("items");
        if (items == null) { items = new JSONArray(); out.put("items", items); }
        for (int i = 0; i < more.length(); i++) {
            JSONObject item = more.optJSONObject(i);
            if (item != null && Lookup.listed(Json.str(item, "id"))) items.put(item);
        }
        return out;
    }

    /** Home's answers to the last searches, for a minute (audit: no lookup cache). */
    static final class LookupMemo {
        static final long FRESH_MS = 60_000;
        private final java.util.LinkedHashMap<String, Object[]> byText = new java.util.LinkedHashMap<>(16, 0.75f, true);

        synchronized void put(String text, JSONObject body, long now) {
            byText.put(text, new Object[] { body, now });
            while (byText.size() > 20) byText.remove(byText.keySet().iterator().next());
        }

        synchronized JSONObject get(String text, long now) {
            Object[] e = byText.get(text);
            if (e == null) return null;
            long at = (Long) e[1];
            if (now - at > FRESH_MS || now < at) { byText.remove(text); return null; }
            return (JSONObject) e[0];
        }
    }

    private final LookupMemo lookups = new LookupMemo();

    private volatile LibraryKinds kinds;
    private volatile long kindsAt;
    static final long KINDS_MS = 10 * 60_000L;

    /**
     * What each audio library holds, as home says (asked at most every 10 minutes); the last
     * answer while home is away; the title rule only when home has no such route (404).
     */
    LibraryKinds kinds() {
        LibraryKinds k = kinds;
        long now = clock.getAsLong();
        if (k != null && k.fromHome && now - kindsAt < KINDS_MS) return k;
        try {
            k = LibraryKinds.of(api.audioLibraries());
            kinds = k;
            kindsAt = now;
            return k;
        } catch (MediaApi.Refused refused) {
            if (refused.status == 404) {
                if (core != null) core.shell().note("MEDIA", "home has no audio-libraries route: library kinds by title until it is updated");
                kinds = LibraryKinds.legacy();
                kindsAt = now;
                return kinds;
            }
        } catch (Exception unreachable) { /* the last answer, below */ }
        return k != null ? k : LibraryKinds.legacy();
    }

    private ContinueHides hides;

    synchronized ContinueHides hides() {
        if (hides == null) hides = new ContinueHides(new java.io.File(stateDir(), "continue-hides.json"));
        return hides;
    }

    /**
     * Remove from (or, Undo, back into) Continue listening: applied on the phone at once and
     * sent to home now or when it answers. {contentId, hidden}.
     */
    private Outcome continueHide(JSONObject request) throws Exception {
        String id = Json.str(request, "contentId");
        if (!ContentId.valid(id)) return failure(400, "bad_request");
        boolean hidden = request.optBoolean("hidden", true);
        if (Ephemeral.isShare(id)) return new Outcome(200, Replies.ok().put("hidden", hidden).put("sent", true));
        if (hidden) hides().hide(id, clock.getAsLong()); else hides().unhide(id, clock.getAsLong());
        watchingChanged(id, hidden);
        boolean sent = flushHides();
        return new Outcome(200, Replies.ok().put("hidden", hidden).put("sent", sent));
    }

    /**
     * The video error ladder's call: ask home to check a file and repair it. Never an error for the
     * ladder: a check that cannot be made is {state: "unknown"} and the ladder keeps waiting.
     */
    private Outcome mediaSourceCheck(JSONObject request) throws Exception {
        String id = Json.str(request, "contentId");
        if (!ContentId.valid(id)) return failure(400, "bad_request");
        try {
            JSONObject answer = api.mediaSourceCheck(id);
            health.answered();
            return new Outcome(200, Replies.ok().put("state", Json.first(Json.str(answer, "state"), "unknown")));
        } catch (Exception cannot) {
            return new Outcome(200, Replies.ok().put("state", "unknown"));
        }
    }

    /** Ends a Plex HLS transcode session this phone started (the web does the same when a video is left). */
    private Outcome plexSessionStop(JSONObject request) throws Exception {
        String uuid = Json.str(request, "session");
        if (!uuid.matches("[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}")) return failure(400, "bad_request");
        try { api.stopPlexSession(uuid); } catch (Exception bestEffort) { /* the server's own timeout ends it */ }
        return new Outcome(200, Replies.ok());
    }

    /** Home's last carry-on answer as video rows, for a minute (the Play tab asks on every open). */
    static final class WatchingMemo {
        static final long FRESH_MS = 60_000;
        private JSONArray rows;
        private long at;

        synchronized void put(JSONArray rows, long now) { this.rows = rows; this.at = now; }

        synchronized JSONArray get(long now) {
            if (rows == null || now - at > FRESH_MS || now < at) { rows = null; return null; }
            return rows;
        }

        synchronized void clear() { rows = null; }
    }

    static final int CARRY_ON_ASK = 60;
    private final WatchingMemo watching = new WatchingMemo();
    /** Bumped by every hide and mark: an answer fetched across one is not remembered (home may not have heard it yet). */
    private final java.util.concurrent.atomic.AtomicLong watchingGen = new java.util.concurrent.atomic.AtomicLong();
    /** Rows taken out here a moment ago (hidden or marked watched), kept out of the answer until home has surely heard. */
    private final java.util.Map<String, Long> gone = new java.util.concurrent.ConcurrentHashMap<>();
    static final long GONE_MS = 120_000;

    private void watchingChanged(String contentId, boolean taken) {
        watchingGen.incrementAndGet();
        watching.clear();
        if (taken) gone.put(contentId, clock.getAsLong()); else gone.remove(contentId);
    }

    /** The video libraries (movie and show sections) of home's libraries answer, for 10 minutes; null when home has not said. */
    private volatile VideoSections videoSections;
    private volatile long videoSectionsAt;

    private VideoSections videoSections() {
        long now = clock.getAsLong();
        VideoSections v = videoSections;
        if (v != null && now - videoSectionsAt < KINDS_MS) return v;
        try {
            v = VideoSections.of(api.libraries());
            videoSections = v;
            videoSectionsAt = now;
            return v;
        } catch (Exception unavailable) {
            return v;   // the last answer, or none
        }
    }

    /**
     * Continue watching (Phase B2): the films and episodes left unfinished, from home's carry-on
     * answer (ContinueWatching), newest first, minus what this phone hid and home has not heard.
     * Video cannot play offline (D6), so offline, and on a 5xx, the answer is no rows with
     * offline true (the page draws nothing); a home without the route is no rows, not offline.
     * Anything else (a 4xx, a bug) is an error, never "nothing".
     */
    private Outcome continueWatching(JSONObject request) throws Exception {
        int limit = Math.max(1, Math.min(12, request.optInt("limit", 6)));
        flushHides();
        JSONArray rows = watching.get(clock.getAsLong());
        boolean offline = false;
        if (rows == null) {
            final long generation = watchingGen.get();
            try {
                // Home's cap is 200 and the answer is shared with long audio: ask for a good many so a shelf of open books does not crowd video out.
                JSONObject answer = api.carryOn(CARRY_ON_ASK);
                rows = ContinueWatching.rows(answer, backend, CARRY_ON_ASK, videoSections(), kinds());
                health.answered();
                // A hide or mark that happened while this was on its way is not in it yet: not remembered.
                if (generation == watchingGen.get()) watching.put(rows, clock.getAsLong());
                for (int i = 0; i < rows.length(); i++) {
                    JSONObject row = rows.optJSONObject(i);
                    if (row == null) continue;
                    videoIds.note(row.optString("contentId"));
                    try { videoIds.note(MediaId.parse(row.optString("id")).parent); } catch (IllegalArgumentException notAnId) { /* none */ }
                }
            } catch (MediaApi.Refused refused) {
                if (refused.status == 404) rows = new JSONArray();
                else if (refused.status >= 500) { health.failed(clock.getAsLong()); rows = new JSONArray(); offline = true; }
                else throw refused;
            } catch (java.io.IOException noHome) {
                health.failed(clock.getAsLong());
                rows = new JSONArray();
                offline = true;
            }
        }
        JSONArray shown = new JSONArray();
        long nowMs = clock.getAsLong();
        gone.values().removeIf(at -> nowMs - at > GONE_MS);
        JSONArray visible = new JSONArray();
        JSONArray notHidden = hides().filter(rows);
        for (int i = 0; i < notHidden.length(); i++) {
            JSONObject r = notHidden.optJSONObject(i);
            if (r != null && !gone.containsKey(r.optString("contentId"))) visible.put(r);
        }
        for (int i = 0; i < visible.length() && i < limit; i++) shown.put(visible.get(i));
        return new Outcome(200, Replies.ok().put("items", shown).put("offline", offline));
    }

    /** Sends the hides home has not heard, oldest first; false when one is still waiting. */
    private boolean flushHides() {
        // An emulator not opted in keeps its hides on the install (EmulatorProgress).
        if (!writesHousehold()) return false;
        for (JSONObject w : hides().waiting()) {
            String id = w.optString("contentId"), op = w.optString("op");
            try {
                api.hideContinue(id, "hide".equals(op));
                hides().sent(id, op);
            } catch (MediaApi.Refused refused) {
                // 4xx: never accepted (a 404 from a home without the route waits for the update instead).
                if (refused.status == 404) return false;
                if (refused.status < 500) { hides().sent(id, op); continue; }
                return false;
            } catch (Exception offline) {
                return false;
            }
        }
        return true;
    }

    /**
     * Every track under an author, page by page (2026-11-27: Shakespeare has 660 tracks; the
     * first 500 held 29 of his 36 books, so the header said "29 books · 182 h" over 36 rows).
     */
    private JSONObject allLeaves(String listId) throws Exception {
        final int page = 500, cap = 4000;
        JSONArray all = new JSONArray();
        java.util.Set<String> seen = new java.util.HashSet<>();
        for (int skip = 0; skip < cap; skip += page) {
            JSONObject one = api.list(listId, page, skip);
            JSONArray items = one == null ? null : one.optJSONArray("items");
            int n = items == null ? 0 : items.length();
            int fresh = 0;
            for (int i = 0; i < n; i++) {
                JSONObject item = items.getJSONObject(i);
                String id = item.optString("id", "");
                // A route that ignores `skip` answers the same page again: kept once, and the loop ends.
                if (!id.isEmpty() && !seen.add(id)) continue;
                all.put(item);
                fresh++;
            }
            int total = one == null ? -1 : one.optInt("total", -1);
            if (fresh == 0 || n < page || (total >= 0 && all.length() >= total)) break;
        }
        return new JSONObject().put("items", all);
    }

    /**
     * An author's, speaker's or artist's header (About): home's info, and for an author or a
     * speaker their books' lengths and progress. {id: content id, books: true for an author}.
     */
    private Outcome about(JSONObject request) throws Exception {
        String id = Json.str(request, "id");
        if (!ContentId.valid(id)) return failure(400, "bad_request");
        JSONObject info = api.info(id);
        if (request.optBoolean("video")) {
            health.answered();
            return new Outcome(200, Replies.ok().put("about", VideoAbout.of(info, backend)));
        }
        JSONObject leaves = null, recent = null;
        if (request.optBoolean("books")) {
            String local = ContentId.local(id);
            if (local.matches("\\d+")) {
                try { leaves = allLeaves(ContentId.source(id) + ":library/metadata/" + local + "/allLeaves"); }
                catch (Exception none) { /* the header without lengths */ }
            }
            try { recent = api.recent(200); } catch (Exception none) { /* without progress */ }
        }
        health.answered();
        return new Outcome(200, Replies.ok().put("about", About.of(info, leaves, recent, backend)));
    }

    /**
     * Mark finished from Continue listening: every part of the book a part belongs to (its
     * info's albumId), then the item leaves Continue. {contentId: a part}.
     */
    /** Continue listening's rows and how many older entries wait for a decision. */
    static final class Going {
        final JSONArray rows;
        final int reviewCount;
        Going(JSONArray rows, int reviewCount) { this.rows = rows; this.reviewCount = reviewCount; }
    }

    /**
     * Home's one Continue answer (§13: heard, one row per book). A home older than the route
     * (404) is read the old way, from its recent list, so a phone ahead of home still lists.
     */
    private Going continueGoing(int limit) throws Exception {
        try {
            JSONObject answer = BrowseTree.listeningOnly(api.continueListening(limit));
            return new Going(BrowseTree.continueRows(answer, backend, limit), Math.max(0, answer.optInt("reviewCount", 0)));
        } catch (MediaApi.Refused older) {
            if (older.status != 404) throw older;
            return new Going(BrowseTree.continueItems(api.recent(50), backend, limit), 0);
        }
    }

    private Outcome bookFinished(JSONObject request) throws Exception {
        String id = Json.str(request, "contentId");
        if (!ContentId.valid(id)) return failure(400, "bad_request");
        boolean finished = request.optBoolean("finished", true);
        if (Ephemeral.isShare(id)) return new Outcome(200, Replies.ok().put("marked", 0));
        JSONObject info = api.info(id);
        JSONObject meta = info == null ? null : info.optJSONObject("metadata");
        String album = meta == null ? "" : Json.str(meta, "albumId");
        // A Continue row is the book itself (§13): its own parts are listed under its id.
        String book = album.isEmpty() ? id : ContentId.source(id) + ":" + album;
        List<String> parts = new ArrayList<>();
        if (ContentId.valid(book)) {
            JSONArray items;
            // A lone item (no book above it) has no list of its own: it is marked by itself.
            try { items = api.list(book, 200, 0).optJSONArray("items"); }
            catch (MediaApi.Refused notAList) { items = null; }
            for (int i = 0; items != null && i < items.length(); i++) {
                String part = Json.str(items.optJSONObject(i), "id");
                if (ContentId.valid(part) && !"container".equals(Json.str(items.optJSONObject(i), "itemType"))) parts.add(part);
            }
        }
        if (parts.isEmpty()) parts.add(id);
        int done = 0;
        // An emulator not opted in marks nothing at home (EmulatorProgress); its own hide below still applies here.
        if (writesHousehold()) for (String part : parts) { api.markWatched(part, finished); done++; }
        if (finished) hides().hide(id, clock.getAsLong()); else hides().unhide(id, clock.getAsLong());
        // Undo: home's "not finished" starts a part over; the card's place is put back.
        long place = request.optLong("restoreSeconds", -1), length = request.optLong("durationSeconds", 0);
        // An emulator not opted in posts no play/log, this one included (EmulatorProgress).
        if (!finished && place > 0 && writesHousehold()) {
            try {
                // The place is the part's (a Continue row names the book and the part it is in).
                String at = ContentId.valid(Json.str(request, "playContentId")) ? Json.str(request, "playContentId") : id;
                api.log(new ProgressReporter.Report(at, Json.str(request, "title"), null, place,
                        length > 0 ? Math.min(99.0, place * 100.0 / length) : 0, false).toBody());
            } catch (Exception notNow) { /* the part starts over; nothing else is lost */ }
        }
        flushHides();
        health.answered();
        JSONArray all = new JSONArray();
        for (String part : parts) all.put(part);
        return new Outcome(200, Replies.ok().put("marked", done).put("book", book).put("parts", all));
    }

    /** The library's first level: the audio Plex libraries, then the household's list sources; offline, what is kept. */
    private Outcome library(JSONObject request) throws Exception {
        // A caller that names no surface gets audio only (LibraryKinds.visibleIn); the phone names itself.
        final String surface = Json.str(request, "surface");
        // The text catalog (Read along, readalong spec 8.1) is asked beside the audio libraries;
        // a home without the route, a failure or a late answer leaves the section out.
        long askedAt = System.nanoTime();
        java.util.concurrent.CompletableFuture<JSONObject> textHalf = java.util.concurrent.CompletableFuture.supplyAsync(() -> {
            try { return textCollectionsOrNone(); } catch (Exception none) { return null; }
        }, textCatalog);
        try {
            JSONObject libraries, plexLibraries = null;
            try {
                libraries = api.audioLibraries();
                kinds = LibraryKinds.of(libraries);
                kindsAt = clock.getAsLong();
            } catch (MediaApi.Refused older) {
                if (older.status != 404) throw older;
                // A home older than the audio-libraries route: the list endpoint's libraries.
                libraries = plexLibraries = api.libraries();
            }
            JSONArray items = Lookup.libraryRoot(libraries, api.audioSources(), kinds());
            JSONObject collections = null;
            try {
                long leftMs = TEXT_LIBRARY_WAIT_MS - (System.nanoTime() - askedAt) / 1_000_000;
                collections = textHalf.get(Math.max(0, leftMs), java.util.concurrent.TimeUnit.MILLISECONDS);
            } catch (Exception lateOrFailed) {
                // Late: left out this time (the answer still lands in the minute cache for the next open).
                if (lateOrFailed instanceof InterruptedException) Thread.currentThread().interrupt();
                if (core != null) core.shell().note("MEDIA", "library: the text catalog did not answer in time");
            }
            items = Lookup.withReadAlong(items, Lookup.readAlong(collections));
            // Movies and Shows (Phase B1): by the Plex section type, for the phone only. Home not
            // listing its libraries costs the video entries, never the audio ones.
            if (LibraryKinds.visibleIn(surface, LibraryKinds.MOVIES)) {
                try { items = Lookup.withVideo(items, Lookup.videoLibraries(plexLibraries != null ? plexLibraries : api.libraries(), surface)); }
                catch (Exception noVideoNow) {
                    // audio and lists as they are; said once at debug so a missing Movies entry has a reason in the log
                    if (core != null) core.shell().note("MEDIA", "library: no video libraries now: " + noVideoNow.getClass().getSimpleName());
                }
            }
            health.answered();
            return new Outcome(200, Replies.ok().put("items", items).put("offline", false));
        } catch (Exception unreachable) {
            health.failed(clock.getAsLong());
            // What is kept, the text under Read along (readalong spec 8.3).
            JSONArray items = Lookup.offlineLibrary(kept().list(), 200);
            return new Outcome(200, Replies.ok().put("items", items).put("offline", true).put("reason", FailureReason.of(unreachable)));
        }
    }

    /**
     * The library's text catalog call runs here, never on the common pool: one thread and one
     * waiting; an older waiting call is dropped (the library it was for has its answer by then,
     * without the section). A slow home holds this thread, nothing else.
     */
    private final java.util.concurrent.ThreadPoolExecutor textCatalog = boundedPool(1, 1, TEXT_CATALOG_THREAD);

    static final String TEXT_CATALOG_THREAD = "daylight-text-catalog";

    /** How long the library waits for the text catalog beside the audio libraries. */
    static final long TEXT_LIBRARY_WAIT_MS = 2_500;

    /** Home's text catalog, held a minute (the text-collections op's key); null when home has no such route (404). */
    private JSONObject textCollectionsOrNone() throws Exception {
        try {
            return cache.getJson(BrowseCache.TEXT_PREFIX + "*collections", clock.getAsLong(), api::textCollections);
        } catch (MediaApi.Refused refused) {
            if (refused.status == 404) return null;
            throw refused;
        }
    }

    /**
     * One level of the text library (readalong spec 8.2), read by GET /text/browse rather than
     * the list route, as browse nodes (BrowseTree.fromTextBrowse): the whole level, no pages.
     * A failure is thrown, so the minute cache serves the last answer.
     */
    /**
     * One page of a text level: the whole level is read once and held a minute (the last answer
     * offline), then paged as any level is (BrowseTree.textPage). Home known to be away and the
     * level never read: a kept text collection opens from the phone at once, as load() does.
     */
    /** One page of a text level, with the whole level's summary (null for a kept copy). */
    private static final class TextPage {
        final List<MediaNode> nodes;
        final JSONObject summary;
        TextPage(List<MediaNode> nodes, JSONObject summary) { this.nodes = nodes; this.summary = summary; }
    }

    private TextPage textLevelPage(MediaId id, int pageSize) throws Exception {
        String key = BrowseCache.TEXT_PREFIX + "level|" + id.contentId;
        JSONObject k = kept().get(id.contentId);
        if (k != null && health.down(clock.getAsLong()) && !cache.has(key)) return new TextPage(BrowseTree.keptTracks(k, id.skip, pageSize), null);
        List<MediaNode> whole;
        try {
            whole = cache.get(key, clock.getAsLong(), () -> loadText(id));
        } catch (IllegalArgumentException bad) {
            throw bad;
        } catch (Exception unreachable) {
            // Never read and home away: a kept text collection opens from the phone.
            if (k == null || (unreachable instanceof MediaApi.Refused && ((MediaApi.Refused) unreachable).status < 500)) throw unreachable;
            return new TextPage(BrowseTree.keptTracks(k, id.skip, pageSize), null);
        }
        return new TextPage(BrowseTree.textPage(new BrowseTree.Level(whole, whole.size(), whole.size()), id.contentId, id.skip, pageSize),
                BrowseTree.textSummary(whole));
    }

    private List<MediaNode> loadText(MediaId id) throws Exception {
        String path = id.contentId.substring(BrowseTree.TEXT.length());
        BackendMediaApi.browsePath(path);
        try {
            List<MediaNode> nodes = BrowseTree.fromTextBrowse(api.textBrowse(path)).nodes;
            health.answered();
            return nodes;
        } catch (MediaApi.Refused refused) {
            if (refused.status >= 500) health.failed(clock.getAsLong());
            throw refused;
        } catch (java.io.IOException offline) {
            health.failed(clock.getAsLong());
            throw offline;
        }
    }

    private Outcome search(JSONObject request) throws Exception {
        Object raw = request.opt("query");
        if (raw != null && raw != JSONObject.NULL && !(raw instanceof String)) throw new IllegalArgumentException("query must be text");
        final String text = BrowseTree.searchText(raw instanceof String ? (String) raw : "");
        final int pageSize = (Integer) core.settings().get(PAGE_SIZE);
        List<MediaNode> nodes;
        if (text.isEmpty()) {
            nodes = cache.get(MediaId.RECENT, clock.getAsLong(), () -> load(MediaId.parse(MediaId.RECENT), pageSize));
        } else {
            // The car's voice search asks the text sources beside Plex too (readalong spec 10.7): "play Alma 32",
            // "play hymn 5". An answer missing a half is not held for the minute: the next ask tries both again.
            final boolean[] partial = { false };
            nodes = cache.get("s|" + text, clock.getAsLong(), () -> {
                Halves halves = searchHalves(text, pageSize, pageSize);
                // A name said aloud ("hymn 5", a talk's title) plays ahead of Plex (BrowseTree.fromSearch with the query).
                List<MediaNode> found = BrowseTree.fromSearch(halves.merged(), backend, pageSize, text);
                if (halves.plexFailed != null) {
                    // Plex failing with no row the car can use (none found, or only by-words rows, Primary songs, rows
                    // with no sound) is the failure it always was (404, unreachable): the last answer stands in, if any.
                    if (found.isEmpty()) throw halves.plexFailed;
                    if (core != null) core.shell().note("MEDIA", "search: Plex did not answer (" + FailureReason.of(halves.plexFailed) + "): the text sources only");
                }
                partial[0] = halves.textLate || halves.plexFailed != null;
                return found;
            });
            if (partial[0]) cache.forget("s|" + text);
        }
        if (nodes.size() > pageSize) nodes = new ArrayList<>(nodes.subList(0, pageSize));
        JSONArray items = new JSONArray();
        for (MediaNode n : nodes) items.put(n.toJson());
        JSONObject body = Replies.ok().put("items", items);
        String best = BrowseTree.best(nodes);
        if (best != null) body.put("best", best);
        return new Outcome(200, body);
    }

    /** {accepted, reason?} and nothing else, whatever the shortcuts answered. */
    private JSONObject pinMedia(String contentId, String label) {
        String reason = PinRequest.problem(contentId, label);
        if (reason == null) {
            ShortcutPinner shortcuts = core.services().find(ShortcutPinner.class);
            if (shortcuts == null) {
                reason = "not_available";
            } else {
                try {
                    JSONObject answer = shortcuts.pinMedia(contentId, PinRequest.label(label));
                    if (answer != null && answer.optBoolean("accepted", false)) return pinAnswer(true, null);
                    reason = answer == null ? "failed" : answer.optString("reason", "failed");
                } catch (Exception e) {
                    reason = "failed";
                }
            }
        }
        // The reason of a refusal is one of a fixed set of words; anything else is "failed".
        if (!reason.matches("[a-z_]{1,32}")) reason = "failed";
        core.shell().note("MEDIA", "pin request refused: " + reason);
        return pinAnswer(false, reason);
    }

    private static JSONObject pinAnswer(boolean accepted, String reason) {
        JSONObject o = new JSONObject();
        try {
            o.put("accepted", accepted);
            if (reason != null) o.put("reason", reason);
        } catch (Exception impossible) {
            // put of a boolean and a string does not fail
        }
        return o;
    }

    /** This payload's run: home measures listened time between reports of one session (§13). */
    /** What a household write from an emulator not opted in is refused with (EmulatorProgress). */
    static final String EMULATOR_READ_ONLY = "emulator_read_only";

    static final String RUN = java.util.UUID.randomUUID().toString().substring(0, 8);

    /** The run's session id: phone-<run>, or phone-emulator-<run> on an emulator (EmulatorProgress). */
    String session() { return EmulatorProgress.sessionId(emulator, RUN); }

    /**
     * Whether this install writes the household's media state: progress reports, watched marks,
     * Continue hides and review decisions, saved playlists. A device always; an emulator only
     * when a test opted in (EmulatorProgress).
     */
    boolean writesHousehold() {
        boolean optedIn = false;
        if (emulator) {
            try { optedIn = progressOptIn.getAsBoolean(); } catch (RuntimeException unreadable) { optedIn = false; }
        }
        return EmulatorProgress.posts(emulator, optedIn);
    }

    /** The opt-in file in the app's files dir (the parent of the shell's payloads dir). */
    private boolean progressOptInFileThere() {
        try {
            Object payloadDir = core == null ? null : core.shell().payloadDir();
            java.io.File files = payloadDir instanceof java.io.File ? ((java.io.File) payloadDir).getParentFile() : null;
            return files != null && new java.io.File(files, EmulatorProgress.OPT_IN).isFile();
        } catch (RuntimeException none) {
            return false;
        }
    }

    private Outcome event(JSONObject e) throws Exception {
        String id = Json.str(e, "id");
        if (!ContentId.valid(id)) throw new IllegalArgumentException("event needs 'id'");
        // A shared video is ephemeral: no report, no place kept, nothing heard (Ephemeral).
        if (Ephemeral.isShare(id)) return new Outcome(200, Replies.ok().put("reports", 0));
        List<ProgressReporter.Report> reports = reporter.onEvent(id, Json.str(e, "title"), Json.str(e, "listId"),
                e.optLong("positionMs", 0), e.optLong("durationMs", 0), Json.str(e, "state"), clock.getAsLong());
        long heard = clock.getAsLong();
        double rate = e.optDouble("rate", 1.0);
        for (ProgressReporter.Report report : reports) {
            report.observedAt = heard;
            report.rate = Double.isNaN(rate) || rate <= 0 ? 1.0 : rate;
            report.sessionId = session();
            heardHere.heard(report.contentId, report.seconds, report.naturalEnd, heard);
            send(report);
        }
        return new Outcome(200, Replies.ok().put("reports", reports.size()));
    }

    /**
     * Off the caller's thread once started. A report that fails is noted in the status
     * and dropped: the next one carries a later position.
     */
    private void send(final ProgressReporter.Report report) {
        Runnable job = () -> {
            try {
                JSONObject body = report.toBody();
                positions().keep(body);
                if (!writesHousehold()) {
                    // An emulator not opted in: the place stays here only, nothing is queued (EmulatorProgress).
                    lastError = "emulator: progress kept on this install only";
                    return;
                }
                try {
                    body.put("sentAt", clock.getAsLong());
                    answered(body, api.log(body));
                } catch (MediaApi.Refused answered) {
                    // A server error is a backend that was not there; a 4xx is a refusal to keep.
                    if (answered.status >= 500) pending().keep(body);
                    throw answered;
                } catch (java.io.IOException offline) {
                    pending().keep(body);
                    throw offline;
                }
                pending().sent(report.contentId);
                lastReportAtMs = clock.getAsLong();
                lastError = "";
                reportsSent++;
                flushSoon();
            } catch (MediaApi.Refused answered) {
                lastError = answered.getMessage();          // a route and a status code
            } catch (IllegalStateException notConfigured) {
                lastError = "the household site is not set";
            } catch (Exception unreachable) {
                lastError = "no connection";
            }
        };
        ExecutorService w = worker;
        if (w == null) { job.run(); return; }
        try { w.execute(job); } catch (RuntimeException stopping) { /* the payload is stopping */ }
    }

    private List<String> problems() {
        List<String> out = new ArrayList<>();
        if (!backend.configured()) out.add("the household site is not set");
        String roots = BrowseTree.rootsProblem((String) core.settings().get(ROOTS));
        if (roots != null) out.add(ROOTS + " " + roots);
        return out;
    }

    /**
     * Whether the installed shell's Now playing starts an item itself (Starting.EXTRA_PLAY,
     * shell 134 and later). The payload is updated apart from the shell, so an older shell is
     * still handed the play screen. Read from the installed version code.
     */
    static final long NOW_PLAYING_PLAYS_FROM = 134;

    private static boolean shellPlaysFromNowPlaying(Context c) {
        try {
            android.content.pm.PackageInfo info = c.getPackageManager().getPackageInfo(c.getPackageName(), 0);
            long code = android.os.Build.VERSION.SDK_INT >= 28 ? info.getLongVersionCode() : info.versionCode;
            return code >= NOW_PLAYING_PLAYS_FROM;
        } catch (Exception unknown) {
            return false;
        }
    }

    /** A kept collection's kind that plays as long audio (a book, a talk): Now playing's Starting frame is a book's. */
    static boolean longKind(String kind) {
        switch (kind == null ? "" : kind) {
            case "book": case "books": case "part": case "author": case "series": case "speaker": case "lecture": case "talks": case "talk-speaker":
                return true;
            default:
                return false;
        }
    }

    /** What the phone already knows of a kept collection: its title, cover and whether it plays as long audio. */
    private static final class Face {
        final String title, art;
        final boolean longAudio;
        Face(String title, String art, boolean longAudio) { this.title = title; this.art = art; this.longAudio = longAudio; }
    }

    /** The face of a kept collection this media id is (or is in), or null. */
    private Face knownFace(String mediaId) {
        try {
            String cid = MediaId.parse(mediaId).contentId;
            JSONObject k = cid == null ? null : kept().get(cid);
            if (k == null || k.optString("title").isEmpty()) return null;
            return new Face(k.optString("title"), k.optString("art", ""), longKind(k.optString("kind", "")));
        } catch (Exception unknown) {
            return null;
        }
    }

    private Launcher launcher() {
        if (launcher == null) {
            final Object context = core.shell().context();
            // A JVM test of the whole payload has no Android context: there is no player.
            if (context == null) return null;
            launcher = new Launcher() {
                @Override public void play(String mediaId) {
                    Context c = (Context) context;
                    // By name: Now playing is installed code in this capability's shell half. It
                    // shows the item starting from its first frame and starts it on its own
                    // controller (its Starting extras, by name), so no second screen sits over it.
                    // Not exported, so only this app can start it. Started while the link activity
                    // is on screen, which is what lets a service context start one. A shell older
                    // than these extras ignores them: then the play screen starts it, as before.
                    Intent now = new Intent().setClassName(c, NOW_PLAYING_ACTIVITY).putExtra("target", "local")
                            .putExtra("starting.id", mediaId).putExtra("starting.play", true)
                            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
                    // What this phone already knows of it (a kept collection's title and cover), so
                    // the first frame names it rather than "Starting…" alone (audit: id-only links).
                    Face face = knownFace(mediaId);
                    if (face != null) now.putExtra("starting.title", face.title).putExtra("starting.art", face.art)
                            .putExtra("starting.long", face.longAudio);
                    if (shellPlaysFromNowPlaying(c)) c.startActivity(now);
                    else c.startActivity(new Intent().setClassName(c, PLAY_ACTIVITY).putExtra("id", mediaId)
                            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
                }

                @Override public void browse(String mediaId, String kind, String title) {
                    Context c = (Context) context;
                    c.startActivity(new Intent().setClassName(c, BROWSE_ACTIVITY).putExtra("parent", mediaId)
                            .putExtra("kind", kind).putExtra("title", title).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
                }

                @Override public void nowPlaying(String target) {
                    Context c = (Context) context;
                    c.startActivity(new Intent().setClassName(c, NOW_PLAYING_ACTIVITY).putExtra("target", target)
                            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP));
                }
            };
        }
        return launcher;
    }
}
