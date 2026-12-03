# Surround visual design — concert-hall

> Design tokens and rules for the `concert-hall` surround — the **`classical`
> theme**. The surround frame itself is neutral; this look is opt-in
> (`theme: classical` on the definition) and lives in the media module. See
> [Themes](#themes) for the split and who names it. Implementers follow this
> exactly; it is what keeps four separately-built modules coherent.

## Thesis

**The surround is the printed programme in your hands while the concert plays.**

Not a gallery wall — that is ArtMode's metaphor, and copying it would make the
concert look like a painting. This is a darkened auditorium with a lit programme
held beside the stage. The video is the stage; everything around it is paper,
brass and ink.

The house aesthetic continues (Garamond, brushed brass, deep velvet — see
`screen-framework/widgets/ArtMode.css`), but the ground inverts: ArtMode is a
light matte board in a lit room; this is warm ink dark with lit programme panels.

## Color

| Token | Hex | Role |
|---|---|---|
| `--hall-ink` | `#14100c` | The darkened auditorium. Frame ground behind everything. |
| `--programme` | `#efe6d2` | Printed programme stock. Rail and footer panels. |
| `--programme-edge` | `#ddd0b4` | Paper edge / fold shadow. Hairline rules on stock. |
| `--velvet` | `#4a1018` | Seat velvet. The lit end of the stage's curtain ramp, and the house's accent colour elsewhere. |
| `--brass` | `#c79a3e` | Brushed brass. The playhead, plaque rules. |
| `--brass-lit` | `#f6e3a0` | Lit brass highlight — the leading edge of the playhead. |
| `--ink` | `#2a1d07` | Primary text on programme stock. |
| `--ink-soft` | `#6b6152` | Labels, secondary data, elapsed segments. |
| `--mat` | `#1d0f11` | The mat every picture is mounted on. Near-black warm brown. |
| `--mat-edge` | `rgba(8,5,5,.9)` | The mat's 1px definition line, so an image never bleeds into the panel. |

Velvet and brass are accents. If a screenshot reads as mostly red or mostly gold,
it is wrong.

## Type

Two Garamonds for everything the programme says, and one sans for everything the
programme *glosses*.

- **Cormorant Garamond** (already loaded by ArtMode) — display. Piece title,
  composer name, segment names. *Italic for tempo markings*, because that is how
  engraved scores actually set them.
- **EB Garamond** — body. Fact ticker, programme notes.
- **A condensed system sans** (`--surround-annotation`) — the ANNOTATION voice,
  and only that: the translation of a tempo term, wherever one appears. It is
  the editor speaking rather than the programme, and in an all-serif frame the
  only way to say so is to change the face. A smaller, greyer Garamond reads as
  quieter Garamond. Condensed because a gloss lives in a narrow column.
- **Labels** are letterspaced small caps of the display face (`0.14em`), the way
  concert programmes set section headers. Not a fourth typeface.

**Quotes are typographic, everywhere, without exception.** A straight `'` is a
typewriter mark that no serif face was ever cut for; in Garamond the engine
substitutes a vertical tick that reads as a standing hyphen, and on parchment at
ten feet it is the one thing on the screen that looks unset. Every authored
string the frame prints — the plate's title and provenance, the composer's name,
birthplace, era and facts, segment names and their glosses, listening notes,
cues, captions, the standing label — is curled at its **render seam** by one
shared helper. Not in the corpus: the corpus is data a human edits by hand, and a
migration would have to be re-run after every edit. The transform is idempotent,
it never touches feet-and-inches primes, and it makes no conversion the corpus has
no input for (there are no double hyphens in it, so there is no em-dash rule).

Scale, tuned for a 10-foot living-room read at 1920×1080:

| Role | Size | Weight |
|---|---|---|
| Piece title | `2.05rem` | 600, italic — the headline of the screen |
| Piece provenance (under it) | `0.85rem` | 600, small caps, one line |
| Composer name (brass plate) | `1.75rem` | 600, measure capped at `12ch`, up to 3 lines |
| Segment name (active) | `1.05rem` | 600, italic for the tempo term |
| Segment translation | `0.74rem` | 400, annotation sans, one line, or two wherever the segment can afford it, 0.55 alpha |
| Ticker body (both zones) | `clamp(0.88rem, 16cqh, 1.5rem)` | 500, 1, 3, or 4 lines reserved |
| Listening band now-header | `0.78rem` | 600, display face, one line |
| Composer period | `0.72rem`, `0.12em` tracking | 600, uppercase, up to 2 lines |
| Era timeline names | `0.72rem`, `0.12em` tracking | 500/600, uppercase, dropped not shrunk |
| Era period note | `clamp(0.76rem, 3.6cqw, 0.95rem)` | 500, body face italic, 4 lines max |
| Rail fact | `clamp(0.85rem, 5.4cqh, 1.35rem)` | 500, body face, 3 lines reserved |

**Two runs of type size themselves against the room they are in.** The cue ticker
and the rail fact both sit in panels whose height is decided by the screen, not by
them — the ticker takes all the band's slack, the fact all the card's — and a
fixed size made both of them fine print in a tall frame and an overflow in a short
one. Each is therefore `clamp(floor, Ncqh, ceiling)` against its own panel as a
size container: 15px / 20px / 24px for the note across the 960×540, 1280×720 and
1920×1080 frames the fleet produces. The floors are the ten-foot floor; the
ceilings are the point at which each would start competing with the work title.
The reserves stay in `em`, so they follow the clamp instead of being a second
number to re-derive. Everything else in the table is fixed: a size that adapts is
a decision, not a default.

**Where the band cannot pay, the LAYOUT adapts too, not the type.** The listening
band's two registers need one line of header and up to four of note; the room for
that is not the same screen to screen, so the ticker's own size container carries
two queries. Below 88px of content the reserve is a single line and the
now-header's translation is dropped — the 960×540 screen-root leaves it barely
forty pixels once a segment's name has wrapped and its gloss has been paid for.
At or above 88px both come back, three lines deep — the room the 1280×720 kiosk
actually has. At or above 161px — comfortably clear of 1920×1080's own budget,
nowhere near the fleet's smaller screens — a fourth line joins them: a real
authored fact (the Eroica's Napoleon note, 224 characters) still needed a fourth
line even at three, and a genuinely long fact can still run past four — the
wrap-or-ellipsis law still governs that case, same as everywhere else. Shrinking
the type instead would have broken the ten-foot floor, and budgeting the tall
screen's reserve everywhere would have overflowed the small one.

**The segment map and the ticker share one budget, and the map is the one that
grows.** Where a segment's name and its translation both need two lines on the
same narrow segment, the band's own height grows to hold them — the map has no
ceiling — and every pixel of that growth comes out of the ticker's slack, not out
of thin air. The two modules' thresholds are tuned together against that shared
arithmetic, so the ticker's three-line tier survives the map's worst case at
1280×720 with a couple of pixels to spare, and the smallest screen in the fleet
keeps both modules at their safe, single-line floor rather than let either
overflow the frame.
| Map — subject country | `0.9rem`, `0.2em` tracking | 600, uppercase |
| Labels / data / map neighbours | `0.72rem`, `0.14em` tracking | 600, uppercase |

## Layout

```text
┌───────────────────┬───────────────────────────────────────────┐
│ RAIL 33%          │         ┌────────────┐                    │
│  composer card    │         │WORK PLACARD│ ← floats,          │
│                   ├────────┴────────────┴────────────────────┤
│ [mat] ANTONIO     │                                           │
│       VIVALDI     │     VIDEO — locked 16:9                   │
│       1678–1741   │     letterboxed on ink                    │
│       Venice      │                                           │
│                   │                                           │
│  fun fact,        │                                           │
│  centred          │                                           │
├───────────────────┤                                           │
│  place carousel   │                                           │
│  photo ⇄ country  ├───────────────────────────────────────────┤
│  ⇄ city ⇄ era,    │  segment map — rule on top, names below, │
│  all 5:3          │  each name glossed by its translation     │
│                   ├─────────────────────┬─────────────────────┤
│                   │  the piece:         │  now: II. Largo     │
│                   │  rotating facts     │  what to listen for │
└───────────────────┴─────────────────────┴─────────────────────┘
```

The video is TOP-anchored and the work placard FLOATS out of flow, hung on the
video's top edge as a content-width museum plate — **two thirds on the hall above,
one third over the picture** (`--placard-straddle`). A plate is pinned to the wall
the painting hangs on; it overlaps the frame, not the canvas. The hall strip above
it (`--placard-inset`) is sized to hold that two thirds with ~12px to spare, so
the plate never reads as cropped by the frame's own edge. (Half-and-half ran
from 2026-09 to 2026-11-24, when the owner found the plate covered too much of
the video; the third came back with a tighter plate — 0.72rem provenance lines,
less padding — so on the living-room TV (960x540 CSS) it is ~72px tall with
~23px on the picture, down from 94px with 47px. `band.measure.test.jsx` holds
the overlap to at most a third of the plate and 7.5% of the picture's height at
every fleet size.) The bottom band spans exactly
the video's width — so it reads as that video's timeline, not as page furniture —
and rides up over the video's last ~10px so the join is one edge, not two boxes
meeting. The rail runs full height because it carries identity, not progress, and
is placed on the LEFT at 33% (`regions.right[0].side: left`); the region KEY is
still `right`.

The rail holds two regions, neither with a declared height, so they split it and
the geometry follows the viewport:

- **composer card** — a header ROW (portrait in its dark mat at 45% of the rail
  on the left; the brass nameplate carrying the NAME and the dates engraved
  together, with the birthplace in parchment under it, in the column to its
  right, and the PERIOD under that) and, centred in the height the header leaves,
  the rotating composer fact. The name is set to a capped MEASURE and breaks at
  word boundaries — "Antonio" over "Vivaldi" — because an engraved plate uses the
  vertical rather than shrinking its type to one line. The period is
  `piece.period ?? composer.period`: a composer's era and a work's era are not
  always the same claim, and beside the Eroica the work's answer ("Classical to
  Romantic") is the true one. It is rail voice, not engraving — a plate carries
  the record, and an era is an editor's classification.
- **place carousel** — four slides in one 5:3 slot, dissolving in turn: the city
  photograph, the country at regional zoom, the same map zoomed so the country's
  own shape fills the frame around the city's star, and the era timeline. Three
  questions asked in order — where is that country, where in it, and when — with
  the only non-place slide last. The card owns the person, the carousel owns the
  place and the period.

Every picture in the frame is mounted on the same DARK mat (`--mat` with a
`--mat-edge` hairline). A cream mat on the maroon rail reads as a white border —
the brightest, most distracting mark on a screen whose subject is the video.

Pictures are NEVER cropped. `object-fit: cover` is banned in the rail: a portrait
is a picture of a person, and a narrow column is not a reason to guillotine one.

**The hall wears velvet.** Every pixel of the stage the video does not cover — the
strip above it the placard hangs on, and the letterbox slack beside it on a screen
too narrow for a full-width 16:9 — is a deep burgundy drape with vertical fold
stripes: ArtMode's curtain recipe (`ArtMode.css`) taken two registers down, static,
with the ramp's lit end at `--velvet` and a vertical shade towards the video's
edges. It is scenery, not a curtain call: dark enough that the plate and the
picture stay the brightest things in the room. Only the stage wears it — the media
box keeps its black, the rail its oxblood, the band its stone, the plate its
stone.

**And it bleeds into the picture.** The band already dissolves upward into the
video's foot; the drape above it met the picture on a dead-level line, so the
video read as a rectangle cut out of a curtain rather than as something the
curtain hangs in front of. A veil of the SAME cloth — the same fold stripes at
the same phase, the same ramp across the same width — lies on the video's top
edge and is masked to nothing a short way in. Its depth is derived from the
placard's straddle: the plate overlaps the picture by a third of its own height,
and the veil reaches a little over half of that overlap. It is a veil, never a
change to the box: the video keeps its width, its height, its 16:9 lock and every
pixel below the veil's reach, and it cannot intercept a tap.

**The band's regions are sized to their contents.** The segment map claims the
rule lane, one line of name and one line of gloss — a constant height at every
screen and for every piece, because nothing on the rail wraps. ALL the band's
remaining height belongs to the ticker, which centres its notes in it. A floor
larger than that would be dead black between the names and the note, not
breathing room.

**The band's text zone is two registers, divided by a hairline.**

- LEFT, **the piece**: the untimed `facts` pool, rotating slowly. True at 0:00
  and at 53:00; it does not care where the playhead is.
- LEFT also carries the work's **standing label** — `piece.short_title`, the
  work's own alternate name ("Beethoven's Third Symphony"), at the ten-foot
  floor in tracked small caps. Without one the zone read as orphan prose. Where
  the corpus authors no short title the zone renders **no header at all**: a long
  title cut down to fit is a wronger claim about the work than saying nothing.
  The label is fixed — it never takes the bond's ground and never moves with
  progress.
- RIGHT, **now**: that segment's `listen` notes — what to listen for in the next
  three minutes. It does **not** print the segment's heading: the rail six inches
  above already sets it, and the BOND (below) is what says which segment this
  register belongs to. `band.nowHeading` brings the heading back where the rail
  has none of its own. A segment change swaps the pool and restarts it at its
  first note. A **timed cue** interrupts this register, and only this one: a cue
  is the same kind of claim, pinned to a second rather than to a segment. A
  segment with no authored notes borrows the piece pool — never empty paper.
- **Which register sits on which side is configurable** (`band.nowSide`): right
  by default, left, or `dynamic` — dynamic keeps the NOW register on the same
  side of the band as the sounding segment, so the bond stays short. The
  crossover is at half-way with a hysteresis band below it, so a scrub sitting on
  the mark cannot flap the layout. The swap is a considered move: the panel
  slides across the band while the registers' text dissolves — and both halves
  of the bond read the same elapsed fraction, measured from the FIRST SEGMENT
  rather than from the top of the file, so they can never point at opposite
  sides of the screen.
- The two rotations are **phase-offset by half a period**. Both play the house
  dissolve, and two of those in one instant reads as the whole band blinking.
- A piece with no segments does not split at all: there is no "now" to give a
  register to, so the band stays one full-width zone and cues preempt it.

## The bond: the relationship, drawn

The NOW register used to print the sounding segment's heading directly beneath a
rail that had just printed it. Two surfaces, one sentence, six inches apart.

The relationship is **visual** instead. The sounding segment on the rail carries a
lifted panel ground; the NOW register carries the **same** ground; and a connector
runs along the band's seam from one to the other, so the two read as one
continuous, stepped shape. Where the segment already sits over the register the
two simply touch and there is no connector to draw. The eye follows the bond from
the rule down into the register, and the segment never has to be named twice.

- **One ground, one token.** `--bond-ground` is published by the frame on the
  band's region and read by both modules. Two panels a few percent apart in
  colour stop being one object.
- **The panel is a few points lighter than the band**, in the same warm
  parchment/ink family — enough to separate at ten feet, not so much that the
  band grows a second surface competing with the brass rule.
- **It TRAVELS.** One element that moves to the sounding segment, not a
  per-segment background that lights and unlights: a highlight that travels is
  followed, and being followed is the whole mechanism.
- **It is state, not motion.** Under `prefers-reduced-motion` the bond still
  moves to the sounding segment and to the configured side; it simply arrives
  in one frame. Both halves are guarded — a guard on one half only would tear
  the shape apart for the length of the other half's slide, which is worse than
  no guard at all.
- The panel rounds at its **head** (the top of the rail's segment) and at its
  **foot** (the bottom of the register), and squares off everywhere the shape
  continues. A radius in the middle of one object draws a seam across it.

## Signature: the segment map as engraved score

**This is the one memorable element. Spend the boldness here and keep everything
else quiet.**

The segment map is not a progress bar. It is set as the barline grammar of
engraved music: a single hairline staff rule, with segments separated by **double
barlines** — which is what actually marks a segment end in notation. Each
segment is drawn proportional to its real duration.

```text
 ╷                    ╷              ╷        ╷                    ╷
 │  I. Allegro con brio│ II. Marcia funebre│ III. Scherzo│ IV. Finale     │
 ╵━━━━━━━━━━━━━━━━━━━━╵━━━━━▮─────────╵──────────────╵────────────────────╵
                            ▲ brass playhead
```

- The band is part of the darkened house, not the programme: near-black stone
  with the text in parchment (the region re-maps `--ink` / `--ink-soft`).
- The RULE ROW sits at the **top** of the band, riding inside the footer's own
  upward overlap so it reads as the video's baseline rather than as a bar
  floating in a strip of black. The segment names hang **below** it.
- Progress is read from the FILL, not from the cursor: each segment's bar
  carries its own elapsed fraction. The yet-to-come lane is `--ink-soft` at 2px
  and visible — it is the shape of the whole piece, and a viewer who cannot see
  it is being shown a position with no context. Elapsed = 2px of full parchment
  over that lane, active = 4px brass. The active bar is the loudest mark in the
  frame, because "how far through *this* segment are we" is what the viewer
  actually wants.
- The playhead is a 2px brass hairline in the rule lane. No glow, no lit tip.
  Its lane and the names never meet, box and all.
- One quiet separator between segments, not a double barline.
- A future segment's name is brighter than an elapsed one's: what is coming is
  context the band exists to give, what is gone is not.
- Segment names sit **below** the rule, tempo term in italic, on **one line**.
- Under each name, where one is authored, the **translation** of its tempo term
  — "Allegro con brio" → *Fast, with spirit*. Annotation sans, one line, and it
  recedes with an elapsed segment without ever being brightened for the
  sounding one.
- **The numeral has its own gutter.** `III.` is an index mark, not the first word
  of the title, so it lives in a fixed-width track to the LEFT of the segment's
  text column, right-aligned in it with a constant gap to the name. Heading and
  gloss both start at the text column's edge, so a gloss can never begin under
  the numeral. The track is sized ONCE PER RAIL, from the longest numeral the
  piece has, so every segment on one rail shares a text edge. The mark is set in
  small caps with lining figures at a low opacity — it is an ordinal, not
  content — and comes up only on the sounding segment.
- **THE ACCORDION.** Everything on the rail is one line with an ellipsis while
  it is not sounding. When a segment becomes active its segment **widens** until
  its heading and its gloss each fit whole on one line; its neighbours compress
  in proportion to their own durations, down to a measured floor (enough for the
  numeral, three glyphs and the ellipsis), and keep their ellipses. That floor is
  derived per rail — the rail's own furniture plus the widest three-glyph opening
  in the corpus — so a rail whose gutter holds `21.` earns a wider floor than one
  holding `IV.`
- **CHIPS, when the rail cannot afford names at all.** Twenty-one nocturnes on
  the office rule is ~39px each against names that want ~250px, and 21 floors is
  more rule than any screen has: the floor has not been degraded, it has run out.
  Below a threshold measured as **available width per inactive segment** — the
  rule, less what the WIDEST name on it would need, over the segments that are
  not sounding — every inactive segment stops rendering a name and renders its
  number instead (task 6d dropped the ring around it: a circle sized to hold
  the mark at the frame's ten-foot label floor outgrew the width the chip is
  budgeted, so the mark now stands on its own, sized off the same
  `--label-floor` every other label in the frame reads), and the floor drops
  to what a chip needs. The switch is all-or-nothing across the rail and is a
  constant of the piece, never of this instant. A chip is a different thing
  from a trimmed name: no text is
  rendered at zero opacity or clipped. The SOUNDING segment always shows its
  whole name — that guarantee is what chip mode buys. Where even a chipped rail
  cannot pay for it, the segment takes what is free and keeps its ellipsis and
  the rail WARNS (`surround.accordion.degraded`) — degrade, don't break, and say
  so.
- **One notation per rail.** The Roman table runs to XII, so a rail of
  twenty-one used to set `… XI. XII. 13. 14. …` in one gutter. The style is a
  property of the list: Roman only where every mark on the rail can be written in
  it, figures for the whole rail otherwise. The chip carries the same mark
  without its point, so the chip and the gutter can never disagree. The `n` field
  is authoritative for numbering — it is the only address a movement rail has,
  and a chip can only be rendered from a field.
  The time scale is therefore **not uniform**, and that is accepted: the playhead
  runs faster through a compressed segment and slower through the widened one.
  What it never does is lie about a boundary — the cursor's position inside a
  segment is that segment's own elapsed fraction, derived from the RENDERED
  widths, so it arrives at a segment's right edge exactly when the music crosses
  it. Under `prefers-reduced-motion` the widths snap.
  **There is exactly one clock.** The widths are interpolated in JS, on the
  frame's own easing, and the segment widths, the playhead, the bond and its
  connector are all published from that one array in the same render. The
  stylesheet animates none of it, and that is the point: a CSS `transition:
  width` would be a second timeline, and a cursor derived from the *target*
  widths while the *painted* boundary is still travelling ends up inside the
  elapsed fill. The bond is the one thing that keeps a CSS transition, because
  it does not track a segment — it travels from the old one to the new one, and
  only its endpoints have to agree.
- No clef, no notes, no staff of five lines. One rule and the barline grammar.
  The restraint is what keeps it from reading as fussy pastiche.

**The last segment's bar must end where the music ends, not at `duration`.** The
Eroica has ~4½ minutes of applause after the final chord; a bar running to the end
of file would tell the viewer the piece is still going.

## Motion

Sparse and slow. This plays behind music; anything busy competes with it.

- **One transition in the whole frame: the dissolve THROUGH the dark.** The
  outgoing content fades fully out to the panel's own ground, the ground is held
  empty for a beat, then the incoming content fades in: `320ms` out, `160ms`
  held, `320ms` in — `800ms` end to end. A cross-fade would be a different
  language, and on a dark ground a short cross-flip reads as a blink. This is
  what the cue/fact ticker, the rail's composer fact and the place carousel all
  play; the constants live in ONE file (`Surround/dissolve.js`) so they cannot
  drift apart.
- Nothing may move while a dissolve runs an empty beat, so every dissolving slot
  RESERVES its box: the ticker two lines, the rail fact three, the carousel one
  5:3 plate and a fixed caption box.
- Rotation beats are coprime on purpose — ticker facts `20s`, composer facts
  `27s`, carousel slides `12s` — so two panels almost never swap in one instant.
- The playhead and the segment fills glide on `120ms linear` — one 10 Hz tick.
  No easing, no trail. Both move on a **transform** (the cursor translates, the
  fill scales), never on `left`/`width`: the engine pixel-snaps a painted box's
  position and size, and a cursor advancing half a pixel per second on a
  54-minute piece then stands still and jumps a whole pixel at a time. A
  transform carries sub-pixel offsets and actually glides.
- **The frame ENTERS as one gesture — the enrichment moment.** The surround's
  data arrives about a second after the video, so its arrival is a real event on
  screen and is choreographed as one: the VIDEO SHRINKS out of the whole frame
  and into its box (`520ms`) while the rail slides in from its own side, the band
  rises from below (`+110ms`) and the plate settles down onto the picture
  (`+200ms`) — ~620ms end to end, on one easing. The video's shrink is a single
  uniform `scale()` on the media box, which is the only kind of size animation
  that cannot leave 16:9 at any frame of itself, and the media element is never
  remounted or re-parented by it. The stage un-clips for the length of the
  gesture and re-clips after it. Under `prefers-reduced-motion` nothing moves:
  the chrome fades in together and the video is simply in its box from the first
  painted frame.
- Nothing pulses, bounces, or shimmers. Respect `prefers-reduced-motion` by
  dropping the crossfades to instant swaps.

## The map: regional context, engraved

The map answers **"where is that?"**, not "what shape is that country?". A shape
with a star in it tells a viewer who cannot already place the country nothing at
all, so:

- **Two zooms with two jobs, one component.** `region` (pad `2.2`) is the
  default and answers *where is that country*: the subject spans about a third
  of its frame and the rest is a continental view — measured on the real
  geodata, an Austria frame is 24° wide with six countries inside it whole and
  France, Italy, Germany, Poland and Romania named around them. `city` (pad
  `0.12`) answers *and where in it is the city*: the subject's own shape nearly
  edge to edge. Either way the frame is the subject's own bounding box padded
  and widened to the render aspect, with no per-country configuration anywhere.
- **The star belongs to the city zoom.** The regional slide draws no marker and
  no city label at all: it would give away the next slide's answer and drag the
  eye to a 6px mark on a map whose subject is a country among countries. The
  country's own name carries that slide, and its caption is country-scoped. A
  caller that draws only ONE map (the standalone `country-map` region) asks for
  the marker back explicitly.
- **It names what it draws.** The subject in `--ink` at `0.9rem`, its visible
  neighbours in `--ink-soft` at the `0.72rem` floor. A neighbour is named when
  the part of it inside the frame covers at least `14%` of the frame in BOTH
  axes, at most seven of them are named, and a name whose box would collide with
  one already written is dropped — biggest visible country first, so the loser is
  always the one the viewer needs least.
- **It is engraved, never filled.** Hairline borders and washes faint enough to
  tint rather than fill: the subject `--ink` at `0.16`, context at `0.05`. A
  solid country on the dark rail reads as a sticker, not as print. The colours
  are the frame's own ink family, so the map is restyled by the region holding
  it; the region publishes `--map-halo` (its own ground) for the label halos,
  which is the one colour the ink family does not carry.
- On the zoom that shows it, the city's brass star and label are the one thing on
  the map the programme asserts, and the one label that is never dropped.

## The era timeline: when, engraved

The fourth slide answers **"when was this written?"** the same way the map
answers *where* — by drawing a position inside a fixed extent and naming what is
around it, because "Classical" tells a viewer who cannot place the Classical era
exactly as little as a shape with a star in it does.

- One hairline spanning **1550–1910**, divided into four era bands. The dates are
  DATA and they are contestable — 1600, 1750, 1820 and 1910 are conventions
  rather than events — so they live in one exported constant with the argument
  written beside them, not as percentages scattered through a stylesheet.
- The **subject band is brightened**, in weight and value only: `--ink` at double
  the lane's height, never a colour of its own. A period naming two eras lights
  BOTH, because that is what "Classical to Romantic" means — the work sits across
  the join, which is the one thing a timeline can show and a label cannot.
- A **brass hairline** marks the piece's year, with the year written above it.
  The same mark the segment map's playhead is, at the scale of centuries. A year
  outside the span gets no marker rather than a clamped one that would lie.
- **Era names are dropped, never shrunk.** They are set at the `0.72rem` floor,
  and a non-subject name that cannot roughly fit its own band — or that would
  collide with one already written — is simply not drawn: RENAISSANCE appears on
  a 1080p rail and drops on a 540p one. The SUBJECT's name is never dropped, and
  two crowded subjects are spread apart rather than one being discarded.
- The **period note** (`piece.period_note ?? composer.period_note`) sits inside
  the plate beneath the drawing, in the caption's register. Not in the carousel's
  caption slot: that is a two-line reserve shared with every slide, and its fixed
  size is what makes the swap a dissolve. The slide's caption is the work's
  DATING instead — the one thing the plate cannot show.

## Materials, used with restraint

Borrow ArtMode's physical realism, but one plate, not a gallery:

- The rail and the bottom band are part of the darkened house, not the programme:
  both re-map `--ink` / `--ink-soft` to parchment over a dark ground (the band
  near-black stone, the rail deep oxblood, one register warmer, so the two read
  as one house material). The paper fibre stays, multiplied over the maroon, so
  the rail's stock keeps its tooth.
- `--programme` is the programme STOCK — the panels themselves — and is never a
  border round a picture. Pictures are mounted on `--mat` instead: near-black,
  quiet on the maroon, with a dark `--mat-edge` hairline that separates a lit
  image from the ground without competing with it. The brass nameplate is the one
  bright object on the dark wall. No drop shadows on every element.
- The floating work placard is the one element allowed a drop shadow — it sits
  ON the video, so it casts.
- The portrait sits in a single dark mat with a `--mat-edge` hairline; the brass
  belongs to the nameplate beside it, echoing ArtMode's plaque without
  reproducing the screwed-down original.
- Hairlines are `1px`; `--programme-edge` on the stock, `--mat-edge` on a mat.
  No heavy borders anywhere.

## Quality floor

- The corpus's declared aspect ratio is inviolable — letterbox or
  pillarbox, never distort (`piece.aspectRatio`). A work that declares none
  takes the shape its media element reports: `SurroundHost` reads
  `videoWidth/videoHeight` twice a second and passes it as `pictureAspect`
  (snapped to `4 / 3` or `16 / 9` within 3%). 16:9 until either is known.
- **A detected picture narrower than 16:9 keeps the 16:9 picture's height**
  (`surround-frame--pillared`). Clips from different concerts alternate shapes
  every few minutes; holding the height keeps the plate, the band and the rail
  where they were, and the picture narrows inside the same 16:9 window with the
  theme's ground either side (the christmas theme hangs boughs in those
  gutters). The band and the plate's cap follow the window
  (`--surround-window-w`), not the narrower picture. An authored ratio keeps
  the frame's own geometry.
- **The band is never crushed to make room for the picture.** A picture taller
  than 16:9 at the column's width would push the band off the bottom of the
  screen — measured at 0.4px on the living-room root before the cap existed,
  with the collapse rule then dropping the ticker outright, so both registers
  vanished while every module went on working and logging healthily. The frame
  measures its column and publishes `--surround-media-cap-w`: the widest the
  picture may be while the band keeps its reserve, and the media box takes
  `min(100%, cap)`. WIDTH is capped, never height — clamping height while width
  stays at 100% is exactly how a picture gets stretched. The reserve defaults to
  `collapse.footerFloor`; a definition may author more, or none, as
  `collapse.mediaReserve`.
- Legible at 10 feet: nothing below `0.72rem`, no thin weights on the dark ground.
- Everything degrades to an empty slot: a missing portrait, a piece with no
  segments, a sidecar with no facts. The frame must still look composed.
- `prefers-reduced-motion` honored.

## Themes

**The frame is neutral; every look is an opt-in theme.** The playback
capability (`__capabilities/playback/browser/surround/`) owns only layout and
structure: `SurroundFrame.scss` (stage, media box and its aspect lock, band and
rail geometry, z-order, the entrance and the lyric slide) and `_tokens.scss`
(structural literals only: `$bond-radius`, `$label-floor`). It carries no
palette, no faces and no curtain.

Everything above this section is the **`classical` theme**, and it lives in the
media module beside the classical surround modules:

| File | Holds |
|---|---|
| `__app_modules/media/media/browser/surround/themes/classical.scss` | Every classical rule: hall-ink ground and the programme tokens, the velvet stage and the curtain bleed, programme stock, the mahogany band, the oxblood rail, the plate's shadow. |
| `.../themes/_classical-tokens.scss` | The mahogany ramp and the bond's ground (the CIELAB table); `@forward`s the capability's structural tokens, so a classical module needs one `@use`. |
| `.../themes/_classical-fonts.scss` | Cormorant Garamond + EB Garamond `@font-face` (files in `frontend/public/fonts/surround/`). |
| `__app_modules/media/media/browser/surround-classical.mjs` | The public entry: imports the sheet, exports `CLASSICAL_SURROUND_THEME`. |

A surround definition names its theme:

```yaml
theme: classical      # absent = neutral
```

The frame resolves it (`surroundTheme`, `[a-z0-9-]` only; absent or anything
else is `neutral`) and carries it on the root as
`surround-frame--theme-<name>` plus `data-surround-theme="<name>"`.

| Theme | Where | Look |
|---|---|---|
| `neutral` | `SurroundFrame.scss`, the zero-specificity `:where(.surround-frame)` ground | Black ground, system sans, no region fill, no curtain. What a definition that names no theme wears, and what a new theme starts from. |
| `classical` | media module, `surround/themes/classical.scss` (above) | Velvet drape, curtain bleed, paper stock, mahogany band and rail, the Garamonds. |
| `christmas`, `christmas-still` | media module, `surround/themes/christmas.scss` | Evergreen ground, gilt rules, cream type; a solid pine plate set wholly above the picture, on its top edge (a clear picture; 6px over it under `videoOverlap: true`); inline-SVG pine garlands with holly along the hall above the picture, the foot of the screen (the footer reserves its height), the rail's inner edge and a pillared picture's gutters. `christmas` also snows, in the side rail only (see [Performance on the Shield](#performance-on-the-shield)); `snow: off \| light \| full` on the definition sets how much (unset is `light`), and `christmas-still` never snows. Still under reduced motion. Used by the `christmas-hall` definition. |
| `content-filter` | `__app_modules/media/media/browser/content-filter/preview/contentFilterTheme.scss` (palette in `_palette.scss`) | Slate edit bay: no plate inset, no drape, Atkinson Hyperlegible Next. See [Content Filter, Preview surround](../../core/content-filter.md#preview-surround). |

**Who names `classical`.** Every host that wants the concert hall says so:

- **Sidecar surrounds (classical works, plays, station frames)** — the
  definition files in the data volume, `content/surround/_surrounds/*.yml`
  (`concert-hall`, `playhouse`, `playhouse-rail`), each author
  `theme: classical`. `YamlSurroundStore` passes an authored `theme` through
  into `payload.definition` (and adds nothing when it is absent), so the API
  carries it. A new definition without `theme:` renders neutral.
- **School lesson and reading frames** — `MediaLessonScreen.jsx` and
  `ReadingSessionScreen.jsx` set `theme: CLASSICAL_SURROUND_THEME` on their
  inline definitions and import `surround-classical.mjs` (they mount
  `SurroundFrame` directly, so `builtins.js` is not loaded for them). Their
  module sheets `@use` `_classical-tokens.scss` for the palette fallbacks.

**Where the sheet is loaded.** `surround/builtins.js` imports
`surround-classical.mjs` first, before the modules, so every frame mounted
through `SurroundHost` has the theme; direct mounts import the entry themselves.

**Specificity is unchanged.** Classical rules are scoped by
`:where(.surround-frame--theme-classical)`, so each keeps exactly the
specificity it had when it was the base. No classical rule sets a property the
frame's layout rules set on the same element, and the neutral ground is at zero
specificity, so the theme wins on the root whatever order the bundler emits the
two sheets in. Verified pixel-identical against the classical-default build on a
classical work. A new theme scopes its rules under
`.surround-frame--theme-<name>` in the host module's own sheet; the capability's
sheet is never edited for a look.

**Snow** (`christmas` only). A definition may set `snow:`:

```yaml
theme: christmas
snow: light     # off | light | full; unset = light
```

`YamlSurroundStore` passes an authored `snow` through to `payload.definition`;
the frame (`surroundSnow`) accepts only `off`, `light` or `full` and sets
`surround-frame--snow-<level>` on the root (no class when unset or unknown, and
the theme's default stands). `light` is one far sheet of small, slow flakes in
the rail; `full` adds a near sheet of larger, faster ones; `off` draws none.

### Performance on the Shield

The living-room TV (Shield, Android WebView) has little to spare while it
plays a video, and what it lacks is compositing and paint, not script. On
2026-12-02 the christmas-hall frame took its render rate from ~51 to ~30fps
(lows of 9). Three causes, all fixed, and the rules they leave:

- **The Player must not re-render on the clock.** `SurroundStage` re-renders
  at the clock's ~10 Hz for the modules. It cloned the Player element (to force
  the `focused` shader) on every render, so the Player, which is large and not
  memoized, re-rendered ten times a second for the whole piece. The clone is
  memoized now (`SurroundHost.test.jsx` counts the Player's renders across
  clock ticks).
- **No layer behind the picture or the band that moves.** The snow filled the
  whole column, behind the video: four sheets, each a screen tall plus a tile,
  about three screens of translucent layer blended on every frame. Snow now
  falls in the rail only, one layer per sheet, moving by `transform` alone in
  `steps()` (about eight moves a second, not sixty), solid flake colours, short
  tiles (300px and 360px), no `filter`, no opacity animation
  (`christmas.test.mjs` guards each of these). Composited area on a 1080p
  harness: 6.05 screens before, 3.38 with `light`.
- **Progress moves by transform, at most 4x a second.** The clip band's bar
  was a `width` set on every tick, which re-laid and repainted the whole footer
  (garland, blurred type) ten times a second. It is now `scaleX` on the fill's
  own layer, quantized to quarter seconds (`fillTransform`): the footer repaints
  once or twice a second, when the clock text changes.

- **The poster rail asks for the poster at its drawn size, and ignores the
  clock.** Measured on the Shield the same day, the christmas-hall frame
  (`christmas-still`, no snow) played at 10 to 25fps, and at a median 37 with
  only `poster-card` taken out. `PosterCard` now:
  - requests `/api/v1/display/<id>?w=&h=`, the rail's measured 2:3 frame times
    `devicePixelRatio` (capped at 2), snapped up to a width ladder (160, 240,
    320, 480, 640, 960; `posterImage.js`). The display route forwards the size
    onto the Plex proxy redirect, and the proxy resizes through Plex's
    transcoder; other sources ignore it. Until the rail is laid out it asks for
    480x720, never the original (originals run from 341x512 to 1336x1920). On
    the Shield (960x540 CSS at 2x) the rail asks for 480x720;
  - decodes the poster and the ensemble's logo with `decoding="async"`;
  - frames the poster with a solid border and a solid dark keyline
    (`outline`), not a blurred translucent `box-shadow`;
  - is `React.memo`'d on `data` and `logger`, so the frame's 10 Hz clock no
    longer re-renders it (`PosterCard.test.jsx` counts renders across ticks).
  The clip band's "Next, from" poster asks for 160x240 (it was the 667x1000
  original for a 47x70 box), and warms the next concert's rail poster at the
  rail's own size so the rail's request hits the cache.
  On the 960x540 at 2x harness (`christmas-still`, clip mode) the decoded image
  bytes went from 3.42 MB to 1.59 MB (next poster 2.67 MB to 0.15 MB; this
  concert's 341x512 poster is upscaled once by Plex to 480x720, 0.70 MB to
  1.38 MB, and drawn near 1:1). Paints (4/s, all the footer's clock) and
  composited area (2.91 screens) did not change: in `christmas-still` the card
  is painted into the page's own layer, never a layer of its own. Headless
  Chromium does not reproduce the Shield's frame-rate cost, so the device's
  `playback.render_fps` is the measure to read after a deploy. Under `christmas`
  (snow) the card is a rail-sized composited layer of its own, because it sits
  above the animated snow sheet; that is the price of snow behind the poster.

- **The picture's own path (`surround/videoPath.js`).** With every fix above
  deployed, the same concert still played at a median 33 to 42 (p25 23 to 29)
  in the frame against 51 bare, and varied by song within one file (42, 24 and 51
  for three songs of one concert). What the frame changes about the video itself is the
  remaining difference: a full-screen picture with nothing over it is what the
  WebView can hand to the display as it is; a smaller picture with chrome drawn
  over its edges, clipped, filtered or on a fractional device pixel is
  composited by the GPU on every decoded frame, and that cost rises with each
  frame's decode. What touched the picture, and what changed:

  | What | Where | Now |
  |---|---|---|
  | Media box `overflow: hidden` (a clip of a box its children fill exactly) | `SurroundFrame.scss`, `.surround-frame__media` | removed; the rule carries no clip, radius, filter, opacity or `will-change` |
  | Picture's top edge at 67.2px (`--placard-inset: 4.2rem`), 134.4 device px at 2x | `SurroundFrame.scss` | `round(4.2rem, calc(1px / var(--surround-dpr)))` where `round()` is supported: a whole DEVICE pixel at any DPR (67 CSS at 2x, 67.33 at 1.5x); without `round()`, the frame moves the picture up onto one instead |
  | Media box sized by `min(100%, cap)` + `aspect-ratio`, centred in a column that starts on a fraction: under the authored christmas-hall rail (33%, left) on the Shield the column starts at 316.8 CSS and is 643.2 wide, so the box was 643.2x361.8 at x 316.8 (1286.4x723.6 device px at 633.6) | `SurroundFrame.jsx` | sized AND placed by `snapMediaBox`: an explicit width and height on whole device pixels at the exact ratio, and the stage stops centring (`--media-placed`) so the box's left edge is a margin from the column's edge to the whole device pixel nearest the centre. On the Shield: 640x360 CSS, 1280x720 device px, left edge at 637, top at 134 |
  | The parted change curtain: a full-frame layer (z 60) over the picture, empty | `SurroundFrame.scss`, `.surround-frame__curtain` | `visibility: hidden` once parted (after the 900ms parting), visible the moment it closes |
  | The Player's upscale effects (a CSS `blur()` on the video, or a CRT canvas over it, for a small source drawn larger) | `useUpscaleEffects.js` via `VideoPlayer.jsx` | off in the frame: `SurroundHost` passes `forceUpscaleEffects: 'none'`, which the Player applies over the item's own `upscaleEffects` |
  | The plate over the picture's top edge (christmas: the whole plate less 6px, plus a `0 4px 14px` shadow) | `--placard-straddle`, `christmas.scss` | a clear picture (below) |
  | The band riding 10px up over the picture's foot (`--band-overlap`, footer z 20) | `SurroundFrame.scss` | a clear picture (below) |
  | Classical: the curtain veil (`stage::after`, 15px into the picture) and the band's 22px fade (`footer::before`) | `classical.scss` | a clear picture (below) |

  What is placed, and where it is exact: the left edge is a margin from the
  stage's own edge, which the engine lays out in 1/64 px, so at an integer DPR
  every edge lands on a whole device pixel (`ClipBand.measure.test.jsx` checks
  left, top, width and height at 2x at every fleet size, in Chromium). At a
  fractional DPR (1.5) the CSS sizes are not always representable in 1/64 px,
  so the box is within a sixty-fourth of a CSS pixel of whole device pixels.
  The placement is redone whenever the column is resized, not when it only
  moves: the slides layout's column slides between two lefts without resizing,
  and can land on a fraction there until the next resize.

  The clips left around the picture: the stage (`overflow: hidden`) and the
  frame root (`overflow: hidden`). They stay. Both are axis-aligned rectangles
  the picture lies wholly inside at rest (the placement keeps the box inside
  the column, and the upward nudge only moves it into the stage's own
  padding), so neither cuts a pixel of it; what costs the video its overlay is
  a clip that does cut it, a rounded clip, a `clip-path` or a mask, and the
  media box carried a clip of its own (now gone). The stage's clip is what
  holds the entrance's scaled picture off the band while it settles, and the
  root's keeps the parked rails off screen. Not yet measured on the Shield.

  Already clean: the video's own `filter` is `none` under every shader but
  `night`; the grain overlay in `Player.scss` (`.video-grain-overlay`,
  `mix-blend-mode: screen`) is CSS no component renders; the entrance's
  `scale()` on the media box is gone once the picture has arrived; the
  `focused` shader hides the progress bar.

  **A clear picture** is the theme's to choose, because it changes the
  composition: the frame publishes `--placard-straddle: -100%` inline (the plate
  sits on the picture's top edge and is clipped there, shadow included), drops
  the band's negative margin, and takes the band's overlap (`--band-overlap`,
  read back from the root) off the picture so the band keeps the height it was
  tuned at (only when there is a band). Under the authored christmas-hall rail
  (33%, left) the 16:9 picture is limited by the column's width, not its
  height, so this costs it nothing on the Shield: 640x360 either way (the
  height allows 373 CSS). It would cost a picture limited by height, such as
  a 4:3 concert: 496x372 against 510x382.5 on the Shield. The theme's entry module
  registers it (`registerSurroundThemeVideoPath(theme, { clear: true })` from
  `surround-video-path.mjs`); `christmas` and `christmas-still` do. A definition
  overrides the theme either way:

  ```yaml
  videoOverlap: true    # chrome over the picture again (the theme's own straddle and band overlap)
  videoOverlap: false   # a clear picture, whatever the theme
  ```

  `classical` has not opted in: its plate straddles a third onto the picture by
  the owner's ruling (2026-11-24), and keeping it clear would push the plate
  off the top of the screen at 960x540 (an 85px plate under a 67px inset) or
  shrink the picture to make room. A classical definition that plays on the
  Shield can set `videoOverlap: false`; the theme then drops its veil and fade.
  `ClipBand.measure.test.jsx` checks in a real browser at 2x, at every fleet
  size, that the christmas plate rests above the picture and on screen, the
  band starts below it, and the picture's edges are whole device pixels; `SurroundFrame.videoPath.test.jsx` and `videoPath.test.js`
  pin the rest. Every change of the geometry logs `surround.video-path` (info:
  theme, `clear`, DPR, the box in CSS px with its offset, and in device px),
  to read beside `playback.render_fps`.

  **Not done: a stream no larger than the box.** The play response is built
  before the surround is known (`PlaybackReadService` asks `describeItem` for
  the stream, then `PlayResponseService.toPlayResponse` attaches the surround),
  and in Plex any `maxResolution` forces a video re-encode
  (`expectedConversion` returns `'video'`), moving the cost to the server for
  files that direct-play today. On the Shield the christmas-hall box is
  exactly 1280x720 device pixels, so a 720p stream would be drawn 1:1, and a
  1080p source is scaled down by the GPU on every frame today. The way to do it: resolve the
  surround first in `PlaybackReadService.#response`/`resolve`, and when the
  definition sets `videoMaxHeight` and the source is taller than it, add
  `maxResolution` to the quality the descriptor and the mint use, before the
  risk-memory rung, never above an explicit cap. Measure the frame rate with
  the changes above first: if the clear picture closes the gap, a re-encode
  only costs.

For any new module or theme over a playing video: no `filter` or
`backdrop-filter`, no translucent layer over or behind the picture that changes,
no continuous animation outside the rail, nothing set from the clock that
causes layout, nothing that re-renders the Player, no blurred `box-shadow`,
images asked for at the size they are drawn, and a module that reads nothing
from the clock is memoized so the tick passes it by. Nothing on the media box
itself: no clip, radius, filter, opacity, `will-change` or resting transform,
and its size comes from layout, not a `scale()`. A theme that can live without
chrome over the picture registers a clear picture.

## Clips: the clip band and the change curtain

A queue item with a `segment: {start, end}` plays one piece cut from a whole
concert. `clipContext.js` puts `data.clip` on the payload: the window, the
clip's OWN name (`title`, the item's title; no surround payload holds it), the
whole it was cut from (`work`, the id less its `#n`), and what plays next
(`next: {title, subtitle, work, workTitle, workYear, step}`, read from the
Player's execution order; `step` is how many queue moves reach it, more than one
when a break sits between). The host polls the item every 250ms so a change is seen at
once, but re-reads the clip context (a deep copy of the queue) only on a change
or every 2s.

**`clip-band`** (the `christmas-hall` definition's `clip.bottom`): the piece
now playing is the band's loudest type, beside a small grid of the concert's
pieces with this one lit, over its own progress bar and clock. The concert is
not named in the band; the plate and the poster rail carry it. Up next, when
the next clip is from ANOTHER concert, is partitioned behind a gilt rule with
that concert's poster (`/api/v1/display/<work>?w=160&h=240`; the band also
fetches the rail-sized poster ahead, so the rail's request hits the cache) and reads "Next, from <concert> (<year>)" above the piece; from the same
concert it is just "Up next" and the name.

*The band's type is measured* (`clipBandFit.js`). A piece's name can be a
medley ("Pine Cones and Holly Berries / It's Beginning to Look a Lot Like
Christmas"), and at a fixed 1.75rem that wrapped to five lines and poured out
of the footer: over the picture, the clock off the screen, "Next, from" cut at
the top. The budget is the room from the footer's top to the frame's bottom,
less the footer's padding (the christmas garland's reserve) and any other band
regions. A bottom region's numeric `height` is a floor that grows with its
content, so the band's own box is never the budget. Up next is fitted first:
the grid gives it `fit-content` and the title the rest, so the title's width
depends on Up next's size, while Up next's fit depends only on the budget.
Fitted the other way round, the title was measured against the last clip's Up
next and wrapped past its lines when this clip's Up next grew back. The title's
size is then found between 1.75rem and a 0.875rem floor so the title column fits in at most two
lines, then three if it must, and past that it is clamped at three lines with
`surround.clip-band.unfittable` (warn). Every candidate size forces a layout, so
`fitDown` binary-searches 1px steps plus the floor itself (a handful of
layouts per clip change, not one per pixel); it relies on smaller type never
being taller, and a size it returns as fitting was always measured fitting. Up
next is set in em of one base size that ranges from 1rem to 0.72rem, its poster is held to the budget, and a band
still too short drops the other concert's name (the poster beside it shows
which concert). Up next is capped at 38% of the band, never a fixed 19rem, so
on a small screen the piece now playing keeps the width. A name that fits keeps
the stylesheet size. The fit logs `surround.clip-band.fit` (debug) when it
changes. `ClipBand.measure.test.jsx` checks it in Chromium at every fleet size.

*Up next is a button* on screens with a mouse or touch: a click or tap
dispatches `surround-advance` (`{step, source}`), and the host calls the
Player handle's `advance(step)`, which goes through the change curtain like any
other queue move (`surround.advance`, info). It takes no focus (`tabIndex -1`),
so the kiosk's remote keys stay the Player's. A gilt chevron after the title
marks it as tappable (touch screens have no hover); hover styling only applies
where the screen can hover. Past a break the move is ONE queue move of `step`
entries (`player/advanceSteps.js`), so the curtain shuts once; the handle
batches only when that is exactly what single steps would do (no on-deck item,
the step inside the queue) and steps singly otherwise.

**`poster-card`** (the rail): the poster as large as the rail allows, one
rotating fact, and the ensemble's mark at the foot from `composer.logo`,
resolved against `assetBase` like a composer portrait (the Tabernacle logo is
`library/christmas/tabernacle/logo.svg` on the media mount, named in that
domain's `_composer.yml`). Title, year and performers are not repeated: the
poster prints them and the plate (`Title · Year`, for a dated performance with
no provenance line) names them. A single work's plate line is fitted like a
container's (`fitPlate`) rather than cut by the ellipsis
at full size: 32.8px down to 24px (`PLATE_CEILING_PX`, `PLATE_FLOOR_PX` in
`fit.js`; 2.05rem and 1.5rem at the 16px root, but fixed px, they do not scale
with the root). The painted line is checked after the size lands and stepped down
if the name is still cut (three spans can set wider than the one measured
string); a line the fit refused is left alone, since it is cut at every size. A line that cannot be set whole even at the floor headlines the piece's
`short_title` instead (authored on the LIBRARY work,
`content/library/<domain>/.../<work>.yml`, beside `title` and `year`; the store
builds `piece` from the work file, and a `short_title` in a surround sidecar is
not read) (`surround.placard.short-title`, info), and with none
authored it keeps the ellipsis and warns `surround.placard.unfittable`.

**The change curtain** (`curtain.js`, `.surround-frame__curtain`): when the
item changes and either side is a clip, two panels close over the whole frame
in 380ms and part over 900ms once the new clip is READY: playing, not seeking,
inside its window, and every `<img>` in the frame settled. Never before 700ms,
always by 6s (`surround.curtain.timeout`, warn). ArtMode's recipe: `transform`
only, no filter; reduced motion cuts instead. A theme paints
`.surround-frame__curtain-panel` (christmas: pine velvet with a gilt seam).
Logs `surround.curtain.close` / `surround.curtain.open`.

## Sets: a picture inside a picture

A definition may carry a `set:` instead of regions. The picture then plays on
a screen inside a backdrop. The first set is `vintage-tv`: a 1950s television
in a living room, worn by vintage commercials.

```yaml
id: vintage-tv
set:
  backdrop: sets/vintage-tv/room.jpg   # behind everything, 16:9
  bezel: sets/vintage-tv/set.svg       # over the picture; the screen is a transparent hole
  screen: { x: 0.2073, y: 0.2269, w: 0.3125, h: 0.4167 }   # fractions of the 16:9 picture
```

- Asset refs are relative to `media/img/surround/`. A set belongs to a
  definition, not to a corpus.
- The frame's main column becomes a 16:9 canvas, contained in the screen. The
  backdrop and bezel fill the canvas, and the media box sits on `screen` between
  them. Nothing else changes in the tree, so the Player never remounts.
- The Player is untouched inside the screen. A sub-SD source still gets the CRT
  pass by its own resolution (`useUpscaleEffects`), so an old commercial
  reads as broadcast and an HD one does not.
- `resolveSet` (`set.js`) drops a set whose screen does not lie inside the
  picture. The definition then renders as a set-less frame.

**One frame for every item of a show.** A sidecar whose
`match: { contentId: <show or season>, children: true }` frames every item
whose season or show is that container. The item's own sidecar still wins.
That is how one sidecar dresses all of a commercial show's episodes:
`YamlSurroundStore.lookup` tries the item's `parentId`/`grandparentId` after
an id miss, and only answers from sidecars that opted in.

## Band configuration

Three keys on the surround definition (`_surrounds/<id>.yml`), beside `regions`
and `collapse`. Every one of them is optional; the frame resolves and defaults
each independently, so an unauthored — or misspelled — `band` block is the normal
case rather than an error.

```yaml
band:
  nowSide: right        # right (default) | left | dynamic
  nowHeading: auto      # auto (default) | always | never
  railDensity: names    # names (default) | bars
```

| Key | Meaning |
|---|---|
| `nowSide` | Which half of the band the NOW register occupies. `dynamic` follows the playhead — left under half-way, right at and past it, with hysteresis so a scrub on the mark cannot flap the layout — so the bond stays short. |
| `nowHeading` | Whether the NOW register prints the sounding segment's name. `auto` prints it only where the rail does not, which with the shipped rail means never: the rail names the segment and the bond points at it. |
| `railDensity` | What the segment rail itself prints. `bars` gives the **compact rail**: the rule, its barlines, the fills, the bond and the playhead, with no names, glosses or numerals under them, and a floor sized to that rather than to a named rail's. It is also what makes `nowHeading: auto` resolve the other way — with nothing named on the rule, the listening band is the only surface left that can say what is sounding. A definition that turns the rail compact should lower the region's own declared `height` too: a region floor authored in the definition still wins over the module's. |

The corpus field the band consumes is `piece.short_title` — the work's alternate
name, authored on the work in the library tree, used as the piece register's
standing label. Unauthored is a supported state and renders no header.

## Which way the band runs

The work-in-time modules — the segment rail and the listening band — take an
`orientation` on their region, beside `width`, `side` and `height`. It is `row`
(the default, and every shipped classical definition) or `column`.

**Nothing in the frame derives it.** A picture narrower than the screen wastes
WIDTH and has no height to spare, so its definition asks for a column — but that
is the definition's decision, and a 16:9 work with a deep hierarchy may ask for
the same thing. No code branches on aspect ratio, domain or corpus.

### The rail-carried layout

`_surrounds/playhouse-rail.yml`: identity, the timeline and both registers
stacked in one wide rail, nothing under the picture, and
`collapse.mediaReserve: 0` so the picture takes the whole column. Measured at the
living-room root — picture **576x432**, an exact 4:3 filling its column, 27% more
picture than the band-under arrangement, beside a rail 67px wider.

The rail sits on the **right** — the frame's default; it is `playhouse` that opts
into `side: left`. That puts the video flush left and the timeline's spine
directly against the picture, honouring the same law that keeps the horizontal
rule tight against the video's foot: the timeline is the picture's own edge, not
furniture beside it.

**Rows are equal.** Duration-proportional rows would give a long segment a tall
block and a short one a sliver too small to set its own name in; the horizontal
rail can afford proportion precisely because a narrow segment still gets a full
line of HEIGHT. Progress lives on the **spine**, in row space: lit from the top
down to the playhead at `(sounding row + fraction through it) / row count`. That
is the horizontal playhead's own rule, transposed — the same `playheadFraction`
called with equal shares, so `band.js` needed no change.

**The outer group rides in the mark.** A heading row per group costs ~100px of a
~260px rail, so the mark reads `I.1`, `II.1` and no heading rows are printed. It
COUNTS the levels; the corpus names them, and no name is read.

**Heights must be authored.** `PlayCard` and `CueTicker` are both
`container-type: size`: their contents do not contribute to their height, by
design, because they are built to be STRETCHED by their region. A region left
unauthored asks them for a height they deliberately do not have, and they
collapse to their floors. The bottom band has always known this — it authors
`segment-map: height 64` so the ticker's `fill` has something to claim. The rail
authors **card 130 + ticker 220**, leaving 190px for the list: eleven rows at the
living-room root's 17.28px floor.

**`facts: false`** turns the card's rotating fact off. It and the band's LEFT
register draw from the same work-level pool, so a rail carrying both prints the
same material twice — and the card is 220px with its fact against 130px without,
which is the height the column was short of.

**What does not exist on this axis:** folds (folding buys width; a column is
short of height), the accordion, group heading rows, and `nowSide` — with the
registers stacked the NOW one is simply the lower, so the bond's ground is a
fixed half that does not travel. The bond's connector goes too: rows sit between
the sounding row and the register below, so a weld is geometrically impossible.
The shared GROUND binds them instead, which is what the connector existed to do.

Enforced by "the timeline on a vertical axis" and "one rail, any corpus"
(`SegmentMap.test.jsx`) and "the rail-carried layout, measured"
(`band.measure.test.jsx`), at all three fleet roots.
