package net.kckern.daylight.cap.mediaservice.shell;

import net.kckern.daylight.shellkit.AndroidPackageFacts;

import android.app.PendingIntent;
import android.content.Intent;
import android.graphics.Bitmap;
import android.net.Uri;
import android.util.Log;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;

import java.util.List;

import androidx.media3.common.AudioAttributes;
import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MediaMetadata;
import androidx.media3.common.ForwardingPlayer;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.common.Timeline;
import androidx.media3.exoplayer.ExoPlayer;
import net.kckern.daylight.shellkit.DrivingRadioSettings;
import androidx.media3.session.MediaLibraryService;
import androidx.media3.session.MediaSession;

import net.kckern.daylight.shellkit.ShellStart;
import net.kckern.daylight.shellkit.SurfaceCache;
import net.kckern.daylight.shellkit.PlaylistWidgetState;
import net.kckern.daylight.shellkit.PlaylistArtwork;
import net.kckern.daylight.shellkit.PlaylistWidgetState.Phase;

import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * The installed half of native playback. Android creates it by class name when a
 * car, the system's media controls or a headset button binds it, which can happen in
 * a process with no payload. It owns only what Media3 needs in the installed package
 * (the player, the session, the media notification, the foreground state) and asks
 * the payload for everything else through PayloadMedia.
 *
 * Rule for editing this file: host, do not decide. What may be browsed, what an id
 * plays and when progress is reported are the payload's; who may connect is
 * ControllerPolicy's.
 *
 * Cold start: onCreate asks for the shell service, which loads the payload. Android
 * may refuse that from the background; the callbacks then answer with their fallback
 * (LibraryCallback) and nothing here throws.
 */
public class DaylightMediaService extends MediaLibraryService {
    private static final String TAG = "Daylight-Media";

    // The non-exported start service and this Media3 service share the app process and main looper.
    private static DaylightMediaService current;

    private ExoPlayer player;
    private PayloadMedia media;
    private PlayStart.Attempt shortcutOwner;
    private String displayedPlaylist;
    private PlayStart.Attempt artworkOwner;
    private Uri artworkUri;
    private MediaLibrarySession session;
    private LibraryCallback callback;
    private LongFormPolicy longFormPolicy;
    /** The session's step backs on resuming (a pause's and a start's from home's place): one per resume (ResumeStepBack). */
    final ResumeStepBack.Ledger stepBacks = new ResumeStepBack.Ledger();
    /** The queue in regions (QueueController): the one writer of the player's list. */
    private QueueController queue;
    private volatile float levelVolume = 1f, fadeVolume = 1f, crossfadeGain = 1f;
    private CrossfadeEngine crossfade;
    private final java.util.Map<String, Float> levels = new java.util.concurrent.ConcurrentHashMap<>();

    private void applyVolume() {
        // Loudness level x the sleep timer's fade x the crossfade's (or a skip's) ramp.
        if (player != null) player.setVolume(levelVolume * fadeVolume * crossfadeGain);
        // A share's HD file presenting in the main player's place (SeamlessUpgrade) plays at the same level.
        Player presenting = seamless == null ? null : seamless.presenter();
        if (presenting != null) presenting.setVolume(levelVolume * fadeVolume * crossfadeGain);
    }

    /** A share's seamless move to its HD file (SeamlessUpgrade); null before the player is made. */
    private SeamlessUpgrade seamless;

    /** The level for this item from its Plex gain (track levels route), kept per item. */
    // ── chapters (ops:docs/superpowers/specs/2026-11-26-phone-audiobook-chapters.md §4.5) ──

    private volatile Chapters chapters = Chapters.NONE;
    private volatile String chaptersFor = "";
    private int publishedChapter = -1;
    private Player sessionPlayerRef;
    private final java.util.List<Player.Listener> sessionListeners = new java.util.concurrent.CopyOnWriteArrayList<>();
    private final Runnable chapterTick = this::chapterTick;

    /** A long item's chapters, asked of the payload (home, else the kept copy); none for music. */
    private void loadChapters(MediaItem item) {
        widgetUpdates.removeCallbacks(chapterTick);
        boolean had = !chapters.isEmpty();
        chapters = Chapters.NONE;
        chaptersFor = "";
        publishedChapter = -1;
        if (had) emitMetadata();
        String id = item == null ? null : item.mediaId;
        ExecutorService pool = io;
        if (id == null || id.indexOf(':') <= 0 || pool == null) return;
        long fileMs = NodeItems.durationMs(item, androidx.media3.common.C.TIME_UNSET);
        if (fileMs > 0 && fileMs < 20 * 60_000L) return;
        pool.execute(() -> {
            Chapters found;
            try {
                found = Chapters.parse(new org.json.JSONObject(media.trackChapters(id, 8000)), Math.max(0, fileMs));
            } catch (Exception none) { found = Chapters.NONE; }
            Chapters got = found;
            widgetUpdates.post(() -> {
                MediaItem now = player == null ? null : player.getCurrentMediaItem();
                if (now == null || !id.equals(now.mediaId) || got.isEmpty()) return;
                chapters = got;
                chaptersFor = id;
                Log.i(TAG, "chapters: " + got.count() + " for the current item");
                chapterTick();
            });
        });
    }

    /** Re-publishes the subtitle when the position crosses into another chapter. */
    private void chapterTick() {
        Chapters c = chapters;
        if (c.isEmpty() || player == null) return;
        int i = c.indexAt(player.getCurrentPosition());
        if (i != publishedChapter) { publishedChapter = i; emitMetadata(); }
        widgetUpdates.postDelayed(chapterTick, 2000);
    }

    /** The session player's commands as last announced to the session's listeners. */
    private Player.Commands announcedCommands;
    private final android.os.Handler commandsAnnouncer = new android.os.Handler(android.os.Looper.getMainLooper());
    private final Runnable announceCommands = this::announceCommands;

    /**
     * Tells the session's listeners (and through them every controller) the session player's
     * commands. Run after each item, timeline or state change, always: the wrapped player's own
     * commands event reaches the session unfiltered, so ours is repeated as the last word.
     */
    private void announceCommands() {
        Player sp = sessionPlayerRef;
        if (sp == null) return;
        Player.Commands now = sp.getAvailableCommands();
        if (!now.equals(announcedCommands)) {
            Log.i(TAG, "session commands: track skips " + (now.contains(Player.COMMAND_SEEK_TO_NEXT) ? "on" : "off"));
        }
        announcedCommands = now;
        Player.Events events = new Player.Events(new androidx.media3.common.FlagSet.Builder().add(Player.EVENT_AVAILABLE_COMMANDS_CHANGED).build());
        for (Player.Listener l : sessionListeners) {
            l.onAvailableCommandsChanged(now);
            l.onEvents(sp, events);
        }
    }

    private void emitMetadata() {
        Player sp = sessionPlayerRef;
        if (sp == null) return;
        MediaMetadata m = sp.getMediaMetadata();
        Player.Events events = new Player.Events(new androidx.media3.common.FlagSet.Builder().add(Player.EVENT_MEDIA_METADATA_CHANGED).build());
        for (Player.Listener l : sessionListeners) {
            l.onMediaMetadataChanged(m);
            l.onEvents(sp, events);
        }
    }

    /**
     * The loudness level for the current item. Asked ahead for the next item at every
     * transition (prefetch), so a new track starts at its own level rather than at full
     * volume and then dropping. An item not known yet keeps the level that is playing
     * until its answer comes (closer than 100 %), and full volume when there is none.
     */
    private void level(MediaItem item) {
        String id = item == null ? null : item.mediaId;
        // A talk's level is not asked (its mp4 or its sound alone): full volume, as for an item with none.
        if (id == null || id.indexOf(':') <= 0 || !Chrome.asksLevel(NodeItems.hasPicture(item), NodeItems.textKind(item))) {
            levelVolume = 1f; applyVolume(); return;
        }
        Float known = levels.get(id);
        if (known != null) { levelVolume = known; applyVolume(); return; }
        fetchLevel(id, true);
    }

