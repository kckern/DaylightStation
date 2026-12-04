# School Portal design and runtime contracts

The School browser composes existing learning programs through a surface, activity metadata and a layout frame. Pedagogy and authorization stay with each program's server services. This reference describes the installed browser contracts; it does not imply deployment or content enrollment.

## Surface and layouts

`browser/portal/SchoolSurface.jsx` exports `SchoolSurfaceProvider` and `useSchoolSurface`. A provider accepts `surfaceId`, `deviceId` and `density` (`touch` or `compact`), measures its containing element, and supplies bounds, an overlay root, a resource store and a School API client. Device identity belongs to that mounted surface. Nested providers reuse the house theme rather than layering another theme over an activity.

`SchoolActivityFrame` exposes `title`, `identity`, `header`, `navigation`, `progress`, `actions`, `feedback`, `onBack`, `onDone` and children. Layout names are `workspace`, `focus`, `split`, `media` and `board`. The frame keeps headers and actions outside its bounded scrolling body. Supply `contentLabel` when the body needs a named keyboard stop for scrolling, as in the rewards gem list. Card Ladder owns a workspace frame and reflows its choices and controls to the containing width. Sentence Ladder uses the split frame’s navigation slot. The rail and activity share one scroll region and stack when the frame narrows.

`SchoolDialogFrame` provides the standard dialog header, close action, content, status and footer. Term, rewards and the teacher book logger use its underlying `SchoolDialog` with their own activity frame headers. The shared dialog mounts in the surface overlay, moves focus inside, wraps Tab and restores focus to the opener. It can show pending status and keep focus on the panel while the close action is disabled. The standalone rewards dialog uses the browser’s native modal and carries its School theme into the document body.

Shared buttons and selects inside an activity frame draw keyboard focus inside their bounds. Primary buttons use light and dark bands so the focus indicator stays visible against the filled surface and clears the edge of a scrolling pane.

`SchoolButton` and `SchoolSelect` wrap the house UI controls. Button variants are `primary`, `secondary`, `choice` and `plain`; controls preserve native props, refs, form submission and existing classes. `activation="press"` owns touch-down activation and suppresses the matching release click. Existing explicit pointer handlers remain valid. Busy buttons disable activation. Semantic `--school-*` roles resolve to the house `--ds-*` palette at the surface boundary. Instructional art, board and currency colors remain domain-specific.

## Activity metadata and ownership

`browser/activities/activityManifest.js` is the browser source for activity labels, layouts, aliases, capabilities, availability and launch requirements. `programs.js` remains a compatibility facade. `SchoolActivityHost` maps root workspace activities to their renderer. An activity with `ownsFrame` composes its own shared frame. The host wraps other activities in the declared frame. Unavailable renderers present a visible return action.

| Family | Presentation owner |
| --- | --- |
| Home | Home-owned workspace frame |
| My Progress | Report-owned workspace frame |
| Print | Workspace frame owned by the printable catalog |
| Subjects and Library | Workspace frame owned by each shelf |
| Catalog | Workspace frame owned by the catalog |
| Lesson notes and worked examples | Reader-owned workspace with a persistent continuation action |
| Quiz and basic flashcards | Runner-owned focus frame, including the embedded chapter quiz |
| Typing Tutor | Exercise-owned focus frame |
| Geography shelf | Shelf-owned workspace frame |
| Chess units, lessons and board | Course-owned workspace frame with container-sized board |
| Geography drill and learning checks | Runner-owned focus frame |
| Adaptive tutor | Tutor-owned workspace frame |
| Rich flashcards | Program-owned workspace frame |
| Gratitude | Program-owned workspace for typed and preschool reflection |
| After-school debrief | Program-owned split frame with a stacking progress rail |
| Reels and Rubik's Cube | Program-owned media and workspace frames |
| Card Ladder | Workspace frame owned by the program |
| Sentence Ladder | Split frame owned by the program |
| Book log, economy bank, companion readalong | Program-owned workspace and media frames |
| Agenda, treasure/rewards, launch card and preview | Portal shell, scoped overlays and self-service composition |
| Reading session and media lesson | Their existing independently mounted widget providers |
| Material audio and video | Shared media frame with persistent audio transport and a video overlay |
| Teacher | Shared workspace frame, learner tools and scoped editor dialogs |
| Admin review, work sessions, planning and virtual console | Shared admin header, scrolling body and separate action slot |

