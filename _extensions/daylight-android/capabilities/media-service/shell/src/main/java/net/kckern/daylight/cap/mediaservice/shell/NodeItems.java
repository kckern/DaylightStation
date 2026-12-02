package net.kckern.daylight.cap.mediaservice.shell;

import android.net.Uri;
import android.os.Bundle;

import androidx.media3.common.MediaItem;
import androidx.media3.common.MediaMetadata;

import java.util.ArrayList;
import java.util.List;

/** Parsed answers to Media3 items. No decisions here. */
final class NodeItems {
    static final String ROOT = "root";
    static final String EXTRA_LIST_ID = "listId";
    private static final String EXTRA_DURATION_MS = "durationMs";
    /** Set on a book's part, a talk or a lecture (TrackAnswer.Track.longForm). */
    static final String EXTRA_LONG_FORM = "longForm";
    /** Set on a film, an episode or a clip (TrackAnswer.Track.video): the third kind, never music or spoken. */
    static final String EXTRA_VIDEO = "video";
    /** When home last heard the item's resume position (epoch ms): the resume line's time away (spec 5.9, text.resume). */
    static final String EXTRA_LAST_PLAYED_AT = "lastPlayedAtMs";
    /** A video's landscape art (a backdrop, an episode's still), when the source has one. */
    static final String EXTRA_BACKDROP = "backdrop";

    private NodeItems() { }

    static MediaItem root() {
        return new MediaItem.Builder().setMediaId(ROOT)
                .setMediaMetadata(new MediaMetadata.Builder().setTitle("Library").setIsBrowsable(true).setIsPlayable(false).build())
                .build();
    }

    static MediaItem drivingRadio(String today) {
        return drivingRadio(today, "");
    }

    static MediaItem drivingRadio(String today, String art) {
        // The station is what you are choosing, so it leads; the second line says what the tile is.
        String name = today == null || today.isEmpty() ? "Driving Radio" : today;
        MediaMetadata.Builder meta = new MediaMetadata.Builder().setTitle(name)
                .setSubtitle("Driving Radio").setArtist("Driving Radio").setIsBrowsable(false).setIsPlayable(true);
        if (art != null && art.startsWith("https://")) meta.setArtworkUri(Uri.parse(art));
        return new MediaItem.Builder().setMediaId(net.kckern.daylight.shellkit.DrivingRadioSettings.MEDIA_ID)
                .setMediaMetadata(meta.build()).build();
    }

    static MediaItem named(String id, String title, boolean folder) {
        return named(id, title, folder, "");
    }

    /** A named node with a thumbnail (an https address) when one is known. */
    static MediaItem named(String id, String title, boolean folder, String art) {
        return named(id, title, folder, art, "");
    }

    /** A named node with a thumbnail and a second line (a car draws the display subtitle). */
    static MediaItem named(String id, String title, boolean folder, String art, String subtitle) {
        MediaMetadata.Builder meta = new MediaMetadata.Builder().setTitle(title)
                .setIsBrowsable(folder).setIsPlayable(!folder);
        if (subtitle != null && !subtitle.isEmpty()) meta.setSubtitle(subtitle).setArtist(subtitle);
        if (art != null && art.startsWith("https://")) meta.setArtworkUri(Uri.parse(art));
        return new MediaItem.Builder().setMediaId(id).setMediaMetadata(meta.build()).build();
    }

    // Android Auto's content-style hints (androidx.media.utils.MediaConstants). A browsable
    // item's hints say how its children are drawn: 1 is a list, 2 is a grid of tiles.
    static final String STYLE_SUPPORTED = "android.media.browse.CONTENT_STYLE_SUPPORTED";
    private static final String STYLE_PLAYABLE = "android.media.browse.CONTENT_STYLE_PLAYABLE_HINT";
    private static final String STYLE_BROWSABLE = "android.media.browse.CONTENT_STYLE_BROWSABLE_HINT";
    private static final int STYLE_GRID = 2;

    private static Bundle gridChildren() {
        Bundle extras = new Bundle();
        extras.putInt(STYLE_PLAYABLE, STYLE_GRID);
        extras.putInt(STYLE_BROWSABLE, STYLE_GRID);
        return extras;
    }

    static List<MediaItem> nodes(List<BrowseAnswer.Entry> entries) {
        List<MediaItem> out = new ArrayList<>();
        for (BrowseAnswer.Entry e : entries) {
            MediaMetadata.Builder meta = new MediaMetadata.Builder()
                    .setTitle(e.title)
                    .setIsBrowsable(e.browsable)
                    .setIsPlayable(e.playable);
            if (!e.subtitle.isEmpty()) meta.setSubtitle(e.subtitle).setArtist(e.subtitle);
            if (e.artUrl != null) meta.setArtworkUri(Uri.parse(e.artUrl));
            // The Drive tab's staged playlists read as a grid of thumbnails, not a text list.
            if (DrivingRadio.DRIVE.equals(e.id)) meta.setExtras(gridChildren());
            out.add(new MediaItem.Builder().setMediaId(e.id).setMediaMetadata(meta.build()).build());
        }
        return out;
    }

