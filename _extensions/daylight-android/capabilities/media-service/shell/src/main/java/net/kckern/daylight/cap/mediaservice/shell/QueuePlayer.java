package net.kckern.daylight.cap.mediaservice.shell;

import androidx.media3.common.C;
import androidx.media3.common.FlagSet;
import androidx.media3.common.ForwardingPlayer;
import androidx.media3.common.MediaItem;
import androidx.media3.common.Player;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;

/**
 * The session's player as controllers see it (this app's screens, the car, the lock
 * screen): every list change, shuffle and repeat goes to the queue (QueueController),
 * which makes the small change on the real player. Shuffle and Repeat All are the
 * queue's, not ExoPlayer's (ExoPlayer would shuffle your queued items and repeat the
 * history), so their state is answered here and their changes announced here.
 */
class QueuePlayer extends ForwardingPlayer {
    private final QueueController queue;
    private final List<Player.Listener> listeners = new CopyOnWriteArrayList<>();

    QueuePlayer(Player player, QueueController queue) {
        super(player);
        this.queue = queue;
        queue.onModes(this::announceModes);
    }

    @Override public void addListener(Player.Listener listener) {
        Player p = presenter;
        if (p != null) {
            BridgeListener b = new BridgeListener(this, listener);
            bridged.put(listener, b);
            p.addListener(b);
        } else {
            super.addListener(listener);
        }
        listeners.add(listener);
    }

    @Override public void removeListener(Player.Listener listener) {
        BridgeListener b = bridged.remove(listener);
        Player p = presenter;
        if (b != null && p != null) p.removeListener(b);
        else super.removeListener(listener);
        listeners.remove(listener);
    }

    // ── a share's seamless upgrade: another player presents in the real player's place ──

    /**
     * While a share's HD file plays in a second player (SeamlessUpgrade), that player presents in this one's place:
     * every controller (Now playing, the notification, the lock screen, the car) hears its playback events and reads
     * its state, and every transport command goes to it. The item, the timeline and the queue stay the real player's,
     * so nobody sees a new item. Null otherwise.
     */
    private Player presenter;
    private final java.util.Map<Player.Listener, BridgeListener> bridged = new java.util.HashMap<>();
    /** The surface a controller gave this player (Now playing's picture), so it can follow the presenter. */
    private android.view.Surface surface;
    /** Asked when something leaves the bridged item (a new source, another item, Stop): the host ends the bridge. */
    private Runnable leaveBridge;

    void onLeaveBridge(Runnable leave) { leaveBridge = leave; }

    boolean bridged() { return presenter != null; }

    android.view.Surface surface() { return surface; }

    /** {@code p} presents from now: the controllers' listeners move to it (the real player's own listeners stay). Main thread. */
    void bridgeTo(Player p) {
        if (presenter != null || p == null) return;
        for (Player.Listener l : listeners) {
            super.removeListener(l);
            BridgeListener b = new BridgeListener(this, l);
            bridged.put(l, b);
            p.addListener(b);
        }
        presenter = p;
    }

    /** The real player presents again: the controllers' listeners go back to it. Main thread. */
    void unbridge() {
        Player p = presenter;
        if (p == null) return;
        presenter = null;
        for (Player.Listener l : listeners) {
            BridgeListener b = bridged.remove(l);
            if (b != null) p.removeListener(b);
            super.addListener(l);
        }
        bridged.clear();
    }

    /**
     * Tells every controller the playback state as it reads now (after a bridge began or ended): a presenter that was
     * already ready, or a real player that had failed before, sends no change of its own, and a controller would keep
     * the old state (a failed stream's error, "not playing").
     */
    void announcePlayback() {
        int state = getPlaybackState();
        boolean pwr = getPlayWhenReady(), playing = isPlaying();
        androidx.media3.common.PlaybackException error = getPlayerError();
        androidx.media3.common.PlaybackParameters params = getPlaybackParameters();
        androidx.media3.common.VideoSize size = getVideoSize();
        Player.Events events = new Player.Events(new FlagSet.Builder().addAll(
                Player.EVENT_PLAYBACK_STATE_CHANGED, Player.EVENT_PLAY_WHEN_READY_CHANGED, Player.EVENT_IS_PLAYING_CHANGED,
                Player.EVENT_PLAYER_ERROR, Player.EVENT_PLAYBACK_PARAMETERS_CHANGED, Player.EVENT_VIDEO_SIZE_CHANGED).build());
        for (Player.Listener l : listeners) {
            l.onPlayerErrorChanged(error);
            l.onPlaybackStateChanged(state);
            l.onPlayWhenReadyChanged(pwr, Player.PLAY_WHEN_READY_CHANGE_REASON_USER_REQUEST);
            l.onIsPlayingChanged(playing);
            l.onPlaybackParametersChanged(params);
            l.onVideoSizeChanged(size);
            l.onEvents(this, events);
        }
    }

