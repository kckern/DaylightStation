package net.kckern.daylight.cap.webviewhost;

import java.util.Arrays;
import java.util.Collection;
import java.util.function.LongSupplier;

/**
 * What a Home press does to the kiosk (webview.homeButton). Pure Java: the intent's
 * action and categories are passed in as strings, so no Android class is needed.
 *
 * Once lockdown has made the kiosk the HOME app, a Home press relaunches the kiosk
 * Activity through the HOME alias, and the running Activity gets the intent in
 * onNewIntent. Only an ACTION_MAIN intent with CATEGORY_HOME is a Home press. A
 * relaunch for any other reason (a recall, a link, a load, the shell's own start)
 * carries the kiosk's explicit intent, which has no HOME category, and changes nothing.
 *
 * decide() runs on the main thread; syntheticAhead() may come from lockdown's watcher
 * thread, so the one field the two share is volatile.
 */
final class HomePress {
    static final String ACTION_MAIN = "android.intent.action.MAIN";
    static final String CATEGORY_HOME = "android.intent.category.HOME";

    /** What webview.homeButton may be. The setting is declared with this list, so no other value is stored. */
    static final String[] MODES = { "reload", "page", "ignore" };
    /** Every device that does not say otherwise: a Home press changes nothing, as before the setting existed. */
    static final String DEFAULT_MODE = "ignore";
    /** Presses closer together than this count as one. */
    static final long DEBOUNCE_MS = 2000;
    /** How long after lockdown says it is about to press Home itself that a HOME intent is taken to be that one. */
    static final long SYNTHETIC_WINDOW_MS = 3000;

    enum Kind {
        /** Not a Home press: leave the page alone. */
        NOT_HOME,
        /** A Home press, and webview.homeButton says to do nothing. */
        IGNORE,
        /** Load the start URL. */
        RELOAD,
        /** Give the page a daylight:home event. */
        PAGE,
        /** A second press inside DEBOUNCE_MS of the one acted on. */
        DEBOUNCED,
        /** The HOME intent lockdown's recall sent itself, not a person's press. */
        RECALL
    }

    private final LongSupplier clock;
    /** When the last press that was acted on arrived; 0 before the first. */
    private long lastActedAt;
    private boolean acted;
    /** Until when a HOME intent is the recall's own (0: none expected). */
    private volatile long syntheticUntil;

    HomePress(LongSupplier clock) { this.clock = clock; }

    static boolean validMode(String mode) { return Arrays.asList(MODES).contains(mode); }

    static boolean isHomeIntent(String action, Collection<String> categories) {
        return ACTION_MAIN.equals(action) && categories != null && categories.contains(CATEGORY_HOME);
    }

    /** Lockdown is about to send a HOME of its own to bring the kiosk back. */
    void syntheticAhead() { syntheticUntil = clock.getAsLong() + SYNTHETIC_WINDOW_MS; }

    /** The announced Home was not sent after all. */
    void syntheticCancelled() { syntheticUntil = 0; }

    /** Decide what one intent delivered to the running kiosk Activity does. */
    Kind decide(String action, Collection<String> categories, String mode) {
        if (!isHomeIntent(action, categories)) return Kind.NOT_HOME;
        long now = clock.getAsLong();
        if (syntheticUntil != 0 && now <= syntheticUntil) {
            syntheticUntil = 0;
            return Kind.RECALL;
        }
        String m = validMode(mode) ? mode : DEFAULT_MODE;
        if ("ignore".equals(m)) return Kind.IGNORE;
        if (acted && now - lastActedAt < DEBOUNCE_MS) return Kind.DEBOUNCED;
        acted = true;
        lastActedAt = now;
        return "page".equals(m) ? Kind.PAGE : Kind.RELOAD;
    }
}