    /**
     * The window ahead, prepared now (Preloader): the next items' covers, the start of their
     * sound (whole songs), and their loudness levels, so Next and a natural change need no
     * round trip. Recomputed at every change of item, queue, shuffle or repeat; what fell out
     * of the window is cancelled.
     */
    private void prefetchNext() {
        ExoPlayer p = player;
        if (p == null || preloader == null) return;
        preloader.plan(p, this::prefetchNext);
        // Levels for the tracks ahead (one small ask each, remembered per item).
        if (p.getCurrentMediaItemIndex() < 0) return;
        for (int next : PreloadPlan.order(p.getCurrentMediaItemIndex(), Preloader.nextOf(p),
                Math.max(1, preloader.limits().musicCount), p.getMediaItemCount())) {
            MediaItem item = p.getMediaItemAt(next);
            if (item.mediaId != null && item.mediaId.indexOf(':') > 0 && !levels.containsKey(item.mediaId)
                    && Chrome.asksLevel(NodeItems.hasPicture(item), NodeItems.textKind(item))) fetchLevel(item.mediaId, false);
        }
    }

    /** The queue's preloader (one per process; the screen remote uses its covers). */
    private Preloader preloader;
    /** Hit or miss and tap to sound, per transition (PreloadMeter). Main thread. */
    private final PreloadMeter meter = new PreloadMeter();

    private final java.util.Set<String> levelsAsked = java.util.concurrent.ConcurrentHashMap.newKeySet();

    private void fetchLevel(String id, boolean current) {
        ExecutorService pool = io;
        if (pool == null || !levelsAsked.add(id)) return;
        try {
            pool.execute(() -> {
                float v = 1f;
                try {
                    org.json.JSONObject reply = new org.json.JSONObject(media.trackLevels(id, TrackDetail.WAVE_SAMPLES, 5000));
                    org.json.JSONObject q = reply.optJSONObject("levels") == null ? null : reply.optJSONObject("levels").optJSONObject("quality");
                    if (q != null && q.has("gainDb")) v = LongForm.levelFor(q.optDouble("gainDb", Double.NaN));
                } catch (Exception unknown) { /* no analysis: full volume */ }
                float level = v;
                levels.put(id, level);
                levelsAsked.remove(id);
                new android.os.Handler(android.os.Looper.getMainLooper()).post(() -> {
                    MediaItem now = player == null ? null : player.getCurrentMediaItem();
                    if (now != null && id.equals(now.mediaId)) {
                        levelVolume = level;
                        applyVolume();
                        Log.i(TAG, "loudness level " + Math.round(level * 100) + "%" + (current ? "" : " (asked ahead)"));
                    }
                });
            });
        } catch (RuntimeException stopping) {
            levelsAsked.remove(id);
        }
    }
    /** Now playing has a talk's picture on a surface (TalkStage.ACTION_PICTURE). Main thread. */
    private boolean pictureWanted;
    /** The talk whose picture could not be decoded: its track stays off and its sound plays on (recoverTalkPicture). */
    private String pictureFailedFor = "";
    /** The item the last transition arrived at (TalkStage.isSwap). Main thread. */
    private String transitionedFrom = "";
    /** A talk is being swapped to its picture: the playlist change it makes is not a new queue. Main thread. */
    private boolean swapping;

    /**
     * The player's video track (TalkStage.serviceTrackOn): off for a talk unless its picture is wanted,
     * on for every other item. Set only when it differs; logged on every change. Main thread.
     */
    private void applyVideoTrack(String why) {
        ExoPlayer p = player;
        if (p == null) return;
        MediaItem item = p.getCurrentMediaItem();
        boolean talk = item != null && (NodeItems.hasPicture(item) || TalkStage.TALK.equals(NodeItems.textKind(item)));
        String id = item == null ? "" : item.mediaId;
        if (!pictureFailedFor.isEmpty() && !pictureFailedFor.equals(id)) pictureFailedFor = "";
        boolean on = TalkStage.serviceTrackOn(talk, pictureWanted, !pictureFailedFor.isEmpty());
        androidx.media3.common.TrackSelectionParameters now = p.getTrackSelectionParameters();
        if (now.disabledTrackTypes.contains(C.TRACK_TYPE_VIDEO) != on) return;
        p.setTrackSelectionParameters(now.buildUpon().setTrackTypeDisabled(C.TRACK_TYPE_VIDEO, !on).build());
        Log.i(TAG, "video track " + (on ? "on" : "off") + " (" + why + (talk ? ", a talk" : "") + ")");
    }

    /**
     * Show picture over a talk's sound alone (its rendition, a kept copy's too): the same item as its mp4, swapped in
     * place in the queue (QueueController.replaceNow) at the place it was, so the queue stays as it is. The mp4's
     * address is the rendition's without {@code stream=audio} (TalkStage.pictureUrl), its cache key its own. Returns
     * "" when swapped, else why not. Main thread.
     */
    static String showTalkPicture(String mediaId) {
        DaylightMediaService service = current;
        if (service == null || service.player == null || service.queue == null) return "no-service";
        return service.swapToPicture(mediaId);
    }

    private String swapToPicture(String mediaId) {
        ExoPlayer m = player;
        MediaItem cur = m.getCurrentMediaItem();
        if (cur == null || mediaId == null || !mediaId.equals(cur.mediaId)) return "moved";
        if (NodeItems.hasPicture(cur)) return "already";
        if (seamless != null && seamless.busy()) return "busy";
        MediaItem.LocalConfiguration lc = cur.localConfiguration;
        String mp4 = lc == null ? "" : TalkStage.pictureUrl(lc.uri.toString());
        if (mp4.isEmpty()) return "no-rendition";
        android.os.Bundle extras = cur.mediaMetadata.extras == null ? new android.os.Bundle() : new android.os.Bundle(cur.mediaMetadata.extras);
        extras.putBoolean(TextFields.EXTRA_PICTURE, true);
        MediaItem item = cur.buildUpon().setUri(Uri.parse(mp4)).setMimeType(androidx.media3.common.MimeTypes.VIDEO_MP4)
                .setCustomCacheKey(TalkStage.cacheKey(KeepStore.playKey(mediaId), true))
                .setMediaMetadata(cur.mediaMetadata.buildUpon().setExtras(extras).build())
                .build();
        long at = Math.max(0, m.getCurrentPosition());
        boolean swapped;
        swapping = true;
        try { swapped = queue.replaceNow(item, at); } finally { swapping = false; }
        if (!swapped) return "moved";
        Log.i(TAG, "talk: the sound alone swapped for its picture at " + at / 1000 + " s");
        return "";
    }

    /**
     * A talk's picture could not be decoded (Now playing saw the decoder error while it showed): the service gives the
     * picture up for that item (its video track off) and prepares again, so the sound plays on from where it was.
     * Once per item; false when it is not the item playing, not a picture, or already given up. Main thread.
     */
    static boolean recoverTalkPicture(String mediaId) {
        DaylightMediaService service = current;
        return service != null && service.recoverPicture(mediaId);
    }

    private boolean recoverPicture(String mediaId) {
        ExoPlayer p = player;
        MediaItem cur = p == null ? null : p.getCurrentMediaItem();
        if (cur == null || mediaId == null || !mediaId.equals(cur.mediaId) || !NodeItems.hasPicture(cur)
                || mediaId.equals(pictureFailedFor)) return false;
        pictureFailedFor = mediaId;
        applyVideoTrack("picture-failed");
        p.prepare();
        Log.w(TAG, "talk: the picture failed; the sound plays on");
        return true;
    }

