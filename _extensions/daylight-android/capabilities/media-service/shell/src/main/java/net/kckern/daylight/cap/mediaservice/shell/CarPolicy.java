package net.kckern.daylight.cap.mediaservice.shell;

import java.util.List;

/** What a car controller may be given. Pure. Android Auto does not allow video. */
final class CarPolicy {
    private CarPolicy() { }

    /** False when a car is asked to take a queue holding a video. */
    static boolean accepts(boolean car, List<TrackAnswer.Track> tracks) {
        if (!car || tracks == null) return true;
        for (TrackAnswer.Track t : tracks) if (t.video) return false;
        return true;
    }

    /** A car connecting while a video is current: the video is paused (the car cannot show it). */
    static boolean pausesOnConnect(boolean car, boolean videoCurrent) { return car && videoCurrent; }

    /** While a video is current, a car's play, pause and seek commands are refused (it would play a picture it cannot show). */
    static boolean refusesCommand(boolean car, boolean videoCurrent, int playerCommand) {
        if (!car || !videoCurrent) return false;
        switch (playerCommand) {
            case androidx.media3.common.Player.COMMAND_PLAY_PAUSE:
            case androidx.media3.common.Player.COMMAND_PREPARE:
            case androidx.media3.common.Player.COMMAND_SEEK_TO_NEXT:
            case androidx.media3.common.Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM:
            case androidx.media3.common.Player.COMMAND_SEEK_TO_PREVIOUS:
            case androidx.media3.common.Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM:
            case androidx.media3.common.Player.COMMAND_SEEK_FORWARD:
            case androidx.media3.common.Player.COMMAND_SEEK_BACK:
            case androidx.media3.common.Player.COMMAND_SEEK_IN_CURRENT_MEDIA_ITEM:
            case androidx.media3.common.Player.COMMAND_SEEK_TO_MEDIA_ITEM:
                return true;
            default:
                return false;
        }
    }

    /** What the refused request is told. */
    static final String REFUSED = "no_video_in_car";
}
