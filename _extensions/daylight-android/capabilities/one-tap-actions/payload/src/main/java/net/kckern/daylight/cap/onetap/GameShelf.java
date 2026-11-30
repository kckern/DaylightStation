package net.kckern.daylight.cap.onetap;

import net.kckern.daylight.cap.onetap.ActionCatalog.Action;
import net.kckern.daylight.cap.onetap.ActionCatalog.Kind;
import net.kckern.daylight.core.backend.Http;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * The Games tab's half in the payload: the household's game library, the games downloaded
 * from it, and the downloads. Reached over the PORT PayloadPort with JSON requests:
 *
 *   {"op":"list"}                       the library (asked of the backend; the last answer
 *                                       when home cannot be reached), each game with its state
 *   {"op":"add","system":..,"gameId":..} download its ROM and cover, off the caller's thread
 *   {"op":"status"}                     the downloads, for the tab's progress
 *   {"op":"remove","id":..}             delete a downloaded game's files and entry; its
 *                                       pinned shortcut is disabled at the publish that follows
 *   {"op":"play","id":..}               start a game (downloaded or configured) in RetroArch
 *   {"op":"install-runner"}             download the emulator app home offers for this
 *                                       device's CPU (the job "runner"); the shell installs
 *                                       the file with Android's own confirmation
 *
 * The list also says whether the emulator (EmulatorRunner) is installed, and writes its
 * config file in the games folder from home's handheld setup (HandheldSetup), so the device
 * is set up from home with no adb.
 *
 * Only a game in the library the backend gave can be downloaded, and only to the paths
 * DownloadedGames names. Pinning is not done here: the tab asks over phone-pin-action, so
 * Android's own Add dialog is the confirmation.
 */
final class GameShelf {
    static final String PORT = "phone-games";
    static final String LIBRARY_PATH = "/api/v1/emulator/library";
    static final String STORE_FILE = "downloaded-games.json";
    static final String LIBRARY_FILE = "games-library.json";
    /** The largest ROM accepted: a GBA cartridge is at most 32 MB. */
    static final long MAX_ROM_BYTES = 64L * 1024 * 1024;
    static final long MAX_ART_BYTES = 8L * 1024 * 1024;

    /** What the shelf needs of the capability and the device. */
    interface Host {
        /** The backend URL of a path; throws IllegalStateException when the site is not set. */
        String url(String path);
        Http http();
        GameFetch fetch();
        /** The payload's state directory. */
        File stateDir();
        /** This app's external files folder (where RetroArch can read), or null. */
        File filesDir();
        /** The shortcut ids the launcher holds as pinned; empty when it does not say. */
        List<String> pinnedIds();
        /** The configured game: actions (settings lines). */
        List<Action> configuredGames();
        /** Every surface published again (a game joined or left the catalog). */
        void publish();
        void note(String message);
        /** Runs a GAME action by its id, as a tap on its shortcut would. */
        void play(String actionId) throws Exception;
        /** Whether the runner's config is written from home's setup (setting games.runnerConfig). */
        default boolean writesRunnerConfig() { return false; }
        /** This device's CPU types, most preferred first (Build.SUPPORTED_ABIS). */
        default List<String> abis() { return new ArrayList<>(); }
        /** The first of these packages that is installed; null for none. */
        default String installedOf(List<String> packages) { return null; }
        /** This app's private cache folder, where an emulator app waits to be installed. */
        default File cacheDir() { return stateDir(); }
        /** The screen in pixels {width, height}, any orientation; null when unknown. */
        default int[] screenSize() { return null; }
    }

    static final String RUNNER_JOB = "runner";
    /** The emulator's presentation folder under the games folder ({root} in home's files and settings). */
    static final String PRESENTATION_DIR = "retroarch";
    private final java.util.concurrent.atomic.AtomicBoolean presenting = new java.util.concurrent.atomic.AtomicBoolean();
    static final String RUNNER_APK = "runner.apk";
    /** An emulator app is far larger than a game: RetroArch is about 184 MB. */
    static final long MAX_APP_BYTES = 400L * 1024 * 1024;

    static final class Job {
        final String id;
        final String label;
        volatile String state = "waiting";   // waiting, downloading, done, failed
        volatile long bytes;
        volatile long total = -1;
        volatile String error = "";
        /** A finished app download: the file the shell installs. */
        volatile String file = "";

        Job(String id, String label) {
            this.id = id;
            this.label = label;
        }

