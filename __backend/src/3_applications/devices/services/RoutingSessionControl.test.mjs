import { describe, it, expect, vi } from 'vitest';
import { RoutingSessionControl } from './RoutingSessionControl.mjs';

const control = (name) => ({
  name,
  transport: vi.fn(async () => ({ ok: true, via: name })),
  queue: vi.fn(async () => ({ ok: true, via: name })),
  config: vi.fn(async () => ({ ok: true, via: name })),
  claim: vi.fn(async () => ({ ok: true, via: name })),
  sendCommand: vi.fn(async () => ({ ok: true, via: name })),
  getSnapshot: vi.fn(() => ({ via: name })),
  waitForStateChange: vi.fn(async () => ({ via: name })),
});

describe('RoutingSessionControl', () => {
  it('sends speaker-* commands to the speaker control and the rest to screens', async () => {
    const screens = control('screens');
    const speakers = control('speakers');
    const r = new RoutingSessionControl({ screens, speakers });
    expect(await r.transport('speaker-grey', { action: 'pause' })).toMatchObject({ via: 'speakers' });
    expect(await r.transport('office-tv', { action: 'pause' })).toMatchObject({ via: 'screens' });
    expect(await r.queue('speaker-grey', 'c', { op: 'jump' })).toMatchObject({ via: 'speakers' });
    expect(await r.config('living-room', { setting: 'volume' })).toMatchObject({ via: 'screens' });
    expect(await r.sendCommand({ targetDevice: 'speaker-grey' })).toMatchObject({ via: 'speakers' });
    expect(speakers.transport).toHaveBeenCalledWith('speaker-grey', { action: 'pause' });
  });

  it('reads snapshots and waits through screens, for speakers too', async () => {
    const screens = control('screens');
    const speakers = control('speakers');
    const r = new RoutingSessionControl({ screens, speakers });
    expect(r.getSnapshot('speaker-grey')).toEqual({ via: 'screens' });
    expect(await r.waitForStateChange('speaker-grey', () => true, 10)).toEqual({ via: 'screens' });
    expect(speakers.getSnapshot).not.toHaveBeenCalled();
  });

  it('without a speaker control, speakers behave as before', async () => {
    const screens = control('screens');
    const r = new RoutingSessionControl({ screens });
    expect(await r.transport('speaker-grey', {})).toMatchObject({ via: 'screens' });
  });

  it('offers only the per-kind methods screens offer', () => {
    const screens = { sendCommand() {}, getSnapshot() {}, waitForStateChange() {}, transport() {} };
    const r = new RoutingSessionControl({ screens, speakers: control('speakers') });
    expect(typeof r.transport).toBe('function');
    expect(r.queue).toBeUndefined();
    expect(r.input).toBeUndefined();
  });

  it('a custom isSpeaker decides the route', async () => {
    const r = new RoutingSessionControl({ screens: control('screens'), speakers: control('speakers'), isSpeaker: (id) => id === 'x' });
    expect(await r.transport('x', {})).toMatchObject({ via: 'speakers' });
    expect(await r.transport('speaker-grey', {})).toMatchObject({ via: 'screens' });
  });
});
