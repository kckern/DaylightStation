package net.kckern.daylight.cap.mediaservice.shell;

import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Log;

import androidx.media3.common.C;
import androidx.media3.common.DeviceInfo;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MediaMetadata;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.common.SimpleBasePlayer;
import androidx.media3.common.Timeline;

import com.google.common.collect.ImmutableList;
import com.google.common.util.concurrent.Futures;
import com.google.common.util.concurrent.ListenableFuture;
import com.google.common.util.concurrent.SettableFuture;

import org.json.JSONObject;

import java.util.List;
import java.util.concurrent.Executor;

/**
 * A screen's session (the living-room TV, the office) as a Media3 Player, so the same
 * controller, notification and lock-screen card that drive this phone's own playback
 * drive a screen. The adapter pattern of the benchmark (ops:docs/_wip/audits/
 * 2026-11-25-player-benchmark-jellyfin-navidrome.md): Media3's Player interface is the
 * one player contract, and the commands it makes available are what the screen can do.
 *
 * The screen owns its session. What this player shows is the screen's last answer, with
 * the position carried forward while it plays; a command is sent, and its future
 * completes only once the screen's session has been read again, so the controls settle
 * on what the screen did rather than on what was asked. A command the screen did not
 * confirm is reported on the status line, never shown as done.
 *
 * Main thread only, like every Player. The network is the payload's (Link, on io).
 */
final class ScreenPlayer extends SimpleBasePlayer {
    private static final String TAG = "Daylight-Media";
    /** How long a refused command's line stays up before the screen's own line returns. */
    private static final long COMMAND_LINE_MS = 8000;
    /**
     * Failed reads in a row that keep the last good answer on show (greyed: no commands)
     * before it is replaced. One VPN blip must not empty the remote, drop the notification
     * and let the service stop while the TV plays on.
     */
    static final int MISS_LIMIT = 3;
    /** ...and for at least this long, so a 1 s watch poll does not use up MISS_LIMIT in 3 s. */
    static final long MISS_KEEP_MS = 20_000;
    /** A command still waiting this long is not sent: a late pause or skip is worse than none. */
    static final long STALE_COMMAND_MS = 5000;

    /** The payload's screen ops. Called on io, never on the main thread. */
    interface Link {
        JSONObject session(String device) throws Exception;
        JSONObject command(JSONObject request) throws Exception;
    }

    /** The line under the controls changed ("Office Screen is off", "Paused by Phone"). */
    interface Status { void changed(String line); }

    private final Handler main;
    private final Executor reads;
    /** One command at a time, in tap order. Separate from reads, so a slow read never delays a tap. */
    private final Executor commandsOut;
    /** Per kind (play/pause, volume), the newest command; an older one still waiting is dropped. */
    private final java.util.concurrent.ConcurrentHashMap<String, Long> newest = new java.util.concurrent.ConcurrentHashMap<>();
    private final java.util.concurrent.atomic.AtomicLong sequence = new java.util.concurrent.atomic.AtomicLong();
    private final Link link;
    private final Status status;

    private String device;
    private String name = "";
    private ScreenSnapshot snap = ScreenSnapshot.unreachable();
    private long snapAt;
    /** The screen says it plays but its position has not moved between two answers. */
    private boolean stalled;
    /** A screen that reports position 0 for what it plays is carried forward, not frozen (RemoteProgress). */
    private final RemoteProgress progress = new RemoteProgress();
    /** A seek sent to the screen that it has not finished: the bar stays at the target meanwhile (PendingSeek). */
    private final PendingSeek pendingSeek = new PendingSeek();
    /** The other controls' intents against what the screen reports (Intent; the UI shows the intent, the screen owns the outcome). */
    private final Intent<Boolean> playIntent = PlayerIntents.playPause(SystemClock::elapsedRealtime);
    private final Intent<Float> speedIntent = PlayerIntents.speed(SystemClock::elapsedRealtime);
    private final Intent<Integer> volumeIntent = PlayerIntents.volume(SystemClock::elapsedRealtime);
    private final Intent<String> itemIntent = PlayerIntents.item(SystemClock::elapsedRealtime);
    private final Intent<String> queueIntent = PlayerIntents.queueEdit(SystemClock::elapsedRealtime);
    /** While a seek is held (and for the timeout line after it) the state and status are re-read every second. */
    private final Runnable seekTick = new Runnable() {
        @Override public void run() {
            invalidateState();
            publishStatus();
            if (anyGap()) main.postDelayed(this, 500);
        }
    };

    private boolean anyGap() {
        long now = SystemClock.elapsedRealtime();
        return pendingSeek.open(now) || !intentLine().isEmpty() || playIntent.isOpen() || volumeIntent.isOpen() || speedIntent.isOpen() || itemIntent.isOpen() || queueIntent.isOpen();
    }