The manifest includes composed widgets and overlays as well as root renderers; it is not permission to instantiate every entry through `SchoolActivityHost`. Writing is explicitly unavailable. `useSchoolActivityState` gives the workspace one active activity; clearing an obsolete activity lane cannot clear its replacement.

Report links name a program and instance through `/school/program/:program/:instance`. Opening such a route requests a fresh server launch. URLs and manifest requirements never reconstruct grants or authorize a learner. Existing launch validation still checks learner and required grant fields before mounting.

Catalogue launch choices require both a render verdict for the current screen and a browser renderer for the module type. Returning from an activity reloads the lesson for the current learner and checks the screen verdicts again. The activity frame provides a return action if a launch still reaches an unavailable screen.

Portal launches also retain the local mount-confirmation protocol. `LocalMountCommit` wraps the declared activity host inside the activity’s actual render condition, so a launch answers true only after React commits its shell. It does not certify domain readiness, completion or credit. Cancelled, superseded, expired or unmounted requests cannot install a late activity; learner-generation checks remain in force after asynchronous reads. Self-service code uses are settled through the existing opaque mount receipts and bounded acknowledgment retries. The scoped transport propagates acknowledgment cancellation to its fetch signal while retaining the legacy response envelope for standalone callers.

## Reads, writes and realtime

Use `useSchoolApi` or the feature hooks in `runtime/useSchoolFeatureApi.js` inside a surface. Feature facades retain endpoint and grant semantics while using the supplied transport. Standalone legacy API exports remain compatibility entry points. See [failure policy](./failure-policy.md) for response envelopes, causal GET generations, resource states, bounded retention, cancellation and safe diagnostics.

`useSchoolResource` owns read state; `useSchoolInvalidation` coalesces School/State Gates events and repairs on visibility and websocket reconnect. It removes listeners and pending timers on cleanup. Keys include effective surface/device, learner and query identity. Rewards and agenda share a ring-gates read within the same surface, while preserving each field's last successful verification time. Refresh failures keep useful data visibly stale. A cached response never grants credit, launches protected work or authorizes a purchase.

Teacher writes are single-flight from the first activation, settle busy state after thrown failures and ignore UI callbacks after teacher changes or unmount. Resources created by a request, such as marked-sheet object URLs, still have explicit disposal independent of those callbacks. Catalog, print and geography failures expose retry and remain distinct from valid empty collections.

`useSchoolCommands` owns one command dispatcher with surface activation, physical key mapping, IME and modifier guards, input policy and priority. Modal commands take priority over the background activity. Passive scanner, composition and stall observation retain their specialized owners.

## Durable work, economy and media

The browser advances tracked work after durable acknowledgments. Rich flashcards display opening, failed-open and unrecorded-review states; retries retain the card. Reels derive learner and reel from a current grant, validate authored item ids and correctness on the server, and require persisted prerequisite attempts before stage progression. Media and optional speaking remain participation evidence rather than invented mastery.

Capture generations invalidate pending microphone permission after cancellation or unmount. A late stream is stopped before recorder construction. Preview audio, tracks, timers and object URLs have explicit owners and cleanup.

Material playback reports natural completion separately from player clearing. Closing a player cannot manufacture completion. School records learning evidence through its existing services; [economy](../economy/economy.md) owns pricing, payouts, balances and ledger writes. The debrief labels weekly earnings preview as a weekly preview rather than claiming that an unrelated balance change was earned by that debrief. Playback uses the public playback capability and existing media lesson/session services; the Portal does not introduce a second media engine.

## Adding or changing an activity

1. Add metadata and required launch fields to the manifest; mark unsupported delivery unavailable.
2. Keep authorization and evidence recording in the existing server owner. Add an adapter to the root host or the appropriate independently mounted widget owner.
3. Compose a frame and shared controls, use container bounds and semantic tokens, and register commands through the scoped dispatcher.
4. Use scoped API/resource hooks, explicit status/error/retry behavior and event invalidation. Define cleanup for acquired resources and pending writes.
5. Verify durable acknowledgment, learner changes, exit, touch/keyboard behavior and a constrained host. Use the isolated Portal fixture for viewport, overlay and focus checks.

