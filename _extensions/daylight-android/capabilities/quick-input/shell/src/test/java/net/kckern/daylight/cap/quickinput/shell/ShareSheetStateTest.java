package net.kckern.daylight.cap.quickinput.shell;

import static org.junit.Assert.*;

import org.junit.Test;

import java.util.ArrayList;
import java.util.List;

public class ShareSheetStateTest {
    private long now = 1000;
    private final ShareSheetState s = new ShareSheetState(() -> now, 3500);

    private static ShareActivity.Target t(String id, String label, ShareActivity.Group g, boolean pre) {
        return new ShareActivity.Target(id, label, g, "", pre);
    }

    private static List<ShareActivity.Target> list() {
        List<ShareActivity.Target> l = new ArrayList<>();
        l.add(t("phone", "This phone", ShareActivity.Group.PHONE, false));
        l.add(t("share-screen-a", "Screen A", ShareActivity.Group.AVAILABLE, true));
        l.add(t("share-screen-b", "Screen B", ShareActivity.Group.OFF, false));
        return l;
    }

    @Test public void startsWithASkeletonAndNothingChosen() {
        assertEquals(ShareSheetState.Preview.LOADING, s.preview());
        assertEquals(ShareSheetState.Destinations.LOADING, s.destinationsState());
        assertEquals(ShareSheetState.Send.IDLE, s.send());
        assertNull(s.chosen());
        assertFalse("no destination, nothing to send to", s.canSend());
    }

    @Test public void aPreviewWithATitleIsReady() {
        assertTrue(s.previewArrived("A talk", "A channel", "https://img.example/t.jpg", 754));
        assertEquals(ShareSheetState.Preview.READY, s.preview());
        assertEquals("A talk", s.title());
        assertEquals("A channel", s.channel());
        assertEquals("https://img.example/t.jpg", s.thumbnail());
        assertEquals(754, s.durationSec());
    }

    @Test public void aPreviewWithNoTitleChannelOrLengthIsNoPreview() {
        assertTrue(s.previewArrived(null, null, "https://img.example/t.jpg", -1));
        assertEquals(ShareSheetState.Preview.NONE, s.preview());
        assertNull("the text's first line is used instead", s.title());
    }

    @Test public void aFailedOrAbsentPreviewIsNoPreview() {
        assertTrue(s.previewFailed());
        assertEquals(ShareSheetState.Preview.NONE, s.preview());
        assertFalse("already settled", s.previewFailed());
    }

    @Test public void aPreviewThatNeverComesTimesOut() {
        now += 3499;
        assertFalse(s.tick());
        assertEquals(ShareSheetState.Preview.LOADING, s.preview());
        now += 1;
        assertTrue(s.tick());
        assertEquals(ShareSheetState.Preview.NONE, s.preview());
        assertFalse(s.tick());
    }

    @Test public void aLatePreviewAfterTheTimeoutIsStillTaken() {
        now += 4000;
        s.tick();
        assertEquals(ShareSheetState.Preview.NONE, s.preview());
        assertTrue("it is better than the first line", s.previewArrived("A talk", null, null, -1));
        assertEquals(ShareSheetState.Preview.READY, s.preview());
    }

    @Test public void aPreviewAfterSendWasTappedIsIgnored() {
        s.destinationsLoaded(list(), "live");
        assertTrue(s.beginSend());
        assertFalse(s.previewArrived("A talk", "c", "u", 5));
        assertEquals(ShareSheetState.Preview.LOADING, s.preview());
        assertNull(s.title());
    }

    @Test public void thePreselectedOneIsChosenAndTheListIsLive() {
        assertTrue(s.destinationsLoaded(list(), "live"));
        assertEquals(ShareSheetState.Destinations.READY, s.destinationsState());
        assertEquals("share-screen-a", s.chosen().id);
        assertTrue(s.canSend());
    }

