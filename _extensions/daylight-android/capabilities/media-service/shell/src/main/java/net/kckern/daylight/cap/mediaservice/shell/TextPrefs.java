package net.kckern.daylight.cap.mediaservice.shell;

import android.content.SharedPreferences;

import java.util.Locale;

/**
 * The reading settings kept on this device (spec 5.5, 5.6): one text size for every text item
 * ({@code daylight.playback} {@code text.size}, five steps, body 15 to 26 sp, default 19) and the
 * stage last chosen per kind of text item ({@code stage.text.<kind>}). Pure apart from the two
 * thin SharedPreferences accessors.
 */
final class TextPrefs {
    private TextPrefs() { }

    static final String PREFS = LongFormPolicy.PREFS;
    static final String KEY_SIZE = "text.size";
    /** Steps run 1..5; step 3 is 19 sp. */
    static final int DEFAULT_STEP = 3;
    static final int[] SP = { 15, 17, 19, 22, 26 };
    static final float LINE_HEIGHT = 1.45f;

    /** {@code TEXT} and {@code COVER} for any text item; {@code BOTH} (picture and text) and {@code READ} for a talk. */
    enum Stage { TEXT, COVER, BOTH, READ }

    static boolean validStep(int step) { return step >= 1 && step <= SP.length; }

    /** Body size in sp for {@code step}; out of range is the default. */
    static int bodySp(int step) { return SP[(validStep(step) ? step : DEFAULT_STEP) - 1]; }

    static String stageKey(String kind) { return "stage.text." + kind; }

    /**
     * The stage to open on: the saved word when it is a stage of this kind (a talk: both, read,
     * cover; any other text item: text, cover), else the kind's default (a talk: BOTH; else TEXT).
     */
    static Stage stageOf(String saved, String kind) {
        boolean talk = "talk".equals(kind);
        if (saved != null) {
            switch (saved.trim().toLowerCase(Locale.ROOT)) {
                case "cover": return Stage.COVER;
                case "text": if (!talk) return Stage.TEXT; break;
                case "both": if (talk) return Stage.BOTH; break;
                case "read": if (talk) return Stage.READ; break;
                default: break;
            }
        }
        return talk ? Stage.BOTH : Stage.TEXT;
    }

    /** The word saved for {@code stage}. */
    static String word(Stage stage) { return stage.name().toLowerCase(Locale.ROOT); }

    static int step(SharedPreferences prefs) {
        int s = prefs == null ? DEFAULT_STEP : prefs.getInt(KEY_SIZE, DEFAULT_STEP);
        return validStep(s) ? s : DEFAULT_STEP;
    }

    static void setStep(SharedPreferences prefs, int step) {
        if (prefs == null) return;
        prefs.edit().putInt(KEY_SIZE, validStep(step) ? step : DEFAULT_STEP).apply();
    }
}
