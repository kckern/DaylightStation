#!/usr/bin/env node
// pkctl.mjs — Portal Keys control CLI (HTTP control plane on :8771).
//
// The APK serves REST on the same NanoHTTPD socket as its WebSocket, bound on all
// interfaces, so this works over the LAN with no ADB. Mirrors pbctl.mjs.
// Target: PK_HOST=<host>:8771, or PK_DEVICE=<device id> to read the Portal's
// address from the household device registry (tools/cli/_deviceHost.mjs). No default.
//
//   node pkctl.mjs status                 # serviceBound + keysSeen + display + config
//   node pkctl.mjs log                    # recent key/screen/config events
//   node pkctl.mjs config                 # effective config (password redacted)
//   node pkctl.mjs config set <k> <v>     # patch ONE key
//   node pkctl.mjs fkbpw                  # push the Portal FKB password from private auth
//   node pkctl.mjs lockdown-token <token> # provision the server-only shutdown token
//   node pkctl.mjs watch                  # stream key events over the WebSocket
//   node pkctl.mjs transfer-owner         # hand device ownership to DaylightStation Android
//   node pkctl.mjs resume-policy          # re-arm kiosk policy after a failed transfer
//
// `status` leads with serviceBound because the dominant failure mode is the Android
// accessibility grant being dropped — the app CANNOT re-grant itself. See README.

import { execFileSync } from 'node:child_process';
import yaml from 'js-yaml';
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { resolveDeviceHostOrExit } from '../../tools/cli/_deviceHost.mjs';

const HOST = await resolveDeviceHostOrExit({ hostVar: 'PK_HOST', deviceVar: 'PK_DEVICE', port: 8771 });
const BASE = `http://${HOST}`;
const DEVICE = HOST.split(':')[0];
const SHELL_BASE = `http://${DEVICE}:8772`;
const OPS_BASE = `http://${DEVICE}:8773`;
const TOKEN_CACHE = process.env.PK_TOKEN_FILE || join(homedir(), '.config', 'daylight', 'portal-keys-token');
const LEGACY_TOKEN_CACHE = '/tmp/portal_keys_admin_token';
// The only component the device accepts for `transfer-owner` (OwnerTransfer.java).
const OWNER_TRANSFER_TARGET = 'net.kckern.daylight.portal/net.kckern.daylight.cap.lockdown.shell.DaylightAdminReceiver';


// Keyboard identities are hardware facts, so they live in the household device
// registry rather than here. `bt` accepts an alias from that file or a literal MAC.
function dataDir() {
  if (process.env.DAYLIGHT_DATA_PATH) return process.env.DAYLIGHT_DATA_PATH;
  const base = process.env.DAYLIGHT_BASE_PATH || envFileValue('DAYLIGHT_BASE_PATH');
  if (!base) throw new Error('set DAYLIGHT_BASE_PATH or DAYLIGHT_DATA_PATH to locate devices.yml');
  return join(base, 'data');
}

function envFileValue(key) {
  const dotenv = join(process.cwd(), '.env');
  const repoEnv = join(dirname(new URL(import.meta.url).pathname), '..', '..', '.env');
  for (const path of [dotenv, repoEnv]) {
    if (!existsSync(path)) continue;
    const line = readFileSync(path, 'utf8').split('\n').find((l) => l.startsWith(key + '='));
    if (line) return line.slice(key.length + 1).trim();
  }
  return null;
}

function keyboards() {
  const path = join(dataDir(), 'household', 'hardware', 'devices.yml');
  if (!existsSync(path)) throw new Error(`device registry not found: ${path}`);
  const registry = yaml.load(readFileSync(path, 'utf8'));
  const list = registry?.devices?.portal?.bluetooth_input?.keyboards;
  if (!Array.isArray(list) || !list.length) {
    throw new Error('no devices.portal.bluetooth_input.keyboards in the registry — see __docs/configuration/portal-keys-bluetooth.example.yml');
  }
  return list;
}

