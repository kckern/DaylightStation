import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSettledNumber } from './useSettledNumber.js';
import { createSerializer } from '@shared-contracts/intent/serialize.mjs';

const logs = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() }));
vi.mock('../../../lib/logging/Logger.js', () => ({ default: () => ({ child: () => logs }) }));

const wordsFor = () => "Tablet's brightness didn't change";

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse('2026-12-02T10:00:00Z') });
  Object.values(logs).forEach((log) => log.mockClear());
});
afterEach(() => vi.useRealTimers());

const setup = () => {
  const sends = [];
  const releases = [];
  const send = (level) => { sends.push(level); return new Promise((resolve) => { releases.push(resolve); }); };
  const hook = renderHook(() => useSettledNumber({ field: 'brightness', tolerance: 2, wordsFor }));
  // Returns the apply's promise without awaiting it (the fake device answers later).
  const applyLevel = (level) => {
    act(() => { hook.result.current.edit(level); });
    let pending;
    act(() => { pending = hook.result.current.apply(send); });
    return pending;
  };
  return { hook, sends, releases, applyLevel };
};

describe('useSettledNumber sends newest-wins', () => {
  it('three applies in 200 ms send the first and the newest only', async () => {
    const { hook, sends, releases, applyLevel } = setup();
    const first = applyLevel(40);
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    const middle = applyLevel(60);
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    const newest = applyLevel(80);
    expect(sends).toEqual([40]);
    expect(hook.result.current.value).toBe(80);
    expect(hook.result.current.pending).toBe(true);
    await expect(middle).resolves.toBe('superseded');
    expect(logs.info).toHaveBeenCalledWith('intent.send.superseded', expect.objectContaining({ key: 'brightness', level: 60 }));
    await act(async () => { releases[0](); await first; });
    expect(sends).toEqual([40, 80]);
    await act(async () => { releases[1](); });
    await expect(newest).resolves.toBe('sent');
  });

  it('an apply that waited over 5 s for its turn is dropped with words', async () => {
    const { hook, sends, releases, applyLevel } = setup();
    applyLevel(40);
    const late = applyLevel(80);
    await act(async () => { await vi.advanceTimersByTimeAsync(5100); });
    await act(async () => { releases[0](); });
    await expect(late).resolves.toBe('dropped');
    expect(sends).toEqual([40]);
    expect(hook.result.current.words).toBe("Tablet's brightness didn't change: Too slow to send; try again");
  });

  it('one device: brightness in flight, then volume, then brightness again send in tap order, one at a time', async () => {
    const device = createSerializer({ logger: logs });
    const sends = [];
    const releases = [];
    const sendAs = (field) => (level) => { sends.push(`${field} ${level}`); return new Promise((resolve) => { releases.push(resolve); }); };
    const hook = renderHook(() => ({
      brightness: useSettledNumber({ field: 'brightness', tolerance: 2, wordsFor, serializer: device }),
      volume: useSettledNumber({ field: 'volume', tolerance: 2, wordsFor, serializer: device }),
    }));
    const applyTo = (field, level) => {
      act(() => { hook.result.current[field].edit(level); });
      let pending;
      act(() => { pending = hook.result.current[field].apply(sendAs(field)); });
      return pending;
    };
    applyTo('brightness', 40);
    const volume = applyTo('volume', 20);
    const brightness = applyTo('brightness', 80);
    expect(sends).toEqual(['brightness 40']);
    expect(logs.info).not.toHaveBeenCalledWith('intent.send.superseded', expect.anything());
    await act(async () => { releases[0](); });
    expect(sends).toEqual(['brightness 40', 'volume 20']);
    await act(async () => { releases[1](); });
    await expect(volume).resolves.toBe('sent');
    expect(sends).toEqual(['brightness 40', 'volume 20', 'brightness 80']);
    await act(async () => { releases[2](); });
    await expect(brightness).resolves.toBe('sent');
  });
});
