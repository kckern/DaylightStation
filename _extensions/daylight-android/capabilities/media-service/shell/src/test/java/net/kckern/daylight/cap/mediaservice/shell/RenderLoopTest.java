package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;

import java.util.ArrayDeque;
import java.util.Deque;

import org.junit.Test;

/** The render cycle that killed the owner's phone with a StackOverflowError (render -> tickPosition -> render ...). */
public class RenderLoopTest {
    private final Deque<Runnable> frame = new ArrayDeque<>();
    private final Deque<Long> delays = new ArrayDeque<>();
    private final Deque<Runnable> later = new ArrayDeque<>();
    private int renders;
    private int depth, maxDepth;

    private final RenderLoop.Poster poster = new RenderLoop.Poster() {
        @Override public void post(Runnable r) { frame.add(r); }
        // A delayed post waits for its time: it is not part of this frame.
        @Override public void postDelayed(Runnable r, long ms) { later.add(r); delays.add(ms); }
    };

    private void drain(int max) {
        int n = 0;
        while (!frame.isEmpty() && n++ < max) frame.poll().run();
    }

    @Test public void aRenderThatAsksForARenderDoesNotRecurseItPostsOne() {
        RenderLoop[] loop = new RenderLoop[1];
        loop[0] = new RenderLoop(poster, () -> {
            renders++;
            depth++;
            maxDepth = Math.max(maxDepth, depth);
            if (renders < 3) loop[0].render();   // tickPosition() -> render() from inside render()
            depth--;
        });
        loop[0].render();
        assertEquals("the first render ran once and did not recurse", 1, renders);
        assertEquals(1, maxDepth);
        assertEquals("one render is posted, however many were asked", 1, frame.size());
        drain(10);
        assertEquals(3, renders);
    }

    @Test public void manyAsksWhileRenderingCoalesceIntoOnePost() {
        RenderLoop[] loop = new RenderLoop[1];
        loop[0] = new RenderLoop(poster, () -> {
            renders++;
            if (renders == 1) for (int i = 0; i < 50; i++) loop[0].render();
        });
        loop[0].render();
        assertEquals(1, frame.size());
        drain(10);
        assertEquals(2, renders);
    }

    @Test public void aCycleThatNeverEndsIsBoundedPerFrameAndSlowsDown() {
        RenderLoop[] loop = new RenderLoop[1];
        loop[0] = new RenderLoop(poster, () -> { renders++; loop[0].render(); });
        loop[0].render();
        drain(1000);
        assertTrue("it does not spin: " + renders, renders <= 1 + RenderLoop.MAX_CHAIN + 1);
        assertFalse("the tail is a slow tick, not another immediate post", later.isEmpty());
        assertEquals(RenderLoop.SLOW_MS, (long) delays.peekLast());
    }

    @Test public void aRenderOutsideARenderRunsAtOnce() {
        RenderLoop loop = new RenderLoop(poster, () -> renders++);
        loop.render();
        loop.render();
        assertEquals(2, renders);
        assertTrue(frame.isEmpty());
    }

    @Test public void aThrowingRenderDoesNotWedgeTheGuard() {
        int[] n = { 0 };
        RenderLoop loop = new RenderLoop(poster, () -> { if (n[0]++ == 0) throw new IllegalStateException("boom"); renders++; });
        try { loop.render(); fail(); } catch (IllegalStateException expected) { }
        loop.render();
        assertEquals(1, renders);
    }

    @Test public void postRenderIsCoalescedAndNeverRunsInline() {
        RenderLoop loop = new RenderLoop(poster, () -> renders++);
        loop.postRender();
        loop.postRender();
        loop.postRender();
        assertEquals(0, renders);
        assertEquals(1, frame.size());
        drain(5);
        assertEquals(1, renders);
    }
}