    /** A control was used: re-read the state and status now and every half second while a gap is open (the cue appears after 300 ms). */
    private void tickIntents() {
        main.removeCallbacks(seekTick);
        main.postDelayed(seekTick, 350);
    }

    private void askItem(int index) {
        if (index < 0 || index >= snap.entries.size()) return;
        ScreenSnapshot.Entry e = snap.entries.get(index);
        itemIntent.ask(PlayerIntents.pack(e.queueItemId, e.title));
        tickIntents();
    }
    private long generation;
    private boolean reading;
    private String commandLine = "";
    private long commandLineAt;
    private String shownLine;
    /** Failed reads in a row; while 1..MISS_LIMIT-1 the last good answer stays, without commands. */
    private int misses;
    private long firstMissAt;
    private String missLine = "";

    ScreenPlayer(Looper looper, Executor reads, Executor commands, Link link, Status status) {
        super(looper);
        this.main = new Handler(looper);
        this.reads = reads;
        this.commandsOut = commands;
        this.link = link;
        this.status = status;
    }

    /** Points the player at a screen. The previous screen's answers still in flight are dropped. */
    void setScreen(String device, String name) { setScreen(device, name, null, 0); }

    /**
     * As above, starting from what the screen was last seen doing ({@code seed}, read at
     * {@code seedAt} on the elapsed clock: the picker's check or the remote's last read),
     * shown greyed (no commands) until this screen's first read, instead of nothing.
     */
    void setScreen(String device, String name, ScreenSnapshot seed, long seedAt) {
        if (device != null && device.equals(this.device)) {
            // The same screen, perhaps with its real name now (the list loaded after the pick).
            if (name != null && !name.isEmpty() && !name.equals(device) && !name.equals(this.name)) {
                this.name = name;
                invalidateState();
                shownLine = null;
                publishStatus();
            }
            refresh();
            return;
        }
        generation++;
        this.device = device;
        this.name = name == null || name.isEmpty() ? String.valueOf(device) : name;
        boolean seeded = seed != null && !seed.failed();
        snap = seeded ? seed : ScreenSnapshot.unreachable();
        snapAt = seeded ? seedAt : SystemClock.elapsedRealtime();
        unconfirmed = seeded;
        reading = false;
        commandLine = "";
        misses = 0;
        missLine = "";
        Log.i(TAG, "remote screen " + device);
        invalidateState();
        // Not the previous screen's line: say what is happening until this one answers.
        shownLine = null;
        shownLocked = lockedWords();
        String line = seeded ? "Checking " + this.name + "…" : "Connecting to " + this.name + "…";
        status.changed(line);
        shownLine = line;
        refresh();
    }

    /** The shown answer is a remembered one, not yet read from the screen: shown greyed, no commands. */
    private boolean unconfirmed;

    String device() { return device; }

    /** The shown answer was read from the screen (not a remembered stand-in, not the placeholder before the first read). */
    boolean answered() { return device != null && !unconfirmed && !snap.failed(); }

    String screenName() { return name; }

    ScreenSnapshot snapshot() { return snap; }

    /** Reads the screen's session once; a read already in flight is not doubled. */
    void refresh() {
        if (device == null || reading) return;
        reading = true;
        final long gen = generation;
        final String target = device;
        reads.execute(() -> {
            ScreenSnapshot answer = read(target);
            main.post(() -> {
                if (gen != generation) return;
                reading = false;
                apply(answer);
            });
        });
    }

    private ScreenSnapshot read(String target) {
        try {
            return ScreenSnapshot.parse(link.session(target));
        } catch (net.kckern.daylight.api.PayloadPort.NotReadyException starting) {
            return ScreenSnapshot.unreachable("Starting up…");
        } catch (Exception unreachable) {
            return ScreenSnapshot.unreachable();
        }
    }

    private void apply(ScreenSnapshot answer) {
        if (unconfirmed) {
            // The remembered answer was a stand-in: whatever the screen says now replaces it.
            unconfirmed = false;
            snap = ScreenSnapshot.unreachable();
        }
        if (answer.failed()) {
            if (misses == 0) firstMissAt = SystemClock.elapsedRealtime();
            misses++;
            missLine = answer.statusLine(name);
            reportIntents(snap, SystemClock.elapsedRealtime(), true);
            boolean keep = misses < MISS_LIMIT || SystemClock.elapsedRealtime() - firstMissAt < MISS_KEEP_MS;
            if (keep && !snap.failed() && snap.reach != ScreenSnapshot.Reach.NOT_ON && device != null) {
                // Keep showing what the screen last said; commands wait until it answers again.
                Log.w(TAG, "remote read failed " + misses + "/" + MISS_LIMIT + ", keeping the last answer");
                invalidateState();
                publishStatus();
                return;
            }
        } else {
            misses = 0;
            missLine = "";
        }
        ScreenSnapshot.Entry before = snap.currentEntry(), now = answer.currentEntry();
        snap = answer;
        snapAt = SystemClock.elapsedRealtime();
        pendingSeek.onSnapshot(answer.positionMs, answer.state, snapAt);
        reportIntents(answer, snapAt, false);
        progress.onAnswer(now == null ? "" : now.queueItemId, "playing".equals(answer.state) && answer.online(), answer.positionMs, snapAt);
        stalled = "playing".equals(answer.state) && !progress.moving();
        invalidateState();
        publishStatus();
    }

