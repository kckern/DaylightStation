# Print Documents — Worksheets, Quizzes, and OMR Grading

> **Status: implemented.** Verify the active deployment separately. The full
> loop is: author a YAML source → publish → render on demand (per-student,
> per-variant) → the student answers on a physical bubble card → the card scan grades, records
> evidence, and advances the work session — with anything a machine cannot
> honestly grade routed to a person.
>
> **Requirements:** `ops:docs/superpowers/specs/2026-08-04-print-design-system-requirements.md`
> · Fix-wave plan: `2026-08-05-print-scan-rereview-fixes.md` (ops:docs/_wip/audits/2026-08-05-print-scan-rereview-fixes.md)
>
> This system supersedes nothing: the quota-based worksheet printing described
> in the [School README](./README.md#printing-worksheets-on-the-kitchen-laser-printer)
> (bank → simple worksheet PDF, page quotas, grown-up approval) still runs for
> its own use case. Print documents are the richer sibling: authored layouts,
> revisioned publishing, card-backed grading, and a session lifecycle.

---

## 1. The idea

A printout works like an app screen: **generated on demand for the current
student**, not photocopied from a master. The same document renders as one
child's quiz sheet, a sibling's differently-shuffled variant, or the teacher's
answer key — all from one published source, all reproducible from the same URL.

Worksheets and quizzes are one family with a **stakes dial** (`archetype:`).
A worksheet is lower stakes and often open-book; a quiz is tracked,
per-student, and graded. Both share the same blocks, the same renderer, and
the same card machinery.

Answers ride the **physical OMR card** (official Chatsworth bubble cards,
5 choices × 50 rows), not the page: a card-backed sheet prints the questions
and choices but **no fillable bubbles** — the letters and choice text keep
their exact positions, only the mark-target ink is withheld, so an answer can
never land somewhere the scanner will not look. Hand-graded sheets print
bubbles for on-page marking.

Cards are expensive, so they are **shared**: several documents can occupy one
card at different row offsets, and a sheet's printed question numbers ARE its
card rows (a sheet covering rows 7–12 numbers its questions 7–12; a write-on
question that consumes no row prints no number at all — two numbering systems
on one page is exactly the sheet-to-card confusion the design exists to
prevent).

For enrollment-issued work, a settled card is currently reused at its next
untouched row until row 50. A lesson that would cross row 50 starts a new card;
completed rows are not reclaimed. Continuation worksheets say **REUSE THE SAME
ANSWER SHEET** and print the exact row range so a learner does not consume
another physical sheet unnecessarily. The allocation model can already attach
several documents to one card across subjects and courses; the current issuing
policy merely waits for the previous allocation to settle. The configurable
many-to-one policy is specified in [§5.1](#51-configurable-answer-sheet-reuse).

---

## 2. Authoring: the source document

A source lives under `data/content/school/catalog/documents/` as
`school.document-source/v1` YAML. It is the ONE place answers may appear —
publishing strips them.

**A document is the class; a published revision is the object.** That is why a
source is authored on the catalog shelf and not in `print-documents/`:
`catalog/documents/` is where authored document *classes* live — the same
shelf as the `school.learning-document/v1` files, which are authored classes
too — while `print-documents/` holds only machine-written artifacts
(`published/`, `derived-banks/`, `allocations/`).

The two schemas share that shelf without colliding, because each system
identifies its own files positively rather than by elimination:
`YamlLearningContentRepository` matches a learning document by its
`documentId` (a print source has `id`, never `documentId`);
`YamlPrintDocumentRepository.list()` admits a file only when its `schema` is
`school.document-source/v1` or the hand-authorable `school.document/v2`.
`school-docs validate <dir>` applies the same rule, reporting anything it
skipped as belonging to another system.

```yaml
schema: school.document-source/v1
id: arts/creature-identification/quiz-1     # hierarchical taxonomy id
subject: arts                               # must match the id's first segment
topics: [popular-culture, creature, identification]
seed: 80426
target: [letter]
archetype: quiz                             # or worksheet — the stakes dial
title: "Creature Identification — Quiz 1"
header:
  instructions: "Mark your answers on your bubble card."
fit:
  policy: flow                              # flow | one-page | fill | prefer-one-page
  typeScale: standard                       # standard | young
blocks:
  - type: question
    key: pk1
    bankId: arts/creature-identification/creature-identification-medium
    select: 6                               # bank-select sugar: 6 seeded picks
```

- **Ids are taxonomy paths** — 1–4 kebab-case segments
  (`subject/course/slug`). A flat slug is still legal. When a `subject:` field
  is present on a hierarchical id, it must equal the first segment;
  contradiction is a validation error, not metadata. Source files nest under
  their id's path
  (`catalog/documents/arts/creature-identification/quiz-1.yml`).
- **Blocks** are the closed set from the learning-document system (rich text,
  math, figures/assets, insets, lists, wordbank, matching, cloze,
  short answer, essay, questions with inline choices or bank-select,
  multi-select, true/false, scan/media action codes) plus layout controls
  (dividers, spacers, page breaks). Wordbank/matching orders are
  seeded-shuffled; cloze blanks are fixed-width atoms.
- **Bank-backed paper delivery is declarative.** Compact `school.course/v2`
  packages with `medium: paper` and `grading.gate: omr` project
  `delivery: paper` onto their lesson units. Session offers route those banks
  to worksheet issuance regardless of subject; other bank lessons remain
  screen-delivered.
- **Question figures are frozen stimuli.** A `school.question-bank/v2` item may
  name one `{type: asset, ref, alt}` stimulus. Issuance snapshots the reference
  and worksheet construction emits prompt, asset, then OMR response inside one
  question fragment. Answer choices remain ordinary text/inline math, so the
  physical row mapping is unchanged.
- **Physical-book help is distinct from question provenance.** A unit may carry
  `studyReferences: [{role, title, pages, section}]` with one primary physical
  book range and up to two useful alternates. The lesson card renders these as
  “Reference if needed”; it does not claim that the original parallel-practice
  questions were copied from those pages. A v2 item may carry the corresponding
  `{title, pages, section}` as `reviewReference`. Issuance freezes it without
  printing it beside the question, and a missed-question receipt repeats it as
  the learner's targeted review location. Existing `source` remains audit
  provenance and the legacy receipt fallback.
- **A worksheet example explains the sheet, not the subject.** The physical
  books remain the teaching source. A unit may add one to three authored
  `worksheet.examples`; issuance selects at most one whose `appliesTo.concepts`
  intersects the questions drawn for that sheet. The example must ask a real
  representative multiple-choice question, display the choices, show one to
  three short reasoning steps, and name the correct choice. It is frozen into
  the worksheet instance, so a reprint cannot silently acquire a later
  explanation. On paper it is one indivisible compact inset: question,
  one-line choices, then numbered reasoning plus answer. It stays with the
  following question and is not a second lesson card.

  ```yaml
  worksheet:
    examples:
      - id: place-value-worked-example
        title: Worked example
        appliesTo:
          concepts: [place-value]
        question:
          type: multiple_choice
          prompt: In 364, what value does the digit 6 represent?
          choices: ['6', '60', '600']
        solution:
          steps:
            - The digit 6 is in the tens place.
            - Six tens equal 60.
          answer: '60'
  ```

  `appliesTo` may be omitted for a stable orientation example on a cumulative
  worksheet. An answer that is absent from `choices`, vague demonstration copy
  instead of a question, more than three reasoning steps, or unsupported
  example fields is a publication error.
- **Fit** is decided by measurement, never streaming. Four policies:
  `flow` paginates at normal density with no shrinking; `one-page` must fit —
  density falls back to compact, and a document still overset at compact is
  REJECTED with a structured overset amount rather than printed;
  `prefer-one-page` tries normal, then compact, and only spills (at compact,
  never rejecting) if neither reaches one page — this is the **default for the
  `worksheet` archetype** (an archetype preset, like `header`'s
  name/date/scoreBox defaults; an explicit `fit.policy` still overrides it),
  for documents where one page is strongly preferred but not worth refusing a
  render over; `fill` balances and then grows into leftover page space.
  `typeScale: young` enlarges glyphs *and* leading for early readers.

  `fill` does two things, in order. First it **balances**: placement runs a
  second time against a soft per-page target, ending a page when stopping lands
  closer to that target than adding the next fragment would. The hard page
  ceiling still governs every fit decision, so the target only ever starts a
  page early — and the balanced result is adopted only if it produced the same
  page count, so balancing can never make pagination worse. Then it **grows**:
  answer spaces expand first, each to its own `maxPt`; any space still left is
  shared among `fillAfter` fragments, capped per share at
  `theme.pagination.maxFillGrowthPt` (32pt normal, 22pt compact).

  That cap is the point. Uncapped, a sparse last page dumped all its slack into
  one or two gaps and produced page-tall voids between questions. Capped, the
  leftover simply stays as blank space at the bottom of the page — trailing
  white space is preferred over an oversized interior gap.
- **Shuffles are edit-stable**: derived from `(seed, variant, block key)`, so
  editing one block never reshuffles its neighbours, and variant N is a
  different-but-deterministic shuffle of the same content.

## 3. Publishing: revisions and derived banks

`school-docs publish <file>` (or the same transform in-process) splits a
source into:

- `published/<id-path>@<rev>.yml` — the answer-free `school.document/v2`
  document. Validation rejects an `answer`/`answers` key anywhere in a
  published document; a document that *could* hold an answer is one that can
  print it on a learner's sheet.
- `derived-banks/<id-path>@<rev>.yml` — the answer-bearing question bank for
  anything the source declared inline (absent for a purely presentational
  source; a bank-select document's answers stay in the external bank it
  references).

`rev` is a **9-hex content hash** of the validated source. The store is
**append-only**: republishing an unchanged source is an idempotent no-op;
different content at an existing `<id>@<rev>` path is refused outright. Prior
revisions are retained forever — a card printed last month still grades
against exactly what it printed.

**TeX pre-flight.** Before the write, `PublishPrintDocument` renders every
inline `$…$` in the published document through the same MathJax the sheet
renderer uses (`1_rendering/school/documents/texLint.mjs`, `lintTex`) and
refuses the publish with `INVALID_DOCUMENT_TEX` if any segment fails. The
lint recognises exactly the spans `measure.mjs` would hand to MathJax (shared
grammar in `inlineGrammar.mjs`; a `$x$` inside bold, code or a cloze passage
is literal to both). Publish runs before card allocation in the issue path,
so a bank's TeX error is a refusal ahead of the ledger, not a failure at the
printer after the learner's rows are claimed. Authoring note: in a JavaScript
string a TeX `\_` must be written `\\_` — `'\_\_\_'` reaches the bank as
`___` and MathJax reads a bare underscore as a subscript (the 2026-09-15
mastery-bank incident). The elementary-math generator's bank audit runs the
same lint, so a regenerated course cannot carry one.

### Enrollment-issued worksheet instances

An agenda or result-receipt QR does not render directly from mutable lesson
YAML. `IssueDocument` first creates an immutable
`school.worksheet-instance/v1` record bound to learner, enrollment, lesson,
profile, bank revision, selected item ids, prompts, evidence locators, visible
options, correct option identities, A–E letters, document revision, Student
No., and answer-sheet rows. Reprints resolve that snapshot, so later question
bank edits cannot change paper already issued or its grading key.

**The instance is also the grading roster.** For a unit with a `bank` and no
`document`, the sheet holds a *sample* of the bank — so the instance's
`itemIds` is the only correct denominator, and the only correct list of
questions a grown-up can still be asked to mark. `SubmitPaperWork` and
`GradeSubmission` both read it via `worksheetInstanceRoster()`
(`2_domains/school/questionBankV2.mjs`), taking `itemIds` as authoritative and
`questions[].itemId` only as a repair fallback. Reading the live bank back
instead scored a perfect ten-question paper out of however many items the bank
holds today, and queued the never-printed remainder as work nobody could ever
clear — pinning the session at `awaiting_review` permanently. A session with no
instance on file (a legacy screen-path hand-in) still marks against the bank.

The authored course and banks remain content under
`content/school/curriculum/`, and the authored print-document sources under
`content/school/catalog/documents/`. Published documents, derived banks, and
physical card allocations live under `content/school/print-documents/`, which
holds nothing else; the learner/enrollment-bound worksheet-instance records
live in the household school application data. These are runtime records, not
curriculum source.

Moving a source file never invalidates an artifact: allocations, worksheet
instances, and published filenames all key off the document's `id`, never its
path.

### Teacher history and artifact lineage

A teacher history view is a **read-only projection of one work session**, not
a new print request. The projection joins the append-only session events with
the issued worksheet instance, its exact published document revision, answer
evidence, assessment revisions, and artifact recipe. It must not
allocate an OMR card, republish a document, alter a grade, or create an
artifact merely because someone opened the record.

`school.teacher-session/v5` is the browser contract for that projection. It
returns human taxonomy (subject, course, module, lesson), a named assignment
with the frozen questions, item-level assessment evidence, and an artifact
lineage. It also returns explicit UI capabilities for grade correction, launch
preview, companion recovery, another attempt, and manual settlement. Internal
ids remain links between records; they are never the title shown to a teacher.

Every newly issued worksheet artifact uses `school.session-artifact/v4`. Its
YAML records the linked session or sessions, complete source document, frozen
render context, OMR mapping, parent lineage, and an integrity hash over those
semantic inputs. No PDF is retained. A composed worksheet is one shared recipe
linked to every included session; it is never reconstructed as several
individual worksheets. The hash uses the same durable OMR allocation shape the
manifest stores (`cardId`, `recordId`, and `rowRange`); transient allocation
status is not part of the recipe. Readers retain compatibility with the brief
v4 writer bug that hashed an issuance-time `status: live` field without storing
it, so those immutable artifacts remain readable without rewriting history.

Settlement result receipts use `school.session-artifact/v3`. Before the
thermal job is sent, the rendered PNG and the complete result-document input
(including its timestamp, learner context, score, question marks, feedback,
and action codes) are captured immutably. The printer receives those retained
PNG bytes, so **Open original receipt** and a subsequent reprint refer to the
same object the child was handed — viewing teacher history never renders or
creates an artifact. `result_receipt_captured` links the receipt to its session
without placing it in the worksheet issue/reprint list; `result_receipt_reprinted`
records a separately authorized physical dispatch.

Teacher history can also offer **Open frozen replay** for a v3 receipt. That is
a new compatible rendering of the frozen `sourceDocument`, clearly labelled as
a replay; it never replaces, overwrites, or claims to be the retained original.
An adult grade adjustment or retraction creates a new non-printing
`result-correction` receipt artifact, parented to the previous receipt, and
leaves the original result and original paper untouched. Legacy records retain
their legacy/exact availability label and are never silently restyled.

When an OMR scan first advances its session to `graded`, School also retains an
immutable rendered machine result. Its input includes the row-count score and
each question's scanned mark and verdict. This image is generated from grading
evidence; it is labelled as a rendered result, not a photograph of the card.
Retention failures are logged without undoing the recorded grade.

The same rule applies to a systematic bank regrade. It first appends corrected
attempt evidence; only when all of a session's immutable graded roster can be
accounted for does it append a deterministic effective-grade correction through
the normal reward-aware adjustment path, which captures a parented corrected
receipt. Sessions with a later manual adjustment or incomplete evidence are
reported as skipped rather than guessed at.

Worksheet availability is `regenerable`: opening, thumbnailing, postviewing,
or reprinting projects the recorded YAML through the current rendering engine.
The replay supplies `historicalCard: true`, the recorded Student No., and the
recorded starting row, so a GET cannot allocate or reuse an answer card. A
legacy v1–v3 manifest falls back to its retained PDF only when its referenced
source can no longer be resolved; new worksheet writes never create PDF files.

Viewing a worksheet record is pure and does not backfill or mutate its YAML.
The worksheet's semantic identity is stable while typography and safety cues
such as the identicon may improve with the renderer.

Every future assignment and feedback/result rendering should bind an immutable
render specification (document or feedback inputs, creation time, and medium). A grade
correction appends a new assessment/feedback artifact and leaves the original
assignment artifact untouched. Printing that feedback remains a separate,
explicit action.

### Composed daily worksheets

A daily worksheet is a **single flowed document**, not a stack of individually
rendered PDFs. It has one name/date header, continuous question numbers, and
one shared physical OMR card. Each lesson begins with a full-width lesson card:
the real subject SVG, a subject/course/topic breadcrumb, lesson title, quiet
print-book citation, and question/mastery metric. A `Read:` line appears only
when the course supplies a real learner-facing section locator or printed page
range; sidecar EPUB filenames, chapter-file numbers, and generic text such as
"assigned section" never reach a child. The component lesson instances remain
immutable; composition only creates a new print artifact that scopes their
question ids by section.

When a `prefer-one-page` worksheet genuinely spills after compact fitting, the
renderer balances whole question fragments across the resulting pages. It
therefore avoids a small final orphan question while preserving the sequence;
a substantial question may still begin a page on its own when moving it would
create a worse break.

The allocation persists each section's exact row range and session/lesson
ownership beside the card record. A scan can therefore be repeated while the
card is in progress: nonblank rows become evidence immediately, a completed
section advances only its own session, and the card remains live until every
allocated row has an answer. A document exceeding the 50-row OMR capacity is
split into sequential parts, each with its own card.

For safe proofing without issuing an enrollment, use the same composition core
from the CLI:

```sh
node tools/cli/school.mjs worksheet compose \
  --lesson science/molecules-ted-gray/molecules-ch01-house-built-of-elements \
  --lesson science/molecules-ted-gray/molecules-ch02-power-of-names \
  --profile upper --seed friday --out /tmp/friday.pdf
```

`--lesson` and deterministic `--sample subject/course:N` may both be repeated.
This preview writes only the requested PDF; it does not create an enrollment,
worksheet instance, published revision, allocation, or OMR card record.

For a real multi-lesson issue, `POST /api/v1/school/lifecycle/worksheets/compose` accepts
`{ "sessionIds": ["…"], "issuedBy": "teacher-id" }`; `issuedBy` must pass the
teacher gate (a grown-up listed in `teachers:`). The operation creates (or reuses) the immutable per-lesson
instances, publishes one composed document per 50-row card, persists each
section's row ownership in the allocation, and appends the corresponding
issue/reprint event to every participating session. This is the production
entry point for an agenda or teacher-selected subset; its teacher stamp and
authorization are checked server-side and it does not introduce a second, packet-only grading
record.

The teacher console obtains its checklist from
`GET /api/v1/school/lifecycle/learners/:learnerId/printable-sessions?window=today`.
That endpoint filters out terminal, media-only, and document-backed sessions;
the compose endpoint validates the same bank-only constraint again before it
can dispatch paper.

**Renders are published-first.** Every render lane that can pin a revision —
the HTTP route, the tracked-quiz issue path, and the CLI's card mode —
resolves the published artifact; the raw source only renders when the
document has never been published (proofing a draft) or through the CLI's
plain proof render. This matters because a card allocation records the rev it
rendered, and a scan later resolves that exact rev: a source that drifted
from its published artifact would otherwise mint a "phantom" rev no scan
could ever serve.

**Worksheet YAML is retained; PDF bytes are not.** Before dispatch, School
archives the render recipe containing the artifact id, capture kind, source
document, issue context, session/learner/unit lineage, and worksheet/card
allocation. The current renderer produces the PDF on demand for printing,
download, thumbnails, and postviews. Its output digest is response metadata,
not durable artifact identity.

The teacher session inspector exposes the manifest and a current-render PDF,
plus a separately labeled postview that overlays later grades/corrections.
Server-side reprint uses the same runtime projection and records its dispatch
receipt under the original artifact id.

Postview is a derived view and requires a one-use
teacher grant scoped to `artifact.postview` plus that artifact id. Its presence
cannot mutate the artifact recipe or the session evidence.

## 4. Rendering: varieties, keys, variants

The renderer produces Letter PDFs in the **modern workbook** aesthetic
(Atkinson Hyperlegible, four text styles, normal/compact densities), with
name/date lines, a score box for point-bearing documents, page furniture
(x-of-y footers carrying the card number when card-attached, duplex
gutters), and vector QR codes
for any action block whose token was minted at issue time.

**Non-Latin scripts.** The house fonts carry Latin only. `measure.mjs`
keeps a `SCRIPT_FALLBACKS` table — one row per script (`script`, a coverage
`pattern`, the theme `fontKey`) — and any inline text run containing a listed
script is set in that script's face, while Latin runs keep the house font.
Today's one row is Hangul (U+1100–11FF, U+3130–318F, U+AC00–D7AF) → Noto Sans
KR (OFL), the themes' `hangul` face. The font is a third-party asset, not in
the repo: it is installed at `<media>/vendor/fonts/noto-sans-kr/` by
`npm run install:assets`, and the theme entry carries `root: 'vendor'`.
`rendering/documents/vendorFonts.mjs` resolves it against the directory
composition injects (`vendorFontDir`, from `ConfigService.getMediaDir()`; also
the process default). If it is absent, a document with no Hangul still renders
(pdfkit loads lazily) and a Hangul one throws `MissingVendorAssetError` naming
`npm run install:assets`; a `school.vendor-font.missing` warn logs once.
Adding a script = one table row + a font entry under the same key in
`workbookTheme` and `documentPdfTheme` (+ a manifest entry for the file); fonts are not
configured in YAML. The swap happens where runs are built
(`measure.mjs#withScriptFont`), so measurement and drawing agree. Bold and
italic Hangul print in the regular weight. Header text (title, subtitle,
instructions) is drawn outside the run grammar and must stay Latin.
Unit tests render with a committed stand-in face (`vendorFontStandIn.mjs`);
`tests/live/adapter/korean-font-installed.test.mjs` asserts the real font's
glyph coverage and embedding, so a Korean worksheet cannot silently print
`.notdef` boxes.

**The thermal receipt target is a separate font-resolution path** —
`DocumentReceiptRenderer.mjs` draws with node-canvas, not pdfkit, so
`measure.mjs#withScriptFont`/`SCRIPT_FALLBACKS` do not reach it.
`documentReceiptTheme.fonts.hangulFamily`/`hangulFontPath` register the same
Noto Sans KR face there (from the vendor dir; a Hangul receipt with the font
absent throws the same install error), and every prose font string in the theme is a
CSS-style family list — `'... "Roboto Condensed", "Noto Sans KR"'` — which
node-canvas resolves per-glyph the way a browser does, so Latin still draws
in Roboto Condensed and a Hangul run falls through to Noto Sans KR in the
same string. This is what keeps a card-ladder agenda card's deck title from
printing tofu (fixed 2026-09-23; `DocumentReceiptRenderer.hangul.render.test.mjs`
covers it) — the two rendering targets had drifted, and adding a script to
one does not add it to the other.

**Which archetypes get alternating gutters — and what actually prints.** The
3-hole-punch gutter alternates side by page parity (mirror margins) for the
`worksheet` archetype only (`DUPLEX_ARCHETYPES` in `RenderPrintDocument.mjs`).
Every other archetype — `quiz`, `infopage` — reserves the gutter on the **left
of every page**; v1 legacy documents draw no gutter at all.

That decision travels with the render: `execute()` returns `duplex`
(`true` / `false` / `null` for v1), and `IssueDocument` and
`ReplaceLostAnswerSheet` pass it to `printPdf({ duplex })`.

> **⚠️ The per-document choice no longer reaches the paper.** `duplex: false`
> is currently a **no-op**. Sidedness is supplied by the printer's own
> `sides-default`, applied to every job, and the adapter cannot opt a single
> job out: this firmware rejects the IPP `sides` attribute at *any* value —
> including `one-sided` — so there is no way to request single-sided for one
> document. See [`README.md` → Printing → Duplex](./README.md) for the
> measurements.
>
> With the device set to `two-sided-long-edge`, a multi-page `quiz` or
> `infopage` prints double-sided with its gutter fixed to the left of every
> page. **This is a comfort loss, not a correctness problem** — see
> *Punch clearance* below before treating it as a defect.

**Punch clearance: the base margin already covers it.** These documents are
loose-leaf; three-hole punching is an archival afterthought, not the primary
use. And the gutter is not what keeps holes out of content:

| | points | inches |
|---|---|---|
| `page.marginPt` — applied to **both** edges | 54 | 0.75″ |
| `furniture.gutterPt` — added to **one** edge | 18 | 0.25″ |
| Outer edge of a standard ¼″ hole centred ½″ in | ~45 | ~0.625″ |

`contentBox` builds `contentLeftPt = page.marginPt + leftPt` and
`contentRightPt = pageWidth - page.marginPt - rightPt`, so the 54pt base margin
is present on the gutter-less side too. A punch reaching ~45pt from the edge
still clears content by ~9pt. What the gutter buys on the bound edge is
breathing room from the rings, not hole clearance.

So a fixed-gutter document printed double-sided loses 18pt of binding-edge
comfort on its versos and nothing else. Do not "fix" it by reverting the device
to single-sided; that costs twice the paper on every worksheet to buy comfort on
archived quizzes.

The layout rule itself is unchanged: a `worksheet` is built for double-sided
binding, `quiz` / `infopage` are not. If perfect archival binding is ever wanted
for them, adding an archetype to `DUPLEX_ARCHETYPES` is cheaper than it sounds —
`contentBox` returns an identical `widthPt` either way (recto reserves left,
verso reserves right, both give up the same room), so mirroring reflows nothing
and repaginates nothing; only `xPt` changes. The care needed is in OMR: bubble
coordinates shift on verso pages and `formMap` drives grading, so the
zero-tolerance coordinate assertions in
`tests/isolated/rendering/school/golden/golden.test.mjs` must be re-verified,
not regenerated.

Two **varieties** exist at the request level:

- **`omr`** — card-backed. The sheet carries a compact outlined **Student
  No.** identity box in the same top row as Name and Date. A continuation adds
  `REUSE THE SAME ANSWER SHEET · ROWS 7–12` above the same number. It prints
  **no on-page bubbles**: the student reads the sheet and marks the physical
  answer sheet.
- **`hand`** — hand-graded. Bubbles print on the page; no card, no
  allocation, nothing tracked.

**The teacher key is a render mode, not a separate document**: the identical
student pages plus appended dense answer pages (namespaced entries — bare
numbers for questions, `Fill-in (passage N): blank n:`, `Matching:`). The
fit/pagination decision is computed identically with or without the key, so a
key can never disagree with the sheet it answers. `teacher=1` asks for the key
and needs no secret (see §9, trust model) — on the GET for a bare key read, in
the `POST /print/render` body when the key combines with a card mint
(`freshCard=1&teacher=1`).

**Variants** are per-student shuffles of one document (variant 0 unmarked;
variant 1 prints as "Form B", etc.). `retake=1` mints a fresh card at the
learner's next unused variant — a retake is never the memorizable duplicate
of the first sheet, and consumed variants (even on released records) are
never reissued.

## 5. OMR cards and allocation

The physical card is the sheet's identity. Card ids are **random 7-digit
numbers** ("like a uuid" — never sequential), student-bubbled into the
card's ID columns. Multi-mark rows are legal (select-all-that-apply grades as
an exact set); a double mark on a single-select row grades *ambiguous* and is
queued for a person to look at — **except for the eraser signature**
(2026-08-22 policy), which is credited outright:

- **Two marks, one of them correct, earn full credit.** A child who erases
  one bubble and fills another often leaves enough graphite for the reader to
  see both — that reads as an eraser, not a guess.
- **Everything else about a multi-mark row still holds for review, never
  guessed at** — except where the rows beside it explain the extra marks
  ([Neighbour bleed](#neighbour-bleed-2026-11-09)) or `scan.ambiguousFallback`
  is `incorrect` ([Scan settings](#scan-settings-scan-in-the-household-schoolyml)). Three or more marks never earn credit, even when one of them
  is correct. Two marks where *both* are wrong never earn credit. Marks
  covering **every available choice** never earn credit regardless of count —
  this is what stops a true/false row (only two choices) from being
  auto-credited by the rule above: marking both options *is* marking
  everything.
- **The credit is bounded per sheet:** at most `max(1, floor(rowCount / 5))`
  rows on any one card may be credited this way, spent in question-number
  order so the cap is deterministic. A row that would otherwise qualify but
  finds the budget already spent falls through to the review queue exactly
  like an ordinary ambiguous row.
- **Strictness is archetype-driven.** A `worksheet` (low-stakes practice) is
  graded leniently; a `quiz` (and `infopage`) is strict — the cap is 0, so a
  quiz's double-marks are never *eraser*-credited and hold for review, exactly
  as before this policy existed, unless neighbour bleed resolves them or the
  fallback scores them.

**Order of resolution:** eraser leniency first, then neighbour bleed on the rows
that are *still* ambiguous, then the configured fallback on whatever is left.

A row this rule promotes is recorded as `correct` with a `leniency: 'eraser'`
marker carried through to the verdict sheet (`gradedBy: 'engine-leniency'`
there, distinct from a plain `'engine'` verdict) — auditable, never silent.

#### Neighbour bleed (2026-11-09)

A dark bubble in the row above or below can show through and read as a faint
extra mark on the row between. After the eraser rule has run, a **single-answer**
row still ambiguous (`multiple_choice` / `true_false`) with several marks is checked against
the sheet's **raw marks** on the rows immediately above and below (row ±1,
looked up across the whole card, so a neighbour owned by a different record
counts):

- If every mark but **exactly one** is explained by a neighbour's mark in that
  same column, the row is graded as if that one unexplained letter had been
  given. It carries `bleed: 'neighbour'`, `resolvedLetter`, and the raw marks
  in `given` for audit; these markers are also stored on the verdict-sheet
  entry and the attempt's `provenance`. Any other pattern (zero or two-plus
  unexplained marks) is left alone and falls to the fallback below.
- It is strictly additive: a two-mark row that contains the key is
  eraser-credited first, even if its key letter is shared with a neighbour.
- A corrected-sheet retake never keeps bleed credit: such a row goes to a
  grown-up, like an eraser row.
- It never spends the eraser budget, runs on every archetype (a `quiz` stays
  strict about *eraser* credit but still resolves bleed), and never touches a
  `multi_select` row.
- **Known failure mode.** The rule is conservative but cannot see intent: if
  the child's true answer happens to equal a neighbour's letter *and* a stray
  mark is present, the stray is the single unexplained letter and the row
  resolves to it. This is documented and covered by a test; the raw marks stay
  on the record so a grown-up can audit.

Log: `school.print.scan-bleed-resolved` (info) with `row`, `given`,
`resolvedLetter` and the `neighbours` that explained the rest.

#### Scan settings (`scan:` in the household `school.yml`)

Config is cached at boot: restart (or reload household config) after editing.
Invalid values fall back to the defaults with a warning.

| Key | Default | Meaning |
|---|---|---|
| `leniencyRowsPerCredit` | `5` | Eraser budget is `max(1, floor(rowCount / N))` per sheet (worksheet only). `1` credits **every** eligible two-mark row that includes the key, which also **doubles a blind guesser's odds** on double-marked rows. |
| `ambiguousFallback` | `review` | What a row still ambiguous after eraser leniency and bleed becomes. `review` queues it for a grown-up and prints a "grown-up needed" slip. `incorrect` scores it `incorrect` with `ambiguous: true` (stored on the verdict-sheet entry and the attempt's `provenance`), **no** review entry and **no** slip. |

Trade-off of `incorrect`: the child is never stalled waiting on an adult, but a
genuine eraser smudge on a spent budget costs a point instead of a look. The
`ambiguous: true` marker keeps these rows auditable and countable. Log:
`school.print.scan-ambiguous-scored` (info), per row, with `fallback`.

Every card-backed render writes (or reuses) an **allocation record** at
`data/content/school/print-documents/allocations/<cardId>.yml`:

```yaml
- recordId: arts/creature-identification/quiz-1@632002966:v2:1-6
  cardId: '9251793'
  rowRange: {start: 1, end: 6}
  documentId: arts/creature-identification/quiz-1
  rev: 632002966
  seed: 80426
  variant: 2
  learnerId: learner4
  sessionId: ws_abc123        # when issued by a tracked-quiz session
  rowItems:                   # the row→item mapping ACTUALLY printed
    - {row: 1, itemId: sneasel-evolution, itemType: multiple_choice}
  renderedAt: '2026-08-05T15:12:28.097Z'
  status: live                # live → satisfied | released | superseded
```

Rules the record system holds to:

- **The record is the sheet's identity.** `recordId` is deterministic
  (`<docId>@<rev>:v<variant>:<start>-<end>`); the same render context always
  names the same record, so reprints reuse rather than duplicate. A reprint
  of a *satisfied* record (the teacher pulling a taken quiz's key up to
  grade) reproduces it idempotently; a same-id request whose context actually
  differs (seed, learner, or row mapping) is refused with the reason named.
- **Row collisions are refused** against any live record on the card,
  regardless of learner. Rows of a settled (satisfied) record may legally be
  reallocated — a card is reused once its prior claimant is done.
- **`rowItems` is the drift guard.** A bank-select block's selection depends
  on the external bank's size; if that bank mutates after printing,
  re-derivation at scan time would grade a mapping the paper does not carry.
  The persisted mapping is authoritative; disagreement refuses the record
  (`ALLOCATION_ROW_MAPPING_DRIFT`) rather than grading wrong answers
  confidently.
- **Released records never recycle physical rows.** Release cancels the live
  claim, but marks may remain on paper; later allocation starts after every
  historically occupied or quarantined row.
- A tracked-quiz issue that fails after allocating (fit rejection, printer
  jam) logs the orphaned card loudly and best-effort releases it, so retries
  land on a clean slate instead of burning cards forever.

### 5.1 Configurable answer-sheet reuse

`Student No.` identifies one **physical answer sheet**, not one document,
course, subject, or work session. Internally this identity should be treated as
an `answerSheetId` even though the printed label remains `Student No.` to match
the purchased form. A worksheet instance remains independently identifiable by
its immutable document/allocation record.

This makes the relationship intentionally many-to-one:

```text
Student No. 7651208

Civilization worksheet       rows 1–6
Mathematics worksheet         rows 7–14
Science quiz                  rows 15–20
Civilization retry            rows 21–23
```

There is no grading ambiguity in this arrangement. Each allocation retains its
learner, document revision, worksheet instance or work session, answer mapping,
and non-overlapping row range. The scanner resolves each marked row through its
owning allocation, so documents on the same card may belong to different
subjects and courses. A card must never contain allocations for different
learners.

The issuing policy is configurable at the household level:

```yaml
answer_sheets:
  reuse: until_full
  capacity: 50
```

Supported policy values:

| Policy | Behavior |
|---|---|
| `never` | Mint a new answer sheet for every worksheet. |
| `after_scan` | Reuse only after the previous allocation settles. Retained for explicit legacy configurations. |
| `school_day` | Reserve all of a learner's worksheets issued during the local school day on one answer sheet when they fit. |
| `until_full` | Keep one active answer sheet across subjects, courses, and days until the next whole worksheet would exceed its capacity. This is the production default. |

Allocation invariants apply in every mode:

- Reserve each row range atomically; concurrent issue requests cannot claim the
  same rows.
- Never split one worksheet across answer sheets. If the next worksheet does
  not fit in the remaining rows, atomically mint a successor before allocating
  it. Once that successor is delivered, the predecessor's unused tail is
  permanently skipped and allocation never returns to it.
- Never overwrite, reclaim, or renumber a range that reached the learner.
  Remediation uses the next untouched rows when they fit.
- A range that **never reached paper is not occupied.** The issue path
  allocates before it renders, and a render or print failure orphans the
  record (`release`, `deliveryState: cancelled`, rows still blank on the
  card). The card's occupied-through row is computed over records that were
  delivered, so the next allocation lands on those rows again; a retry of the
  identical render context re-arms the cancelled record in place (same
  `recordId`, back to `live`/`pending`) rather than appending a second record
  with the same id. Only the tail is reclaimed: a cancelled range below a
  delivered one stays a gap, because allocation never returns below the
  highest delivered row. A card whose only records were cancelled was never
  in the learner's hands, so it is not their card and a fresh id is minted.
- A reprint reproduces the original answer-sheet number and row range exactly.
- Multiple outstanding (`live`) allocations may share a card only in
  `school_day` or `until_full` mode, only for the same learner, and only at
  non-overlapping ranges.
- Progressive rescans grade newly completed live ranges and ignore unchanged,
  already-recorded answers. Changed answers on a settled range and marks in
  unallocated rows remain diagnostic events rather than silently replacing
  evidence.

The learner-facing language must make physical-sheet reuse explicit without
using the implementation term OMR:

- First allocation: **START A NEW ANSWER SHEET · ROWS 1–6**
- Later allocation: **KEEP USING THE SAME ANSWER SHEET · ROWS 7–14**
- Agenda summary: **TODAY'S ANSWER SHEET · Student No. 7651208 · Use rows
  7–20 today**

Every learner-facing page repeats three redundant identity cues: the
deterministic versioned 5×5 monochrome identicon, `Student No.`, and the row
range. The same physical answer sheet always has the same icon. A successor has
a different icon as well as a deliberately distant number. The icon is a
human continuity/change cue only; it is not scanned and nothing is added to or
marked on the purchased OMR card.

In the worksheet header, those cues read left to right as `Student No.`, the
identicon, then the seven digits. Keeping the icon immediately before the
number makes it read as part of that number's identity rather than as a symbol
for the label.

New seven-digit numbers remain globally unique and must differ from their
predecessor at both ends, differ in at least four digit positions from every
concurrently active number, and differ in at least 8 of 25 identicon cells from
the preceding icon. Generation is bounded and fails the issue loudly rather
than weakening those rules.

### 5.1.1 Answer-sheet identity scan protection

Identity protection runs before document resolution, grading, attempt writes,
session transitions, or remediation. It queries delivered live worksheets for
the learner:

- one physical Student No. across all live worksheets proceeds normally;
- two or more physical Student Nos. holds every new scan from either sheet;
- changed activity on a historical sheet with a delivered successor is held;
- an identical re-feed is an idempotent no-op.

Each hold preserves the canonical SHA-256 fingerprint, decoded marks including
multi-marks, raw card and rows, candidate worksheet records, row-overlap rank,
and reason. Similarity can explain candidate order; it never selects a
worksheet or releases a grade.

Roll out explicitly in household `school.yml`:

```yaml
answer_sheets:
  reuse: until_full
  capacity: 50
  scan_protection:
    mode: shadow # off | shadow | enforce
```

Use `shadow` until the legacy audit is clean and shadow logs have no unexplained
matches. In `enforce`, the School panel says: **Two answer sheets are active.
Ask a grown-up to check this scan.** The teacher console shows a separate
answer-sheet pairing queue (not the item grading queue) with both icons,
numbers, worksheet titles, ranges, timestamps, and original marks. Each case
names the child and says why it was held in words (two sheets out at once, or
an already-replaced sheet), never the reason code or raw ISO time. A grown-up
may confirm the scanned allocation, ordinally reassign a compatible contiguous
window, or request a redo without a grade (a refused redo shows its reason
under the button, as confirm and reassign do). Reassignment preserves blanks and
multi-marks, records `manual-wrong-card-reassignment` with the exact row map,
and quarantines the accidentally marked source rows until verified erased or
superseded by a clean reprint.

For `school_day`, reuse is compared in the household's local timezone. A future
agenda-batch reservation may reserve all advertised ranges together so print
order cannot change them. For `until_full`, the allocator may append
work as it is issued, but the same atomic reservation rule applies. The agenda
may therefore point several course worksheets at one answer sheet while every
worksheet and result receipt still carries enough identity and row information
to be understood if separated from the agenda.

### 5.1.2 Wrong-worksheet attribution recovery

When a learner marks one worksheet's answers in another worksheet's row
window, the repair is not a grade adjustment. None of the accidentally graded
worksheet's answers are trustworthy, including any answer that happened to be
correct. Recovery therefore preserves the machine scan as incident evidence
while removing every one of its attempts from effective progress:

- an `evidence_invalidated` session annotation names all affected attempt ids;
- append-only invalidation attempts point back to each original attempt, so
  report cards and progress projections omit the originals without deleting
  them;
- the intended worksheet is credited only from a grown-up-confirmed mark
  sequence, through ordinary human verdicts—not by inventing answer values;
- an `evidence_attributed` annotation records source and target session, card,
  rows, item ids, marks, actor, and reason;
- an unworked remediation is abandoned and its allocation released;
- the obsolete physical card is retired only after it has no live allocations.

Retirement stamps every allocation record with `cardRetiredAt`,
`cardRetiredReason`, and `cardRetiredBy`. A retired Student No. is excluded from
reuse and every later marked scan reports a dead/retired card before document
resolution or grading. Printer-confirmed historical issues may be backfilled
with `deliveryState: delivered`, the original confirmed issue timestamp, and
the actor who confirmed it; this does not reopen or rewrite settled work.

The guarded recovery route is preview-first:

```text
POST /api/v1/school/lifecycle/recoveries/worksheet-attribution
```

The request names the source, intended, and remediation sessions; old and
current Student Nos.; source and target rows; human-confirmed A–E marks;
reason, actor, idempotency key, and optionally the expected replacement range.
Omit `apply` (or set it false) to verify the entire plan without a write. An
apply invalidates the source, credits and settles the intended worksheet,
abandons the retry, retires the old card, then creates a normal full-size
replacement session for the source unit. It deliberately carries no
`remediationOf` or `remediationItemIds`, so issuance selects the full worksheet
instead of only previously missed questions. The idempotency key binds all
annotations and the replacement session, allowing a retry to finish an
interrupted recovery without printing or crediting twice.

### 5.2 Lost answer sheets

A lost answer sheet is **superseded, never deleted or reset in place**. Settled
allocations remain immutable evidence. Only work whose allocation is still
`live` is printed again, on a newly minted Student No. and fresh row ranges.
Each old record links to its replacement with `supersededReason:
answer-sheet-lost`, the replacement card and record ids, the reporting teacher,
and the timestamp.

Loss recovery is a teacher-console write guarded by the normal teacher gate on
the reporting teacher's id. It is available in two forms:

- `POST /api/v1/school/lifecycle/answer-sheets/:cardId/lost` performs the
  replacement immediately.
- `POST /api/v1/school/lifecycle/answer-sheets/:cardId/lost-ticket` mints a
  15-minute, one-use School QR for that specific card. Add `?format=png` to
  receive a rendered QR slip rather than its JSON description. Scanning the QR
  performs the same replacement and revokes the token after success.

The QR is not a permanent teacher credential. Teacher authorization is checked
when the card-specific token is created; the opaque token then carries only
that narrow, expiring authority. A child who finds an old replacement QR cannot
use it for another card or after it has succeeded or expired.

Replacement is committed one allocation at a time. The new worksheet must
render and physically print before its old live record becomes superseded. If
the printer fails, the just-created replacement allocation is released and the
old allocation remains scannable. If several live worksheets shared the lost
card and printing stops partway through, successfully printed replacements stay
valid while a later recovery attempt handles only the still-live remainder.

## 6. The print API

`GET /api/v1/school/print/<id-path>` — the id is the full taxonomy path
(`…/print/arts/creature-identification/quiz-1`). Returns the PDF inline
(filename from the slug), with `X-School-Print-Allocation` (the card record
summary) and `X-School-Print-Warnings` headers. This GET is a **plain proof
render**, safe to bookmark, refresh, and share a link to — repeating it never
mutates anything.

**Card-minting renders are `POST /print/render`, not the GET (punch 5b).**
Minting or spending a card is a mutation, and a mutation does not belong on a
GET, whose URL lands in browser history, proxy access logs, and `Referer`
headers. The GET 400s
(`{ error: 'card-minting renders require POST /print/render' }`) if it sees
`card=` or `freshCard=` in the query string; those two (plus everything else
the GET accepts) move into the JSON body of
`POST /print/render: { id, variety, learnerName, learnerId, card, freshCard,
startRow, date, rev, variant, retake, teacher }`. Both routes render through
the same shared logic, so the allocation semantics below are identical either
way — only the transport differs.

**`GET /print/<7 digits>` is a card lookup**, and stays a GET — it is a pure
read, not a mint. The card number is the one thing printed in large digits on
the sheet in a child's hand, so it is enough by itself: the path resolves the
card's newest usable allocation and reproduces its exact sheet (adoption
semantics — the record's rev/variant/rows/learner govern; `teacher=1`
works on top for its key, same as the plain-document GET). An unknown card
404s with Hamming-1 live near-miss suggestions, the same courtesy a
mis-bubbled scan gets. Bare 7-digit *document* ids are reserved at validation
time so the shape can never be ambiguous.

| Param | Meaning | Where |
|---|---|---|
| `variety=omr\|hand` | **default `omr`** — card-backed (the main mode) unless `hand` is asked for | GET or POST |
| `learnerId=` | whose sheet. **Required for quiz-archetype omr renders** (or an explicit `card=`) — without it two siblings would share one sheet identity. Worksheets may stay anonymous; teacher renders are reads and stay exempt | GET or POST |
| `teacher=1` | append the answer key. A bare teacher-key read never mints | GET or POST |
| `rev=` | pin a 9-hex published revision (default: latest published) | GET or POST |
| `variant=0..999` | per-student shuffle variant | GET or POST |
| `card=NNNNNNN` | reproduce (or extend) a specific physical card | **POST body only** |
| `startRow=1..50` | with `card=`: attach this document at a row offset (card sharing) | **POST body only** |
| `freshCard=1` | force-mint a new card | **POST body only** |
| `retake=1` | fresh card at the learner's next unused variant; rejects all explicit identity params | GET or POST — retake alone doesn't carry `card`/`freshCard` |
| `learnerName=`, `date=` | prefill the header lines | GET or POST |

**Sheet identity is automatic and stable.** A bare `variety=omr` render
reuses the document's newest usable record (live before satisfied, filtered
to the learner when given) and only mints when none exists — refreshing a
bookmarked URL never burns cards, and the same URL keeps producing the same
sheet, including after the scan settles it. Adopting a record pins its
rev/variant/rows/learner; explicit `rev`/`variant` are rejected in that mode
because the record, not the query string, is the identity.

Gates, so identities cannot be dodged or swapped:

- Quiz + no learner + no card → 400 ("quiz sheets are per-student").
- Quiz + a `card=` that carries **no usable record for this document** (a
  fabricated or mis-typed number, or a released card) → 400 demanding a
  learner, with or without `startRow` — attach-new stays legal for
  worksheets and identified learners.
- `card=` + a `learnerId` contradicting the record's → 409
  `CARD_LEARNER_MISMATCH` (with an honest message when the record is
  anonymous), never a silent identity swap.
- Store invariant refusals (row collisions, illegal transitions) → 409 with
  the invariant's own code.
- A teacher render with no existing sheet renders **key-only without
  allocating** — printing a key must never mint the sheet identity the next
  student print silently adopts. (`freshCard=1&teacher=1` still deliberately
  mints sheet and key in one go.)

Two truly simultaneous *first* prints of one document can each mint a card
(the find-then-allocate is not atomic); one strands as an uncollected live
record — recover with `release-card`. Accepted at household scale.

## 7. The CLI

`node tools/cli/school.mjs docs` (`npm run school:docs`):

- `validate <file|dir>` — parse + validate, render-free, sub-second (the AI
  repair loop's inner step).
- `publish <file>` — source → published + derived bank, append-only.
- `render <file> --out <pdf>` — the real fit/render pipeline. Flags:
  `--teacher`, `--learner-name`, `--date`, `--type-scale`,
  `--card <id> | --fresh-card`, `--start-row <n>`, `--learner-id <id>`.
  **Card mode always resolves the published document** — the file argument
  only supplies the id; an unpublished id fails with "publish first" rather
  than pinning a phantom rev.
- `reprint <instanceId> --out <pdf>` — reproduce an exact historical print from
  a persisted worksheet instance, with **no manual flags**. Reads
  `<dataDir>/household/school/records/worksheets/<sessionId>.yml` and
  derives everything the original sheet carried — learner name, issue date,
  answer-sheet number, row range, question order — from that record, so the
  reprint is byte-identical to the paper that first came out of the tray. This
  is the command to reach for when a sheet is lost, destroyed, or re-scanned
  days later; `render --card …` requires hand-assembling five flags and prints
  a silently different sheet if any one of them is wrong or omitted.

  Because the date comes from the instance's own `issuedAt`, a sheet reprinted
  later still prints its ORIGINAL date — it stands in for the paper generated
  that day, rather than claiming to be new work.

  The card banner follows the same rule: a reprint of a sheet whose allocation
  starts at row 1 (the allocator only starts a card there when it mints it)
  prints **START A NEW ANSWER SHEET** like the original did, not the **KEEP
  USING** banner a fresh render against an existing card would draw.

  It refuses rather than guessing: an unsafe instance id, a malformed instance
  file, a missing `documentRevision` (which would otherwise silently resolve to
  the latest published revision — a different sheet under the original's name),
  or an allocation that does not reproduce the instance's own recorded
  `recordId` all fail loudly with exit 1 and no PDF written. On the happy path
  it writes nothing to the allocation store: the store's identical-reprint
  shortcut returns the existing live record untouched.
- `release-card <cardId> [--rows a-b]` — allocation housekeeping.
- `list-cards [--status <s>] [--older-than <Nd>]` — every allocation record
  across every card, flattened. The read that makes `release-card` usable:
  before it, releasing a stranded card required already knowing its id.
- `audit [--status <s>]` — read-only integrity check over the same allocation
  store, for CI or cron. It walks every record and reports:

  | Check | Meaning | Severity |
  |---|---|---|
  | `missing-published-revision` | `published/<documentId>@<rev>.yml` is not on disk — the record can never be reprinted and a scan of it can never resolve | `error` for a `live` record, `warn` otherwise |
  | `missing-derived-bank` | the published revision has inline OMR questions whose choice text lives only in the bank, but no derived bank exists | `error` for `live`, `warn` otherwise; `info` when it cannot be determined |
  | `missing-bank-select-bank` | a bank-select block names a catalog bank that no longer resolves | `error` for `live`, `warn` otherwise |
  | `unresolved-row-items` | a record's frozen `rowItems` mapping references item ids absent from the resolved bank, so those rows cannot be graded | `error` for `live`, `warn` otherwise |
  | `overlapping-live-rows` | two `live` records on one card claim the same rows — the store's `checkCollision` refuses this on write, so a hit means file drift | `error` |

  **A missing derived bank is not automatically a fault.** A bank-select
  document keeps its answers in the external catalog bank and legitimately
  mints none (`publishQuestion` passes a `select` block through untouched, so
  `publishDocument` returns `bank: null`), and `mergeBank` picks those items up
  from `prepareV2Document`'s `extraItems` rather than from the repository. The
  audit only reports the absence when the published revision carries an INLINE
  `omr_response` question — whose choice text exists nowhere but the bank — and
  drops to `info` when the answer-free published document cannot settle it.

  `unresolved-row-items` asks whether an id still exists anywhere the resolver
  can reach, not whether the seeded selection would pick it again: re-deriving
  the selection keys off `bank.items.length` and would report a false positive
  for any bank that has since gained or lost an unrelated item.

  Exit code is 1 only when something at `error` severity is found, 0 otherwise.
  It calls `listCardIds`/`findByCard`/`getPublished`/`getDerivedBank` and
  nothing else — it never allocates, releases, or updates a status. Revisions
  are always looked up at the record's exact `rev`; `getPublished(id)` with no
  rev resolves to the LATEST revision, which would turn every orphan into a
  false pass.

`node tools/cli/barcode-scan-sim.cli.mjs proof <learnerId> <courseId> --out <directory>`
is the file-only lifecycle proof (formerly `school.mjs sim`,
generalized and folded into this file — see that CLI's own header comment). It
builds the learner's real agenda, scans the agenda QR, issues and renders the
enrollment-bound worksheet, submits a perfect simulated card scan, renders the
thermal result receipt, scans its next-lesson QR, and verifies answer-sheet
reuse. It writes PDFs and a `proof.yml`-equivalent JSON report; it deliberately
constructs no physical printer adapter and keeps sessions, worksheet instances,
and attempts in memory so the run leaves no learner test history. Pass
`--outcome fail` to submit a deterministic failed attempt and exercise the
complete remediation loop: locator-only review hints, a retry QR, the same
Student No., the next untouched answer-sheet rows, and a fresh worksheet
instance containing only the missed item ids with newly chosen and ordered
options. `barcode-scan-sim.cli.mjs` also has `scan`/`card`/`lesson`/`flow`
commands that drive the SAME lifecycle through persistent `--state-dir` stores
(and, opt-in via `--print`, the real laser printer) rather than in-memory
doubles — see its header comment for when to reach for which mode.

### Agenda and result-receipt language

Agenda lesson cards and worksheet results share one compact, subject-led visual
language. The subject icon establishes the visual family (for example, the
Civilization globe), while every artifact names the complete learning path:
**Subject → Course → Unit → Lesson**. A lesson action places its QR at the left
and the hierarchy, lesson description, and progress at the right; the opaque
scan token is encoded in the QR but is not printed as redundant text.
Course and module presentation is authored at three levels: the durable
`work`/`module` id, a compact `short_title` for narrow labels and progress
rails, and the full `title` for hierarchy text. Internal ids never become
learner-facing copy while an authored title exists. Displayed Unit numbers use
an explicit module `number`, otherwise `progression.module_number_start` plus
the module's authored course position; only legacy courses without either
fall back to a one-based enrollment position. This lets a calendar course
begin at Unit 35 without renumbering a learner who enrolls later.

A worksheet result also carries the learner name, local date, local time, and
Student No. in a compact identity strip so a loose receipt remains attributable.
Its bordered result panel is the visual lead: exact correct/total and earned
percentage share the first line, the pass/retry verdict follows with its icon,
and the smaller final line states the percentage needed to pass. Item checks or
X marks are vertically centered beside that summary. Two progress
scales provide both context and detail: the compact course title labels the
current unit position, while the compact module title labels the current
lesson position. The fraction counts the active segment (`1/17` on the first
unit), while solid ink still means completed and hatching means underway; it
does not record an active lesson as completed. A single-lesson unit collapses
to a compact complete/progress row instead of drawing a meaningless one-segment
bar.

**A one-unit course has no course bar at all.** Its course row can only ever
read "0 of 1" or "1 of 1" — a full-width solid track restating the unit bar
directly beneath it in different words, or an empty one telling a child they
have not finished the only thing on the card. It printed live: a solid
`COURSE 1 of 1` sitting above `READING MUSIC 29 of 53`, where only the second
is a journey, and it cost a row on paper a child reads at a glance. The rule
keys on the row's `scope`, not on the total alone, because a one-lesson UNIT
bar is a different statement — "0 of 1" there is a real not-yet — and a
producer that names no scope keeps its bar rather than losing one to a rule it
never opted into. It lives in `progressRows.mjs` beside the past/present/future
rule, for the reason that file already gives: the raster renderer and the
thermal text renderer were each filtering rows privately, which is how two
surfaces a child sees minutes apart come to disagree.

**Every thermal surface draws the same progress bar**, from one function, with
one set of theme values. An outlined track makes the empty remainder visible —
a fill with no container says "this much" and never "…out of this" — solid ink
fills it from the left, and the in-progress segment is hatched. Ticks divide
the track one per lesson, so the filled edge lands exactly on the `completed`-th
tick by construction, and they are dropped whole rather than thinned to a wrong
count once each would get fewer than a legible number of pixels. The label row
above reads the unit's name on the left and the child's POSITION (`16 of 23`,
not a tally of what is behind them) on the right. A hatch too narrow to hold
two stripes is omitted: on 203dpi tape it reads as printer dirt, not as a
state. Assessments up to ten items show one box per item; larger exams
switch to a compact ten-segment score bar beside the exact fraction rather than
shrinking dozens of boxes past legibility. A passing result offers the next lesson. A failed result offers
only a retry, lists hints for missed items according to the profile disclosure
policy, and never unlocks or advertises the next lesson.

The agenda and next/retry cards reuse one taxonomy component: the subject icon
anchors `Subject › Course`, the bold Unit row follows, and Lesson always starts
on its own deeper-indented row. Action
state is separate from subject identity (`NEXT UP` uses a forward marker,
`TRY AGAIN` a retry marker), and the footer uses a scan-corner symbol with a
plain-language instruction. That instruction names what THIS card's scan
actually does and comes from one place — `offerSession.nextMove`, surfaced to
the document as `next.actionLabel` — so it is composition-aware: `PRINT YOUR
SHEET` for a worksheet, `WATCH OR LISTEN` for a media unit, `ANSWER ON THE
SCREEN` for a bank, `START IT AGAIN` for a stalled video, and a program unit's
own location hint (`ON THE PORTAL`, `IN THE GARAGE`). It is never hardcoded to
"print": a card that says print but plays a film sends the child to the wrong
machine. Descriptions use compact leading so the QR and hierarchy, rather than
wrapped supporting copy, determine card height.

The worksheet lesson card deliberately uses compact course/module titles while
its lesson title remains full. When `studyReferences` exist, its reading line
begins “Reference if needed” and prints the primary physical book, exact printed
pages, and section, followed by any useful alternates. Otherwise it names the
printed text the learner actually opens: explicit unit `sourceTitle`, then the
course's `source.reader` display title, then `provenance.source` as a
bibliographic fallback. The course's pacing `source.title` is never a worksheet
reading source. Single and composed worksheets share that rule. Already-issued
artifacts remain immutable and exact reprints retain their original wording.

### Coins on paper: the worksheet's worth and the receipt's silver

A child sees on paper how school work turns into coins, before and after.
Both lines are priced by the economy (School imports no economy code; it holds
one composition-wired `EarningsQuoteClient`), and both print **only while the
catalog mode is `live`**: dry-run coins are not real, so paper never shows them.

**Before: the worksheet header.** A bank worksheet prints one caption line
under the answer-sheet badge, e.g. `Worth 2 silver` or
`Worth 2 silver · +5 silver if it finishes your day`.

- The sheet's price is `rewardFor({learnerId, unit})`, the same answer the
  Portal's "print my next sheet", the bank screen and the agenda tape's
  `Next: Math +2` show, so paper and screen cannot disagree. Its rules (what a
  sheet can be credited with, total-gain pricing, null when unclear) are in the
  [economy reference](../economy/economy.md#integration-points). An elective
  (today's section `excused` in the plan) is priced as one.
- The day bonus is added only when this sheet is the learner's **only**
  obligated section left today (read from `PlanProjection`). It is
  `ifDone({..., finishesDay: true}).dayBonus`: what turning today green would
  add (`day-met`, and `week-met` when today closes the week). It never prints
  on its own: a sheet whose own price is null prints no line at all, so a
  retry or a second sheet of a subject already done today prints nothing.
- Money on paper corresponds to payouts, not promises: the price is asked
  at print time and **again on every reprint**, so a reprint after the subject
  was done prints no worth line, and a changed price prints the new one. (An
  artifact printed before the worth line existed keeps its original layout.)
- The plan read that decides the day bonus is skipped while coins are not live
  and cut off at 2 seconds (`school.issue.worth-plan-failed`); a cut-off read
  claims no bonus and the sheet still prints its own price.
- The header measure reserves one caption line for it, so the fit trial and
  the drawn page agree.

**After: the result receipt.** Below the score panel and notes, a passed
sheet prints what the grade added, one line per earn rule whose amount rose,
then the week's running total:

```
+2 silver · Math (each day done)
+5 silver · Whole day done
25 silver this week
```

- `CloseSessionOutcome` quotes the learner's week (`quote`, the uncached
  preview) before the outcome is recorded and again before the receipt is
  built; `earnedLines(before, after)` takes the difference per rule. A line
  that only moved gems reads `+1 gem · <label>`.
- Only **earned** amounts count, on both sides: a pending line (a ring contest
  still being decided, a week under way) carries an amount nobody has been
  paid, so it never prints.
- The week quoted is the one the work belongs to (`studyDay` on the session),
  the same week a late grade's payout settles, not necessarily the current one.
- **One learner, one pricing turn at a time.** `quote → append outcome →
  settle → quote` runs per learner in order, so two sheets scanned together
  each print only their own lines and the day bonus prints once. A close that
  cannot get its turn within 5 seconds (`school.earnings-quote.turn-timeout`)
  prints its receipt without coin lines rather than wait; the print itself
  runs outside the turn.
- Nothing is quoted when no receipt is built (`program_dispatched`,
  `external_activity_assessed`, a no-print recovery).
- A failed sheet prints only the running total (a fail adds nothing). A
  re-settle or corrected receipt has no "before" quote, so it prints only the
  total, never a whole week as "+25".
- The total is the week's earnings preview (what the board calls this week's
  silver), not the unspent balance the agenda tape prints as `In the bank`.
- The legacy per-unit `You earned N coins.` line is separate and unchanged
  (and off: school work is paid by PayoutService only).

**Failure.** Every price has a **2-second** limit. A timeout, an error, the
economy not built yet (startup order) or not live means that paper prints **no
coin line** (if only the "before" quote fails, the receipt prints the total
alone); the print is never delayed past the limit. Failures log
`school.earnings-quote.failed` `{op, learnerId, error|timeout}`; a plan read
that fails while pricing logs `school.issue.worth-plan-failed` and claims no
day bonus.

### Card-ladder quizzes

`node tools/cli/school.mjs card-ladder quiz --deck <deckId|slug>` writes a
`school.document-source/v1` quiz for a lexicon deck at
`content/school/learning-catalog/documents/<deckId>-quiz.yml`: one `question`
per word with `itemId: <wordId>`, answer + three authored decoys, alternating
term→gloss (`What does **<term>** mean?`) / gloss→term
(`Which is **<gloss>** in <language.name>?`), `fit.typeScale: young`. The
header instruction and the `topics` come from the lexicon's `quiz` block
(defaults: `Not sure of a word? Open <program.title> on the Portal and review
the cards, then come back.` and `[<language>, vocabulary]`). Publish it with `school docs publish`, then
render per learner with `variety=omr`. A scanned row's attempt carries the
word id, and the card ladder folds it — id scheme, per-learner quiz, fold
rules and the reprint rule are in
[`card-ladder.md` → Printed quiz and the fold](./card-ladder.md#printed-quiz-and-the-fold-spec-8).

## 8. Scan-back: grading and the lifecycle

The scan consumer subscribes alongside the household's existing bubble-sheet
recorder (same bus topics, same decoder) — additive, never gating it. A
decoded card resolves through the allocation store; the decoded test id IS
the card id.

**A scan that goes nowhere says so.** The two events that explain "I scanned it
and nothing happened" are deliberately loud and carry their reasons:

| event | level | carries |
|---|---|---|
| `school.print.scan-unresolved` | `warn` | `testId`, `code`, `testIdCandidates` count, `answerCount` |
| `school.print.scan-awaiting-review` | `info` | `sessionId`, `recordId`, `pendingReview`, `learnerId`, `reasons`, `items` |

`scan-unresolved` is `warn`, not `debug`, because debug-level events are not
shipped to the log store at all — at debug this line was dropped entirely and
an unreadable sheet left no trace anywhere. The candidate count is what
distinguishes "the id was unreadable" from "the id was ambiguous."

`scan-awaiting-review` names `reasons` and `items` because `pendingReview: 1`
alone required reading the queue file on disk to learn *which* row stopped the
session and why. A sheet parking silently in review, with no receipt printed
and no signal in the room, is the failure mode these two events exist to make
visible.

**The grading hook.** When a Home Assistant gateway is configured for the
household, `SchoolGradingHookAdapter`
(`__backend/src/1_adapters/school/SchoolGradingHookAdapter.mjs`) fires one HA
script on each of the four terminal scan outcomes below — a signal in the
room, not just on a screen or in the log store. It does **not** fire on a
card the store has never seen, a card whose records are all retired, or a
scan that resolves to no live allocation at all (`unknownCard`, `deadCard`,
no-allocation — see the diagnostics table further down); those are not
outcomes of a resolved scan, they are scans that never reached one.
`school.yml`:

```yaml
grading_hook:
  script: script.school_graded
```

Presence of `script` is the entire enable switch — no `enabled` flag, no
score bands, no throttle knob. With no Home Assistant gateway configured at
all, or with `grading_hook` absent from `school.yml`, the hook never fires
and the scan consumer runs exactly as it did before this existed.

Dispatch is `gateway.callService('script', <service>, variables)`. A
configured `script.school_graded` and a bare `school_graded` both resolve to
service `school_graded` — the `script.` prefix is optional.

**All four terminal outcomes fire** — `graded`, `review` (awaiting-review),
`unresolved`, and `refused` — every call carrying the SAME 11 keys,
snake_case to match Home Assistant convention rather than this codebase's
camelCase. A key that doesn't apply to a given outcome still rides along as
`null` (or `[]` for the two list-valued keys) rather than being omitted, so
an HA template can write `{{ percent }}` without an `is defined` guard:

| variable | graded | review | unresolved | refused |
|---|---|---|---|---|
| `result` | `graded` | `review` | `unresolved` | `refused` |
| `learner_id` | ✓ or `null` | ✓ or `null` | `null` | ✓ or `null` |
| `test_id` | ✓ | ✓ | ✓ | ✓ |
| `session_id` | ✓ | ✓ | `null` | `null` |
| `percent` | ✓ or `null`* | `null` | `null` | `null` |
| `earned` | ✓ | `null` | `null` | `null` |
| `total` | ✓ | `null` | `null` | `null` |
| `pending_review` | `null` | ✓ | `null` | `null` |
| `reasons` | `[]` | ✓ | `[]` | `[]` |
| `items` | `[]` | ✓ | `[]` | `[]` |
| `code` | `null` | `null` | ✓ | ✓ |

\* `percent`, `earned`, and `total` are the **gradebook's own numbers** —
`RecordCardScanOutcome` surfaces the row-count `percent`/`correctCount`/
`totalCount` it just wrote into the session's `graded` event (the SAME
numbers `reduceSession` turns into `gradedPercent`, which drives pass/fail,
course grades, and the report card) onto the session object the consumer
reads, and the consumer sends those on unchanged. They are deliberately
**not** an independently computed points-based figure
(`earnedPoints`/`totalPoints`) — on a weighted worksheet (rows worth
different point values) the two disagree, and sending the points figure here
let the room announce a different outcome than the report card recorded.
`percent` is `null` only if the session bridge did not attach a number
(defensive; the ordinary path always does); otherwise
`round(correctCount / totalCount * 10000) / 100`, so it never comes through
as `NaN`.

For a composed multi-section worksheet, the hook fires **once per section**
as each section independently reaches `graded` or lands in review — every
fire carries that section's own row-count `earned`/`total`/`percent` (not the
whole card's aggregate score), because `RecordCardScanOutcome` grades and
bridges each section as its own independent session. A single-section
(legacy) card fires once, same as any other outcome.

**Home Assistant owns everything downstream of `result`.** This repo hands
over the outcome and gets out of the way; HA branches on `result` (and
whatever else it needs) to decide what happens next. There is deliberately
**no score-band → script mapping and no per-learner override in
`school.yml`** — both were considered and rejected, because either would put
behaviour in two places and force a redeploy of this repo to retune a light
or change one child's rule. A household that wants a different scene above
90%, or a distinct chime for one kid, writes that branch in the Home
Assistant script keyed on `percent` / `learner_id` — it does not belong in
this repo's config.

**The hook can never affect grading.** The consumer calls
`gradingHook.fire(...)` fire-and-forget — never awaited into the grading
path — with a `.catch(() => {})` at each call site as belt-and-suspenders
for a hook that somehow rejects outright. The adapter itself never throws:
`fire()` always resolves, to `{ok:true, ...}` or `{ok:false, error}`.

A "gateway failure" that arms the circuit breaker means **either** a thrown
error **or** a returned `{ok:false, error}` — the real
`HomeAssistantAdapter#callService` never throws at all; a downed HA, a bad
token, or a missing domain/service all come back as `{ok:false, error}`, with
no network call made in the last case. The adapter checks `result.ok` and
throws internally when it's falsy, so both shapes land in the same inner
`catch` and both count toward the breaker identically. (Before this was
fixed, only a thrown error counted — a gateway that only ever returns
`{ok:false}`, which is what the real one does, could never open the breaker
at all, and every one of its failures logged as a `fired` success.)

A circuit breaker opens after 5 consecutive gateway failures and backs off
exponentially (capped at 60s). Mechanically, a success does **not** reset
`backoffUntil` — the backoff window simply *elapses* (this is what gates the
next attempt back in), and if that next attempt succeeds, `failureCount`
zeroes; `backoffUntil` itself is never explicitly reset by a success, it is
just already in the past by the time the next failure (if any) would
recompute it. There is no deduplication and no throttle — two learners each
scoring 83% both deserve their own light, and three children scanning in
succession must all fire, so nothing here collapses or drops a repeat.

Adapter-side logs: `school.grading_hook.fired` (script + result), `.skipped`
(reason `not_configured` or `backoff`), `.failed`, `.circuit_open`, and
`.error` for a config-load failure — distinct from `.failed` because it never
touches the gateway or the breaker.

**Resolution** (per card):

- Any unreadable ID digit → refused (`CARD_ID_UNREADABLE`), never guessed.
- **Newest claimant wins per row**: ownership is resolved across every
  live/satisfied record on the card before anything grades, so a reused row
  grades against the latest printing only — never double-graded, never
  scored against a stale key.
- Each owned, answered row grades at **the record's pinned rev/variant/seed**
  against the derived (or external) bank — the exact shuffle the paper
  carries, not whatever the document is published with today. Blank rows are
  unresolved, not wrong. A record whose owned rows got no marks is omitted.
- A record fully answered flips `live → satisfied`. Partial coverage stays
  live — the child re-feeds a finished card.
- **One bad record cannot destroy a cardmate's grade**: a per-record failure
  (drift, missing revision) becomes an error entry on that record alone;
  every other record on the same physical card still grades.

**Diagnostics** — a child's work never vanishes below `warn`:

| Signal | Meaning |
|---|---|
| `scan-unknown-card` | real answers on a card the store has never seen — almost always a mis-bubbled id (7 digits, no check digit). Suggests live cards one digit away (Hamming-1) |
| `scan-dead-card` | the card's records are all released/superseded, yet answers arrived — a retired sheet was fed |
| `scan-record-refused` | one record refused (drift / resolve failure), with its code; excluded from the resolved log |
| `scan-rescored` | a settled record was re-graded — a re-fed card or a borrowed card id |
| `scan-live-record-unmarked` | the wrong-rows signature: a live record's rows got zero marks while other rows on the card were answered |

**Evidence.** Every graded row becomes a paper-transport attempt in the same
append-only per-learner log the on-screen quiz engine writes
(`data/users/{id}/apps/school/attempts/{date}.yml`), filed under the
document's taxonomy (`bankId <docId>@<rev>`, subject from the id's first
segment), with the card/record/row provenance attached. Recording is
**idempotent per (record, row, given)**: re-feeding an identical card writes
nothing; a partial feed then a complete re-feed appends only the missing
rows; changed answers append as new evidence (and warn). An unattributed
scan (an anonymous worksheet card) records nothing, loudly.

Each attempt also carries **full curriculum context, not just subject**: a
`learning: {subjectId, courseId, unitId, conceptIds}` block — subject/course
off the document's own taxonomy path, unit off the work session that issued
the sheet (when there was one), concepts off the graded bank item itself
(empty when the item names none) — plus a `workSessionId` in provenance,
which is the session that issued the paper, never the throwaway per-scan
grading session. This is what lets a report card fold paper-transport
evidence into the same course grades and concept-mastery facets on-screen
work produces.

**Assessment grouping is by card record, not by evidence id.** Attempts have
no work session behind a purely printed (non-tracked) sheet, so grouping them
into "one assessment" falls back to the scanned card's own record id rather
than treating each graded row as its own singleton — the same grouping
`buildRecentScores` already gives a session-backed quiz. Before this, two
attempts scanned off the same card with no session landed as two separate
one-question assessments in recent scores instead of one multi-row sheet.

**The session bridge.** A tracked quiz's allocation record carries its work
session, so a complete scan advances the session the same way every other
transport does — `issued → submitted → graded`, with an item-count percent
and the real attempt ids. Two things hold it back on purpose:

- A **partial** feed records its attempts and waits — an unfinished sheet is
  never graded into the session.
- **Anything a machine cannot honestly grade goes to a person first.**
  Machine-graded rows land in the review queue as *resolved* engine verdicts
  (the durable per-item verdict sheet) — including a double-mark the bounded
  eraser-leniency rule credited (§5.4), resolved as `gradedBy:
  'engine-leniency'` so it stays distinguishable from an outright single-mark
  verdict. Every OTHER ambiguous double-mark and write-on question (short
  answer / essay — top-level or inside an inset) is queued *pending*, and the
  session holds at `submitted`. A grown-up resolves the
  pending items through the existing review flow, and the ordinary grading
  path finishes the session from the queue roster — print units derive their
  expected-item set from that same queue, which is the only roster that
  matches a bank-selected sheet's actual questions, **with one exclusion**:
  the OMR key-alignment check's synthetic `key-alignment-suspected` entry
  (a whole-sheet plausibility hold, not a printed question — see §8.1) holds
  the session the same way an ambiguous row does, but is explicitly filtered
  out of that expected-item set — `GradeSubmission`'s and
  `AdjustSessionGrade`'s roster derivations both exclude it — so resolving
  it never changes what the sheet's real questions score.

From `graded`, the ordinary session machinery takes over (outcome, rewards,
remediation), exactly as for on-screen work. The graded event retains the exact
correct/total counts and missed item ids. A linked remediation session copies
that immutable missed-item roster; issuance then creates a fresh worksheet
snapshot for only those items while the allocation planner continues on the
same physical answer sheet when rows remain.

### 8.1 Every feed prints a slip

A scan has two messengers, and since 2026-09-15 both always speak:

- **The panel** (`useScanCeremony.js`) shows a short-lived toast per outcome
  (`scan-graded`, `scan-rows-incomplete`, `scan-not-recorded`, `scan-review`,
  …).
- **The thermal printer** prints a receipt for a graded sheet
  (`resultDocument`, via `CloseSessionOutcome`) — and, for every other
  outcome, a **notice slip** (`scanNotices.mjs`, `scanNoticeDocument`)
  printed by the scan consumer through the same `ReceiptPrinting` port the
  scan-action path uses. The slip says what the panel says, on paper that
  does not disappear: the sheet's published title, how many rows are
  answered, the exact rows still empty or double-marked (numbered as the
  sheet prints them), and one action sentence.
- **`scan-review` is reason-aware, not one fixed sentence.** The review
  queue holds sessions for more than one reason now (§5 in `teacher.md`),
  and a slip that always said "two answers filled in" would lie on a sheet
  held for a suspected row shift instead. `scanNoticeDocument` reads
  `announcement.reasons`: held for `key-alignment-suspected` alone, the slip
  says a grown-up is double-checking an answer; held for anything else (or a
  mix), it falls back to the original "N questions had two answers filled
  in" copy, which is never wrong about a grown-up being needed even when
  it isn't the most precise reason available.

The rule came from a morning where a card carrying three sheets produced two
receipts and one toast. The unfinished sheet (five of six, one row blank)
printed nothing, and the next feed's toast said "No new result recorded" —
true, and read by the child as "done". Two invariants now hold:

- **A re-fed card that is still unfinished says "still not finished"**, by
  sheet and by row, on both messengers. The consumer's `scan-not-recorded`
  backstop carries `unfinished: [{title, answered, total, blankRows,
  ambiguousRows}]`, derived from the resolved rows regardless of whether
  anything new was recorded. "Nothing new to mark" is reserved for a card
  with no unfinished sheet.
- **A printer fault never delays or swallows the panel ceremony.** The slip
  is fire-and-forget after the broadcast; the outcome is logged as
  `school.print.scan-slip` (`printed`, `reason`).
- **A sheet with no lesson session gets its score on a `scan-scored` slip.**
  A worksheet printed straight from `POST /print/render` has no session for
  `CloseSessionOutcome` to grade, so no result receipt is coming — whether the
  card is anonymous (`RecordCardScanOutcome` → `unattributed`) or bound to a
  learner (`recorded: true`, attempts saved, no `session`). The consumer
  announces `scan-scored` with `{title, correctCount, totalCount,
  missedRows}`, and the slip prints `TITLE — 8 / 10` plus the rows to look at
  again; a sheet with empty or double-marked rows gets `scan-rows-incomplete`
  instead. Before 2026-10-10 both fell through to the `scan-not-recorded`
  backstop, which told a child on his first feed of a 10/10 sheet that
  "everything on it was already marked". Logged as
  `school.print.scan-scored-sessionless`.

#### Notice throttle (2026-11-21)

Every notice slip (`notice-*` document id, from any scan, code or card path)
goes through two guards in `ReceiptPrinting`. Agendas, result receipts,
makeup sheets and worksheets are never held.

- **Repeat.** The same slip, word for word, printed in the last
  `repeatMinutes` is not printed again (`school.receipt.repeat-suppressed`).
  It compares the words, not only the id, so "Off you go" for two different
  children is still two slips.
- **Hourly cap.** At most `noticesPerHour` notices come out in any rolling
  hour across the house. Past the cap a slip is dropped and
  `school.receipt.throttled` warns once per burst.

Only a slip that actually came out counts toward either guard. A held slip
answers `{printed: false, reason: 'repeat' | 'throttled'}`; the scan or code
itself still runs. The state is kept in memory, so a restart resets it.

```yaml
# household school.yml
lifecycle:
  receiptGuard:
    repeatMinutes: 10    # 0 turns the repeat guard off
    noticesPerHour: 12   # 0 turns the cap off
```

A rescan of a printed activity that was already counted prints nothing at all
(see `programs.md`, Printed activities).

## 8a. The companion gate row

A lesson may attach a **companion**: a second piece of media (today a scripture
read-along playlist) that the child consumes alongside the worksheet. When the
offering marks it `participation: required`, the worksheet grows one extra card
row — the **gate row** — and **a sheet whose gate row is blank or wrong does not
pass, however well it scored.**

Design rationale and the full decision list live in
`ops:docs/superpowers/specs/2026-08-27-companion-media-gating-requirements.md` §0.

### Three "codes" live in this domain. They are different things.

This is the single most common way to get lost in this code:

| Name | What it is | Where |
|---|---|---|
| `companionCode` | The **six-digit numeric access code** printed on the lesson card's Read Along panel. It OPENS the companion. | `questionBankV2.mjs`, `IssueDocument.mjs`, `measure.mjs` |
| `finishCode` | The **A–E letter set** that finishing the companion RELEASES, and the answer to the gate row. | `companionCode.mjs`, the code store, the gate row |
| `continuationCode` | Unrelated — a six-digit learner-slot/module packing. | `continuationCode.mjs` |

Never overload `companionCode` for the A–E value. Inside the code store the
field is `code`; it becomes `finishCode` at the `IssueDocument`/renderer
boundary.

### The code and its scope

A finish code is any of the **31 non-empty combinations of A–E** — singles,
pairs, triples, quads, and all five. Only the empty set is excluded, because a
blank row is how the sheet says "not answered" and the gate must tell a missing
code from a wrong one.

Codes are scoped `(household, lesson, lessonDay)` — one level broader than a
worksheet, which is `(lesson, user, day)`. **Dropping the user is the sharing
mechanism**: two children in one household on the same lesson get the same code
though their worksheets carry different questions, and when one finishes the
media the companion is satisfied for both. The next child opens it and the code
is already there, with no playback — the assumption is they were in the room.

Codes are **pinned, not rotated**, so a child catching up a week later inherits
what a sibling already earned rather than replaying finished audio. Nothing in
the key is clock-derived. One record per code lives at
`school/records/companion-codes/<cmc_*>.yml`.

### How the row is printed and read

The gate row is its **own item type**, `companion_code` — not a `multi_select`
borrowed from the question bank. It carries its answer on `item.code`, is never
bank-validated, and never enters `ambiguityLeniency` (whose rule 1 would credit
`A+B` against a code of `A+C`, and whose rule 3 would refuse a legitimate
`ABCDE`).

- `ROW_MAPPABLE_TYPES` in `allocation.mjs` must include `companion_code`, or
  `planRows` errors and **the whole render is refused** — the worksheet does not
  print at all.
- The gate item is synthesized into `extraItems` by `prepareV2Document` +
  `mergeBank`, so the row planner and the scan resolver read it from one place
  or from neither.
- On the page-with-bubbles lane the gate's form-map marks carry
  `selection: 'set'`, which is what makes `decodeOmrSheet` report the row as an
  **array of letters** instead of `ambiguous`. Its bubble labels must be the
  bare uppercase letters, because the decoder reports `label ?? choice` — a
  decorative label like `"a."` fails every gate silently and looks like a
  scanner fault.
- The gate row is deliberately **not** in `questionItemIds`, is not in the score
  denominator, files no attempt row, and never appears in `missedItemIds`.

### Grading: a veto, never a subtraction

A 10-question sheet with a gate row is still scored out of 10. The gate can only
block. `evaluateOutcome` (`sessions/outcome.mjs`) checks it after
`below_passing` and before `awaiting_signoff`.

Four gate statuses:

| Status | Meaning | What the child is told |
|---|---|---|
| `satisfied` | The code matched. | Nothing; the score decides. |
| `blank` | The row was left empty. | Finish the read-along, write the code in, scan this sheet again. |
| `wrong` | The letters did not match. | Check the letters on your finish card, fix that row, scan again. |
| `exhausted` | All five marked and still wrong. | Ask a grown-up for a new sheet — this one cannot be repaired. |

`blank` and `wrong` are two different mistakes, so they get two different
sentences: sending a child who already listened back for another twenty minutes
fixes nothing.

### Repair by re-scan

A failed gate is repaired by filling in the bubbles and feeding **the same
card** again. Only the gate row is re-read; **the original score stands
untouched.** Re-grading the questions would turn a gate repair into a score
repair, because the receipt already tells the child which questions were wrong
and eraser leniency credits a two-mark row containing the correct answer.

Brute force is bounded by physics rather than by a counter: paper is
append-only, so a child can only walk up a chain of supersets — `A`, `AB`,
`ABC`, `ABCD`, `ABCDE` — five attempts at most, and only if the code lies on
that exact chain. `exhausted` is the end of that road, and it is the one gate
failure that mints a retry ticket, because a fresh sheet is the only way on.

The dedup exit had to learn about this: the real exit is `freshRows.length === 0`
and the gate is not in `card.results`, so a re-read compares the gate's **marks**
— a child walking `A → AB → ABC` reads `wrong` every time, and a status-only
comparison would call every repair a duplicate.

### Two bypasses that were closed, and are easy to reopen

Both let a gated sheet pass without a satisfied gate, and both were found by
review rather than by testing:

1. **The review-queue path.** A sheet with one ambiguous bubble routes to review
   *before* any `graded` event is written, so the gate verdict was never
   stamped. The gate is now stamped on `submitted` as well, and the reducer
   keeps a stamped gate when a later event omits the field.
2. **The effective-adjustment projection** at the tail of `reduceSession`
   re-decided `result` from percent alone, holding a private copy of the passing
   rule. **Any** grade correction — even an unfavourable one — promoted a
   gate-vetoed sheet to `passed`. It now delegates to `evaluateOutcome` rather
   than duplicating the rule.

The lesson for anyone touching this: the durable event log was correct in both
cases. What went wrong was a *second* place that decided pass/fail.

### Where satisfaction comes from

The code is released by **coverage**, not by the player saying it ended —
`handleResilienceExhausted` calls the same `clear()` callback a real ending
does, so a stream that died at five seconds is indistinguishable from one played
through. Satisfaction needs ≥95% of the part covered, banked incrementally so a
reload does not lose it.

**The progress wire carries deltas, not cumulative ranges.** Each report holds
the interval played since the previous report plus that window's `maxRate`, and
the server drops the ranges of any sample above 1x. Sending the DOM's cumulative
`mediaEl.played` instead would let one honest second at 1x launder a whole
chapter played at 2x. The field is named `maxRate` on the wire and the server's
allowlist drops anything else silently — there is a source-text contract test
across that boundary in `ReadalongPlaylistPlayer.test.jsx`.

### Where a gate row can and cannot ride

**A required companion is supported on the solo bank-worksheet path only.** Every
other way of issuing a worksheet refuses it rather than printing an ungated
sheet:

| Path | Required companion |
|---|---|
| `IssueDocument#issueWorksheetInstance` (`unit.bank`, no `unit.document`) | **supported** — mints the code, prints the gate row |
| `IssueComposedWorksheet` (several lessons on one card) | refused; the lesson must be printed on its own |
| `IssueDocument#issuePrintDocument` (`print/<id>@<rev>` units) | refused |
| `IssueDocument#issueLegacyDocument` | refused |

Composed sheets are refused rather than supported because
`COMPANION_GATE_ITEM_ID` is a single fixed id: two gated sections on one card
would mint two `extraItems` sharing it, collide in `mergeBank`, and the scan
resolver's `find(row => row.itemType === 'companion_code')` would return only
the first — the second lesson's gate vanishing silently. Supporting it properly
needs a per-section gate id, a per-section partition at scan time, and new
row-capacity arithmetic.

### Known limits

- A required companion on a unit with **no bank and no document** is refused at
  publish by `unitValidation`, as is one whose `handler` reports no completion
  (today `readalong` is the only handler that can release a code — the list is
  `COMPANION_COMPLETION_HANDLERS`). Both errors name the fix.
- **The page-with-bubbles lane cannot enforce a gate.** Every worksheet-instance
  render allocates a card, so gate marks never reach a form map and the
  `selection: 'set'` decode path is currently unreachable in production —
  correct and tested, but dead. `SubmitPaperWork` throws rather than silently
  discarding a gate entry, so the day that lane becomes reachable it fails
  loudly instead of ungating a sheet.
- The teacher panel can **reveal** a code but never **satisfy** a companion, so
  the record keeps the line between "listened" and "was told".
- Coverage is client-reported and there is no server-side cross-check. For a LAN
  household app this is an accepted threat model — the child who would forge it
  could equally read the code off a sibling's sheet — but it is a real limit.
- `GET /print/<card>?teacher=1` renders the teacher key, which prints the
  finish code. Nothing gates it: anyone on the household network who knows
  the card number can read the code.

## 9. Trust model and known limits

### Teacher worksheet-artifact workflow

Every issued worksheet recipe retained by `YamlIssuedArtifactStore` is
immutable. Teacher Open PDF and Reprint render that recipe with the current
engine while preserving the artifact id, Student No., allocation, and row range.
Direct printing requires the reprinting teacher's id plus an idempotency key,
and appends `reprinted` only after the printer confirms. Historical replay never allocates a
new answer card. A lost card must use the replacement flow, which commits the
new identity only after successful printing.

Answer-card capacity is physical history, not the number of live allocations:
`usedRows` is the highest row ever allocated across live, satisfied, released,
and superseded records. Rows are never reclaimed. A card occupied through row
26 therefore has 24 contiguous slots left on a 50-row card.

New paper attempts retain both `studyDay` (from their issuing session) and
`processedAt` (scan ingestion time). The OMR scan key plus session and item is
the deduplication identity, so re-feeds do not inflate daily work. Machine and
effective result PNG routes render the decoded OMR evidence; they are labeled
as rendered/reconstructed artifacts because the device does not provide a
physical scan photograph.

Print endpoints are unauthenticated household surfaces, the answer key
included: `teacher=1` renders it with no secret. That is an accepted trade at
household scale — the key lives where a grown-up asks for it, and a child who
went looking could as easily read a sibling's marked sheet. Card-minting
renders (`freshCard=`/`card=`, and a key combined with either) go to
`POST /print/render`'s JSON body (punch 5b) because that render mutates state,
and a mutation belongs in a body, not a URL.

Known, accepted limits (each was reviewed, not overlooked):

- **Scan-time learner binding is physical-world trust.** Nothing stops a
  child bubbling a sibling's card id; the first scan of a not-yet-settled
  record grades under the record's learner. Repeats warn (`scan-rescored`);
  first-scan impersonation is a paper problem, and sessions carry a
  `reassigned` escape hatch.
- A complete re-feed after a partial records only the fresh rows' attempt ids
  on the graded event (the queue's verdict sheet carries the full set).
- The evidence dedup key ignores a correctness flip caused by editing a bank
  answer after the fact (same given, new verdict) — republish under a new rev
  instead.
- Proofing an edited-but-unpublished change via the HTTP route serves the
  stale published artifact (by design — see §3); use the CLI's plain proof
  render for drafts.

## 10. Where it lives

| Layer | Path |
|---|---|
| Document schemas + validation (pure) | `__backend/src/2_domains/school/documents/` — source/v2 envelopes, blocks, shuffles, fit, allocation planning, OMR form geometry |
| Publish / render / scan / record (use cases) | `__backend/src/3_applications/school/documents/` |
| Issue + grade + review (session use cases) | `__backend/src/3_applications/school/usecases/` |
| Stores | `__backend/src/1_adapters/school/documents/` — document repository (two roots: `sourceDirectory` = the catalog shelf; `directory` = the artifact root holding `published/` + `derived-banks/`), allocation store (`allocations/`) |
| PDF rendering | `__backend/src/1_rendering/school/documents/` — workbook theme, measure/place, draw, furniture |
| API | `__backend/src/4_api/v1/routers/school.mjs` → `GET /api/v1/school/print/*` (proof renders + card lookup) and `POST /api/v1/school/print/render` (card-minting renders) |
| Scan wiring | `__backend/src/5_composition/modules/schoolPrintScanConsumer.mjs` |
| CLI | `tools/cli/school.mjs docs` |
| Content (sources) | `data/content/school/catalog/documents/` — hand-authored, by taxonomy path (CLI: `--source-root`) |
| Content (artifacts) | `data/content/school/print-documents/` — `published/`, `derived-banks/`, `allocations/` only (CLI: `--content-root`) |
| Evidence | `data/users/{id}/apps/school/attempts/` (shared with the on-screen engine) |
| Config | `data/household/school/school.yml` → `scan` (`ambiguousFallback`, `leniencyRowsPerCredit`) |

Curriculum units reference a print quiz as `document: print/<id-path>@<rev>`
— the rev is pinned at authoring time, so a republish never silently changes
what an assigned unit prints.

### Invalid worksheet on the Portal

A bank that fails question-bank validation must not fall back to an on-screen
activity. Access-code resolution carries the bank's validation reason to the
launch card: **Worksheet is invalid. Ask a grown-up.** followed by the specific
reason, with zero-based item indices rendered as human question numbers. The
card offers only Go back. The action endpoint re-resolves the card, so an old
Print/Screen button cannot authorize work that became invalid after display.
Already-issued immutable sheets remain reprintable even if their source bank
is later edited. Invalid banks emit `school.selfservice.worksheet-invalid`.
