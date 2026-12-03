import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import getLogger from '../../../../../frontend/src/lib/logging/Logger.js';
import { createSettle } from '@shared-contracts/intent/settle.mjs';
import { createSerializer } from '@shared-contracts/intent/serialize.mjs';
import TransportButton from './transport/TransportButton.jsx';
import { createBluetoothClient } from './bluetoothClient.js';

const PAGE_SIZE = 4;
const errorText = (error) => typeof error === 'string' ? error : error?.error || error?.message || null;
const connectedTo = (device, profile) => device?.connected && (device.profiles || []).includes(profile);
const findDevice = (state, address) => state?.devices.find((item) => item.address === address);
const withReason = (text, reason) => reason ? `${text}: ${reason}` : text;
const sameAddress = (target, actual) => actual?.address === target.address;
/** An intent's key: the row plus the device address (rows with no address, power and scan, keep one). */
const intentKey = (row, address) => `${row}:${address || ''}`;
const rowOf = (key) => key.slice(0, key.indexOf(':'));
const sameTarget = (a, b) => a?.address === b?.address && a?.on === b?.on;
const profileReading = (profile) => (target, state) => ({ value: { address: target.address, on: Boolean(connectedTo(findDevice(state, target.address), profile)) } });

/**
 * One intent per row and device address (the settle rule, `shared/contracts/intent/settle.mjs`). A target is
 * `{ on, address?, name? }`; `value(target, state)` reads the row's actual from a status snapshot.
 * The bridge reports no "connecting" state, so a reading that still differs is not a settled
 * answer: only the 15 s window or the bridge's own error (`lastError`) contradicts.
 */
const ROWS = {
  audio: {
    value: profileReading('audio'),
    matches: (target, actual) => sameAddress(target, actual) && actual.on === target.on,
    words: (target, actual, reason) => withReason(`Audio didn't ${target.on ? 'connect to' : 'disconnect from'} ${target.name}`, reason),
    cue: (target) => `${target.on ? 'Connecting' : 'Disconnecting'} audio…`,
  },
  midi: {
    value: profileReading('midi'),
    matches: (target, actual) => sameAddress(target, actual) && actual.on === target.on,
    words: (target, actual, reason) => withReason(`MIDI didn't ${target.on ? 'connect to' : 'disconnect from'} ${target.name}`, reason),
    cue: (target) => `${target.on ? 'Connecting' : 'Disconnecting'} MIDI…`,
  },
  power: {
    value: (target, state) => ({ value: { on: Boolean(state.adapter.enabled) } }),
    matches: (target, actual) => actual?.on === target.on,
    words: (target, actual, reason) => withReason(`Bluetooth didn't turn ${target.on ? 'on' : 'off'}`, reason),
    cue: (target) => `Turning Bluetooth ${target.on ? 'on' : 'off'}…`,
  },
  scan: {
    value: (target, state) => ({ value: { on: Boolean(state.adapter.discovering) } }),
    matches: (target, actual) => actual?.on === target.on,
    words: (target, actual, reason) => withReason(`The scan didn't ${target.on ? 'start' : 'stop'}`, reason),
    cue: (target) => target.on ? 'Starting scan…' : 'Stopping scan…',
  },
  bond: {
    value: (target, state) => {
      const device = findDevice(state, target.address);
      const on = device?.bond === 'bonded' ? true : !device || device.bond === 'none' ? false : null;
      return { value: { address: target.address, on }, busy: device?.bond === 'bonding' };
    },
    matches: (target, actual) => sameAddress(target, actual) && actual.on === target.on,
    words: (target, actual, reason) => withReason(target.on ? `${target.name} didn't pair` : `${target.name} wasn't forgotten`, reason),
    cue: (target) => target.on ? 'Pairing…' : 'Forgetting…',
  },
  // A pairing reply (accept or reject) is done once the request is gone or the device bonded.
  pairing: {
    value: (target, state) => ({ value: { address: target.address, on: !state.pairing || findDevice(state, target.address)?.bond === 'bonded' } }),
    matches: (target, actual) => sameAddress(target, actual) && actual.on === true,
    words: (target, actual, reason) => withReason(`Pairing with ${target.name} didn't finish`, reason),
    cue: () => 'Waiting for the device…',
  },
};

