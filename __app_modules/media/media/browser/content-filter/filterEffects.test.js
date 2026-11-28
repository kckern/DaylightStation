import { describe, it, expect, vi } from 'vitest';
import { getEffectHandler, registerEffectHandler, listEffectHandlers, EFFECT_KINDS, bleepOpts } from "./filterEffects.js";

describe('effect registry', () => {
  it('classifies built-in effects by kind', () => {
    expect(getEffectHandler('skip').kind).toBe(EFFECT_KINDS.TRANSPORT);
    expect(getEffectHandler('mute').kind).toBe(EFFECT_KINDS.AUDIO);
    expect(getEffectHandler('bleep').kind).toBe(EFFECT_KINDS.AUDIO);
    expect(getEffectHandler('duck').kind).toBe(EFFECT_KINDS.AUDIO);
    expect(getEffectHandler('blur').kind).toBe(EFFECT_KINDS.OVERLAY);
    expect(getEffectHandler('censor-bar').kind).toBe(EFFECT_KINDS.OVERLAY);
    expect(getEffectHandler('full-blur').kind).toBe(EFFECT_KINDS.OVERLAY);
    expect(getEffectHandler('title-card').kind).toBe(EFFECT_KINDS.OVERLAY);
  });

  it('returns null for an unknown effect', () => {
    expect(getEffectHandler('nope')).toBeNull();
  });

  it('supports registering a custom effect handler', () => {
    registerEffectHandler('strobe-warning', { kind: EFFECT_KINDS.OVERLAY });
    expect(getEffectHandler('strobe-warning').kind).toBe(EFFECT_KINDS.OVERLAY);
    expect(listEffectHandlers().some((h) => h.name === 'strobe-warning')).toBe(true);
  });

  it('skip: onActive seeks just past the cue out', () => {
    const transport = { seek: vi.fn() };
    getEffectHandler('skip').onActive({ transport, cue: { in: 100, out: 130 } });
    expect(transport.seek).toHaveBeenCalledWith(expect.closeTo(130.05, 2));
  });

  it('mute: onEnter/onExit toggle el.muted', () => {
    const el = { muted: false };
    const mem = {};
    getEffectHandler('mute').onEnter({ el, mem, cue: {} });
    expect(el.muted).toBe(true);
    getEffectHandler('mute').onExit({ el, mem, cue: {} });
    expect(el.muted).toBe(false);
  });

  it('bleep: onEnter mutes source + plays the SFX, onExit restores', () => {
    const el = { muted: false, volume: 1 };
    const sfx = { play: vi.fn(), stop: vi.fn() };
    const mem = {};
    getEffectHandler('bleep').onEnter({ el, sfx, mem, cue: { sound: 'car-horn' } });
    expect(el.muted).toBe(true);
    expect(sfx.play).toHaveBeenCalledWith('car-horn', { volume: 1 });
    getEffectHandler('bleep').onExit({ el, sfx, mem, cue: {} });
    expect(el.muted).toBe(false);
    expect(sfx.stop).toHaveBeenCalled();
  });

  it('bleep without a named sound mutes and starts the synthesized tone', () => {
    const el = { muted: false };
    const sfx = { play: vi.fn(), tone: vi.fn(), stop: vi.fn() };
    const h = getEffectHandler('bleep');
    const mem = {};
    h.onEnter({ el, cue: { id: 'b' }, sfx, mem });
    expect(el.muted).toBe(true);
    expect(sfx.tone).toHaveBeenCalledTimes(1);
    expect(sfx.play).not.toHaveBeenCalled();
    h.onExit({ el, sfx, mem });
    expect(el.muted).toBe(false);
    expect(sfx.stop).toHaveBeenCalled();
  });

  it('mute/bleep: audio is released only when the last overlapping cue exits', () => {
    const el = { muted: false };
    const sfx = { play: vi.fn(), tone: vi.fn(), stop: vi.fn() };
    const mem = {};
    getEffectHandler('mute').onEnter({ el, sfx, mem, cue: { id: 'a' } });
    getEffectHandler('bleep').onEnter({ el, sfx, mem, cue: { id: 'b' } });
    getEffectHandler('mute').onExit({ el, sfx, mem, cue: { id: 'a' } });
    expect(el.muted).toBe(true);
    expect(sfx.stop).not.toHaveBeenCalled();
    getEffectHandler('bleep').onExit({ el, sfx, mem, cue: { id: 'b' } });
    expect(el.muted).toBe(false);
    expect(sfx.stop).toHaveBeenCalledTimes(1);
  });

  it('bleep passes the media volume to the tone and to a named sound', () => {
    const sfx = { play: vi.fn(), tone: vi.fn(), stop: vi.fn() };
    const h = getEffectHandler('bleep');
    h.onEnter({ el: { muted: false, volume: 0.3 }, cue: { id: 't' }, sfx, mem: {} });
    expect(sfx.tone).toHaveBeenCalledWith({ volume: 0.3 });
    h.onEnter({ el: { muted: false, volume: 0.6 }, cue: { id: 'n', sound: 'car-horn' }, sfx, mem: {} });
    expect(sfx.play).toHaveBeenCalledWith('car-horn', { volume: 0.6 });
  });

  it('a bleep follows the screen\'s loudness leveling: the volume is scaled by the applied makeup gain', () => {
    const el = { muted: false, volume: 0.3 };
    expect(bleepOpts(el, { id: 't' }, () => 2)).toEqual({ volume: 0.6 });
    expect(bleepOpts(el, { id: 't', bleepLevel: 0.4 }, () => 1)).toEqual({ volume: 0.3, level: 0.4 });
  });

  it('duck: onEnter lowers volume to the cue level and onExit restores', () => {
    const el = { volume: 1 };
    const mem = {};
    getEffectHandler('duck').onEnter({ el, mem, cue: { level: 0.2 } });
    expect(el.volume).toBe(0.2);
    getEffectHandler('duck').onExit({ el, mem, cue: {} });
    expect(el.volume).toBe(1);
  });
});