        JSONObject json() throws Exception {
            JSONObject o = new JSONObject().put("id", id).put("label", label).put("state", state).put("bytes", bytes).put("total", total);
            if (!error.isEmpty()) o.put("error", error);
            if (!file.isEmpty()) o.put("file", file);
            return o;
        }
    }

    private final Host host;
    private final Object lock = new Object();
    private DownloadedGames store;
    private GameLibrary library;
    private final Map<String, Job> jobs = new LinkedHashMap<>();
    private final EmulatorRunner runner = RetroArchRunner.INSTANCE;
    /** Home's handheld setup for the runner, from the last list that reached home. */
    private volatile HandheldSetup setup = HandheldSetup.NONE;
    private volatile ExecutorService downloads;
    volatile java.util.function.LongSupplier clock = System::currentTimeMillis;

    GameShelf(Host host) { this.host = host; }

    void start() {
        downloads = Executors.newSingleThreadExecutor(r -> {
            Thread t = new Thread(r, "Daylight-game-download");
            t.setDaemon(true);
            return t;
        });
        // The emulator's config and presentation follow home from every start, not only when
        // someone opens the Games tab: a device set up from home stays in step with it.
        downloads.execute(this::refreshSetup);
    }

    void stop() {
        ExecutorService d = downloads;
        downloads = null;
        if (d != null) d.shutdownNow();
    }

    /** The downloaded games as GAME actions, for the catalog. None without a files folder. */
    List<Action> actions() {
        List<Action> out = new ArrayList<>();
        File files = host.filesDir();
        if (files == null) return out;
        for (DownloadedGames.Entry e : store().all()) {
            out.add(new Action(e.id, e.label, "game", Kind.GAME, DownloadedGames.actionValue(e, files)));
        }
        return out;
    }

    // ── the port ───────────────────────────────────────────────────────────────

    String handle(String request) throws Exception {
        JSONObject r = new JSONObject(request.isEmpty() ? "{\"op\":\"list\"}" : request);
        switch (r.optString("op")) {
            case "list": return list().toString();
            case "status": return status().toString();
            case "add": return add(r.optString("system", ""), r.optString("gameId", "")).toString();
            case "remove": return remove(r.optString("id", "")).toString();
            case "play": return play(r.optString("id", "")).toString();
            case "install-runner": return installRunner().toString();
            default: throw new IllegalArgumentException("Unknown request");
        }
    }

    /**
     * The library and every game's state. Asked of the backend each time; when home does
     * not answer, the last answer kept, with "offline" (no connection) or "error" (home
     * answered something else) saying why it may be old.
     */
    JSONObject list() throws Exception {
        String offline = null;
        GameLibrary lib = null;
        try {
            Http.Reply reply = host.http().get(host.url(LIBRARY_PATH));
            if (reply.ok()) {
                lib = GameLibrary.parse(reply.body);
                synchronized (lock) { library = lib; }
                write(new File(host.stateDir(), LIBRARY_FILE), lib.toJson());
            } else {
                offline = "Home answered with an error (" + reply.status + ")";
            }
        } catch (IllegalStateException notSet) {
            offline = "The household site is not set on this device";
        } catch (IOException down) {
            offline = "No connection to home";
        }
        if (lib == null) lib = library();
        if (offline == null) refreshSetup();
        JSONObject out = new JSONObject();
        if (offline != null) out.put("offline", offline);
        out.put("runner", runnerJson());
        out.put("games", games(lib));
        out.put("configured", configured());
        out.put("jobs", jobsJson());
        return out;
    }

    private JSONArray games(GameLibrary lib) throws Exception {
        Set<String> held = held();
        File files = host.filesDir();
        JSONArray out = new JSONArray();
        DownloadedGames d = store();
        Set<String> listed = new HashSet<>();
        for (GameLibrary.Game g : lib.all()) {
            String id = DownloadedGames.idFor(g.system, g.gameId);
            listed.add(id);
            DownloadedGames.Entry e = d.find(id);
            out.put(game(id, g.system, g.systemLabel, g.gameId, g.title,
                    e != null ? e.label : DownloadedGames.labelFor(g.title, g.gameId), e, held, files, coverUrl(g), g.coverAspect));
        }
        // A game downloaded once and since gone from the library still plays here.
        for (DownloadedGames.Entry e : d.all()) {
            if (listed.contains(e.id)) continue;
            out.put(game(e.id, e.system, GameLibrary.systemLabel(null, e.system), e.gameId, e.label, e.label, e, held, files, "", aspectOf(lib, e.system)));
        }
        return out;
    }

