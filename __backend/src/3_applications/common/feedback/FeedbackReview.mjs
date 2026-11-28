import { choice } from '#apps/common/ports/IDecisionGateway.mjs';

/**
 * FeedbackReview: decides whether a recorded feedback note is a real report or
 * a child playing with the microphone, and how long a screen's recorder stays
 * closed afterwards.
 *
 * The verdict comes from what was SAID, read by the decision gateway. How often
 * a screen records never decides anything on its own: a busy evening of real
 * complaints must never lock the recorder. Counting is used for exactly two
 * things, both downstream of a content verdict:
 *
 *   - how long the next cooldown lasts (each silly verdict in the last day
 *     doubles it, up to a cap), and
 *   - when a run of BLANK recordings has grown long enough to be reviewed as a
 *     run. One blank on its own is never judged: it is as likely a quiet voice
 *     or a bad microphone as mischief. A run is judged by the gateway too, on
 *     its shape (lengths, gaps, whether this screen's microphone has picked up
 *     speech recently).
 *
 * Every gateway failure resolves to "real feedback". The point of the recorder
 * is that a complaint reaches a grown-up; a reviewer outage must not cost one.
 */

export const DEFAULT_REVIEW_POLICY = Object.freeze({
  enabled: true,
  // A non-feedback verdict below this confidence is ignored (treated as real).
  minConfidence: 0.6,
  // First cooldown, doubled for each further strike in the last 24 hours.
  cooldownMinutes: 15,
  maxCooldownMinutes: 240,
  // Length of a run of blank recordings that gets reviewed as a run. Every
  // further blank in the same run is reviewed again.
  blankRunReviewAfter: 3,
  timeoutMs: 8000,
});

const STRIKE_WINDOW_MS = 24 * 60 * 60 * 1000;

export function resolveReviewPolicy(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const num = (v, fallback, min = 0) => (Number.isFinite(Number(v)) && Number(v) >= min ? Number(v) : fallback);
  const d = DEFAULT_REVIEW_POLICY;
  return Object.freeze({
    enabled: src.enabled === undefined ? d.enabled : src.enabled !== false,
    minConfidence: Math.min(1, num(src.min_confidence ?? src.minConfidence, d.minConfidence)),
    cooldownMinutes: num(src.cooldown_minutes ?? src.cooldownMinutes, d.cooldownMinutes, 1),
    maxCooldownMinutes: num(src.max_cooldown_minutes ?? src.maxCooldownMinutes, d.maxCooldownMinutes, 1),
    blankRunReviewAfter: Math.round(num(src.blank_run_review_after ?? src.blankRunReviewAfter, d.blankRunReviewAfter, 2)),
    timeoutMs: num(src.timeout_ms ?? src.timeoutMs, d.timeoutMs, 500),
  });
}