    /** Whether the share on the screen is one this phone started (it has the hand-off's art and by-line). */
    private boolean startedHere() {
        ScreenSnapshot.Entry e = snap.currentEntry();
        return e != null && ScreenShareHint.of(e) != null;
    }

    /** Feeds an answer (or the loss of contact) to each control's intent. */
    private void reportIntents(ScreenSnapshot answer, long at, boolean lost) {
        boolean buffering = "buffering".equals(answer.state) || "loading".equals(answer.state) || "stalled".equals(answer.state);
        String by = overriddenBy(answer);
        ScreenSnapshot.Entry e = answer.currentEntry();
        playIntent.report(ScreenCommands.playWhenReady(answer), at, buffering, lost, by);
        if (answer.rate > 0) speedIntent.report(answer.rate, at, false, lost, by);
        if (answer.volume >= 0) volumeIntent.report(answer.volume, at, false, lost, by);
        itemIntent.report(e == null ? "" : PlayerIntents.pack(e.queueItemId, e.title), at, buffering, lost, by);
        queueIntent.report(queueOrder(answer), at, false, lost, by);
    }

    private static String queueOrder(ScreenSnapshot s) {
        String[] ids = new String[s.entries.size()];
        for (int i = 0; i < ids.length; i++) ids[i] = s.entries.get(i).queueItemId;
        return PlayerIntents.order(ids);
    }

    /** The entries as the queue should read now: in the order a pending edit asked for (a moved row in its new place, a removed one gone), else the screen's. */
    private java.util.List<ScreenSnapshot.Entry> shownEntries() {
        String actual = queueOrder(snap);
        String shown = queueIntent.shown(actual);
        if (shown.equals(actual)) return snap.entries;
        java.util.Map<String, ScreenSnapshot.Entry> byId = new java.util.LinkedHashMap<>();
        for (ScreenSnapshot.Entry e : snap.entries) byId.put(e.queueItemId, e);
        java.util.List<ScreenSnapshot.Entry> out = new java.util.ArrayList<>();
        for (String id : shown.isEmpty() ? new String[0] : shown.split(",")) { ScreenSnapshot.Entry e = byId.remove(id); if (e != null) out.add(e); }
        return out.isEmpty() && !shown.isEmpty() ? snap.entries : out;
    }

    /** Who changed it when the screen's note says someone else did ("Paused by the TV remote"); "" when it was this phone or nobody. */
    static String overriddenBy(ScreenSnapshot s) {
        String note = s.note == null ? "" : s.note;
        boolean someoneElse = ("paused".equals(s.noteKind) || "stopped".equals(s.noteKind) || "replaced".equals(s.noteKind))
                && !note.isEmpty() && !note.toLowerCase(java.util.Locale.ROOT).contains("phone");
        if (!someoneElse) return "";
        int by = note.toLowerCase(java.util.Locale.ROOT).indexOf(" by ");
        return by < 0 ? note : note.substring(by + 4);
    }

    /** The words of whichever control has a gap open now: seek first, then play, volume, item. */
    private String intentLine() {
        long now = SystemClock.elapsedRealtime();
        String line = pendingSeek.line(now);
        if (line.isEmpty()) line = playIntent.line(name);
        if (line.isEmpty()) line = volumeIntent.line(name);
        if (line.isEmpty()) line = speedIntent.line(name);
        if (line.isEmpty()) line = itemIntent.line(name);
        if (line.isEmpty()) line = queueIntent.line(name);
        return line;
    }

    /** What the screen is doing now (idle, off, …): the player shows a different stage for each. */
    ScreenSnapshot.Reach reach() { return snap.reach; }

    /** The controls the target refuses (config.locked), as a comma list for the session extras; "" for none. */
    String lockedWords() { return lockedWords(snap.locked); }

    static String lockedWords(java.util.Set<String> locked) {
        java.util.List<String> sorted = new java.util.ArrayList<>(locked);
        java.util.Collections.sort(sorted);
        return String.join(",", sorted);
    }

    /** The locked list last published with the line: a change is published even when the line is the same. */
    private String shownLocked;