    private JSONObject game(String id, String system, String systemLabel, String gameId, String title, String label,
                            DownloadedGames.Entry e, Set<String> held, File files, String cover, double aspect) throws Exception {
        String state = e == null ? "available" : held.contains(id) ? "home" : "downloaded";
        JSONObject o = new JSONObject().put("id", id).put("system", system).put("systemLabel", systemLabel)
                .put("coverAspect", aspect)
                .put("gameId", gameId).put("title", title).put("label", label).put("state", state).put("cover", cover);
        if (e != null) {
            o.put("bytes", e.bytes);
            if (!e.artFile.isEmpty() && files != null) o.put("art", new File(files, e.artFile).getPath());
        }
        return o;
    }

    /** The configured game: lines, with whether the launcher holds each and their art. */
    private JSONArray configured() throws Exception {
        Set<String> held = held();
        File files = host.filesDir();
        JSONArray out = new JSONArray();
        for (Action a : host.configuredGames()) {
            String system = a.value.substring(0, a.value.indexOf(':'));
            JSONObject o = new JSONObject().put("id", a.id).put("label", a.label).put("system", system)
                    .put("systemLabel", GameLibrary.systemLabel(null, system))
                    .put("state", held.contains(a.id) ? "home" : "set-up");
            File art = files == null ? null : artOf(files, a.id);
            if (art != null) o.put("art", art.getPath());
            out.put(o);
        }
        return out;
    }

    private static File artOf(File files, String id) {
        for (String ext : new String[] { ".jpg", ".png", ".webp" }) {
            File f = new File(new File(files, "boxart"), id + ext);
            if (f.isFile()) return f;
        }
        return null;
    }

    /** Action ids the launcher holds a pinned shortcut of (pin-<id>, or the id itself). */
    private Set<String> held() {
        Set<String> out = new HashSet<>();
        try {
            for (String s : host.pinnedIds()) out.add(s.startsWith(SurfacePlan.PIN_PREFIX) ? s.substring(SurfacePlan.PIN_PREFIX.length()) : s);
        } catch (RuntimeException launcherDidNotSay) { /* none shown as on the home screen */ }
        return out;
    }

    /** A system's box shape from any listed game of that system; square when none is listed. */
    private static double aspectOf(GameLibrary lib, String system) {
        for (GameLibrary.Game g : lib.all()) if (g.system.equals(system)) return g.coverAspect;
        return 1.0;
    }

    private String coverUrl(GameLibrary.Game g) {
        try { return host.url(g.coverPath()); } catch (IllegalStateException notSet) { return ""; }
    }

    // ── the emulator app ───────────────────────────────────────────────────────

    /**
     * Home's handheld setup for the runner, and its config file written from it in the games
     * folder (only when the text changed, and only where games.runnerConfig is on). A home without the route, or a failure, leaves the
     * last setup and the file as they were: games still start, on the emulator's own config.
     */
    void refreshSetup() {
        try {
            Http.Reply reply = host.http().get(host.url(HandheldSetup.PATH));
            if (!reply.ok()) return;
            HandheldSetup s = HandheldSetup.parse(reply.body, runner);
            setup = s;
            File files = host.filesDir();
            if (files == null) return;
            if (!host.writesRunnerConfig() || s.settings.isEmpty()) {
                // Games start on the emulator's own config: a file written earlier goes.
                if (new File(files, runner.configFile()).delete()) host.note("removed " + runner.id() + " config");
                return;
            }
            File root = new File(files, PRESENTATION_DIR);
            Map<String, String> settings = new LinkedHashMap<>();
            for (Map.Entry<String, String> e : s.settings.entrySet()) settings.put(e.getKey(), e.getValue().replace("{root}", root.getPath()));
            if (!s.presentationPath.isEmpty()) syncPresentation(s.presentationPath, root);
            String text = runner.renderConfig(settings);
            File cfg = new File(files, runner.configFile());
            if (cfg.isFile() && text.equals(read(cfg))) return;
            if (!files.isDirectory() && !files.mkdirs()) return;
            File part = new File(files, runner.configFile() + ".part");
            Files.write(part.toPath(), text.getBytes(StandardCharsets.UTF_8));
            cfg.delete();
            if (!part.renameTo(cfg)) { part.delete(); return; }
            host.note("wrote " + runner.id() + " config (" + s.settings.size() + " settings)");
        } catch (Exception notNow) {
            host.note("handheld setup not read: " + notNow.getClass().getSimpleName());
        }
    }

