package net.kckern.daylight.cap.mediaservice.shell;

import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Log;
import android.view.Surface;

import androidx.media3.common.AudioAttributes;
import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.exoplayer.ExoPlayer;

import java.util.List;
import java.util.concurrent.Executor;

/**
 * A share playing on this phone from its stream moves to its HD file with no stall, no spinner and no new item
 * (ops:docs/superpowers/specs/2026-11-28-share-upgrade-indicator.md; the owner: "the upgrade from lowres to highres
 * should be seamless, no spinner").
 *
 * <ol>
 *   <li>The file is resolved as the share's own item ({@code p:share:<job>}: home answers the file once it is there)
 *       and prepared in a second, muted player with no picture, a little ahead of the stream (SwapTiming), while the
 *       stream plays on.</li>
 *   <li>When it is ready there and the stream reaches that place, the second player takes the picture (Now playing's
 *       surface) and the sound in one main-thread step, playing on (or paused, as the stream was); the stream's player
 *       pauses. From then the second player presents in the session player's place (QueuePlayer.bridgeTo): the
 *       controllers hear its playback, the item, the timeline, the queue and the preload stay as they were, and nobody
 *       sees a new item.</li>
 *   <li>Something else to play (a new source, another item, Stop) ends the bridge: the second player is released and
 *       the real player is the one again. A failure of the file's player hands back to the stream at its place.</li>
 *   <li>Not ready within SwapTiming.BUDGET_MS: the second player is let go, the stream stays, and the caller tries
 *       again later.</li>
 * </ol>
 * The gap is measured from the switch to the file's first frame on the surface (target 0).
 */
final class SeamlessUpgrade {
    private static final String TAG = "Daylight-Upgrade";

    /** How the switch went. {@code gapMs}: switch to the first frame drawn (-1 when none came); {@code jumpMs}: where the stream was against where the file started. */
    static final class Outcome {
        final boolean ok;
        final String how, why;
        final long gapMs, jumpMs, positionMs, waitedMs;
        final boolean paused;

        Outcome(boolean ok, String how, String why, long gapMs, long jumpMs, long positionMs, boolean paused, long waitedMs) {
            this.ok = ok;
            this.how = how;
            this.why = why;
            this.gapMs = gapMs;
            this.jumpMs = jumpMs;
            this.positionMs = positionMs;
            this.paused = paused;
            this.waitedMs = waitedMs;
        }
    }

    interface Done { void done(Outcome outcome); }

    interface Host {
        ExoPlayer main();
        QueuePlayer session();
        /** A player built as the main one is (renderers, sources), with no audio focus of its own yet. */
        ExoPlayer newPlayer();
        /** The share's own item as home answers it now (on the io executor). */
        List<MediaItem> resolve(String mediaId) throws Exception;
        Executor io();
        /** The volume the main player would play at now (loudness level, sleep fade). */
        float volume();
        /** The presenter changed (null: the main player presents again). */
        void presenting(Player presenter);
    }

    private final Host host;
    private final Handler main = new Handler(Looper.getMainLooper());
    private ExoPlayer bridge;
    private boolean bridging;
    private long generation;

    SeamlessUpgrade(Host host) {
        this.host = host;
        host.session().onLeaveBridge(this::leave);
    }

    /** The second player presents now. */
    Player presenter() { return bridging ? bridge : null; }

    /** Whether an upgrade is being prepared or presents. */
    boolean busy() { return bridge != null; }

    /** Upgrades the share {@code mediaId} ("share:<job>") playing in the main player. Main thread; {@code done} once, on it. */
    void start(String mediaId, Done done) {
        ExoPlayer m = host.main();
        MediaItem cur = m == null ? null : m.getCurrentMediaItem();
        if (bridge != null) { done.done(fail("busy", 0)); return; }
        if (cur == null || !cur.mediaId.equals(mediaId) || !NodeItems.isVideo(cur)) { done.done(fail("not-playing", 0)); return; }
        final long began = SystemClock.elapsedRealtime();
        final long gen = ++generation;
        host.io().execute(() -> {
            MediaItem file = null;
            String why = "";
            try {
                for (MediaItem it : host.resolve("p:" + mediaId)) if (it.mediaId.equals(mediaId)) { file = it; break; }
                if (file == null) why = "not-resolved";
            } catch (Exception e) {
                why = "unreachable";
            }
            final MediaItem answer = file;
            final String reason = why;
            main.post(() -> {
                if (gen != generation) return;
                if (answer == null) { done.done(fail(reason, began)); return; }
                prepare(mediaId, answer, began, gen, done);
            });
        });
    }

