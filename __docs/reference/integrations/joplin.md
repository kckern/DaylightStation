# Joplin

Joplin Server syncs Joplin clients. The DaylightStation `JoplinAdapter`
under `__backend/src/1_adapters/joplin/` uses the
[Joplin Data API](https://joplinapp.org/help/api/references/rest_api/)
served by a Joplin client with its clipper service enabled.

Construct the adapter with `{ baseUrl, token }`. Use the private URL of the
client's clipper service and its API token from secret configuration. The
client profile determines which notebooks are visible. A caller can list
notebooks and notes, search notes, fetch a note, or create a Markdown note
using `createNote({ title, body, parent_id })`.

## Notes app

Open Notes at `/notes`. It uses `/api/v1/notes` for
search, listing notebooks, and creating, reading, updating, or trashing
notes. The connected profile supplies all available notebooks.

Set these variables in the DaylightStation backend runtime:

- `JOPLIN_DATA_API_URL` is the private URL reachable from the backend.
- `JOPLIN_DATA_API_TOKEN` is the clipper token for that Joplin profile.
- `JOPLIN_OWNER` is the DaylightStation sign-in username authorized to use
  the profile. The Life household selector does not grant access.

Run a Joplin client with the Data API enabled and sync that profile to
Joplin Server. The sync server URL and clipper URL serve different APIs.

## Capture from Chrome

Under Chrome’s Site Search settings, add **Notes** with the shortcut `note`
and the URL template `https://<daylight-host>/notes?new=%s`. Type `note` in the
address bar, press Tab, paste or type the text, and press Enter.

Notes opens one Markdown draft with a suggested title from the first
nonblank line. It selects a top-level notebook named **Inbox** when there
is exactly one. Otherwise, choose a notebook in the editor. Click **Save**
to create the note. Text sent through the shortcut travels in a URL and
may appear in host access logs.

## Save a full article

Enable the [Joplin Web Clipper](https://joplinapp.org/help/apps/clipper/) in
the desktop Joplin application and install its Chrome extension. Choose a
page-clipping mode that saves readable article content. Sync the desktop
profile to the same Joplin account used by DaylightStation’s Data API
profile. After sync, search for a phrase from the clipped article in Notes.
The reader displays the saved Markdown and a **Source** link when the clip
has a web URL. Use the native Joplin app for clipped attachments.
