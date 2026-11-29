package net.kckern.daylight.cap.onetap;

import java.util.List;
import java.util.Map;

/**
 * The emulator app this device's games start in, as the Games tab sets it up: which app
 * builds may be installed, what systems it plays, and the config file the device writes for
 * it from home's settings (GET /api/v1/emulator/handheld, the runner of {@link #id()}).
 *
 * RetroArch is the one runner today (RetroArchRunner). The game start itself stays with
 * RetroArchGame and the shell's GameLaunchActivity; another emulator would come with its own
 * of both, and the backend's handheld setup names runners, not RetroArch.
 */
interface EmulatorRunner {
    /** The runner's id in home's handheld setup. */
    String id();

    /** The name the Games tab shows. */
    String label();

    /** The Android packages of the app, in the order they are preferred when several are installed. */
    List<String> packages();

    boolean supports(String system);

    /** The config file's name, written in the games folder; the game start hands it to the app. */
    String configFile();

    /** The config file's text for home's settings. Pure; a setting it cannot write is left out. */
    String renderConfig(Map<String, String> settings);
}
