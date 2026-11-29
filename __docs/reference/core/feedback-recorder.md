# Feedback recorder

Any app can open a "Record feedback" overlay (`frontend/src/modules/Feedback/FeedbackOverlay.jsx`).
A person speaks a note; the backend saves the audio, snapshots the last 150
client log events, transcribes the audio and files one YAML item per note. The
collection is the triage inbox at `GET /api/v1/feedback`.

Children use the recorder too, mostly to play with the microphone. Every
person's recording is therefore **reviewed on what it says** before anyone is
alerted, and a screen that sends a silly one is paused for a while.

## Where things live

| What | Where |
|------|-------|
| Item | `household/feedback/{app}/{YYYY-MM}/{id}.yml` |
| Audio | `media/audio/feedback/{app}/{id}.{ext}` |
| Per-screen review state (pauses, blank runs) | `household/feedback/guard.yml` |
| Policy (optional) | `household/feedback/config.yml`, `review:` |
| Service | `__backend/src/3_applications/common/feedback/FeedbackService.mjs` |
| Review logic and the two decision questions | `__backend/src/3_applications/common/feedback/FeedbackReview.mjs` |
| API | `__backend/src/4_api/v1/routers/feedback.mjs` |

## Lifecycle of one recording

1. **Submit.** The overlay posts the audio with `context.deviceId` (the screen's
   `?device=` id from the logger). A screen that is paused gets **HTTP 429**
   `{ error: 'cooldown', until, reason }`; nothing is saved.
2. **Transcribe.** Whisper, in the background. The overlay polls the item.
3. **Review.** Before `transcriptStatus` turns `done`, so the overlay's poll sees
   the verdict together with the transcript:
   - **Blank:** no words, the transcriber reciting its own prompt back, or
     caption boilerplate Whisper invents on silence ("Thanks for watching!").
     A recording sent with no audio at all is blank too. A blank is never
     judged on its own (see below).
   - **Otherwise** the decision gateway (Jev) answers one choice question:
     `feedback` / `silly` / `abusive`. A non-feedback answer below
     `min_confidence` counts as feedback.
4. **Act.**
   - `feedback`: the "New feedback recording" alert goes out (high urgency).
   - `silly` / `abusive`: the item is kept with `status: dismissed` and
     `review.cooldownUntil`; no alert; the screen is paused.

The verdict is stored on the item as `review: { verdict, confidence, model,
reviewedAt, leaning?, cooldownUntil?, error? }`, and `list()` shows `verdict`.

## Pauses (cooldowns)

A pause is triggered only by a content verdict. How often a screen records
decides nothing on its own: eight real complaints in a row never pause it.

- The first pause lasts `cooldown_minutes`. Each further non-feedback verdict
  from the same screen within 24 hours doubles it, up to `max_cooldown_minutes`.
- The pause is per screen (`context.deviceId`). Screens without an id share one
  `unidentified` key.
- The overlay asks `GET /api/v1/feedback/cooldown?device=<id>` when it opens. While
  paused, Record is disabled, Redo is hidden, and the child sees: "This button is
  for telling us about a problem. Recording is paused until 2:15 PM."
- To lift a pause by hand, delete the screen's `lockedUntil` from `guard.yml`.

## Blank runs

One blank recording is as likely a quiet voice or a dead microphone as mischief,
so it is not judged. Each blank joins the screen's current run, and a spoken
recording resets the run. Once the run reaches `blank_run_review_after`, the run
itself goes to the gateway, again with each further blank. The gateway sees each
recording's length and gap, and how long ago this screen last recorded speech:

- `misuse`: the screen is paused (`verdict: blank-misuse` on the last item).
- `equipment`: one "Feedback microphone may not be working" alert per screen
  per day (normal urgency); no pause.
- `unclear`, or below `min_confidence`: nothing.

## Failure modes are lenient

The recorder exists so a complaint reaches a grown-up. If the gateway is not
configured, times out or answers malformed, the recording counts as feedback and
the alert goes out (`review.error` records why). If transcription fails, the
alert goes out without a review. A screen's own automatic reports
(`context.auto: true`) are never reviewed or paused.

## Config

Defaults live in `DEFAULT_REVIEW_POLICY`; the file is optional. Restart the
backend after editing it.

```yaml
# household/feedback/config.yml
review:
  enabled: true                # false: no review, alert on arrival (old behaviour)
  min_confidence: 0.6          # non-feedback answers below this count as feedback
  cooldown_minutes: 15         # first pause
  max_cooldown_minutes: 240    # cap after doubling
  blank_run_review_after: 3    # blanks in a row before the run is reviewed
  timeout_ms: 8000             # per gateway call
```

Gateway calls are attributed to `app: feedback, feature: recording-review` in
the AI usage ledger.

## Log events

| Event | When |
|-------|------|
| `feedback.created` | Item saved (`deviceId`, `hasAudio`) |
| `feedback.review.verdict` | Content verdict (`verdict`, `raw`, `confidence`, `model`) |
| `feedback.review.blank` | A blank joined the run (`runLength`) |
| `feedback.review.blank-run` | A run was reviewed (`cause`) |
| `feedback.review.unavailable` | Gateway failed; counted as feedback |
| `feedback.cooldown.started` | Screen paused (`strikes`, `minutes`, `until`) |
| `feedback.cooldown.refused` | A submission was refused while paused |
| `feedback.deleted` | Item deleted (`requester` IP, `verdict`); Redo in the overlay deletes |

```bash
curl -s {env.log_store_url}/select/logsql/query \
  -d 'query="feedback.review.verdict" AND _time:24h | stats by ("data.verdict") count()'
```

## Calibration

The content question was checked on 2026-11-28 against every transcript in the
inbox (about 170) plus hand-written short reports. Every real report passed,
including terse ones ("wrong", "no sound", "Nothing's going to work") and
children's long rambling ones; babble, name lists, counting, songs and insults
were caught. A child reporting a sibling ("can you please make my brother stop
stomping it?") passes as feedback, by design.