    private void prepare(String mediaId, MediaItem file, long began, long gen, Done done) {
        ExoPlayer m = host.main();
        MediaItem cur = m == null ? null : m.getCurrentMediaItem();
        if (cur == null || !cur.mediaId.equals(mediaId)) { done.done(fail("moved", began)); return; }
        MediaItem.LocalConfiguration f = file.localConfiguration, c = cur.localConfiguration;
        if (f == null) { done.done(fail("not-resolved", began)); return; }
        if (c != null && c.uri.equals(f.uri)) { done.done(new Outcome(true, "already-file", "", 0, 0, m.getCurrentPosition(), !m.getPlayWhenReady(), 0)); return; }
        // The same item to everyone (its id, its words, its cover); only what plays is the file. A cache key of its own:
        // the stream's bytes are never read for the file's.
        MediaItem.Builder b = cur.buildUpon().setUri(f.uri).setCustomCacheKey(KeepStore.playKey(mediaId) + "#file");
        b.setMimeType(f.mimeType);
        MediaItem item = b.build();
        ExoPlayer p = host.newPlayer();
        bridge = p;
        p.setVolume(0f);
        p.setPlaybackParameters(m.getPlaybackParameters());
        long[] target = { SwapTiming.targetFor(m.getCurrentPosition(), m.isPlaying()) };
        p.setMediaItem(item, target[0]);
        p.setPlayWhenReady(false);
        p.prepare();
        Log.i(TAG, "preparing the file of " + mediaId + " at " + target[0] + " ms");
        Runnable[] tick = new Runnable[1];
        tick[0] = () -> {
            if (gen != generation || bridge != p) return;
            ExoPlayer mm = host.main();
            MediaItem now = mm == null ? null : mm.getCurrentMediaItem();
            if (now == null || !now.mediaId.equals(mediaId)) { drop(); done.done(fail("moved", began)); return; }
            if (p.getPlayerError() != null) { drop(); done.done(fail("file-error", began)); return; }
            long elapsed = SystemClock.elapsedRealtime() - began;
            boolean advancing = mm.isPlaying();
            boolean ready = p.getPlaybackState() == Player.STATE_READY;
            long pos = mm.getCurrentPosition();
            switch (SwapTiming.decide(target[0], pos, advancing, ready, elapsed)) {
                case GIVE_UP:
                    drop();
                    done.done(fail("not-ready", began));
                    return;
                case SEEK:
                    target[0] = SwapTiming.targetFor(pos, advancing);
                    p.seekTo(target[0]);
                    main.postDelayed(tick[0], 50);
                    return;
                case SWITCH:
                    switchTo(p, target[0], began, done);
                    return;
                default:
                    main.postDelayed(tick[0], SwapTiming.nextLookMs(target[0], pos, advancing, ready, mm.getPlaybackParameters().speed));
            }
        };
        main.post(tick[0]);
    }

    /**
     * A playing stream reached the file's place: the file's player starts there now, still muted and with no picture,
     * so its decoder is running when it takes the picture ({@link #WARM_MS} later, both having moved on together); a
     * paused one hands over at once.
     */
    private void switchTo(ExoPlayer p, long target, long began, Done done) {
        ExoPlayer m = host.main();
        if (!m.isPlaying() || !m.getPlayWhenReady()) { handOver(p, target, began, done, false); return; }
        p.play();
        final long gen = generation;
        main.postDelayed(() -> {
            if (gen != generation || bridge != p) return;
            ExoPlayer mm = host.main();
            if (mm == null || !mm.isPlaying() || p.getPlayerError() != null || !p.isPlaying()) {
                // Either stopped meanwhile: hand over where they stand (a paused file at the stream's place).
                p.pause();
                if (mm != null && Math.abs(mm.getCurrentPosition() - p.getCurrentPosition()) > SwapTiming.LATE_MS) p.seekTo(mm.getCurrentPosition());
            }
            handOver(p, target, began, done, true);
        }, WARM_MS);
    }

