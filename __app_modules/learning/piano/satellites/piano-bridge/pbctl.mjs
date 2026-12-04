#!/usr/bin/env node
// pbctl.mjs — Piano Bridge control CLI (HTTP control plane on :8770).
//
// The bridge APK serves a REST control plane on the same NanoHTTPD socket as its
// WebSocket. NanoHTTPD binds all interfaces, so this works over the LAN — no ADB.
// Target: PB_HOST=<host>:8770, or PB_DEVICE=<device id> to read the tablet's
// address from the household device registry (tools/cli/_deviceHost.mjs). No default.
//
//   node pbctl.mjs status            # BLE/MIDI connection state (diagnose)
//   node pbctl.mjs connect           # force scan + connect the configured WIDI
//   node pbctl.mjs forget            # drop the connection
//   node pbctl.mjs scan [ms]         # list nearby BLE-MIDI devices (name/mac/rssi)
//   node pbctl.mjs config            # show effective device config
//   node pbctl.mjs config set <k> <v># patch one key (re-points target, etc.) + reconnect
//   node pbctl.mjs config push <f>   # replace config from a YAML file + reconnect
//   node pbctl.mjs log               # recent bridge events
//   node pbctl.mjs panic             # all-notes-off on the synth
//   node pbctl.mjs loopback [state]  # CONCLUSIVE MIDI OUT check: the piano must echo a probe (p7+)
//   node pbctl.mjs shell [restart|rollback|log]   # the :8771 LIFELINE — works when :8770 is dead (v30+)
//   node pbctl.mjs payload [url sha256|rollback]  # hot-swap the bridge logic, NO tablet tap (v29+)
//   node pbctl.mjs reboot            # FKB-independent device restart via a11y (v28+)
//   node pbctl.mjs midi "<hex>" [n] # raw MIDI/SysEx OUT to the piano (v26+)
//   node pbctl.mjs speaker           # A2DP speaker + fail-closed audio-guard status
//   node pbctl.mjs wifi [n]          # Wi-Fi link now (fresh sample) + last n samples (p34+)
//   node pbctl.mjs bootstrap         # spend the one-time clamp window (drop→clamp→reconnect)
//   node pbctl.mjs override [ms]     # reopen the SYNTH gate only, time-boxed (never unclamps)
//   node pbctl.mjs update <apk-url>  # ADB-free self-update (one-tap confirm on device)
//   node pbctl.mjs quiet <s> <e>     # daily MIDI-wake quiet window "HH:mm" (or: quiet off)
//   node pbctl.mjs suppress <ms>     # mute MIDI-wake for <ms> from now (0 = clear)
//   node pbctl.mjs kiosk-settings    # FKB kiosk-settings drift guard: verdict + repairs
//   node pbctl.mjs kiosk-check       # force one drift pass NOW (bypasses install hold)
//   node pbctl.mjs kiosk-disarm [m]  # pause drift repair + foreground recall while fiddling (default = max = 60 min)
//   node pbctl.mjs kiosk-rearm       # resume drift repair now

import { bluetoothUsage, runBluetoothCommand } from '../../cli/bluetooth-control.mjs';
import { resolveDeviceHostOrExit } from '../../../../../tools/cli/_deviceHost.mjs';

