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
notes. The connected profile supplies all available notebooks. The page never shows a raw HTTP error: a 503 with `missing` is a calm "not connected yet" setup state, a 401 is the sign-in form, and network or 5xx failures show "Reconnecting…" over the last list while retrying at 2, 4, 8 then every 30 seconds (`notes.load.failed` / `notes.load.recovered` in the log).

Configure Notes in the household auth file `data/household/auth/joplin.yml`
(read through ConfigService, default household):

- `data_api_url` is the private URL reachable from the backend.
- `data_api_token` is the clipper token for that Joplin profile.
- `owner` is the DaylightStation sign-in username authorized to use
  the profile. The Life household selector does not grant access.
- `sync: { url, email, password }` is for setup only; the backend ignores it.

The env vars `JOPLIN_DATA_API_URL`, `JOPLIN_DATA_API_TOKEN` and
`JOPLIN_OWNER` are a per-key fallback; the file wins. Empty strings count as
unset. At startup the backend logs `notes.config.loaded` with `source`
(`file`, `env` or `none`), `hasUrl`, `hasToken` and `owner`. When a setting is
missing the routes answer 503 and the body names the missing keys (never
values).

Run a Joplin client with the Data API enabled and sync that profile to
Joplin Server. The sync server URL and clipper URL serve different APIs.
On the prod host this is a headless terminal client run as systemd user
services; see `__docs/runbooks/joplin-headless-client.md`.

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
