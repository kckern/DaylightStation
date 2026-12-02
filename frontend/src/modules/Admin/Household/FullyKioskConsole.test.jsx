import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { MantineProvider } from '@mantine/core';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';

const api = vi.hoisted(() => ({
  status: vi.fn(),
  settings: vi.fn(),
  action: vi.fn(),
  updateSetting: vi.fn(),
  screenshot: vi.fn(),
}));

vi.mock('./fullyKioskAdminApi.js', () => ({ default: api }));
vi.mock('../shared/feedback.js', () => ({ notifySuccess: vi.fn(), notifyFailure: vi.fn() }));

import FullyKioskConsole from './FullyKioskConsole.jsx';

const NativeURL = URL;
const statusFixture = {
  ok: true,
  device: { id: 'tablet', name: 'Kitchen tablet', address: '10.20.30.50:2323' },
  summary: {
    manufacturer: 'Acme',
    model: 'WallTab',
    androidVersion: '13',
    appVersion: '1.61',
    currentUrl: 'https://station.test/home',
    screenOn: true,
    brightness: 120,
    batteryLevel: 80,
    plugged: true,
    ssid: 'House',
    ipAddress: '10.20.30.50',
  },
  details: {
    deviceName: 'Kitchen tablet',
    currentPageUrl: 'https://station.test/home',
    serialNumber: 'ABC123',
  },
  companionApps: ['org.example.player'],
};

const settingsFixture = {
  ok: true,
  settings: [
    { key: 'keepScreenOn', value: true, type: 'boolean', editable: true, sensitive: false },
    { key: 'screenBrightness', value: 120, type: 'number', editable: true, sensitive: false },
    { key: 'startURL', value: 'https://station.test/home', type: 'url', editable: true, sensitive: false },
    { key: 'keyboardShowSuggestions', value: true, type: 'boolean', editable: false, sensitive: false },
    { key: 'remoteAdminPasswordEnc', value: null, type: 'string', editable: false, sensitive: true },
  ],
};

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function screenshotResult(label = 'png') {
  return {
    blob: new Blob([label], { type: 'image/png' }),
    capturedAt: '2026-08-31T12:00:00.000Z',
  };
}

function renderConsole(otherDeviceLink = false) {
  return render(
    <MantineProvider>
      <MemoryRouter initialEntries={['/admin/household/devices/tablet/fully-kiosk']}>
        {otherDeviceLink && <Link to="/admin/household/devices/office/fully-kiosk">Office console</Link>}
        <Routes>
          <Route path="/admin/household/devices/:deviceId/fully-kiosk" element={<FullyKioskConsole />} />
        </Routes>
      </MemoryRouter>
    </MantineProvider>,
  );
}

async function ready() {
  expect(await screen.findByText('Acme WallTab')).toBeTruthy();
  return screen.findByAltText('Current screen on Kitchen tablet');
}

async function openSettings() {
  fireEvent.click(screen.getByText(/Fully Kiosk settings/));
  return screen.findByPlaceholderText('Search settings');
}

