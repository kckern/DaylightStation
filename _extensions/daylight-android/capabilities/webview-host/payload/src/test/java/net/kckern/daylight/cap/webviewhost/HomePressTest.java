package net.kckern.daylight.cap.webviewhost;

import static org.junit.Assert.*;

import net.kckern.daylight.core.CoreRuntime;
import net.kckern.daylight.core.testing.FakeContext;
import net.kckern.daylight.core.testing.FakeShell;
import net.kckern.daylight.core.testing.TestCore;

import org.json.JSONObject;
import org.junit.After;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import java.util.Arrays;
import java.util.Collection;
import java.util.Collections;
import java.util.concurrent.atomic.AtomicLong;

/**
 * webview.homeButton. A JVM Intent is a stub, so the intent's action and categories are
 * handed in as KioskSession.onHostNewIntent reads them off the real one.
 */
public class HomePressTest {
    @Rule public TemporaryFolder tmp = new TemporaryFolder();

    private static final Collection<String> HOME = Arrays.asList(HomePress.CATEGORY_HOME);
    private static final Collection<String> LAUNCHER = Arrays.asList("android.intent.category.LAUNCHER");

    private final AtomicLong now = new AtomicLong(1_000_000L);
    private CoreRuntime core;
    private FakeShell shell;
    private KioskSession session;
    private int reloads, pageEvents;

    @Before public void setUp() throws Exception {
        java.io.File dir = tmp.newFolder();
        core = TestCore.createWithContext(dir, new FakeContext(dir));
        shell = (FakeShell) core.shell();
        core.add(new WebViewHostCapability());
        core.prepare(new JSONObject());
        core.settings().set("webview.startUrl", "https://example.test/start");
        session = new KioskSession(core, now::get);
        session.homeActions = new KioskSession.HomeActions() {
            @Override public boolean reloadStart() { reloads++; return true; }
            @Override public void pageEvent() { pageEvents++; }
        };
    }

    @After public void tearDown() { TestCore.releaseMainThread(); }

    private HomePress.Kind press() { return session.homeIntent(HomePress.ACTION_MAIN, HOME, false); }

    private boolean noted(String text) {
        for (String n : shell.notes) if (n.contains(text)) return true;
        return false;
    }

    @Test public void aHomeIntentReloadsTheStartPage() {
        core.settings().set("webview.homeButton", "reload");
        assertEquals(HomePress.Kind.RELOAD, press());
        assertEquals(1, reloads);
        assertEquals(0, pageEvents);
        assertTrue("the press is logged", noted("home pressed: reload"));
    }

    @Test public void anIntentWithoutTheHomeCategoryLeavesThePageAlone() {
        core.settings().set("webview.homeButton", "reload");
        // The shell's own start and a recall carry the kiosk's explicit intent: no action, no category.
        assertEquals(HomePress.Kind.NOT_HOME, session.homeIntent(null, null, false));
        // A launcher start, or a deep link.
        assertEquals(HomePress.Kind.NOT_HOME, session.homeIntent(HomePress.ACTION_MAIN, LAUNCHER, false));
        assertEquals(HomePress.Kind.NOT_HOME, session.homeIntent("android.intent.action.VIEW", Collections.emptySet(), false));
        // HOME without MAIN is not what the launcher alias is started with.
        assertEquals(HomePress.Kind.NOT_HOME, session.homeIntent("android.intent.action.VIEW", HOME, false));
        assertEquals(0, reloads);
        assertFalse("nothing is logged for an intent that is not a press", noted("home pressed"));
    }

    @Test public void pressesWithinTwoSecondsReloadOnce() {
        core.settings().set("webview.homeButton", "reload");
        assertEquals(HomePress.Kind.RELOAD, press());
        now.addAndGet(500);
        assertEquals(HomePress.Kind.DEBOUNCED, press());
        now.addAndGet(1400);
        assertEquals("1.9 s after the press that reloaded", HomePress.Kind.DEBOUNCED, press());
        assertEquals(1, reloads);
        now.addAndGet(100);
        assertEquals("2 s after the press that reloaded", HomePress.Kind.RELOAD, press());
        assertEquals(2, reloads);
        assertTrue(noted("home pressed: debounced"));
    }

    @Test public void pageModeGivesThePageTheEventAndDoesNotReload() {
        core.settings().set("webview.homeButton", "page");
        assertEquals(HomePress.Kind.PAGE, press());
        assertEquals(1, pageEvents);
        assertEquals(0, reloads);
        now.addAndGet(300);
        assertEquals("debounced like a reload", HomePress.Kind.DEBOUNCED, press());
        assertEquals(1, pageEvents);
    }

    @Test public void ignoreModeDoesNothing() {
        core.settings().set("webview.homeButton", "ignore");
        assertEquals(HomePress.Kind.IGNORE, press());
        now.addAndGet(5000);
        assertEquals(HomePress.Kind.IGNORE, press());
        assertEquals(0, reloads);
        assertEquals(0, pageEvents);
        assertTrue("an ignored press is still logged", noted("home pressed: ignore"));
    }

    @Test public void theDeclaredDefaultIsIgnore() {
        assertEquals(HomePress.Kind.IGNORE, press());
        assertEquals(0, reloads);
    }

    @Test public void theRecallsOwnHomeDoesNotReload() {
        core.settings().set("webview.homeButton", "reload");
        session.syntheticHomeAhead();
        now.addAndGet(800);
        assertEquals(HomePress.Kind.RECALL, press());
        assertEquals(0, reloads);
        now.addAndGet(100);
        assertEquals("only the one HOME that followed is the recall's", HomePress.Kind.RELOAD, press());
        assertEquals(1, reloads);
    }

    @Test public void aRecallHomeThatWasNotSentSwallowsNoPress() {
        core.settings().set("webview.homeButton", "reload");
        session.syntheticHomeAhead();
        session.syntheticHomeCancelled();
        now.addAndGet(500);
        assertEquals("a person's press inside the window is still a press", HomePress.Kind.RELOAD, press());
        assertEquals(1, reloads);
    }

    @Test public void aRecallHomeThatNeverCameExpires() {
        core.settings().set("webview.homeButton", "reload");
        session.syntheticHomeAhead();
        now.addAndGet(HomePress.SYNTHETIC_WINDOW_MS + 1);
        assertEquals(HomePress.Kind.RELOAD, press());
    }

    @Test public void aLinkOpenedByTheSameIntentStands() {
        core.settings().set("webview.homeButton", "reload");
        session.homeIntent(HomePress.ACTION_MAIN, HOME, true);
        assertEquals(0, reloads);
        assertTrue(noted("home pressed: link"));
    }

    @Test public void theSettingRefusesAModeItDoesNotKnow() {
        try {
            core.settings().set("webview.homeButton", "history");
            fail("history is a Back mode only");
        } catch (RuntimeException expected) { }
        assertEquals("ignore", core.settings().get("webview.homeButton"));
    }
}