## Screen audit and verification

| Surface | States to include in a design review |
| --- | --- |
| Card Ladder | Course and stage selection, recognition, matching, copy and typing, listening and speaking, dictation, practice assessment, feedback and completion |
| Sentence Ladder | Repetition, recording, dictation, interpretation, review with audio and completion |
| Entry and return | Locked keypad, agenda, learner pickers, launch readiness, refusal, identity and print confirmation, return after completion |
| Browsing | Home, subjects, library, course and lesson catalog, printable catalog, material detail, player and locked next chapter |
| Programs and routines | Quiz and flashcards, tutor and learning check, geography, chess, typing, gratitude, debrief, reels, cube, reading, bank and rewards |
| Teacher | Student selection, review and corrections, ladder records, reading and logging, enrollment, assignments, milestones and reporting |
| Administration | Review sign-off, session lineage, plan changes, simulated devices and print captures |

Check the four boundaries independently. A narrow screenshot can verify spacing and hierarchy. Keyboard and touch interaction need browser checks. A print dialog needs screen checks, while the output needs a rendered PDF checked at its paper size. Fixture saves and simulated devices can verify UI routing and feedback. Real printer output, camera input, media streaming and installed device behavior require their respective hardware or service environments.

Send screenshots of changed views to Astra for critique. Recapture after a visual correction, especially for overflow, token contrast, disabled controls, keyboard focus and confirmation states. Keep sighted and assistive labels aligned with what the action does.

### Reviewed flows and evidence

The local review captures are under `/private/tmp/daylight-school-review`. The directory names below identify browser fixtures or PDF proofs from this pass. They are working files outside the repository. The routines, dimensions and checks in this section are the durable record. A fixture capture demonstrates the presented state with its recorded inputs. Device-specific behavior needs a separate run on the device.