    /** Try again on a talk's failed picture: its video track may come back (when Now playing wants it). Main thread. */
    static void retryTalkPicture(String mediaId) {
        DaylightMediaService service = current;
        if (service == null || mediaId == null || !mediaId.equals(service.pictureFailedFor)) return;
        service.pictureFailedFor = "";
        service.applyVideoTrack("picture-retry");
    }

    /** The layout the car was last given; null before the first. */
    private Boolean carLongForm;
    private PlaybackEvents events;
    private ExecutorService io;

    /**
     * An item of a YouTube playlist share has been reached: ask home to play it, which creates its job and the next item's
     * (the queue's media route is read-only and 404s until a job is ready). Fire and forget; the player's own retries and the
     * item frame cover the wait.
     */
    private void warmPlaylistItem(MediaItem item) {
        final String content = ItemStartingFrame.contentIdOf(item == null ? "" : item.mediaId);
        final ExecutorService pool = io;
        if (content.isEmpty() || pool == null) return;
        try {
            pool.execute(() -> { try { media.shareItemPlay(content, 8000); } catch (Exception home) { /* the retries cover it */ } });
        } catch (RuntimeException closing) { /* stopping */ }
    }
    private DrivingRadio radio;
    private android.content.SharedPreferences radioPrefs;
    private final android.content.SharedPreferences.OnSharedPreferenceChangeListener driveChanged = (prefs, key) -> {
        if (session != null && DrivingRadioSettings.affectsDrive(key)) {
            cancelRadioHandoff();
            if (callback != null) callback.childrenChanged(session, DrivingRadio.DRIVE);
        }
    };
    /** A keep saved, ready or removed: browsers subscribed to the kept list and the root are told (R4). */
    private final java.util.function.Consumer<String> keptChanged = change -> {
        MediaLibrarySession s = session;
        LibraryCallback c = callback;
        if (s == null || c == null) return;
        for (String node : KeptChanges.nodes(change)) {
            try {
                c.childrenChanged(s, node);
                Log.i(TAG, "library: children changed " + node + " (" + change + ")");
            } catch (RuntimeException released) { /* the session is going */ }
        }
    };
    private final Handler widgetUpdates = new Handler(Looper.getMainLooper());
    private final Runnable widgetTick = this::publishPlaylistProgress;
    private int widgetTrackNumber;
    private long handoffGeneration;
    /** Skip or hold after a playback error (H2): see PlaybackRecovery. Main thread only. */
    private final PlaybackRecovery recovery = new PlaybackRecovery();
    /** A video's errors: repair waits, one software-decoder retry, bounded (VideoErrorLadder). */
    private final VideoErrorLadder videoLadder = new VideoErrorLadder(SystemClock::elapsedRealtime);
    /** The next retry prefers software decoders (set by a decoder error, cleared with the item). */
    private volatile boolean preferSoftwareDecoders;
    private final Runnable retryVideo = this::retryVideoNow;
    /** The Plex transcode sessions the player opened, stopped when their video is left, ends or is released. */
    private final PlexSession.Ledger plexSessions = new PlexSession.Ledger();
    private MediaItem heldItem;
    private final Runnable retryHeld = this::retryHeld;

    /** A streamed item home could not serve: stay on it and prepare again with backoff. */
    private void holdForHome(MediaItem failed) {
        heldItem = failed;
        widgetUpdates.removeCallbacks(retryHeld);
        long wait = recovery.nextRetryMs();
        Log.i(TAG, "lost connection to home: retrying in " + wait + " ms at " + player.getCurrentPosition() + " ms");
        widgetUpdates.postDelayed(retryHeld, wait);
    }

    /** Prepares the held item again where it was; playWhenReady survives the error, so it plays on if it was playing. */
    private void retryHeld() {
        ExoPlayer p = player;
        MediaItem held = heldItem;
        if (current != this || p == null || held == null || p.getCurrentMediaItem() != held
                || p.getPlayerError() == null || (seamless != null && seamless.presenter() != null)) return;
        p.prepare();
    }

    /** The HTTP status behind an IO_BAD_HTTP_STATUS error, or -1. */
    /** The response headers of the HTTP error behind {@code error}, or null. */
    private static java.util.Map<String, java.util.List<String>> httpHeaders(PlaybackException error) {
        for (Throwable t = error.getCause(); t != null; t = t.getCause()) {
            if (t instanceof androidx.media3.datasource.HttpDataSource.InvalidResponseCodeException) {
                return ((androidx.media3.datasource.HttpDataSource.InvalidResponseCodeException) t).headerFields;
            }
        }
        return null;
    }

    /**
     * A video failed: wait for home to repair a refused source (the web player's "Fixing this video…"),
     * retry a stream or decoder error once or twice, then leave the plain error with Try again. The
     * player keeps its place through the retries.
     */
    private void onVideoError(MediaItem failed, PlaybackException error) {
        int status = httpStatus(error);
        VideoErrorLadder.Decision d = videoLadder.onError(error.errorCode, status, VideoErrorLadder.retryAfterMs(httpHeaders(error)));
        Log.w(TAG, "video error " + error.getErrorCodeName() + (status > 0 ? " (HTTP " + status + ")" : "") + " -> " + d.action
                + (d.check ? ", checking the file" : "") + (d.software ? ", software decoders" : ""));
        if (d.action == VideoErrorLadder.Action.GIVE_UP) return;   // the stage shows the error and Try again
        if (d.check) {
            final String id = failed.mediaId;
            io.execute(() -> {
                try { media.mediaSourceCheck(id, 8000); } catch (Exception cannot) { /* the wait goes on */ }
            });
        }
        if (d.software) preferSoftwareDecoders = true;
        widgetUpdates.removeCallbacks(retryVideo);
        widgetUpdates.postDelayed(retryVideo, d.delayMs);
    }

    private void retryVideoNow() {
        MediaItem cur = player.getCurrentMediaItem();
        // A share's HD file presents in this player's place (SeamlessUpgrade): the stream is not retried under it.
        if (seamless != null && seamless.presenter() != null) return;
        if (cur == null || !NodeItems.isVideo(cur) || player.getPlayerError() == null) return;
        Log.i(TAG, "video: preparing again at " + player.getCurrentPosition() + " ms");
        player.prepare();
        player.play();
    }

    /** Notes the Plex transcode session of the playlist the player resolved, for the current item. */
    private void observePlexSession() {
        try {
            MediaItem item = player.getCurrentMediaItem();
            Object manifest = player.getCurrentManifest();
            if (item == null || item.localConfiguration == null || !(manifest instanceof androidx.media3.exoplayer.hls.HlsManifest)) return;
            android.net.Uri own = item.localConfiguration.uri;
            String origin = own.getScheme() + "://" + own.getAuthority();
            androidx.media3.exoplayer.hls.playlist.HlsMediaPlaylist playlist = ((androidx.media3.exoplayer.hls.HlsManifest) manifest).mediaPlaylist;
            String uuid = PlexSession.uuidOf(origin, playlist.baseUri);
            if (uuid != null) plexSessions.observe(item.mediaId, uuid);
        } catch (RuntimeException unreadable) { /* nothing is owned */ }
    }

    private void stopPlexSessions(java.util.List<String> sessions) {
        for (String uuid : sessions) {
            io.execute(() -> {
                try { media.plexSessionStop(uuid, 5000); Log.i(TAG, "video: stopped a Plex transcode session"); }
                catch (Exception bestEffort) { /* the server's own timeout ends it */ }
            });
        }
    }

    private static int httpStatus(PlaybackException error) {
        for (Throwable t = error.getCause(); t != null; t = t.getCause()) {
            if (t instanceof androidx.media3.datasource.HttpDataSource.InvalidResponseCodeException) {
                return ((androidx.media3.datasource.HttpDataSource.InvalidResponseCodeException) t).responseCode;
            }
        }
        return -1;
    }
    private boolean playedQueue;

