package net.kckern.daylight.cap.mediaservice.shell;

import java.util.ArrayList;
import java.util.List;
import java.util.function.Predicate;

/** The order decoders are tried in: software first for the one retry a decoder error gets (VideoErrorLadder). Pure. */
final class DecoderPreference {
    private DecoderPreference() { }

    static <T> List<T> ordered(List<T> infos, Predicate<T> software, boolean preferSoftware) {
        if (!preferSoftware) return infos;
        List<T> first = new ArrayList<>(), rest = new ArrayList<>();
        for (T t : infos) (software.test(t) ? first : rest).add(t);
        first.addAll(rest);
        return first;
    }
}
