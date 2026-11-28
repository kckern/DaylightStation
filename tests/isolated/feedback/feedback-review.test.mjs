/**
 * Children found the piano's "Record feedback" button: 305 recordings in one
 * day, almost all babble. Each recording is now reviewed on what it SAYS; a
 * silly one closes that screen's recorder for a while, and a run of blank ones
 * is reviewed as a run. Frequency alone never decides anything.
 *
 * The transcriber and the decision gateway are fakes. Nothing leaves the process.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { FeedbackService } from '#apps/common/feedback/FeedbackService.mjs';
import {
  isBlankTranscript, cooldownMs, resolveReviewPolicy, DEFAULT_REVIEW_POLICY,
} from '#apps/common/feedback/FeedbackReview.mjs';
import { FilesystemFeedbackRepository } from '#adapters/feedback/FilesystemFeedbackRepository.mjs';

const PROMPT = 'A short spoken software-feedback note: a bug report, UX/layout quirk, or feature idea about an app the user was just using.';

describe('isBlankTranscript', () => {
  it('treats empty and whitespace as blank', () => {
    expect(isBlankTranscript('', PROMPT)).toBe(true);
    expect(isBlankTranscript('   ', PROMPT)).toBe(true);
    expect(isBlankTranscript(null, PROMPT)).toBe(true);
  });
  it('treats the transcriber reciting its prompt as blank', () => {
    expect(isBlankTranscript('A short spoken software-feedback note.', PROMPT)).toBe(true);
    expect(isBlankTranscript('A bug report, or feature idea about an app the user was just using.', PROMPT)).toBe(true);
  });
  it('treats Whisper\'s invented caption lines on silence as blank', () => {
    expect(isBlankTranscript('Thanks for watching!', PROMPT)).toBe(true);
    expect(isBlankTranscript('Thank you for watching.', PROMPT)).toBe(true);
    expect(isBlankTranscript('Subs by www.zeoranger.co.uk', PROMPT)).toBe(true);
    expect(isBlankTranscript("Thanks for watching, and don't forget to like, share and subscribe!", PROMPT)).toBe(true);
  });
  it('keeps real words, including a short complaint that shares a word with the prompt', () => {
    expect(isBlankTranscript('whisper whisper whisper', PROMPT)).toBe(false);
    expect(isBlankTranscript('no', PROMPT)).toBe(false);
    expect(isBlankTranscript('你叫什么名字? 我七岁', PROMPT)).toBe(false);
    expect(isBlankTranscript('The app keeps freezing when I play the song', PROMPT)).toBe(false);
  });
});

describe('cooldownMs', () => {
  const policy = resolveReviewPolicy({ cooldown_minutes: 15, max_cooldown_minutes: 60 });
  it('doubles per strike and stops at the cap', () => {
    expect(cooldownMs(1, policy)).toBe(15 * 60e3);
    expect(cooldownMs(2, policy)).toBe(30 * 60e3);
    expect(cooldownMs(3, policy)).toBe(60 * 60e3);
    expect(cooldownMs(9, policy)).toBe(60 * 60e3);
  });
  it('falls back to defaults for missing or nonsense config', () => {
    expect(resolveReviewPolicy(null)).toEqual({ ...DEFAULT_REVIEW_POLICY });
    expect(resolveReviewPolicy({ cooldown_minutes: -4 }).cooldownMinutes).toBe(DEFAULT_REVIEW_POLICY.cooldownMinutes);
  });
});

let dir;
let nowMs;
let notificationService;
let transcripts;
let gateway;

/** A gateway whose answer is chosen per question by looking at the state. */
function fakeGateway(answerFor) {
  return {
    isConfigured: () => true,
    evaluate: vi.fn(async (state) => {
      const ans = answerFor(state);
      if (ans instanceof Error) throw ans;
      return { model: 'jev-test', answers: { q: { type: 'choice', confidence: 0.9, ...ans } }, usage: {} };
    }),
  };
}

