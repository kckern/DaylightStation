import { describe, it, expect } from 'vitest';
import React from 'react';
import { render } from '@testing-library/react';
import { keyLabelsFromKeymap, PlaybackSurfaceProvider, usePlaybackSurface } from './PlaybackSurfaceContext.js';
import { PlayerHeldCard } from './components/PlayerHeldCard.jsx';
import { heldRecoveryModel } from './lib/heldRecoveryModel.js';

// The office keypad's key map, as /api/v1/home/keyboard/officekeypad serves it (2026-11-28).
const officeKeymap = {
  1: { label: 'play', function: 'playback', params: 'next' },
  2: { label: 'play/pause', function: 'playback', params: 'toggle' },
  4: { label: 'back', function: 'escape' },
  Escape: { label: 'back', function: 'escape' },
  h: { label: 'movie', function: 'menu', params: 'movie' },
};

describe('keyLabelsFromKeymap', () => {
  it('reads the labels of the keys the Player names', () => {
    expect(keyLabelsFromKeymap(officeKeymap)).toEqual({ toggle: 'play/pause', next: 'play', back: 'back' });
  });
  it('is null without a usable key map', () => {
    expect(keyLabelsFromKeymap(null)).toBeNull();
    expect(keyLabelsFromKeymap({})).toBeNull();
  });
});

describe('the surface carries the key labels', () => {
  it('to anything under the provider', () => {
    let seen;
    const Probe = () => { seen = usePlaybackSurface(); return null; };
    render(<PlaybackSurfaceProvider input="numpad" keys={{ toggle: 'play/pause' }}><Probe /></PlaybackSurfaceProvider>);
    expect(seen).toEqual({ input: 'numpad', leveling: false, keys: { toggle: 'play/pause' } });
  });
});

describe('PlayerHeldCard on a numpad', () => {
  it('draws no button and no key pill — only a sentence', () => {
    const model = heldRecoveryModel({ input: 'numpad', state: 'exhausted', next: { title: 'B' }, keys: keyLabelsFromKeymap(officeKeymap) });
    const view = render(<PlayerHeldCard model={model} onAction={() => {}} />);
    expect(view.container.querySelector('button, kbd, [role="button"], [tabindex]')).toBeNull();
    expect(view.container.textContent).toContain('Press play/pause to try again. Press play to skip to B.');
  });
});