| Flow | Design findings addressed | Local capture directories |
| --- | --- | --- |
| Card Ladder entry and stage selection | Kept course, stage and assessment choices readable, with a visible way back and distinct loading, unavailable and retry states. Distinguished weekly dictation practice, completion and adult help. A failed launch focuses the recovery action, which stays in place during reconnection. Practice setup opens on its heading and Back returns focus to the action that opened it. Practice launch keeps focus on the selected action while the request runs and after a failed start. | `card-launch`, `card-menu`, `card-open`, `card-launch-reconnect`, `card-launch-dictation-labels`, `card-menu-dictation-labels`, `card-practice-focus`, `card-menu-navigation`, `card-result-dictation-labels`, `card-dictation-end-dictation-labels` |
| Card Ladder recognition and matching | Kept the prompt and response controls together, tested six-match boards and separated answer feedback from progression. | `card-flip`, `card-match-six`, `card-feedback` |
| Card Ladder written responses | Kept answer entry and Check reachable during typing. A save failure shows the submitted answer beside retry. Keyboard selection in the word picker uses one Tab stop, and a failed drill keeps the selected words and focus on the action that started it. The error sits beside the retry action, and touch screens show tap guidance. Word-list retries retain focus and pass it to the recovered list or picker. Recognition uses a neutral badge, while mastery retains its green badge and stars. | `card-entry`, `card-tiles`, `card-focus`, `card-dictation-end`, `card-word-keyboard`, `card-drill-focus`, `card-words-recovery` |
| Card Ladder audio and recording | Kept playback and microphone actions visible, with explicit recovery from unavailable or failed audio. | `card-listen`, `card-mic`, `card-speech` |
| Card Ladder save, assessment and results | Preserved attempts during retries and separated assessment, print and completion actions. Resending a typed or selected response keeps the original answer visible. The retry stays in place and retains keyboard focus during the request and after another failure. Repeated activation sends no duplicate request. From the completion card, opening optional practice, new words or dictation keeps focus on the initiating control and leaves the next agenda action available. The pending label replaces the shortcut visually without moving the controls. On short screens the compact recovery layout fits the choice grid and Exit above the save footer. The assessment reports printer submission, duplicate suppression and on-screen retry. A failed progress read preserves printer confirmation and requires a fresh check before more assessment actions. The refresh action keeps focus while pending. A successful refresh moves focus to the assessment heading, leaving printing as a separate choice. Printing keeps the action focused during submission and returns focus to the heading on confirmation, so a repeated Enter cannot reprint. A refusal keeps focus on the retry action. When printing starts from the launch card, the confirmation stays above the card actions, and reprinting uses secondary emphasis. | `card-save-recovery`, `ladder-assessment`, `ladder-print-outcome`, `assessment-print-focus`, `ladder-assessment-refresh`, `assessment-refresh-focus`, `card-result` |
| Card Ladder missed-skills review | Kept explanations and resolved-question credit visible until the focused exercise opened. A failed handoff returns focus to its retry action. Finishing the focused review presents the checked assessment state before routine cards resume. Continue cards remains a visible secondary action even while assessment progress is checked. | `ladder-review-recovery`, `ladder-review-result`, `card-review-continue` |
| Sentence Ladder entry and repetition | Kept the prompt and playback controls in view with clear progress and recovery. Verified all four modes with 15 progress pips each and Play visible at 320×480. Retrying the day load keeps keyboard focus and action positions steady while the status changes. Leave for now stays available, and repeat activation does not start another request. | `sentence-entry`, `sentence-repeat`, `sentence-controls`, `sentence-rail-wrap` |
| Sentence Ladder recording | Separated recording replay from prompt-and-recording comparison. Prioritized saving, recording again or retrying a save according to the state. Verified that Chromium’s native recorder creates a nonempty upload from a synthetic microphone and that the save can be retried after a simulated outage. | `sentence-record-review`, `sentence-recording-recovery`, `sentence-native-media` |
| Sentence Ladder dictation and interpretation | Removed empty model rows during listening, kept copy prompts aligned with the learner’s input, and made interpretation comparison readable at narrow widths. | `sentence-dictation`, `sentence-interpretation`, `sentence-speech-recovery` |
| Sentence Ladder history, save failures and completion | Kept the learner’s work visible alongside recovery. Across all four rungs, resending keeps focus on the same save action, retains the work and suppresses repeat requests. Recording recovery keeps the take while resend is pending. Distinguished review, completion and blocked progression. Starting the next day keeps the active control focused in both the day header and completion card. If the day advances and its sentences fail to load, focus moves to a message that identifies the successful rollover. Try again reloads the sentences without starting another day. A server-confirmed course completion leads with Course complete. Final-rung credit for the assigned sentences confirms completion on the same day, even on a device that could not run every mode. Reopened completed courses omit the empty progress counter. Review opens on its heading, keeps focus on a history retry, and then moves focus to the loaded day or empty result. Returning to study preserves focus set by the rung and otherwise restores the Review control. If sentence audio fails after a typing rung gains focus, Submit stays within the visible exercise pane. Saved recording playback keeps focus during fetch and retry, transfers it to the native audio control when ready, and returns it to retry after a decode failure. Kept device requirements readable and revealed the focused answer and Submit in a short exercise pane. | `sentence-history`, `sentence-review-focus`, `sentence-recording-playback`, `sentence-save-recovery`, `sentence-complete`, `sentence-course-completion`, `sentence-course-reopen`, `sentence-device-needs` |
| Launch and identity interstitials | Made the destination and next decision explicit through keypad, learner confirmation, preview, readiness and refusal. Moved learner switching into the shared dialog, with keyboard paging, focus restoration and visibly distinct names. Preserved entry-specific actions on multi-activity cards, made overflowing lesson details reachable by keyboard, and verified focus during a keypad outage retry. School startup distinguishes a learner-list outage from an empty roster or invalid activity link. Retry keeps keyboard focus in the same panel, restores a valid saved learner after recovery and ends unverified saved activity launches. Reviewed code-free opening, unavailable and unrecognized learner states. Connection failures offer an in-place retry that retains keyboard focus and suppresses duplicate requests. Back to School stays available while requests are pending. The learner badge can truncate long names on narrow screens so the visible breadcrumb and separator have space. | `keypad`, `doors`, `interstitials`, `launch-preview-states`, `school-profile-picker`, `home-learner-names`, `launch-entry-actions`, `keypad-retry-feedback`, `startup-recovery` |
| Catalogue lesson entry and return | Preserved nearby lessons on failure, checked device availability before offering launch, and reloaded the same lesson after exit when still available. Keyboard focus follows level headings on descent and returns to the prior tile on ascent. Availability retries keep the action in place and preserve focus during the request. Activity types remain visible while availability changes. | `catalog-recovery`, `catalog-readiness`, `catalog-return`, `catalog-navigation-focus`, `catalog-readiness-focus`, `activity-unavailable` |
| Quiz and learning-check results | Put the score and next action first, distinguished missing scores from incorrect answers, and moved optional reflection into a shared dialog. | `quiz-results`, `reflection`, `probe-feedback` |
| Home and program browsing | Reviewed the learner rail, agenda, practice shelves, library cards, material detail and audio/video transport. Pending subject, collection, chapter, and episode requests show a text status above their placeholders. Chromium verified that the placeholders stay static when reduced motion is enabled. A failed collection lookup gives a retry instead of displaying an empty collection. Retry keeps the button in place, then focuses the first loaded work or the empty-state text. Chapters and episodes share the same retry action and restore focus to the material heading. Compact chapter lists give each row the full width so the title stays clear of its duration. Verified keyboard acknowledgement of new feedback, readable verdict labels, and separation of the board’s visible assignment count from the server’s day-completion verdict. Retry pins have their own outline and restart marker, and browser buttons name the assignment status. The term dialog can return a scrolled calendar to today and resets its visible idle countdown during use. Verified that keyboard focus reveals the video transport while pointer shortcuts preserve focus. | `home-actions`, `home-feedback`, `agenda`, `agenda-more-due`, `agenda-retry-mark`, `term-idle`, `deck-shelf-revised`, `books`, `materials`, `shelf-loading`, `collection-recovery`, `material-recovery`, `material-player`, `material-keyboard` |
| Other learner activities | Reviewed instruction, feedback, continuation or recovery for geography, chess, typing, tutor, gratitude, debrief, reels, cube, reading, bank and rewards. | `geography-hierarchy`, `chess-outlines`, `typing-feedback`, `tutor-result`, `gratitude-actions`, `debrief-revised`, `reels`, `cube`, `readalong`, `bank-focus`, `rewards-keyboard` |
| Progress and teacher workspace | Verified recoverable progress filters, provisional accuracy labels and visible prerequisites for unavailable follow-up practice, and keyboard navigation in the responsive curriculum map and list. Reviewed the teacher queue, lesson setup, ladder records and report tools. In the book scanner, the manual entry action stays above the camera preview, and keyboard focus follows the switch between camera and ISBN entry. A Chromium synthetic camera verified live video and track cleanup. A generated EAN-13 video carrying ISBN 9780140328721 exercised the browser decoder and handed that ISBN to the book lookup in all four fixture sizes. On the short screen, compact metadata and spacing keep the first reader’s status above the pinned Save action. When permission is refused with the manual entry action focused, focus advances to the ISBN field. The dialog’s Close action retains focus if it already had it. | `log-book-camera`, `log-book-barcode`, `progress-filters`, `progress-follow-up`, `progress-history-navigation`, `teacher-queue`, `teacher-course-editors`, `ladder-records`, `teacher-reports` |
| Administration and installed-screen simulations | Reviewed the bounded workspace, session lookup and print captures. Migrated curriculum editing and grading sign-off to shared actions, and checked the planner search and verdict at narrow widths. Standardized simulator actions and kept submitted bubble answers alongside their form column labels. Reviewed reading and lesson transitions through simulated screens. Dismissible lesson notices are ready for keyboard confirmation when the screen has no focused control. An existing focus stays in place. The screen-host remote input bridge consumes Select only when Dismiss is focused. During TV checkpoint submission, directional input retains the submitted selection and rewind becomes available again when the answer can be retried. The checkpoint consumes directional and Select actions from the remote input bridge until it closes, keeping those inputs away from underlying controls. | `admin-workspace`, `admin-shared-actions`, `session-inspector`, `virtual-console`, `virtual-shared-actions`, `tv-reading-results`, `tv-lesson-interstitials`, `tv-lesson-notice-focus`, `tv-lesson-remote-select`, `checkpoint-pending-input`, `checkpoint-remote-capture` |
| Print entry, confirmation and status | Preview and print have distinct controls. Worksheet, allowance and request retries share a focus-preserving recovery panel. A successful retry focuses the recovered content. An unknown allowance uses Send print request until the allowance is verified. Print, approval and denial submissions keep their action focused, and completion moves focus to the confirmation. Teacher queue refresh also confirms that stale requests were reverified. Batch outcomes name each failed worksheet. Learners can jump past request history to the catalog and see pending requests and recent decisions. | `print-confirmation`, `print-recheck-focus`, `batch-results`, `batch-readable`, `print-history`, `print-browse`, `print-browse-jump`, `print-pending-first`, `print-refresh-feedback`, `teacher-print-decision`, `print-catalogue`, `print-requests-recovery` |
| Worksheet PDFs | Checked US Letter margins, matched column alignment, writing lines, page numbers and continuation headings. Confirmed space after double-letter option markers and removed a one-question spill page from the bilingual short-answer proof while keeping the writing lines. Named continuations repeat the learner name beside the page count. A second proof with three-line mixed-script questions kept both answer lines with each question and cleared the footers. The two-page reference worksheet was rerendered with the embedded Noto Sans KR font. The adapter used the Brother’s advertised capabilities to encode both pages as 300 dpi, 8-bit grayscale Letter URF. Both pages were decoded back through CUPS and reviewed for the transport proof. The two-page OMR fixture’s form map matched the pinned coordinates exactly. Its decoded URF differed from the PDF raster by at most 0.12 points at the center of 24 bubble regions, and its QR decoded to the expected value. Astra flagged missing identification on detached OMR pages. The renderer now places the document title and available learner name above the content margin on bubble-sheet continuations. The revised proof preserved page count, bubble coordinates, and QR coordinates exactly. A Korean–English OMR proof embedded Noto Sans KR for the title and learner name on both pages. Long display titles use the reserved title line and can truncate to keep the learner name, date, and divider clear. The name and date each have a bounded field so longer localized values can shorten independently. | `catalogue-worksheet`, `worksheet-korean`, `worksheet-continuation`, `worksheet-proof-current`, `worksheet-proof-rerun`, `worksheet-proof-wrapped`, `worksheet-urf`, `omr-urf`, `omr-continuation`, `omr-continuation-korean`, `omr-long-learner`, `worksheet-detached` |
| Receipts and reports | Rendered proofs for result and makeup receipts, agenda receipts, report cards, transcripts, syllabuses and certificates. | `result-receipts`, `makeup-receipts`, `thermal-agenda`, `report-card`, `transcript`, `syllabus-print`, `certificate-print` |