    @Override
    public void onCreate() {
        super.onCreate();
        ShellStart.ensure(this);
        // The notification's second line is the artist; for a chaptered book it leads with
        // the chapter ("Chapter 4 of 12 · The Return · Boethius"), as the session subtitle does.
        setMediaNotificationProvider(new androidx.media3.session.DefaultMediaNotificationProvider(this) {
            @Override protected CharSequence getNotificationContentText(MediaMetadata m) {
                CharSequence chapter = Chapters.notificationLine(m.subtitle, m.artist);
                return chapter != null ? chapter : super.getNotificationContentText(m);
            }
        });
        io = Executors.newFixedThreadPool(2, r -> {
            Thread t = new Thread(r, "Daylight-media-io");
            t.setDaemon(true);
            return t;
        });
        media = new PayloadMedia();
        radio = new DrivingRadio(new DrivingRadioSettings(this), media);

        // Audio focus and "headphones unplugged" are the player's: it pauses for a call,
        // ducks for a prompt and stops when the output goes away. The wake mode holds the
        // CPU and the network while playing with the screen off.
        // A playlist item's media request is held until its job is ready (PlaylistItemGate): only those addresses pass through it.
        final PlaylistItemGate playlistGate = new PlaylistItemGate(new PlaylistItemGate.Ops() {
            @Override public String play(String contentId) throws Exception { return media.shareItemPlay(contentId, 8000); }
            @Override public String status(String playlistId, String held) throws Exception { return media.shareStatus(playlistId, held, 6000); }
        }, android.os.SystemClock::elapsedRealtime, Thread::sleep);
        androidx.media3.datasource.DataSource.Factory source = new androidx.media3.datasource.ResolvingDataSource.Factory(playbackSource(), spec -> {
            java.net.URI uri;
            try { uri = java.net.URI.create(spec.uri.toString()); } catch (IllegalArgumentException odd) { return spec; }
            if (!PlaylistItemGate.isItemMedia(uri)) return spec;
            java.net.URI open = playlistGate.resolve(uri);
            return open.equals(uri) ? spec : spec.withUri(android.net.Uri.parse(open.toString()));
        });
        // Software decoders first for the one retry a decoder error gets (VideoErrorLadder), else the platform's order.
        androidx.media3.exoplayer.DefaultRenderersFactory renderers = new androidx.media3.exoplayer.DefaultRenderersFactory(this)
                .setEnableDecoderFallback(true)
                .setMediaCodecSelector((mimeType, requiresSecureDecoder, requiresTunnelingDecoder) -> DecoderPreference.ordered(
                        androidx.media3.exoplayer.mediacodec.MediaCodecSelector.DEFAULT.getDecoderInfos(mimeType, requiresSecureDecoder, requiresTunnelingDecoder),
                        info -> info.softwareOnly, preferSoftwareDecoders));
        VideoHeal.publish(videoLadder);
        preloader = Preloader.get(this);
        PayloadMedia.meteredLink = () -> {
            try { return KeepStore.get(this).meteredNow(); } catch (RuntimeException noStore) { return false; }
        };
        // A talk whose picture the person hid starts as its sound alone (spec 7.5).
        PayloadMedia.talkAudio = () -> TalkStage.asksRendition(getSharedPreferences(TextPrefs.PREFS, MODE_PRIVATE)
                .getString(TextPrefs.stageKey(TalkStage.TALK), null));
        player = new ExoPlayer.Builder(this, renderers)
                .setAudioAttributes(new AudioAttributes.Builder()
                        .setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_MUSIC).build(), true)
                .setHandleAudioBecomingNoisy(true)
                .setWakeMode(C.WAKE_MODE_NETWORK)
                .setSeekBackIncrementMs(CarControls.SEEK_STEP_MS)
                .setSeekForwardIncrementMs(CarControls.SEEK_STEP_MS)
                // Tracks kept on this phone play from the download cache, with no network.
                .setMediaSourceFactory(new androidx.media3.exoplayer.source.DefaultMediaSourceFactory(source))
                .build();

        // Crossfade between songs (music only, this phone only): a private tail player plays
        // the outgoing song's last seconds; this player stays the one truth. See CrossfadeEngine.
        crossfade = new CrossfadeEngine(this, player, source, new CrossfadeEngine.Mix() {
            @Override public float levelOf(MediaItem item) {
                Float known = item == null ? null : levels.get(item.mediaId);
                return known == null ? 1f : known;
            }
            @Override public float sleepFade() { return fadeVolume; }
            @Override public void incomingGain(float gain) { crossfadeGain = gain; applyVolume(); }
        }, (item, durationMs) -> { if (events != null) events.finishedByFade(item, durationMs); });
        io.execute(() -> {
            try {
                org.json.JSONObject rules = new org.json.JSONObject(media.playerRules(5000));
                if (rules.optBoolean("ok", false)) Preloader.remember(this, rules);
                if (rules.optBoolean("ok", false) && rules.has("crossfadeSec")) {
                    CrossfadeEngine.rememberDefault(this, rules.optInt("crossfadeSec", Crossfade.DEFAULT_SEC));
                }
                // What leaving Now playing does to a playing video (media.videoBackground); Now playing reads it.
                if (rules.optBoolean("ok", false) && rules.has("videoBackground")) {
                    getSharedPreferences(CrossfadeEngine.PREFS, MODE_PRIVATE).edit()
                            .putString("videoBackground", VideoLifecycle.setting(rules.optString("videoBackground"))).apply();
                }
            } catch (Exception keepLast) { /* the last default stays */ }
        });

