package net.kckern.daylight.cap.mediaservice;

/** What a share route answered: its HTTP status and body text, whatever the status (the routes say things on a 404 or a 429). */
final class ShareReply {
    final int status;
    final String body;
    /** The server's Retry-After in ms (a 429's pause), 0 when it named none. */
    final long retryAfterMs;

    ShareReply(int status, String body) { this(status, body, 0); }

    ShareReply(int status, String body, long retryAfterMs) {
        this.status = status;
        this.body = body == null ? "" : body;
        this.retryAfterMs = Math.max(0, retryAfterMs);
    }

    /** A Retry-After header (seconds) as ms; 0 for none or a date; at most two minutes. */
    static long retryAfterMs(String header) {
        if (header == null) return 0;
        try { return Math.min(120_000L, Math.max(0L, Long.parseLong(header.trim()) * 1000L)); }
        catch (NumberFormatException date) { return 0; }
    }
}