The Ladder and recent recovery fixtures exercise 320×480 and desktop widths, with intermediate sizes where the controls wrap. The rendered worksheets use 612×792-point US Letter pages. The full School browser suite includes the debrief layout checks. Worksheet pagination, coordinates and continuation labels also have renderer tests independent of the visual review. Astra reviewed the rendered states during this pass, including follow-up captures for changes to label meaning, focus outlines, clipped actions and print layout.

- Run `npm run test:file -- __app_modules/learning/school/browser` for browser-side behavior and the debrief layout checks. The latter use Chromium.
- Run `npm run test:file -- __app_modules/learning/school/server/rendering tests/isolated/rendering/school/golden` for PDF rendering, page raster comparisons and exact bubble coordinates.
- Run `npm run audit:ui` and read the School result independently of the repository-wide result.

Physical printer output, the live microphone and camera, and the installed screen’s media and input behavior remain separate device checks. The print API, printer adapter, simulated peripherals and screen playback suites passed 301 tests with local loopback enabled. The Mac’s configured queue list was empty, but local IPP discovery found the kitchen Brother HL-L2460DW. The actual School adapter reported idle, accepting jobs and no blocking reasons. The printer default is US Letter, two-sided long-edge. The adapter’s IPP Validate-Job request accepted the URF format without creating a print job. With a full worksheet ticket, the printer rejected the proposed sides attribute and accepted the retry without it. Duplex remained encoded in the raster header. The test intercepted Print-Job locally. A connected Android tablet and Shield were visible through ADB with both displays off when checked. ADB resolved browser links on the Shield to its Fully kiosk. Running an isolated lesson there requires bringing that kiosk into use. No physical print or live lesson was exercised. The School UI token guard passes with 793 reviewed legacy hits. The per-file allowance was lowered to the counts observed after migration. The repository-wide UI audit reports separate Life and Media violations.


