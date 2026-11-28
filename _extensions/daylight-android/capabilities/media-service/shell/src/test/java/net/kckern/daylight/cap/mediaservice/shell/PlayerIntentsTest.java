package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;

import org.junit.Test;

/** Each control's tolerance, cue and words (the spec's table). */
public class PlayerIntentsTest {
    private long now = 100_000;

    @Test public void seekArrivesWithinThreeSecondsAndSaysWhereItWentOrDidNot() {
        Intent<Long> seek = PlayerIntents.seek(() -> now);
        seek.ask(536_000L);
        now += 1_000;
        assertEquals("Seeking to 8:56…", seek.line("Office"));
        seek.report(533_500L, now, false, false, "");
        assertFalse("3 s each way", seek.isOpen());
        seek.ask(536_000L);
        now += 1_000;
        seek.report(532_900L, now, false, false, "");
        assertTrue(seek.isOpen());
        now += 15_000;
        seek.report(10_000L, now, false, false, "");
        assertEquals("Office didn’t move to 8:56", seek.line("Office"));
    }

    @Test public void playPauseArrivesWhenTheStateIsEqual() {
        Intent<Boolean> play = PlayerIntents.playPause(() -> now);
        play.ask(true);
        now += 500;
        assertEquals("Starting…", play.line("Office"));
        play.report(false, now, false, false, "");
        assertTrue(play.isOpen());
        play.report(true, now + 1, false, false, "");
        assertFalse(play.isOpen());
        play.ask(false);
        now += 500;
        assertEquals("Pausing…", play.line("Office"));
        now += 15_000;
        play.report(true, now, false, false, "");
        assertEquals("Office is still playing", play.line("Office"));
        play.ask(true);
        now += 15_000;
        play.report(false, now, false, false, "");
        assertEquals("Office is still paused", play.line("Office"));
    }

    @Test public void nextAndPreviousArriveWhenTheCurrentItemIsTheOneAsked() {
        Intent<String> item = PlayerIntents.item(() -> now);
        item.ask("q2|Second Episode");
        now += 500;
        assertEquals("Starting Second Episode…", item.line("Office"));
        item.report("q1|First Episode", now, false, false, "");
        assertTrue(item.isOpen());
        item.report("q2|Second Episode", now + 1, false, false, "");
        assertFalse(item.isOpen());
        item.ask("q3|Third");
        now += 15_000;
        item.report("q2|Second Episode", now, false, false, "");
        assertEquals("Office stayed on Second Episode", item.line("Office"));
    }

    @Test public void volumeArrivesWithinTwo() {
        Intent<Integer> v = PlayerIntents.volume(() -> now);
        v.ask(40);
        v.report(42, now + 5, false, false, "");
        assertFalse(v.isOpen());
        v.ask(40);
        v.report(43, now + 10, false, false, "");
        assertTrue(v.isOpen());
        now += 15_000;
        v.report(43, now, false, false, "");
        assertEquals("Office’s volume didn’t change", v.line("Office"));
    }

    @Test public void speedArrivesWhenEqualAndSaysSo() {
        Intent<Float> s = PlayerIntents.speed(() -> now);
        s.ask(1.5f);
        s.report(1.25f, now + 5, false, false, "");
        assertTrue(s.isOpen());
        s.report(1.5f, now + 10, false, false, "");
        assertFalse(s.isOpen());
        s.ask(2f);
        now += 15_000;
        s.report(1f, now, false, false, "");
        assertEquals("Office didn’t change speed", s.line("Office"));
    }

    @Test public void aTargetSwitchShowsConnectingAndSaysWhoDidNotAnswer() {
        Intent<String> t = PlayerIntents.target(() -> now);
        t.ask("office");
        now += 500;
        assertEquals("office · Connecting…", t.line("office"));
        now += 15_000;
        t.report("phone", now, false, false, "");
        assertEquals("office didn’t answer", t.line("office"));
    }

    @Test public void aQueueEditArrivesWhenTheSnapshotHasItsRevision() {
        Intent<Integer> q = PlayerIntents.queueRevision(() -> now);
        q.ask(7);
        q.report(6, now + 5, false, false, "");
        assertTrue(q.isOpen());
        q.report(8, now + 10, false, false, "");
        assertFalse("a later revision has it too", q.isOpen());
        q.ask(9);
        now += 15_000;
        q.report(8, now, false, false, "");
        assertEquals("Office didn’t take that change", q.line("Office"));
    }

    @Test public void aShareToAScreenIsLandedWhenReadyAndMoving() {
        Intent<Boolean> share = PlayerIntents.shareLanding(() -> now, () -> "Getting the video · 40%");
        share.ask(true);
        now += 500;
        assertEquals("Getting the video · 40%", share.line("Office"));
        share.report(false, now, true, false, "");
        assertTrue(share.isOpen());
        share.report(true, now + 1, false, false, "");
        assertFalse(share.isOpen());
    }
}
