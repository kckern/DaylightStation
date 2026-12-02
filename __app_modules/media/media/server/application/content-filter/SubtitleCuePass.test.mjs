import { describe, expect, it, vi } from 'vitest';
import { SubtitleCuePass } from './SubtitleCuePass.mjs';
import { SUBTITLE_PASS_DEFAULTS } from '../../domain/content-filter/subtitleCues.mjs';
import { compileWordList } from '../../domain/content-filter/subtitleWords.mjs';
import { SITUATION_GROUPS } from '../../../../../../shared/contracts/content-filter/categories.mjs';

/** Invented lines 10 s apart (gaps over 4 s, so a situation cue is its anchor line alone). */
const makeLines = (n, text = (i) => `Line ${i} Of The Story`) =>
  Array.from({ length: n }, (_, i) => ({ start: i * 10, end: i * 10 + 2, text: text(i) }));

const quietLogger = () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() });
const noSleep = () => vi.fn(async () => {});
const NO_OVERLAP = { ...SUBTITLE_PASS_DEFAULTS, overlap: 0 };

const isWordCall = (questions) => 'use' in questions;

/** Situation answers: every group absent unless `found` says otherwise. */
const situationAnswers = (found = {}) => {
  const answers = {};
  for (const g of SITUATION_GROUPS) {
    const f = found[g.key];
    answers[`${g.key}_present`] = { type: 'yesNo', probability: f?.probability ?? 0.1 };
    answers[`${g.key}_line`] = { type: 'choice', choice: f?.line ?? 'l0', confidence: 0.9, probabilities: {} };
    if (g.leaves) {
      const leaf = f?.leaf ?? Object.keys(g.leaves)[0];
      answers[`${g.key}_leaf`] = { type: 'choice', choice: leaf, confidence: 0.9, probabilities: {} };
    }
  }
  return { model: 'jev-test-1', answers, usage: { inputTokens: 100, outputTokens: null } };
};

const gateway = (impl) => ({ isConfigured: () => true, evaluate: vi.fn(impl) });

describe('SubtitleCuePass situation questions', () => {
  it('asks per group whether it is present, which line, and which leaf when the group has leaves', () => {
    const qs = SubtitleCuePass.situationQuestions(makeLines(3));
    expect(qs.violence_present).toMatchObject({ type: 'yesNo' });
    expect(qs.violence_line.type).toBe('choice');
    expect(qs.violence_line.options).toEqual({ l0: 'Line 0 Of The Story', l1: 'Line 1 Of The Story', l2: 'Line 2 Of The Story' });
    expect(Object.keys(qs.violence_leaf.options)).toEqual(Object.keys(SITUATION_GROUPS[0].leaves));
    expect(qs.frightening_present).toBeTruthy();
    expect(qs.frightening_leaf).toBeUndefined();
  });
  it('a one-line stretch asks no line question', () => {
    const qs = SubtitleCuePass.situationQuestions(makeLines(1));
    expect(qs.violence_present).toBeTruthy();
    expect(qs.violence_line).toBeUndefined();
  });
});

