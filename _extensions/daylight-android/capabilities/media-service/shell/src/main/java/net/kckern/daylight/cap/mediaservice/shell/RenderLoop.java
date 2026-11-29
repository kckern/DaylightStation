package net.kckern.daylight.cap.mediaservice.shell;

/**
 * The guard round Now playing's render. render() -> tickPosition() -> render() was a cycle: a share that had
 * started but could not land yet (its landing intent still open) made each call ask for the next, until the
 * stack overflowed and the app died. Rules: a render asked for from inside a render does not run, it is posted
 * (one post however many were asked); {@link #postRender()} never runs inline; a chain of self-triggered renders
 * is bounded (after {@link #MAX_CHAIN} in a row the next one waits {@link #SLOW_MS}). Main thread only. Pure.
 */
final class RenderLoop {
    interface Poster {
        void post(Runnable r);
        void postDelayed(Runnable r, long ms);
    }

    static final int MAX_CHAIN = 3;
    static final long SLOW_MS = 200;

    private final Poster poster;
    private final Runnable body;
    private boolean rendering, posted;
    private int chain;
    private final Runnable posting = this::runPosted;

    RenderLoop(Poster poster, Runnable body) {
        this.poster = poster;
        this.body = body;
    }

    /** Renders now, unless a render is already running: then one is posted instead. */
    void render() {
        if (rendering) { schedule(); return; }
        rendering = true;
        try {
            body.run();
        } finally {
            rendering = false;
        }
    }

    /** Asks for a render on the next frame; any number of asks before it runs are one. */
    void postRender() { schedule(); }

    private void schedule() {
        if (posted) return;
        posted = true;
        if (chain >= MAX_CHAIN) poster.postDelayed(posting, SLOW_MS);
        else poster.post(posting);
    }

    private void runPosted() {
        posted = false;
        chain++;
        boolean before = posted;
        render();
        // A render that asked for another was a chain link; one that did not ends the chain.
        if (!posted && !before) chain = 0;
    }
}
