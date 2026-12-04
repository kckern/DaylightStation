# Provenance scene

Before a movie or show starts, the player can name the streaming service it is
"from": the service's logo on a dark field, two lines reaching in from either side
with dots pulsing between them, then, when the film starts, the lines meet, the field
clears and the logo shrinks into the top-right corner and fades. There are no words
on screen.

Which service is shown is decided by the household's **rules** (see "Choosing the
service"): overrides, then the availability service's offers by priority group, then
fallbacks, so every title in scope can be represented even when the availability
service knows nothing about it. Scope is `kinds` (movies and shows; a show maps at the
show level, so every episode of Ted Lasso gets Apple TV) and `libraries` (by name;
Home Video Archive and Fitness stay out). The playback presentation contract is
page-global: the intro is installed for every player on a page that loaded the Media
entry, Fitness, Piano and School included, so the server-side scope is the guard. A
title out of scope, one whose answer is not in before the film has rolled 1 s, a
resume (unless after a long absence), or a recovery remount mid-film shows nothing.

Later this is meant to front real handoffs to those services; today the film still
plays from Plex and the bumper signals provenance only.

**Live channels** get the scene too. A content source listed in the config's `live`
block (household: `plex-live`, Plex's free channels, see
`__docs/reference/media/plex-live-tv.md`) answers with that block's one provider
(Plex Live TV: the Plex wordmark with "Live TV" under it), with no rules, no facts read
and no availability lookup. The Player asks for any item whose metadata says
`live: true`, by its whole `<source>:<channel>` id; the answer's `startSec` is 0, so
the scene covers the play request from the start.

## What the viewer sees

| Phase | Video | Scene |
|---|---|---|
| `linking` (random 5–10 s per play) | loading, or held on its first frame | field covers the video at once; logo fades in; lines creep in from both edges, with a new motion every play (below); three dots pulse in the gap |
| `linked` (~0.7 s) | resumed; begins on the video's `playing` | gap closes, a spark where the lines meet |
| `docked` (~4 s) | playing | field and lines dissolve; logo moves to the top-right corner at 80% opacity |
| `leaving` (~0.9 s) | playing | corner logo fades |

**Real progress.** A video shared from the phone gets the same scene, but its lines
follow the real fetch instead of the per-play motion (`progress` on
`ProvenanceHandoff`), its dots slow when no bytes have come for 2.5 s, and a failed
fetch pulls the lines back and dims the logo (`failed`). The scene holds for as long
as the fetch takes. See `__docs/reference/core/share.md`.

**Secondary logos** (config `secondary_logos`), when the answer carries any, sit
smaller in a row in the bottom third, below the lines, arriving just after the main
logo; they fade out when the field clears and never dock. One that will not load is
left out (warn `provenance.secondary-logo.failed`) and the scene plays without it.

Lines and dots take the service's `accent` from the config's `services` list (sent
with the answer; white when it names none). No service name, id, label or colour
is in the code: all of it is config. Timings are `SCENE_TIMING` in
`useSceneTimeline.js`; the hold is drawn uniformly from `linkMinMs`–`linkMaxMs` once
per title, handed to the Player as the intro's `minHoldMs`, and passed to the scene as
`--ph-link-ms`, so the lines take exactly that long. The Player holds longer if the
video is still loading.

**The connecting motion** is new for every play (`linkCurve.js`, `makeLinkPlan`): one
or two stops where the whole link waits (both lines freeze; the dots slow to a
2.4 s pulse and dim, then pick up with a hop as it moves again), uneven bursts between
them, and often a hang on one side only (the sides never freeze or move off on the
same frame). Stops fall between 10% and 86% of the hold and take at most 42% of it;
the lines always arrive at full reach exactly when the hold ends. The plan is injected
as per-play `@keyframes` for each line; the stops are timers for the dots
(`provenance-handoff--stalled`, `--resumed`).

**Contrast.** When the logo preloads, the player measures it (`logoContrast.js`): the
mean relative luminance of its opaque pixels against the field, as a WCAG ratio. Under
3:1 (the large-graphics threshold) the logo rides on a light rounded plate, in the centre
and docked. Netflix and Kanopy red do not need one. A newly added dark logo gets a
plate without any change; to avoid the plate, add a `<id>.white.svg` variant (Disney+'s
navy wordmark, about 2.5:1, has one: white wordmark, azure arc).