    private void leave() {
        Runnable r = leaveBridge;
        if (presenter != null && r != null) r.run();
    }

    @Override public void setVideoSurface(android.view.Surface s) {
        surface = s;
        Player p = presenter;
        if (p != null) p.setVideoSurface(s); else super.setVideoSurface(s);
    }

    @Override public void clearVideoSurface() {
        surface = null;
        Player p = presenter;
        if (p != null) p.clearVideoSurface(); else super.clearVideoSurface();
    }

    @Override public void clearVideoSurface(android.view.Surface s) {
        if (s == surface) surface = null;
        Player p = presenter;
        if (p != null) p.clearVideoSurface(s); else super.clearVideoSurface(s);
    }

    @Override public int getPlaybackState() { Player p = presenter; return p != null ? p.getPlaybackState() : super.getPlaybackState(); }
    @Override public boolean getPlayWhenReady() { Player p = presenter; return p != null ? p.getPlayWhenReady() : super.getPlayWhenReady(); }
    @Override public boolean isPlaying() { Player p = presenter; return p != null ? p.isPlaying() : super.isPlaying(); }
    @Override public boolean isLoading() { Player p = presenter; return p != null ? p.isLoading() : super.isLoading(); }
    @Override public int getPlaybackSuppressionReason() { Player p = presenter; return p != null ? p.getPlaybackSuppressionReason() : super.getPlaybackSuppressionReason(); }
    @Override public androidx.media3.common.PlaybackException getPlayerError() { Player p = presenter; return p != null ? p.getPlayerError() : super.getPlayerError(); }
    @Override public long getCurrentPosition() { Player p = presenter; return p != null ? p.getCurrentPosition() : super.getCurrentPosition(); }
    @Override public long getContentPosition() { Player p = presenter; return p != null ? p.getContentPosition() : super.getContentPosition(); }
    @Override public long getBufferedPosition() { Player p = presenter; return p != null ? p.getBufferedPosition() : super.getBufferedPosition(); }
    @Override public long getContentBufferedPosition() { Player p = presenter; return p != null ? p.getContentBufferedPosition() : super.getContentBufferedPosition(); }
    @Override public long getTotalBufferedDuration() { Player p = presenter; return p != null ? p.getTotalBufferedDuration() : super.getTotalBufferedDuration(); }
    @Override public int getBufferedPercentage() { Player p = presenter; return p != null ? p.getBufferedPercentage() : super.getBufferedPercentage(); }
    @Override public androidx.media3.common.PlaybackParameters getPlaybackParameters() { Player p = presenter; return p != null ? p.getPlaybackParameters() : super.getPlaybackParameters(); }
    @Override public float getVolume() { Player p = presenter; return p != null ? p.getVolume() : super.getVolume(); }
    @Override public androidx.media3.common.VideoSize getVideoSize() { Player p = presenter; return p != null ? p.getVideoSize() : super.getVideoSize(); }

    @Override public void pause() { Player p = presenter; if (p != null) p.pause(); else super.pause(); }
    @Override public void setPlayWhenReady(boolean on) { Player p = presenter; if (p != null) p.setPlayWhenReady(on); else super.setPlayWhenReady(on); }
    @Override public void prepare() { Player p = presenter; if (p != null) p.prepare(); else super.prepare(); }
    @Override public void seekTo(long positionMs) { Player p = presenter; if (p != null) p.seekTo(positionMs); else super.seekTo(positionMs); }
    @Override public void seekBack() { Player p = presenter; if (p != null) p.seekBack(); else super.seekBack(); }
    @Override public void seekForward() { Player p = presenter; if (p != null) p.seekForward(); else super.seekForward(); }
    @Override public void seekToDefaultPosition() { Player p = presenter; if (p != null) p.seekToDefaultPosition(); else super.seekToDefaultPosition(); }
    @Override public void setPlaybackParameters(androidx.media3.common.PlaybackParameters pp) { Player p = presenter; if (p != null) p.setPlaybackParameters(pp); else super.setPlaybackParameters(pp); }
    @Override public void setPlaybackSpeed(float speed) { Player p = presenter; if (p != null) p.setPlaybackSpeed(speed); else super.setPlaybackSpeed(speed); }
    @Override public void setVolume(float volume) { Player p = presenter; if (p != null) p.setVolume(volume); else super.setVolume(volume); }

