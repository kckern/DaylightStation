package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;

import org.junit.Test;

public class TextWordsTest {
    @Test public void seekWordsSayAboutUnlessMeasured() {
        assertEquals("Playing from verse 21", TextWords.seek("verse 21", TextModel.Source.MEASURED));
        assertEquals("Playing from about verse 21", TextWords.seek("verse 21", TextModel.Source.ESTIMATED));
        assertEquals("Playing from about stanza 2", TextWords.seek("stanza 2", TextModel.Source.ANCHORED));
        assertEquals("Resumed at verse 14", TextWords.resumed("verse 14", TextModel.Source.MEASURED));
        assertEquals("Resumed near paragraph 3", TextWords.resumed("paragraph 3", TextModel.Source.ANCHORED));
        assertEquals("↓ Back to the reading", TextWords.chip(FollowScroll.Chip.DOWN));
        assertEquals("↑ Back to the reading", TextWords.chip(FollowScroll.Chip.UP));
        assertNull(TextWords.chip(FollowScroll.Chip.NONE));
    }

    @Test public void sectionTwelveWords() {
        assertEquals("Loading the text…", TextWords.LOADING);
        assertEquals("Couldn't load the text", TextWords.FAILED);
        assertEquals("Try again", TextWords.TRY_AGAIN);
        assertEquals("No text for this one", TextWords.NONE);
        assertEquals("Offline · the text was not kept yet", TextWords.OFFLINE_NOT_KEPT);
        assertEquals("Got it. The text follows from here.", TextWords.ANCHOR_OK);
        assertEquals("Got it. Home will hear about it later.", TextWords.ANCHOR_QUEUED);
        assertEquals("Home did not take that. The text follows as before.", TextWords.ANCHOR_REFUSED);
        assertEquals("Copied", TextWords.COPIED);
        assertEquals("Couldn't copy that", TextWords.COPY_FAILED);
        assertEquals("Play from here", TextWords.PLAY_FROM_HERE);
        assertEquals("The reading is here", TextWords.READING_IS_HERE);
        assertEquals("Copy", TextWords.COPY);
        assertEquals("Undo", TextWords.UNDO);
        assertEquals("Back to the reading", TextWords.BACK_TO_READING);
        assertEquals("Now reading", TextWords.NOW_READING);
        assertEquals("Text", TextWords.TEXT);
        assertEquals("Text", TextWords.AA_TITLE);
        assertEquals("Hide picture", TextWords.HIDE_PICTURE);
        assertEquals("Show picture", TextWords.SHOW_PICTURE);
        assertEquals("Fullscreen", TextWords.FULLSCREEN);
        assertEquals("Exit fullscreen", TextWords.EXIT_FULLSCREEN);
        assertEquals("Couldn't play the picture", TextWords.PICTURE_ERROR);
        assertEquals("The picture needs home. This copy has the sound and the text.", TextWords.PICTURE_OFFLINE);
    }
}
