#!/usr/bin/env node
// phone-dial.cli.mjs — turn numbers dialed on an analog phone adapter into triggers.
//
// The adapter sends its syslog (with SIP messages) here over UDP. A dialed number
// shows up in the INVITE request line; one that starts with the prefix is a code.
//
//   node phone-dial.cli.mjs                       # print codes only
//   node phone-dial.cli.mjs --raw                 # also print log lines (auth redacted)
//   node phone-dial.cli.mjs --trigger <app url> --location <name> [--live]
//
// --trigger calls GET /api/v1/trigger/<location>/phone/<code>, as a dry run unless
// --live is given. Options: --port (5514), --prefix (99).
// The debug log carries SIP account details: keep it on the LAN.

import dgram from 'node:dgram';
import { pathToFileURL } from 'node:url';
import { parseArgv } from './_argv.mjs';
import { dialedCode } from '../../__backend/src/1_adapters/hardware/phone-dial/PhoneDialAdapter.mjs';

export function redact(text) {
  return text.replace(/((?:Proxy-)?Authorization:|a=crypto:)[^\r\n]*/gi, '$1 [redacted]');
}

/** True the first time a code is seen within the window; SIP resends its INVITE. */
export function deduper(windowMs = 15000, now = Date.now) {
  const seen = new Map();
  return (code) => {
    const last = seen.get(code);
    seen.set(code, now());
    return last === undefined || now() - last > windowMs;
  };
}

export function triggerUrl(base, location, code, live) {
  return `${base.replace(/\/+$/, '')}/api/v1/trigger/${encodeURIComponent(location)}/phone/${code}${live ? '' : '?dryRun=1'}`;
}

function main(argv) {
  const { flags, help } = parseArgv(argv.length ? argv : ['--port', '5514']);
  if (help || (flags.trigger && !flags.location)) {
    console.error('usage: phone-dial.cli.mjs [--port n] [--prefix 99] [--raw] [--trigger <url> --location <name> [--live]]');
    process.exitCode = 2;
    return;
  }
  const port = Number(flags.port || 5514);
  const prefix = String(flags.prefix || '99');
  const fresh = deduper();
  const socket = dgram.createSocket('udp4');
  socket.on('message', async (buf) => {
    const text = buf.toString('utf8');
    if (flags.raw) console.log(redact(text).trimEnd());
    const code = dialedCode(text, prefix);
    if (!code || !fresh(code)) return;
    console.log(JSON.stringify({ event: 'phone.dialed', code, at: new Date().toISOString() }));
    if (!flags.trigger) return;
    try {
      const res = await fetch(triggerUrl(flags.trigger, flags.location, code, flags.live === true), { signal: AbortSignal.timeout(15000) });
      console.log(JSON.stringify({ event: 'phone.trigger', code, status: res.status, body: await res.text() }));
    } catch (err) {
      console.error(JSON.stringify({ event: 'phone.trigger.failed', code, error: err.message }));
    }
  });
  socket.bind(port, () => console.error(`listening on udp/${port}, prefix ${prefix}`));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2));