        // Long items: the listener's speed (music stays 1x) and a short step back on resume.
        longFormPolicy = new LongFormPolicy(player, this::longForm, () -> NodeItems.isVideo(player.getCurrentMediaItem()), () -> {
                    MediaItem item = player.getCurrentMediaItem();
                    if (item == null) return "";
                    CharSequence album = item.mediaMetadata.albumTitle;
                    return LongForm.speedKey(NodeItems.listId(item), album == null ? null : album.toString());
                },
                getSharedPreferences(LongFormPolicy.PREFS, MODE_PRIVATE), SystemClock::elapsedRealtime,
                stepBacks, System::currentTimeMillis);
        player.addListener(longFormPolicy);
        // Kept automatically while you listen (spec §3.10): see AutoKeeper.
        player.addListener(new AutoKeeper(this, player));
        // Loudness levelling: each track at its Plex gain (never above full), times the
        // sleep timer's fade; the two meet here so neither undoes the other.
        player.addListener(new Player.Listener() {
            @Override public void onMediaItemTransition(MediaItem item, int reason) {
                String arrivedId = item == null ? "" : item.mediaId;
                String before = transitionedFrom;
                transitionedFrom = arrivedId;
                // A talk swapped to its picture (Show picture) is the same item playing on: only its video track follows.
                if (TalkStage.isSwap(reason == Player.MEDIA_ITEM_TRANSITION_REASON_PLAYLIST_CHANGED, before, arrivedId)) {
                    applyVideoTrack("swap");
                    return;
                }
                // A new item starts the ladder over; the sessions of what was left are stopped.
                videoLadder.reset();
                preferSoftwareDecoders = false;
                widgetUpdates.removeCallbacks(retryVideo);
                stopPlexSessions(plexSessions.leaving(item == null ? "" : item.mediaId));
                applyVideoTrack("item");
                audioKind(item);
                level(item);
                loadChapters(item);
                recovery.moved();
                // Measured from the tap (or the natural change) to sound: how ready the item was now.
                final String arrived = item == null ? "" : item.mediaId;
                boolean natural = reason == Player.MEDIA_ITEM_TRANSITION_REASON_AUTO || reason == Player.MEDIA_ITEM_TRANSITION_REASON_REPEAT;
                // A natural change that keeps playing never turns isPlaying false: it is settled after a short watch (gapless, or a gap if it buffered).
                boolean sounding = player.isPlaying() && player.getPlaybackState() == Player.STATE_READY;
                meter.transition(arrived, natural, preloader.readiness(item), Preloader.coverReady(item), sounding, SystemClock.elapsedRealtime());
                if (natural && sounding) widgetUpdates.postDelayed(() -> {
                    PreloadMeter.Record settled = meter.settle(arrived, SystemClock.elapsedRealtime());
                    if (settled != null && current == DaylightMediaService.this)
                        Preloader.report(DaylightMediaService.this, Preloader.kindOf(player.getCurrentMediaItem()), settled);
                }, PreloadMeter.AUTO_WATCH_MS);
                preloader.itemChanged();
                prefetchNext();
                warmPlaylistItem(item);
            }

            @Override public void onShuffleModeEnabledChanged(boolean on) { prefetchNext(); }

            @Override public void onRepeatModeChanged(int mode) { prefetchNext(); }

            @Override public void onPlaybackStateChanged(int state) {
                preloader.playing(player.isPlaying(), state);
                if (state == Player.STATE_BUFFERING) meter.buffering(SystemClock.elapsedRealtime());
                if (state == Player.STATE_ENDED) stopPlexSessions(plexSessions.all());
                else if (state == Player.STATE_READY) observePlexSession();
            }

            @Override public void onTimelineChanged(Timeline timeline, int reason) {
                if (reason == Player.TIMELINE_CHANGE_REASON_SOURCE_UPDATE) observePlexSession();
                // A queue that arrived after its first track (a first tap) has a next item now.
                if (reason == Player.TIMELINE_CHANGE_REASON_PLAYLIST_CHANGED) prefetchNext();
            }
        });
        player.addListener(new Player.Listener() {
            @Override public void onEvents(Player player, Player.Events events) {
                // While a share's HD file presents in this player's place, the bar follows that (presenting, below).
                if (seamless != null && seamless.presenter() != null) return;
                publishPlaylistState();
                refreshCarLayout();
                net.kckern.daylight.shellkit.NowPlayingNote.report(NowPlayingNotes.entry("local", "This phone", player));
            }

            @Override public void onTimelineChanged(androidx.media3.common.Timeline timeline, int reason) {
                if (reason == Player.TIMELINE_CHANGE_REASON_PLAYLIST_CHANGED && !swapping) {
                    cancelRadioHandoff();
                    playedQueue = false;
                }
            }

            @Override public void onPlayWhenReadyChanged(boolean playWhenReady, int reason) {
                if (!playWhenReady) cancelRadioHandoff();
            }

            @Override public void onPlayerError(PlaybackException error) {
                // The stream's player, paused under a share's HD file that presents in its place: nothing to repair.
                if (seamless != null && seamless.presenter() != null) return;
                MediaItem failed = player.getCurrentMediaItem();
                if (failed != null && NodeItems.isVideo(failed)) { onVideoError(failed, error); return; }
                if (skipDamagedKept(failed, error)) return;
                if (failed == null || failed.localConfiguration == null
                        || !"audio".equals(failed.localConfiguration.uri.getQueryParameter("stream"))) return;
                int kept;
                try { kept = KeepStore.get(DaylightMediaService.this).where(failed.mediaId); }
                catch (RuntimeException broken) { kept = PlaybackRecovery.NOT_KEPT; }
                PlaybackRecovery.Action action = recovery.onError(error.errorCode, httpStatus(error), kept,
                        player.getPlayWhenReady(), player.hasNextMediaItem());
                Log.w(TAG, "player error " + error.getErrorCodeName() + " -> " + action
                        + (action == PlaybackRecovery.Action.SKIP ? " (" + recovery.skips() + " in a row)" : ""));
                if (action == PlaybackRecovery.Action.HOLD) { holdForHome(failed); return; }
                if (action != PlaybackRecovery.Action.SKIP) return;
                widgetUpdates.post(() -> {
                    if (current != DaylightMediaService.this || player.getCurrentMediaItem() != failed
                            || player.getPlayerError() != error || !player.getPlayWhenReady()
                            || !player.hasNextMediaItem()) return;
                    player.seekToNextMediaItem();
                    player.prepare();
                    player.play();
                });
            }

            @Override public void onIsPlayingChanged(boolean playing) {
                if (playing) videoLadder.onPlaying(); else videoLadder.onNotPlaying();
                preloader.playing(playing, player.getPlaybackState());
                if (playing) {
                    MediaItem now = player.getCurrentMediaItem();
                    PreloadMeter.Record measured = meter.playing(now == null ? "" : now.mediaId, SystemClock.elapsedRealtime());
                    if (measured != null) Preloader.report(DaylightMediaService.this, Preloader.kindOf(now), measured);
                    // The moment sound starts, for the tap-to-sound budget (compare with the tap's own log line).
                    Log.i(TAG, "playing " + (player.getCurrentMediaItem() == null ? "" : player.getCurrentMediaItem().mediaId)
                            + " at " + SystemClock.elapsedRealtime());
                    recovery.played();
                    widgetUpdates.removeCallbacks(retryHeld);
                    // Playing makes the app foreground: bring the shell (and its inbox long poll)
                    // back if Android stopped it while the app sat in the background.
                    ShellStart.ensure(DaylightMediaService.this);
                    playedQueue = true;
                    radio.remember(player.getCurrentMediaItem());
                }
                PlayStart.Attempt attempt = shortcutOwner;
                if (playing && attempt != null && ownsPlaylist(attempt)) {
                    attempt.recordPlaying(SystemClock.elapsedRealtime());
                }
            }
        });

