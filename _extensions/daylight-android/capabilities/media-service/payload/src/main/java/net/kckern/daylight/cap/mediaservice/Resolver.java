package net.kckern.daylight.cap.mediaservice;

import net.kckern.daylight.core.backend.Backend;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/**
 * Turns media ids into tracks. Pure apart from the MediaApi it is given.
 *
 * Nothing plays that the backend did not answer for: an id is asked of the queue or
 * the play route, and a track's stream is the URL in that answer. An id the backend
 * does not know fails here (MediaApi.Refused), and so does one that is not a media id.
 */
final class Resolver {
    /** The most ids one request may name, and the most tracks one request queues. */
    static final int MAX_IDS = 50;
    static final int MAX_TRACKS = 500;

    static final class Resolved {
        final List<Track> tracks;
        final int startIndex;
        final long startPositionMs;
        final boolean selectionResolved;

        Resolved(List<Track> tracks, int startIndex, long startPositionMs, boolean selectionResolved) {
            this.tracks = tracks;
            this.startIndex = startIndex;
            this.startPositionMs = startPositionMs;
            this.selectionResolved = selectionResolved;
        }
    }

    private Resolver() { }

    static Resolved resolve(List<String> mediaIds, int requestedIndex, boolean explicitPosition,
                            MediaApi api, Backend backend, String session) throws Exception {
        return resolve(mediaIds, requestedIndex, explicitPosition, api, backend, session, false);
    }

    static Resolved resolve(List<String> mediaIds, int requestedIndex, boolean explicitPosition,
                            MediaApi api, Backend backend, String session, boolean shuffle) throws Exception {
        return resolve(mediaIds, requestedIndex, explicitPosition, api, backend, session, shuffle, false);
    }