/** An explicit MAC wins; otherwise resolve an alias, defaulting to the first entry. */
function resolveKeyboard(token) {
  if (token && /^([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$/.test(token)) return { alias: '(literal)', mac: token.toUpperCase() };
  const list = keyboards();
  if (!token) return list[0];
  const hit = list.find((k) => k.alias === token);
  if (!hit) throw new Error(`no keyboard alias "${token}"; known: ${list.map((k) => k.alias).join(', ')}`);
  return hit;
}

async function req(path) {
  const mutatesConfig = path.startsWith('/config?')
    && new URLSearchParams(path.split('?')[1]).has('key');
  const res = await fetch(BASE + path, {
    ...(mutatesConfig ? { headers: { 'X-Portal-Token': adminToken() } } : {}),
    signal: AbortSignal.timeout(15000),
  });
  const text = await res.text();
  try { return JSON.parse(text); } catch { return text; }
}

async function reqAt(base, path, init) {
  const token = adminToken();
  const res = await fetch(base + path, {
    ...init,
    headers: { ...init?.headers, 'X-Portal-Token': token },
    signal: AbortSignal.timeout(30000),
  });
  const body = await res.text();
  try { return JSON.parse(body); } catch { return body; }
}

function adminToken() {
  if (process.env.PK_TOKEN) return process.env.PK_TOKEN.trim();
  if (existsSync(TOKEN_CACHE)) {
    const value = readFileSync(TOKEN_CACHE, 'utf8').trim();
    if (value) return value;
  }
  if (existsSync(LEGACY_TOKEN_CACHE)) {
    const value = readFileSync(LEGACY_TOKEN_CACHE, 'utf8').trim();
    if (/^[A-Za-z0-9_-]{43}$/.test(value)) return value;
  }
  throw new Error(`admin token missing; run: node _extensions/portal-keys/pkctl.mjs bootstrap-token <adb-serial>`);
}

function pretty(o) { console.log(typeof o === 'string' ? o : JSON.stringify(o, null, 2)); }

/** Config keys the device understands (mirrors Config.java). */
const Config = { SCREEN_TOGGLE: 'screenToggleEnabled' };

/** FKB REST lives on the same box as the control plane, port 2323. */
function fkbHost() {
  return `${HOST.split(':')[0]}:2323`;
}

/**
 * The wake locks that stop a sleeping Portal from dropping off the network.
 *
 * `preventSleepWhileScreenOff` + `setWifiWakelock` are the load-bearing pair — without
 * them the display going dark also takes FKB REST, pkctl and ADB-over-WiFi with it, and
 * only a physical button press brings the panel back.
 */
// NOT `setCpuWakelock` — that key does not exist in FKB. `keepawake` was setting it and
// FKB reported "Saved and applied" anyway (echoing the raw key name instead of a friendly
// label, which is the tell). listSettings has no such field. preventSleepWhileScreenOff is
// the real CPU-side control.
const REQUIRED_WAKE_SETTINGS = [
  'setWifiWakelock',
  'preventSleepWhileScreenOff',
];

async function preflight() {
  const lines = [];
  let pw;
  try {
    pw = fkbPassword();
  } catch (e) {
    return { ok: false, lines: ['✗ could not read FKB password: ' + e.message] };
  }

  const u = new URL(`http://${fkbHost()}/`);
  u.searchParams.set('cmd', 'listSettings');
  u.searchParams.set('type', 'json'); // MANDATORY — without it FKB serves its login page
  u.searchParams.set('password', pw);

  let settings;
  try {
    const res = await fetch(u, { signal: AbortSignal.timeout(10000) });
    settings = await res.json();
  } catch (e) {
    return { ok: false, lines: ['✗ FKB unreachable at ' + fkbHost() + ': ' + e.message] };
  }

  let ok = true;
  for (const key of REQUIRED_WAKE_SETTINGS) {
    const on = settings[key] === true || settings[key] === 'true';
    lines.push(`${on ? '✓' : '✗'} ${key.padEnd(28)} ${JSON.stringify(settings[key])}`);
    if (!on) ok = false;
  }
  return { ok, lines };
}

/** Portal credentials must never come from the unrelated piano tablet's cache. */
function fkbPassword() {
  if (process.env.FKB_PW) return process.env.FKB_PW.trim();
  const path = join(dataDir(), 'household', 'auth', 'fullykiosk.yml');
  const value = yaml.load(readFileSync(path, 'utf8'))?.password;
  if (typeof value !== 'string' || !value.trim()) throw new Error('Portal Fully password missing from private auth');
  return value.trim();
}

const commands = {
  async 'bootstrap-token'([serial]) {
    if (!serial) { console.error('usage: bootstrap-token <adb-serial>'); process.exit(1); }
    const token = execFileSync('adb', ['-s', serial, 'shell', 'run-as',
      'net.kckern.portalkeys', 'cat', 'files/admin.token'], { encoding: 'utf8' }).trim();
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) {
      throw new Error('device returned no valid admin token; start PortalBridgeService and confirm run-as access');
    }
    mkdirSync(dirname(TOKEN_CACHE), { recursive: true });
    writeFileSync(TOKEN_CACHE, token + '\n', { mode: 0o600 });
    console.log(`✓ admin token captured securely in ${TOKEN_CACHE}`);
  },
  async shell() { pretty(await reqAt(SHELL_BASE, '/status')); },
  /**
   * Read or write an Android settings row through the ops payload (the APK
   * holds WRITE_SECURE_SETTINGS, so this is the ADB-free way in).
   *   setting get [secure|system|global] <key>
   *   setting set [secure|system|global] <key> <value>
   */
  async setting([sub, ...rest]) {
    const ns = ['secure', 'system', 'global'].includes(rest[0]) ? rest.shift() : 'secure';
    const [key, ...value] = rest;
    if (sub === 'get' && key) {
      pretty(await reqAt(OPS_BASE, `/getsetting?ns=${ns}&key=${encodeURIComponent(key)}`));
      return;
    }
    if (sub === 'set' && key && value.length) {
      pretty(await reqAt(OPS_BASE, `/setsetting?ns=${ns}&key=${encodeURIComponent(key)}&value=${encodeURIComponent(value.join(' '))}`, { method: 'POST' }));
      return;
    }
    console.error('usage: setting get [ns] <key> | setting set [ns] <key> <value>');
    process.exit(1);
  },
  /**
   * The volume-key beep. Facebook's KeyEventAccessibilityService gets its own
   * copy of every volume key (accessibility services are not a chain) and its
   * Control Center answers with a loud tone. Removing it from the enabled
   * list is the fix, and a reboot or vendor update can put it back — this
   * shows the list and, with `fix`, removes every non-portalkeys service
   * that mentions KeyEvent while leaving the Portal's own list intact.
   *   beep            show the enabled accessibility services
   *   beep fix        remove the beeping service, keep everything else
   */
  async beep([sub]) {
    const ours = 'net.kckern.portalkeys/net.kckern.portalkeys.PortalKeysService';
    const res = await reqAt(OPS_BASE, '/getsetting?ns=secure&key=enabled_accessibility_services');
    const current = String(res?.value ?? '').split(':').filter(Boolean);
    const beeping = current.filter((c) => /KeyEvent/i.test(c) && !c.startsWith('net.kckern.portalkeys'));
    console.log('enabled_accessibility_services:');
    for (const c of current) console.log(`  ${beeping.includes(c) ? '✗ BEEPS ' : c.startsWith('net.kckern') ? '✓ ours  ' : '  keep  '}${c}`);
    if (!current.some((c) => c === ours || c.startsWith('net.kckern.portalkeys/'))) {
      console.log('! portal-keys is NOT in the list — run `enable-a11y`');
    }
    if (sub !== 'fix') {
      console.log(beeping.length ? '\nRun `beep fix` to remove the beeping service.' : '\nNo beeping service enabled.');
      return;
    }
    if (!beeping.length) { console.log('nothing to remove'); return; }
    const next = current.filter((c) => !beeping.includes(c)).join(':');
    pretty(await reqAt(OPS_BASE, `/setsetting?ns=secure&key=enabled_accessibility_services&value=${encodeURIComponent(next)}`, { method: 'POST' }));
    console.log(`removed: ${beeping.join(', ')}`);
  },
  async input() { pretty(await reqAt(OPS_BASE, '/input')); },
  async hid([sub, vid, pid]) {
    if (!sub || sub === 'status') { pretty(await reqAt(OPS_BASE, '/usb-hid')); return; }
    if (sub === 'retry') { pretty(await reqAt(OPS_BASE, '/usb-hid/retry', { method: 'POST' })); return; }
    if (sub === 'allow' && vid && pid) {
      pretty(await reqAt(OPS_BASE, `/usb-hid/config?vid=${encodeURIComponent(vid)}&pid=${encodeURIComponent(pid)}`, { method: 'POST' }));
      return;
    }
    console.error('usage: hid [status|retry|allow <vid> <pid>]');
    process.exit(1);
  },
  async bt([sub, address, ms]) {
    if (!sub || sub === 'status') { pretty(await reqAt(OPS_BASE, '/bluetooth')); return; }
    if (sub === 'scan-direct') {
      const duration = Number(address) || 15000;
      pretty(await reqAt(OPS_BASE, `/bluetooth/scan-direct?ms=${duration}`, { method: 'POST' }));
      return;
    }
    if (sub === 'scan') {
      const duration = Number(address) || 15000;
      pretty(await reqAt(OPS_BASE, `/bluetooth/scan?ms=${duration}`, { method: 'POST' }));
      return;
    }
    if (sub === 'bond' && address) {
      const transport = ms || 'le';
      const mac = resolveKeyboard(address).mac;
      pretty(await reqAt(OPS_BASE, `/bluetooth/bond?address=${encodeURIComponent(mac)}&transport=${encodeURIComponent(transport)}`, { method: 'POST' }));
      return;
    }
    if ((sub === 'gatt' || sub === 'gatt-direct' || sub === 'connect-hid') && address) {
      const mac = resolveKeyboard(address).mac;
      pretty(await reqAt(OPS_BASE, `/bluetooth/${sub}?address=${encodeURIComponent(mac)}`, { method: 'POST' }));
      return;
    }
    if (sub === 'diag') { pretty(await reqAt(OPS_BASE, '/bluetooth/diag')); return; }
    if (sub === 'keyboards') {
      for (const k of keyboards()) console.log(`${(k.alias || '?').padEnd(10)} ${k.mac}  ${k.name || ''}`);
      return;
    }
    if (sub === 'pair') {
      // The whole one-time setup: bind GattService, connect, then bond over LE.
      // After this Android's HID host owns the link — see README "Bluetooth".
      const kb = resolveKeyboard(address);
      console.log(`pairing ${kb.alias} ${kb.mac} ${kb.name ? '(' + kb.name + ')' : ''}`);
      console.log('1/2 binding GattService and connecting…');
      pretty(await reqAt(OPS_BASE, `/bluetooth/gatt-direct?address=${encodeURIComponent(kb.mac)}`, { method: 'POST' }));
      console.log('2/2 bonding over LE…');
      pretty(await reqAt(OPS_BASE, `/bluetooth/bond?address=${encodeURIComponent(kb.mac)}&transport=le`, { method: 'POST' }));
      console.log('\nVerify with: adb shell dumpsys input | grep -i keyboard');
      return;
    }
    if (sub === 'gatt-disconnect') {
      pretty(await reqAt(OPS_BASE, '/bluetooth/gatt-disconnect', { method: 'POST' }));
      return;
    }
    console.error('usage: bt [status|diag|keyboards|pair [alias]|scan-direct [ms]|scan [ms]|bond <alias|mac> [le|bredr|auto]|gatt-direct <alias|mac>|gatt-disconnect|connect-hid <alias|mac>]');
    process.exit(1);
  },
  async exec(parts) {
    if (!parts.length) { console.error('usage: exec <command…>'); process.exit(1); }
    pretty(await reqAt(OPS_BASE, '/exec', { method: 'POST', body: parts.join(' ') }));
  },
  async payload([url, sha256]) {
    if (!url) { pretty(await reqAt(SHELL_BASE, '/payload')); return; }
    if (!sha256) { console.error('usage: payload <jar-url> <sha256>'); process.exit(1); }
    pretty(await reqAt(SHELL_BASE, `/payload?url=${encodeURIComponent(url)}&sha256=${encodeURIComponent(sha256)}`, { method: 'POST' }));
  },
  async rollback() { pretty(await reqAt(SHELL_BASE, '/payload/rollback', { method: 'POST' })); },
  async 'kiosk-home'() { pretty(await reqAt(OPS_BASE, '/kiosk-home')); },
  async 'kiosk-verify'() {
    const h = await reqAt(OPS_BASE, '/kiosk-home');
    const e = h.enforcement || {};
    const checks = {
      actualHomeIsFully: h.home === 'de.ozerov.fully/.LauncherReplacement',
      persistentHomePolicy: h.permanentHomeProtected === true,
      deviceOwner: e.deviceOwner === true,
      statusBarDisabled: e.statusBarDisabled === true,
      portalSystemUiHidden: e.shellUiHidden === true,
      portalControlCenterHidden: e.controlCenterHidden === true,
      lockTaskLocked: e.lockTaskLocked === true && e.lockTaskMode === 1,
      onlyFullyAllowed: Array.isArray(e.allowedPackages) && e.allowedPackages.length === 1
        && e.allowedPackages[0] === 'de.ozerov.fully',
      homeRecentsNotificationsAndGlobalActionsDisabled: e.lockTaskFeatures === 0,
      fullyKioskLocked: h.fully?.secure === true,
      checkingNow: Number.isFinite(h.checkedAt) && Date.now() - h.checkedAt < 5000,
      notificationsReady: h.ready === true,
      kioskProtected: h.kioskProtected === true,
    };
    const ok = Object.values(checks).every(Boolean);
    pretty({ ok, checks });
    if (!ok) process.exitCode = 1;
  },
  // Hand device ownership to the DaylightStation Android app. The target is fixed
  // here and checked again on the device; the route releases this app's kiosk
  // policy first and does not put it back if the transfer fails.
  async 'transfer-owner'() {
    const out = await reqAt(OPS_BASE, '/owner/transfer', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ to: OWNER_TRANSFER_TARGET }),
    });
    pretty(out);
    if (out?.ok !== true) process.exitCode = 1;
  },
  // Re-arm this app's kiosk policy after a failed transfer, or after ownership
  // was transferred back to it. Nothing re-applies without this.
  async 'resume-policy'() {
    const out = await reqAt(OPS_BASE, '/owner/resume-policy', { method: 'POST' });
    pretty(out);
    if (out?.ok !== true) process.exitCode = 1;
  },
  async 'enable-a11y'() { pretty(await reqAt(OPS_BASE, '/accessibility/enable')); },
  async status() {
    const s = await req('/status');
    if (typeof s === 'string') { console.log(s); return; }
    // Lead with the thing that is actually wrong when buttons stop working.
    console.log(`serviceBound : ${s.serviceBound ? '✓ yes' : '✗ NO — accessibility grant dropped; re-enable via adb (see README)'}`);
    console.log(`uptime       : ${s.uptimeSeconds}s`);
    console.log(`keysSeen     : ${s.keysSeen}`);
    console.log(`displayOn    : ${s.displayOn}`);
    console.log(`wsClients    : ${s.wsClients}${s.wsClients === 0 ? '  (SPA not connected)' : ''}`);
    console.log(`config       : ${JSON.stringify(s.config)}`);
    if (!s.config?.fkbPasswordSet) {
      console.log('\n⚠ fkbPassword not set — the camera button cannot drive the backlight.');
      console.log('  Fix: node pkctl.mjs fkbpw');
    }
  },

  async log() {
    const lines = await req('/log');
    if (!Array.isArray(lines)) { pretty(lines); return; }
    for (const l of lines) {
      const [ts, ...rest] = l.split(' ');
      console.log(new Date(Number(ts)).toLocaleTimeString(), rest.join(' '));
    }
  },

  async config([sub, key, ...rest]) {
    if (sub !== 'set') { pretty(await req('/config')); return; }
    if (!key || !rest.length) {
      console.error('usage: config set <key> <value>');
      process.exit(1);
    }
    const value = rest.join(' ');

    // Guard the one setting that can make the panel unreachable. Enabling sleep on a
    // panel without wake locks means the first successful sleep drops WiFi and takes
    // FKB REST, pkctl and ADB with it — recoverable only by physically pressing a
    // button. Refuse rather than let someone rediscover that.
    if (key === Config.SCREEN_TOGGLE && /^true$/i.test(value)) {
      const pf = await preflight();
      if (!pf.ok) {
        console.error('✗ refusing to enable screenToggleEnabled — wake locks not set.\n');
        for (const line of pf.lines) console.error('  ' + line);
        console.error('\n  Fix first:  FKB_HOST=' + fkbHost() + ' node tools/cli/fkb.cli.mjs keepawake');
        console.error('  Override (you accept the panel may strand):  --force');
        if (!process.argv.includes('--force')) process.exit(1);
        console.error('\n  --force given; proceeding anyway.');
      }
    }

    pretty(await req(`/config?key=${encodeURIComponent(key)}&value=${encodeURIComponent(value)}`));
  },

  // Verifies the panel can survive its own sleep before the gesture is switched on.
  async preflight() {
    const pf = await preflight();
    for (const line of pf.lines) console.log(line);
    console.log(pf.ok
      ? '\n✓ safe to enable: node pkctl.mjs config set screenToggleEnabled true'
      : '\n✗ NOT safe. Run: FKB_HOST=' + fkbHost() + ' node tools/cli/fkb.cli.mjs keepawake');
    process.exit(pf.ok ? 0 : 1);
  },

  // The password comes from private household auth and is never printed.
  async fkbpw() {
    const pw = fkbPassword();
    const out = await req(`/config?key=fkbPassword&value=${encodeURIComponent(pw)}`);
    if (out?.fkbPasswordSet) console.log('✓ fkbPassword pushed to device');
    else pretty(out);
  },

  // This token is intentionally supplied explicitly: the CLI never reads it
  // from repo configuration or prints it back from the device.
  async 'lockdown-token'([token]) {
    if (!token) {
      console.error('usage: lockdown-token <secret>');
      process.exit(1);
    }
    const out = await req(`/config?key=lockdownToken&value=${encodeURIComponent(token)}`);
    if (out?.lockdownTokenSet) console.log('✓ shutdown token provisioned');
    else pretty(out);
  },

  // ADB-free APK deploy. ADB-over-WiFi cannot survive a reboot on this panel (`adb root`
  // is refused on a production build, `setprop persist.adb.tcp.port` needs root), so this
  // is the durable upgrade path. Requires REQUEST_INSTALL_PACKAGES, granted once over USB.
  // Android still requires Package Installer confirmation. Portal Keys launches the
  // exact confirmation Intent and its accessibility service approves only an
  // Install/Update dialog that explicitly names Portal Keys.
  async update([url]) {
    if (!url) {
      console.error('usage: update <apk-url>   (must be reachable FROM the panel)');
      process.exit(1);
    }
    console.log('→ ' + url);
    // Gated on the admin token since shell 17; older shells ignore the header.
    pretty(await reqAt(BASE, `/update?url=${encodeURIComponent(url)}`));
    console.log('\n→ Android confirmation requested; verify the new version with `pkctl status`.');
  },

  // Our own log lines straight off the device — the thing whose absence turned a
  // one-line manifest bug into a whole debugging round.
  async logcat([n]) {
    const lines = Number(n) || 200;
    const res = await fetch(`${BASE}/logcat?lines=${lines}`, { signal: AbortSignal.timeout(15000) });
    console.log(await res.text());
  },

  async watch() {
    const url = `ws://${HOST}/`;
    console.log(`connecting ${url} … (ctrl-c to stop)`);
    const ws = new WebSocket(url);
    ws.onopen = () => console.log('✓ connected — press the Portal buttons');
    ws.onmessage = (e) => {
      try {
        const m = JSON.parse(e.data);
        if (m.type === 'key') {
          console.log(`${new Date(m.ts).toLocaleTimeString()}  ${m.key.padEnd(20)} ${m.action}  interactive=${m.interactive}`);
        } else {
          console.log(e.data);
        }
      } catch { console.log(e.data); }
    };
    ws.onerror = (e) => console.error('✗ ws error', e.message || '');
    ws.onclose = () => { console.log('closed'); process.exit(0); };
    await new Promise(() => {});
  },
};