    /** The bridged item plays on in the presenter; another item (or none) ends the bridge first. */
    @Override public void seekTo(int mediaItemIndex, long positionMs) {
        Player p = presenter;
        if (p != null && mediaItemIndex == getCurrentMediaItemIndex()) { p.seekTo(positionMs); return; }
        leave();
        super.seekTo(mediaItemIndex, positionMs);
    }

    @Override public void stop() { leave(); super.stop(); }

    // ── a new source ────────────────────────────────────────────────────────

    @Override public void setMediaItem(MediaItem item) { setMediaItems(Collections.singletonList(item), 0, C.TIME_UNSET); }
    @Override public void setMediaItem(MediaItem item, long startPositionMs) { setMediaItems(Collections.singletonList(item), 0, startPositionMs); }
    @Override public void setMediaItem(MediaItem item, boolean resetPosition) { setMediaItems(Collections.singletonList(item), 0, C.TIME_UNSET); }
    @Override public void setMediaItems(List<MediaItem> items) { setMediaItems(items, 0, C.TIME_UNSET); }
    @Override public void setMediaItems(List<MediaItem> items, boolean resetPosition) { setMediaItems(items, 0, C.TIME_UNSET); }

    @Override public void setMediaItems(List<MediaItem> items, int startIndex, long startPositionMs) {
        leave();
        clearStarting();
        queue.newSource(new ArrayList<>(items), startIndex == C.INDEX_UNSET ? 0 : startIndex, startPositionMs);
    }

    // ── edits from a controller (the car, another app) ─────────────────────

    @Override public void addMediaItem(MediaItem item) { addMediaItems(getMediaItemCount(), Collections.singletonList(item)); }
    @Override public void addMediaItem(int index, MediaItem item) { addMediaItems(index, Collections.singletonList(item)); }
    @Override public void addMediaItems(List<MediaItem> items) { addMediaItems(getMediaItemCount(), items); }

    /** Right after the item playing is Play next; anywhere else is Add to queue. */
    @Override public void addMediaItems(int index, List<MediaItem> items) {
        queue.addFromController(index, new ArrayList<>(items));
        resyncControllers();
    }

    @Override public void removeMediaItem(int index) { removeMediaItems(index, index + 1); }
    @Override public void removeMediaItems(int fromIndex, int toIndex) {
        queue.removeFromController(fromIndex, toIndex);
        resyncControllers();
    }
    @Override public void moveMediaItem(int currentIndex, int newIndex) { queue.move(currentIndex, newIndex, null); resyncControllers(); }
    @Override public void moveMediaItems(int fromIndex, int toIndex, int newIndex) {
        if (toIndex - fromIndex == 1) queue.move(fromIndex, newIndex, null);
        resyncControllers();
    }
    @Override public void clearMediaItems() { leave(); queue.clearEverything(); }

    /**
     * A controller's replace: the item playing in another form (the same id) is swapped in place
     * (QueueController.replaceNow, playing on where it was). Anything else is approximate: remove,
     * then add with queue semantics (the add lands where the queue puts a controller's add, as Play
     * next or Add to queue, not necessarily at {@code fromIndex}). Never the player's raw replace,
     * which the queue would not know about.
     */
    @Override public void replaceMediaItem(int index, MediaItem item) { replaceMediaItems(index, index + 1, Collections.singletonList(item)); }

    @Override public void replaceMediaItems(int fromIndex, int toIndex, List<MediaItem> items) {
        if (toIndex - fromIndex == 1 && items.size() == 1 && fromIndex == getCurrentMediaItemIndex()
                && queue.replaceNow(items.get(0), getCurrentPosition())) {
            resyncControllers();
            return;
        }
        queue.removeFromController(fromIndex, toIndex);
        queue.addFromController(fromIndex, new ArrayList<>(items));
        resyncControllers();
    }

    // ── shuffle and repeat ─────────────────────────────────────────────────

    @Override public boolean getShuffleModeEnabled() { return queue.model().shuffled(); }
    @Override public void setShuffleModeEnabled(boolean on) { queue.setShuffle(on); }

    @Override public int getRepeatMode() {
        switch (queue.model().repeat()) {
            case ALL: return Player.REPEAT_MODE_ALL;
            case ONE: return Player.REPEAT_MODE_ONE;
            default: return Player.REPEAT_MODE_OFF;
        }
    }

    @Override public void setRepeatMode(int mode) {
        queue.setRepeat(mode == Player.REPEAT_MODE_ALL ? QueueModel.Repeat.ALL
                : mode == Player.REPEAT_MODE_ONE ? QueueModel.Repeat.ONE : QueueModel.Repeat.OFF);
    }

