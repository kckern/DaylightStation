package net.kckern.daylight.cap.quickinput.shell;

import org.json.JSONObject;

/**
 * The payload's answers to the share sheet's two calls, read: share-preview (what the link is)
 * and share-send (the online fast path). Pure; anything unreadable is the safe reading: no
 * preview, or "queue it as before".
 */
final class ShareAnswers {
    private ShareAnswers() { }

    /** What the shared link is, from the backend's preview. Any field may be null (or -1 for the length). */
    static final class Preview {
        final String title, channel, thumbnail;
        final int durationSec;
        /** The backend's provider word ("youtube"); null when it named none. */
        final String provider;
        /** Whether a screen can play it: false for text (a page, a Plex link, a note); true when the backend did not say otherwise. */
        boolean castable = true;
        /** "playlist" for a YouTube playlist link; null for anything else. */
        String kind;
        /** A playlist link's count and cap, with the backend's note ("Playing the first 50"); a failure code and words when it is unavailable. */
        int count = -1;
        boolean capped;
        String note, failure, message;
        /** A video inside a playlist: the playlist's title and size ({@code count} -1 when it is not in one). */
        String playlistTitle;
        int playlistCount = -1;
        /** Where a non-castable share can go instead ("journal", "Journal"); null when the backend named none. */
        String destinationId, destinationLabel;
        Preview(String title, String channel, String thumbnail, int durationSec) { this(title, channel, thumbnail, durationSec, null); }

        Preview(String title, String channel, String thumbnail, int durationSec, String provider) {
            this.provider = provider;
            this.title = title;
            this.channel = channel;
            this.thumbnail = thumbnail;
            this.durationSec = durationSec;
        }
    }

    /** The preview in a share-preview answer, or null when there is none. */
    static Preview preview(String answer) {
        try {
            JSONObject reply = new JSONObject(answer);
            if (!reply.optBoolean("ok")) return null;
            JSONObject p = reply.optJSONObject("preview");
            if (p == null) return null;
            Preview out = new Preview(text(p, "title"), text(p, "channel"), text(p, "thumbnail"), p.optInt("durationSec", -1), text(p, "provider"));
            out.castable = p.has("castable") ? p.optBoolean("castable", true) : !"text".equals(p.optString("kind", ""));
            if ("playlist".equals(p.optString("kind", ""))) {
                out.kind = "playlist";
                out.count = p.optInt("count", -1);
                out.capped = p.optBoolean("capped", false);
                out.note = text(p, "note");
                out.failure = text(p, "failure");
                out.message = text(p, "message");
            }
            JSONObject pl = p.optJSONObject("playlist");
            if (pl != null && pl.has("count")) { out.playlistCount = pl.optInt("count", -1); out.playlistTitle = text(pl, "title"); }
            JSONObject dest = p.optJSONObject("destination");
            if (dest != null) { out.destinationId = text(dest, "id"); out.destinationLabel = text(dest, "label"); }
            return out;
        } catch (Exception unreadable) {
            return null;
        }
    }

    private static String text(JSONObject o, String key) {
        Object v = o.opt(key);
        if (!(v instanceof String)) return null;
        String s = ((String) v).trim();
        return s.isEmpty() ? null : s;
    }

    /**
     * SENT, QUEUED (the payload said the household is not reachable: queue it), REFUSED, FAILED,
     * or UNKNOWN (the answer was missing or unreadable: the request may have gone).
     */
    enum Kind { SENT, QUEUED, REFUSED, FAILED, UNKNOWN }

    /** What share-send did. A refused or failed answer carries its reason; a sent one its job when the server named it. */
    static final class Send {
        final Kind kind;
        final String jobId, target, reason;
        /**
         * The share's own content id ("youtube:abc", "youtube:list/PL…"): what the screen plays for it, so Now playing
         * knows the share when it lands; null when the server named none (an older server: the job id is enough).
         */
        String contentId;
        Send(Kind kind, String jobId, String target, String reason) {
            this.kind = kind;
            this.jobId = jobId;
            this.target = target;
            this.reason = reason;
        }

        Send withContent(JSONObject share) {
            String id = share == null ? "" : share.optString("canonicalContentId", "");
            if (jobId != null && !id.startsWith("share:") && id.length() <= 300 && id.matches("[a-z][a-z0-9-]{0,31}:[A-Za-z0-9_./-]{1,260}")) contentId = id;
            return this;
        }
    }

    static Send send(String answer) {
        Send queue = new Send(Kind.QUEUED, null, null, null);
        Send unknown = new Send(Kind.UNKNOWN, null, null, null);
        try {
            JSONObject reply = new JSONObject(answer);
            String state = reply.optString("state", "");
            boolean ok = reply.optBoolean("ok");
            if (ok && "queued".equals(state)) return queue;
            if (ok && "journal".equals(reply.optString("kind", ""))) return new Send(Kind.SENT, null, "journal", null);
            if (!ok && "not-castable".equals(reply.optString("failure", ""))) return new Send(Kind.REFUSED, null, null, "not_castable");
            if (ok && "sent".equals(state)) {
                JSONObject share = reply.optJSONObject("share");
                if (share != null && "journal".equals(share.optString("kind", ""))) return new Send(Kind.SENT, null, "journal", null);
                // A playlist share: its id (pl- and eight hex digits) is the hand-off's job, so Now playing follows the playlist.
                if (share != null && "playlist".equals(share.optString("kind", ""))) {
                    String pl = share.optString("playlistId", "");
                    String pt = share.optString("target", "");
                    boolean okPl = pl.matches("pl-[0-9a-f]{8}") && pt.matches("[a-z0-9][a-z0-9-]{0,31}");
                    return new Send(Kind.SENT, okPl ? pl : null, okPl ? pt : null, null).withContent(share);
                }
                String job = share == null ? null : share.optString("jobId", "");
                String target = share == null ? null : share.optString("target", "");
                boolean ours = job != null && job.matches("s[0-9a-f]{12}") && target != null && target.matches("[a-z0-9][a-z0-9-]{0,31}");
                return new Send(Kind.SENT, ours ? job : null, ours ? target : null, null).withContent(share);
            }
            String reason = reply.optString("reason", "");
            if (!ok && "refused".equals(state) && !reason.isEmpty()) return new Send(Kind.REFUSED, null, null, reason);
            if (!ok && "failed".equals(state) && !reason.isEmpty()) return new Send(Kind.FAILED, null, null, reason);
            return unknown;
        } catch (Exception unreadable) {
            return unknown;
        }
    }
}