        // A talk decodes sound only until Now playing wants its picture (spec 7.1); the service owns the default.
        applyVideoTrack("built");
        queue = new QueueController(this, player, queueHost(), io);
        Player sessionPlayer = new QueuePlayer(player, queue) {
            // A chaptered book: the subtitle names the chapter (notification, lock screen, car).
            @Override public MediaMetadata getMediaMetadata() {
                MediaMetadata base = super.getMediaMetadata();
                Chapters c = chapters;
                MediaItem cur = player.getCurrentMediaItem();
                if (c.isEmpty() || cur == null || !chaptersFor.equals(cur.mediaId)) return base;
                return base.buildUpon().setSubtitle(c.subtitle(player.getCurrentPosition())).build();
            }

            @Override public void addListener(Player.Listener listener) {
                super.addListener(listener);
                sessionListeners.add(listener);
            }

            @Override public void removeListener(Player.Listener listener) {
                super.removeListener(listener);
                sessionListeners.remove(listener);
            }

            @Override public long getDuration() {
                return NodeItems.durationMs(player.getCurrentMediaItem(), super.getDuration());
            }

            @Override public long getContentDuration() {
                return NodeItems.durationMs(player.getCurrentMediaItem(), super.getContentDuration());
            }

            // Long-form withholds track skips so a car puts back/forward 10s beside play,
            // and a steering-wheel skip becomes a 10s jump. See CarControls.
            @Override public Player.Commands getAvailableCommands() {
                Player.Commands all = super.getAvailableCommands();
                // A video offers Next only when something follows it (notification, lock screen, Now playing).
                if (videoNow() && !TransportRow.advertisesNext(true, player.hasNextMediaItem())) {
                    all = all.buildUpon().remove(Player.COMMAND_SEEK_TO_NEXT).remove(Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM).build();
                }
                return longForm() ? CarControls.withoutTrackSkips(all) : all;
            }

            @Override public boolean isCommandAvailable(int command) {
                if (videoNow() && (command == Player.COMMAND_SEEK_TO_NEXT || command == Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM)
                        && !player.hasNextMediaItem()) return false;
                return !(longForm() && CarControls.isTrackSkip(command)) && super.isCommandAvailable(command);
            }

            // A music skip is a cut with a 150 ms fade-out (never a crossfade); see CrossfadeEngine.cut.
            @Override public void seekToNext() { if (!skip("next", true)) crossfade.cut(() -> super.seekToNext(), videoNow()); }
            @Override public void seekToNextMediaItem() { if (!skip("next-item", true)) crossfade.cut(() -> super.seekToNextMediaItem(), videoNow()); }
            @Override public void seekToPrevious() { if (!skip("previous", false)) crossfade.cut(() -> super.seekToPrevious(), videoNow()); }
            @Override public void seekToPreviousMediaItem() { if (!skip("previous-item", false)) crossfade.cut(() -> super.seekToPreviousMediaItem(), videoNow()); }
            // A queue row tapped: measured from the tap like Next (PreloadMeter).
            @Override public void seekTo(int mediaItemIndex, long positionMs) {
                if (mediaItemIndex != player.getCurrentMediaItemIndex()) meter.tap("row", SystemClock.elapsedRealtime());
                super.seekTo(mediaItemIndex, positionMs);
            }
            @Override public void seekBack() { Log.i(TAG, "transport back-10"); super.seekBack(); }
            @Override public void seekForward() { Log.i(TAG, "transport forward-10"); super.seekForward(); }

            /** True when a skip was turned into a 10s jump. Every skip is logged: it is how a car's wheel buttons show up. */
            private boolean skip(String kind, boolean forward) {
                boolean jump = longForm();
                if (!jump) meter.tap(kind, SystemClock.elapsedRealtime());
                Log.i(TAG, "transport " + kind + (jump ? (forward ? " -> forward-10" : " -> back-10") : " -> track"));
                if (!jump) return false;
                if (forward) player.seekForward(); else player.seekBack();
                return true;
            }
        };
        sessionPlayerRef = sessionPlayer;
        CarControls.onSkip = how -> meter.tap(how, SystemClock.elapsedRealtime());
        // The session player's commands follow the item (long-form withholds track skips, a
        // video offers Next only when something follows), so a change is announced: the wrapped
        // player never says so, and a controller that connected over another item would keep its
        // old commands (Now playing's Next then went out as a skip the session refused, silently).
        player.addListener(new Player.Listener() {
            @Override public void onEvents(Player p, Player.Events events) {
                if (events.containsAny(Player.EVENT_MEDIA_ITEM_TRANSITION, Player.EVENT_TIMELINE_CHANGED,
                        Player.EVENT_PLAYBACK_STATE_CHANGED, Player.EVENT_AVAILABLE_COMMANDS_CHANGED)) {
                    // After this dispatch: the wrapped player's own (unfiltered) commands event
                    // reaches the session in it, and ours must be the last word.
                    commandsAnnouncer.removeCallbacks(announceCommands);
                    commandsAnnouncer.post(announceCommands);
                }
            }
        });
        final QueuePlayer queuePlayer = (QueuePlayer) sessionPlayer;
        final androidx.media3.exoplayer.RenderersFactory upgradeRenderers = renderers;
        final androidx.media3.datasource.DataSource.Factory upgradeSource = source;
        seamless = new SeamlessUpgrade(new SeamlessUpgrade.Host() {
            private final Player.Listener note = new Player.Listener() {
                @Override public void onEvents(Player p, Player.Events events) {
                    publishPlaylistState();
                    net.kckern.daylight.shellkit.NowPlayingNote.report(NowPlayingNotes.entry("local", "This phone", queuePlayer));
                }
            };
            private Player watched;

            @Override public ExoPlayer main() { return player; }
            @Override public QueuePlayer session() { return queuePlayer; }
            @Override public ExoPlayer newPlayer() {
                return new ExoPlayer.Builder(DaylightMediaService.this, upgradeRenderers)
                        .setMediaSourceFactory(new androidx.media3.exoplayer.source.DefaultMediaSourceFactory(upgradeSource))
                        .setSeekBackIncrementMs(CarControls.SEEK_STEP_MS)
                        .setSeekForwardIncrementMs(CarControls.SEEK_STEP_MS)
                        .build();
            }
            @Override public List<MediaItem> resolve(String mediaId) throws Exception {
                return NodeItems.tracks(media.resolveShortcut(mediaId, false, 8000).tracks);
            }
            @Override public java.util.concurrent.Executor io() { return io; }
            @Override public float volume() { return levelVolume * fadeVolume * crossfadeGain; }
            @Override public void presenting(Player presenter) {
                if (watched != null) watched.removeListener(note);
                watched = presenter;
                if (presenter != null) {
                    presenter.addListener(note);
                    // The file plays: whatever the stream's player said went wrong (and any retry of it) is over.
                    recovery.played();
                    videoLadder.reset();
                    widgetUpdates.removeCallbacks(retryVideo);
                    widgetUpdates.removeCallbacks(retryHeld);
                }
                net.kckern.daylight.shellkit.NowPlayingNote.report(NowPlayingNotes.entry("local", "This phone", queuePlayer));
            }
        });
        callback = new LibraryCallback(media, io, getPackageName(), new AndroidPackageFacts(getPackageManager()),
                () -> SurfaceCache.get(this, ControllerPins.KEY), DaylightMediaService::stopPlayback)
                .withDrivingRadio(radio, this::cancelRadioHandoff)
                .withStepBacks(stepBacks);
        callback.sleep.setFadeSink(v -> { fadeVolume = v; applyVolume(); });
        // onCustomCommand is on the main thread: the wish is applied before anything after it (a prepare) runs.
        callback.pictureWanted = on -> { pictureWanted = on; applyVideoTrack("wish"); };
        // "At the end of this": ExoPlayer pauses at the item's end, before the next one makes a sound.
        callback.sleep.setPauseAtEndSink(on -> { if (player != null) player.setPauseAtEndOfMediaItems(on); });
        MediaLibrarySession.Builder builder = new MediaLibrarySession.Builder(this, sessionPlayer, callback);
        builder.setCustomLayout(CarControls.layout(false));
        // A tap on the media notification opens the Now playing screen on this phone's
        // playback. Nothing from a controller is in the intent.
        Intent open = new Intent(this, NowPlayingActivity.class)
                .putExtra(NowPlayingActivity.EXTRA_TARGET, NowPlayingActivity.LOCAL)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        builder.setSessionActivity(PendingIntent.getActivity(this, 0, open,
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT));
        session = builder.build();
        radioPrefs = getSharedPreferences(DrivingRadioSettings.PLAYLIST_PREFS, MODE_PRIVATE);
        radioPrefs.registerOnSharedPreferenceChangeListener(driveChanged);
        try { KeepStore.get(this).addKeptListener(keptChanged); } catch (RuntimeException noStore) { Log.w(TAG, "kept changes not watched"); }

        setListener(new Listener() {
            @Override public void onForegroundServiceStartNotAllowedException() {
                foreground = false;
                Log.w(TAG, "Android refused the media service's foreground start");
            }
        });

        events = new PlaybackEvents(player, media, io);
        events.suppressWhen(() -> ProgressGuard.suppressed((getApplicationInfo().flags & android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0,
                getSharedPreferences(CrossfadeEngine.PREFS, MODE_PRIVATE).getBoolean(ProgressGuard.PREF, false),
                new java.io.File(getFilesDir(), ProgressGuard.FILE).exists()));
        events.attach();
        current = this;
        MainLoopGuard.install(this);
        queue.restore();
        Log.i(TAG, "media service created");
    }

