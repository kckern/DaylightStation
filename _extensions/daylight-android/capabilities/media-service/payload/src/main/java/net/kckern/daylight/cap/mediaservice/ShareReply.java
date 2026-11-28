package net.kckern.daylight.cap.mediaservice;

/** What a share route answered: its HTTP status and body text, whatever the status (the routes say things on a 404 or a 429). */
final class ShareReply {
    final int status;
    final String body;

    ShareReply(int status, String body) {
        this.status = status;
        this.body = body == null ? "" : body;
    }
}