    private void publishStatus() {
        String line = unconfirmed ? "Checking " + name + "…"
                : misses > 0 && !missLine.isEmpty() ? missLine
                : !intentLine().isEmpty() ? intentLine()
                : !commandLine.isEmpty() && SystemClock.elapsedRealtime() - commandLineAt < COMMAND_LINE_MS
                ? commandLine : snap.statusLine(name, startedHere());
        String locked = lockedWords();
        if (line.equals(shownLine) && locked.equals(shownLocked)) return;
        shownLine = line;
        shownLocked = locked;
        status.changed(line);
    }

    // ── the state Media3 reads ───────────────────────────────────────────────

    @Override protected State getState() {
        State.Builder b = new State.Builder()
                .setAvailableCommands(commands())
                .setDeviceInfo(new DeviceInfo(DeviceInfo.PLAYBACK_TYPE_REMOTE, 0, 100))
                .setDeviceVolume(volumeIntent.shown(Math.max(0, snap.volume)))
                .setPlaybackParameters(new androidx.media3.common.PlaybackParameters(speedIntent.shown(snap.rate > 0 ? snap.rate : 1f)))
                .setShuffleModeEnabled(snap.shuffle)
                .setRepeatMode(ScreenCommands.repeatMode(snap.repeat))
                .setSeekBackIncrementMs(CarControls.SEEK_STEP_MS)
                .setSeekForwardIncrementMs(CarControls.SEEK_STEP_MS)
                .setPlayWhenReady(playIntent.shown(ScreenCommands.playWhenReady(snap)), Player.PLAY_WHEN_READY_CHANGE_REASON_REMOTE)
                .setPlaybackState(ScreenCommands.playbackState(snap));
        if ("error".equals(snap.state) && snap.online()) {
            b.setPlayerError(new PlaybackException(name + " could not play this", null,
                    PlaybackException.ERROR_CODE_REMOTE_ERROR));
        }
        if (!snap.entries.isEmpty()) {
            ImmutableList.Builder<MediaItemData> playlist = ImmutableList.builder();
            java.util.List<ScreenSnapshot.Entry> shownList = shownEntries();
            for (ScreenSnapshot.Entry e : shownList) playlist.add(item(e));
            b.setPlaylist(playlist.build());
            b.setCurrentMediaItemIndex(Math.max(0, shownIndex()));
            b.setContentPositionMs(position());
        }
        return b.build();
    }

    /** The item to show as current: the one asked for while a next or previous is open, else the screen's. */
    private int shownIndex() {
        ScreenSnapshot.Entry e = snap.currentEntry();
        String actual = e == null ? "" : PlayerIntents.pack(e.queueItemId, e.title);
        String shown = itemIntent.shown(actual);
        String id = shown.indexOf('|') < 0 ? shown : shown.substring(0, shown.indexOf('|'));
        java.util.List<ScreenSnapshot.Entry> list = shownEntries();
        for (int i = 0; i < list.size(); i++) if (list.get(i).queueItemId.equals(id)) return i;
        return snap.current;
    }

    private MediaItemData item(ScreenSnapshot.Entry e) {
        String by = e.video ? ScreenShareHint.byline(e, name) : name;
        MediaMetadata.Builder meta = new MediaMetadata.Builder()
                .setTitle(e.title).setArtist(by).setDisplayTitle(e.title);
        // A video says so (Now playing then shows its poster, not music's controls); a share this phone started keeps its own art.
        if (e.video) {
            android.os.Bundle extras = new android.os.Bundle();
            extras.putBoolean(NodeItems.EXTRA_VIDEO, true);
            if (!e.backdrop.isEmpty()) extras.putString(NodeItems.EXTRA_BACKDROP, e.backdrop);
            // The share the screen says the item carries (currentItem.share): Now playing follows a share by it, never by the id alone.
            if (e.share != null) {
                if (!e.share.jobId.isEmpty()) extras.putString(ShareRef.EXTRA_JOB, e.share.jobId);
                if (e.share.playlist()) {
                    extras.putString(ShareRef.EXTRA_PLAYLIST, e.share.playlistId);
                    extras.putInt(ShareRef.EXTRA_INDEX, e.share.index);
                }
                // The screen's own provisional frame (currentItem.share.upgrade): the phone's HD mark mirrors it exactly.
                if (e.share.upgrade) {
                    extras.putBoolean(ShareRef.EXTRA_UPGRADE, true);
                    extras.putFloat(ShareRef.EXTRA_UPGRADE_PROGRESS, e.share.upgradeProgress);
                }
                // Media3 compares metadata without its extras, so an item whose only change is the upgrade (the screen's
                // swap dropping it, or its progress) would reach no controller and the mark would stay. The same state in
                // a compared field nothing draws makes it a change.
                meta.setStation(upgradeStamp(e.share));
            }
            meta.setExtras(extras);
        } else {
            // A text item carries its kind (and a talk its picture) as the phone's own queue does: Now playing shows
            // its text following the screen, and the preloader warms that text (spec 7.7).
            java.util.Map<String, Object> text = textExtras(e);
            if (!text.isEmpty()) {
                android.os.Bundle extras = new android.os.Bundle();
                for (java.util.Map.Entry<String, Object> x : text.entrySet()) {
                    if (x.getValue() instanceof Boolean) extras.putBoolean(x.getKey(), (Boolean) x.getValue());
                    else extras.putString(x.getKey(), String.valueOf(x.getValue()));
                }
                meta.setExtras(extras);
            }
        }
        String art = ScreenShareHint.art(e);
        if (art.startsWith("https://")) meta.setArtworkUri(Uri.parse(art));
        MediaItem media = new MediaItem.Builder().setMediaId(e.contentId).setMediaMetadata(meta.build()).build();
        return new MediaItemData.Builder(e.queueItemId)
                .setMediaItem(media)
                .setDurationUs(e.durationMs > 0 ? e.durationMs * 1000 : C.TIME_UNSET)
                .setIsSeekable(e.durationMs > 0)
                .build();
    }

