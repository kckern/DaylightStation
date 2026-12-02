// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import yaml from 'js-yaml';
import { runSubtitles } from './subtitlesCommand.mjs';
import { SITUATION_GROUPS } from '../../../../../shared/contracts/content-filter/categories.mjs';

const WORDS = {
  meta: { source: 'fixture' },
  words: {
    hell: { group: 'profanity', tier: 'strict', forms: ['hell'] },
    jerk: { group: 'childish', tier: 'strict', forms: ['jerk'] },
  },
};

const RUNTIME_SEC = 600;

const ts = (sec) => {
  const ms = Math.round(sec * 1000);
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`;
};
/** Invented subtitle lines -> SRT bytes. */
const srt = (lines) => Buffer.from(lines.map(([start, end, text], i) => `${i + 1}\n${ts(start)} --> ${ts(end)}\n${text}\n`).join('\n'));

const FITS = srt([[10, 12, 'What the HELL is this?'], [300, 302, 'We should go now.'], [550, 552, 'Goodbye.']]);
const QUIET = srt([[10, 12, 'A quiet morning.'], [300, 302, 'We should go now.'], [550, 552, 'Goodbye.']]);
const RUNS_PAST = srt([[10, 12, 'A quiet morning.'], [RUNTIME_SEC + 298, RUNTIME_SEC + 300, 'The end.']]);

const part = (streams, audio = 'eng') => ({
  Stream: [{ id: 100, streamType: 1, codec: 'h264' }, { id: 101, streamType: 2, languageCode: audio, selected: true }, ...streams],
});
const meta = (streams, audio) => ({ title: 'Film A', year: 2001, duration: RUNTIME_SEC * 1000, Media: [{ Part: [part(streams, audio)] }] });
const textStream = (id, extra = {}) => ({ id, streamType: 3, codec: 'srt', languageCode: 'eng', displayTitle: `English ${id}`, ...extra });

/** Situation answers with every group absent. */
const absent = () => {
  const answers = {};
  for (const g of SITUATION_GROUPS) {
    answers[`${g.key}_present`] = { type: 'yesNo', probability: 0 };
    answers[`${g.key}_line`] = { type: 'choice', choice: 'l0', confidence: 0.9 };
    if (g.leaves) answers[`${g.key}_leaf`] = { type: 'choice', choice: Object.keys(g.leaves)[0], confidence: 0.9 };
  }
  return { model: 'jev-test-1', answers };
};
const wordAnswer = () => ({ model: 'jev-test-1', answers: { use: { choice: 'profanity', confidence: 0.9 }, severity: { score: 0, confidence: 0.9 } } });
const fakeGateway = (onEvaluate = () => {}) => ({
  isConfigured: () => true,
  evaluate: vi.fn(async (state, questions) => {
    await onEvaluate(state, questions);
    return 'use' in questions ? wordAnswer() : absent();
  }),
});

describe('runSubtitles', () => {
  let root; let dataFilterDir; let mediaFilterDir; let log; let print;
  const edlPath = () => path.join(mediaFilterDir, 'edl', '123.edl.yml');
  const overridePath = () => path.join(dataFilterDir, 'overrides', '123.yml');

  const run = ({ metadata, streams = {}, gateway = fakeGateway(), flags = {}, args = [], ...rest }) => runSubtitles({
    rk: '123', flags, args, dataFilterDir, mediaFilterDir,
    fetchMetadata: async () => metadata,
    fetchStream: async (stream) => {
      const body = streams[stream.id];
      if (body instanceof Error) throw body;
      if (!body) throw new Error(`no stream ${stream.id}`);
      return body;
    },
    decisionGateway: gateway, log, print, now: () => new Date('2026-12-01T10:00:00Z'),
    ...rest,
  });

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-subtitles-'));
    dataFilterDir = path.join(root, 'data');
    mediaFilterDir = path.join(root, 'media');
    fs.mkdirSync(dataFilterDir, { recursive: true });
    fs.mkdirSync(mediaFilterDir, { recursive: true });
    fs.writeFileSync(path.join(dataFilterDir, 'bad-words.yml'), yaml.dump(WORDS));
    log = vi.fn();
    print = vi.fn();
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  it('tries the next stream when the first is timed for another copy', async () => {
    const out = await run({
      metadata: meta([textStream(1, { key: '/library/streams/1' }), textStream(2)]),
      streams: { 1: RUNS_PAST, 2: FITS }, args: ['--write'],
    });
    expect(out.written).toBe(true);
    const edl = yaml.load(fs.readFileSync(edlPath(), 'utf8'));
    expect(edl.subtitles.streamId).toBe(2);
    expect(out.edl.subtitles.streamId).toBe(2);
    const clocks = log.mock.calls.filter(([e]) => e === 'content-filter.subtitles.clock').map(([, d]) => d);
    expect(clocks[0]).toMatchObject({ streamId: 1, fits: false, runtime: RUNTIME_SEC });
    expect(clocks[1]).toMatchObject({ streamId: 2, fits: true });
    const tried = log.mock.calls.filter(([e]) => e === 'content-filter.subtitles.stream').map(([, d]) => d);
    expect(tried.map((t) => t.id)).toEqual([1, 2]);
    expect(tried[0]).toMatchObject({ language: 'eng', codec: 'srt', why: 'runs-past' });
  });

  it('--streams gives the ids to try, in order', async () => {
    const out = await run({
      metadata: meta([textStream(1), textStream(2)]), streams: { 1: FITS, 2: FITS }, flags: { streams: '2,1' },
    });
    expect(out.edl.subtitles.streamId).toBe(2);
  });

  it('a stream whose fetch fails moves on to the next', async () => {
    const out = await run({ metadata: meta([textStream(1), textStream(2)]), streams: { 1: new Error('socket hang up'), 2: FITS } });
    expect(out.edl.subtitles.streamId).toBe(2);
    const tried = log.mock.calls.filter(([e]) => e === 'content-filter.subtitles.stream').map(([, d]) => d);
    expect(tried[0]).toMatchObject({ id: 1, why: 'fetch-failed' });
  });

  it('a stream whose fetch outlasts its budget moves on to the next', async () => {
    const fetchStream = vi.fn((stream) => (stream.id === 1 ? new Promise(() => {}) : Promise.resolve(FITS)));
    const out = await run({
      metadata: meta([textStream(1, { key: '/library/streams/1' }), textStream(2)]), fetchStream,
      fetchTimeoutMs: { external: 20, embedded: 1000 },
    });
    expect(out.edl.subtitles.streamId).toBe(2);
    expect(fetchStream.mock.calls[0][1]).toEqual({ timeoutMs: 20 });
    expect(fetchStream.mock.calls[1][1]).toEqual({ timeoutMs: 1000 });
    const tried = log.mock.calls.filter(([e]) => e === 'content-filter.subtitles.stream').map(([, d]) => d);
    expect(tried[0]).toMatchObject({ id: 1, why: 'timeout' });
  });

  it('a stream with no lines is refused and the next one is read', async () => {
    const out = await run({ metadata: meta([textStream(1), textStream(2)]), streams: { 1: Buffer.from(''), 2: FITS } });
    expect(out.edl.subtitles.streamId).toBe(2);
    const tried = log.mock.calls.filter(([e]) => e === 'content-filter.subtitles.stream').map(([, d]) => d);
    expect(tried[0]).toMatchObject({ id: 1, why: 'no-lines' });
  });

  it('fails with the no-lines copy when no stream has a line', async () => {
    await expect(run({ metadata: meta([textStream(1)]), streams: { 1: Buffer.from('') } }))
      .rejects.toThrow('These subtitles have no lines: there is nothing to read.');
  });

  it('fails with the clock copy when no stream fits', async () => {
    await expect(run({ metadata: meta([textStream(1), textStream(2)]), streams: { 1: RUNS_PAST, 2: RUNS_PAST } }))
      .rejects.toThrow('These subtitles run past the end of the film: they were timed for another copy.');
  });

  it('refuses picture-only subtitles with the copy', async () => {
    await expect(run({ metadata: meta([{ id: 5, streamType: 3, codec: 'pgs', languageCode: 'eng' }]) }))
      .rejects.toThrow('This film has only picture subtitles; add its parts by hand.');
  });

  it('refuses a film with no subtitles with the copy', async () => {
    await expect(run({ metadata: meta([]) })).rejects.toThrow('This film has no subtitles in Plex.');
  });

  it('--write refuses when an EDL appeared meanwhile', async () => {
    const theirs = { contentId: 'plex:123', source: 'vidangel', cues: [{ id: 'va1', in: 1, out: 2 }] };
    const gateway = fakeGateway(() => {
      if (!fs.existsSync(edlPath())) {
        fs.mkdirSync(path.dirname(edlPath()), { recursive: true });
        fs.writeFileSync(edlPath(), yaml.dump(theirs));
      }
    });
    await expect(run({ metadata: meta([textStream(1)]), streams: { 1: FITS }, gateway, args: ['--write'] }))
      .rejects.toThrow('This film got a cue list while its subtitles were read; nothing was saved.');
    expect(yaml.load(fs.readFileSync(edlPath(), 'utf8'))).toEqual(theirs);
    expect(fs.existsSync(overridePath())).toBe(false);
  });

  it('an empty pass writes a household film', async () => {
    const out = await run({ metadata: meta([textStream(1)]), streams: { 1: QUIET }, args: ['--write'] });
    const edl = yaml.load(fs.readFileSync(edlPath(), 'utf8'));
    expect(edl).toMatchObject({ contentId: 'plex:123', source: 'household', cues: [] });
    expect(edl.subtitles).toMatchObject({ streamId: 1, lines: 3 });
    expect(yaml.load(fs.readFileSync(overridePath(), 'utf8'))).toEqual({ contentId: 'plex:123' });
    expect(out.note).toBe('0 words, 0 situations from English 1');
    expect(edl.subtitles.words).toEqual({ read: true, why: null });
  });

  it('keeps an existing override untouched', async () => {
    fs.mkdirSync(path.dirname(overridePath()), { recursive: true });
    fs.writeFileSync(overridePath(), yaml.dump({ contentId: 'plex:123', cueOverrides: { a: { disabled: true } } }));
    await run({ metadata: meta([textStream(1)]), streams: { 1: QUIET }, args: ['--write'] });
    expect(yaml.load(fs.readFileSync(overridePath(), 'utf8'))).toEqual({ contentId: 'plex:123', cueOverrides: { a: { disabled: true } } });
  });

  it('without --write only prints the summary', async () => {
    const out = await run({ metadata: meta([textStream(1)]), streams: { 1: QUIET } });
    expect(out.written).toBe(false);
    expect(fs.existsSync(edlPath())).toBe(false);
    expect(fs.existsSync(overridePath())).toBe(false);
  });

  it('keeps the subtitle case in the evidence and in what Jev reads, end to end', async () => {
    const gateway = fakeGateway();
    const out = await run({ metadata: meta([textStream(1)]), streams: { 1: FITS }, gateway });
    const word = out.edl.cues.find((c) => c.subtitles?.pass === 'words');
    expect(word).toMatchObject({ label: 'hell', type: 'mute' });
    expect(word.evidence).toEqual([{ at: 10, text: 'What the HELL is this?' }]);
    const wordCall = gateway.evaluate.mock.calls.find(([, q]) => 'use' in q);
    expect(wordCall[0].line).toBe('What the HELL is this?');
    const stretchCall = gateway.evaluate.mock.calls.find(([, q]) => !('use' in q));
    expect(stretchCall[0].lines[0].text).toBe('What the HELL is this?');
    expect(out.note).toBe('1 words, 0 situations from English 1');
  });

  it('skips the word pass for a non-English film', async () => {
    const gateway = fakeGateway();
    const out = await run({
      metadata: meta([textStream(1, { languageCode: 'fra', displayTitle: 'Français' })], 'fra'),
      streams: { 1: srt([[10, 12, 'Quel hell, mon ami.'], [550, 552, 'Au revoir.']]) }, gateway,
    });
    expect(out.edl.cues.filter((c) => c.subtitles?.pass === 'words')).toEqual([]);
    expect(gateway.evaluate.mock.calls.some(([, q]) => 'use' in q)).toBe(false);
    expect(out.note).toBe('words not read: fra subtitles, 0 situations from Français');
  });

  it('says the words were not read when the film speaks another language', async () => {
    const out = await run({ metadata: meta([textStream(1)], 'jpn'), streams: { 1: FITS } });
    expect(out.edl.cues.filter((c) => c.subtitles?.pass === 'words')).toEqual([]);
    expect(out.edl.subtitles.words).toEqual({ read: false, why: 'jpn audio' });
    expect(out.note).toBe('words not read: jpn audio, 0 situations from English 1');
  });

  it('an untagged stream with English audio gets the word pass', async () => {
    const untagged = { id: 1, streamType: 3, codec: 'srt', displayTitle: 'Unknown' };
    const out = await run({ metadata: meta([untagged]), streams: { 1: FITS } });
    expect(out.edl.cues.filter((c) => c.subtitles?.pass === 'words').map((c) => c.label)).toEqual(['hell']);
    expect(out.note).toBe('1 words, 0 situations from Unknown');
  });

  it('an untagged stream with untagged audio gets the word pass', async () => {
    const untagged = { id: 1, streamType: 3, codec: 'srt', displayTitle: 'Unknown' };
    const m = meta([untagged]);
    delete m.Media[0].Part[0].Stream[1].languageCode;
    const out = await run({ metadata: m, streams: { 1: FITS } });
    expect(out.note).toBe('1 words, 0 situations from Unknown');
  });

  it('says Plex did not hand over its subtitles when every fetch fails', async () => {
    await expect(run({ metadata: meta([textStream(1), textStream(2)]), streams: { 1: new Error('a'), 2: new Error('b') } }))
      .rejects.toThrow('Plex did not hand over its subtitles; nothing was read.');
  });

  it('--streams reads forced and hearingImpaired from the stream record', async () => {
    const out = await run({
      metadata: meta([textStream(1, { forced: '1', hearingImpaired: true })]), streams: { 1: QUIET }, flags: { streams: '1' },
    });
    expect(out.edl.subtitles).toMatchObject({ streamId: 1, forced: true, hearingImpaired: true });
  });

  it('prints Read n/N progress lines, then the note last', async () => {
    const many = srt(Array.from({ length: 30 }, (_, i) => [i * 18, i * 18 + 2, `Line ${i}.`]));
    const out = await run({ metadata: meta([textStream(1)]), streams: { 1: many } });
    const lines = print.mock.calls.map(([l]) => l);
    const progress = lines.filter((l) => /^Read \d+\/\d+ stretches$/.test(l));
    expect(progress.length).toBe(out.edl.subtitles.stretches.total);
    expect(progress.at(-1)).toBe(`Read ${progress.length}/${progress.length} stretches`);
    expect(lines.at(-1)).toBe(out.note);
  });

  it('notes the unread stretches', async () => {
    const many = srt(Array.from({ length: 30 }, (_, i) => [i * 18, i * 18 + 2, `Line ${i}.`]));
    let calls = 0;
    const gateway = { isConfigured: () => true, evaluate: vi.fn(async () => { calls++; if (calls <= 2) throw new Error('boom'); return absent(); }) };
    const out = await run({ metadata: meta([textStream(1)]), streams: { 1: many }, gateway, sleep: async () => {} });
    expect(out.note).toBe('0 words, 0 situations from English 1, 1 stretches unread');
  });

  it('fails up front with no decision model', async () => {
    const fetchStream = vi.fn();
    await expect(run({ metadata: meta([textStream(1)]), gateway: null, fetchStream }))
      .rejects.toThrow('No decision model configured: the subtitles cannot be read.');
    expect(fetchStream).not.toHaveBeenCalled();
  });

  it('--usage-out appends ledger rows', async () => {
    const usageOut = path.join(root, 'stage', 'usage.jsonl');
    const makeDecisionGateway = ({ aiUsageLedger }) => fakeGateway(() => {
      aiUsageLedger.record({ provider: 'jev', app: 'media', feature: 'content-filter-subtitles' });
    });
    await run({
      metadata: meta([textStream(1)]), streams: { 1: QUIET }, decisionGateway: undefined, makeDecisionGateway,
      flags: { 'usage-out': usageOut },
    });
    const rows = fs.readFileSync(usageOut, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ provider: 'jev', app: 'media', feature: 'content-filter-subtitles' });
  });
});