    /**
     * Resolve through the same payload as car and phone browsing. The attempt is checked on the
     * player's thread before changing anything, so a late lookup cannot prepare or play a queue.
     */
    static void playShortcut(PlayStart.Attempt attempt, String mediaId, Runnable failed) {
        DaylightMediaService service = current;
        if (service == null) { failed.run(); return; }
        service.io.execute(() -> {
            TrackAnswer tracks;
            try {
                // The port wait is what is left of the start's one budget (PlayBudget), not a timer of its own.
                tracks = service.media.resolveShortcut(mediaId, attempt.shuffle,
                        Math.max(1000, attempt.left(SystemClock.elapsedRealtime())));
            } catch (Exception failure) {
                tracks = null;
            }
            TrackAnswer answer = tracks;
            new Handler(Looper.getMainLooper()).post(() -> {
                if (current != service || !attempt.canApply(SystemClock.elapsedRealtime())) return;
                if (answer == null) { failed.run(); return; }
                try {
                    List<MediaItem> items = NodeItems.tracks(answer.tracks);
                    items.set(answer.startIndex, items.get(answer.startIndex).buildUpon().setTag(attempt).build());
                    service.shortcutOwner = attempt;
                    ExoPlayer player = service.player;
                    player.pause();
                    // A new source through the queue: what you queued stays (QueueController).
                    // Home's place, stepped back by the time away (ResumeStepBack, spec 5.9).
                    long at = ResumeStepBack.start(answer, service.stepBacks, System.currentTimeMillis(), SystemClock.elapsedRealtime());
                    service.queue.newSource(items, answer.startIndex, at > 0 ? at : C.TIME_UNSET);
                    player.prepare();
                    player.play();
                } catch (RuntimeException failure) {
                    failed.run();
                }
            });
        });
    }

    private void cancelRadioHandoff() {
        handoffGeneration++;
    }

    /**
     * A share playing here from its stream moves to its HD file seamlessly (SeamlessUpgrade): no stall, no spinner, no
     * new item. {@code done} is told once, on the main thread. Main thread.
     */
    static void upgradeShare(String mediaId, SeamlessUpgrade.Done done) {
        DaylightMediaService service = current;
        if (service == null || service.seamless == null) {
            done.done(new SeamlessUpgrade.Outcome(false, "none", "no-service", -1, 0, 0, false, 0));
            return;
        }
        service.seamless.start(mediaId, done);
    }

    static void stopPlayback() {
        PlayActionService.cancelCurrentStart();
        DaylightMediaService service = current;
        if (service != null) service.stopPlayer();
    }

    /** Stop keeps the queue (spec §7): it comes back paused; only Clear removes it. */
    private void stopPlayer() {
        cancelRadioHandoff();
        stopPlexSessions(plexSessions.all());
        if (seamless != null) seamless.leave();
        player.pause();
        player.stop();
        shortcutOwner = null;
        publishPlaylistState();
    }

    /** Whether what is playing is long-form audio (talks, scripture, courses). See CarControls. */
    private boolean longForm() {
        MediaItem item = player.getCurrentMediaItem();
        return item != null && CarControls.longForm(NodeItems.isVideo(item), NodeItems.textKind(item), NodeItems.listId(item),
                NodeItems.durationMs(item, player.getDuration()));
    }

    /** Whether the item playing shows a picture: no fade on a skip, and a skip is a real next item. */
    private boolean videoNow() { return NodeItems.isVideo(player.getCurrentMediaItem()); }

    /** The content type the player's audio attributes carry now (focus handling stays on). */
    private int audioContentType = C.AUDIO_CONTENT_TYPE_MUSIC;

    /** A film is a movie to the audio system, everything else music; set only when it changes. */
    private void audioKind(MediaItem item) {
        boolean video = NodeItems.isVideo(item);
        if (!AudioKind.changes(audioContentType, video)) return;
        audioContentType = AudioKind.contentTypeFor(video);
        player.setAudioAttributes(new AudioAttributes.Builder().setUsage(C.USAGE_MEDIA).setContentType(audioContentType).build(), true);
        Log.i(TAG, "audio content type " + (video ? "movie" : "music"));
    }

    /**
     * Sets the car's buttons for what is playing. A new custom layout also makes the
     * legacy session the car reads recompute its actions, so the slots beside play
     * follow the item.
     */
    private void refreshCarLayout() {
        if (session == null) return;
        boolean now = longForm();
        if (carLongForm != null && carLongForm == now) return;
        carLongForm = now;
        session.setCustomLayout(CarControls.layout(now));
        Log.i(TAG, "transport layout " + (now ? "long-form" : "music"));
    }

    private boolean ownsPlaylist(PlayStart.Attempt attempt) {
        // The queue keeps the tag of the source a start put there, whatever came before it.
        return shortcutOwner == attempt && player.getMediaItemCount() > 0 && queue.model().sourceTag() == attempt;
    }

    private void publishPlaylistState() {
        PlayStart.Attempt owner = shortcutOwner;
        String playlist = owner != null && ownsPlaylist(owner) ? owner.playlist : null;
        if (displayedPlaylist != null && !displayedPlaylist.equals(playlist))
            PlaylistWidgetState.show(this, displayedPlaylist, Phase.READY);
        displayedPlaylist = playlist;
        if (playlist == null) {
            widgetUpdates.removeCallbacks(widgetTick);
            PlaylistWidgetState.progress(this, null, null);
            updateTrackArtwork(null, null);
            return;
        }
        Phase phase;
        if (player.getPlayerError() != null) phase = Phase.FAILED;
        else if (player.getPlaybackState() == Player.STATE_ENDED) phase = Phase.READY;
        else if (player.isPlaying()) phase = Phase.PLAYING;
        else if (player.getPlayWhenReady()) phase = Phase.STARTING;
        else if (owner.played()) phase = Phase.PAUSED;
        else phase = Phase.STARTING;
        if (phase == Phase.PLAYING || phase == Phase.PAUSED)
            updateTrackArtwork(owner, player.getMediaMetadata().artworkUri);
        else if (phase == Phase.READY || phase == Phase.FAILED) updateTrackArtwork(null, null);
        widgetTrackNumber = phase == Phase.PLAYING || phase == Phase.PAUSED
                ? playlistTrackNumber() : 0;
        publishPlaylistProgress();
        PlaylistWidgetState.show(this, playlist, phase);
    }

    private int playlistTrackNumber() {
        if (!player.getShuffleModeEnabled()) return player.getCurrentMediaItemIndex() + 1;

        Timeline timeline = player.getCurrentTimeline();
        int playingIndex = player.getCurrentMediaItemIndex();
        int index = timeline.getFirstWindowIndex(true);
        for (int track = 1; track <= timeline.getWindowCount(); track++) {
            if (index == playingIndex) return track;
            if (index == C.INDEX_UNSET) break;
            index = timeline.getNextWindowIndex(index, Player.REPEAT_MODE_OFF, true);
        }
        return 0;
    }

    private void publishPlaylistProgress() {
        widgetUpdates.removeCallbacks(widgetTick);
        if (displayedPlaylist == null || widgetTrackNumber == 0) {
            PlaylistWidgetState.progress(this, null, null);
            return;
        }
        PlaylistWidgetState.progress(this, displayedPlaylist, new PlaylistWidgetState.Progress(
                player.getCurrentPosition(), NodeItems.durationMs(player.getCurrentMediaItem(), player.getDuration()),
                widgetTrackNumber, player.getMediaItemCount()));
        if (player.isPlaying()) widgetUpdates.postDelayed(widgetTick, 2000);
    }

    private void updateTrackArtwork(PlayStart.Attempt owner, Uri uri) {
        if (owner == artworkOwner && java.util.Objects.equals(uri, artworkUri)) return;
        artworkOwner = owner;
        artworkUri = uri;
        PlaylistWidgetState.trackArtwork(this, null, null);
        if (owner == null || uri == null) return;
        io.execute(() -> {
            Bitmap bitmap = PlaylistArtwork.load(uri.toString(), 240);
            if (bitmap == null) return;
            new Handler(Looper.getMainLooper()).post(() -> {
                if (current == this && artworkOwner == owner && uri.equals(artworkUri) && ownsPlaylist(owner))
                    PlaylistWidgetState.trackArtwork(this, owner.playlist, bitmap);
            });
        });
    }