    /** A screen item's text extras ({@link TextFields}): its kind, and the picture for a talk; empty for anything else. Pure. */
    static java.util.Map<String, Object> textExtras(ScreenSnapshot.Entry e) {
        java.util.Map<String, Object> x = new java.util.LinkedHashMap<>();
        if (e == null || e.textKind.isEmpty()) return x;
        x.put(TextFields.EXTRA_TEXT, e.textKind);
        if (e.picture) x.put(TextFields.EXTRA_PICTURE, true);
        return x;
    }

    /** A share's upgrade as a compared metadata value: null with none, else its whole percent (or "?" when unknown). Pure. */
    static String upgradeStamp(ShareRef share) {
        if (share == null || !share.upgrade) return null;
        return "hd:" + (share.upgradeProgress < 0 ? "?" : String.valueOf(Math.round(share.upgradeProgress * 100)));
    }

    /** The screen's position carried forward while it plays; capped at the item's length. */
    private PositionSupplier position() {
        // Carried forward only while the screen's own reports move (or it says 0 while playing); a screen
        // stuck at one position is shown stuck, not ticking up and snapping back at every answer.
        boolean moving = "playing".equals(snap.state) && snap.online() && !stalled;
        ScreenSnapshot.Entry current = snap.currentEntry();
        long nowMs = SystemClock.elapsedRealtime();
        if (pendingSeek.held(nowMs)) {
            long at = pendingSeek.shown(snap.positionMs, nowMs);
            // Arrived without proof (the screen's clock is not trusted): the target, then on from it while it plays.
            return pendingSeek.unconfirmed(nowMs) && "playing".equals(snap.state)
                    ? PositionSupplier.getExtrapolating(at, 1f) : PositionSupplier.getConstant(at);
        }
        long at = progress.positionAt(nowMs, snap.positionMs, snapAt, current == null ? 0 : current.durationMs);
        return moving ? PositionSupplier.getExtrapolating(at, 1f) : PositionSupplier.getConstant(at);
    }

    /** What the screen can be asked now: the declared capabilities of this target. */
    private Commands commands() {
        // While reads are failing, the last answer is shown but nothing is offered to send.
        Commands.Builder c = new Commands.Builder();
        for (int command : commandsFor(snap, device != null && misses == 0 && !unconfirmed)) c.add(command);
        return c.build();
    }

