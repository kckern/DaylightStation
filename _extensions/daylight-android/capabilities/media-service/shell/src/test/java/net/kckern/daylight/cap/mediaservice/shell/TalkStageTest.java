package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;

import org.junit.Test;

public class TalkStageTest {
    @Test public void opensWatchAndReadUnlessHiddenKeptOrRemote() {
        assertEquals(TalkStage.Mode.BOTH, TalkStage.opening(TextPrefs.Stage.BOTH, false, false));
        assertEquals(TalkStage.Mode.READ, TalkStage.opening(TextPrefs.Stage.READ, false, false));
        assertEquals(TalkStage.Mode.READ, TalkStage.opening(TextPrefs.Stage.BOTH, true, false));   // a kept copy has no picture
        assertEquals(TalkStage.Mode.READ, TalkStage.opening(TextPrefs.Stage.BOTH, false, true));   // a screen is the target
    }

    @Test public void aTalkLeftOnTheCoverStillOpensItsTextWithThePicture() {
        // the cover is the activity's stage; the mode is what the text stage shows when it is chosen
        assertEquals(TalkStage.Mode.BOTH, TalkStage.opening(TextPrefs.Stage.COVER, false, false));
        assertEquals(TalkStage.Mode.BOTH, TalkStage.opening(null, false, false));
        assertEquals(TalkStage.Mode.READ, TalkStage.opening(TextPrefs.Stage.COVER, true, false));
    }

    @Test public void landscapeGoesFullscreenOnlyFromWatchAndRead() {
        assertEquals(TalkStage.Mode.WATCH, TalkStage.onRotate(TalkStage.Mode.BOTH, true));
        assertEquals(TalkStage.Mode.BOTH, TalkStage.onRotate(TalkStage.Mode.WATCH, false));
        assertEquals(TalkStage.Mode.READ, TalkStage.onRotate(TalkStage.Mode.READ, true));
        assertEquals(TalkStage.Mode.READ, TalkStage.onRotate(TalkStage.Mode.READ, false));
    }

    @Test public void aWideWindowKeepsWatchAndReadInTwoPanes() {
        assertEquals(TalkStage.Mode.BOTH, TalkStage.onRotate(TalkStage.Mode.BOTH, true, true));
        assertEquals(TalkStage.Mode.WATCH, TalkStage.onRotate(TalkStage.Mode.BOTH, true, false));
    }

    @Test public void watchAskedFromPortraitWaitsForTheTurnAndEndsBackInWatchAndRead() {
        // the Fullscreen icon in portrait: the flag is up until the window has turned
        assertEquals(TalkStage.Mode.WATCH, TalkStage.settle(TalkStage.Mode.WATCH, false, true));
        assertEquals(TalkStage.Mode.WATCH, TalkStage.settle(TalkStage.Mode.WATCH, true, false));
        // Exit fullscreen (or Back) turned it upright: Watch and read again
        assertEquals(TalkStage.Mode.BOTH, TalkStage.settle(TalkStage.Mode.WATCH, false, false));
        assertEquals(TalkStage.Mode.READ, TalkStage.settle(TalkStage.Mode.READ, false, false));
        assertEquals(TalkStage.Mode.BOTH, TalkStage.settle(TalkStage.Mode.BOTH, true, false));
    }

    @Test public void thePictureShowsOnlyWhereItCan() {
        assertEquals(TalkStage.Mode.BOTH, TalkStage.effective(TalkStage.Mode.BOTH, false, false, true));
        assertEquals(TalkStage.Mode.WATCH, TalkStage.effective(TalkStage.Mode.WATCH, false, false, true));
        assertEquals(TalkStage.Mode.READ, TalkStage.effective(TalkStage.Mode.BOTH, true, false, true));    // learnt late: kept
        assertEquals(TalkStage.Mode.READ, TalkStage.effective(TalkStage.Mode.WATCH, false, true, true));   // a screen took it
        assertEquals(TalkStage.Mode.READ, TalkStage.effective(TalkStage.Mode.BOTH, false, false, false));  // the sound-only copy
        assertEquals(TalkStage.Mode.READ, TalkStage.effective(TalkStage.Mode.READ, false, false, true));
    }

    @Test public void theSurfaceIsWantedForThePictureStagesOnThisPhoneOnly() {
        assertTrue(TalkStage.wantsSurface(TalkStage.Mode.BOTH, true));
        assertFalse(TalkStage.wantsSurface(TalkStage.Mode.BOTH, false));    // the cover stage is up
        assertTrue(TalkStage.wantsSurface(TalkStage.Mode.WATCH, false));    // fullscreen is the cover stage's layout
        assertFalse(TalkStage.wantsSurface(TalkStage.Mode.READ, true));
    }

    @Test public void theVideoTrackIsOnOnlyWhileAPictureIsShown() {
        assertTrue(TalkStage.videoTrackOn(TalkStage.Mode.BOTH, true));
        assertFalse(TalkStage.videoTrackOn(TalkStage.Mode.BOTH, false));     // no surface attached
        assertFalse(TalkStage.videoTrackOn(TalkStage.Mode.READ, true));
        assertTrue(TalkStage.videoTrackOn(TalkStage.Mode.WATCH, true));
        assertFalse(TalkStage.videoTrackOn(TalkStage.Mode.WATCH, false));
    }

    @Test public void anythingButATalkGetsItsVideoTrackBack() {
        assertTrue(TalkStage.videoTrackOn(false, TalkStage.Mode.READ, false));     // a film after a talk
        assertFalse(TalkStage.videoTrackOn(true, TalkStage.Mode.READ, true));
        assertTrue(TalkStage.videoTrackOn(true, TalkStage.Mode.BOTH, true));
    }

