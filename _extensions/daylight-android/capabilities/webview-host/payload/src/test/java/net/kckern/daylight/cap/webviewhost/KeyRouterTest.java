package net.kckern.daylight.cap.webviewhost;

import static org.junit.Assert.*;

import net.kckern.daylight.cap.webviewhost.KeyRouter.Decision;
import net.kckern.daylight.cap.webviewhost.KeyRouter.Kind;

import org.junit.Test;

import java.util.Collections;
import java.util.Set;

public class KeyRouterTest {
    private static final Set<String> NONE = Collections.emptySet();

    @Test public void backInPageModeBecomesOneEventOnRelease() {
        assertEquals(Kind.CONSUME, KeyRouter.route(KeyRouter.BACK, true, "page", NONE).kind);
        assertEquals(Kind.BACK_EVENT, KeyRouter.route(KeyRouter.BACK, false, "page", NONE).kind);
    }

    @Test public void backInReloadModeReloadsOnRelease() {
        assertEquals(Kind.CONSUME, KeyRouter.route(KeyRouter.BACK, true, "reload", NONE).kind);
        assertEquals(Kind.RELOAD, KeyRouter.route(KeyRouter.BACK, false, "reload", NONE).kind);
    }

    @Test public void backInHistoryModeStepsBackThroughThePageHistoryOnRelease() {
        assertEquals(KeyRouter.Kind.CONSUME, KeyRouter.route(KeyRouter.BACK, true, "history", NONE).kind);
        assertEquals(KeyRouter.Kind.HISTORY, KeyRouter.route(KeyRouter.BACK, false, "history", NONE).kind);
        assertTrue(KeyRouter.validBackMode("history"));
    }

    @Test public void backInIgnoreModeIsSwallowed() {
        assertEquals(Kind.CONSUME, KeyRouter.route(KeyRouter.BACK, true, "ignore", NONE).kind);
        assertEquals(Kind.CONSUME, KeyRouter.route(KeyRouter.BACK, false, "ignore", NONE).kind);
    }

    @Test public void anUnknownBackModeBehavesAsPage() {
        assertEquals(Kind.BACK_EVENT, KeyRouter.route(KeyRouter.BACK, false, "sideways", NONE).kind);
        assertFalse(KeyRouter.validBackMode("sideways"));
        assertTrue(KeyRouter.validBackMode("reload"));
    }

    @Test public void interceptedKeysBecomePageEventsWithNameAndAction() {
        Set<String> keys = KeyRouter.parseIntercept(" VolumeUp, VolumeDown ,");
        Decision down = KeyRouter.route(KeyRouter.VOLUME_DOWN, true, "page", keys);
        assertEquals(Kind.PAGE_KEY, down.kind);
        assertEquals("VolumeDown", down.code);
        assertEquals("down", down.action);
        assertEquals("up", KeyRouter.route(KeyRouter.VOLUME_UP, false, "page", keys).action);
    }

    @Test public void everythingElseGoesToTheWebView() {
        assertEquals(Kind.PASS, KeyRouter.route(KeyRouter.VOLUME_UP, true, "page", NONE).kind);
        assertEquals(Kind.PASS, KeyRouter.route(23 /* DPAD_CENTER */, true, "page", NONE).kind);
        assertEquals(Kind.PASS, KeyRouter.route(96 /* BUTTON_A */, true, "page", KeyRouter.parseIntercept("VolumeUp")).kind);
    }

    @Test public void keysHaveStableNames() {
        assertEquals("Back", KeyRouter.name(4));
        assertEquals("VolumeMute", KeyRouter.name(164));
        assertEquals("MediaPlayPause", KeyRouter.name(85));
        assertEquals("Key999", KeyRouter.name(999));
    }
    private static final int REWIND = 89;

    @Test public void aKeyActionActsOnceOnItsFirstPressAndSwallowsTheRest() {
        java.util.Map<String, String> actions = KeyRouter.parseKeyActions("MediaRewind=start");
        Decision first = KeyRouter.route(REWIND, true, 0, "page", NONE, actions);
        assertEquals(Kind.KEY_ACTION, first.kind);
        assertEquals("MediaRewind", first.code);
        assertEquals("start", first.action);
        assertEquals("a held key's repeats do nothing more", Kind.CONSUME, KeyRouter.route(REWIND, true, 3, "page", NONE, actions).kind);
        assertEquals("the release is kept from the page", Kind.CONSUME, KeyRouter.route(REWIND, false, 0, "page", NONE, actions).kind);
    }

    @Test public void aKeyActionWinsOverInterceptKeysAndLeavesOtherKeysAlone() {
        java.util.Map<String, String> actions = KeyRouter.parseKeyActions("MediaRewind=start");
        Set<String> intercept = KeyRouter.parseIntercept("MediaRewind,MediaFastForward");
        assertEquals(Kind.KEY_ACTION, KeyRouter.route(REWIND, true, 0, "page", intercept, actions).kind);
        assertEquals(Kind.PAGE_KEY, KeyRouter.route(90, true, 0, "page", intercept, actions).kind);
        assertEquals(Kind.PASS, KeyRouter.route(85, true, 0, "page", NONE, actions).kind);
        assertEquals("Back is still webview.backButton's", Kind.BACK_EVENT, KeyRouter.route(KeyRouter.BACK, false, 0, "page", NONE, actions).kind);
    }

    @Test public void withoutKeyActionsRewindGoesToTheWebView() {
        assertEquals(Kind.PASS, KeyRouter.route(REWIND, true, "page", NONE).kind);
        assertEquals(Kind.PASS, KeyRouter.route(REWIND, true, 0, "page", NONE, KeyRouter.parseKeyActions("")).kind);
    }

    @Test public void keyActionsParseNamesAndKeyCodes() {
        java.util.Map<String, String> actions = KeyRouter.parseKeyActions(" MediaRewind = start , Key175=start,");
        assertEquals(2, actions.size());
        assertEquals("start", actions.get("Key175"));
        assertEquals("a key code with a name is stored under its name",
                java.util.Collections.singletonMap("MediaRewind", "start"), KeyRouter.parseKeyActions("Key89=start"));
        assertEquals(Kind.KEY_ACTION, KeyRouter.route(REWIND, true, 0, "page", NONE, KeyRouter.parseKeyActions("Key89=start")).kind);
        assertNull(KeyRouter.keyActionsProblem(""));
        assertNull(KeyRouter.keyActionsProblem("MediaRewind=start"));
    }

    @Test public void keyActionsRefuseWhatTheyDoNotKnow() {
        assertNotNull("no action", KeyRouter.keyActionsProblem("MediaRewind"));
        assertNotNull("unknown action", KeyRouter.keyActionsProblem("MediaRewind=reboot"));
        assertNotNull("unknown key", KeyRouter.keyActionsProblem("Rewind=start"));
        assertNotNull("Back is webview.backButton's", KeyRouter.keyActionsProblem("Back=start"));
        assertNotNull("Back by its key code too", KeyRouter.keyActionsProblem("Key4=start"));
        assertTrue("a list that does not parse does nothing", KeyRouter.parseKeyActionsOrEmpty("Rewind=start").isEmpty());
    }
}
