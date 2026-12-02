# Task 3 report: a screen reports its content-filter state

TDD: RED first (3 test files, 4 failures: store/contract/source/presentation absent), then GREEN.
Final: `__capabilities/playback`, `shared/contracts/media`, `content-filter` dirs: 312 files, 3689 passed (includes registrySessionSource.audience and playerSessionBridge tests).

Files: new `sessions/deviceFilterState.js` (store, notify only on JSON change), `sessions/registrySessionSource.filter.test.js`, `shared/contracts/media/shapes.filter.test.mjs`; modified `registrySessionSource.js` (decorate + subscribe), `shapes.mjs` (`validateFilterState`, optional `filter`), `videoPresentation.jsx` (publish effect + unmount clear), `videoPresentation.test.jsx`.

contentId form: `playerSessionBridge` reports `currentItem.contentId` = first of contentId/assetId/id/plex/key, and the presentation's `filterContentId` (assetId||key||plex) already carries the `plex:` prefix in practice. I publish it as-is when it contains ':', else prefix `plex:`.

Behaviour: no publish while status is loading (previous state stands); `set(null)` when no filterContentId or status none; on = mode.enabled && has edl.
Concerns: none. Note a failed fetch publishes on:false level none (screen shows it is not filtering).
