// @vitest-environment daylight-dom
import { describe, expect, it } from 'vitest';
import { consoleLinkTarget, parseTeacherPath, teacherDayPath, teacherLearnerOpsPath, teacherLearnerPath, teacherReadingPath, teacherSessionPath } from "./teacherUrl.js";

describe('teacher workspace URL model', () => {
  it('lands roots on the dashboard and rejects malformed paths', () => {
    expect(parseTeacherPath('/school/teacher')).toMatchObject({ kind: 'section', section: 'dashboard' });
    expect(parseTeacherPath('/school/teacher/unknown')).toMatchObject({ kind: 'not-found' });
    expect(parseTeacherPath('/school/teacher/students/user_2/history/not-a-session/ses_1')).toMatchObject({ kind: 'not-found' });
  });

  it('round-trips learner, course, and session routes', () => {
    expect(parseTeacherPath(teacherLearnerPath('a b', 'courses', 'world-history'))).toMatchObject({
      kind: 'learner', section: 'courses', learnerId: 'a b', courseId: 'world-history',
    });
    expect(parseTeacherPath(teacherSessionPath('a b', 'session/1'))).toMatchObject({
      kind: 'session', section: 'history', learnerId: 'a b', sessionId: 'session/1',
    });
  });

  it('parses the Coins tab for a learner and the Coins roster section', () => {
    expect(parseTeacherPath('/school/teacher/students/user_4/coins')).toMatchObject({ kind: 'learner', section: 'coins', learnerId: 'user_4' });
    expect(teacherLearnerPath('user_4', 'coins')).toBe('/school/teacher/students/user_4/coins');
    expect(parseTeacherPath('/school/teacher/coins')).toMatchObject({ kind: 'section', section: 'coins' });
    expect(parseTeacherPath('/school/teacher/coins/extra').kind).toBe('not-found');
  });

  it('rejects removed rollout and legacy aliases', () => {
    expect(parseTeacherPath('/school/teacher-next/queue')).toMatchObject({ kind: 'not-found' });
    expect(parseTeacherPath('/school/teacher/records/user_4')).toMatchObject({ kind: 'not-found' });
    expect(parseTeacherPath('/school/teacher/planning/user_4')).toMatchObject({ kind: 'not-found' });
  });

  it('parses the reading workspace, and builds its path', () => {
    expect(parseTeacherPath('/school/teacher/students/user_4/reading')).toMatchObject({
      kind: 'learner', section: 'reading', learnerId: 'user_4',
    });
    expect(teacherLearnerPath('user_4', 'reading')).toBe('/school/teacher/students/user_4/reading');
    expect(parseTeacherPath(teacherLearnerPath('a b', 'reading'))).toMatchObject({
      kind: 'learner', section: 'reading', learnerId: 'a b',
    });
  });

  it('keeps reading a bare section — no detail id, no deeper path', () => {
    // `courses` is the only learner section that takes a detail segment.
    // A reading path with one is not a route, and must not resolve to the
    // shelf with the extra segment silently dropped.
    expect(parseTeacherPath('/school/teacher/students/user_4/reading/itm_1').kind).toBe('not-found');
    expect(teacherLearnerPath('user_4', 'reading', 'itm_1')).toBe('/school/teacher/students/user_4/reading');
  });

  it('still parses the retired /overview segment instead of 404ing (trim 5.6)', () => {
    // LearnerOverview the component is gone, but the shell redirects this
    // URL rather than 404ing it — which only works if the parser still
    // recognizes the segment as a learner route for it to catch.
    expect(parseTeacherPath('/school/teacher/students/user_4/overview')).toMatchObject({
      kind: 'learner', section: 'overview', learnerId: 'user_4',
    });
  });
});

describe('teacherSessionPath origin', () => {
  it('carries ?from= when the opener says so', async () => {
    const { teacherSessionPath } = await import("./teacherUrl.js");
    expect(teacherSessionPath('user_2', 's1', '/school/teacher', { from: 'today' }))
      .toBe('/school/teacher/students/user_2/history/sessions/s1?from=today');
    expect(teacherSessionPath('user_2', 's1', '/school/teacher', { from: 'day', studyDay: '2026-09-04' }))
      .toBe('/school/teacher/students/user_2/history/sessions/s1?from=day&studyDay=2026-09-04');
    expect(teacherSessionPath('user_2', 's1')).toBe('/school/teacher/students/user_2/history/sessions/s1');
  });
});

describe('learner day route', () => {
  it('parses a dated day route', () => {
    expect(parseTeacherPath('/school/teacher/students/user_4/day/2026-08-25')).toMatchObject({
      kind: 'learner', section: 'day', learnerId: 'user_4', studyDay: '2026-08-25',
    });
  });
  it('parses an undated day route as today-by-default', () => {
    expect(parseTeacherPath('/school/teacher/students/user_4/day')).toMatchObject({
      kind: 'learner', section: 'day', learnerId: 'user_4', studyDay: null,
    });
  });
  it('rejects a malformed study day', () => {
    expect(parseTeacherPath('/school/teacher/students/user_4/day/lastweek').kind).toBe('not-found');
  });
  it('builds a dated day path', () => {
    expect(teacherDayPath('user_4', '2026-08-25')).toBe('/school/teacher/students/user_4/day/2026-08-25');
  });
  it('builds an undated day path', () => {
    expect(teacherDayPath('user_4')).toBe('/school/teacher/students/user_4/day');
  });
  it('falls back to the dashboard without a learner', () => {
    expect(teacherDayPath(null, '2026-08-25')).toBe('/school/teacher/dashboard');
  });
});