    @Test public void rememberedWordsNeverIncludeWatch() {
        assertEquals("both", TalkStage.remembered(TalkStage.Mode.WATCH));
        assertEquals("both", TalkStage.remembered(TalkStage.Mode.BOTH));
        assertEquals("read", TalkStage.remembered(TalkStage.Mode.READ));
        assertEquals(TextPrefs.Stage.BOTH, TextPrefs.stageOf(TalkStage.remembered(TalkStage.Mode.WATCH), "talk"));
    }

    @Test public void stageWordsForTelemetry() {
        assertEquals("text+picture", TalkStage.stageWord(TalkStage.Mode.BOTH));
        assertEquals("text", TalkStage.stageWord(TalkStage.Mode.READ));
        assertEquals("picture-full", TalkStage.stageWord(TalkStage.Mode.WATCH));
    }

    @Test public void theRenditionUrlFollowsTheHiddenPicture() {
        assertEquals("https://h/api/v1/proxy/local-content/stream/talk/a/b/1?stream=audio",
                TalkStage.renditionUrl("https://h/api/v1/proxy/local-content/stream/talk/a/b/1"));
        assertEquals("https://h/s/talk/a/1?t=x&stream=audio", TalkStage.renditionUrl("https://h/s/talk/a/1?t=x"));
        assertEquals("already one", "https://h/s/1?stream=audio", TalkStage.renditionUrl("https://h/s/1?stream=audio"));
        assertEquals("https://h/s/1?stream=audio#f", TalkStage.renditionUrl("https://h/s/1#f"));
        assertEquals("", TalkStage.renditionUrl(null));
    }

    @Test public void theRenditionIsAskedOnlyWhenTheTalkStageIsRead() {
        assertTrue(TalkStage.asksRendition("read"));
        assertFalse(TalkStage.asksRendition("both"));
        assertFalse(TalkStage.asksRendition("cover"));   // the cover is a choice of stage, not of picture
        assertFalse(TalkStage.asksRendition(null));
    }

    @Test public void showPictureOnACopyWithoutOne() {
        assertEquals(TalkStage.Show.PICTURE, TalkStage.onShowPicture(false, true));
        assertEquals(TalkStage.Show.NEEDS_HOME, TalkStage.onShowPicture(true, true));     // kept: the copy is sound only
        assertEquals(TalkStage.Show.NEEDS_HOME, TalkStage.onShowPicture(true, false));
        assertEquals(TalkStage.Show.RELOAD, TalkStage.onShowPicture(false, false));       // the rendition plays: the mp4 again
    }

    @Test public void aTalkIsNeverAFilmForTheSmallWindowOrTheVideoScreenRule() {
        assertTrue(TalkStage.film(true, "", false));
        assertFalse(TalkStage.film(true, "talk", true));
        assertFalse(TalkStage.film(true, "talk", false));
        assertFalse(TalkStage.film(false, "", false));
        // a talk without the text kind still has its picture flag
        assertFalse(TalkStage.film(true, "", true));
    }

    @Test public void aTalksSoundIsNotWarmedAheadInTheSharedCache() {
        assertFalse(TalkStage.preloadsMedia("talk"));
        assertTrue(TalkStage.preloadsMedia("scripture"));
        assertTrue(TalkStage.preloadsMedia(""));
    }

    @Test public void theWordsAreTheSpecs() {
        assertEquals("Hide picture", TextWords.HIDE_PICTURE);
        assertEquals("Show picture", TextWords.SHOW_PICTURE);
        assertEquals("Fullscreen", TextWords.FULLSCREEN);
        assertEquals("Exit fullscreen", TextWords.EXIT_FULLSCREEN);
        assertEquals("Couldn't play the picture", TextWords.PICTURE_ERROR);
        assertEquals("The picture needs home. This copy has the sound and the text.", TextWords.PICTURE_OFFLINE);
    }

    @Test public void showPictureOverTheSoundAloneStartsTheTalkAgainInItsList() {
        assertEquals("p:talk:ldsgc/ldsgc202510/12|text:talk/ldsgc/ldsgc202510",
                TalkStage.reloadId("talk:ldsgc/ldsgc202510/12", "text:talk/ldsgc/ldsgc202510"));
        assertEquals("p:talk:ldsgc/ldsgc202510/12", TalkStage.reloadId("talk:ldsgc/ldsgc202510/12", ""));
        assertEquals("p:talk:a/b/1", TalkStage.reloadId("talk:a/b/1", null));
    }

    @Test public void aPictureThatCannotBeDecodedLeavesTheSound() {
        assertTrue(TalkStage.keepsSound(4003, true, false));     // ERROR_CODE_DECODING_FAILED
        assertTrue(TalkStage.keepsSound(4001, true, false));
        assertFalse("not the picture's codec", TalkStage.keepsSound(2001, true, false));
        assertFalse("no picture shown: the sound's own error", TalkStage.keepsSound(4003, false, false));
        assertFalse("once per item: then it is the player's error", TalkStage.keepsSound(4003, true, true));
        assertEquals(androidx.media3.common.PlaybackException.ERROR_CODE_DECODER_INIT_FAILED, TalkStage.DECODER_FIRST);
        assertEquals(androidx.media3.common.PlaybackException.ERROR_CODE_DECODING_FORMAT_UNSUPPORTED, TalkStage.DECODER_LAST);
    }
}