The final full School browser run passed 3,838 of 3,840 tests. Two tests asserted before an asynchronous effect completed. Both assertions now wait for the corresponding effect, and all 71 tests in the affected files passed on rerun. The final PDF rendering and golden-page run passed all 262 tests. All 145 capture directories referenced by the twenty review rows currently contain a screenshot or PDF.

### Installed hardware checks

Use test learner data and one worksheet proof to verify these flows on the installed devices.

| Check | Evidence to record |
| --- | --- |
| Shield remote and media | Open a test lesson, pause at a checkpoint, select and confirm using the physical remote, then resume playback. Verify that the focus outline is visible from the normal viewing distance and that actions stay within the checkpoint. Open an expired-session notice and dismiss it with the remote. |
| Microphone and speaker | Record a short test phrase, replay it, at least once replay the prompt and the recording together, and save the test take. Check audible playback and a recoverable permission refusal. |
| Book camera | Scan the ISBN from a physical book, confirm the decoded title and reader list, then repeat with camera permission refused and use the typed ISBN path. |
| Printer | Verify that the app reports submission, collect the Letter proof, and compare margins, continuation headers and answer lines with the PDF. When testing a marked bubble sheet, scan a copy to confirm the printed marks align with its pinned coordinates. |

## Activity styling

Every child-facing Portal activity is styled from the Portal's roles, never a
palette of its own. An activity stylesheet owns layout; colour and motion come from:

| Need | Use |
| --- | --- |
| Page, panel, rule, text, muted text | `--school-bg`, `--school-surface`, `--school-surface-2`, `--school-border`, `--school-fg`, `--school-muted` (aliases of `--ds-*`, set on `.school-surface`) |
| Selected / primary / focus | `--school-accent` (the school pack's green), ink on it `--school-accent-ink` |
| Status fills and their ink | `--school-warn` + `--school-warn-ink`, `--school-danger` + `--school-danger-ink`, `--ds-success` |
| Right / wrong on a choice | a 2px `--ds-success` / `--school-danger` edge on the normal surface, not a light fill |
| Shadows, scrims, media letterbox, text on video | `--school-black` / `--school-white`, alpha via `color-mix(in srgb, var(--school-black) 45%, transparent)` |
| Low-emphasis text (counts, index numbers) | `--ds-text-low` |
| Lesson kind (watch / practice / do / listen) | `--kind-video`, `--kind-deck`, `--kind-app`, `--kind-audio` |
| UI transitions | `--ds-motion-fast` / `--ds-motion-base` / `--ds-motion-easing` |

Buttons are the shared `SchoolButton` (`.ds-touch`). Do not repaint them with an
activity palette: that is how white text came to sit on cream buttons in the
Rubik's Cube course. Named art keeps its own colours, declared once and commented
at the top of its file: the Today board and coins (`--school-board-*`,
`--school-coin-*`, in `School.scss`'s `.school-app` block), subject icons, the
cube's plastic and sticker ink, the chess board, the reward chest, and the IME's
Korean/English identities. Teacher console styling (`teacher/`) is a separate
grown-up surface and is not held to this table; the TV-shown reading and lesson
screens (`reading/`, `lesson/`) keep their theatre palette for now.

To judge a styling change, render it: `tests/_fixtures/school/style-gallery/`
captures real activity DOM and shoots it at 1280x800 before and after.

`npm run audit:ui` scans School with a separate per-file baseline for reviewed legacy styling and passive listeners. New `portal`, `runtime` and `activities` mechanisms have no baseline allowance; native controls, raw command listeners and undefined tokens fail the gate. The original global baseline is unchanged. This ratchet intentionally leaves authored artwork, the teacher console and the TV-shown screens rather than claiming every old stylesheet has been eliminated. The 2026-11-17 Portal pass moved Flashcards, Language Reels, Chess Lessons, Rubik's Cube chrome, the rewards modal, the IME badge and the shared School notices onto the roles above (1124 to 984 reviewed hits).