    @Test public void aCachedListSaysSo() {
        s.destinationsLoaded(list(), "cache");
        assertEquals(ShareSheetState.Destinations.OFFLINE_CACHE, s.destinationsState());
        s.destinationsLoaded(list(), "fallback");
        assertEquals(ShareSheetState.Destinations.OFFLINE_CACHE, s.destinationsState());
    }

    @Test public void anEmptyListIsTheFallbackSoTheSheetIsNeverADeadEnd() {
        s.destinationsLoaded(new ArrayList<>(), "live");
        assertEquals("share", s.chosen().id);
        assertTrue(s.canSend());
    }

    @Test public void theOwnersChoiceCanBeAnyIncludingOffAndThePhone() {
        s.destinationsLoaded(list(), "live");
        assertTrue(s.choose("share-screen-b"));
        assertEquals("share-screen-b", s.chosen().id);
        assertTrue(s.choose("phone"));
        assertEquals("phone", s.chosen().id);
        assertFalse("not in the list", s.choose("share-nowhere"));
        assertEquals("phone", s.chosen().id);
    }

    @Test public void aListThatChangesKeepsTheOwnersChoiceByIdWhileItStaysThere() {
        s.destinationsLoaded(list(), "live");
        s.choose("share-screen-b");
        List<ShareActivity.Target> later = list();
        later.set(1, t("share-screen-a", "Screen A", ShareActivity.Group.AVAILABLE, false));
        later.set(2, t("share-screen-b", "Screen B", ShareActivity.Group.AVAILABLE, true));
        later.add(0, later.remove(2));
        s.destinationsLoaded(later, "live");
        assertEquals("share-screen-b", s.chosen().id);
        assertEquals("the new row, not the old one", ShareActivity.Group.AVAILABLE, s.chosen().group);
    }

    @Test public void aChoiceThatLeavesTheListFallsBackToThePreselectedOne() {
        s.destinationsLoaded(list(), "live");
        s.choose("share-screen-b");
        List<ShareActivity.Target> later = list();
        later.remove(2);
        s.destinationsLoaded(later, "live");
        assertEquals("share-screen-a", s.chosen().id);
    }

    @Test public void untouchedChoiceFollowsTheNewPreselection() {
        s.destinationsLoaded(list(), "cache");
        List<ShareActivity.Target> later = list();
        later.set(1, t("share-screen-a", "Screen A", ShareActivity.Group.AVAILABLE, false));
        later.set(2, t("share-screen-b", "Screen B", ShareActivity.Group.AVAILABLE, true));
        s.destinationsLoaded(later, "live");
        assertEquals("share-screen-b", s.chosen().id);
    }

    @Test public void noPreselectionStartsOnTheFirst() {
        List<ShareActivity.Target> l = list();
        l.set(1, t("share-screen-a", "Screen A", ShareActivity.Group.AVAILABLE, false));
        s.destinationsLoaded(l, "live");
        assertEquals("phone", s.chosen().id);
    }

    @Test public void theListDoesNotChangeUnderASendInFlight() {
        s.destinationsLoaded(list(), "live");
        assertTrue(s.beginSend());
        List<ShareActivity.Target> later = list();
        later.remove(1);
        assertFalse(s.destinationsLoaded(later, "live"));
        assertEquals("share-screen-a", s.chosen().id);
        assertFalse("and the choice cannot move", s.choose("phone"));
    }

    @Test public void oneTapSendsOnceOnly() {
        s.destinationsLoaded(list(), "live");
        assertTrue(s.beginSend());
        assertEquals(ShareSheetState.Send.SENDING, s.send());
        assertFalse("a second tap while sending", s.beginSend());
    }

    @Test public void sendNeedsADestination() {
        assertFalse(s.beginSend());
        assertEquals(ShareSheetState.Send.IDLE, s.send());
    }