// Any script: a child speaking Mandarin is speech, not a blank.
const words = (s) => String(s || '').toLowerCase().match(/[\p{L}\p{N}']+/gu) || [];

// What Whisper writes on silent audio: video-caption boilerplate from its
// training data. Ten "Thanks for watching!" items sat in the piano inbox. They
// are not words anybody said, so they are blanks, not silly verdicts.
const SILENCE_HALLUCINATION = /\b(?:thanks?|thank you) for watching\b|\bsubscribe\b|\bsub(?:s|titles)? by\b/i;

/**
 * A transcript with nothing to review: empty, the transcriber reciting its own
 * prompt back (Whisper does this on near-silent audio, e.g. "A short spoken
 * software-feedback note."), or caption boilerplate it invents on silence.
 */
export function isBlankTranscript(text, transcribePrompt = '') {
  const t = words(text);
  if (t.length === 0) return true;
  if (t.length <= 14 && SILENCE_HALLUCINATION.test(String(text))) return true;
  const promptWords = new Set(words(transcribePrompt));
  if (promptWords.size === 0 || t.length < 3) return false;
  const echoed = t.filter((w) => promptWords.has(w)).length;
  return echoed / t.length >= 0.75;
}

/** Cooldown for a screen that has `strikes` silly verdicts in the last day (this one included). */
export function cooldownMs(strikes, policy) {
  const n = Math.max(1, strikes);
  const minutes = Math.min(policy.maxCooldownMinutes, policy.cooldownMinutes * 2 ** (n - 1));
  return minutes * 60 * 1000;
}

export function recentStrikes(strikes = [], nowMs) {
  return (Array.isArray(strikes) ? strikes : []).filter((s) => nowMs - Date.parse(s.at) < STRIKE_WINDOW_MS);
}

const CONTENT_QUESTION = choice(
  'The `transcript` is what somebody said into the "Record feedback" button on a '
  + 'household app (the `app` field; `piano` is a piano kiosk that children use). '
  + 'The button exists so a person can tell the grown-ups about a problem or an idea. '
  + 'Is this a real attempt to do that?',
  {
    feedback: 'A real report: something broken, wrong, confusing, too hard, annoying or wished for '
      + 'about the app, the piano, the screen, a game, a lesson or a song. Short, rude, angry, '
      + 'misspoken or childish reports still count ("this game is stupid, it keeps freezing"), and so '
      + 'do a few words that name a problem ("no sound", "frozen", "too loud", "wrong notes").',
    silly: 'Not a report: babble, noises, singing, jokes, made-up words, testing the microphone, '
      + 'talking to somebody else, or chatting about something that has nothing to do with the app.',
    abusive: 'Not a report: insults, swearing or hostility aimed at a person, with no problem or idea in it.',
  },
);

const BLANK_RUN_QUESTION = choice(
  'One screen made several feedback recordings in a row and every one came back with no '
  + 'words in it (`recordings`, oldest first; `secondsLong` is the length, `secondsAfterPrevious` '
  + 'the gap before it). `minutesSinceLastSpokenRecording` says when this screen last recorded '
  + 'actual speech (null if not in the last day). What most likely explains the run?',
  {
    misuse: 'Somebody is pressing record over and over without saying anything real, as a game.',
    equipment: 'The microphone is not picking up speech: a person tried to speak and nothing came through.',
    unclear: 'There is not enough to tell.',
  },
);

async function ask(gateway, state, question, policy) {
  const res = await gateway.evaluate(state, { q: question }, { timeout: policy.timeoutMs });
  const ans = res?.answers?.q;
  if (!ans || ans.type !== 'choice' || typeof ans.choice !== 'string') throw new Error('malformed answer');
  return { choice: ans.choice, confidence: Number.isFinite(ans.confidence) ? ans.confidence : 0, model: res.model || null };
}

/**
 * Review one spoken transcript.
 * @returns {Promise<{verdict: 'feedback'|'silly'|'abusive', confidence: number, model: string|null, raw?: string, error?: string}>}
 */
export async function reviewTranscript({ gateway, app, transcript, durationMs, policy }) {
  try {
    const ans = await ask(gateway, { app, transcript, secondsLong: Math.round((durationMs || 0) / 1000) }, CONTENT_QUESTION, policy);
    const flagged = ans.choice !== 'feedback' && ans.confidence >= policy.minConfidence;
    return { verdict: flagged ? ans.choice : 'feedback', confidence: ans.confidence, model: ans.model, raw: ans.choice };
  } catch (err) {
    return { verdict: 'feedback', confidence: 0, model: null, error: err.message };
  }
}

/**
 * Review a run of blank recordings from one screen.
 * @returns {Promise<{cause: 'misuse'|'equipment'|'unclear', confidence: number, model: string|null, error?: string}>}
 */
export async function reviewBlankRun({ gateway, run, lastSpokenAt, nowMs, policy }) {
  const recordings = run.map((r, i) => ({
    secondsLong: Math.round((r.durationMs || 0) / 1000),
    secondsAfterPrevious: i === 0 ? null : Math.round((Date.parse(r.at) - Date.parse(run[i - 1].at)) / 1000),
  }));
  const sinceSpoken = lastSpokenAt ? Math.round((nowMs - Date.parse(lastSpokenAt)) / 60000) : null;
  const state = {
    recordings,
    minutesSinceLastSpokenRecording: sinceSpoken !== null && sinceSpoken < 24 * 60 ? sinceSpoken : null,
  };
  try {
    const ans = await ask(gateway, state, BLANK_RUN_QUESTION, policy);
    const confident = ans.confidence >= policy.minConfidence;
    return { cause: confident ? ans.choice : 'unclear', confidence: ans.confidence, model: ans.model };
  } catch (err) {
    return { cause: 'unclear', confidence: 0, model: null, error: err.message };
  }
}
