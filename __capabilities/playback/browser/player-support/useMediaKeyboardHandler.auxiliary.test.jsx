import React from 'react';
import { act, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DaylightAPI } from '../../../../frontend/src/lib/api.mjs';
import { AuxiliaryPlayerContext } from '../player/lib/auxiliaryPlayerContext.js';
import { useMediaKeyboardHandler } from './useMediaKeyboardHandler.js';
import { __resetPlayerKeyboardOwnership } from './playerKeyboardOwnership.js';

vi.mock('../../../../frontend/src/lib/api.mjs', () => ({ DaylightAPI: vi.fn(() => Promise.resolve({})) }));

function Harness({ config }) {
  useMediaKeyboardHandler(config);
  return null;
}
const config = (onEnd) => ({
  meta: { title: 'Fixture track', source: 'plex' },
  type: 'audio',
  assetId: 'plex:42',
  controller: { getCurrentTime: () => 12, getDuration: () => 30 },
  onEnd,
});
const skip = () => act(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true })));
const playLogs = () => DaylightAPI.mock.calls.filter(([path]) => path === 'api/v1/play/log');

describe('a keyboard skip and the play ledger', () => {
  beforeEach(() => { __resetPlayerKeyboardOwnership(); DaylightAPI.mockClear(); });
  afterEach(() => vi.restoreAllMocks());

  it('an auxiliary Player skips without posting play/log', () => {
    const onEnd = vi.fn();
    render(<AuxiliaryPlayerContext.Provider value><Harness config={config(onEnd)} /></AuxiliaryPlayerContext.Provider>);
    skip();
    expect(onEnd).toHaveBeenCalledExactlyOnceWith(1);
    expect(playLogs()).toHaveLength(0);
  });

  it('an ordinary Player still posts it', () => {
    const onEnd = vi.fn();
    render(<Harness config={config(onEnd)} />);
    skip();
    expect(playLogs()).toHaveLength(1);
  });
});