    @Test public void aSendEndsSentQueuedOrFailed() {
        s.destinationsLoaded(list(), "live");
        s.beginSend();
        assertTrue(s.sent("s0123456789ab", "screen-a"));
        assertEquals(ShareSheetState.Send.SENT, s.send());
        assertEquals("s0123456789ab", s.jobId());
        assertEquals("screen-a", s.jobTarget());
        assertFalse("a result after the end is ignored", s.queuedOffline());

        ShareSheetState q = new ShareSheetState(() -> now, 3500);
        q.destinationsLoaded(list(), "live");
        q.beginSend();
        assertTrue(q.queuedOffline());
        assertEquals(ShareSheetState.Send.QUEUED_OFFLINE, q.send());

        ShareSheetState f = new ShareSheetState(() -> now, 3500);
        f.destinationsLoaded(list(), "live");
        f.beginSend();
        assertTrue(f.failed("stale"));
        assertEquals(ShareSheetState.Send.FAILED, f.send());
        assertEquals("stale", f.failure());
    }

    @Test public void aResultNobodyAskedForIsIgnored() {
        s.destinationsLoaded(list(), "live");
        assertFalse(s.sent("s0123456789ab", "screen-a"));
        assertFalse(s.failed("stale"));
        assertEquals(ShareSheetState.Send.IDLE, s.send());
    }

    @Test public void aSentShareWithNoJobIsStillSent() {
        s.destinationsLoaded(list(), "live");
        s.beginSend();
        assertTrue(s.sent(null, "screen-a"));
        assertNull(s.jobId());
    }

    @Test public void afterAFailureTheOwnerCanChooseAgainAndTryAgain() {
        s.destinationsLoaded(list(), "live");
        s.beginSend();
        s.failed("stale");
        assertTrue(s.choose("phone"));
        assertTrue(s.beginSend());
        assertEquals(ShareSheetState.Send.SENDING, s.send());
        assertNull("the old failure is cleared", s.failure());
    }

    @Test public void afterTheEndNothingSendsAgain() {
        s.destinationsLoaded(list(), "live");
        s.beginSend();
        s.queuedOffline();
        assertFalse(s.beginSend());
        assertFalse(s.choose("phone"));
    }

    // ── review fixes ─────────────────────────────────────────────────────────────

    @Test public void aFailedSendThenAListWithoutTheChosenTargetChoosesAgain() {
        s.destinationsLoaded(list(), "live");
        assertTrue(s.choose("share-screen-b"));
        assertTrue(s.beginSend());
        assertTrue(s.failed("other"));
        List<ShareActivity.Target> fewer = new ArrayList<>();
        fewer.add(t("phone", "This phone", ShareActivity.Group.PHONE, false));
        fewer.add(t("share-screen-a", "Screen A", ShareActivity.Group.AVAILABLE, true));
        assertTrue(s.destinationsLoaded(fewer, "live"));
        assertEquals("the preselected one, not a ghost", "share-screen-a", s.chosen().id);
        assertTrue(s.canSend());
    }

    @Test public void aSheetAsksForOnePreviewOnly() {
        assertTrue(s.previewAsk());
        assertFalse(s.previewAsk());
        assertFalse(s.previewAsk());
    }

    @Test public void aDestinationsTimeoutIsTheFallbackListNotAnError() {
        assertTrue(s.destinationsTimedOut());
        assertEquals(ShareSheetState.Destinations.OFFLINE_CACHE, s.destinationsState());
        assertEquals("phone", s.targets().get(0).id);
        assertEquals("share", s.chosen().id);
        assertTrue(s.canSend());
        assertFalse("only while still loading", s.destinationsTimedOut());
    }

    @Test public void aTimeoutAfterTheListArrivedChangesNothing() {
        s.destinationsLoaded(list(), "live");
        assertFalse(s.destinationsTimedOut());
        assertEquals(ShareSheetState.Destinations.READY, s.destinationsState());
        assertEquals("share-screen-a", s.chosen().id);
    }

    @Test public void anEmptyListIsTheSameAsATimeout() {
        assertTrue(s.destinationsLoaded(new ArrayList<ShareActivity.Target>(), "live"));
        assertEquals("share", s.chosen().id);
        assertEquals(ShareSheetState.Destinations.OFFLINE_CACHE, s.destinationsState());
        assertTrue(ShareActivity.fallbackList().size() >= 2);
    }

