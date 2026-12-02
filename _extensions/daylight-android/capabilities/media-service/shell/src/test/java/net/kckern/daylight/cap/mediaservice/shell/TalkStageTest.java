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
        assertEquals(TalkStage.Mode.BOTH, TalkStage.effective(TalkStage.Mode.BOTH, false, true));
        assertEquals(TalkStage.Mode.WATCH, TalkStage.effective(TalkStage.Mode.WATCH, false, true));
        assertEquals(TalkStage.Mode.READ, TalkStage.effective(TalkStage.Mode.WATCH, true, true));    // a screen took it
        assertEquals(TalkStage.Mode.READ, TalkStage.effective(TalkStage.Mode.BOTH, false, false));   // the sound alone (a kept copy is)
        assertEquals(TalkStage.Mode.READ, TalkStage.effective(TalkStage.Mode.READ, false, true));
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

    @Test public void theServiceOwnsTheVideoTrack() {
        assertFalse("a talk with no surface", TalkStage.serviceTrackOn(true, false));
        assertTrue("a film (or anything not a talk), whatever was wished", TalkStage.serviceTrackOn(false, false));
        assertTrue(TalkStage.serviceTrackOn(false, true));
        assertTrue("a talk whose picture is wanted on a surface", TalkStage.serviceTrackOn(true, true));
    }

    @Test public void nowPlayingWantsThePictureOnlyWhileAPictureStageShowsItOnASurface() {
        assertTrue(TalkStage.pictureWanted(TalkStage.Mode.BOTH, true, false));
        assertTrue(TalkStage.pictureWanted(TalkStage.Mode.WATCH, true, false));
        assertFalse(TalkStage.pictureWanted(TalkStage.Mode.BOTH, false, false));
        assertFalse(TalkStage.pictureWanted(TalkStage.Mode.READ, true, false));
        assertFalse("a picture that failed is given up", TalkStage.pictureWanted(TalkStage.Mode.BOTH, true, true));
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
        assertEquals(TalkStage.Show.PICTURE, TalkStage.onShowPicture(true, true));
        assertEquals(TalkStage.Show.PICTURE, TalkStage.onShowPicture(false, true));
        assertEquals("the sound alone online (a kept copy too): the mp4 in place", TalkStage.Show.SWAP, TalkStage.onShowPicture(true, false));
        assertEquals("offline: the picture needs home", TalkStage.Show.NEEDS_HOME, TalkStage.onShowPicture(false, false));
    }

    @Test public void thePictureUrlIsTheRenditionsInverse() {
        String mp4 = "https://h/api/v1/proxy/local-content/stream/talk/a/b/1";
        assertEquals(mp4, TalkStage.pictureUrl(TalkStage.renditionUrl(mp4)));
        assertEquals("https://h/s/1?t=x", TalkStage.pictureUrl(TalkStage.renditionUrl("https://h/s/1?t=x")));
        assertEquals("https://h/s/1?t=x&u=y", TalkStage.pictureUrl("https://h/s/1?t=x&stream=audio&u=y"));
        assertEquals("https://h/s/1#f", TalkStage.pictureUrl("https://h/s/1?stream=audio#f"));
        assertEquals("not a rendition", "", TalkStage.pictureUrl(mp4));
        assertEquals("", TalkStage.pictureUrl("https://h/s/1?stream=video"));
        assertEquals("", TalkStage.pictureUrl(null));
    }

    @Test public void theMp4AndItsRenditionNeverShareACacheKey() {
        assertEquals("k:talk:a/b/1#picture", TalkStage.cacheKey("k:talk:a/b/1", true));
        assertEquals("the rendition is what Keep downloads", "k:talk:a/b/1", TalkStage.cacheKey("k:talk:a/b/1", false));
    }

    @Test public void aTalkIsNeverAFilmForTheSmallWindowOrTheVideoScreenRule() {
        assertTrue(TalkStage.film(true, "", false));
        assertFalse(TalkStage.film(true, "talk", true));
        assertFalse(TalkStage.film(true, "talk", false));
        assertFalse(TalkStage.film(false, "", false));
        // a talk without the text kind still has its picture flag
        assertFalse(TalkStage.film(true, "", true));
    }

    @Test public void theWordsAreTheSpecs() {
        assertEquals("Hide picture", TextWords.HIDE_PICTURE);
        assertEquals("Show picture", TextWords.SHOW_PICTURE);
        assertEquals("Fullscreen", TextWords.FULLSCREEN);
        assertEquals("Exit fullscreen", TextWords.EXIT_FULLSCREEN);
        assertEquals("Couldn't play the picture", TextWords.PICTURE_ERROR);
        assertEquals("The picture needs home. This copy has the sound and the text.", TextWords.PICTURE_OFFLINE);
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

    @Test public void aPictureThatFailedKeepsItsTrackOffUntilTryAgain() {
        assertFalse(TalkStage.serviceTrackOn(true, true, true));
        assertTrue(TalkStage.serviceTrackOn(true, true, false));
        assertTrue("a film is never a talk's failure", TalkStage.serviceTrackOn(false, false, true));
    }

    @Test public void theSwapIsTheSameItemOnAChangedPlaylist() {
        assertTrue(TalkStage.isSwap(true, "talk:a/b/1", "talk:a/b/1"));
        assertFalse("the next item", TalkStage.isSwap(true, "talk:a/b/1", "talk:a/b/2"));
        assertFalse("a seek back to the same item, or repeat", TalkStage.isSwap(false, "talk:a/b/1", "talk:a/b/1"));
        assertFalse("nothing played before", TalkStage.isSwap(true, "", ""));
        assertFalse(TalkStage.isSwap(true, null, "talk:a/b/1"));
    }
}
