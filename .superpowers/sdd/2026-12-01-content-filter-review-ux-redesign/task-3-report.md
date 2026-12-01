# Task 3 report: active handle and nudge

Implemented: TimingStrip props `activeEdge`, `onActiveEdge`, `apiRef.current.nudge(edge, bySec)` (uses `move`, so neighbour/minGap limits apply; false when disabled or unmoved). Active handle of the part in hand has `is-active` (6 px, text-high); other handle text-mid. Drag, focus and handle keys call `onActiveEdge`. Handle arrows now NUDGE_SEC / NUDGE_BIG_SEC (imported from useReviewKeys.js). RowEditor: `activeEdge` state, `mark()` sets it, `ports.current.nudge(by)` and `.activeEdge()`; PartDraft exposes the same. ReviewPage already routed `nudge: (by) => cardPorts.current.nudge?.(by)`, no change needed. Docs updated ("Timing strip"). Harness: new state `nudge-out`.

RED: 6 failed (5 TimingStrip, 1 RowEditor) before implementation. GREEN: all pass after; full ContentFilter dir: 33 files, 441 tests passed. Command: `nice -n 19 npx vitest run --maxWorkers=2 --config tests/_infrastructure/config/vitest.config.mjs frontend/src/modules/Admin/ContentFilter`.
Updated two existing tests that asserted 0.1 s arrow steps (now 0.05 / 0.25).

Renders (looked at, cropped and upscaled): `--state default`: In handle white and thick, Out grey and thin, both inside the track. `--state nudge-out`: after O then `.`, Out is the bright thick handle, In grey, band wider by 50 ms.
Files: TimingStrip.jsx, RowEditor.jsx, PartDraft.jsx, ContentFilterAdmin.scss, TimingStrip.test.jsx, RowEditor.test.jsx, __docs/reference/core/content-filter-review-page.md, tests/_infrastructure/harnesses/cf-review-render.mjs.
Concerns: none; neighbours' handles are never active. PartDraft nudge has no dedicated test (covered by shared strip API).
