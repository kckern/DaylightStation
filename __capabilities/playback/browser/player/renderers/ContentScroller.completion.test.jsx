// ContentScroller completion log (jsdom).
//
// 2026-10-02: progress is logged at most every 10s and never at the end, so a
// 17-second poem's only record was "10s, 59%". Short poems therefore never
// counted as heard, and the office-program poetry rotation kept serving them.
// A read-along that reaches its natural end now logs 100%.
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { render, act } from '@testing-library/react';
import ContentScroller from './ContentScroller.jsx';
import { DaylightAPI } from '../../../../../frontend/src/lib/api.mjs';
import * as playbackLogs from '../lib/playbackLogger.js';

vi.mock('../../../../../frontend/src/lib/api.mjs', async (importOriginal) => ({
  ...await importOriginal(),
  DaylightAPI: vi.fn(() => Promise.resolve({}))
}));

beforeAll(() => {
  Object.defineProperty(HTMLMediaElement.prototype, 'play', { configurable: true, writable: true, value: vi.fn(() => Promise.resolve()) });
  Object.defineProperty(HTMLMediaElement.prototype, 'pause', { configurable: true, writable: true, value: vi.fn() });
});
beforeEach(() => { DaylightAPI.mockClear(); });

const renderPoem = (onAdvance = vi.fn(), extra = {}) => render(
  <ContentScroller
    {...extra}
    type="poetry"
    title="your Task"
    assetId="readalong:poetry/remedy/60"
    listId="office-program"
    mainMediaUrl="/media/poem60.mp3"
    contentData={{ type: 'verses', data: [{ verse: 1, text: 'line' }] }}
    parseContent={() => <div><p>line</p></div>}
    onAdvance={onAdvance}
  />
);

const endedAt = (audio, seconds) => {
  Object.defineProperty(audio, 'duration', { configurable: true, value: seconds });
  act(() => { audio.dispatchEvent(new Event('loadedmetadata')); });
  audio.currentTime = seconds;
  act(() => { audio.dispatchEvent(new Event('ended')); });
};

const playLogCalls = () => DaylightAPI.mock.calls.filter(([path]) => path === 'api/v1/play/log');

describe('ContentScroller completion log', () => {
  it('logs 100% at the full duration when the read-along ends, then advances', () => {
    const onAdvance = vi.fn();
    const { container } = renderPoem(onAdvance);
    endedAt(container.querySelector('audio'), 17.2);
    expect(playLogCalls()).toEqual([[
      'api/v1/play/log',
      { title: 'your Task', type: 'readalong', assetId: 'readalong:poetry/remedy/60', seconds: 17, percent: 100, listId: 'office-program' },
    ]]);
    expect(onAdvance).toHaveBeenCalledTimes(1);
  });

  it('forwards the item play context on the completion log', () => {
    const playContext = { surface: 'routine', initiation: 'app' };
    const { container } = renderPoem(vi.fn(), { playContext });
    endedAt(container.querySelector('audio'), 17);
    expect(playLogCalls()[0][1]).toMatchObject({ context: playContext });
  });

  it('logs the completion once even if ended fires twice', () => {
    const { container } = renderPoem();
    const audio = container.querySelector('audio');
    endedAt(audio, 17);
    act(() => { audio.dispatchEvent(new Event('ended')); });
    expect(playLogCalls()).toHaveLength(1);
  });

  it('keeps periodic and completion progress precise when the completion write fails', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1000);
    const log = vi.spyOn(playbackLogs, 'playbackLog');
    try {
      const onAdvance = vi.fn();
      const { container } = renderPoem(onAdvance);
      const audio = container.querySelector('audio');
      Object.defineProperty(audio, 'duration', { configurable: true, value: 30 });
      act(() => audio.dispatchEvent(new Event('loadedmetadata')));
      now.mockReturnValue(12_000);
      audio.currentTime = 12.5;
      act(() => audio.dispatchEvent(new Event('timeupdate')));
      audio.currentTime = 15;
      act(() => audio.dispatchEvent(new Event('timeupdate')));
      expect(playLogCalls()).toEqual([[
        'api/v1/play/log',
        { title: 'your Task', type: 'readalong', assetId: 'readalong:poetry/remedy/60', seconds: 13, percent: 42, listId: 'office-program' },
      ]]);

      DaylightAPI.mockRejectedValueOnce(new Error('Completion unavailable'));
      endedAt(audio, 30);
      expect(onAdvance).toHaveBeenCalledTimes(1);
      await act(async () => {});
      expect(playLogCalls()).toHaveLength(2);
      expect(log).toHaveBeenCalledWith('play.log.failed', expect.objectContaining({
        seconds: 30, percent: 100, completion: true, message: 'Completion unavailable',
      }), { level: 'warn' });
    } finally {
      now.mockRestore();
      log.mockRestore();
    }
  });
});