    /**
     * Home's presentation (bezels, shaders, per-core overrides) copied into the device's own
     * folder for this screen, on the download thread: one at a time, and never on the caller's.
     */
    private void syncPresentation(String path, File root) {
        int[] size = host.screenSize();
        ExecutorService d = downloads;
        if (size == null || d == null || !presenting.compareAndSet(false, true)) return;
        d.execute(() -> {
            try {
                int n = PresentationSync.sync(new PresentationSync.Io() {
                    @Override public String url(String p) { return host.url(p); }
                    @Override public Http http() { return host.http(); }
                    @Override public GameFetch fetch() { return host.fetch(); }
                    @Override public void note(String m) { host.note(m); }
                }, path, size[0], size[1], root);
                if (n != 0) host.note(runner.id() + " presentation: " + (n < 0 ? "home has none" : n + " files updated"));
            } catch (Exception failed) {
                host.note(runner.id() + " presentation not synced: " + failed.getClass().getSimpleName());
            } finally {
                presenting.set(false);
            }
        });
    }

    /** Whether the runner is installed, and when it is not, what home offers for this device. */
    private JSONObject runnerJson() throws Exception {
        String installed = host.installedOf(runner.packages());
        JSONObject o = new JSONObject().put("id", runner.id()).put("label", runner.label()).put("installed", installed != null);
        if (installed != null) return o.put("package", installed);
        HandheldSetup.App app = setup.appFor(host.abis());
        if (app != null) o.put("offer", new JSONObject().put("version", app.version).put("bytes", app.bytes));
        return o;
    }

    /** Downloads the runner's app for this device into the private cache; the shell installs it. */
    JSONObject installRunner() throws Exception {
        HandheldSetup.App app = setup.appFor(host.abis());
        if (app == null) throw new IllegalStateException("Home has no " + runner.label() + " for this device; open Games again once home answers");
        Job job;
        synchronized (lock) {
            Job running = jobs.get(RUNNER_JOB);
            if (running != null && ("waiting".equals(running.state) || "downloading".equals(running.state))) {
                return new JSONObject().put("started", true).put("id", RUNNER_JOB);
            }
            job = new Job(RUNNER_JOB, runner.label());
            jobs.put(RUNNER_JOB, job);
        }
        ExecutorService d = downloads;
        if (d == null) throw new IllegalStateException("Daylight is stopping; try again");
        d.execute(() -> downloadApp(app, job));
        host.note("downloading " + app.packageName + " " + app.version);
        return new JSONObject().put("started", true).put("id", RUNNER_JOB);
    }

    void downloadApp(HandheldSetup.App app, Job job) {
        job.state = "downloading";
        File dir = host.cacheDir();
        File part = new File(dir, RUNNER_APK + ".part");
        File dest = new File(dir, RUNNER_APK);
        try {
            if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException("no folder");
            GameFetch.Fetched got = host.fetch().to(host.url(app.path), part, MAX_APP_BYTES, (b, t) -> { job.bytes = b; job.total = t; });
            if (app.bytes > 0 && got.bytes != app.bytes) throw new IOException("size differs");
            if (!app.sha256.isEmpty() && !app.sha256.equals(sha256(part))) throw new SecurityException("checksum differs");
            dest.delete();
            if (!part.renameTo(dest)) throw new IOException("rename failed");
            job.bytes = got.bytes;
            job.file = dest.getPath();
            job.state = "done";
            host.note("downloaded " + app.packageName + " (" + got.bytes + " bytes)");
        } catch (Exception e) {
            part.delete();
            job.error = e instanceof SecurityException ? "The download did not match what home offered" : words(e);
            job.state = "failed";
            host.note(app.packageName + " did not download: " + e.getClass().getSimpleName());
        }
    }

    static String sha256(File f) throws Exception {
        java.security.MessageDigest md = java.security.MessageDigest.getInstance("SHA-256");
        try (InputStream in = new FileInputStream(f)) {
            byte[] buf = new byte[1 << 16];
            int n;
            while ((n = in.read(buf)) > 0) md.update(buf, 0, n);
        }
        StringBuilder hex = new StringBuilder();
        for (byte b : md.digest()) hex.append(String.format("%02x", b & 0xff));
        return hex.toString();
    }

    JSONObject status() throws Exception { return new JSONObject().put("jobs", jobsJson()); }

    private JSONArray jobsJson() throws Exception {
        JSONArray out = new JSONArray();
        synchronized (lock) { for (Job j : jobs.values()) out.put(j.json()); }
        return out;
    }

