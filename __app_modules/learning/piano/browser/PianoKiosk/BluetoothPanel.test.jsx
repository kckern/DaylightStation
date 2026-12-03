import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import BluetoothPanel from './BluetoothPanel.jsx';

const logs = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn() }));
vi.mock('../../../../../frontend/src/lib/logging/Logger.js', () => ({ default: () => ({ child: () => logs }) }));
const address = 'AA:BB:CC:DD:EE:FF';
const makeState = (changes = {}) => ({ ok: true, adapter: { supported: true, enabled: true, discovering: false, name: 'Tablet' }, devices: [], pairing: null, lastError: null, capabilities: { scan: true, pair: true, unpair: true, audio: true, midi: true, pin: true, confirm: false }, ...changes });
const device = (changes = {}) => ({ address, name: 'Piano speaker', type: 'classic', bond: 'bonded', connected: false, profiles: [], role: null, rssi: -40, ...changes });
let current;
let requests;
const flush = () => act(async () => {});
const press = async (name) => { await act(async () => { fireEvent.click(screen.getByRole('button', { name })); }); };
const tick = async () => { await act(async () => { await vi.advanceTimersByTimeAsync(1000); }); };

beforeEach(() => {
  vi.useFakeTimers();
  current = makeState(); requests = [];
  Object.values(logs).forEach((log) => log.mockClear());
  vi.stubGlobal('fetch', vi.fn(async (url, options) => {
    requests.push({ path: url.replace('http://localhost:8770', ''), ...options, body: options.body && JSON.parse(options.body) });
    return { ok: true, json: async () => options.method === 'GET' ? structuredClone(current) : { ok: true, accepted: true } };
  }));
});
afterEach(() => { cleanup(); vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); });
const mount = async () => { const result = render(<BluetoothPanel onBack={vi.fn()} />); await flush(); return result; };
const sent = (path) => requests.filter((request) => request.path === `/bluetooth/${path}` && request.method === 'POST');

