package net.kckern.daylight.cap.mediaservice;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.HashSet;
import java.util.Locale;
import java.util.Set;

/**
 * The Plex libraries the phone lists as video (section type movie or show), from the libraries
 * answer. A carry-on row or a search result names its library (librarySectionID / librarySectionTitle);
 * one in any other library (a concert video in Music, a podcast typed "episode") is not video the
 * phone can open a page for. Pure.
 */
final class VideoSections {
    private final Set<String> ids = new HashSet<>(), titles = new HashSet<>();

    private VideoSections() { }

    /** The video libraries of GET /api/v1/list/plex (null answer: none, so {@link #any()} is false). */
    static VideoSections of(JSONObject libraries) {
        VideoSections v = new VideoSections();
        JSONArray libs = libraries == null ? null : libraries.optJSONArray("items");
        for (int i = 0; libs != null && i < libs.length(); i++) {
            JSONObject l = libs.optJSONObject(i);
            if (l == null) continue;
            JSONObject meta = l.optJSONObject("metadata");
            if (LibraryKinds.ofSectionType(Json.first(meta == null ? "" : Json.str(meta, "type"), Json.str(l, "type"))) == null) continue;
            String section = LibraryKinds.sectionOf(Json.str(l, "id"));
            if (!section.isEmpty()) v.ids.add(section);
            String title = Json.str(l, "title");
            if (!title.isEmpty()) v.titles.add(title.toLowerCase(Locale.ROOT));
        }
        return v;
    }

    boolean any() { return !ids.isEmpty() || !titles.isEmpty(); }

    /** Whether an item (top level or its metadata naming its library) is in a listed video library; true when it names none (cannot tell). */
    boolean holds(JSONObject item) {
        JSONObject meta = item == null ? null : item.optJSONObject("metadata");
        String section = Json.first(Json.str(item, "librarySectionID"), meta == null ? "" : Json.str(meta, "librarySectionID"));
        String title = Json.first(Json.str(item, "librarySectionTitle"), meta == null ? "" : Json.first(Json.str(meta, "librarySectionTitle"), Json.str(meta, "library")));
        if (section.isEmpty() && title.isEmpty()) return true;
        return (!section.isEmpty() && ids.contains(section)) || (!title.isEmpty() && titles.contains(title.toLowerCase(Locale.ROOT)));
    }
}