function makeService(extra = {}) {
  return new FeedbackService({
    feedbackRepository: new FilesystemFeedbackRepository({
      itemsRoot: path.join(dir, 'household', 'feedback'), mediaDir: path.join(dir, 'media'),
    }),
    transcriptionService: { transcribe: vi.fn(async () => transcripts.shift() ?? '') },
    decisionGateway: gateway,
    notificationService,
    resourcePresenter: (ref) => `/api/v1/feedback/${ref.app}/${ref.id}`,
    logger: { info() {}, warn() {}, error() {}, debug() {} },
    now: () => nowMs,
    ...extra,
  });
}

/** Create a recording and wait for transcription + review to finish. */
async function record(service, { device = 'yellow-room-tablet', durationMs = 4000, audio = true } = {}) {
  let pipeline = null;
  const original = service._transcribeInBackground.bind(service);
  service._transcribeInBackground = (...args) => { pipeline = original(...args); return pipeline; };
  const item = await service.create({
    app: 'piano', audioBuffer: audio ? Buffer.from('audio') : null, durationMs, context: { deviceId: device },
  });
  service._transcribeInBackground = original;
  if (pipeline) await pipeline;
  await new Promise((r) => setTimeout(r, 5));
  nowMs += 20_000;
  return service.get('piano', item.id);
}

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'feedback-review-'));
  nowMs = Date.parse('2026-11-28T18:00:00Z');
  notificationService = { send: vi.fn(async () => [{ delivered: true }]) };
  transcripts = [];
  gateway = fakeGateway((state) => {
    if (state.recordings) return { choice: 'misuse' };
    return { choice: /fr(ee|o)z|broken|stuck/i.test(state.transcript) ? 'feedback' : 'silly' };
  });
});

afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

describe('content review', () => {
  it('a real report alerts a grown-up after the verdict and leaves the recorder open', async () => {
    const service = makeService();
    transcripts.push('The song keeps freezing on the second page');
    const item = await record(service);

    expect(item.review.verdict).toBe('feedback');
    expect(item.transcriptStatus).toBe('done');
    expect(notificationService.send).toHaveBeenCalledTimes(1);
    expect(service.cooldown('yellow-room-tablet').locked).toBe(false);
  });

  it('a silly recording is kept, dismissed, sends no alert and pauses that screen', async () => {
    const service = makeService();
    transcripts.push('Google DING, Google PLEX, INFINITY!');
    const item = await record(service);

    expect(item.review.verdict).toBe('silly');
    expect(item.status).toBe('dismissed');
    expect(item.review.cooldownUntil).toBeTruthy();
    expect(notificationService.send).not.toHaveBeenCalled();
    expect(service.cooldown('yellow-room-tablet').locked).toBe(true);
    // Another screen is unaffected.
    expect(service.cooldown('office-piano').locked).toBe(false);
  });

  it('refuses a recording while paused, then accepts one after the cooldown ends', async () => {
    const service = makeService();
    transcripts.push('blah blah blah');
    await record(service);

    await expect(service.create({ app: 'piano', audioBuffer: Buffer.from('a'), context: { deviceId: 'yellow-room-tablet' } }))
      .rejects.toMatchObject({ name: 'FeedbackCooldownError' });

    nowMs += 16 * 60e3;
    transcripts.push('The piano is stuck on one note');
    const item = await record(service);
    expect(item.review.verdict).toBe('feedback');
  });

  it('each further silly verdict in a day lengthens the pause', async () => {
    const service = makeService();
    const pauses = [];
    for (let i = 0; i < 3; i += 1) {
      transcripts.push('fvvvrt');
      const item = await record(service);
      pauses.push(Date.parse(item.review.cooldownUntil) - Date.parse(item.created));
      nowMs = Date.parse(item.review.cooldownUntil) + 1000;
    }
    expect(pauses[1]).toBeGreaterThan(pauses[0]);
    expect(pauses[2]).toBeGreaterThan(pauses[1]);
  });

  it('a low-confidence silly answer is treated as real feedback', async () => {
    gateway = fakeGateway(() => ({ choice: 'silly', confidence: 0.4 }));
    const service = makeService();
    transcripts.push('it does a weird thing');
    const item = await record(service);
    expect(item.review.verdict).toBe('feedback');
    expect(notificationService.send).toHaveBeenCalledTimes(1);
  });

  it('a reviewer outage lets the recording through as real feedback', async () => {
    gateway = fakeGateway(() => new Error('jev down'));
    const service = makeService();
    transcripts.push('blah blah');
    const item = await record(service);
    expect(item.review.verdict).toBe('feedback');
    expect(item.review.error).toMatch(/jev down/);
    expect(notificationService.send).toHaveBeenCalledTimes(1);
    expect(service.cooldown('yellow-room-tablet').locked).toBe(false);
  });

  it('many real reports in a row never pause the recorder', async () => {
    const service = makeService();
    for (let i = 0; i < 8; i += 1) {
      transcripts.push(`It froze again, number ${i}`);
      await record(service);
    }
    expect(service.cooldown('yellow-room-tablet').locked).toBe(false);
    expect(notificationService.send).toHaveBeenCalledTimes(8);
  });

  it('never reviews a screen\'s own automatic report', async () => {
    const service = makeService();
    await service.create({ app: 'piano', audioBuffer: null, context: { auto: true, reason: 'playback-stall', deviceId: 'yellow-room-tablet' } });
    expect(gateway.evaluate).not.toHaveBeenCalled();
    expect(notificationService.send).toHaveBeenCalledTimes(1);
  });
});