    /**
     * Starts downloading a game of the library. Answers at once; the download runs on its
     * own thread, one at a time, and its progress and outcome are in status().
     */
    JSONObject add(String system, String gameId) throws Exception {
        GameLibrary.Game g = library().find(system, gameId);
        if (g == null) throw new IllegalArgumentException("This game is not in the library any more. Open Games again to reload the list.");
        File files = host.filesDir();
        if (files == null) throw new IllegalStateException("This device has no storage for games right now");
        String id = DownloadedGames.idFor(system, gameId);
        String label = DownloadedGames.labelFor(g.title, g.gameId);
        Job job;
        synchronized (lock) {
            Job running = jobs.get(id);
            if (running != null && ("waiting".equals(running.state) || "downloading".equals(running.state))) {
                return new JSONObject().put("started", true).put("id", id);
            }
            if (store().find(id) == null && store().full()) throw new IllegalStateException("Too many games are downloaded; remove one first");
            job = new Job(id, label);
            jobs.put(id, job);
        }
        ExecutorService d = downloads;
        if (d == null) throw new IllegalStateException("Daylight is stopping; try again");
        d.execute(() -> download(g, id, label, files, job));
        host.note("downloading game " + id);
        return new JSONObject().put("started", true).put("id", id);
    }

    /** The ROM, then the cover (a cover that does not come leaves the game without one), then the entry. */
    void download(GameLibrary.Game g, String id, String label, File files, Job job) {
        job.state = "downloading";
        File romDir = new File(files, "roms/" + g.system);
        File part = new File(romDir, g.gameId + ".part");
        try {
            if (!romDir.isDirectory() && !romDir.mkdirs()) throw new IOException("no folder");
            GameFetch.Fetched rom = host.fetch().to(host.url(g.romPath()), part, MAX_ROM_BYTES, (b, t) -> { job.bytes = b; job.total = t; });
            if (rom.bytes <= 0) throw new IOException("empty");
            String romFile = DownloadedGames.romFile(g.system, g.gameId, isZip(part));
            File dest = new File(files, romFile);
            // An earlier download of the same game under another extension goes.
            for (String ext : new String[] { "nes", "sfc", "bin", "gb", "gbc", "gba", "zip" }) {
                File other = new File(romDir, g.gameId + "." + ext);
                if (!other.equals(dest)) other.delete();
            }
            if (!part.renameTo(dest)) throw new IOException("rename failed");
            String artFile = cover(g, id, files);
            DownloadedGames.Entry e = new DownloadedGames.Entry(g.system, g.gameId, label, romFile, artFile, rom.bytes, clock.getAsLong());
            synchronized (lock) {
                if (!store().put(e)) throw new IllegalStateException("full");
                save();
            }
            job.bytes = rom.bytes;
            job.state = "done";
            host.note("downloaded game " + id + " (" + rom.bytes + " bytes" + (artFile.isEmpty() ? ", no cover" : "") + ")");
            try { host.publish(); } catch (RuntimeException launcher) { host.note("could not publish after a download: " + launcher.getClass().getSimpleName()); }
        } catch (Exception e) {
            part.delete();
            job.error = words(e);
            job.state = "failed";
            host.note("game " + id + " did not download: " + e.getClass().getSimpleName());
        }
    }

    /** The cover as boxart/<id>.<jpg|png|webp>, by its first bytes; "" when it did not come. */
    private String cover(GameLibrary.Game g, String id, File files) {
        File dir = new File(files, "boxart");
        File part = new File(dir, id + ".part");
        try {
            if (!dir.isDirectory() && !dir.mkdirs()) return "";
            host.fetch().to(host.url(g.coverPath()), part, MAX_ART_BYTES, null);
            String ext = imageExtension(part);
            if (ext == null) { part.delete(); return ""; }
            for (String other : new String[] { "jpg", "png", "webp" }) new File(dir, id + "." + other).delete();
            File dest = new File(dir, id + "." + ext);
            if (!part.renameTo(dest)) { part.delete(); return ""; }
            return "boxart/" + id + "." + ext;
        } catch (Exception noCover) {
            part.delete();
            host.note("game " + id + " has no cover: " + noCover.getClass().getSimpleName());
            return "";
        }
    }