const HOST = await resolveDeviceHostOrExit({ hostVar: 'PB_HOST', deviceVar: 'PB_DEVICE', port: 8770 });
const BASE = `http://${HOST}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function req(method, path, body) {
  const res = await fetch(BASE + path, {
    method,
    headers: body ? { 'content-type': 'text/plain' } : undefined,
    body,
    signal: AbortSignal.timeout(20000),
  });
  const text = await res.text();
  try { return JSON.parse(text); } catch { return text; }
}

function pretty(o) { console.log(typeof o === 'string' ? o : JSON.stringify(o, null, 2)); }

/**
 * Report a guard-deadline change that reached memory but not disk. Never prints a
 * tick: the operator must know the change evaporates at the next restart, which is
 * exactly what the v23 rearm bug hid.
 */
function halfApplied(r, summary) {
  if (!r || typeof r === 'string' || (!r.inMemoryCleared && !r.warning)) { pretty(r); return; }
  console.log(`⚠ PARTIALLY APPLIED — ${summary}.`);
  console.log(`  in memory : ${r.inMemoryCleared ? 'applied' : 'NOT applied'}`);
  console.log(`  persisted : ${r.persistedCleared ? 'applied' : 'FAILED'}`);
  if (r.warning) console.log(`  ${r.warning}`);
}
function fmtDur(ms) {
  if (!ms && ms !== 0) return '?';
  const s = Math.round(ms / 1000);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  return h ? `${h}h${m}m` : m ? `${m}m${s % 60}s` : `${s}s`;
}

const cmds = {
  async bluetooth(args) {
    process.exitCode = await runBluetoothCommand(args, { base: BASE });
  },
  async status() {
    const s = await req('GET', '/status');
    const b = s.ble || {};
    console.log(`state        : ${b.state}`);
    console.log(`target       : ${b.targetName} (${b.targetMac})`);
    console.log(`connected    : ${b.connectedName ?? '—'} ${b.connectedMac ? '(' + b.connectedMac + ')' : ''}`);
    console.log(`uptime       : ${b.connectedSeconds ?? 0}s   reconnects: ${b.reconnects ?? 0}`);
    console.log(`bluetooth/loc: ${b.bluetoothOn ? 'on' : 'OFF'} / ${b.locationOn ? 'on' : 'OFF'}`);
    console.log(`lastError    : ${b.lastError ?? '—'}`);
    console.log(`ws clients   : ${s.wsClients}   engine: ${s.engine}`);
    const w = s.watchdog;
    if (w) {
      const age = w.lastBeatAgoMs == null ? 'no-beats' : `${Math.round(w.lastBeatAgoMs / 1000)}s ago`;
      console.log(`kiosk (fkb)  : ${w.verdict}  fps=${w.lastFps} beat=${age}${w.recovering ? '  [RECOVERING]' : ''}`);
    }
  },
  async connect() { pretty(await req('POST', '/connect')); },
  async forget() { pretty(await req('POST', '/forget')); },
  async scan([ms]) {
    process.stdout.write('scanning…\n');
    const r = await req('POST', `/scan?ms=${ms || 4000}`);
    for (const d of (r.devices || [])) {
      const tag = d.isTarget ? ' ← TARGET' : d.isBlocklisted ? ' ← blocklisted' : '';
      console.log(`${String(d.rssi).padStart(4)} dBm  ${(d.name || '?').padEnd(22)} ${d.mac}${tag}`);
    }
  },
  async config(args) {
    if (args[0] === 'set') {
      const [, key, ...rest] = args;
      const cur = await req('GET', '/config');
      const vals = { ...(cur.values || {}) };
      vals[key] = rest.join(' ');
      const yaml = Object.entries(vals).map(([k, v]) => `${k}: ${v}`).join('\n') + '\n';
      pretty(await req('POST', '/config', yaml));
    } else if (args[0] === 'push') {
      const { readFileSync } = await import('node:fs');
      pretty(await req('POST', '/config', readFileSync(args[1], 'utf8')));
    } else {
      pretty((await req('GET', '/config')).values);
    }
  },
  async log() {
    const r = await req('GET', '/log');
    (r.log || []).forEach((l) => console.log(l));
  },
  async reboot() {
    // FKB-independent restart via the a11y power dialog (APK v28+). Use when
    // :2323 is dead and `pbctl status` shows the kiosk ladder ended NEEDS HUMAN.
    const r = await req('POST', '/reboot');
    pretty(r);
    if (r && r.ok && r.clickedRestart) console.log('  device is restarting — expect ~3 min before :8770 returns');
  },
  // --- hot-swappable payload (shell v29+) -------------------------------------
  // The installed APK is a thin SHELL; all bridge logic is a payload .jar loaded at
  // runtime. `pbctl payload <url> <sha256>` swaps it over the LAN with NO tablet
  // interaction. The shell verifies sha256, keeps the previous payload, and rolls
  // back on a failed start or a crash loop (3 boots / 10 min).
  //   pbctl payload                       # status: current / previous / available
  //   pbctl payload <url> <sha256>        # fetch + verify + activate
  //   pbctl payload rollback              # current <- previous
  async payload(args) {
    const a = args[0];
    if (!a) {
      const s = await req('GET', '/payload');
      if (typeof s === 'string' || s.ok === false) { pretty(s); return; }
      console.log(`active    : ${s.active ?? '—'}  (v ${s.activeVersion ?? '?'})`);
      console.log(`current   : ${s.current ?? '—'}`);
      console.log(`previous  : ${s.previous ?? '—'}`);
      console.log(`available : ${(s.available || []).join(', ') || '—'}`);
      console.log(`boots     : ${s.bootsThisPayload} this payload  (rollback at ${s.crashLimit} in ${Math.round(s.crashWindowMs/60000)} min)`);
      if (s.lastError) console.log(`lastError : ${s.lastError}`);
      return;
    }
    if (a === 'rollback') { pretty(await req('POST', '/payload/rollback')); return; }
    const sha = args[1];
    if (!sha) { console.error('usage: payload <url> <sha256>   (sha256 is REQUIRED — unverified drops are refused)'); process.exit(1); }
    const r = await req('POST', `/payload?url=${encodeURIComponent(a)}&sha256=${encodeURIComponent(sha)}`);
    pretty(r);
    if (r && r.ok) {
      console.log('  swap is async — poll `pbctl payload` until active == the new jar');
      await sleep(4000);
      const s = await req('GET', '/payload');
      console.log(`  now active: ${s.active ?? '—'} v=${s.activeVersion ?? '?'}${s.lastError ? '  lastError=' + s.lastError : ''}`);
    }
  },
  // --- shell lifeline on :8771 (shell v30+) ------------------------------------
  // The SHELL's own tiny server, up regardless of what the payload does. Use it when
  // :8770 (the payload's control plane) is dead but the process is alive — the one
  // case the crash counter can't catch. Same status/swap/rollback, plus /restart.
  //   pbctl shell                    # shell status incl. payload
  //   pbctl shell restart            # stop+start the current payload in place
  //   pbctl shell rollback           # current <- previous, via the lifeline
  //   pbctl shell log                # tail of shell.log
  async shell(args) {
    const base = BASE.replace(/:8770$/, ':8771');
    const r = async (m, p) => { const res = await fetch(base + p, { method: m, signal: AbortSignal.timeout(15000) }); const t = await res.text(); try { return JSON.parse(t); } catch { return t; } };
    const a = args[0];
    if (a === 'restart')  { pretty(await r('POST', '/restart')); return; }
    if (a === 'rollback') { pretty(await r('POST', '/payload/rollback')); return; }
    if (a === 'log')      { console.log(await r('GET', '/log')); return; }
    const s = await r('GET', '/');
    if (typeof s === 'string') { console.log(s); return; }
    console.log(`shell v${s.versionCode}  lifeline :${s.port}  a11y ${s.a11yBound ? 'bound' : 'NOT bound'}`);
    const p = s.payload || {};
    console.log(`payload   : ${p.active ?? '—'} (v ${p.activeVersion ?? '?'})  prev ${p.previous ?? '—'}  boots ${p.bootsThisPayload ?? '?'}`);
    if (p.lastError) console.log(`lastError : ${p.lastError}`);
  },
  // --- the conclusive MIDI OUT assertion (payload p7+) -------------------------
  // Sends an inaudible probe and waits for the PIANO to echo it back. The piano is
  // the witness — nothing upstream (Android port state, JamCorder counters) can
  // fake it. "CONNECTED" with no echo = a ZOMBIE link.
  //   pbctl loopback            # probe now, blocking verdict
  //   pbctl loopback state      # rolling: probes/echoes/misses/outVerified
  async loopback(args) {
    if (args[0] === 'state') { const s = await req('GET', '/loopback'); pretty(s.loopback ?? s); return; }
    const r = await req('POST', '/loopback');
    if (typeof r === 'string' || r.ok === false) { pretty(r); process.exit(1); }
    console.log(`${r.echoed ? '✓' : '✗'} ${r.verdict}`);
    if (!r.echoed) process.exit(1);
  },
  async panic() { pretty(await req('POST', '/panic')); },

  // --- audible smoke test (p16+) ---------------------------------------------
  // ONE word: volume-max + middle C for ~700ms + note-off, then a loopback probe
  // so the verdict carries proof of DELIVERY (the echo) next to "did you hear it".
  //   pbctl tone                 # middle C, full velocity
  //   pbctl tone 72 100 1000     # note 72, velocity 100, 1000ms
  async tone(args) {
    const q = [];
    if (args[0]) q.push(`note=${parseInt(args[0], 10)}`);
    if (args[1]) q.push(`velocity=${parseInt(args[1], 10)}`);
    if (args[2]) q.push(`ms=${parseInt(args[2], 10)}`);
    const r = await req('POST', `/tone${q.length ? '?' + q.join('&') : ''}`);
    if (typeof r === 'string' || r.ok === false) { pretty(r); process.exit(1); }
    console.log(`${r.echoed ? '✓' : '✗'} sent=${r.sent} note=${r.note} vel=${r.velocity} ${r.ms}ms`);
    console.log(`  ${r.delivery}`);
    console.log(`  ${r.audibility}`);
    if (!r.echoed) process.exit(1);
  },

  // --- raw MIDI OUT to the piano (the APK write path, v26+) -------------------
  // The ONLY route SysEx can take: the FKB WebView is permanently denied Web MIDI
  // SysEx (NotAllowedError on {sysex:true}), so effects can never originate in the
  // browser. Bytes are handed to the BLE write port; confirm they actually landed
  // with `node tools/cli/piano-midi-e2e.cli.mjs` (the JamCorder's ble.in counter).
  //   pbctl midi "C0 18"                       # Program Change -> voice 24
  //   pbctl midi "F0 41 10 42 12 40 01 30 04 15 F7" 3   # GS reverb=Hall2, x3
  async midi(args) {
    const hex = (args[0] || '').trim();
    if (!hex) { console.error('usage: midi "<hex bytes>" [repeat]'); process.exit(1); }
    const repeat = args[1] ? Number(args[1]) : 1;
    const r = await req('POST', `/midi/send?repeat=${encodeURIComponent(repeat)}`, hex);
    if (r && r.ok === false) { pretty(r); process.exit(1); }
    if (r && r.writeOpen === false) {
      console.log('⚠ write port is NOT open — nothing reached the piano.');
      console.log('  check `pbctl status` -> midiWrite.lastError');
    }
    pretty(r);
  },

  // --- Wi-Fi link telemetry (payload p34) -------------------------------------
  async wifi([n]) {
    const w = await req('GET', '/wifi?fresh=1');
    if (w && w.ok === false) { pretty(w); process.exit(1); }
    const row = (s) => `${new Date(s.epochMs).toISOString().slice(11, 19)}Z  ${String(s.rssi).padStart(4)} dBm  `
      + `${String(s.linkSpeedMbps).padStart(4)} Mbps  ${s.band.padEnd(7)} ${s.bssid ?? '-'}  `
      + `rx ${s.rxKbps < 0 ? '?' : s.rxKbps} kbps  tx ${s.txKbps < 0 ? '?' : s.txKbps} kbps`
      + `${s.degraded ? '  DEGRADED(' + s.degradedReason + ')' : ''}${s.roamed ? '  ROAM from ' + s.roamFrom : ''}`;
    const t = w.thresholds || {};
    console.log(`wifi: every ${w.intervalMs}ms  degraded at rssi<=${t.degradedRssiDbm} or link<${t.degradedLinkSpeedMbps}Mbps  `
      + `roams=${w.roams} backlog=${w.backlog} logStoreFailures=${w.failures?.logStore ?? 0}`);
    if (w.lastError) console.log(`lastError: ${w.lastError}`);
    const recent = (w.recent || []).slice(-(Number(n) || 12));
    for (const s of recent) console.log('  ' + row(s));
  },

  // --- A2DP speaker + fail-closed audio guard --------------------------------
  async speaker() {
    const s = await req('GET', '/speaker');
    const spk = s.speaker || {};
    console.log(`speaker      : ${spk.connected ? 'connected' : 'disconnected'}  ${spk.targetName ?? '?'} (${spk.targetMac ?? '?'})`);
    console.log(`bond/proxy   : ${spk.bondState ?? '?'} / ${spk.proxyReady ? 'ready' : 'not-ready'}   reconnects: ${spk.reconnects ?? 0}`);
    if (spk.lastError) console.log(`lastError    : ${spk.lastError}`);
    const g = s.guard;
    if (g) console.log(`guard: routeOk=${g.routeOk} reason=${g.reason} clamps=${g.clamps} override=${g.overrideActive}`);
    else console.log('guard: (not ready)');
  },
  async bootstrap() {
    // Spend the one-time exposure window on purpose: drop A2DP → let the reconciler
    // clamp the built-in speaker index to 0 → reconnect. Permanent + irreversible.
    console.log('→ bootstrapping audio guard (drop A2DP, clamp built-in speaker, reconnect)…');
    pretty(await req('POST', '/audio-guard/bootstrap'));
  },
  async override([ms]) {
    // Time-boxed SYNTH-gate reopen (never unclamps volume). Default 60s, capped 600s.
    const q = ms == null ? '' : `?ms=${encodeURIComponent(ms)}`;
    pretty(await req('POST', `/audio-guard/override${q}`));
  },

  // --- ADB-free self-update + wake-policy config -----------------------------
  async update([url]) {
    if (!url) { console.error('usage: update <apk-url>'); process.exit(1); }
    console.log('→ ' + BASE + ' fetching + installing ' + url);
    pretty(await req('POST', `/update?url=${encodeURIComponent(url)}`));
    console.log('  (tap "Update" on the tablet when Android prompts — no ADB needed)');
  },
  async quiet([start, end]) {
    // Daily MIDI-wake quiet window (local "HH:mm"). One merged POST = one reconnect.
    const cur = await req('GET', '/config');
    const vals = { ...(cur.values || {}) };
    if (start === 'off' || start === 'clear') { vals.fkbWakeQuietStart = ''; vals.fkbWakeQuietEnd = ''; }
    else if (start && end) { vals.fkbWakeQuietStart = start; vals.fkbWakeQuietEnd = end; }
    else { console.error('usage: quiet <HH:mm start> <HH:mm end>   |   quiet off'); process.exit(1); }
    const yaml = Object.entries(vals).map(([k, v]) => `${k}: ${v}`).join('\n') + '\n';
    pretty(await req('POST', '/config', yaml));
  },
  async suppress([ms]) {
    // Mute note-wake until now+ms (0 or omitted = clear). Backend can do the same
    // by POSTing fkbWakeSuppressUntilEpochMs directly for arbitrary policy.
    const n = Number(ms);
    const until = Number.isFinite(n) && n > 0 ? Date.now() + n : 0;
    await cmds.config(['set', 'fkbWakeSuppressUntilEpochMs', String(until)]);
    console.log(until ? `wake muted until ${new Date(until).toISOString()}` : 'wake suppression cleared');
  },

  // --- ADB-replacement diagnostics (see CLAUDE.md for the SELinux ceiling) ---
  async logcat([lines, tag]) {
    const q = new URLSearchParams({ lines: lines || '200', ...(tag ? { tag } : {}) });
    const r = await req('GET', `/logcat?${q}`);
    process.stdout.write((r.stdout || r.stderr || JSON.stringify(r)) + '\n');
  },
  async exec(args) {
    const cmd = args.join(' ');
    if (!cmd) { console.error('usage: exec <shell command>'); process.exit(1); }
    const r = await req('GET', `/exec?cmd=${encodeURIComponent(cmd)}`);
    if (r.stdout) process.stdout.write(r.stdout);
    if (r.stderr) process.stderr.write(r.stderr);
    if (typeof r.exit === 'number' && r.exit !== 0) console.error(`[exit ${r.exit}]`);
  },
  async cpu([ms]) {
    const r = await req('GET', `/cpu?ms=${ms || 600}`);
    if (r.threads) {
      console.log(`process ${r.processCpuPct}%  (${r.threadCount} threads, hz=${r.hz})`);
      for (const t of r.threads.slice(0, 12)) console.log(`  ${String(t.cpuPct).padStart(5)}%  ${t.name} [${t.tid}]`);
      if (r.note) console.log(`(${r.note})`);
    } else pretty(r);
  },
  async info() { pretty(await req('GET', '/info')); },

  // --- consolidated diagnostics + kiosk watchdog -----------------------------
  async diag() {
    // Full "see everything" health dashboard: time, cpu, mem, thermal, battery,
    // bridge, and the two kiosk views (WebView watchdog + FKB app).
    const d = await req('GET', '/diagnostics');
    if (typeof d === 'string' || !d.ok) { pretty(d); return; }
    const t = d.time || {}, dev = d.device || {}, mem = dev.mem || {}, bat = dev.battery || {};
    const cpu = d.cpu || {}, th = d.thermal || {}, br = d.bridge || {}, k = d.kiosk || {};
    const wv = k.webview || {}, fkb = k.fkbApp || {}, cr = d.crash || {};
    console.log(`── time ─────`);
    console.log(`  ${t.iso}   uptime ${fmtDur(t.uptimeMs)}   tz ${t.timezone}`);
    console.log(`── cpu / mem ─────`);
    console.log(`  process ${cpu.processCpuPct ?? '?'}%  (${cpu.threadCount ?? '?'} threads)`);
    if (cpu.threads) for (const x of cpu.threads.slice(0, 4)) console.log(`    ${String(x.cpuPct).padStart(5)}%  ${x.name}`);
    console.log(`  mem ${mem.availMb ?? '?'}/${mem.totalMb ?? '?'} MB free${mem.lowMemory ? '  [LOW]' : ''}`);
    console.log(`── thermal / power ─────`);
    if (th.zones && th.zones.length) for (const z of th.zones) {
      // Client-side normalization too (older APKs may report a ×10 scale ≈ 325°C).
      let t = z.tempC; while (Math.abs(t) > 150) t /= 10;
      console.log(`  ${Math.round(t * 10) / 10}°C  ${z.type}`);
    }
    else console.log(`  (no thermal zones: ${th.note || 'n/a'})`);
    console.log(`  battery ${bat.percent ?? '?'}%  ${bat.temperatureC ?? '?'}°C  status=${bat.status ?? '?'} plugged=${bat.plugged ?? '?'}`);
    console.log(`── bridge ─────`);
    const g = br.guard;
    const guardStr = g ? (g.routeOk ? 'ok' : `gated:${g.reason}`) : '?';
    console.log(`  engine=${br.engine}  ble=${br.ble?.state ?? '?'}  speaker=${br.speaker?.connected ? 'on' : 'off'}  guard=${guardStr}`);
    console.log(`── kiosk: WebView (is it presenting frames?) ─────`);
    console.log(`  verdict=${wv.verdict}  fps=${wv.lastFps}  beat=${wv.lastBeatAgoMs == null ? 'NONE' : Math.round(wv.lastBeatAgoMs / 1000) + 's ago'}  vis=${wv.lastVisibility}`);
    console.log(`  recovering=${wv.recovering}  counts=${JSON.stringify(wv.recoveryCounts || {})}`);
    if (wv.lastOutcome) console.log(`  last: ${wv.lastAction} → ${wv.lastOutcome}`);
    console.log(`── kiosk: FKB app (is Fully itself alive?) ─────`);
    if (fkb.reachable) console.log(`  reachable  screenOn=${fkb.screenOn}  url=${fkb.currentPageUrl}  ram ${fkb.ramFreeMb}/${fkb.ramTotalMb} MB${fkb.authOk === false ? '  [AUTH FAIL — set fkbPassword]' : ''}`);
    else console.log(`  UNREACHABLE — FKB itself may be wedged (${fkb.error || '?'})`);
    const ks = k.settings;
    if (ks) {
      console.log(`── kiosk: settings (is FKB still CONFIGURED as a kiosk?) ─────`);
      console.log(`  verdict=${ks.verdict ?? '(no tick yet)'}  drift=${ks.lastDriftCount}  password=${ks.hasPassword ? 'set' : 'MISSING'}`);
      if (ks.disarmed) console.log(`  ⚠ DISARMED until ${new Date(ks.disarmUntilMs).toISOString()} — drift NOT repaired`);
      if (ks.installHoldActive) console.log(`  ⏸ install hold active — ${fmtDur(ks.installHoldRemainingMs)} remaining`);
      if (ks.lastRepair) console.log(`  last repair: ${ks.lastRepair}`);
    }
    if (cr.prevDeathUnclean) console.log(`── ⚠ previous bridge death was UNCLEAN (crash/kill/reboot) — see \`pbctl crashlog\``);
  },
  async kiosk() { pretty(await req('GET', '/kiosk')); },

  // --- FKB kiosk-settings drift guard ---------------------------------------
  // Answers a different question from `kiosk`: not "is the WebView rendering?"
  // but "is FKB still CONFIGURED as a kiosk?". The tablet was found on 2026-07-21
  // with kioskMode=false — presenting frames perfectly, just not locked.
  async ['kiosk-settings']() {
    const s = await req('GET', '/kiosk/settings');
    if (typeof s === 'string' || !s.ok) { pretty(s); return; }
    const checked = s.lastCheckAgoMs == null ? 'never' : `${Math.round(s.lastCheckAgoMs / 1000)}s ago`;
    console.log(`verdict      : ${s.verdict ?? '(no tick yet)'}   checked ${checked}`);
    console.log(`enabled      : ${s.enabled}   every ${fmtDur(s.intervalMs)}   password: ${s.hasPassword ? 'set' : 'MISSING — guard is INERT'}`);
    console.log(`drift now    : ${s.lastDriftCount}`);
    if (s.lastRepair) console.log(`last repair  : ${s.lastRepair}`);
    const repairs = Object.entries(s.repairsSinceBoot || {});
    console.log(`repairs      : ${repairs.length ? repairs.map(([k, n]) => `${k}×${n}`).join(', ') : 'none since boot'}`);
    const fg = s.foreground;
    if (fg) {
      const away = fg.awayForMs == null ? '' : `   AWAY ${fmtDur(fg.awayForMs)}`;
      console.log(`foreground   : ${fg.verdict ?? '(no tick yet)'}   ${fg.lastApp ?? '?'}${away}   every ${fmtDur(fg.intervalMs)}, Settings grace ${fmtDur(fg.settingsGraceMs)}`);
      console.log(`recalls      : ${fg.recallsSinceBoot} since boot${fg.lastRecall ? `   last: ${fg.lastRecall}` : ''}`);
    }
    if (s.disarmed) console.log(`⚠ DISARMED until ${new Date(s.disarmUntilMs).toISOString()} — drift will NOT be repaired, other apps NOT recalled`);
    if (s.installHoldActive) {
      // Report time REMAINING, not time since the /update: the hold is persisted and
      // survives the service restart the install causes, after which
      // lastUpdateRequestAtMs is 0 (it lives only in the process that received it).
      console.log(`⏸ INSTALL HOLD — ${fmtDur(s.installHoldRemainingMs)} remaining; drift will not be repaired until it lapses`);
      console.log(`  (\`pbctl kiosk-check\` forces a pass through it)`);
    }
    console.log('--- desired ---');
    for (const [k, v] of Object.entries(s.desired || {})) console.log(`  ${k.padEnd(28)} = ${v}`);
  },
  async ['kiosk-check']() {
    // Force one drift pass now, bypassing the install hold. The deploy-time
    // acceptance test: break kioskMode by hand, run this, watch it get repaired.
    const r = await req('POST', '/kiosk/settings/check');
    if (typeof r === 'string' || !r.ok) { pretty(r); return; }
    console.log(`verdict  : ${r.verdict}`);
    console.log(`drifted  : ${r.drifted?.length ? r.drifted.join(', ') : 'none'}`);
    console.log(`repaired : ${r.repaired?.length ? r.repaired.join(', ') : 'none'}`);
    if (r.lastRepair && r.repaired?.length) console.log(`detail   : ${r.lastRepair}`);
    if (r.verdict === 'DISARMED') console.log('(guard is disarmed — `pbctl kiosk-rearm` first)');
    if (r.verdict === 'DISABLED') console.log('(guard is off — set watchdogKioskSettingsEnabled true)');
    if (r.verdict === 'UNREACHABLE') console.log('(FKB did not answer — check fkbPassword / is FKB running?)');
  },
  // Both of these report the IN-MEMORY and PERSISTED halves separately. A change that
  // applied to only one half is not a success: it reverts at the next restart, and the
  // v23 bug was precisely a rearm that printed "✓" while the guard stayed inert.
  async ['kiosk-disarm']([minutes]) {
    const m = minutes || '60';
    const r = await req('POST', `/kiosk/settings/disarm?minutes=${encodeURIComponent(m)}`);
    if (r.ok) console.log(`✓ drift guard disarmed for ${r.minutes} min (until ${new Date(r.disarmUntilMs).toISOString()})`);
    else halfApplied(r, `disarm applied for this session only`);
  },
  async ['kiosk-rearm']() {
    const r = await req('POST', '/kiosk/settings/rearm');
    if (r.ok) console.log('✓ drift guard re-armed (in memory and on disk)');
    else halfApplied(r, 'guard re-armed for this session only');
  },
  async crashlog() {
    const r = await req('GET', '/crashlog');
    if (typeof r === 'string' || !r.ok) { pretty(r); return; }
    console.log(`prevDeathUnclean: ${r.prevDeathUnclean}   lastRebootAt: ${r.lastRebootAt ? new Date(r.lastRebootAt).toISOString() : 'never'}`);
    console.log('--- events ---');
    (r.events || []).forEach((l) => console.log(l));
  },
  async props([key]) {
    const r = await req('GET', `/props${key ? `?key=${encodeURIComponent(key)}` : ''}`);
    process.stdout.write((r.stdout || JSON.stringify(r)) + '\n');
  },
  // ADB-free `settings get/put` (WRITE_SECURE_SETTINGS). ns = secure|global|system.
  // e.g. disable Play Protect so OTA self-update isn't blocked (persists):
  //   pbctl setsetting global package_verifier_enable 0
  async getsetting([ns, key]) {
    if (!key) { console.error('usage: getsetting <secure|global|system> <key>'); process.exit(1); }
    pretty(await req('GET', `/getsetting?ns=${encodeURIComponent(ns)}&key=${encodeURIComponent(key)}`));
  },
  async setsetting([ns, key, value]) {
    if (value === undefined) { console.error('usage: setsetting <secure|global|system> <key> <value>'); process.exit(1); }
    pretty(await req('GET', `/setsetting?ns=${encodeURIComponent(ns)}&key=${encodeURIComponent(key)}&value=${encodeURIComponent(value)}`));
  },
};

