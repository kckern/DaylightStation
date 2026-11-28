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

    /** What the refused request is told. */
    static final String REFUSED = "no_video_in_car";
}