**The Player gates it.** The scene is the Media app's *intro* in the shared Player's
intro slot (`useVideoIntro` in the playback presentation contract): `useProvenanceIntro`
reports `pending` while the provider is looked up, `ready` once the logo has loaded,
`none` otherwise (including a lookup that failed or did not answer within 8 s,
`PROVENANCE_FETCH_TIMEOUT_MS`), plus `minHoldMs` and a `render(stage)` callback. A
title whose id is neither a numeric Plex rating key nor a live channel's id
(`provenanceLookupKey`) gets no intro at all (the lookup could never ask). The Player's `useIntroGate` owns all timing (see "Presentation
contract and the intro slot" in `__docs/reference/content/content-playback.md`):

- The scene starts from the play request, before the Player has fetched the
  title's play info. The provenance answer carries `startSec`: where a play of the
  title would start, read by the playback capability's read-only
  `peekStartPosition` (same resume rule as `/play`, no bookmark or sync write). When
  it is inside 5 s the scene covers the play-info fetch too; when it is a resume or
  unknown, the scene waits for the play info as before. The hold counts from when
  the scene first appeared.
- While `pending`, the Player holds its spinner back for up to 1.5 s
  (`INTRO_WAIT_COVER_MS`) so the scene is not preceded by a spinner flash; past that
  the spinner shows normally. If the answer arrives before the film has rolled 1 s,
  the scene still appears (the first frame is paused and held); after that the gate
  lets go (`late`).
- Once `ready`, it covers the spinner, holds the first frame until `minHoldMs` is
  over, resumes, and moves to `playing` (if resuming does not report `playing`
  within 2.5 s it moves on anyway).
- A video that has not produced a frame 20 s after the hold was due
  (`INTRO_COVER_CEILING_MS`) ends the intro, so a broken stream is never hidden
  behind the scene.
- It shows nothing on a resume (start past 5 s, including the resume target a
  remount carries) or on a recovery remount, **except** a resume after a long
  absence: the answer's `resumeShowsScene` (last played more than
  `scene.resume_after_hours`, default 6, ago) becomes the intro's `resumeOk`, and the
  scene covers the resume point instead.
- **One scene per run of the same show.** The scene says where the content is
  sourced from; for a run of episodes of one show that is already obvious, so only
  the first opens with it. The answer carries `titleKey` (an episode's or season's
  show), and the Player (`provenance/provenanceRun.js`, kept in sessionStorage so
  a screen reload mid-run does not restart it) skips the scene when a title of the
  same `titleKey` starts within the last play's length + 15 min of that play's
  start (`provenance.run-continued`). Every play extends the run, so an evening of
  one show shows the scene once; another show, or the same show later, opens with
  it again.
- **A restart replays it.** Once the scene is done (or was off for a resume), a seek
  from 10 s or later back to within 2 s of the top replays the scene as a fresh
  start: the video is held at the top for a new hold (`intro.replay`).
- The scene is drawn in the Player's intro layer, below its loading layer: the
  source-healing wait, its Skip and the exhausted/held recovery UI always paint over
  the scene.

`useSceneTimeline` maps the stage to the scene's phase: `covering`/`holding` draw
`linking`; entering `playing` runs `linked` → `docked` → `leaving`. The
content-filter bumper ("Edited for content") is held while the intro is up and, from
the first `playing` render, until the lines have met and the field has dissolved, so
on a filtered title it follows the scene instead of covering it.

`?provenance=0` on the page URL turns it off for that load.

### A shared video acknowledges what is loading

