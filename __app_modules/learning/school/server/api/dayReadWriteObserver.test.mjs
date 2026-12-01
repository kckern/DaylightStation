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

  it('refuses to be built without an index', () => {
    expect(() => createDayReadWriteObserver({})).toThrow('day-read index');
  });
});
