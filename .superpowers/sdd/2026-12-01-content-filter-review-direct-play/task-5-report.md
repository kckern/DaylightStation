# Task 5 report: wire ReviewPlayer, update the reference doc

## Implemented
- `ReviewPlayer.jsx`: calls `useReviewPlayback(ratingKey)` and `useDirectPlayWatch` unconditionally (after the filter force, before render).
  - `pending`: `LoadingState` only, no Player.
  - `direct` and `stream`: `<Player key="direct">` with no `maxResolution` / `maxVideoBitrate`; the watch is active for both and `onFail` is `fallBack`.
  - `transcode`: `<Player key="transcode">` with `REVIEW_QUALITY` caps; `play.seconds = startSeconds` when set.
- `ReviewPlayer.test.jsx`: 7 new tests (pending, direct and stream no caps + watch active, transcode caps + watch off, fallback start position for both, onFail wired to fallBack).
- `content-filter-review-page.md`: quality paragraph now says caps apply to transcode only; new "Direct play (2026-12-01)" section (modes, reasons, 3 s timeout, watch, fallback, log events, LogsQL, review clips).
- Four existing page specs (ReviewPage.rework, .send, .station, ReviewRail) count the page's own API calls; the new metadata read broke them (43 failures). They now mock `./useReviewPlayback.js` as transcode, like their existing `useReviewClips` mock.

## RED (before implementation)
`nice -n 19 npx vitest run --maxWorkers=2 --config tests/_infrastructure/config/vitest.config.mjs frontend/src/modules/Admin/ContentFilter/ReviewPlayer.test.jsx`
-> `Tests  7 failed | 2 passed (9)` (e.g. "expected { contentId: 'plex:77', resume: false } to deeply equal { ..., seconds: 1234 }", "Cannot read properties of undefined (reading 'onFail')").

## GREEN
- Same command: `Tests  9 passed (9)`.
- Full: `... frontend/src/modules/Admin/ContentFilter __app_modules/media/media/browser/content-filter` -> `Test Files 68 passed (68)`, `Tests 1027 passed (1027)`.
  (Before the four spec mocks: 43 failed in those four files, all from the extra metadata API call.)

## Self-review
- No new hex values, no console use.
- `key` is `direct` for both direct and stream (they never switch between each other), `transcode` after fallback, so the Player remounts on fallback.
## Concerns
- The `Suspense` fallback is now redundant with the pending branch but harmless (covers the lazy import).

## Final fix wave
- `useDirectPlayWatch.attach` now sets `loadedOnce = el.readyState >= 2` and fails at once on an `el.error` with code 3/4. The watch logs the digits-only `ratingKey`.
- `reviewPlayback.js`: new reason `high-bit-depth` (in `REVIEW_PLAYBACK_REASONS`); a non-raw file with any video stream `bitDepth > 8` gets `transcode`, not `stream`. An empty or non-positive `level` is treated as missing (28 hex). 
- Tests added: already-loaded element does not fall back; already-errored element fails at once; digits-only log key; high-bit-depth; level default; MKV fixture asserts `stream` and the `video/mp4; codecs=...` probe.
- RED (new tests against the old source): 4 failed (2 watch, 2 playback); the MKV test already passed, as expected.
- Page-spec and ReviewPlayer mocks now use reason `browser-cannot-play` for transcode.
- Doc: Reasons list gained `multi-part`, `probe-unavailable`, `browser-can-play`, `high-bit-depth`, plus the code-4 sentence.
- GREEN: `frontend/src/modules/Admin/ContentFilter` + `__app_modules/media/media/browser/content-filter`: 68 files passed, 1033 tests passed.