    static void controlPlaylist(String playlist, PlaylistWidgetState.Tap command) {
        DaylightMediaService service = current;
        PlayStart.Attempt owner = service == null ? null : service.shortcutOwner;
        if (owner == null || !playlist.equals(owner.playlist) || !service.ownsPlaylist(owner)) return;
        if (command == PlaylistWidgetState.Tap.PAUSE) service.player.pause();
        else service.player.play();
        service.publishPlaylistState();
    }

    static boolean shortcutPlaying(PlayStart.Attempt attempt) {
        DaylightMediaService service = current;
        return service != null && service.ownsPlaylist(attempt) && service.player.isPlaying();
    }

    static boolean shortcutFailed(PlayStart.Attempt attempt) {
        DaylightMediaService service = current;
        return service != null && service.ownsPlaylist(attempt) && service.player.getPlayerError() != null;
    }

    static void stopShortcut(PlayStart.Attempt attempt) {
        DaylightMediaService service = current;
        if (service != null && service.ownsPlaylist(attempt)) {
            service.stopPlayer();
        }
    }

    /** What the queue borrows: the car's presence, Driving Radio, and the payload to resolve an added id. */
    private QueueController.Host queueHost() {
        return new QueueController.Host() {
            @Override public boolean carConnected() {
                return session != null && session.getConnectedControllers().stream().anyMatch(DrivingRadio::isCar);
            }
            @Override public boolean radioAvailable() { return radio.enabled(); }
            @Override public List<MediaItem> radio() throws Exception { return NodeItems.tracks(radio.resolve().tracks); }
            @Override public List<MediaItem> resolve(String mediaId) throws Exception {
                // A track adds alone (its list's other rows stay out); a container adds whole.
                String id = FirstTap.alone(mediaId);
                TrackAnswer answer = TrackAnswer.parse(media.resolve(java.util.Collections.singletonList(id),
                        C.INDEX_UNSET, false, false, 8000));
                // Home answers a track with its whole list: only the track asked for is added.
                List<String> ids = new java.util.ArrayList<>();
                for (TrackAnswer.Track t : answer.tracks) ids.add(t.id);
                int only = FirstTap.onlyTrack(mediaId, ids, answer.startIndex);
                return NodeItems.tracks(only < 0 ? answer.tracks : answer.tracks.subList(only, only + 1));
            }
        };
    }

    /** Whether the media service holds the foreground state now. Read by PlayActionService, in process. */
    private static volatile boolean foreground;

    static boolean inForeground() { return foreground; }

    /**
     * Media3 1.1.1 moves this service into the foreground when the player starts, by
     * calling startForegroundService on itself. From Android 12 that start can be refused
     * while the app is in the background. Media3 catches the refusal itself (read from its
     * bytecode: MediaSessionService.onUpdateNotificationInternal) and tells the Listener
     * set in onCreate, which clears the flag. A play service started by a tap keeps its
     * own foreground state while the audio plays when the flag is false (PlayStart).
     */
    @Override
    public void onUpdateNotification(MediaSession session, boolean startInForegroundRequired) {
        foreground = startInForegroundRequired;
        super.onUpdateNotification(session, startInForegroundRequired);
    }

    @Override
    public MediaLibrarySession onGetSession(MediaSession.ControllerInfo controllerInfo) {
        return session;
    }

    /** The app was swiped away: keep playing if something is playing, otherwise go. */
    @Override
    public void onTaskRemoved(Intent rootIntent) {
        ExoPlayer p = player;
        if (p == null || !p.getPlayWhenReady() || p.getMediaItemCount() == 0) stopSelf();
    }

    /**
     * A start while running (a browse screen's wake, MiniPlayerState.wake): the item it holds is
     * reported again, so a screen whose note was cleared shows the bar for it, paused or playing.
     */
    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        int result = super.onStartCommand(intent, flags, startId);
        ExoPlayer p = player;
        if (p != null && p.getMediaItemCount() > 0) {
            net.kckern.daylight.shellkit.NowPlayingNote.report(NowPlayingNotes.entry("local", "This phone", p));
        }
        return result;
    }

    @Override
    public void onDestroy() {
        if (radioPrefs != null) radioPrefs.unregisterOnSharedPreferenceChangeListener(driveChanged);
        if (current == this) current = null;
        try { KeepStore.get(this).removeKeptListener(keptChanged); } catch (RuntimeException noStore) { /* never watched */ }
        widgetUpdates.removeCallbacks(widgetTick);
        widgetUpdates.removeCallbacks(retryHeld);
        recovery.release();
        PlaylistWidgetState.progress(this, null, null);
        PlaylistWidgetState.show(this, displayedPlaylist, Phase.READY);
        updateTrackArtwork(null, null);
        clearListener();
        if (crossfade != null) { crossfade.release(); crossfade = null; }
        if (preloader != null) preloader.stop();
        if (queue != null) queue.release();
        if (events != null) { events.detach(); events = null; }
        if (callback != null) { callback.sleep.release(); callback = null; }
        net.kckern.daylight.shellkit.NowPlayingNote.update("local", "", "", false, android.os.SystemClock.elapsedRealtime());
        if (seamless != null) { seamless.leave(); seamless = null; }
        commandsAnnouncer.removeCallbacks(announceCommands);
        CarControls.onSkip = null;
        if (session != null) { session.release(); session = null; }
        if (player != null) { player.release(); player = null; }
        if (io != null) { stopPlexSessions(plexSessions.all()); io.shutdown(); io = null; }
        foreground = false;
        Log.i(TAG, "media service destroyed");
        super.onDestroy();
    }

    /**
     * The kept copy first; if the download store cannot open (a broken cache, a full disk), the
     * player still streams: a keep failure never stops playback.
     */
    private androidx.media3.datasource.DataSource.Factory playbackSource() {
        // Kept copy, then what the preloader prepared (its own bounded cache), then the network.
        Preloader pre = Preloader.get(this);
        androidx.media3.datasource.DataSource.Factory ahead = pre.readThrough(pre.network());
        try {
            return KeepStore.get(this).playback(ahead);
        } catch (RuntimeException broken) {
            android.util.Log.w("Daylight-Media", "keep: the download store did not open; streaming only ("
                    + broken.getClass().getSimpleName() + ")");
            return ahead;
        }
    }

    /**
     * A kept track that fails to play (a parse error, a source error on a file read from the
     * phone) is marked Damaged and fetched again; playback skips to the next part at once,
     * never looping on it.
     */
    private boolean skipDamagedKept(MediaItem failed, PlaybackException error) {
        if (failed == null || failed.mediaId == null || failed.mediaId.isEmpty()) return false;
        int code = error.errorCode;
        boolean fileProblem = (code >= PlaybackException.ERROR_CODE_PARSING_CONTAINER_MALFORMED
                && code <= PlaybackException.ERROR_CODE_PARSING_MANIFEST_UNSUPPORTED)
                || code == PlaybackException.ERROR_CODE_IO_READ_POSITION_OUT_OF_RANGE
                || code == PlaybackException.ERROR_CODE_DECODING_FAILED;
        KeepStore store;
        try { store = KeepStore.get(this); } catch (RuntimeException broken) { return false; }
        if (!fileProblem || !store.isKept(failed.mediaId)) return false;
        store.markDamaged(failed.mediaId);
        widgetUpdates.post(() -> {
            if (current != DaylightMediaService.this || player.getCurrentMediaItem() != failed) return;
            if (player.hasNextMediaItem()) {
                player.seekToNextMediaItem();
                player.prepare();
                player.play();
            }
        });
        return true;
    }
}