    /**
     * What the screen can be asked now, as Player.COMMAND_ values (plain ints: Media3's Commands is backed by an
     * Android class a JVM test cannot read). {@code sendable}: a target is set and its reads are good.
     */
    static java.util.Set<Integer> commandsFor(ScreenSnapshot snap, boolean sendable) {
        java.util.Set<Integer> c = new java.util.LinkedHashSet<>(java.util.Arrays.asList(
                COMMAND_GET_CURRENT_MEDIA_ITEM, COMMAND_GET_TIMELINE, COMMAND_GET_METADATA, COMMAND_GET_DEVICE_VOLUME));
        if (!sendable || !snap.online()) return c;
        // A volume the screen did not report is not guessed: a key press would set it from 0.
        if (snap.volume >= 0) {
            c.addAll(java.util.Arrays.asList(COMMAND_SET_DEVICE_VOLUME, COMMAND_ADJUST_DEVICE_VOLUME,
                    COMMAND_SET_DEVICE_VOLUME_WITH_FLAGS, COMMAND_ADJUST_DEVICE_VOLUME_WITH_FLAGS));
        }
        if (snap.entries.isEmpty()) return c;
        // Speed only when the screen reports its rate: a control that cannot show the real value is not offered.
        if (snap.rate > 0 && !snap.rateLocked && !snap.locks("rate")) c.add(COMMAND_SET_SPEED_AND_PITCH);
        c.addAll(java.util.Arrays.asList(COMMAND_PLAY_PAUSE, COMMAND_STOP, COMMAND_SEEK_TO_PREVIOUS, COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM,
                COMMAND_SEEK_BACK, COMMAND_SEEK_FORWARD, COMMAND_SEEK_TO_MEDIA_ITEM, COMMAND_SEEK_TO_DEFAULT_POSITION));
        // A control the target says it cannot take (a hub speaker's config.locked) is not offered; a tap on a
        // queue entry still jumps (COMMAND_SEEK_TO_MEDIA_ITEM above), only editing the queue is gone.
        if (!snap.locks("queueEdit")) c.add(COMMAND_CHANGE_MEDIA_ITEMS);
        if (!snap.locks("shuffle")) c.add(COMMAND_SET_SHUFFLE_MODE);
        if (!snap.locks("repeat")) c.add(COMMAND_SET_REPEAT_MODE);
        ScreenSnapshot.Entry current = snap.currentEntry();
        // Next only when something follows the current item (a share is a one-item queue): never a live button that does nothing.
        if (TransportRow.hasNext(snap.current, snap.entries.size(), snap.repeat)) {
            c.add(COMMAND_SEEK_TO_NEXT);
            c.add(COMMAND_SEEK_TO_NEXT_MEDIA_ITEM);
        }
        if (current != null && current.durationMs > 0) c.add(COMMAND_SEEK_IN_CURRENT_MEDIA_ITEM);
        return c;
    }

    // ── what Media3 asks of it ───────────────────────────────────────────────

    @Override protected ListenableFuture<?> handleSetPlayWhenReady(boolean playWhenReady) {
        playIntent.ask(playWhenReady);
        tickIntents();
        return send(ScreenCommands.playWhenReady(device, playWhenReady), "play-pause");
    }

    @Override protected ListenableFuture<?> handlePrepare() {
        refresh();
        return Futures.immediateVoidFuture();
    }

    @Override protected ListenableFuture<?> handleStop() {
        return send(ScreenCommands.stop(device));
    }

    @Override protected ListenableFuture<?> handleRelease() {
        generation++;
        device = null;
        return Futures.immediateVoidFuture();
    }

    @Override protected ListenableFuture<?> handleSeek(int mediaItemIndex, long positionMs, int seekCommand) {
        // Next and previous: the new item is shown at once ("Starting <title>…") until the screen reports it.
        int cur = snap.current;
        int asked = -1;
        if (seekCommand == COMMAND_SEEK_TO_NEXT || seekCommand == COMMAND_SEEK_TO_NEXT_MEDIA_ITEM) asked = cur + 1;
        else if (seekCommand == COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM || (seekCommand == COMMAND_SEEK_TO_PREVIOUS && mediaItemIndex != cur)) asked = cur - 1;
        else if (seekCommand == COMMAND_SEEK_TO_MEDIA_ITEM && mediaItemIndex != cur) asked = mediaItemIndex;
        if (asked >= 0) {
            askItem(asked);
            // The new item is shown from its start, not at the old item's place against the new length.
            pendingSeek.begin(0, SystemClock.elapsedRealtime());
        }
        // A seek within the item: the bar stays at the target until the screen has really moved there.
        if ((seekCommand == COMMAND_SEEK_IN_CURRENT_MEDIA_ITEM || (seekCommand == COMMAND_SEEK_TO_MEDIA_ITEM && mediaItemIndex == getCurrentMediaItemIndex()))
                && positionMs >= 0) {
            pendingSeek.begin(positionMs, SystemClock.elapsedRealtime());
            tickIntents();
            publishStatus();
        }
        return send(ScreenCommands.seek(device, shownIds(), getCurrentMediaItemIndex(), mediaItemIndex, positionMs, seekCommand));
    }

    @Override protected ListenableFuture<?> handleRemoveMediaItems(int fromIndex, int toIndex) {
        queueIntent.ask(PlayerIntents.order(PlayerIntents.afterRemove(shownIds(), fromIndex, toIndex)));
        tickIntents();
        return sendAll(ScreenCommands.remove(device, shownIds(), fromIndex, toIndex));
    }

    @Override protected ListenableFuture<?> handleMoveMediaItems(int fromIndex, int toIndex, int newIndex) {
        queueIntent.ask(PlayerIntents.order(PlayerIntents.afterMove(shownIds(), fromIndex, toIndex, newIndex)));
        tickIntents();
        return send(ScreenCommands.move(device, shownIds(), fromIndex, toIndex, newIndex));
    }