describe('Bluetooth in the piano kiosk', () => {
  it('shows paired and nearby devices with actual bond and profile states', async () => {
    current.devices = [device({ connected: true, profiles: ['audio'], role: 'audio' }), device({ address: '11:22:33:44:55:66', name: 'Keyboard', bond: 'none', type: 'le' })];
    await mount();
    expect(screen.getByRole('group', { name: 'Paired devices' })).toHaveTextContent('Piano speaker');
    expect(screen.getByRole('group', { name: 'Nearby devices' })).toHaveTextContent('Keyboard');
    expect(screen.getByText('Connected: audio')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Disconnect audio' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Connect MIDI' })).toBeTruthy();
  });

  it('connects nearby unbonded BLE MIDI without requiring pairing', async () => {
    current.devices = [device({ bond: 'none', type: 'le' })];
    await mount();
    expect(screen.getByRole('button', { name: 'Pair' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Connect audio' })).toBeDisabled();
    await press('Connect MIDI');
    expect(sent('connect')[0].body).toEqual({ address, profile: 'midi' });
    expect(sent('pair')).toHaveLength(0);
  });

  it('disconnects connected unbonded BLE MIDI from its actual profile state', async () => {
    current.devices = [device({ bond: 'none', type: 'le', connected: true, profiles: ['midi'], role: 'midi' })];
    await mount();
    await press('Disconnect MIDI');
    expect(sent('disconnect')[0].body).toEqual({ address, profile: 'midi' });
    // The button shows the intent until the bridge reports it; the device line keeps the actual.
    expect(screen.getByRole('button', { name: 'Disconnecting MIDI…' })).toBeEnabled();
    expect(screen.getByText(/Device connected/)).toBeTruthy();
    current.devices[0].connected = false;
    current.devices[0].profiles = [];
    await tick();
    expect(screen.getByRole('button', { name: 'Connect MIDI' })).toBeTruthy();
  });

  it('two Connect MIDI presses 5 s apart send one connect', async () => {
    current.devices = [device({ bond: 'none', type: 'le' })];
    await mount();
    await press('Connect MIDI');
    for (let i = 0; i < 5; i += 1) await tick();
    const button = screen.getByRole('button', { name: 'Connecting MIDI…' });
    expect(button).toBeEnabled();
    await press('Connecting MIDI…');
    expect(sent('connect')).toHaveLength(1);
    expect(logs.info).toHaveBeenCalledWith('piano.bluetooth.intent-opened', expect.objectContaining({ row: 'midi', target: 'connect' }));
  });

  it('closes the intent on a status read started after the bridge accepted', async () => {
    current.devices = [device({ bond: 'none', type: 'le' })];
    await mount();
    await press('Connect MIDI');
    current.devices[0].connected = true;
    current.devices[0].profiles = ['midi'];
    await tick();
    expect(screen.getByRole('button', { name: 'Disconnect MIDI' })).toBeTruthy();
    expect(logs.info).toHaveBeenCalledWith('piano.bluetooth.intent-closed', expect.objectContaining({ row: 'midi' }));
  });

  it('an accepted connect followed by an error reading shows the bridge\'s reason', async () => {
    current.devices = [device({ bond: 'none', type: 'le' })];
    await mount();
    await press('Connect MIDI');
    current.lastError = 'MIDI device did not answer';
    await tick();
    expect(screen.getByRole('alert')).toHaveTextContent("MIDI didn't connect to Piano speaker: MIDI device did not answer");
    expect(screen.getByRole('button', { name: 'Connect MIDI' })).toBeEnabled();
    expect(logs.warn).toHaveBeenCalledWith('piano.bluetooth.intent-contradicted', expect.objectContaining({ row: 'midi', reason: 'MIDI device did not answer' }));
  });

  it('a bridge error left over from an earlier press never contradicts a later accepted Forget', async () => {
    current.devices = [device()];
    current.lastError = 'Pair the audio device before connecting';
    await mount();
    fetch.mockResolvedValueOnce({ ok: false, status: 409, json: async () => ({ ok: false, code: 'audio_failed', error: 'Pair the audio device before connecting' }) });
    await press('Connect audio');
    await press('Forget');
    await press('Confirm forget');
    expect(sent('unpair')).toHaveLength(1);
    await tick();
    expect(screen.getByRole('button', { name: 'Forgetting…' })).toBeTruthy();
    expect(screen.queryByText(/wasn't forgotten/)).toBeNull();
    expect(logs.warn).not.toHaveBeenCalledWith('piano.bluetooth.intent-contradicted', expect.objectContaining({ row: 'bond' }));
  });

  it('an accepted pair followed by a fresh pairing failure contradicts with the bridge\'s reason', async () => {
    current.devices = [device({ bond: 'none' })];
    await mount();
    await press('Pair');
    current.lastError = 'Pairing was cancelled or failed';
    await tick();
    expect(screen.getByRole('alert')).toHaveTextContent("Piano speaker didn't pair: Pairing was cancelled or failed");
    expect(logs.warn).toHaveBeenCalledWith('piano.bluetooth.intent-contradicted', expect.objectContaining({ row: 'bond', reason: 'Pairing was cancelled or failed' }));
  });

  it('after 15 s without the bridge agreeing, shows the actual with words naming the device', async () => {
    current.devices = [device()];
    await mount();
    await press('Connect audio');
    for (let i = 0; i < 14; i += 1) await tick();
    expect(screen.getByRole('button', { name: 'Connecting audio…' })).toBeTruthy();
    await tick();
    expect(screen.getByRole('button', { name: 'Connect audio' })).toBeTruthy();
    expect(screen.getByRole('alert')).toHaveTextContent("Audio didn't connect to Piano speaker");
    for (let i = 0; i < 4; i += 1) await tick();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('a press for another device keeps the first device\'s open intent (one per device)', async () => {
    const other = '11:22:33:44:55:66';
    current.devices = [device({ bond: 'none', type: 'le' }), device({ address: other, name: 'Keyboard', bond: 'none', type: 'le' })];
    await mount();
    await press('Connect MIDI');
    fireEvent.click(screen.getByRole('button', { name: /Keyboard/ }));
    await press('Connect MIDI');
    expect(sent('connect').map((request) => request.body.address)).toEqual([address, other]);
    expect(screen.getByRole('button', { name: 'Connecting MIDI…' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: new RegExp(address) }));
    expect(screen.getByRole('button', { name: 'Connecting MIDI…' })).toBeTruthy();
  });

  it('a power press shows the target while the adapter turns on', async () => {
    current.adapter.enabled = false;
    await mount();
    await press('Turn Bluetooth on');
    await press('Turning Bluetooth on…');
    expect(sent('power')).toHaveLength(1);
    current.adapter.enabled = true;
    await tick();
    expect(screen.getByRole('button', { name: 'Turn Bluetooth off' })).toBeTruthy();
  });

  it('scans asynchronously, stops, and never treats command acceptance as discovery or connection', async () => {
    current.devices = [device()];
    await mount();
    await press('Scan for devices');
    expect(sent('scan')[0].body).toEqual({ durationMs: 12000 });
    expect(screen.queryByText('Scanning…')).toBeNull();
    current.adapter.discovering = true;
    await tick();
    expect(screen.getByText('Scanning…')).toBeTruthy();
    await press('Stop scan');
    expect(sent('scan/stop')).toHaveLength(1);
    current.adapter.discovering = false;
    await tick();
    await press('Connect audio');
    expect(sent('connect')[0].body).toEqual({ address, profile: 'audio' });
    expect(screen.getByText('Not connected')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Disconnect audio' })).toBeNull();
    current.devices[0].connected = true;
    current.devices[0].profiles = ['audio'];
    await tick();
    await press('Disconnect audio');
    expect(sent('disconnect')[0].body).toEqual({ address, profile: 'audio' });
  });

  it('pairs nearby devices and requires explicit confirmation before forgetting', async () => {
    current.devices = [device({ bond: 'none' })];
    await mount();
    await press('Pair');
    expect(sent('pair')[0].body).toEqual({ address });
    expect(screen.queryByRole('button', { name: 'Forget' })).toBeNull();
    current.devices[0].bond = 'bonded';
    await tick();
    await press('Forget');
    expect(sent('unpair')).toHaveLength(0);
    expect(screen.getByText(/Forget Piano speaker/)).toBeTruthy();
    await press('Cancel');
    expect(sent('unpair')).toHaveLength(0);
    await press('Forget');
    await press('Confirm forget');
    expect(sent('unpair')[0].body).toEqual({ address });
  });

  it('sends a PIN only to the bridge, clears it and never logs it', async () => {
    current.pairing = { address, name: 'Keyboard', variant: 'pin', passkey: null, expiresAtMs: Date.now() + 30000, error: null };
    await mount();
    fireEvent.change(screen.getByLabelText('Pairing PIN'), { target: { value: '928461' } });
    await press('Send PIN');
    expect(sent('pairing')[0].body).toEqual({ address, accept: true, pin: '928461' });
    expect(screen.getByLabelText('Pairing PIN')).toHaveValue('');
    expect(JSON.stringify(Object.values(logs).flatMap((log) => log.mock.calls))).not.toContain('928461');
  });

  it('shows numeric confirmation limitations and never sends unsupported acceptance', async () => {
    current.pairing = { address, name: 'Keyboard', variant: 'confirm', passkey: 12345, expiresAtMs: Date.now() + 30000, error: null };
    await mount();
    expect(screen.getByText('012345')).toBeTruthy();
    expect(screen.getByText(/cannot confirm.*Android/i)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Confirm pairing' })).toBeDisabled();
    await press('Confirm pairing');
    expect(sent('pairing')).toHaveLength(0);
    await press('Reject pairing');
    expect(sent('pairing')[0].body).toEqual({ address, accept: false });
  });

  it.each([false, true])('shows the Android approval instruction without an API confirmation button in system-dialog mode (confirm=%s)', async (confirm) => {
    current.capabilities.confirm = confirm;
    current.capabilities.confirmationMode = 'system-dialog';
    current.pairing = { address, name: 'Keyboard', variant: 'consent', passkey: null, expiresAtMs: Date.now() + 30000, error: null };
    await mount();
    expect(screen.getByText('Approve pairing in Android’s pairing request. If it closes, cancel and pair again.')).toBeTruthy();
    expect(screen.queryByText(/cannot confirm.*Android/i)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Continue pairing' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Confirm pairing' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Reject pairing' })).toBeEnabled();
    expect(sent('pairing')).toHaveLength(0);
  });

  const holdPairing = () => {
    const releases = [];
    const base = fetch.getMockImplementation();
    fetch.mockImplementation(async (url, options) => {
      if (options.method === 'POST' && url.endsWith('/bluetooth/pairing')) {
        requests.push({ path: url.replace('http://localhost:8770', ''), ...options, body: JSON.parse(options.body) });
        const reply = await new Promise((resolve) => { releases.push(resolve); });
        return { ok: true, json: async () => reply || ({ ok: true, accepted: true }) };
      }
      return base(url, options);
    });
    return releases;
  };
  const confirmPairing = () => {
    current.capabilities.confirm = true;
    current.pairing = { address, name: 'Keyboard', variant: 'confirm', passkey: 888888, expiresAtMs: Date.now() + 60000, error: null };
  };

  it('three pairing presses while the first is in flight send the first and the newest only', async () => {
    confirmPairing();
    const releases = holdPairing();
    await mount();
    await press('Confirm pairing'); // accept, in flight
    await press('Reject pairing'); // queued
    await press('Confirm pairing'); // replaces the queued reject
    expect(sent('pairing').map((r) => r.body.accept)).toEqual([true]);
    expect(logs.info).toHaveBeenCalledWith('intent.send.superseded', expect.objectContaining({ row: 'pairing', action: 'pairing' }));
    await act(async () => { releases[0](); });
    await flush();
    expect(sent('pairing').map((r) => r.body.accept)).toEqual([true, true]);
    await act(async () => { releases[1](); });
  });

  it('a pairing press that waited over 5 s for its turn is dropped with words', async () => {
    confirmPairing();
    const releases = holdPairing();
    await mount();
    await press('Confirm pairing'); // in flight
    await press('Reject pairing'); // queued
    for (let i = 0; i < 6; i += 1) await tick();
    await act(async () => { releases[0](); });
    await flush();
    expect(sent('pairing')).toHaveLength(1);
    expect(screen.getByRole('alert')).toHaveTextContent('Too slow to send; try again');
  });

  it('one bridge: a press on another row waits behind the command in flight, then goes out', async () => {
    confirmPairing();
    current.devices = [device({ bond: 'none', type: 'le' })];
    const releases = holdPairing();
    await mount();
    await press('Confirm pairing'); // in flight
    await press('Connect MIDI'); // another row: waits, is not superseded
    expect(screen.getByRole('button', { name: 'Connecting MIDI…' })).toBeTruthy();
    expect(sent('connect')).toHaveLength(0);
    await act(async () => { releases[0](); });
    await flush();
    expect(sent('connect')).toHaveLength(1);
    expect(logs.info).not.toHaveBeenCalledWith('intent.send.superseded', expect.anything());
  });

  it('a stale command failing after a newer press on its row does not show its error', async () => {
    confirmPairing();
    const releases = holdPairing();
    await mount();
    await press('Confirm pairing'); // in flight; it will fail
    await press('Reject pairing'); // newer intent on the same row
    await act(async () => { releases[0]({ ok: false, error: 'Pairing refused by device' }); });
    await flush();
    expect(screen.queryByText(/Pairing refused by device/)).toBeNull();
    expect(sent('pairing').map((r) => r.body.accept)).toEqual([true, false]);
    await act(async () => { releases[1](); });
  });

  it('handles supported confirmation, display codes and expired pairing', async () => {
    current.capabilities.confirm = true;
    current.pairing = { address, name: 'Keyboard', variant: 'confirm', passkey: 888888, expiresAtMs: Date.now() + 30000, error: null };
    await mount();
    await press('Confirm pairing');
    expect(sent('pairing')[0].body.accept).toBe(true);
    current.pairing.variant = 'display';
    await tick();
    expect(screen.getByText(/Enter this code on Keyboard/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Confirm pairing' })).toBeNull();
    current.pairing.expiresAtMs = Date.now() - 1;
    await tick();
    expect(screen.getByText(/Pairing request expired/)).toBeTruthy();
  });

  it('shows bridge errors and disables device commands when state becomes unavailable', async () => {
    current.devices = [device()];
    await mount();
    fetch.mockResolvedValue({ ok: false, status: 403, json: async () => ({ ok: false, code: 'permission_denied', error: 'Bluetooth permission required' }) });
    await press('Connect audio');
    expect(screen.getByRole('alert')).toHaveTextContent('Bluetooth permission required');
    await tick();
    expect(screen.getByRole('button', { name: 'Connect audio' })).toBeDisabled();
  });

  it('keeps a rejected command visible when status polling recovers', async () => {
    current.devices = [device()];
    await mount();
    fetch.mockResolvedValueOnce({ ok: false, status: 409, json: async () => ({ ok: false, code: 'audio_failed', error: 'Speaker rejected audio connection' }) });
    await press('Connect audio');
    await tick();
    expect(screen.getByRole('alert')).toHaveTextContent('Speaker rejected audio connection');
  });

  it('pages long device lists and lets nearby selection choose the pair target', async () => {
    current.devices = Array.from({ length: 6 }, (_, index) => device({ address: `11:22:33:44:55:0${index}`, name: `Keyboard ${index}`, bond: 'none' }));
    await mount();
    const nearby = screen.getByRole('group', { name: 'Nearby devices' });
    expect(within(nearby).queryByText('Keyboard 5')).toBeNull();
    await press('Next nearby devices');
    fireEvent.click(within(nearby).getByRole('button', { name: /Keyboard 5/ }));
    await press('Pair');
    expect(sent('pair')[0].body).toEqual({ address: '11:22:33:44:55:05' });
  });

  it('takes focus inside the in-drawer Bluetooth view', async () => {
    await mount();
    expect(screen.getByRole('button', { name: 'Back to maintenance' })).toHaveFocus();
  });

  it('powers the adapter only on request and disables scan until actual power state changes', async () => {
    current.adapter.enabled = false;
    await mount();
    expect(screen.getByText('Bluetooth off')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Scan for devices' })).toBeDisabled();
    await press('Turn Bluetooth on');
    expect(sent('power')[0].body).toEqual({ enabled: true });
    expect(screen.getByText('Bluetooth off')).toBeTruthy();
    current.adapter.enabled = true;
    await tick();
    await press('Turn Bluetooth off');
    expect(sent('power')[1].body).toEqual({ enabled: false });
  });

  it('shows unsupported hardware and native errors without opening another app', async () => {
    current.adapter.supported = false;
    current.lastError = { code: 'unsupported', error: 'No Bluetooth adapter' };
    await mount();
    expect(screen.getByRole('alert')).toHaveTextContent('No Bluetooth adapter');
    expect(screen.getByText('Bluetooth unavailable')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Turn Bluetooth off' })).toBeDisabled();
  });

  it('stops discovery and polling when the panel unmounts', async () => {
    current.adapter.discovering = true;
    const { unmount } = await mount();
    unmount();
    await flush();
    expect(sent('scan/stop')).toHaveLength(1);
    const reads = requests.filter((request) => request.method === 'GET').length;
    await act(async () => { await vi.advanceTimersByTimeAsync(6000); });
    expect(requests.filter((request) => request.method === 'GET')).toHaveLength(reads);
    expect(vi.getTimerCount()).toBe(0);
  });
});
