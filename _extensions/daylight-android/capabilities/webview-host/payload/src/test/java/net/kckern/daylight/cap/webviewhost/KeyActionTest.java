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

import java.util.concurrent.atomic.AtomicLong;

/**
 * webview.keyActions. A JVM KeyEvent is a stub, so the routing is in KeyRouterTest and
 * this covers what KioskSession does with a KEY_ACTION decision and the setting itself.
 */
public class KeyActionTest {
    @Rule public TemporaryFolder tmp = new TemporaryFolder();

    private CoreRuntime core;
    private FakeShell shell;
    private KioskSession session;
    private int reloads;
    private boolean hasWindow = true;
    private final AtomicLong now = new AtomicLong(1_000_000L);

    @Before public void setUp() throws Exception {
        java.io.File dir = tmp.newFolder();
        core = TestCore.createWithContext(dir, new FakeContext(dir));
        shell = (FakeShell) core.shell();
        core.add(new WebViewHostCapability());
        core.prepare(new JSONObject());
        core.settings().set("webview.startUrl", "https://example.test/start");
        session = new KioskSession(core, now::get);
        session.homeActions = new KioskSession.HomeActions() {
            @Override public boolean reloadStart() { if (hasWindow) reloads++; return hasWindow; }
            @Override public void pageEvent() { fail("a key action never sends daylight:home"); }
        };
    }

    @After public void tearDown() { TestCore.releaseMainThread(); }

    private boolean noted(String text) {
        for (String n : shell.notes) if (n.contains(text)) return true;
        return false;
    }

    @Test public void startLoadsTheStartPage() {
        assertEquals("start", session.keyAction("MediaRewind", "start"));
        assertEquals(1, reloads);
        assertTrue(noted("key MediaRewind: start"));
    }

    @Test public void keyDownsWithinTwoSecondsActOnce() {
        // The Shield's remote sends two MediaRewind keydowns about 180 ms apart per press
        // (ops:docs/_wip/bugs/2026-06-19-artmode-mediarewind-double-fire.md).
        assertEquals("start", session.keyAction("MediaRewind", "start"));
        now.addAndGet(180);
        assertEquals("debounced", session.keyAction("MediaRewind", "start"));
        now.addAndGet(1700);
        assertEquals("1.88 s after the one that acted", "debounced", session.keyAction("MediaRewind", "start"));
        assertEquals(1, reloads);
        now.addAndGet(120);
        assertEquals("2 s after the one that acted", "start", session.keyAction("MediaRewind", "start"));
        assertEquals(2, reloads);
        assertTrue(noted("key MediaRewind: debounced"));
    }

    @Test public void eachKeyHasItsOwnDebounce() {
        assertEquals("start", session.keyAction("MediaRewind", "start"));
        now.addAndGet(100);
        assertEquals("start", session.keyAction("MediaFastForward", "start"));
        assertEquals(2, reloads);
    }

    @Test public void withoutAWindowNothingIsLoaded() {
        hasWindow = false;
        assertEquals("no-window", session.keyAction("MediaRewind", "start"));
        assertEquals(0, reloads);
    }

    @Test public void theSettingIsEmptyByDefaultAndTakesAValidList() {
        assertEquals("", core.settings().get("webview.keyActions"));
        core.settings().set("webview.keyActions", "MediaRewind=start");
        assertEquals("MediaRewind=start", core.settings().get("webview.keyActions"));
    }

    @Test public void theSettingRefusesAListThatDoesNotParse() {
        for (String bad : new String[] { "MediaRewind=reboot", "Rewind=start", "Back=start", "MediaRewind" }) {
            try {
                core.settings().set("webview.keyActions", bad);
                fail("accepted " + bad);
            } catch (RuntimeException expected) { }
        }
        assertEquals("", core.settings().get("webview.keyActions"));
    }
}