    @Override protected ListenableFuture<?> handleSetShuffleModeEnabled(boolean enabled) {
        return send(ScreenCommands.shuffle(device, enabled));
    }

    @Override protected ListenableFuture<?> handleSetRepeatMode(int repeatMode) {
        return send(ScreenCommands.repeat(device, repeatMode));
    }

    @Override protected ListenableFuture<?> handleSetPlaybackParameters(androidx.media3.common.PlaybackParameters parameters) {
        speedIntent.ask(parameters.speed);
        tickIntents();
        return send(ScreenCommands.rate(device, parameters.speed), "speed");
    }

    @Override protected ListenableFuture<?> handleSetDeviceVolume(int deviceVolume, int flags) {
        volumeIntent.ask(deviceVolume);
        tickIntents();
        return send(ScreenCommands.volume(device, deviceVolume), "volume");
    }

    @Override protected ListenableFuture<?> handleIncreaseDeviceVolume(int flags) {
        volumeIntent.ask(Math.min(100, getDeviceVolume() + ScreenCommands.VOLUME_STEP));
        tickIntents();
        // From what is shown (it already carries earlier presses), not the last answer.
        return send(ScreenCommands.volume(device, getDeviceVolume() + ScreenCommands.VOLUME_STEP), "volume");
    }

    @Override protected ListenableFuture<?> handleDecreaseDeviceVolume(int flags) {
        volumeIntent.ask(Math.max(0, getDeviceVolume() - ScreenCommands.VOLUME_STEP));
        tickIntents();
        return send(ScreenCommands.volume(device, getDeviceVolume() - ScreenCommands.VOLUME_STEP), "volume");
    }

    /**
     * The queue ids in the order the controller shows them: the list a tapped index means.
     * Media3 calls a handler before it applies its placeholder, so this is what the person
     * saw, not the latest answer (which may have moved) nor an earlier one.
     */
    private List<String> shownIds() {
        Timeline timeline = getCurrentTimeline();
        List<String> ids = new java.util.ArrayList<>(timeline.getWindowCount());
        Timeline.Window window = new Timeline.Window();
        for (int i = 0; i < timeline.getWindowCount(); i++) ids.add(String.valueOf(timeline.getWindow(i, window).uid));
        return ids;
    }

    private ListenableFuture<?> sendAll(List<JSONObject> requests) {
        if (requests.isEmpty()) return Futures.immediateVoidFuture();
        ListenableFuture<?> last = null;
        for (JSONObject r : requests) last = send(r);
        return last;
    }

    /**
     * One command, then one read of the session; the future completes on the main thread
     * with the screen's answer applied. A reply for a screen no longer targeted is dropped.
     */
    private ListenableFuture<?> send(JSONObject request) {
        return send(request, null);
    }

    /**
     * @param kind commands of one kind supersede each other (play/pause, volume): of several
     *             still waiting, only the newest is sent. Null: every one is sent, in order.
     */
    private ListenableFuture<?> send(JSONObject request, String kind) {
        if (request == null || device == null) return Futures.immediateVoidFuture();
        SettableFuture<Void> done = SettableFuture.create();
        final long gen = generation;
        final String target = device;
        final String what = request.optString("command") + " " + request.optString("action", request.optString("queueOp", ""));
        final long mine = sequence.incrementAndGet();
        final long queuedAt = SystemClock.elapsedRealtime();
        if (kind != null) newest.put(kind, mine);
        commandsOut.execute(() -> {
            boolean superseded = kind != null && newest.getOrDefault(kind, mine) != mine;
            boolean stale = SystemClock.elapsedRealtime() - queuedAt > STALE_COMMAND_MS;
            if (superseded || stale) {
                Log.i(TAG, "remote command " + what.trim() + " not sent: " + (superseded ? "superseded" : "waited too long"));
                main.post(() -> {
                    if (stale && !superseded && gen == generation) {
                        commandLine = "Too slow to send; try again";
                        commandLineAt = SystemClock.elapsedRealtime();
                        publishStatus();
                    }
                    done.set(null);
                });
                return;
            }
            JSONObject reply;
            try {
                reply = link.command(request);
            } catch (Exception unreachable) {
                reply = null;
            }
            JSONObject answered = reply;
            long answeredAt = SystemClock.elapsedRealtime();
            main.post(() -> { if (gen == generation) { noteCommand(what, answered); acknowledge(request, answered); } });
            // The read is the reads' work: the next tap's command goes out meanwhile.
            settle(CommandSettle.of(request), gen, target, answeredAt, done);
        });
        return done;
    }

