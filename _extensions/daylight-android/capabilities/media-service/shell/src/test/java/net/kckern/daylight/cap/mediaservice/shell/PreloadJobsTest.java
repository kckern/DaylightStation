package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;

import org.junit.Test;

import java.util.Arrays;
import java.util.Collections;

public class PreloadJobsTest {
    private static PreloadJobs<String> jobs() { return new PreloadJobs<>(s -> s); }

    @Test public void jobsRunOneAtATimeNearestFirst() {
        PreloadJobs<String> j = jobs();
        j.replace(Arrays.asList("a", "b", "c"));
        PreloadJobs.Job<String> first = j.take();
        assertEquals("a", first.id);
        assertNull("one at a time", j.take());
        j.done(first);
        assertEquals("b", j.take().id);
    }

    @Test public void aNewWindowCancelsWhatFellOutAndKeepsWhatIsStillWanted() {
        PreloadJobs<String> j = jobs();
        j.replace(Arrays.asList("a", "b", "c"));
        PreloadJobs.Job<String> running = j.take();
        // Next: the window moves on by one; "a" is now playing (out of the window), "d" comes in.
        assertEquals(Arrays.asList("a"), j.replace(Arrays.asList("b", "c", "d")));
        assertTrue(running.cancelled());
        j.done(running);
        assertEquals(Arrays.asList("b", "c", "d"), j.waitingIds());
    }

    @Test public void aRunningJobStillWantedIsNotRestarted() {
        PreloadJobs<String> j = jobs();
        j.replace(Arrays.asList("a", "b"));
        PreloadJobs.Job<String> running = j.take();
        assertTrue(j.replace(Arrays.asList("b", "a")).isEmpty());
        assertFalse(running.cancelled());
        assertEquals(Arrays.asList("b"), j.waitingIds());
    }

    @Test public void aReshuffleReordersAndDropsWaitingJobs() {
        PreloadJobs<String> j = jobs();
        j.replace(Arrays.asList("a", "b", "c", "d"));
        assertEquals(Arrays.asList("b", "d"), j.replace(Arrays.asList("c", "x", "a")));
        assertEquals(Arrays.asList("c", "x", "a"), j.waitingIds());
    }

    @Test public void clearCancelsEverything() {
        PreloadJobs<String> j = jobs();
        j.replace(Arrays.asList("a", "b"));
        PreloadJobs.Job<String> running = j.take();
        j.clear();
        assertTrue(running.cancelled());
        assertEquals(0, j.waiting());
        j.done(running);
        assertFalse(j.busy());
        assertNull(j.take());
    }

    @Test public void duplicatesAreQueuedOnce() {
        PreloadJobs<String> j = jobs();
        j.replace(Arrays.asList("a", "a", "b"));
        assertEquals(Arrays.asList("a", "b"), j.waitingIds());
        assertTrue(j.replace(Collections.singletonList("a")).contains("b"));
    }
}