describe('SubtitleCuePass', () => {
  it('makes one call per stretch and a cue for a group over minPresent, anchored on the chosen line', async () => {
    const g = gateway(async () => situationAnswers({ violence: { probability: 0.8, line: 'l3', leaf: 'violence_blood_gore/implied' } }));
    const lines = makeLines(12);
    const pass = new SubtitleCuePass({ decisionGateway: g, logger: quietLogger(), sleep: noSleep() });
    const out = await pass.run({ contentId: 'plex:1', title: 'Film A', lines, wordList: null, wordPass: false });
    expect(g.evaluate).toHaveBeenCalledTimes(1);
    const [state, , options] = g.evaluate.mock.calls[0];
    expect(state.title).toBe('Film A');
    expect(state.lines[3]).toEqual({ id: 'l3', text: 'Line 3 Of The Story' });
    expect(options).toEqual({ timeout: SUBTITLE_PASS_DEFAULTS.timeoutMs });
    expect(out.cues).toHaveLength(1);
    expect(out.cues[0]).toMatchObject({ category: 'violence_blood_gore/implied', source: 'subtitles', confidence: 0.8 });
    expect(out.cues[0].evidence[0].at).toBe(lines[3].start);
    expect(out).toMatchObject({ stretches: { total: 1, read: 1, failed: 0 }, unread: [], model: 'jev-test-1', failed: null });
  });

  it('skips a group under minPresent', async () => {
    const g = gateway(async () => situationAnswers({ violence: { probability: 0.4, line: 'l3' } }));
    const out = await new SubtitleCuePass({ decisionGateway: g, logger: quietLogger(), sleep: noSleep() })
      .run({ lines: makeLines(12), wordPass: false });
    expect(out.cues).toEqual([]);
    expect(out.failed).toBeNull();
  });

  it('marks a situation under minConfidence unsure-able', async () => {
    const g = gateway(async () => situationAnswers({ frightening: { probability: 0.65, line: 'l5' } }));
    const out = await new SubtitleCuePass({ decisionGateway: g, logger: quietLogger(), sleep: noSleep() })
      .run({ lines: makeLines(12), wordPass: false });
    expect(out.cues).toHaveLength(1);
    expect(out.cues[0]).toMatchObject({ category: 'frightening_intense', confidence: 0.65 });
  });

  it('retries once, then records the stretch as unread and still saves the rest', async () => {
    const lines = makeLines(36);
    const g = gateway(async (state) => {
      if (state.lines[0].text === lines[12].text) throw new Error('request timed out');
      return situationAnswers({ violence: { probability: 0.9, line: 'l1' } });
    });
    const sleep = noSleep();
    const logger = quietLogger();
    const out = await new SubtitleCuePass({ decisionGateway: g, config: NO_OVERLAP, logger, sleep })
      .run({ contentId: 'plex:1', lines, wordPass: false });
    expect(g.evaluate).toHaveBeenCalledTimes(4);
    expect(sleep).toHaveBeenCalledWith(2000);
    expect(out.stretches).toEqual({ total: 3, read: 2, failed: 1 });
    expect(out.unread).toHaveLength(1);
    expect(out.unread[0]).toMatchObject({ in: lines[12].start, out: lines[23].end, reason: 'timeout' });
    expect(out.failed).toBeNull();
    expect(out.cues.map((c) => c.evidence[0].at)).toEqual([lines[1].start, lines[25].start]);
    expect(logger.warn).toHaveBeenCalledWith('content-filter.subtitles.batch-failed', expect.objectContaining({ stretch: 1, attempts: 2, reason: 'timeout' }));
  });

  it('treats malformed output like a failed answer: retried, then unread with its reason', async () => {
    const lines = makeLines(36);
    const g = gateway(async (state) => (state.lines[0].text === lines[24].text ? { model: 'jev-test-1', answers: {} } : situationAnswers()));
    const out = await new SubtitleCuePass({ decisionGateway: g, config: NO_OVERLAP, logger: quietLogger(), sleep: noSleep() })
      .run({ lines, wordPass: false });
    expect(g.evaluate).toHaveBeenCalledTimes(4);
    expect(out.unread).toEqual([{ in: lines[24].start, out: lines[35].end, reason: 'malformed' }]);
    expect(out.failed).toBeNull();
  });

  it('fails when more than half the stretches go unanswered', async () => {
    const lines = makeLines(36);
    const g = gateway(async (state) => {
      if (state.lines[0].text !== lines[0].text) throw new Error('boom');
      return situationAnswers({ violence: { probability: 0.9 } });
    });
    const out = await new SubtitleCuePass({ decisionGateway: g, config: NO_OVERLAP, logger: quietLogger(), sleep: noSleep() })
      .run({ lines, wordPass: false });
    expect(out.stretches).toEqual({ total: 3, read: 1, failed: 2 });
    expect(out.failed).toEqual({ reason: 'unanswered', text: 'Jev did not answer for 2 of 3 stretches; nothing was saved.' });
  });

  it('fails up front with no model', async () => {
    const out = await new SubtitleCuePass({ decisionGateway: null, logger: quietLogger(), sleep: noSleep() })
      .run({ lines: makeLines(12), wordPass: true, wordList: { words: { hell: { group: 'profanity' } } } });
    expect(out.failed).toEqual({ reason: 'no-model', text: 'No decision model configured: the subtitles cannot be read.' });
    expect(out.cues).toEqual([]);

    const g = { isConfigured: () => false, evaluate: vi.fn() };
    const out2 = await new SubtitleCuePass({ decisionGateway: g, logger: quietLogger(), sleep: noSleep() })
      .run({ lines: makeLines(12), wordPass: false });
    expect(out2.failed.reason).toBe('no-model');
    expect(g.evaluate).not.toHaveBeenCalled();
  });

  it("keeps every listed word; Jev's doubt only marks it", async () => {
    const wordList = compileWordList({ words: { hell: { group: 'profanity', tier: 'strict' }, damn: { group: 'profanity', tier: 'strict' } } });
    const lines = makeLines(12, (i) => (i === 2 ? 'Go To Hell' : i === 6 ? 'Damn It' : `Line ${i}`));
    const g = gateway(async (state, questions) => {
      if (!isWordCall(questions)) return situationAnswers();
      if (state.word === 'damn') throw new Error('boom');
      return { model: 'jev-test-1', answers: {
        use: { type: 'choice', choice: 'none', confidence: 0.9, probabilities: { none: 0.9 } },
        severity: { type: 'score', score: 0, confidence: 0.8, probabilities: [1, 0, 0] },
      } };
    });
    const out = await new SubtitleCuePass({ decisionGateway: g, logger: quietLogger(), sleep: noSleep() })
      .run({ lines, wordList, wordPass: true });
    const words = out.cues.filter((c) => c.subtitles.pass === 'words');
    expect(words).toHaveLength(2);
    expect(words[0]).toMatchObject({ label: 'hell', type: 'mute', subtitles: { pass: 'words', judged: 'innocent' } });
    expect(words[0].evidence).toEqual([{ at: lines[2].start, text: 'Go To Hell' }]);
    expect(words[1]).toMatchObject({ label: 'damn', subtitles: { pass: 'words', judged: 'unjudged' } });

    const g2 = gateway(async (state, questions) => {
      if (!isWordCall(questions)) return situationAnswers();
      return { model: 'jev-test-1', answers: {
        use: { type: 'choice', choice: 'profanity', confidence: 0.9, probabilities: {} },
        severity: { type: 'score', score: 0, confidence: 0.8, probabilities: [1, 0, 0] },
      } };
    });
    const out2 = await new SubtitleCuePass({ decisionGateway: g2, config: { ...SUBTITLE_PASS_DEFAULTS, maxWordChecks: 1 }, logger: quietLogger(), sleep: noSleep() })
      .run({ lines, wordList, wordPass: true });
    const sent = g2.evaluate.mock.calls.filter(([, q]) => isWordCall(q)).map(([s]) => s.word);
    expect(sent).toEqual(['hell']);
    expect(out2.cues.filter((c) => c.subtitles.pass === 'words').map((c) => c.subtitles.judged)).toEqual(['agree', 'unjudged']);
  });

  it('word cues stand when a stretch of the situation pass fails', async () => {
    const wordList = compileWordList({ words: { hell: { group: 'profanity', tier: 'strict' } } });
    const lines = makeLines(36, (i) => (i === 14 ? 'Go to hell' : `Line ${i}`));
    const g = gateway(async (state, questions) => {
      if (isWordCall(questions)) return { model: 'jev-test-1', answers: {
        use: { type: 'choice', choice: 'profanity', confidence: 0.9, probabilities: {} },
        severity: { type: 'score', score: 0, confidence: 0.8, probabilities: [1, 0, 0] },
      } };
      if (state.lines[0].text === 'Line 12') throw new Error('boom');
      return situationAnswers();
    });
    const out = await new SubtitleCuePass({ decisionGateway: g, config: NO_OVERLAP, logger: quietLogger(), sleep: noSleep() })
      .run({ lines, wordList, wordPass: true });
    expect(out.failed).toBeNull();
    expect(out.unread).toEqual([{ in: lines[12].start, out: lines[23].end, reason: 'failed' }]);
    expect(out.cues).toHaveLength(1);
    expect(out.cues[0]).toMatchObject({ label: 'hell', subtitles: { pass: 'words', judged: 'agree' } });
  });

  it('wordPass false finds no words', async () => {
    const wordList = compileWordList({ words: { hell: { group: 'profanity' } } });
    const g = gateway(async () => situationAnswers());
    const out = await new SubtitleCuePass({ decisionGateway: g, logger: quietLogger(), sleep: noSleep() })
      .run({ lines: makeLines(12, () => 'go to hell'), wordList, wordPass: false });
    expect(g.evaluate.mock.calls.some(([, q]) => 'use' in q || 'severity' in q)).toBe(false);
    expect(out.cues).toEqual([]);
  });

  it('reports progress per stretch', async () => {
    const onProgress = vi.fn();
    const g = gateway(async () => situationAnswers());
    await new SubtitleCuePass({ decisionGateway: g, config: NO_OVERLAP, logger: quietLogger(), sleep: noSleep() })
      .run({ lines: makeLines(36), wordPass: false, onProgress });
    expect(onProgress.mock.calls.map(([p]) => p)).toEqual([{ done: 1, total: 3 }, { done: 2, total: 3 }, { done: 3, total: 3 }]);
  });

  it('merges the same situation found in two overlapping stretches into one cue', async () => {
    const lines = makeLines(22); // stretches [0,12) and [10,22) share lines 10 and 11
    const g = gateway(async (state) => situationAnswers({
      violence: { probability: 0.9, line: state.lines[0].text === lines[0].text ? 'l11' : 'l1' },
    }));
    const out = await new SubtitleCuePass({ decisionGateway: g, logger: quietLogger(), sleep: noSleep() })
      .run({ lines, wordPass: false });
    expect(g.evaluate).toHaveBeenCalledTimes(2);
    expect(out.cues).toHaveLength(1);
    expect(out.cues[0].evidence.map((e) => e.at)).toEqual([lines[11].start]);
  });

  it('attributes its spend to the subtitles feature and logs a summary', async () => {
    const inner = gateway(async () => situationAnswers());
    const scopedGw = { ...inner, scoped: vi.fn(() => inner) };
    const logger = quietLogger();
    await new SubtitleCuePass({ decisionGateway: scopedGw, logger, sleep: noSleep() }).run({ contentId: 'plex:1', lines: makeLines(12), wordPass: false });
    expect(scopedGw.scoped).toHaveBeenCalledWith({ app: 'media', feature: 'content-filter-subtitles' });
    expect(inner.evaluate).toHaveBeenCalledTimes(1);
    expect(logger.info).toHaveBeenCalledWith('content-filter.subtitles.summary', expect.objectContaining({
      contentId: 'plex:1', words: 0, situations: 0, read: 1, failed: 0, model: 'jev-test-1', ms: expect.any(Number),
    }));
  });

  it('an outage stops once the share is exceeded', async () => {
    const lines = makeLines(36);
    const g = gateway(async () => { throw new Error('boom'); });
    const config = { ...NO_OVERLAP, maxUnreadShare: 0.5 };
    const out = await new SubtitleCuePass({ decisionGateway: g, config, logger: quietLogger(), sleep: noSleep() })
      .run({ lines, wordPass: false });
    // Stretches 1 and 2 each take 2 calls; after 2 of 3 failed the outcome is decided.
    expect(g.evaluate).toHaveBeenCalledTimes(4);
    expect(g.evaluate.mock.calls.some(([state]) => state.lines[0].text === lines[24].text)).toBe(false);
    expect(out.failed).toEqual({ reason: 'unanswered', text: 'Jev did not answer for 2 of 3 stretches; nothing was saved.' });
    expect(out.cues).toEqual([]);
  });

  it('waits out a rate limit as Jev asks, at most 30 s', async () => {
    const rateLimited = (retryAfter) => Object.assign(new Error('Rate limit exceeded'), { status: 429, retryAfter });
    let calls = 0;
    const g = gateway(async () => {
      calls++;
      if (calls === 1) throw rateLimited(7);
      if (calls === 3) throw rateLimited(600);
      return situationAnswers();
    });
    const sleep = noSleep();
    await new SubtitleCuePass({ decisionGateway: g, config: NO_OVERLAP, logger: quietLogger(), sleep })
      .run({ lines: makeLines(24), wordPass: false });
    expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([7000, 30000]);
  });

  it('unread spans cover only lines no answered stretch read, merged when they touch', async () => {
    const lines = makeLines(42); // default overlap 2: [0,12) [10,22) [20,32) [30,42)
    const g = gateway(async (state) => {
      const first = state.lines[0].text;
      if (first === lines[10].text || first === lines[20].text) throw new Error('boom');
      return situationAnswers();
    });
    const out = await new SubtitleCuePass({ decisionGateway: g, config: { ...SUBTITLE_PASS_DEFAULTS, maxUnreadShare: 0.75 }, logger: quietLogger(), sleep: noSleep() })
      .run({ lines, wordPass: false });
    expect(out.stretches).toEqual({ total: 4, read: 2, failed: 2 });
    // Lines 0-11 and 30-41 were read; 12-29 were not.
    expect(out.unread).toEqual([{ in: lines[12].start, out: lines[29].end, reason: 'failed' }]);
  });

  it('an unconfigured model is no-model even for a film too long to stretch', async () => {
    const g = { isConfigured: () => false, evaluate: vi.fn() };
    const out = await new SubtitleCuePass({ decisionGateway: g, logger: quietLogger(), sleep: noSleep() })
      .run({ lines: makeLines(20000), wordPass: false });
    expect(out.failed.reason).toBe('no-model');
    expect(g.evaluate).not.toHaveBeenCalled();
  });

  it("a word judged into a group the list does not have stays unjudged", async () => {
    const wordList = compileWordList({ words: { hell: { group: 'profanity', tier: 'strict' } } });
    const lines = makeLines(12, (i) => (i === 2 ? 'go to hell' : `Line ${i}`));
    const g = gateway(async (state, questions) => {
      if (!isWordCall(questions)) return situationAnswers();
      return { model: 'jev-test-1', answers: {
        use: { type: 'choice', choice: '../../evil', confidence: 0.99, probabilities: {} },
        severity: { type: 'score', score: 2, confidence: 0.8, probabilities: [0, 0, 1] },
      } };
    });
    const out = await new SubtitleCuePass({ decisionGateway: g, logger: quietLogger(), sleep: noSleep() })
      .run({ lines, wordList, wordPass: true });
    expect(out.cues).toHaveLength(1);
    expect(out.cues[0]).toMatchObject({ category: 'language/profanity/hell', subtitles: { judged: 'unjudged' } });
  });
});