const [, , name, ...args] = process.argv;
if (!name || name === 'help' || !commands[name]) {
  console.log(`pkctl — Portal Keys control (${BASE})\n`);
  console.log('Commands:');
  console.log('  bootstrap-token <serial> capture the shell token once over final USB');
  console.log('  shell                  persistent shell + payload health (:8772)');
  console.log('  setting get|set [ns] <key> [value]  read/write an Android settings row (:8773)');
  console.log('  beep [fix]             show / remove the volume-key beep accessibility service');
  console.log('  input                  Android InputDevice + USB inventory (:8773)');
  console.log('  hid [status|retry|allow <vid> <pid>]  USB HID bridge diagnostics');
  console.log('  bt pair [alias]        one-time BLE keyboard setup (bind + bond); alias from devices.yml\n  bt keyboards           list keyboards in the household device registry\n  bt [status|diag|scan-direct [ms]|bond <alias|mac> [le|bredr|auto]|gatt-direct <alias|mac>]');
  console.log('  exec <command…>        app-UID remote shell (:8773)');
  console.log('  payload [url sha256]   status or zero-tap verified payload swap');
  console.log('  rollback               roll back to the previous payload');
  console.log('  kiosk-verify           assert current native policy, Fully lock, and monitoring health');
  console.log('  kiosk-home             actual Home selection and watchdog readiness (:8773)');
  console.log('  transfer-owner         release this app\'s kiosk policy, then hand device ownership to DaylightStation Android (:8773)');
  console.log('  resume-policy          re-arm kiosk policy after a failed transfer or a transfer back (:8773)');
  console.log('  enable-a11y            self-repair the accessibility grant');
  console.log('  status                 serviceBound / keysSeen / display / config');
  console.log('  log                    recent key, screen-toggle and config events');
  console.log('  config                 show config (password redacted)');
  console.log('  config set <k> <v>     patch one key');
  console.log('  lockdown-token <token> provision the server shutdown capability token');
  console.log('  preflight              verify wake locks BEFORE enabling the sleep gesture');
  console.log('  fkbpw                  push the Portal FKB password from private auth');
  console.log('  update <apk-url>       ADB-free APK upgrade (one tap on the panel)');
  console.log('  logcat [lines]         our log lines off the device, no ADB needed');
  console.log('  watch                  live-stream key events over the WebSocket');
  console.log('\nKeys: fkbHost, fkbPassword, screenToggleEnabled, consumeVolume');
  process.exit(name && name !== 'help' ? 1 : 0);
}
try { await commands[name](args); } catch (e) { console.error('✗ ' + (e.message || e)); process.exit(1); }