beforeEach(() => {
  vi.clearAllMocks();
  api.status.mockResolvedValue(statusFixture);
  api.settings.mockResolvedValue(settingsFixture);
  api.screenshot.mockResolvedValue(screenshotResult());
  api.action.mockResolvedValue({ ok: true });
  api.updateSetting.mockResolvedValue({ ok: true });
  let objectUrl = 0;
  vi.stubGlobal('URL', class extends NativeURL {
    static createObjectURL = vi.fn(() => `blob:test-shot-${++objectUrl}`);
    static revokeObjectURL = vi.fn();
  });
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('FullyKioskConsole', () => {
  it('Apply 40 then a stale 70 read keeps 40 until a 40 read', async () => {
    renderConsole();
    await ready();
    const input = () => screen.getByLabelText('Brightness');
    expect(input().value).toBe('120');

    api.status.mockResolvedValue({ ...statusFixture, summary: { ...statusFixture.summary, brightness: 70 } });
    fireEvent.change(input(), { target: { value: '40' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Apply' })[0]);
    await waitFor(() => expect(api.action).toHaveBeenCalledWith('tablet', 'set-brightness', { level: 40 }));
    await waitFor(() => expect(api.status.mock.calls.length).toBeGreaterThan(1));
    await act(async () => { await new Promise(r => setTimeout(r, 20)); });
    expect(input().value).toBe('40');

    api.status.mockResolvedValue({ ...statusFixture, summary: { ...statusFixture.summary, brightness: 41 } });
    fireEvent.click(screen.getByRole('button', { name: 'Refresh device' }));
    await waitFor(() => expect(api.status.mock.calls.length).toBeGreaterThan(2));
    // the read within +-2 closes the intent; the field then shows the actual
    await waitFor(() => expect(input().value).toBe('41'));
  });

  it('shows "Waiting for <device>" between accept and close', async () => {
    renderConsole();
    await ready();
    fireEvent.change(screen.getByLabelText('Brightness'), { target: { value: '40' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Apply' })[0]);
    await waitFor(() => expect(api.action).toHaveBeenCalledWith('tablet', 'set-brightness', { level: 40 }));
    expect(await screen.findByText(/^Waiting for .+…$/)).toBeTruthy();
  });

  it('an edit typed during the "didn\'t change" window is not overwritten', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    renderConsole();
    await ready();
    const input = () => screen.getByLabelText('Brightness');
    fireEvent.change(input(), { target: { value: '40' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Apply' })[0]);
    await waitFor(() => expect(api.action).toHaveBeenCalledWith('tablet', 'set-brightness', { level: 40 }));
    await act(async () => { vi.advanceTimersByTime(16000); });
    expect(await screen.findByText(/brightness didn't change/)).toBeTruthy();
    fireEvent.change(input(), { target: { value: '77' } });
    await act(async () => { vi.advanceTimersByTime(1500); });
    expect(input().value).toBe('77');
  });

  it('a status read never overwrites an unsaved brightness edit', async () => {
    renderConsole();
    await ready();
    fireEvent.change(screen.getByLabelText('Brightness'), { target: { value: '33' } });
    const before = api.status.mock.calls.length;
    api.status.mockResolvedValue({ ...statusFixture, summary: { ...statusFixture.summary, brightness: 90 } });
    fireEvent.click(screen.getByRole('button', { name: 'Refresh device' }));
    await waitFor(() => expect(api.status.mock.calls.length).toBeGreaterThan(before));
    await act(async () => { await new Promise(r => setTimeout(r, 20)); });
    expect(screen.getByLabelText('Brightness').value).toBe('33');
  });

  it("volume field starts empty with 'unknown' when not reported, and Set does nothing", async () => {
    renderConsole();
    await ready();
    expect(screen.getByLabelText('Music volume').value).toBe('');
    expect(screen.getByText('unknown')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Set' }));
    expect(api.action).not.toHaveBeenCalledWith('tablet', 'set-volume', expect.anything());
  });

  it('seeds music volume from the device when it reports one', async () => {
    api.status.mockResolvedValue({ ...statusFixture, summary: { ...statusFixture.summary, volume: 35 } });
    renderConsole();
    await ready();
    await waitFor(() => expect(screen.getByLabelText('Music volume').value).toBe('35'));
  });

  it('keeps newer status and settings when superseded reads resolve or fail late', async () => {
    const oldStatus = deferred();
    const oldSettings = deferred();
    api.status
      .mockResolvedValueOnce(statusFixture)
      .mockReturnValueOnce(oldStatus.promise)
      .mockResolvedValue({ ...statusFixture, device: { ...statusFixture.device, name: 'Fresh tablet' } });
    api.settings
      .mockResolvedValueOnce(settingsFixture)
      .mockReturnValueOnce(oldSettings.promise)
      .mockResolvedValue({ settings: [{ key: 'startURL', value: 'https://fixture.test/fresh', type: 'url', editable: true }] });
    renderConsole();
    await ready();
    await openSettings();

    fireEvent.click(screen.getByRole('button', { name: 'Screen on' }));
    await waitFor(() => expect(api.status).toHaveBeenCalledTimes(2));
    const refresh = screen.getByRole('button', { name: 'Refresh device' });
    fireEvent.click(refresh);
    await screen.findByText('Fresh tablet');
    fireEvent.click(refresh);
    await screen.findByDisplayValue('https://fixture.test/fresh');

    await act(async () => {
      oldStatus.reject(new Error('Stale status failed'));
      oldSettings.resolve(settingsFixture);
    });
    expect(screen.queryByText('Stale status failed')).toBeNull();
    expect(screen.getByText('Online')).toBeVisible();
    expect(screen.getByDisplayValue('https://fixture.test/fresh')).toBeVisible();
    expect(api.status.mock.calls[1][1]?.signal.aborted).toBe(true);
    expect(api.settings.mock.calls[1][1]?.signal.aborted).toBe(true);
  });

  it('renders current device status, missing-field fallbacks, screenshot links, and safe quick controls', async () => {
    renderConsole();

    const image = await ready();
    expect(image).toHaveAttribute('src', 'blob:test-shot-1');
    expect(screen.getByText('Online')).toBeTruthy();
    expect(screen.getAllByText(/Not reported/).length).toBeGreaterThan(0);
    expect(screen.getByRole('link', { name: 'Full size' })).toHaveAttribute('href', 'blob:test-shot-1');
    expect(screen.getByRole('link', { name: 'Download' })).toHaveAttribute('download', 'tablet-screenshot.png');

    fireEvent.click(screen.getByRole('button', { name: 'Screen on' }));
    await waitFor(() => expect(api.action).toHaveBeenCalledWith('tablet', 'screen-on', {}));
    await waitFor(() => expect(api.status).toHaveBeenCalledTimes(2));
  });

  it('does not turn absent telemetry into false device state', async () => {
    api.status.mockResolvedValueOnce({
      ...statusFixture,
      summary: { manufacturer: 'Acme', model: 'WallTab' },
      details: {},
    });
    renderConsole();
    await screen.findByText('Acme WallTab');

    expect(screen.getByText('Screen not reported')).toBeTruthy();
    expect(screen.queryByText('On battery')).toBeNull();
    expect(screen.queryByText('Unlocked')).toBeNull();
    expect(screen.queryByText('Screensaver inactive')).toBeNull();
    expect(screen.getAllByText('Not reported').length).toBeGreaterThan(3);
  });

  it('sends typed action payloads and permits independent commands while another action is pending', async () => {
    renderConsole();
    await ready();

    fireEvent.change(screen.getByLabelText('Brightness'), { target: { value: '200' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Apply' })[0]);
    await waitFor(() => expect(api.action).toHaveBeenCalledWith('tablet', 'set-brightness', { level: 200 }));

    fireEvent.change(screen.getByLabelText('Load URL'), { target: { value: 'https://example.test/page' } });
    fireEvent.click(screen.getByRole('button', { name: 'Load' }));
    await waitFor(() => expect(api.action).toHaveBeenCalledWith('tablet', 'load-url', {
      url: 'https://example.test/page',
    }));

    fireEvent.change(screen.getByLabelText('Speak'), { target: { value: 'Hello kitchen' } });
    fireEvent.change(screen.getByLabelText('Locale (optional)'), { target: { value: 'en-US' } });
    fireEvent.click(screen.getByRole('button', { name: 'Speak' }));
    await waitFor(() => expect(api.action).toHaveBeenCalledWith('tablet', 'speak', {
      text: 'Hello kitchen',
      locale: 'en-US',
    }));

    const pending = deferred();
    api.action.mockImplementation((_deviceId, action) => (
      action === 'screen-on' ? pending.promise : Promise.resolve({ ok: true })
    ));
    fireEvent.click(screen.getByRole('button', { name: 'Screen on' }));
    await waitFor(() => expect(api.action).toHaveBeenCalledWith('tablet', 'screen-on', {}));
    fireEvent.click(screen.getByRole('button', { name: 'Screen off' }));
    await waitFor(() => expect(api.action).toHaveBeenCalledWith('tablet', 'screen-off', {}));
    pending.resolve({ ok: true });
    await waitFor(() => expect(api.status).toHaveBeenCalledTimes(6));
  });

  it.each([
    ['Reset WebView', 'Reset WebView?', 'Reset WebView', 'reset-webview'],
    ['Restart app', 'Restart Fully Kiosk?', 'Restart app', 'restart-app'],
    ['Unlock kiosk', 'Unlock kiosk mode?', 'Unlock kiosk', 'kiosk-unlock'],
    ['Maintenance on', 'Enable maintenance mode?', 'Enable maintenance', 'maintenance-enable'],
    ['Reboot device', 'Reboot device?', 'Reboot', 'reboot'],
  ])('requires confirmation before %s', async (button, title, confirm, action) => {
    renderConsole();
    await ready();

    fireEvent.click(screen.getByRole('button', { name: button }));
    expect(await screen.findByText(title)).toBeTruthy();
    expect(api.action).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: confirm }));
    await waitFor(() => expect(api.action).toHaveBeenCalledWith('tablet', action, {}));
    await waitFor(() => expect(api.status).toHaveBeenCalledTimes(2));
  });

  it('shows action failures without discarding the last known device status', async () => {
    api.action.mockRejectedValueOnce(new Error('Device refused the command'));
    renderConsole();
    await ready();

    fireEvent.click(screen.getByRole('button', { name: 'Screen off' }));
    expect(await screen.findByText('Device refused the command')).toBeTruthy();
    expect(screen.getByText('Acme WallTab')).toBeTruthy();
  });

  it('shows all settings, masks credentials, filters rows, and saves boolean, number, and URL drafts', async () => {
    let currentSettings = settingsFixture.settings.map(setting => ({ ...setting }));
    api.settings.mockImplementation(async () => ({ settings: currentSettings }));
    api.updateSetting.mockImplementation(async (_deviceId, key, value) => {
      currentSettings = currentSettings.map(setting => setting.key === key ? { ...setting, value } : setting);
      return { ok: true };
    });
    renderConsole();
    await ready();
    const search = await openSettings();

    expect(screen.getByText('remoteAdminPasswordEnc')).toBeTruthy();
    expect(screen.getByText('••••••')).toBeTruthy();
    expect(screen.getByText('Masked')).toBeTruthy();
    expect(screen.getByText('Read only')).toBeTruthy();

    fireEvent.change(search, { target: { value: 'remoteAdmin' } });
    expect(screen.queryByText('keepScreenOn')).toBeNull();
    expect(screen.getByText('remoteAdminPasswordEnc')).toBeTruthy();
    fireEvent.change(search, { target: { value: '' } });

    const booleanRow = screen.getByText('keepScreenOn').closest('tr');
    fireEvent.click(within(booleanRow).getByRole('switch'));
    fireEvent.click(within(booleanRow).getByRole('button', { name: 'Save keepScreenOn' }));
    await waitFor(() => expect(api.updateSetting).toHaveBeenCalledWith('tablet', 'keepScreenOn', false));
    await waitFor(() => expect(api.settings).toHaveBeenCalledTimes(2));

    const numberRow = screen.getByText('screenBrightness').closest('tr');
    fireEvent.change(within(numberRow).getByRole('textbox'), { target: { value: '144' } });
    const urlRow = screen.getByText('startURL').closest('tr');
    fireEvent.change(within(urlRow).getByRole('textbox'), { target: { value: 'https://example.test/new' } });
    fireEvent.click(within(numberRow).getByRole('button', { name: 'Save screenBrightness' }));
    await waitFor(() => expect(api.updateSetting).toHaveBeenCalledWith('tablet', 'screenBrightness', 144));
    await waitFor(() => expect(api.settings).toHaveBeenCalledTimes(3));
    expect(within(screen.getByText('startURL').closest('tr')).getByRole('textbox')).toHaveValue('https://example.test/new');
    expect(within(screen.getByText('startURL').closest('tr')).getByRole('button', { name: 'Save startURL' })).toBeEnabled();

    fireEvent.click(within(screen.getByText('startURL').closest('tr')).getByRole('button', { name: 'Save startURL' }));
    await waitFor(() => expect(api.updateSetting).toHaveBeenCalledWith(
      'tablet',
      'startURL',
      'https://example.test/new',
    ));
    await waitFor(() => expect(api.settings).toHaveBeenCalledTimes(4));
  });

  it('filters the searchable full information table', async () => {
    renderConsole();
    await ready();
    fireEvent.click(screen.getByText(/Full device information/));
    const search = await screen.findByPlaceholderText('Search device information');

    expect(screen.getByText('serialNumber')).toBeTruthy();
    fireEvent.change(search, { target: { value: 'serial' } });
    expect(screen.getByText('serialNumber')).toBeTruthy();
    expect(screen.queryByText('deviceName')).toBeNull();
  });

  it('replaces and revokes screenshot object URLs, then clears stale imagery on failure', async () => {
    renderConsole();
    expect(await ready()).toHaveAttribute('src', 'blob:test-shot-1');

    api.screenshot.mockResolvedValueOnce(screenshotResult('new'));
    fireEvent.click(screen.getByRole('button', { name: 'Capture' }));
    await waitFor(() => expect(screen.getByAltText('Current screen on Kitchen tablet'))
      .toHaveAttribute('src', 'blob:test-shot-2'));
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:test-shot-1');

    api.screenshot.mockRejectedValueOnce(new Error('Screenshot timed out'));
    fireEvent.click(screen.getByRole('button', { name: 'Capture' }));
    expect(await screen.findByText('Screenshot timed out')).toBeTruthy();
    expect(screen.queryByAltText('Current screen on Kitchen tablet')).toBeNull();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:test-shot-2');
  });

  it('captures the new device while a screenshot for the previous device is still outstanding', async () => {
    const old = deferred();
    api.screenshot.mockImplementationOnce(() => old.promise);
    api.status.mockImplementation(async id => ({
      ...statusFixture, device: { id, name: id === 'office' ? 'Office tablet' : 'Kitchen tablet' },
    }));
    renderConsole(true);
    await waitFor(() => expect(api.screenshot).toHaveBeenCalledTimes(1));
    const signal = api.screenshot.mock.calls[0][1].signal;
    fireEvent.click(screen.getByRole('link', { name: 'Office console' }));
    await waitFor(() => expect(api.screenshot).toHaveBeenCalledWith('office', { signal: expect.anything() }));
    expect(signal.aborted).toBe(true);
    const officeShot = await screen.findByAltText('Current screen on Office tablet');
    const currentUrl = officeShot.src;
    await act(async () => old.resolve(screenshotResult('tablet')));
    expect(officeShot.src).toBe(currentUrl);
    expect(URL.createObjectURL).toHaveBeenCalledTimes(1);
  });

  it('replaces an outstanding screenshot on foreground recovery and ignores its late failure', async () => {
    const old = deferred();
    api.screenshot.mockImplementationOnce(() => old.promise);
    renderConsole();
    await waitFor(() => expect(api.screenshot).toHaveBeenCalledTimes(1));
    const signal = api.screenshot.mock.calls[0][1].signal;
    fireEvent.click(screen.getByRole('switch', { name: 'Every 5s' }));
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    fireEvent(document, new Event('visibilitychange'));
    visibility.mockReturnValue('visible');
    fireEvent(document, new Event('visibilitychange'));
    expect(await ready()).toHaveAttribute('src', 'blob:test-shot-1');
    expect(signal.aborted).toBe(true);
    await act(async () => old.reject(new Error('Expired screenshot')));
    expect(screen.queryByText('Expired screenshot')).toBeNull();
    expect(screen.getByAltText('Current screen on Kitchen tablet')).toHaveAttribute('src', 'blob:test-shot-1');
  });

  it('runs 5-second screenshot refresh without overlap and aborts/cleans up on unmount', async () => {
    const rendered = renderConsole();
    await ready();
    const pending = deferred();
    api.screenshot.mockImplementationOnce(() => pending.promise);
    vi.useFakeTimers();

    fireEvent.click(screen.getByRole('switch', { name: 'Every 5s' }));
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    fireEvent(document, new Event('visibilitychange'));
    await act(async () => { vi.advanceTimersByTime(10_000); });
    expect(api.screenshot).toHaveBeenCalledTimes(1);
    visibility.mockReturnValue('visible');
    fireEvent(document, new Event('visibilitychange'));
    await act(async () => { vi.advanceTimersByTime(5000); });
    expect(api.screenshot).toHaveBeenCalledTimes(2);
    const signal = api.screenshot.mock.calls[1][1].signal;
    await act(async () => { vi.advanceTimersByTime(10_000); });
    expect(api.screenshot).toHaveBeenCalledTimes(2);

    rendered.unmount();
    expect(signal.aborted).toBe(true);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:test-shot-1');
    await act(async () => { vi.advanceTimersByTime(10_000); });
    expect(api.screenshot).toHaveBeenCalledTimes(2);
    pending.resolve(screenshotResult('late'));
    await act(async () => Promise.resolve());
    expect(URL.createObjectURL).toHaveBeenCalledTimes(1);
  });

  it('shows Offline after a failed refresh while preserving the last successful status', async () => {
    renderConsole();
    await ready();
    api.status.mockRejectedValueOnce(new Error('Device timed out'));

    fireEvent.click(screen.getByRole('button', { name: 'Refresh device' }));
    await waitFor(() => expect(api.status).toHaveBeenCalledTimes(2));
    expect(await screen.findByText('Offline')).toBeTruthy();
    expect(screen.getByText('Device timed out')).toBeTruthy();
    expect(screen.getByText('Acme WallTab')).toBeTruthy();
  });
});
