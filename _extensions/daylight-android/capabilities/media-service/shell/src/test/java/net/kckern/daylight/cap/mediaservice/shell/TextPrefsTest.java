package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;

import org.junit.Test;

public class TextPrefsTest {
    @Test public void fiveSizesDefaultNineteen() {
        assertEquals(19, TextPrefs.bodySp(TextPrefs.DEFAULT_STEP));
        assertEquals(15, TextPrefs.bodySp(1));
        assertEquals(17, TextPrefs.bodySp(2));
        assertEquals(22, TextPrefs.bodySp(4));
        assertEquals(26, TextPrefs.bodySp(5));
        assertEquals(19, TextPrefs.bodySp(9));    // out of range → default
        assertEquals(19, TextPrefs.bodySp(0));
        assertEquals(1.45f, TextPrefs.LINE_HEIGHT, 0f);
        assertEquals("daylight.playback", TextPrefs.PREFS);
        assertEquals("text.size", TextPrefs.KEY_SIZE);
    }

    @Test public void stageMemoryKeys() {
        assertEquals("stage.text.hymn", TextPrefs.stageKey("hymn"));
        assertEquals(TextPrefs.Stage.TEXT, TextPrefs.stageOf(null, "hymn"));
        assertEquals(TextPrefs.Stage.COVER, TextPrefs.stageOf("cover", "hymn"));
        assertEquals(TextPrefs.Stage.BOTH, TextPrefs.stageOf(null, "talk"));
        assertEquals(TextPrefs.Stage.READ, TextPrefs.stageOf("read", "talk"));
        assertEquals(TextPrefs.Stage.TEXT, TextPrefs.stageOf("text", "scripture"));
        assertEquals(TextPrefs.Stage.BOTH, TextPrefs.stageOf("both", "talk"));
        assertEquals(TextPrefs.Stage.COVER, TextPrefs.stageOf("cover", "talk"));
        assertEquals("a talk word on a hymn: the default", TextPrefs.Stage.TEXT, TextPrefs.stageOf("both", "hymn"));
        assertEquals(TextPrefs.Stage.TEXT, TextPrefs.stageOf("read", "poem"));
        assertEquals("text is not a talk stage", TextPrefs.Stage.BOTH, TextPrefs.stageOf("text", "talk"));
        for (TextPrefs.Stage st : new TextPrefs.Stage[] { TextPrefs.Stage.BOTH, TextPrefs.Stage.READ, TextPrefs.Stage.COVER })
            assertEquals(st, TextPrefs.stageOf(TextPrefs.word(st), "talk"));
        for (TextPrefs.Stage st : new TextPrefs.Stage[] { TextPrefs.Stage.TEXT, TextPrefs.Stage.COVER })
            assertEquals(st, TextPrefs.stageOf(TextPrefs.word(st), "scripture"));
        assertEquals("unknown word: the kind's default", TextPrefs.Stage.BOTH, TextPrefs.stageOf("sideways", "talk"));
    }
}
