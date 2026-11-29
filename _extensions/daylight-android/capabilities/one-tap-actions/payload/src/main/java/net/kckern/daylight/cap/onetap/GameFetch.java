package net.kckern.daylight.cap.onetap;

import net.kckern.daylight.core.backend.BackendHttp;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/**
 * Downloads one file of the household's game library to disk. An interface so the Games
 * tab's store and jobs run in JVM tests.
 */
interface GameFetch {
    interface Progress { void at(long bytes, long total); }

    /** What came: its size and the type the backend named. */
    final class Fetched {
        final long bytes;
        final String contentType;

        Fetched(long bytes, String contentType) {
            this.bytes = bytes;
            this.contentType = contentType == null ? "" : contentType;
        }
    }

    /** The backend answered, but not with the file. */
    final class Refused extends IOException {
        final int status;

        Refused(int status) {
            super("HTTP " + status);
            this.status = status;
        }
    }

    /** The file is larger than the limit. Nothing past it was written. */
    final class TooLarge extends IOException {
        TooLarge() { super("larger than allowed"); }
    }

    /**
     * Writes the body of a GET of {@code url} to {@code dest} (replacing it), at most
     * {@code limit} bytes.
     *
     * @throws Refused   a status other than 200
     * @throws TooLarge  past the limit
     * @throws IOException the backend was not reached, or the link failed part-way
     */
    Fetched to(String url, File dest, long limit, Progress progress) throws IOException;

    /** Over HttpURLConnection with the device header, like BackendHttp: no redirects are followed. */
    final class Over implements GameFetch {
        private final BackendHttp.DeviceHeader device;

        Over(BackendHttp.DeviceHeader device) { this.device = device; }

        @Override public Fetched to(String url, File dest, long limit, Progress progress) throws IOException {
            HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
            c.setInstanceFollowRedirects(false);
            c.setConnectTimeout(10_000);
            c.setReadTimeout(30_000);
            c.setRequestProperty("X-Daylight-Device", device.value());
            try {
                int status = c.getResponseCode();
                if (status != 200) throw new Refused(status);
                long total = c.getContentLengthLong();
                if (total > limit) throw new TooLarge();
                long written = 0;
                try (InputStream in = c.getInputStream(); OutputStream out = new FileOutputStream(dest)) {
                    byte[] buf = new byte[65536];
                    int n;
                    long lastReport = 0;
                    while ((n = in.read(buf)) > 0) {
                        written += n;
                        if (written > limit) throw new TooLarge();
                        out.write(buf, 0, n);
                        if (progress != null && written - lastReport >= 65536) {
                            lastReport = written;
                            progress.at(written, total);
                        }
                    }
                    out.flush();
                }
                if (total >= 0 && written != total) throw new IOException("the download stopped part-way");
                if (progress != null) progress.at(written, total);
                return new Fetched(written, c.getContentType());
            } finally {
                c.disconnect();
            }
        }
    }
}