    @Test public void aSheetRecreatedDuringASendShowsSendingAndTakesNoSecondTap() {
        assertTrue(s.resumeSending());
        assertEquals(ShareSheetState.Send.SENDING, s.send());
        assertFalse(s.canSend());
        assertFalse(s.beginSend());
        assertFalse("not twice", s.resumeSending());
    }

    @Test public void aSendInFlightIgnoresAChoiceAndAList() {
        s.destinationsLoaded(list(), "live");
        s.beginSend();
        assertFalse(s.choose("phone"));
        assertFalse(s.destinationsLoaded(list(), "live"));
    }

    @Test public void aNonCastablePreviewRoutesToTheJournalWithNoScreenChosen() {
        assertEquals(ShareDecision.Route.UNDECIDED, s.route("https://example.com/a"));
        s.previewRoute(false, "journal", "Journal");
        s.previewFailed();
        assertEquals(ShareDecision.Route.JOURNAL, s.route("https://example.com/a"));
        assertTrue("it can be saved before any screen list arrives", s.canSend());
        assertEquals("share-journal", s.journal().id);
        assertEquals("Journal", s.journalLabel());
    }

    @Test public void aCastablePreviewKeepsTheScreens() {
        s.previewRoute(true, null, null);
        assertEquals(ShareDecision.Route.SCREENS, s.route("https://youtu.be/dQw4w9WgXcQ"));
        assertFalse("no screen chosen yet", s.canSend());
    }

    @Test public void aFailedPreviewDecidesFromTheText() {
        s.previewFailed();
        assertEquals(ShareDecision.Route.JOURNAL, s.route("remember this"));
        assertEquals(ShareDecision.Route.SCREENS, s.route("https://youtu.be/dQw4w9WgXcQ"));
    }

    @Test public void aNonCastableShareWithNoDestinationHasNowhereToBeSaved() {
        s.previewRoute(false, null, null);
        s.previewFailed();
        assertFalse(s.journalConfigured());
        assertFalse(s.canSend());
    }

    @Test public void aVideoInAPlaylistPlaysTheWholePlaylistUnlessSwitched() {
        s.previewPlaylist(false, "Piano lessons", 24, false, null);
        String shared = "https://youtu.be/abc123DEF45?list=PLxyz&index=3";
        assertEquals(PlaylistCard.Scope.WHOLE, s.scope());
        assertEquals("From Piano lessons \u00b7 24 videos", s.playlistLine());
        assertEquals("the link goes as shared", shared, s.bodyToSend(shared));
        assertTrue(s.chooseScope(PlaylistCard.Scope.JUST_THIS));
        assertEquals("https://youtu.be/abc123DEF45", s.bodyToSend(shared));
        assertFalse("choosing the same again changes nothing", s.chooseScope(PlaylistCard.Scope.JUST_THIS));
    }

    @Test public void aPlaylistLinkHasNoSwitchAndSendsAsShared() {
        s.previewPlaylist(true, "Piano lessons", 50, true, "Playing the first 50");
        assertEquals("Playlist \u00b7 50 videos\nPlaying the first 50", s.playlistLine());
        String shared = "https://www.youtube.com/playlist?list=PLxyz";
        s.chooseScope(PlaylistCard.Scope.JUST_THIS);
        assertEquals(shared, s.bodyToSend(shared));
    }

    @Test public void theChoiceIsLockedOnceSent() {
        s.previewPlaylist(false, "P", 3, false, null);
        s.destinationsLoaded(list(), "live");
        s.beginSend();
        assertFalse(s.chooseScope(PlaylistCard.Scope.JUST_THIS));
    }

    @Test public void aPlaylistThePhoneCannotGetIsSaidPlainly() {
        s.previewPlaylistFailed(null);
        assertEquals("This playlist can\u2019t be played here", s.playlistLine());
        ShareSheetState other = new ShareSheetState(() -> now, 3500);
        other.previewPlaylistFailed("This playlist is private");
        assertEquals("This playlist is private", other.playlistLine());
    }
}