For a video shared from the phone (an item whose `share` names its job; see `../core/share.md`) the scene stays exactly as above (the logo
and the lines that follow the real fetch are the hero) and a secondary block sits at the bottom
(`ShareAcknowledgement`, `browser/share/`): the thumbnail (the backend's own relay,
`/api/v1/share/jobs/<job>/thumbnail`, never a third-party URL), the title (two lines at most,
ellipsized), the channel, and "Shared from <name>'s phone" (the sharer's display name from the
job status's `sharedBy`; "Shared from a phone" when unknown). Smaller and dimmer than the logo,
each part fades in when known, a late title appears when it arrives, nothing is drawn for
what is not known (never "Shared video", never an id or URL), and the block fades out as the
scene docks. It is not drawn for a failed share. It never delays the scene.

## Choosing the service

The rules live in `provenance.yml` (`domain/provenance/rules.mjs` reads them). Before
any of them, the **services** map turns the availability service's names into
provider ids (below). Then three stages, each read top to bottom, first match wins:

1. **overrides** beat the availability service. A match spends no lookup.
   Household: content filter active (certified for the `family` profile, the
   player's own default-on test) → VidAngel; a BYU studio (BYUtv, BYU Broadcasting,
   KBYU, Brigham Young University) → BYUtv, ahead of the next rule because some BYU
   titles are in the LDS collection; collection Living Scriptures or LDS → Living
   Scriptures; studio MagellanTV, CuriosityStream → their own service. A show with no
   studio in Plex gets one with `tools/cli/plex.cli.mjs set <id> --studio "..." --lock`
   (Relative Race → BYUtv), so rules stay on facts, not titles.
2. **priority** groups rank the availability service's offers. Only subscription
   (`sub`) and free (`free`) listings count; rent and buy never do. Household:
   subscribed (Prime Video, Peacock, YouTube TV) > library (Hoopla, Kanopy) > free
   (Tubi, Pluto TV, Freevee, Roku Channel, Crackle, YouTube) > any other service
   with a logo.
3. **fallbacks** when no offer qualifies. A fallback with `judge: true` hands the
   call to the decision model (Jev) at its place in the list (below). Household: Jev
   first; the rules after it are the backstop for when Jev is unavailable or unsure:
   movies before 1950 → Internet
   Archive; movies under 40 minutes → YouTube; the documentary libraries →
   CuriosityStream; anime (genre Anime) and Saturday-morning cartoons (shows with genre
   Animation from before 2000) → Crunchyroll; then by studio or network (Universal/NBC → Peacock, Paramount/CBS
   → Paramount+, Warner/HBO → Max, Disney/Fox/Marvel → Disney+, MGM/Amazon → Prime
   Video, Columbia/Sony → Netflix, Angel Studios → Living Scriptures, ...); then
   anything else → Prime Video, Peacock or YouTube (one per title, always the same).
   A show BYUtv airs from another studio carries a `BYUtv` label in Plex (The
   Chosen) and an override reads it.

A rule's `when` holds when all of its keys do; a list matches any item, case
insensitive:

| Key | Matches |
|---|---|
| `kind` | `movie`, `show` (an episode answers as its show) |
| `library` | the library's name |
| `studio` | whole words in the studio (or network) name: `MGM` matches "Metro-Goldwyn-Mayer (MGM)", `AMC` does not match "DreamCrew" |
| `collection`, `label` | one of the title's collections or labels |
| `genre` | one of the title's genres (from the media server; Anime, Animation) |
| `content_filter: active` | the content filter turns on for it by default |
| `year_before`, `shorter_than_min`, `longer_than_min` | year, running time in minutes (unknown never matches) |

`when: always` (or no `when`) matches anything; an unknown key never matches, so a
typo cannot catch every title. A rule's `provider` may be a list: one is picked per
title, stably (a hash of the title's key), so a title always lands on the same one. A
rule whose provider has no logo in `data/content/providers/` is skipped, and the
next rule is tried. The facts (studio, collections, labels, library, year, length)
come from the media-server adapter on every play; nothing in the rules names the
media server.

The answer's `source` is `override`, `availability`, `judge` or `fallback`; `tier` is the
priority group for an availability answer; `rule` names the rule that matched.

## Files

| What | Where |
|---|---|
| Household policy (scope, rules, refresh, reserve, scene, live) | `data/household/media/provenance.yml` (registry key `provenance`) |
| Availability cache (machine-written) | `media/content-providers/availability.yml` |
| Logos | `data/content/providers/<id>.svg` or `.png`; `<id>.white.svg` for a black logo on the dark field; `sources.yml` records where each came from |
| API key | system auth `watchmode.yml` → `api_key` |

```yaml
# data/household/media/provenance.yml (abridged)
enabled: true
kinds: [movie, show]
libraries: [Movies, Documentaries, TV Shows, Documentary Series]
lookup: { region: US, refresh_days: 30, quota_reserve: 100 }
scene: { resume_after_hours: 6 }
services:
  - { provider: none, names: [AppleTV] }   # Apple's rent/buy store
  - { provider: freevee, label: Freevee, names: [Amazon Freevee, Freevee] }
  - { provider: prime-video, label: Prime Video, match: '\bamazon\b|\bprime video\b' }
  - { provider: tubi, label: Tubi, names: [Tubi, Tubi TV] }
overrides:
  - { name: content filter, provider: vidangel, when: { content_filter: active } }
  - { name: living scriptures, provider: living-scriptures, when: { collection: [Living Scriptures, LDS] } }
priority:
  - { name: subscribed, providers: [prime-video, peacock, youtube-tv] }
  - { name: library, providers: [hoopla, kanopy] }
  - { name: free, providers: [tubi, pluto-tv, freevee, roku-channel, crackle, youtube] }
  - { name: other, providers: any }
fallbacks:
  - { name: early film, provider: archive-org, when: { kind: [movie], year_before: 1950 } }
  - { name: universal, provider: peacock, when: { studio: [Universal, NBC] } }
  - { name: anything else, provider: [peacock, prime-video], when: always }
```

An older file with `providers: { free: [...], subscribed: [...] }` and no `priority`
still works: it reads as free > subscribed > any.

### The judge (Jev)

```yaml
fallbacks:
  - name: jev
    judge: true          # ask Jev here; no provider of its own
    when: always
judge:
  instructions: Which streaming service would this title most plausibly be watched on? ...
  min_confidence: 0.35   # below this the pick is not used
  timeout_ms: 3000
  choices:               # provider id: when to pick it (the household's guidelines)
    living-scriptures: Latter-day Saint themed - church history, Joseph Smith, pioneers, ...
    crunchyroll: Anime, and Saturday-morning cartoons from the 1960s to 1990s
    tf1-plus: French-language titles - French productions, dubs, summary or title
    archive-org: Films from before about 1950 - silent films, early talkies, ...
```

Jev (`IDecisionGateway`, one `choice` question) sees the title's facts
(`judgeState`: title, original title, kind, year, library, studio, genres, countries,
collections, running time, the first 600 characters of the summary) and picks one
of the choices that has a logo. The pick is stored on the title's availability
record (`judged: { provider, choice, confidence, model, signature, at }`) and reused
on every later play, so Jev is asked once per title; a Watchmode refresh keeps it.
An answer under `min_confidence` is stored as `provider: null` (not asked again) and
the next fallback decides. `signature` is a hash of the brief: editing the
instructions or choices asks every title again on its next play. A failed or timed
out call is not stored, and the next fallback decides. No decision gateway
configured: judge rules are skipped. Usage is attributed to `media`/`provenance-judge`.

Logs: `provenance.judge.decided` (`choice`, `confidence`, `used`, `model`,
`elapsedMs`), `provenance.judge.failed`, `provenance.judge.store-failed`.

### Secondary logos

```yaml
secondary_logos:
  - logo: xfinity            # a logo file in the providers folder
    label: Xfinity           # its name (alt text, logs)
    for: all
  - logo: plex-pass
    label: Plex Pass
    for: paid                # `all`, services marked `paid: true` in `services`, or a list of provider ids
    except: [vidangel, living-scriptures, peacock, byutv, prime-video]
```

Every entry that fits applies, in list order (each logo once), after the service is
chosen (any stage). The code knows only the rule; which logos, which services and
the exceptions are all config. An entry whose logo file is missing is skipped.
Household: Xfinity (the internet provider) under every service; Plex Pass after it
under every paid service except VidAngel, Living Scriptures, Peacock, BYUtv and Prime
Video.

### Services: names to provider ids

The availability service spells services many ways ("Tubi TV", "Peacock Premium",
"Paramount+ (Via Amazon Prime)"). The config's `services` list maps them; the code
holds no service names. Each entry has a `provider` (the logo file name; `none`
drops the name), an optional `label` (alt text, logs), `paid: true` for a paid
subscription (used by `secondary_logos`), `accent` for the scene's line colour, and `names` (exact, ignoring
case, spaces and punctuation, `+` as "plus") and/or `match` (a case-insensitive
regular expression for a family of names). The first entry that fits wins, so put
specific names above patterns ("Amazon Freevee" above the Amazon pattern). A
`match` that does not compile logs `provenance.config.bad-match` and that entry
matches by `names` only.

Household: channels count as the app they are watched in (anything naming Amazon or
Prime Video → Prime Video, Hulu → Hulu, Roku → The Roku Channel, "Apple TV Channel"
→ Apple TV), except Freevee, which is its own free service.

**A name nothing fits is identified by its slug** ("Sling TV" → `sling-tv`, "AMC+" →
`amc-plus`), so adding a service is only a matter of dropping `<slug>.svg` into the
providers folder. It is seen within a minute. Stored records are re-read through
the map when the choice is made, so a map edit applies to titles already looked up.
Policy edits need a restart (household config is cached).

## Lookups and the monthly allowance

Watchmode allows 2,500 credits a month, and a title lookup costs 2. There is no
library sweep. A title is looked up when it is about to play (the player asks on
mount), and the answer is cached:

- A movie or show is recorded under its own rating key; an episode or season under
  its show.
- An override that matches spends no lookup at all.
- A kind outside `kinds` (a music track; a show when only movies are on) spends no
  lookup and records nothing. The Player asks for every Plex title it starts,
  music included, so this is what keeps the allowance for films.
- Plex `Guid` entries give the id: IMDb when present, else a typed TMDB id
  (`movie-603`, `tv-1396`). No external id: recorded with `note: no external id`,
  no lookup spent.
- A record is reused for `refresh_days`, including "found nowhere" (`offers: []`).
- Watchmode's `X-Account-Quota-Used` header is stored as `usage`; lookups stop at
  `quota - quota_reserve` for the rest of the month (a stale record is still served).
- A failed lookup serves the stale record if there is one, else nothing.
- Concurrent plays of one title share one lookup.

An uncached lookup took 160 to 460 ms in testing; a cached answer a few
milliseconds. The film never waits for one: the Player holds its spinner back for up
to 1.5 s and the scene still appears if the answer is in before the film has rolled
1 s; a slower first answer plays plain, and the next play has it.

## API

`/api/v1/provenance`:

- `GET /:ratingKey` (bare or `plex:`-prefixed) → `{ provenance: { ratingKey, provider, name, accent, tier, source, rule, offerType, checkedAt, logo, secondary: [{ logo, name }] } | null, startSec: number | null, resumeShowsScene: boolean }`.
  `startSec` and `resumeShowsScene` (`DescribePlayStart`) are read only when a
  provider was found; unknown when the read failed (warn `provenance.start.read-failed`).
- `GET /<source>:<channel>` (a live channel; the source must be in `live.sources`) →
  the same shape, `source: 'live'`, `startSec: 0`, `resumeShowsScene: false`.
- `GET /logo/:provider[?variant=white]` → the logo (white variant preferred when
  asked, else the base logo); cached for a day

## Code

| Layer | Path (under `__app_modules/media/media/`) |
|---|---|
| Domain rules | `server/domain/provenance/provenance.mjs` (offers, the services map, freshness), `rules.mjs` (the household's rules) |
| Use cases | `server/application/provenance/GetTitleProvenance.mjs`, `DescribePlayStart.mjs`, ports in `ports/` |
| Adapters | `server/adapters/provenance/` (Watchmode, Plex identity, YAML store, logo catalog) |
| Route + wiring | `server/api/provenance.mjs`, `server/composition/provenance.mjs` |
| Player | `browser/provenance/` (`useProvenance`, `useProvenanceIntro`, `useSceneTimeline`, `ProvenanceHandoff`, `linkCurve.js`, `playbackPresentation.jsx`); installed by `browser/playback.mjs` as the Player's `useVideoIntro` |
| Content filter status | `server/composition/content-filter.mjs` returns `filterStatus.isActive` alongside its router |

The Player hides its own plain spinner while the intro covers (never a state with
something to say), so Media's loading-suppression store is only the content filter's
skip card.

## Logs

Backend (`context.module: provenance`): `provenance.lookup.done` (providers found,
`quotaUsed`), `provenance.lookup.failed`, `provenance.lookup.quota-reserved`,
`provenance.lookup.no-external-id`, `provenance.content-filter.read-failed`,
`provenance.disabled` (no key or no Plex at boot).

Frontend (`component: provenance`): `provenance.ready`, `provenance.none`,
`provenance.fetch.failed` (`error: 'timeout'` after 8 s), `provenance.logo.failed`.
The gate itself logs from the Player (`component: intro-gate`): `intro.covering`,
`intro.holding` (debug), `intro.playing`, `intro.replay` (`from`, `to`),
`intro.off` (debug; warn for `cover-timeout`), `intro.resume-refused`.