describe('teacherReadingPath — the open reading is part of the URL', () => {
  it('is the bare Reading workspace with no reading open', () => {
    expect(teacherReadingPath('learner_a')).toBe('/school/teacher/students/learner_a/reading');
  });

  it('carries the open reading as ?reading=, so a deep link restores it', () => {
    expect(teacherReadingPath('learner_a', 'rd_1'))
      .toBe('/school/teacher/students/learner_a/reading?reading=rd_1');
  });

  it('encodes both, so an id with a slash cannot invent a route', () => {
    expect(teacherReadingPath('learner a', 'rd/1'))
      .toBe('/school/teacher/students/learner%20a/reading?reading=rd%2F1');
  });
});

describe('consoleLinkTarget', () => {
  const anchor = (href, attrs = {}) => {
    const a = document.createElement('a');
    a.setAttribute('href', href);
    Object.entries(attrs).forEach(([k, v]) => a.setAttribute(k, v));
    const child = document.createElement('span');
    a.appendChild(child);
    document.body.appendChild(a);
    return child; // clicks usually land on a child of the anchor
  };
  const click = (target, extra = {}) => ({ target, button: 0, defaultPrevented: false,
    metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, ...extra });

  it('routes a plain click on an in-console link, keeping its query', () => {
    expect(consoleLinkTarget(click(anchor('/school/teacher/students/a/reading?reading=r1'))))
      .toBe('/school/teacher/students/a/reading?reading=r1');
  });
  it('routes the bare console root', () => {
    expect(consoleLinkTarget(click(anchor('/school/teacher')))).toBe('/school/teacher');
  });
  it('leaves modified clicks, new tabs, downloads and other buttons to the browser', () => {
    const t = anchor('/school/teacher/queue');
    expect(consoleLinkTarget(click(t, { metaKey: true }))).toBeNull();
    expect(consoleLinkTarget(click(t, { button: 1 }))).toBeNull();
    expect(consoleLinkTarget(click(t, { defaultPrevented: true }))).toBeNull();
    expect(consoleLinkTarget(click(anchor('/school/teacher/queue', { target: '_blank' })))).toBeNull();
    expect(consoleLinkTarget(click(anchor('/school/teacher/queue', { download: '' })))).toBeNull();
  });
  it('leaves links outside the console alone', () => {
    expect(consoleLinkTarget(click(anchor('/api/v1/school/transcript?format=pdf')))).toBeNull();
    expect(consoleLinkTarget(click(anchor('/school/teacherish')))).toBeNull();
    expect(consoleLinkTarget(click(anchor('https://example.com/school/teacher')))).toBeNull();
  });
  it('leaves a same-page hash link to the browser so it can scroll', () => {
    window.history.pushState({}, '', '/school/teacher/queue?x=1');
    expect(consoleLinkTarget(click(anchor('/school/teacher/queue?x=1#prints')))).toBeNull();
    expect(consoleLinkTarget(click(anchor('#prints')))).toBeNull();
    window.history.pushState({}, '', '/');
  });
  it('keeps the hash on a link to another console page', () => {
    expect(consoleLinkTarget(click(anchor('/school/teacher/queue#prints')))).toBe('/school/teacher/queue#prints');
  });
  it('routes an SVG anchor, whose href is not a string', () => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const a = document.createElementNS('http://www.w3.org/2000/svg', 'a');
    a.setAttribute('href', '/school/teacher/students/a/day');
    const shape = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    a.appendChild(shape);
    svg.appendChild(a);
    document.body.appendChild(svg);
    expect(consoleLinkTarget(click(shape))).toBe('/school/teacher/students/a/day');
  });
  it('ignores clicks that are not inside an anchor', () => {
    expect(consoleLinkTarget(click(document.createElement('div')))).toBeNull();
  });
});

describe('teacherLearnerOpsPath', () => {
  it('builds a learner operations link that carries why it was opened', () => {
    expect(teacherLearnerOpsPath('user_2', { reason: 'program_unavailable', subject: 'arts', unit: 'u 1', day: '2026-10-21' }))
      .toBe('/school/teacher/students/user_2/operations?reason=program_unavailable&subject=arts&unit=u+1&day=2026-10-21');
    expect(teacherLearnerOpsPath('user_2')).toBe('/school/teacher/students/user_2/operations');
  });
});

// Older Safari has URLSearchParams without `.size`; a query built there must
// still reach the URL instead of being dropped as "empty".
describe('query strings without URLSearchParams.size', () => {
  it('keeps the query on the ops and session paths', () => {
    const desc = Object.getOwnPropertyDescriptor(URLSearchParams.prototype, 'size');
    Object.defineProperty(URLSearchParams.prototype, 'size', { configurable: true, get: () => undefined });
    try {
      expect(teacherLearnerOpsPath('user_2', { reason: 'r' })).toBe('/school/teacher/students/user_2/operations?reason=r');
      expect(teacherSessionPath('user_2', 's1', '/school/teacher', { from: 'today' }))
        .toBe('/school/teacher/students/user_2/history/sessions/s1?from=today');
    } finally {
      if (desc) Object.defineProperty(URLSearchParams.prototype, 'size', desc);
      else delete URLSearchParams.prototype.size;
    }
  });
});
