// A media handoff: the VideoPlayer mount of a source an app already prepared takes that element (moved into its
// box, still the same node) instead of creating a <video>, so nothing reloads.
import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VideoPlayer } from './VideoPlayer.jsx';
import { offerMediaHandoff, resetMediaHandoffsForTests } from '../../player-support/mediaHandoff.js';

vi.mock('../lib/crtShaderSource.js', () => ({ loadCrtGeomSource: vi.fn().mockResolvedValue('shader') }));
vi.mock('../lib/crtRenderer.js', () => ({ createCrtRenderer: vi.fn(() => ({ supported: false, start: vi.fn(), destroy: vi.fn() })), CRT_GEOM_PRESET: {}, DEFAULT_PRE_FILTER: {} }));

const noop = () => {};
const FILE = '/api/v1/share/jobs/s000000000001/media';
const player = (mediaUrl, bridge) => (
  <VideoPlayer media={{ title: 'Shared', mediaUrl, mediaType: 'video', queueLength: 1 }} advance={noop} clear={noop} resilienceBridge={bridge} />
);

function preparedElement() {
  const el = document.createElement('video');
  el.className = 'player-handoff-element player-handoff-element--visible';
  Object.defineProperty(el, 'currentTime', { configurable: true, writable: true, value: 312.4 });
  el.pause = vi.fn();
  document.body.appendChild(el);   // staged in the Player shell
  return el;
}

beforeEach(() => {
  resetMediaHandoffsForTests();
  vi.stubGlobal('ResizeObserver', class { observe = vi.fn(); disconnect = vi.fn(); });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); document.body.innerHTML = ''; });

describe('VideoPlayer taking a media handoff', () => {
  it('moves the prepared element into its box, shows it, and registers it as the media element', () => {
    const el = preparedElement();
    offerMediaHandoff(FILE, el);
    const accesses = [];
    const bridge = { onRegisterMediaAccess: (a) => accesses.push(a), registerAccessors: vi.fn() };
    const { container } = render(player(`${FILE}?t=1`, bridge));
    const box = container.querySelector('.video-player');
    expect(box.querySelectorAll('video')).toHaveLength(1);
    expect(box.querySelector('video')).toBe(el);                      // the same node, not a new one
    expect(el.className).toBe('video-element show');
    const access = accesses.filter((a) => typeof a.getMediaEl === 'function').at(-1);
    expect(access.getMediaEl()).toBe(el);
  });

  it('another source mounts its own <video>; unmounting a taken element disposes it', () => {
    const el = preparedElement();
    offerMediaHandoff(FILE, el);
    const other = render(player('/api/v1/proxy/other.mp4'));
    expect(other.container.querySelector('video')).not.toBe(el);
    other.unmount();
    const taken = render(player(FILE));
    expect(taken.container.querySelector('video')).toBe(el);
    taken.unmount();
    expect(el.pause).toHaveBeenCalled();
    expect(el.isConnected).toBe(false);
  });
});
