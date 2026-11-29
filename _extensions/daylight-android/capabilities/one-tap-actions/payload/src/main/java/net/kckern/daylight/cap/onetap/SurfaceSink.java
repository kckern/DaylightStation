package net.kckern.daylight.cap.onetap;

import net.kckern.daylight.cap.onetap.ActionCatalog.Action;

import java.util.List;
import java.util.Map;

/** The Android side of the surfaces, behind an interface so the plan and routes run in JVM tests. */
interface SurfaceSink {
    /** How many launcher shortcuts this device shows. */
    int maxShortcuts();

    /** Replace the dynamic shortcuts and write the tile cache. */
    void publish(List<Action> shortcuts, SurfacePlan.Linker linker, Map<String, String> tileCache);

    /** The ids of the shortcuts the launcher holds as pinned. */
    List<String> pinnedIds();

    /** Rewrite the pinned shortcuts in the plan with their current links, and disable the ones it says to. */
    void refreshPinned(SurfacePlan.Pins pins, SurfacePlan.Linker linker);

    /** Whether the launcher can pin shortcuts at all. */
    default boolean canPin() { return true; }

    /**
     * Ask the launcher to pin one action, under SurfacePlan.pinId. Throw
     * UnsupportedException when it cannot.
     *
     * @param confirmToken when not null, the launcher is to confirm the pin by sending
     *                     this token to the app's non-exported PinResultReceiver
     */
    void pin(Action action, String uri, String confirmToken);

    /** Correlates a phone setup handoff separately from the media library's recording token. */
    void pinFromSetup(Action action, String uri, String requestId);

    /** This app's external files folder, where downloaded games are kept and RetroArch reads them; null when there is none. */
    default java.io.File gameFilesDir() { return null; }

    /** This device's CPU types, most preferred first; empty when unknown. */
    default java.util.List<String> abis() { return new java.util.ArrayList<>(); }

    /** The first of these packages that is installed; null for none. */
    default String installedOf(java.util.List<String> packages) { return null; }

    /** The screen in pixels {width, height}; null when unknown. */
    default int[] screenSize() { return null; }

    /** This app's private cache folder; null when there is none. */
    default java.io.File cacheDir() { return null; }

    /** Start a game: action's emulator. Throw UnsupportedException when it is not installed. */
    default void launch(Action game) { throw new net.kckern.daylight.core.UnsupportedException("games are not available here"); }
}
