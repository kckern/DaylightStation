import { describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { createDayReadWriteObserver } from "./dayReadWriteObserver.mjs";

function run(observer, { method = 'POST', path = '/', status = 200 } = {}) {
  const res = new EventEmitter();
  res.statusCode = status;
  const next = vi.fn();
  observer({ method, path }, res, next);
  expect(next).toHaveBeenCalledTimes(1);
  res.emit('finish');
}

describe('dayReadWriteObserver', () => {
  function observer() {
    const index = { invalidate: vi.fn(), invalidateAll: vi.fn() };
    return { index, observe: createDayReadWriteObserver({ index }) };
  }

  it('a successful write to a learner\'s path drops that learner once the response is finished', () => {
    const { index, observe } = observer();
    run(observe, { method: 'PUT', path: '/lifecycle/learners/kid%201/assignments' });
    expect(index.invalidate).toHaveBeenCalledWith('kid 1');
    expect(index.invalidateAll).not.toHaveBeenCalled();
  });

  it('a successful write that names no learner in its path drops everyone', () => {
    const { index, observe } = observer();
    run(observe, { method: 'POST', path: '/teacher/attestations' });
    expect(index.invalidateAll).toHaveBeenCalledTimes(1);
  });

  it('reads, failed writes and playback heartbeats drop nothing', () => {
    const { index, observe } = observer();
    run(observe, { method: 'GET', path: '/teacher/day' });
    run(observe, { method: 'POST', path: '/lifecycle/learners/kid1/agenda', status: 409 });
    run(observe, { method: 'POST', path: '/reading/progress' });
    expect(index.invalidate).not.toHaveBeenCalled();
    expect(index.invalidateAll).not.toHaveBeenCalled();
  });

  it('a learner named as /users/:id or /gratitude|debrief/:id drops only that learner (2026-12-01)', () => {
    const { index, observe } = observer();
    run(observe, { method: 'POST', path: '/sentence-ladder/users/kid1/log' });
    run(observe, { method: 'POST', path: '/gratitude/kid2/day/2026-11-30/submit' });
    run(observe, { method: 'POST', path: '/debrief/kid1/day/2026-11-30/entry' });
    expect(index.invalidate.mock.calls.map(([id]) => id)).toEqual(['kid1', 'kid2', 'kid1']);
    expect(index.invalidateAll).not.toHaveBeenCalled();
  });

  it('per-answer and heartbeat writes drop nothing; the write that finishes the work still does (2026-12-01)', () => {
    const { index, observe } = observer();
    for (const path of [
      '/card-ladder/sittings/hangul-keys.live.mx45zvtr2/items/r1%3Aq%3A1',
      '/flashcards/s1/heartbeat', '/flashcards/s1/review', '/flashcards/s1/preview',
      '/sessions/s1/answer', '/lesson/s1/position', '/learning-probes/interactions', '/mount-ack',
    ]) run(observe, { method: 'POST', path });
    expect(index.invalidate).not.toHaveBeenCalled();
    expect(index.invalidateAll).not.toHaveBeenCalled();
    run(observe, { method: 'POST', path: '/card-ladder/sittings/hangul-keys.live.mx45zvtr2/close' });
    expect(index.invalidateAll).toHaveBeenCalledTimes(1);
  });

  it('refuses to be built without an index', () => {
    expect(() => createDayReadWriteObserver({})).toThrow('day-read index');
  });
});