function DeviceList({ title, devices, selected, onSelect }) {
  const [page, setPage] = useState(0);
  const lastPage = Math.max(0, Math.ceil(devices.length / PAGE_SIZE) - 1);
  const visiblePage = Math.min(page, lastPage);
  return <div className="piano-bluetooth__list" role="group" aria-label={title}>
    <strong>{title} ({devices.length})</strong>
    {devices.length === 0 && <p className="piano-settings__note">None found</p>}
    <div className="piano-bluetooth__devices">
      {devices.slice(visiblePage * PAGE_SIZE, (visiblePage + 1) * PAGE_SIZE).map((device) => <button type="button" key={device.address}
        className={`piano-bluetooth__device${device.address === selected ? ' is-selected' : ''}`}
        aria-pressed={device.address === selected} onClick={() => onSelect(device.address)}>
        <strong>{device.name || 'Unnamed device'}</strong><small>{device.address}</small>
        <span>{device.bond === 'bonding' ? 'Pairing…' : device.connected ? `Connected${device.profiles?.length ? `: ${device.profiles.join(', ')}` : ''}` : device.bond === 'bonded' ? 'Paired · not connected' : 'Not paired'}</span>
      </button>)}
    </div>
    {lastPage > 0 && <div className="piano-bluetooth__pages">
      <TransportButton label="Previous" ariaLabel={`Previous ${title.toLowerCase()}`} disabled={visiblePage === 0} onPress={() => setPage(visiblePage - 1)} />
      <span>{visiblePage + 1} / {lastPage + 1}</span>
      <TransportButton label="Next" ariaLabel={`Next ${title.toLowerCase()}`} disabled={visiblePage === lastPage} onPress={() => setPage(visiblePage + 1)} />
    </div>}
  </div>;
}