describe('blank recordings', () => {
  it('one or two blanks are never judged and never pause', async () => {
    const service = makeService();
    transcripts.push('', '');
    const a = await record(service);
    await record(service);
    expect(a.review.verdict).toBe('blank');
    expect(gateway.evaluate).not.toHaveBeenCalled();
    expect(notificationService.send).not.toHaveBeenCalled();
    expect(service.cooldown('yellow-room-tablet').locked).toBe(false);
  });

  it('a run of blanks is reviewed as a run; misuse pauses the screen', async () => {
    const service = makeService();
    transcripts.push('', 'A short spoken software-feedback note.', '');
    await record(service);
    await record(service);
    const third = await record(service);

    expect(gateway.evaluate).toHaveBeenCalledTimes(1);
    const [state] = gateway.evaluate.mock.calls[0];
    expect(state.recordings).toHaveLength(3);
    expect(third.review.verdict).toBe('blank-misuse');
    expect(third.status).toBe('dismissed');
    expect(service.cooldown('yellow-room-tablet').locked).toBe(true);
  });

  it('recordings with no audio at all count toward the run', async () => {
    const service = makeService();
    for (let i = 0; i < 3; i += 1) await record(service, { audio: false, durationMs: 0 });
    expect(service.cooldown('yellow-room-tablet').locked).toBe(true);
  });

  it('a spoken recording resets the run', async () => {
    const service = makeService();
    transcripts.push('', '', 'The screen is broken', '', '');
    for (let i = 0; i < 5; i += 1) await record(service);
    // The run is 2 after the reset, short of the review length.
    expect(gateway.evaluate.mock.calls.filter(([s]) => s.recordings)).toHaveLength(0);
    expect(service.cooldown('yellow-room-tablet').locked).toBe(false);
  });

  it('an equipment verdict sends one microphone alert a day, not a pause', async () => {
    gateway = fakeGateway((state) => (state.recordings ? { choice: 'equipment' } : { choice: 'feedback' }));
    const service = makeService();
    transcripts.push('', '', '', '');
    for (let i = 0; i < 4; i += 1) await record(service);

    expect(service.cooldown('yellow-room-tablet').locked).toBe(false);
    const mic = notificationService.send.mock.calls.filter(([n]) => n.metadata?.kind === 'feedback-microphone');
    expect(mic).toHaveLength(1);
  });
});

describe('deletion', () => {
  it('logs who deleted an item', async () => {
    const info = vi.fn();
    const service = makeService({ logger: { info, warn() {}, error() {}, debug() {} } });
    transcripts.push('It froze');
    const item = await record(service);
    service.remove('piano', item.id, { requester: '10.0.0.5' });
    expect(info).toHaveBeenCalledWith('feedback.deleted', expect.objectContaining({ id: item.id, requester: '10.0.0.5', verdict: 'feedback' }));
  });
});
