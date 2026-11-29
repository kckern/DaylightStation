package net.kckern.daylight.cap.onetap;

import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.regex.Pattern;

/**
 * RetroArch as the Games tab's runner. Its config is a retroarch.cfg of `key = "value"`
 * lines: the device writes it in the games folder (Download/Daylight from Android 11) and
 * the game start passes it as CONFIGFILE, so RetroArch's own config is never edited and no
 * adb is needed. RetroArch's defaults fill every key home does not set. Pure.
 */
final class RetroArchRunner implements EmulatorRunner {
    static final RetroArchRunner INSTANCE = new RetroArchRunner();
    static final String CONFIG_FILE = "retroarch.cfg";

    private static final Pattern KEY = Pattern.compile("[a-z0-9_]{1,64}");
    private static final Pattern VALUE = Pattern.compile("[^\"\\r\\n\\x00]{0,512}");

    private RetroArchRunner() { }

    @Override public String id() { return "retroarch"; }

    @Override public String label() { return "RetroArch"; }

    @Override public List<String> packages() { return RetroArchGame.PACKAGES; }

    @Override public boolean supports(String system) { return RetroArchGame.supported(system); }

    @Override public String configFile() { return CONFIG_FILE; }

    @Override public String renderConfig(Map<String, String> settings) {
        StringBuilder out = new StringBuilder("# Written by Daylight from home's handheld setup; edits here are replaced.\n");
        for (Map.Entry<String, String> e : new TreeMap<>(settings).entrySet()) {
            String v = e.getValue() == null ? "" : e.getValue();
            if (!KEY.matcher(e.getKey()).matches() || !VALUE.matcher(v).matches()) continue;
            out.append(e.getKey()).append(" = \"").append(v).append("\"\n");
        }
        return out.toString();
    }
}
