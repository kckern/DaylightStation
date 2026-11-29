package net.kckern.daylight.cap.onetap.shell;

import android.app.Activity;
import android.app.PendingIntent;
import android.content.Intent;
import android.content.pm.PackageInstaller;
import android.os.Bundle;
import android.util.Log;
import android.widget.Toast;

import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;

/**
 * Installs the emulator app (RetroArch) that the Games tab downloaded from home, with
 * Android's own confirmation: a PackageInstaller session, committed with a PendingIntent back
 * to this activity, which starts the installer's confirmation when Android asks for it and
 * says how it ended. The first time, Android first asks the owner to allow this app to install
 * apps ("Install unknown apps").
 *
 * Not exported. It takes one extra, the file, and installs it only when it is the payload's
 * download in this app's own cache folder (GameShelf.RUNNER_APK); anything else is refused.
 */
public final class EmulatorInstallActivity extends Activity {
    public static final String EXTRA_FILE = "file";
    static final String APK_NAME = "runner.apk";
    private static final String STATUS_ACTION = "net.kckern.daylight.cap.onetap.shell.EMULATOR_INSTALL_STATUS";
    private static final String TAG = "DaylightGame";

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        handle(getIntent());
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        handle(intent);
    }

    private void handle(Intent intent) {
        if (intent != null && STATUS_ACTION.equals(intent.getAction())) {
            status(intent);
            return;
        }
        try {
            File apk = ownDownload(intent == null ? null : intent.getStringExtra(EXTRA_FILE));
            if (apk == null) throw new IllegalArgumentException("not this app's download");
            install(apk);
        } catch (Exception failed) {
            Log.w(TAG, "emulator install not started", failed);
            Toast.makeText(this, "Could not start the install", Toast.LENGTH_LONG).show();
            finish();
        }
    }

    /** The file only when it is the download in this app's own cache. */
    private File ownDownload(String path) throws IOException {
        if (path == null) return null;
        File f = new File(path).getCanonicalFile();
        File expected = new File(getCacheDir(), APK_NAME).getCanonicalFile();
        return f.equals(expected) && f.isFile() ? f : null;
    }

    private void install(File apk) throws IOException {
        PackageInstaller installer = getPackageManager().getPackageInstaller();
        PackageInstaller.SessionParams params = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
        params.setSize(apk.length());
        int id = installer.createSession(params);
        try (PackageInstaller.Session session = installer.openSession(id)) {
            try (InputStream in = new FileInputStream(apk); OutputStream out = session.openWrite("app.apk", 0, apk.length())) {
                byte[] buf = new byte[1 << 16];
                int n;
                while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                session.fsync(out);
            }
            Intent back = new Intent(this, EmulatorInstallActivity.class).setAction(STATUS_ACTION);
            // Mutable: the installer adds its status and, when the owner must confirm, the intent to start.
            PendingIntent pi = PendingIntent.getActivity(this, id, back, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_MUTABLE);
            session.commit(pi.getIntentSender());
        }
        Log.i(TAG, "emulator install committed (" + apk.length() + " bytes)");
    }

    private void status(Intent intent) {
        int status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
        if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
            Intent confirm = intent.getParcelableExtra(Intent.EXTRA_INTENT);
            if (confirm != null) {
                startActivity(confirm);
                return;
            }
        }
        String message = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE);
        Log.i(TAG, "emulator install status " + status + (message == null ? "" : ": " + message));
        if (status == PackageInstaller.STATUS_SUCCESS) {
            new File(getCacheDir(), APK_NAME).delete();
            Toast.makeText(this, "RetroArch is installed. Games are ready to play.", Toast.LENGTH_LONG).show();
        } else if (status == PackageInstaller.STATUS_FAILURE_ABORTED) {
            Toast.makeText(this, "The install was cancelled", Toast.LENGTH_LONG).show();
        } else {
            Toast.makeText(this, "RetroArch was not installed" + (message == null ? "" : ": " + message), Toast.LENGTH_LONG).show();
        }
        finish();
    }
}
