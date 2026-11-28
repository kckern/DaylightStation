package net.kckern.daylight.shellkit;

import java.util.ArrayList;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * YouTube's thumbnail pictures: {@code maxresdefault.jpg} is a true 16:9 but does not exist for every video;
 * {@code sddefault.jpg} and {@code hqdefault.jpg} are 4:3 with the 16:9 picture letterboxed in them (always
 * black bars top and bottom), so a 4:3 ytimg picture is cropped to its centre 16:9. Pure.
 */
public final class YoutubeThumb {
    private YoutubeThumb() { }

    private static final Pattern YT = Pattern.compile("^(https://i\\.ytimg\\.com/vi/[A-Za-z0-9_-]{11}/)(maxresdefault|sddefault|hqdefault|mqdefault|default)\\.jpg$");

    public static boolean isYtimg(String url) { return url != null && YT.matcher(url).matches(); }

    /** The pictures to try, best first: maxres, then sd, then hq; a non-ytimg address is itself. */
    public static List<String> candidates(String url) {
        List<String> out = new ArrayList<>();
        Matcher m = url == null ? null : YT.matcher(url);
        if (m == null || !m.matches()) { if (url != null) out.add(url); return out; }
        String base = m.group(1);
        for (String name : new String[] { "maxresdefault", "sddefault", "hqdefault" }) out.add(base + name + ".jpg");
        return out;
    }

    /** The best address for a YouTube id. */
    public static String best(String id) { return "https://i.ytimg.com/vi/" + id + "/maxresdefault.jpg"; }

    /** Whether a ytimg picture of this size is the letterboxed 4:3 (to be cropped to 16:9). */
    public static boolean letterboxed(String url, int width, int height) {
        return isYtimg(url) && width > 0 && height > 0 && Math.abs(width * 3f / (height * 4f) - 1f) < 0.03f;
    }

    /** The centre 16:9 of a width x height picture: {left, top, width, height}. */
    public static int[] centreSixteenByNine(int width, int height) {
        int h = Math.min(height, Math.round(width * 9f / 16f));
        return new int[] { 0, (height - h) / 2, width, h };
    }
}
