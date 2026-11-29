package net.kckern.daylight.cap.mediaservice.shell;

import androidx.media3.common.FlagSet;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.PlaybackParameters;
import androidx.media3.common.Player;
import androidx.media3.common.VideoSize;

/**
 * A controller's listener on the presenting player of a seamless upgrade (QueuePlayer.bridgeTo): it hears the
 * presenter's PLAYBACK (state, play/pause, position jumps, speed, volume, errors, the picture) as if from the session's
 * own player, and nothing about items or timelines, which stay the real player's. So no controller sees a new item.
 */
final class BridgeListener implements Player.Listener {
    /** The events a presenter passes on (BRIDGED); the others are the real player's alone. */
    static final int[] BRIDGED = {
            Player.EVENT_PLAYBACK_STATE_CHANGED, Player.EVENT_PLAY_WHEN_READY_CHANGED, Player.EVENT_IS_PLAYING_CHANGED,
            Player.EVENT_IS_LOADING_CHANGED, Player.EVENT_PLAYBACK_SUPPRESSION_REASON_CHANGED, Player.EVENT_PLAYER_ERROR,
            Player.EVENT_POSITION_DISCONTINUITY, Player.EVENT_PLAYBACK_PARAMETERS_CHANGED, Player.EVENT_VOLUME_CHANGED,
            Player.EVENT_VIDEO_SIZE_CHANGED, Player.EVENT_RENDERED_FIRST_FRAME, Player.EVENT_SURFACE_SIZE_CHANGED,
    };

    private final Player owner;
    final Player.Listener inner;

    BridgeListener(Player owner, Player.Listener inner) {
        this.owner = owner;
        this.inner = inner;
    }

    @Override public void onEvents(Player player, Player.Events events) {
        FlagSet.Builder b = new FlagSet.Builder();
        for (int e : BRIDGED) if (events.contains(e)) b.add(e);
        FlagSet kept = b.build();
        if (kept.size() > 0) inner.onEvents(owner, new Player.Events(kept));
    }

    @Override public void onPlaybackStateChanged(int state) { inner.onPlaybackStateChanged(state); }
    @Override public void onPlayWhenReadyChanged(boolean playWhenReady, int reason) { inner.onPlayWhenReadyChanged(playWhenReady, reason); }
    @Override public void onIsPlayingChanged(boolean isPlaying) { inner.onIsPlayingChanged(isPlaying); }
    @Override public void onIsLoadingChanged(boolean isLoading) { inner.onIsLoadingChanged(isLoading); }
    @Override public void onPlaybackSuppressionReasonChanged(int reason) { inner.onPlaybackSuppressionReasonChanged(reason); }
    @Override public void onPlayerError(PlaybackException error) { inner.onPlayerError(error); }
    @Override public void onPlayerErrorChanged(PlaybackException error) { inner.onPlayerErrorChanged(error); }
    @Override public void onPositionDiscontinuity(Player.PositionInfo oldPosition, Player.PositionInfo newPosition, int reason) {
        inner.onPositionDiscontinuity(oldPosition, newPosition, reason);
    }
    @Override public void onPlaybackParametersChanged(PlaybackParameters parameters) { inner.onPlaybackParametersChanged(parameters); }
    @Override public void onVolumeChanged(float volume) { inner.onVolumeChanged(volume); }
    @Override public void onVideoSizeChanged(VideoSize size) { inner.onVideoSizeChanged(size); }
    @Override public void onSurfaceSizeChanged(int width, int height) { inner.onSurfaceSizeChanged(width, height); }
    @Override public void onRenderedFirstFrame() { inner.onRenderedFirstFrame(); }
}
