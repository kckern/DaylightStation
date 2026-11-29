package net.kckern.daylight.cap.mediaservice.shell;

import static org.junit.Assert.*;

import org.junit.Test;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Paths;

/**
 * A film in the picture-in-picture window lives in a task of its own. Under singleTop a later launch
 * from the app's task made a second Now playing beside it, whose old window stayed over later pages
 * (a stale frame, covering the mini player and taking touches). singleTask routes every launch to the one.
 */
public class NowPlayingManifestTest {
    @Test public void nowPlayingIsOneInstance() throws Exception {
        String manifest = new String(Files.readAllBytes(Paths.get("src/main/AndroidManifest.xml")), StandardCharsets.UTF_8);
        int at = manifest.indexOf("shell.NowPlayingActivity\"");
        assertTrue(at > 0);
        String tag = manifest.substring(at, manifest.indexOf("/>", at));
        assertTrue(tag, tag.contains("android:launchMode=\"singleTask\""));
        assertTrue("it still goes to a small window", tag.contains("android:supportsPictureInPicture=\"true\""));
    }
}