    /** How long the file's player runs muted, with no picture, before it takes over. */
    static final long WARM_MS = 300;

    /** One main-thread step: the file's player takes the picture and the sound; the stream's pauses. */
    private void handOver(ExoPlayer p, long target, long began, Done done, boolean warmed) {
        ExoPlayer m = host.main();
        QueuePlayer s = host.session();
        long streamPos = m.getCurrentPosition();
        long filePos = p.getCurrentPosition();
        boolean play = m.getPlayWhenReady();
        Surface surface = s.surface();
        s.bridgeTo(p);
        bridging = true;
        long t0 = SystemClock.elapsedRealtime();
        if (surface != null) {
            m.clearVideoSurface(surface);
            p.setVideoSurface(surface);
        }
        p.setVolume(host.volume());
        if (play) p.play();
        m.pause();
        // The sound is the file's now: its own audio focus and its own noisy handling, as the main player had.
        p.setAudioAttributes(new AudioAttributes.Builder().setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_MUSIC).build(), true);
        p.setHandleAudioBecomingNoisy(true);
        p.setWakeMode(C.WAKE_MODE_NETWORK);
        host.presenting(p);
        s.announcePlayback();
        p.addListener(new Player.Listener() {
            @Override public void onPlayerError(PlaybackException error) {
                // The file's player failed: back to the stream at its place.
                Log.w(TAG, "file player error " + error.getErrorCodeName() + ": back to the stream");
                main.post(() -> fallBack(p));
            }
        });
        final boolean[] told = { false };
        // Where the stream was against where the file is at the hand-over (positive: the file is behind, it repeats that much).
        final long jump = streamPos - filePos;
        final String how = surface == null ? "bridge-player-no-surface" : warmed ? "bridge-player-warm" : "bridge-player";
        Runnable tell = () -> {
            if (told[0]) return;
            told[0] = true;
            long gap = surface == null ? 0 : -1;
            done.done(new Outcome(true, how, "", gap, jump, filePos, !play, SystemClock.elapsedRealtime() - began));
        };
        if (surface == null) { tell.run(); return; }
        p.addListener(new Player.Listener() {
            @Override public void onRenderedFirstFrame() {
                p.removeListener(this);
                if (told[0]) return;
                told[0] = true;
                long gap = SystemClock.elapsedRealtime() - t0;
                done.done(new Outcome(true, how, "", gap, jump, filePos, !play, SystemClock.elapsedRealtime() - began));
            }
        });
        main.postDelayed(tell, 2_000);
    }

    /** The file's player failed while presenting: the stream's player carries on where it was. */
    private void fallBack(ExoPlayer p) {
        if (bridge != p || !bridging) return;
        long at = p.getCurrentPosition();
        boolean play = p.getPlayWhenReady();
        leave();
        ExoPlayer m = host.main();
        if (m == null) return;
        m.seekTo(at);
        m.setPlayWhenReady(play);
    }

    /** Ends the bridge (or drops a file still being prepared): the main player presents, with the picture. Main thread. */
    void leave() {
        ExoPlayer p = bridge;
        if (p == null) return;
        generation++;
        if (bridging) {
            QueuePlayer s = host.session();
            Surface surface = s.surface();
            s.unbridge();
            bridging = false;
            p.clearVideoSurface();
            ExoPlayer m = host.main();
            if (surface != null && m != null) m.setVideoSurface(surface);
            host.presenting(null);
            s.announcePlayback();
        }
        bridge = null;
        p.release();
    }

    private void drop() { leave(); }

    private Outcome fail(String why, long began) {
        return new Outcome(false, "none", why, -1, 0, 0, false, began == 0 ? 0 : SystemClock.elapsedRealtime() - began);
    }
}