const [, , name, ...args] = process.argv;
if (!name || !cmds[name]) {
  console.log(`pbctl — Piano Bridge control (${BASE})\n`);
  console.log('  status | connect | forget | scan [ms] | config [set k v|push f] | log | panic');
  console.log(`  ${bluetoothUsage}`);
  console.log('  audio: speaker | bootstrap | override [ms]   (A2DP+guard status / spend clamp window / time-boxed synth-gate reopen)');
  console.log('  wake:  update <apk-url> | quiet <HH:mm> <HH:mm>|off | suppress <ms>');
  console.log('  health: diag | kiosk | crashlog        (full snapshot / WebView watchdog / durable death log)');
  console.log('  net:   wifi [n]                          (Wi-Fi link: fresh sample + last n of 60)');
  console.log('  kiosk:  kiosk-settings | kiosk-check | kiosk-disarm [min] | kiosk-rearm   (drift guard: show / force pass / pause / resume)');
  console.log('  diag:  logcat [lines] [tag] | exec <cmd…> | cpu [ms] | info | props [key]');
  console.log('  sys:   getsetting <ns> <k> | setsetting <ns> <k> <v>   (ns=secure|global|system)');
  process.exit(name ? 1 : 0);
}
try { await cmds[name](args); } catch (e) { console.error('✗ ' + (e.message || e) + `  (is the bridge running + reachable at ${BASE}?)`); process.exit(1); }