    /**
     * {@code video} is the caller saying "play this as video" (a library kind, Phase B): the
     * unfiltered queue is asked directly and video items are kept. Otherwise the audio-only queue
     * is asked, only its audio is mapped, and the unfiltered one is a narrow fallback
     * (nothing audible, or not found).
     */
    static Resolved resolve(List<String> mediaIds, int requestedIndex, boolean explicitPosition,
                            MediaApi api, Backend backend, String session, boolean shuffle, boolean video) throws Exception {
        // A video is held in its own order: home is never asked to shuffle it.
        if (video) shuffle = false;
        if (mediaIds == null || mediaIds.isEmpty()) throw new IllegalArgumentException("unknown media id");
        if (mediaIds.size() > MAX_IDS) throw new IllegalArgumentException("too many media ids");
        List<MediaId> ids = new ArrayList<>();
        for (String raw : mediaIds) {
            MediaId id = MediaId.parse(raw);
            if (id.kind != MediaId.Kind.CONTAINER && id.kind != MediaId.Kind.LEAF) throw new IllegalArgumentException("unknown media id");
            ids.add(id);
        }
        List<Track> tracks = new ArrayList<>();
        int startIndex = 0;
        long startPositionMs = 0;
        boolean single = ids.size() == 1;
        // Each input can add zero, one, or several tracks. Record its queue range.
        int[] offsets = new int[ids.size() + 1];
        for (int i = 0; i < ids.size(); i++) {
            offsets[i] = tracks.size();
            MediaId id = ids.get(i);
            if (id.kind == MediaId.Kind.CONTAINER) {
                Queue q = queueOf(api, id.contentId, shuffle, video, backend, session);
                JSONObject queue = q.json;
                List<Track> whole = q.tracks(backend, session);
                if (single && !whole.isEmpty()) {
                    // A book (an ordered work) is answered in its own order with startIndex,
                    // the part to start at, at its place. An older backend named no start and
                    // put the part in progress first; a show or music list names none either
                    // (a song is never resumable, so music starts at the top).
                    int at = QueueMapper.startIndex(queue, whole);
                    if (at > 0) startIndex = tracks.size() + at;
                    if (at >= 0 || !shuffle) startPositionMs = QueueMapper.resumeMs(itemOf(queue, whole.get(Math.max(at, 0)).id));
                }
                tracks.addAll(whole);
                continue;
            }
            // A leaf asked for by itself, with a known container: queue the container and
            // start at the leaf, so an album keeps playing.
            if (single && id.parent != null) {
                Queue q = queueOf(api, id.parent, false, video, backend, session);
                JSONObject queue = q.json;
                List<Track> siblings = q.video ? inEpisodeOrder(q.tracks(backend, session), queue) : q.tracks(backend, session);
                int at = -1;
                for (int sibling = 0; sibling < siblings.size(); sibling++) {
                    if (siblings.get(sibling).id.equals(id.contentId)) at = sibling;
                }
                if (at >= 0) {
                    tracks.addAll(siblings);
                    startIndex = at;
                    startPositionMs = QueueMapper.resumeMs(itemOf(queue, id.contentId));
                    continue;
                }
            }
            // For a play response, the server may embed its saved position in the stream URL.
            // Ask it to start the selected response at the beginning and let Media3 seek.
            boolean selectedInput = requestedIndex == i || (requestedIndex == -1 && tracks.isEmpty());
            JSONObject play;
            try {
                play = api.play(id.contentId, !(explicitPosition && selectedInput));
            } catch (MediaApi.Refused refused) {
                // A share home no longer knows (a restart forgets its job): asked again as its own id. A fetched video
                // answers itself (the fetched file when home has it, else the stream) and the track keeps the share's id,
                // so nothing remembers it. A direct share's own id is a container (a Libby book): it answers a part, and
                // the book is queued from that id under its parts' own ids, as when the job was known.
                String own = refused.status == 404 ? ShareCanonical.of(id.contentId) : "";
                if (own.isEmpty()) throw refused;
                JSONObject ownPlay = api.play(own, false);
                String ownAnswered = QueueMapper.id(ownPlay);
                if (!ownAnswered.isEmpty() && !ownAnswered.equals(own)) {
                    // Asked with resume=false, the answer names no place: the queue's item for that part does, unless
                    // the caller names the place itself.
                    Whole w = wholeOrNone(api, own, ownPlay, ownAnswered, single && !shuffle,
                            !(explicitPosition && selectedInput), shuffle, video, backend, session);
                    if (w != null) {
                        if (w.at >= 0) { startIndex = tracks.size() + w.at; startPositionMs = w.ms; }
                        tracks.addAll(w.tracks);
                        continue;
                    }
                    Track part = QueueMapper.fromItem(ownPlay, backend, session);
                    if (part == null) throw refused;
                    tracks.add(part);   // the part alone, under its own id: its place is still kept
                    continue;
                }
                Track t = QueueMapper.fromItem(ownPlay, backend, session);
                if (t == null) throw refused;
                tracks.add(t.withId(id.contentId));
                continue;
            }
            // The play route answers a container with its first playable item. The id in
            // the answer is then not the one asked for, and the whole container is queued.
            String answered = QueueMapper.id(play);
            if (!answered.isEmpty() && !answered.equals(id.contentId)) {
                Whole w = wholeOrNone(api, id.contentId, play, answered, single && !shuffle, false, shuffle, video, backend, session);
                if (w != null) {
                    if (w.at >= 0) { startIndex = tracks.size() + w.at; startPositionMs = w.ms; }
                    tracks.addAll(w.tracks);
                    continue;
                }
                // No queue for the container (refused, or nothing in it): the item /play answered plays alone, as below.
            }
            Track t = QueueMapper.fromItem(play, backend, session);
            if (t != null) {
                tracks.add(t);
                if (single) startPositionMs = QueueMapper.resumeMs(play);
            }
        }
        offsets[ids.size()] = tracks.size();
        // What a share job's request resolves to says which job brought it: a direct share's parts play under their own
        // ids, and this is how the phone's Starting frame knows its share landed (ShareMatch). Metadata only.
        for (int i = 0; i < ids.size(); i++) {
            String job = shareJobOf(ids.get(i).contentId);
            if (job.isEmpty()) continue;
            for (int at = offsets[i]; at < offsets[i + 1]; at++) tracks.get(at).sharedBy(job);
        }
        boolean selectionResolved = requestedIndex >= 0 && requestedIndex < ids.size()
                && offsets[requestedIndex] < offsets[requestedIndex + 1];
        if (!single && selectionResolved) {
            startIndex = offsets[requestedIndex];
        }
        if (tracks.isEmpty()) throw new IllegalArgumentException("nothing here plays");
        if (tracks.size() > MAX_TRACKS) {
            // Keep the item that was asked for inside what is kept.
            int from = Math.min(startIndex, tracks.size() - MAX_TRACKS);
            tracks = new ArrayList<>(tracks.subList(from, from + MAX_TRACKS));
            startIndex -= from;
        }
        return new Resolved(tracks, startIndex, startPositionMs,
                selectionResolved || (explicitPosition && requestedIndex == -1));
    }

    private static final java.util.regex.Pattern SHARE_JOB = java.util.regex.Pattern.compile("share:(s[0-9a-f]{12})");

    /** The job of a single share's id ("share:s0123456789ab"), "" for any other id (a playlist share's included). */
    static String shareJobOf(String contentId) {
        java.util.regex.Matcher m = contentId == null ? null : SHARE_JOB.matcher(contentId);
        return m != null && m.matches() ? m.group(1) : "";
    }

    /** A container's whole queue and where in it /play's answer is ({@code at} -1: not looked for, or not there). */
    private static final class Whole {
        final List<Track> tracks;
        int at = -1;
        long ms;
        Whole(List<Track> tracks) { this.tracks = tracks; }
    }

    /** As {@link #wholeFrom}, or null when home refuses the container's queue or it holds nothing to play. */
    private static Whole wholeOrNone(MediaApi api, String containerId, JSONObject play, String answered, boolean startHere,
                                     boolean placeFromQueue, boolean shuffle, boolean video, Backend backend, String session) throws Exception {
        try {
            Whole w = wholeFrom(api, containerId, play, answered, startHere, placeFromQueue, shuffle, video, backend, session);
            return w.tracks.isEmpty() ? null : w;
        } catch (MediaApi.Refused noQueue) {
            return null;
        }
    }

