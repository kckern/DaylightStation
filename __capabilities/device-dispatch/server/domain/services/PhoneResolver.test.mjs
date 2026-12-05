import { describe, it, expect } from 'vitest';
import { buildTriggerRegistry } from '../../adapters/parsers/buildTriggerRegistry.mjs';
import { ResolverRegistry } from './ResolverRegistry.mjs';
import { startPhoneDialInputs } from '../../composition/phoneDial.mjs';

const phone = {
  readers: { hall: { target: 'tv', listen: { port: 5514, prefix: '99' } } },
  codes: { 42: { plex: 123, note: 'A story', shader: 'dark' }, x1: { plex: 1 } },
};
const contentIdResolver = { resolve: (id) => id.startsWith('plex:') };
const skipped = [];
const registry = buildTriggerRegistry({ phone }, { onSkip: (s) => skipped.push(s.id) });
const resolve = (value) => ResolverRegistry.resolve({ modality: 'phone', location: 'hall', value, registry, contentIdResolver });

describe('phone triggers', () => {
  it('maps a listed code to content on the reader target', () => {
    expect(resolve('42')).toEqual({ action: 'play', target: 'tv', location: 'hall', content: 'plex:123', params: { shader: 'dark' } });
  });
  it('does not resolve unlisted numbers, and drops a bad code on its own', () => {
    expect(resolve('123')).toBeNull();
    expect(resolve('constructor')).toBeNull();
    expect(skipped).toEqual(['x1']);
  });
  it('with dial_plex, takes an unlisted number as a Plex rating key', () => {
    const reg = buildTriggerRegistry({ phone: { readers: { r: { target: 'spk', dial_plex: true, listen: { port: 1, prefix: '' } } }, codes: {} } });
    const r = (value) => ResolverRegistry.resolve({ modality: 'phone', location: 'r', value, registry: reg, contentIdResolver });
    expect(r('4567')).toMatchObject({ target: 'spk', content: 'plex:4567' });
    expect(r('12345678901')).toBeNull();
  });
  it('wires each listening reader to handleTrigger', async () => {
    const calls = [];
    let options;
    startPhoneDialInputs({
      triggerConfig: registry,
      triggerDispatchService: { handleTrigger: async (...args) => calls.push(args) },
      createAdapter: (o) => { options = o; return { start: () => {} }; },
    });
    await options.onCode('42');
    expect(options).toMatchObject({ port: 5514, prefix: '99' });
    expect(calls).toEqual([['hall', 'phone', '42']]);
  });
});
