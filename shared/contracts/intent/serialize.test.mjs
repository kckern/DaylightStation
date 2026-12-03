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

  describe('one device, several controls (keys)', () => {
    it('brightness in flight, then volume, then brightness again: each sent once, in tap order', async () => {
      const { serializer, logger, sent, answers, press } = rig();
      serializer.send(press('brightness 40'), { key: 'brightness' });
      const volume = serializer.send(press('volume 20'), { key: 'volume' });
      const oldBrightness = serializer.send(press('brightness 60'), { key: 'brightness' });
      const newBrightness = serializer.send(press('brightness 80'), { key: 'brightness' });
      await expect(oldBrightness).resolves.toEqual({ outcome: 'superseded' });
      expect(logger.info).toHaveBeenCalledWith('intent.send.superseded', { key: 'brightness' });
      expect(sent).toEqual(['brightness 40']);
      answers[0].resolve();
      await flush();
      expect(sent).toEqual(['brightness 40', 'volume 20']); // only one in flight
      answers[1].resolve();
      await expect(volume).resolves.toMatchObject({ outcome: 'sent' });
      await flush();
      expect(sent).toEqual(['brightness 40', 'volume 20', 'brightness 80']);
      answers[2].resolve();
      await expect(newBrightness).resolves.toMatchObject({ outcome: 'sent' });
      expect(serializer.busy()).toBe(false);
    });

    it('a different key never supersedes a waiting press', () => {
      const { serializer, logger, press } = rig();
      serializer.send(press('a'), { key: 'brightness' });
      serializer.send(press('b'), { key: 'volume' });
      serializer.send(press('c'), { key: 'screen' });
      expect(logger.info).not.toHaveBeenCalled();
    });

    it('a pressed-again key moves behind the keys tapped before its newest press', async () => {
      const { serializer, sent, answers, press } = rig();
      serializer.send(press('first'), { key: 'x' });
      serializer.send(press('a1'), { key: 'a' });
      serializer.send(press('b1'), { key: 'b' });
      serializer.send(press('a2'), { key: 'a' });
      answers[0].resolve(); await flush();
      answers[1].resolve(); await flush();
      expect(sent).toEqual(['first', 'b1', 'a2']);
      answers[2].resolve();
    });

    it('drops each too-old waiting press at its turn and sends the next fresh one', async () => {
      const { serializer, clock, sent, answers, press } = rig();
      serializer.send(press('first'), { key: 'brightness' });
      const old = serializer.send(press('volume'), { key: 'volume' });
      clock.advance(4000);
      const fresh = serializer.send(press('brightness again'), { key: 'brightness' });
      clock.advance(1500); // volume waited 5.5 s, brightness 1.5 s
      answers[0].resolve();
      await expect(old).resolves.toEqual({ outcome: 'dropped', words: TOO_SLOW_WORDS });
      await flush();
      expect(sent).toEqual(['first', 'brightness again']);
      answers[1].resolve();
      await expect(fresh).resolves.toMatchObject({ outcome: 'sent' });
    });
  });

  describe('runTimeoutMs: a deadline on the command in flight', () => {
    // A fake timer: the test fires the deadline by hand.
    function timers() {
      const pending = [];
      return {
        pending,
        setTimer: vi.fn((fn, ms) => { const t = { fn, ms, cleared: false }; pending.push(t); return t; }),
        clearTimer: vi.fn((t) => { if (t) t.cleared = true; }),
        fire() { for (const t of pending.splice(0)) if (!t.cleared) t.fn(); },
      };
    }

    it('fails a hung press after runTimeoutMs and sends the next waiting press', async () => {
      const clock = timers();
      const { serializer, logger, sent, answers, press } = rig({ runTimeoutMs: 3000, setTimer: clock.setTimer, clearTimer: clock.clearTimer });
      const hung = serializer.send(press('hung'), { key: 'volume', level: 20 });
      const later = serializer.send(press('later'), { key: 'brightness' });
      expect(clock.setTimer).toHaveBeenCalledWith(expect.any(Function), 3000);
      clock.fire();
      const result = await hung;
      expect(result.outcome).toBe('failed');
      expect(result.error.message).toBe(TOO_SLOW_WORDS);
      expect(result.error.code).toBe('timeout');
      expect(logger.warn).toHaveBeenCalledWith('intent.send.timed_out', expect.objectContaining({ key: 'volume', level: 20, runTimeoutMs: 3000 }));
      expect(sent).toEqual(['hung', 'later']);
      answers[1].resolve('ok');
      await expect(later).resolves.toEqual({ outcome: 'sent', value: 'ok' });
    });

    it('ignores a late settle of the timed-out press', async () => {
      const clock = timers();
      const { serializer, sent, answers, press } = rig({ runTimeoutMs: 3000, setTimer: clock.setTimer, clearTimer: clock.clearTimer });
      const hung = serializer.send(press('hung'));
      clock.fire();
      await expect(hung).resolves.toMatchObject({ outcome: 'failed' });
      const next = serializer.send(press('next'));
      expect(sent).toEqual(['hung', 'next']);
      answers[0].resolve('late'); // the hung command finally comes back
      await flush();
      expect(serializer.busy()).toBe(true); // 'next' is still in flight: the late settle did not free it
      const after = serializer.send(press('after'), { key: 'x' });
      expect(sent).toEqual(['hung', 'next']);
      answers[1].resolve('ok');
      await expect(next).resolves.toEqual({ outcome: 'sent', value: 'ok' });
      await flush();
      expect(sent).toEqual(['hung', 'next', 'after']);
      answers[2].resolve('ok');
      await after;
    });

    it('clears the deadline when the press settles in time', async () => {
      const clock = timers();
      const { serializer, answers, press } = rig({ runTimeoutMs: 3000, setTimer: clock.setTimer, clearTimer: clock.clearTimer });
      const result = serializer.send(press('a'));
      answers[0].resolve('ok');
      await expect(result).resolves.toEqual({ outcome: 'sent', value: 'ok' });
      expect(clock.pending[0].cleared).toBe(true);
    });

    it('defaults to a 10 s deadline', () => {
      const clock = timers();
      const { serializer, press } = rig({ setTimer: clock.setTimer, clearTimer: clock.clearTimer });
      serializer.send(press('a'));
      expect(clock.setTimer).toHaveBeenCalledWith(expect.any(Function), 10_000);
    });
  });
});
