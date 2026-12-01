/**
 * Synthetic data for the content-filter review page render harness
 * (tests/_infrastructure/harnesses/cf-review-render.mjs). No real film, name or line.
 * Shape of `review`: a GET /api/v1/content-filter/:rk/review payload, rows built like
 * `row()` in frontend/src/modules/Admin/ContentFilter/ReviewPage.station.test.jsx.
 */
const RATING_KEY = '900001';
const CLIP = { name: 'clip-3492-3525', start: 3492, end: 3525 };
const WORDS = ['heck', 'darn', 'gosh', 'dang', 'shoot', 'crud', 'blast', 'drat', 'fudge', 'phooey', 'rats'];

// Film seconds of the 22 filtered parts. Part 17 (index 16) is the one in hand, 58:27 in.
const FILTERED_AT = [
  212.4, 340.1, 655.8, 902.25, 1210.6, 1488.9, 1760.3, 2044.7, 2390.15, 2711.5,
  2988.8, 3120.4, 3302.6, 3399.95, 3455.2, 3481.7, 3507.31, 3509.2, 3811.6, 4402.45, 5120.9, 5733.3,
];
const PLAYS_AT = [980.5, 2205.4, 4650.75];

const row = (id, label, over = {}) => ({
  id, peekId: id.split(':')[1], members: [id.split(':')[1]], kind: 'words', group: 'profanity', label,
  modality: 'said', in: 10, out: 10.5, effect: 'bleep', acts: true, card: null, handFixed: false,
  unsure: [], reviewed: null, verdict: null, timing: 'refined', ...over,
});

function buildRows() {
  const rows = FILTERED_AT.map((at, i) => {
    const n = i + 1;
    const out = n === 17 ? 3507.71 : n === 18 ? 3509.6 : +(at + 0.4).toFixed(2);
    const label = n === 17 ? 'heck' : n === 18 ? 'darn' : WORDS[(i + 2) % WORDS.length];
    return row(`cue:c${n}`, label, { in: at, out });
  });
  // Three the refine pass could not pin (rows 3, 9 and 20), five already approved (rows 1, 2, 5, 11 and 14).
  for (const n of [3, 9, 20]) rows[n - 1].unsure = ['refine-not-found'];
  for (const n of [1, 2, 5, 11, 14]) {
    rows[n - 1].verdict = { verdict: 'approve' };
    rows[n - 1].reviewed = { by: 'fixture', at: '2026-12-01T09:00:00.000Z' };
  }
  const plays = PLAYS_AT.map((at, i) => row(`cue:p${i + 1}`, ['hello', 'okay', 'thanks'][i], { in: at, out: +(at + 0.4).toFixed(2), effect: 'none', acts: false, group: 'allowed' }));
  return [...rows, ...plays].sort((a, b) => a.in - b.in);
}

/** Speech-like loudness bursts: syllables of 80-220 ms inside phrases, quiet gaps between. One byte per peak. */
function buildPeaks(start, end, rate) {
  const n = Math.round((end - start) * rate);
  const bytes = new Uint8Array(n);
  let seed = 7;
  const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  let i = 0;
  while (i < n) {
    const phrase = Math.round((0.6 + rand() * 1.6) * rate);
    const talking = rand() > 0.25;
    const level = 90 + rand() * 120;
    for (let j = 0; j < phrase && i < n; j += 1, i += 1) {
      if (!talking) { bytes[i] = Math.round(rand() * 14); continue; }
      const syl = Math.sin((Math.PI * ((j % Math.round(0.16 * rate)) / (0.16 * rate)))) ** 0.7;
      bytes[i] = Math.min(255, Math.round(level * syl * (0.6 + rand() * 0.4) + rand() * 12));
    }
    i += Math.round((0.1 + rand() * 0.5) * rate);
  }
  return bytes;
}

export function reviewRenderFixture() {
  const rows = buildRows();
  const filtered = rows.filter((r) => r.acts !== false);
  const review = {
    title: 'Fixture Film', year: 1999, certification: { level: 'machine' }, audit: { ok: true, fresh: true },
    wordRulings: {}, rows, reviewed: rows.filter((r) => r.reviewed).length, total: filtered.length,
    job: null, signOff: { ready: false, missing: [], parent: null },
  };
  const rate = 200;
  const peaks = { v: 1, start: CLIP.start, end: CLIP.end, rate, peaks: Buffer.from(buildPeaks(CLIP.start, CLIP.end, rate)).toString('base64') };
  const base = `/api/v1/content-filter/${RATING_KEY}/clips/${CLIP.name}`;
  const clips = { clips: [{ ...CLIP, url: `${base}.mp4`, peaksUrl: `${base}/peaks` }], pending: false };
  return { ratingKey: RATING_KEY, review, clips, peaks };
}