    // A manual skip turns Repeat One back to the mode before it (spec §5).
    @Override public void seekToNext() { leave(); queue.manualSkip(); super.seekToNext(); }
    @Override public void seekToNextMediaItem() { leave(); queue.manualSkip(); super.seekToNextMediaItem(); }
    @Override public void seekToPrevious() {
        // Within the bridged item (its start again) the presenter keeps it; a previous item ends the bridge.
        Player p = presenter;
        if (p != null && (!hasPreviousMediaItem() || p.getCurrentPosition() > getMaxSeekToPreviousPosition())) { p.seekTo(0); return; }
        leave(); queue.manualSkip(); super.seekToPrevious();
    }
    @Override public void seekToPreviousMediaItem() { leave(); queue.manualSkip(); super.seekToPreviousMediaItem(); }

    /** A queue kept after Stop or restored after a restart plays from where it is. */
    @Override public void play() {
        Player p = presenter;
        if (p != null) {
            if (p.getPlaybackState() == Player.STATE_ENDED) p.seekToDefaultPosition();
            p.play();
            return;
        }
        if (getPlaybackState() == Player.STATE_IDLE && getMediaItemCount() > 0) super.prepare();
        if (getPlaybackState() == Player.STATE_ENDED && getMediaItemCount() > 0) super.seekToDefaultPosition();
        super.play();
    }

    /** Tells every controller that shuffle or repeat changed (the real player's did not). */
    /**
     * A controller masks its own edit on its copy of the timeline at once (remove, move, add,
     * a new source), and the queue may do something else (it never removes the item playing,
     * and an add lands where Play next or Add to queue puts it). When nothing in the player's
     * own timeline changed, no update carries the timeline and that copy stays wrong; then a
     * later update with a position past its end trips Media3 1.1.1's check (the acceptance 212
     * crash is suspected to be this; unconfirmed). So after an edit, and when a tapped start is
     * pending, the real timeline is sent again. Posted, so the player's own events come first.
     */
    void resyncControllers() {
        new android.os.Handler(android.os.Looper.getMainLooper()).post(() -> {
            androidx.media3.common.Timeline timeline = getCurrentTimeline();
            for (Player.Listener l : listeners) l.onTimelineChanged(timeline, Player.TIMELINE_CHANGE_REASON_PLAYLIST_CHANGED);
        });
    }

    // ── a tapped item while it resolves (audit: the car's card showed the previous item) ──

    private volatile androidx.media3.common.MediaMetadata starting;

    /**
     * What the car, the notification and the lock screen show while a tapped item resolves:
     * its own title and cover, "Starting…" under it, the old item paused. Cleared by the new
     * source, or by {@link #clearStarting} when the start was refused. Main thread.
     */
    void showStarting(MediaItem tapped) {
        if (tapped == null) return;
        androidx.media3.common.MediaMetadata m = tapped.mediaMetadata;
        CharSequence by = m.artist != null ? m.artist : m.albumArtist;
        androidx.media3.common.MediaMetadata shown = m.buildUpon().setArtist(by == null ? "Starting…" : "Starting… · " + by).build();
        starting = shown;
        if (getPlayWhenReady()) pause();
        announceMetadata();
        resyncControllers();
        // A start that neither played nor was refused within the play budget stops saying so.
        new android.os.Handler(android.os.Looper.getMainLooper()).postDelayed(() -> {
            if (starting == shown) clearStarting();
        }, PlayBudget.giveUpMs(true));
    }

    void clearStarting() {
        if (starting == null) return;
        starting = null;
        announceMetadata();
    }

    @Override public androidx.media3.common.MediaMetadata getMediaMetadata() {
        androidx.media3.common.MediaMetadata s = starting;
        return s != null ? s : super.getMediaMetadata();
    }

    private void announceMetadata() {
        androidx.media3.common.MediaMetadata now = getMediaMetadata();
        Player.Events events = new Player.Events(new FlagSet.Builder().add(Player.EVENT_MEDIA_METADATA_CHANGED).build());
        for (Player.Listener l : listeners) {
            l.onMediaMetadataChanged(now);
            l.onEvents(this, events);
        }
    }

    private void announceModes() {
        boolean shuffle = getShuffleModeEnabled();
        int repeat = getRepeatMode();
        Player.Events events = new Player.Events(new FlagSet.Builder()
                .add(Player.EVENT_SHUFFLE_MODE_ENABLED_CHANGED).add(Player.EVENT_REPEAT_MODE_CHANGED).build());
        for (Player.Listener l : listeners) {
            l.onShuffleModeEnabledChanged(shuffle);
            l.onRepeatModeChanged(repeat);
            l.onEvents(this, events);
        }
    }
}