/** Owns polling/discovery for this view; leaving always stays inside the kiosk. */
export default function BluetoothPanel({ onBack }) {
  const client = useMemo(() => createBluetoothClient(), []);
  const logger = useMemo(() => getLogger().child({ component: 'piano-bluetooth' }), []);
  const [state, setState] = useState(null);
  const [fresh, setFresh] = useState(false);
  const [error, setError] = useState(null);
  const [readError, setReadError] = useState(null);
  const panel = useRef(null);
  const [message, setMessage] = useState('Reading Bluetooth status…');
  const [selected, setSelected] = useState(null);
  const [forget, setForget] = useState(null);
  const [pin, setPin] = useState('');
  const [now, setNow] = useState(Date.now());
  const [, setRevision] = useState(0);
  const session = useRef(null);
  const intents = useRef(null);
  if (!intents.current) intents.current = {}; // intentKey(row, address) -> settle, made on first press
  // One serializer for the bridge (newest-wins sends, `serialize.mjs`): one command in flight;
  // each intent key is a control with one waiting slot, so a press replaces only its own row's
  // waiting press, rows wait in tap order, and a press that waited over 5 s is dropped.
  const sender = useRef(null);
  const loggedContradiction = useRef({});
  // A bridge error is pinned on the most recently accepted command's row only when it is new
  // since that accept: the bridge does not clear lastError on every accept (stop scan, unpair,
  // an audio disconnect of a device already gone keep the old one).
  const lastAccepted = useRef(null); // { key, errorAtAccept }
  const scanRequested = useRef(false);
  const latestState = useRef(null);

  /** Logs each contradiction once, whether a reading, the window or a refusal caused it. */
  const audit = useCallback(() => {
    for (const [key, settle] of Object.entries(intents.current)) {
      const view = settle.view();
      if (view.phase !== 'contradicted' || loggedContradiction.current[key] === view.token) continue;
      loggedContradiction.current[key] = view.token;
      logger.warn('piano.bluetooth.intent-contradicted', { row: rowOf(key), address: view.target?.address, target: view.target?.on ? 'on' : 'off', reason: view.reason || null });
    }
  }, [logger]);

  useEffect(() => {
    const controller = new AbortController();
    session.current = controller;
    let timer;
    let signature;
    logger.info('piano.bluetooth.open', {});
    panel.current?.querySelector('[data-autofocus]')?.focus();
    const poll = async () => {
      // A reading is stamped at its request's start: one begun before an accept can't settle it.
      const startedAt = Date.now();
      try {
        const next = await client.state({ signal: controller.signal });
        if (controller.signal.aborted) return;
        latestState.current = next;
        setState(next); setFresh(true); setMessage('');
        setReadError(null);
        const status = JSON.stringify({ enabled: next.adapter.enabled, discovering: next.adapter.discovering, devices: next.devices.map(({ address, bond, connected, profiles }) => ({ address, bond, connected, profiles })), pairing: next.pairing?.variant });
        if (status !== signature) { logger.info('piano.bluetooth.state', { enabled: next.adapter.enabled, discovering: next.adapter.discovering, devices: next.devices.length, pairing: next.pairing?.variant || null }); signature = status; }
        const reason = errorText(next.lastError);
        for (const [key, settle] of Object.entries(intents.current)) {
          const view = settle.view();
          if (view.phase !== 'pending') continue;
          const row = rowOf(key);
          const { value, busy } = ROWS[row].value(view.target, next);
          const accepted = lastAccepted.current;
          const error = accepted?.key === key && reason && reason !== accepted.errorAtAccept ? reason : null;
          if (settle.reading({ value, startedAt, busy, error }) === 'closed') {
            logger.info('piano.bluetooth.intent-closed', { row, address: view.target.address, target: view.target.on ? 'on' : 'off' });
          }
        }
      } catch (failure) {
        if (controller.signal.aborted) return;
        setFresh(false); setReadError(failure.message || 'Couldn’t read Bluetooth status.');
        logger.warn('piano.bluetooth.read-failed', { code: failure.code || 'request_failed' });
      } finally {
        if (!controller.signal.aborted) {
          // The window runs out between readings too; re-render each poll so it shows.
          audit(); setNow(Date.now());
          timer = setTimeout(poll, 1000);
        }
      }
    };
    poll();
    return () => {
      controller.abort(); clearTimeout(timer);
      session.current = null;
      logger.info('piano.bluetooth.close', {});
      // Stop even if a scan command was accepted but the next state read has not arrived.
      if (scanRequested.current || latestState.current?.adapter.discovering) {
        client.command('scan/stop').catch((failure) => logger.warn('piano.bluetooth.cleanup-failed', { code: failure.code || 'request_failed' }));
      }
    };
  }, [audit, client, logger]);

  const pairing = state?.pairing;
  useEffect(() => { setPin(''); }, [pairing?.address, pairing?.variant, pairing?.expiresAtMs]);
  /**
   * One press = one intent on its row, sent once. A press whose target equals the row's open
   * intent is a no-op (nothing re-sent); a different target sends and supersedes it.
   */
  const command = useCallback(async (row, target, action, body = {}) => {
    const controller = session.current;
    if (!controller || controller.signal.aborted) return;
    const key = intentKey(row, target.address);
    const settle = (intents.current[key] ||= createSettle());
    const open = settle.view();
    if (open.phase === 'pending' && sameTarget(open.target, target)) {
      logger.debug('piano.bluetooth.press-repeat', { row, action });
      return;
    }
    const { matches, words } = ROWS[row];
    const token = settle.open(target, { matches, words, contradictAfterMs: Infinity });
    setError(null); setRevision((value) => value + 1);
    logger.info('piano.bluetooth.intent-opened', { row, target: action, address: body.address, profile: body.profile });
    if (action === 'scan') scanRequested.current = true;
    if (!sender.current) sender.current = createSerializer({ logger });
    // PINs never enter logs or intent state: the log meta names only the key, row and action.
    const result = await sender.current.send(() => {
      if (controller.signal.aborted) throw new DOMException('Aborted', 'AbortError');
      return client.command(action, body, { signal: controller.signal });
    }, { key, row, action });
    try {
      if (controller.signal.aborted || result.outcome === 'superseded') return;
      if (result.outcome === 'sent') {
        if (action === 'scan/stop') scanRequested.current = false;
        settle.accepted(token, Date.now());
        lastAccepted.current = { key, errorAtAccept: errorText(latestState.current?.lastError) };
        logger.info('piano.bluetooth.accepted', { row, action });
        return;
      }
      const failure = result.outcome === 'dropped' ? { message: result.words, code: 'too_slow' } : result.error || {};
      const reason = failure.message || 'Bluetooth action failed.';
      // A failure for an intent a newer press (or a reading) already replaced is stale: settle
      // ignores it, and the panel's error line must not show it over the newer intent.
      if (settle.view().token !== token) {
        logger.warn('piano.bluetooth.command-failed', { row, action, code: failure.code || 'request_failed', stale: true });
        return;
      }
      settle.rejected(token, reason);
      setError(reason);
      logger.warn('piano.bluetooth.command-failed', { row, action, code: failure.code || 'request_failed' });
      audit();
    } finally {
      // The PIN field clears after each send.
      if (!controller.signal.aborted) { setPin(''); setRevision((value) => value + 1); }
    }
  }, [audit, client, logger]);

  const adapter = state?.adapter;
  const capabilities = state?.capabilities || {};
  const enabled = fresh && adapter?.supported && adapter.enabled;
  const disabled = !enabled;
  const devices = state?.devices || [];
  const current = devices.find((device) => device.address === selected) || devices[0];
  const expired = pairing?.expiresAtMs > 0 && now >= pairing.expiresAtMs;
  const variant = pairing?.variant;
  const confirmation = variant === 'confirm' || variant === 'consent';
  const pairingError = errorText(pairing?.error);

  const views = Object.fromEntries(Object.entries(intents.current).map(([key, settle]) => [key, settle.view()]));
  /** The row's open target, when it is about this device (or the adapter, for address-less rows). */
  const pendingFor = (row, address) => {
    const view = views[intentKey(row, address)];
    return view?.phase === 'pending' ? view.target : null;
  };
  const contradiction = Object.values(views).find((view) => view.phase === 'contradicted')?.words;
  const pendingCue = Object.entries(views).find(([, view]) => view.phase === 'pending');
  const displayedError = contradiction || readError || error || errorText(state?.lastError) || pairingError;
  const named = (device) => device.name || device.address;

  // A press's target comes from what the control shows: the open intent's target (a repeat, so a
  // no-op) or the opposite of the actual.
  const powerTarget = pendingFor('power');
  const nextPower = powerTarget ? powerTarget.on : !adapter?.enabled;
  const scanTarget = pendingFor('scan');
  const nextScan = scanTarget ? scanTarget.on : !adapter?.discovering;

  return <section ref={panel} className="piano-bluetooth" aria-label="Bluetooth devices">
    <div className="piano-bluetooth__toolbar">
      <TransportButton icon="back" label="Back to maintenance" onPress={onBack} data-autofocus />
      <strong>{!adapter ? 'Bluetooth status unavailable' : !adapter.supported ? 'Bluetooth unavailable' : adapter.enabled ? 'Bluetooth on' : 'Bluetooth off'}</strong>
      {adapter?.name && <span className="piano-settings__note">{adapter.name}</span>}
      <TransportButton label={powerTarget ? ROWS.power.cue(powerTarget) : nextPower ? 'Turn Bluetooth on' : 'Turn Bluetooth off'} disabled={!fresh || !adapter?.supported}
        onPress={() => command('power', { on: nextPower }, 'power', { enabled: nextPower })} />
      <TransportButton label={scanTarget ? ROWS.scan.cue(scanTarget) : nextScan ? 'Scan for devices' : 'Stop scan'} disabled={disabled || (nextScan && !capabilities.scan)}
        onPress={() => command('scan', { on: nextScan }, nextScan ? 'scan' : 'scan/stop', nextScan ? { durationMs: 12000 } : {})} />
    </div>
    <div className="piano-bluetooth__messages">
      {displayedError ? <p role="alert" className="piano-bluetooth__error">{displayedError}</p> : <p role="status">{adapter?.discovering ? 'Scanning…' : message || (pendingCue ? ROWS[rowOf(pendingCue[0])].cue(pendingCue[1].target) : 'Choose a device. Put nearby devices in pairing mode to find them.')}</p>}
    </div>
    <div className="piano-bluetooth__body">
      <DeviceList title="Paired devices" devices={devices.filter((device) => device.bond === 'bonded')} selected={current?.address} onSelect={(address) => { setSelected(address); setForget(null); }} />
      <DeviceList title="Nearby devices" devices={devices.filter((device) => device.bond !== 'bonded')} selected={current?.address} onSelect={(address) => { setSelected(address); setForget(null); }} />
      <div className="piano-bluetooth__detail">
        {current ? <>
          <strong>{current.name || 'Unnamed device'}</strong><small>{current.address} · {current.type || 'Bluetooth'}</small>
          <p>{current.bond === 'bonding' ? 'Pairing…' : current.bond === 'bonded' ? 'Paired' : 'Not paired'} · {current.connected ? 'Device connected' : <span>Not connected</span>}</p>
          <div className="piano-bluetooth__roles">{['audio', 'midi'].map((profile) => {
            const target = pendingFor(profile, current.address);
            // While its intent is open the button shows the target, and pressing it again is a no-op.
            const on = target ? target.on : Boolean(connectedTo(current, profile));
            // BLE MIDI can connect without a bond; A2DP audio requires pairing.
            const needsBond = profile === 'audio' && current.bond !== 'bonded';
            const label = target ? ROWS[profile].cue(target) : `${on ? 'Disconnect' : 'Connect'} ${profile === 'midi' ? 'MIDI' : 'audio'}`;
            const next = target ? target.on : !on;
            return <TransportButton key={profile} label={label} disabled={disabled || !capabilities[profile] || needsBond}
              onPress={() => command(profile, { address: current.address, name: named(current), on: next }, next ? 'connect' : 'disconnect', { address: current.address, profile })} />;
          })}</div>
          {current.bond !== 'bonded' ? <TransportButton label={current.bond === 'bonding' || pendingFor('bond', current.address)?.on ? 'Pairing…' : 'Pair'} disabled={disabled || !capabilities.pair || current.bond === 'bonding'}
            onPress={() => command('bond', { address: current.address, name: named(current), on: true }, 'pair', { address: current.address })} /> : <>
            {forget === current.address ? <div className="piano-bluetooth__forget" role="group" aria-label="Confirm forget device">
              <p>Forget {current.name || current.address}? Pair it again before reconnecting.</p>
              <TransportButton emphasis="danger" label="Confirm forget" disabled={disabled || !capabilities.unpair} onPress={() => { setForget(null); command('bond', { address: current.address, name: named(current), on: false }, 'unpair', { address: current.address }); }} />
              <TransportButton label="Cancel" onPress={() => setForget(null)} />
            </div> : <TransportButton emphasis="danger" label={pendingFor('bond', current.address)?.on === false ? 'Forgetting…' : 'Forget'} disabled={disabled || !capabilities.unpair} onPress={() => setForget(current.address)} />}
          </>}
          {!capabilities.audio && <p className="piano-settings__note">Audio controls unavailable on this tablet.</p>}
          {!capabilities.midi && <p className="piano-settings__note">MIDI controls unavailable on this tablet.</p>}
        </> : <p>Select a paired or nearby device.</p>}
        {pairing && <div className="piano-bluetooth__pairing" role="group" aria-label="Pairing request">
          <strong>Pairing: {pairing.name || pairing.address}</strong>
          {expired ? <p>Pairing request expired. Start pairing again.</p> : <>
            {variant === 'pin' ? <>
              <label>Pairing PIN<input aria-label="Pairing PIN" data-soft-keyboard="allow" type="password" value={pin} maxLength={16} autoComplete="off" onChange={(event) => setPin(event.target.value)} /></label>
              <TransportButton label="Send PIN" disabled={disabled || !capabilities.pin || !pin.length} onPress={() => command('pairing', { address: pairing.address, name: pairing.name || pairing.address, on: true }, 'pairing', { address: pairing.address, accept: true, pin })} />
              {!capabilities.pin && <p>This tablet cannot submit a pairing PIN.</p>}
            </> : confirmation || variant === 'display' ? <>
              {pairing.passkey != null && <output className="piano-bluetooth__passkey">{String(pairing.passkey).padStart(6, '0')}</output>}
              {variant === 'display' ? <p>Enter this code on {pairing.name || 'the device'}.</p> : <>
                <p>{variant === 'confirm' ? 'Do the codes match on both devices?' : 'Allow this device to pair?'}</p>
                {capabilities.confirmationMode === 'system-dialog' ? <p>Approve pairing in Android’s pairing request. If it closes, cancel and pair again.</p> : <>
                  {!capabilities.confirm && <p className="piano-bluetooth__error">This tablet cannot confirm pairing through Android. Confirmation capability is unavailable.</p>}
                  <TransportButton label="Confirm pairing" disabled={disabled || !capabilities.confirm} onPress={() => command('pairing', { address: pairing.address, name: pairing.name || pairing.address, on: true }, 'pairing', { address: pairing.address, accept: true })} />
                </>}
              </>}
            </> : <p>Pairing… Waiting for the device.</p>}
            <TransportButton label="Reject pairing" disabled={!fresh} onPress={() => command('pairing', { address: pairing.address, name: pairing.name || pairing.address, on: false }, 'pairing', { address: pairing.address, accept: false })} />
          </>}
        </div>}
      </div>
    </div>
  </section>;
}
