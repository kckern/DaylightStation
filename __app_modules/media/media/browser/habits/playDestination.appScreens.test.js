import { describe, it, expect } from 'vitest';
import { resolvePlayDestination } from "./playDestination.js";

const office = { id: 'office-tv', name: 'Office Screen', type: 'linux-pc', content_control: { provider: 'ws' } };
const piano = { id: 'piano-tablet', name: 'Piano Tablet', type: 'android-tablet', content_control: { provider: 'fully-kiosk' }, appScreen: 'piano' };

describe('resolvePlayDestination: another app\'s screen is never a habit', () => {
  it('a learned app screen is not followed: a film asks, music plays here', () => {
    expect(resolvePlayDestination({ learnedIds: ['piano-tablet'], devices: [piano, office], kind: 'video' }).source).toBe('ask');
    expect(resolvePlayDestination({ learnedIds: ['piano-tablet'], devices: [piano, office], kind: 'audio' }).source).toBe('here');
  });
  it('a learned set that includes one is let go whole', () => {
    expect(resolvePlayDestination({ learnedIds: ['office-tv', 'piano-tablet'], devices: [piano, office], kind: 'video' }).source).toBe('ask');
  });
  it('an ordinary learned screen is still followed, and an aim at an app screen is still honoured', () => {
    expect(resolvePlayDestination({ learnedIds: ['office-tv'], devices: [piano, office], kind: 'video' })).toMatchObject({ source: 'learned', targetIds: ['office-tv'] });
    expect(resolvePlayDestination({ aimIds: ['piano-tablet'], devices: [piano, office], kind: 'video' })).toMatchObject({ source: 'aim', targetIds: ['piano-tablet'] });
  });
});
