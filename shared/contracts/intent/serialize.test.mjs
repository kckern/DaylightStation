import { describe, expect, it, vi } from 'vitest';
import { createSerializer, TOO_SLOW_WORDS } from './serialize.mjs';

function deferred() {
  let resolve; let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function rig(options = {}) {
  let t = 1000;
  const clock = { now: () => t, advance: (ms) => { t += ms; } };
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const serializer = createSerializer({ now: clock.now, logger, ...options });
  // A fake device: each send records its press and waits until the test answers it.
  const sent = [];
  const answers = [];
  const press = (name) => () => { sent.push(name); const d = deferred(); answers.push(d); return d.promise; };
  return { serializer, clock, logger, sent, answers, press };
}
const flush = () => new Promise((r) => setTimeout(r, 0));

describe('createSerializer', () => {
  it('sends a press at once when nothing is in flight', async () => {
    const { serializer, sent, answers, press } = rig();
    const result = serializer.send(press('a'));
    expect(sent).toEqual(['a']);
    answers[0].resolve('ok');
    await expect(result).resolves.toEqual({ outcome: 'sent', value: 'ok' });
    expect(serializer.busy()).toBe(false);
  });

  it('three presses in 200 ms send the first and the newest only', async () => {
    const { serializer, clock, sent, answers, press } = rig();
    const first = serializer.send(press('first'));
    clock.advance(100);
    const middle = serializer.send(press('middle'));
    clock.advance(100);
    const newest = serializer.send(press('newest'));
    expect(sent).toEqual(['first']);
    await expect(middle).resolves.toEqual({ outcome: 'superseded' });
    answers[0].resolve('one');
    await expect(first).resolves.toEqual({ outcome: 'sent', value: 'one' });
    await flush();
    expect(sent).toEqual(['first', 'newest']);
    answers[1].resolve('two');
    await expect(newest).resolves.toEqual({ outcome: 'sent', value: 'two' });
    expect(sent).toHaveLength(2);
  });

  it('logs a dropped middle press as superseded', () => {
    const { serializer, logger, press } = rig();
    serializer.send(press('first'), { target: 'on' });
    serializer.send(press('middle'), { target: 'off' });
    serializer.send(press('newest'), { target: 'on' });
    expect(logger.info).toHaveBeenCalledWith('intent.send.superseded', expect.objectContaining({ target: 'off' }));
    expect(logger.info).toHaveBeenCalledTimes(1);
  });

  it('runs the queued press after the in-flight one fails, too', async () => {
    const { serializer, sent, answers, press } = rig();
    const first = serializer.send(press('first'));
    const second = serializer.send(press('second'));
    answers[0].reject(new Error('refused'));
    await expect(first).resolves.toMatchObject({ outcome: 'failed', error: { message: 'refused' } });
    await flush();
    expect(sent).toEqual(['first', 'second']);
    answers[1].resolve();
    await expect(second).resolves.toMatchObject({ outcome: 'sent' });
  });

  it('treats a send that throws synchronously as failed and stays usable', async () => {
    const { serializer, sent, answers, press } = rig();
    const broken = serializer.send(() => { throw new Error('boom'); });
    await expect(broken).resolves.toMatchObject({ outcome: 'failed', error: { message: 'boom' } });
    serializer.send(press('next'));
    expect(sent).toEqual(['next']);
    answers[0].resolve();
  });

  it('drops a queued press older than 5 s when its turn comes, with words for the caller', async () => {
    const { serializer, clock, logger, sent, answers, press } = rig();
    serializer.send(press('first'));
    const late = serializer.send(press('late'), { target: 'on' });
    clock.advance(5001);
    answers[0].resolve();
    await expect(late).resolves.toEqual({ outcome: 'dropped', words: TOO_SLOW_WORDS });
    expect(TOO_SLOW_WORDS).toBe('Too slow to send; try again');
    expect(sent).toEqual(['first']);
    expect(logger.warn).toHaveBeenCalledWith('intent.send.dropped', expect.objectContaining({ target: 'on', waitedMs: 5001 }));
    expect(serializer.busy()).toBe(false);
    // The next press goes straight out.
    serializer.send(press('again'));
    expect(sent).toEqual(['first', 'again']);
  });

  it('sends a queued press that waited exactly 5 s', async () => {
    const { serializer, clock, sent, answers, press } = rig();
    serializer.send(press('first'));
    serializer.send(press('second'));
    clock.advance(5000);
    answers[0].resolve();
    await flush();
    expect(sent).toEqual(['first', 'second']);
  });

  it('times the wait from the newest press, not the one it replaced', async () => {
    const { serializer, clock, sent, answers, press } = rig();
    serializer.send(press('first'));
    serializer.send(press('old'));
    clock.advance(4000);
    serializer.send(press('newest'));
    clock.advance(2000);
    answers[0].resolve();
    await flush();
    expect(sent).toEqual(['first', 'newest']);
  });

  it('is busy while a press is in flight or queued', async () => {
    const { serializer, answers, press } = rig();
    expect(serializer.busy()).toBe(false);
    const p = serializer.send(press('a'));
    expect(serializer.busy()).toBe(true);
    answers[0].resolve();
    await p;
    expect(serializer.busy()).toBe(false);
  });

  it('works with no logger', async () => {
    const serializer = createSerializer();
    const a = serializer.send(() => Promise.resolve(1));
    const b = serializer.send(() => Promise.resolve(2));
    const c = serializer.send(() => Promise.resolve(3));
    await expect(b).resolves.toEqual({ outcome: 'superseded' });
    await expect(a).resolves.toEqual({ outcome: 'sent', value: 1 });
    await expect(c).resolves.toEqual({ outcome: 'sent', value: 3 });
  });
});