    /**
     * The whole of container {@code containerId}, whose /play answered {@code answered} ({@code play}). With
     * {@code startHere}, the answer is where the container is at (a book's part in progress, at its place): play starts
     * there, not at the queue's first item; its place is the play answer's, or ({@code placeFromQueue}: /play was asked
     * with resume=false) the queue's item's.
     */
    private static Whole wholeFrom(MediaApi api, String containerId, JSONObject play, String answered, boolean startHere,
                                   boolean placeFromQueue, boolean shuffle, boolean video, Backend backend, String session) throws Exception {
        Queue q = queueOf(api, containerId, shuffle, video, backend, session);
        Whole w = new Whole(q.tracks(backend, session));
        // A playlist share's items are made when reached: the queue's media route is read-only and 404s until the item's job
        // is ready, so the item /play answered (it creates that item's job and the next) plays from the play answer's URL.
        Track answeredTrack = SharePlaylistFollow.isItem(answered) ? QueueMapper.fromItem(play, backend, session) : null;
        if (answeredTrack != null) {
            for (int at = 0; at < w.tracks.size(); at++) if (w.tracks.get(at).id.equals(answered)) w.tracks.set(at, answeredTrack);
        }
        if (!startHere) return w;
        for (int at = 0; at < w.tracks.size(); at++) {
            if (!w.tracks.get(at).id.equals(answered)) continue;
            w.at = at;
            w.ms = QueueMapper.resumeMs(placeFromQueue ? itemOf(q.json, answered) : play);
            break;
        }
        return w;
    }

    /** A container's queue answer and whether it may carry video (the unfiltered one). */
    private static final class Queue {
        final JSONObject json;
        final boolean video;
        Queue(JSONObject json, boolean video) { this.json = json; this.video = video; }
        List<Track> tracks(Backend backend, String session) {
            return video ? QueueMapper.fromQueue(json, backend, session) : QueueMapper.fromAudioQueue(json, backend, session);
        }
    }

    /**
     * A container's queue. Asked as video: the unfiltered queue, video kept. Otherwise the
     * audio-only queue as always, mapped as audio (a clip among songs is left out); the
     * unfiltered one only when that holds nothing audible or is not found, and then the
     * original answer stands unless the unfiltered one really has something. Music and books
     * never take the second call.
     */
    private static Queue queueOf(MediaApi api, String contentId, boolean shuffle, boolean video, Backend backend, String session) throws Exception {
        if (video) return new Queue(api.queueUnfiltered(contentId, shuffle), true);
        JSONObject audio;
        try {
            audio = api.queue(contentId, shuffle);
        } catch (MediaApi.Refused notAudio) {
            if (notAudio.status != 404) throw notAudio;
            Queue any = unfiltered(api, contentId, shuffle, backend, session);
            if (any == null) throw notAudio;
            return any;
        }
        Queue asked = new Queue(audio, false);
        if (!asked.tracks(backend, session).isEmpty()) return asked;
        Queue any = unfiltered(api, contentId, shuffle, backend, session);
        return any == null ? asked : any;
    }

    /** The unfiltered queue when it can be had and holds something to play; null when home refuses or is unreachable (an interrupt is kept). */
    private static Queue unfiltered(MediaApi api, String contentId, boolean shuffle, Backend backend, String session) throws Exception {
        try {
            Queue any = new Queue(api.queueUnfiltered(contentId, shuffle), true);
            return any.tracks(backend, session).isEmpty() ? null : any;
        } catch (java.io.IOException notThere) {   // Refused (404 and the rest) or no route: the original answer stands
            return null;
        } catch (InterruptedException stopped) {
            Thread.currentThread().interrupt();
            return null;
        }
    }

    /**
     * A season's episodes in episode order (parentIndex, then itemIndex). Home queues a season
     * unwatched first, then watched by recency, with no start index: played from a tapped
     * episode that would replay the early episodes after the last, and from a watched one never
     * reach the next unwatched. Left as home sent it when any item has no episode number.
     */
    static List<Track> inEpisodeOrder(List<Track> tracks, JSONObject queue) {
        int n = tracks.size();
        if (n < 2) return tracks;
        final long[] key = new long[n];
        for (int i = 0; i < n; i++) {
            JSONObject item = itemOf(queue, tracks.get(i).id);
            if (item == null || item.optInt("itemIndex", 0) <= 0) return tracks;
            key[i] = item.optInt("parentIndex", 0) * 100_000L + item.optInt("itemIndex", 0);
        }
        Integer[] order = new Integer[n];
        for (int i = 0; i < n; i++) order[i] = i;
        java.util.Arrays.sort(order, (a, b) -> Long.compare(key[a], key[b]));
        List<Track> out = new ArrayList<>(n);
        for (Integer i : order) out.add(tracks.get(i));
        return out;
    }

    private static JSONObject itemOf(JSONObject queue, String contentId) {
        JSONArray items = queue.optJSONArray("items");
        for (int i = 0; items != null && i < items.length(); i++) {
            JSONObject item = items.optJSONObject(i);
            if (item != null && contentId.equals(QueueMapper.id(item))) return item;
        }
        return null;
    }
}