    /**
     * Reads the screen until it shows the command done or CommandSettle's deadline passes;
     * the button keeps its new state (Media3's placeholder) until then.
     */
    private void settle(CommandSettle want, long gen, String target, long answeredAt, SettableFuture<Void> done) {
        reads.execute(() -> {
            ScreenSnapshot after = read(target);
            main.post(() -> {
                if (gen != generation) { done.set(null); return; }
                if (want.again(after, SystemClock.elapsedRealtime() - answeredAt)) {
                    main.postDelayed(() -> settle(want, gen, target, answeredAt, done), CommandSettle.READ_EVERY_MS);
                    return;
                }
                // Settled (or out of time). The answer is taken first (invalidateState waits while
                // the command is pending); ending the future then shows it in place of the placeholder.
                apply(after);
                done.set(null);
            });
        });
    }

    /** The screen took the command: its control's intent now expects the screen to move (Intent.acknowledged). */
    private void acknowledge(JSONObject request, JSONObject reply) {
        if (!ScreenCommands.acked(reply)) return;
        switch (ScreenCommands.controlOf(request)) {
            case "play": playIntent.acknowledged(); break;
            case "volume": volumeIntent.acknowledged(); break;
            case "speed": speedIntent.acknowledged(); break;
            case "item": itemIntent.acknowledged(); break;
            case "seek": pendingSeek.intent(SystemClock.elapsedRealtime()).acknowledged(); break;
            case "queue": queueIntent.acknowledged(); break;
            default: break;
        }
    }

    private void noteCommand(String what, JSONObject reply) {
        String line = commandLine(reply, name);
        Log.i(TAG, "remote command " + what.trim() + " -> "
                + (reply == null ? "unreachable" : reply.optInt("status", 0) + " " + reply.optString("code", "")).trim());
        if (line.isEmpty()) return;
        commandLine = line;
        commandLineAt = SystemClock.elapsedRealtime();
    }

    /** What the status line says about one command's answer; empty when it was done. */
    static String commandLine(JSONObject reply, String screen) {
        if (reply == null || "unreachable".equals(reply.optString("error"))) return "Can't reach home";
        String code = reply.optString("code", "");
        // Speed: a live stream or an embedded page cannot change; a screen with nothing playing says so.
        if ("RATE_UNSUPPORTED".equals(code)) {
            String why = reply.optString("message", "");
            return why.isEmpty() ? "Playback speed cannot change on this item" : why;
        }
        if ("PLAYBACK_OWNER_UNAVAILABLE".equals(code)) return screen + " isn\u2019t playing anything";
        // The backend's own sentence for a person (sentence(): a message, or a hub speaker's refusal), when it gave one.
        String said = sentence(reply);
        if (!reply.optBoolean("ok", false)) return said.isEmpty() ? "Could not send that to " + screen : said;
        if (reply.optBoolean("accepted", false)) return "";
        if ("no_answer".equals(code)) return screen + " did not answer in time; it may still happen";
        int status = reply.optInt("status", 0);
        if (status == 409 && "IDEMPOTENCY_CONFLICT".equals(code)) return "";
        if (status == 409 && "DEVICE_OFFLINE".equals(code)) return screen + " is off";
        // DEVICE_NOT_FOUND is a screen not heard from; any other 404 is a route this
        // backend does not have yet (a newer phone than server).
        if (status == 404) return "DEVICE_NOT_FOUND".equals(code) ? screen + " is not on" : "Home needs an update for this";
        if (!said.isEmpty()) return said;
        if (status == 409) return screen + " is off";
        return "Not confirmed by " + screen;
    }

    /** Longest server sentence shown on the status line. */
    static final int SENTENCE_MAX = 200;

    /**
     * The reply's sentence for a person, or "". Only words written for a person count: the
     * reply's {@code message} (any status), or its {@code error} when the code is UNSUPPORTED (a hub
     * speaker's 422 says why in a sentence) or a load carries a {@code refusal} (a speaker's refused
     * load explains itself). Any other {@code error} is a technical string ("Timeout waiting for ack",
     * "publish failed", a raw exception message) and is never shown.
     */
    static String sentence(JSONObject reply) {
        if (reply == null) return "";
        String message = clean(reply.optString("message", ""));
        if (!message.isEmpty()) return message;
        boolean human = "UNSUPPORTED".equals(reply.optString("code", "")) || !clean(reply.optString("refusal", "")).isEmpty();
        String error = human ? clean(reply.optString("error", "")) : "";
        // A code standing in for words ("UNSUPPORTED") is not a sentence.
        return error.matches("[A-Z0-9_]*") ? "" : error;
    }

    private static String clean(String s) {
        String t = s == null ? "" : s.trim();
        if ("null".equals(t)) return "";
        return t.length() > SENTENCE_MAX ? t.substring(0, SENTENCE_MAX) : t;
    }
}
