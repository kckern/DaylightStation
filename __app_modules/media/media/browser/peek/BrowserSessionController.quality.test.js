// Another browser's playback quality, like a screen's, is an intent
// (CONTROL_SPECS.quality): a reopened sheet starts from the asked quality, and
// a new item ends it with no words.
import { describe, expect, it, vi } from 'vitest';
import { createBrowserSessionController } from "./BrowserSessionController.js";
import { createIntentStore } from "./intent.js";

function fleetStore(snapshot) {
  const listeners = [];
  let entry = { snapshot, isStale: false, offline: false };
  return {
    getEntry: () => entry,
    subscribeDevice: (_id, fn) => { listeners.push(fn); return () => {}; },
    push: (next) => { entry = { snapshot: next, isStale: false, offline: false }; for (const fn of listeners) fn(entry); },
  };
}

describe('BrowserSessionController quality (intent store)', () => {
  it('opens a quality intent, asked() returns it, and a new item ends it', () => {
    const correlator = { send: vi.fn(() => new Promise(() => {})) };
    const playing = (contentId) => ({
      state: 'playing', currentItem: { contentId, format: 'video', maxResolution: '1080' },
      queue: { items: [{ queueItemId: `q-${contentId}`, contentId }], currentIndex: 0 }, config: {},
    });
    const fleet = fleetStore(playing('plex:1'));
    const intentStore = createIntentStore({ fleetStore: fleet, nameOf: () => 'Phone', setIntervalFn: () => 1, clearIntervalFn: () => {} });
    const controller = createBrowserSessionController({
      deviceId: 'browser:target', callerDeviceId: 'browser:caller', fleetStore: fleet, correlator, intentStore,
    });
    fleet.push(playing('plex:1'));
    controller.quality.setOverrides({ contentId: 'plex:1', quality: { maxResolution: '720' } });
    expect(correlator.send.mock.calls[0][0].command.params).toEqual({ action: 'set-quality', contentId: 'plex:1', quality: { maxResolution: '720' } });
    expect(intentStore.view('browser:target', 'quality')).toMatchObject({ showIntent: true, value: { maxResolution: '720' } });
    expect(controller.quality.asked()).toEqual({ maxResolution: '720' });
    fleet.push(playing('plex:2'));
    expect(intentStore.view('browser:target', 'quality')).toMatchObject({ showIntent: false, state: 'idle', cue: null });
    expect(controller.quality.asked()).toBeNull();
    intentStore.destroy();
  });
});