    /** Deletes a downloaded game's ROM and cover and forgets it. Its shortcut is disabled at the publish. */
    JSONObject remove(String id) throws Exception {
        DownloadedGames.Entry e;
        synchronized (lock) {
            e = store().remove(id);
            if (e == null) throw new IllegalArgumentException("This game is not downloaded");
            save();
            jobs.remove(id);
        }
        File files = host.filesDir();
        if (files != null) {
            new File(files, e.romFile).delete();
            if (!e.artFile.isEmpty()) new File(files, e.artFile).delete();
        }
        host.note("removed game " + id);
        try { host.publish(); } catch (RuntimeException launcher) { host.note("could not publish after a removal: " + launcher.getClass().getSimpleName()); }
        return new JSONObject().put("removed", id);
    }

    /** Only a game: a downloaded one, or a configured game: line. */
    JSONObject play(String id) throws Exception {
        boolean game = store().find(id) != null;
        for (Action a : host.configuredGames()) game |= a.id.equals(id);
        if (!game) throw new IllegalArgumentException("This game is not on this device");
        host.play(id);
        return new JSONObject().put("started", id);
    }

    static String words(Exception e) {
        if (e instanceof GameFetch.Refused) {
            int s = ((GameFetch.Refused) e).status;
            return s == 404 ? "Home does not have this game's file" : "Home answered with an error (" + s + ")";
        }
        if (e instanceof GameFetch.TooLarge) return "The game's file is too large";
        if (e instanceof IllegalStateException && "full".equals(e.getMessage())) return "Too many games are downloaded; remove one first";
        if (e instanceof java.net.SocketTimeoutException) return "Home stopped answering";
        if (e instanceof java.net.UnknownHostException || e instanceof java.net.ConnectException) return "No connection to home";
        if (e instanceof IOException && String.valueOf(e.getMessage()).contains("ENOSPC")) return "Not enough space on this device";
        if (e instanceof IOException) return "The download stopped part-way";
        return "The game could not be saved";
    }

    // ── files ──────────────────────────────────────────────────────────────────

    static boolean isZip(File f) {
        byte[] head = head(f, 4);
        return head.length == 4 && head[0] == 'P' && head[1] == 'K' && head[2] == 3 && head[3] == 4;
    }

    /** jpg, png or webp by the file's first bytes; null for anything else. */
    static String imageExtension(File f) {
        byte[] h = head(f, 12);
        if (h.length >= 3 && (h[0] & 0xff) == 0xff && (h[1] & 0xff) == 0xd8 && (h[2] & 0xff) == 0xff) return "jpg";
        if (h.length >= 8 && (h[0] & 0xff) == 0x89 && h[1] == 'P' && h[2] == 'N' && h[3] == 'G') return "png";
        if (h.length >= 12 && h[0] == 'R' && h[1] == 'I' && h[2] == 'F' && h[3] == 'F' && h[8] == 'W' && h[9] == 'E' && h[10] == 'B' && h[11] == 'P') return "webp";
        return null;
    }

    private static byte[] head(File f, int n) {
        byte[] b = new byte[n];
        try (InputStream in = new FileInputStream(f)) {
            int got = 0, r;
            while (got < n && (r = in.read(b, got, n - got)) > 0) got += r;
            return got == n ? b : java.util.Arrays.copyOf(b, got);
        } catch (IOException unreadable) {
            return new byte[0];
        }
    }

    private DownloadedGames store() {
        synchronized (lock) {
            if (store == null) store = DownloadedGames.fromJson(read(new File(host.stateDir(), STORE_FILE)));
            return store;
        }
    }

    /** This run's library, else the one kept from the last answer. */
    private GameLibrary library() {
        synchronized (lock) {
            if (library == null) library = GameLibrary.parse(read(new File(host.stateDir(), LIBRARY_FILE)));
            return library;
        }
    }

    private void save() { write(new File(host.stateDir(), STORE_FILE), store().toJson()); }

    private String read(File f) {
        try {
            return f.isFile() ? new String(Files.readAllBytes(f.toPath()), StandardCharsets.UTF_8) : null;
        } catch (IOException unreadable) {
            host.note("could not read " + f.getName() + ": " + unreadable.getClass().getSimpleName());
            return null;
        }
    }

    private void write(File f, String text) {
        try {
            File dir = f.getParentFile();
            if (dir != null && !dir.isDirectory() && !dir.mkdirs()) throw new IOException("no state directory");
            File part = new File(f.getPath() + ".part");
            Files.write(part.toPath(), text.getBytes(StandardCharsets.UTF_8));
            if (!part.renameTo(f)) throw new IOException("rename failed");
        } catch (IOException disk) {
            host.note("could not save " + f.getName() + ": " + disk.getClass().getSimpleName());
        }
    }
}