    /** Whether the payload said this item shows a picture. */
    static boolean isVideo(MediaItem item) {
        return item != null && item.mediaMetadata.extras != null && item.mediaMetadata.extras.getBoolean(EXTRA_VIDEO, false);
    }

    /** Home's text kind for this item ("scripture", "talk", "poem", "hymn"), or "". */
    static String textKind(MediaItem item) {
        if (item == null || item.mediaMetadata.extras == null) return "";
        return TextFields.kind(item.mediaMetadata.extras.getString(TextFields.EXTRA_TEXT));
    }

    /** When home last heard this item's resume position (epoch ms), 0 when not known. */
    static long lastPlayedAtMs(MediaItem item) {
        if (item == null || item.mediaMetadata.extras == null) return 0;
        return Math.max(0, item.mediaMetadata.extras.getLong(EXTRA_LAST_PLAYED_AT, 0));
    }

    /** Whether this item is spoken with a picture (a talk): it is never {@link #isVideo}. */
    static boolean hasPicture(MediaItem item) {
        return item != null && item.mediaMetadata.extras != null && item.mediaMetadata.extras.getBoolean(TextFields.EXTRA_PICTURE, false);
    }

    /** Whether the payload called this item long-form by its kind (a book's part, a talk, a lecture). */
    static boolean longFormKind(MediaItem item) {
        return item != null && item.mediaMetadata.extras != null && item.mediaMetadata.extras.getBoolean(EXTRA_LONG_FORM, false);
    }

    static String listId(MediaItem item) {
        if (item == null || item.mediaMetadata.extras == null) return "";
        String id = item.mediaMetadata.extras.getString(EXTRA_LIST_ID);
        return id == null ? "" : id;
    }

    static long durationMs(MediaItem item, long playerDurationMs) {
        if (playerDurationMs > 0 || item == null || item.mediaMetadata.extras == null) return playerDurationMs;
        // A finite original can supply duration even if the encoded stream has no index.
        long declared = item.mediaMetadata.extras.getLong(EXTRA_DURATION_MS, 0);
        return declared > 0 ? declared : playerDurationMs;
    }

    /** A track's metadata extras (String, Long or Boolean values), in the order they are put. Pure. */
    static java.util.Map<String, Object> extrasOf(TrackAnswer.Track t) {
        java.util.Map<String, Object> x = new java.util.LinkedHashMap<>();
        x.put(EXTRA_LIST_ID, t.listId);
        if (t.durationMs > 0) x.put(EXTRA_DURATION_MS, t.durationMs);
        if (t.longForm) x.put(EXTRA_LONG_FORM, true);
        if (t.video) x.put(EXTRA_VIDEO, true);
        // The share that brought it (a direct share's part, under its own id): what lands the share's Starting frame.
        if (!t.shareJob.isEmpty()) x.put(ShareRef.EXTRA_JOB, t.shareJob);
        if (!t.textKind.isEmpty()) x.put(TextFields.EXTRA_TEXT, t.textKind);
        if (t.picture) x.put(TextFields.EXTRA_PICTURE, true);
        if (t.lastPlayedAtMs > 0) x.put(EXTRA_LAST_PLAYED_AT, t.lastPlayedAtMs);
        return x;
    }

    static List<MediaItem> tracks(List<TrackAnswer.Track> tracks) {
        List<MediaItem> out = new ArrayList<>();
        for (TrackAnswer.Track t : tracks) {
            Bundle extras = new Bundle();
            for (java.util.Map.Entry<String, Object> e : extrasOf(t).entrySet()) {
                Object v = e.getValue();
                if (v instanceof String) extras.putString(e.getKey(), (String) v);
                else if (v instanceof Long) extras.putLong(e.getKey(), (Long) v);
                else if (v instanceof Boolean) extras.putBoolean(e.getKey(), (Boolean) v);
            }
            MediaMetadata.Builder meta = new MediaMetadata.Builder()
                    .setTitle(t.title)
                    .setIsBrowsable(false)
                    .setIsPlayable(true)
                    .setExtras(extras);
            // A car's now-playing card shows the display subtitle, not the artist field:
            // set both, as the browse rows do. The album is the description line.
            if (!t.artist.isEmpty()) meta.setArtist(t.artist).setSubtitle(t.artist);
            else if (!t.album.isEmpty()) meta.setSubtitle(t.album);
            if (!t.album.isEmpty()) meta.setAlbumTitle(t.album).setDescription(t.album);
            if (t.artUrl != null) meta.setArtworkUri(Uri.parse(t.artUrl));
            // The media id is the content id: it is what progress reports are keyed by.
            // The cache key is the content id, not the URL (whose session may differ): a track
            // kept on this phone is found in the download cache however it was resolved.
            // A talk's mp4 has a key of its own (TalkStage.cacheKey): its rendition, what Keep downloads, keeps the content id's.
            MediaItem.Builder item = new MediaItem.Builder().setMediaId(t.id).setUri(t.url).setCustomCacheKey(TalkStage.cacheKey(KeepStore.playKey(t.id), t.picture))
                    .setMediaMetadata(meta.build());
            // Plex HLS has no extension on its URL: the player needs to be told.
            String mime = VideoFields.mimeFor(t);
            if (mime != null) item.setMimeType(mime);
            out.add(item.build());
        }
        return out;
    }
}
