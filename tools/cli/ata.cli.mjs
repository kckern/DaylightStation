#!/usr/bin/env node
// ata.cli.mjs — settings access to a Grandstream HT80x analog telephone adapter.
//
//   node ata.cli.mjs lockouts          # login lockout state (no password needed)
//   node ata.cli.mjs sip               # port 1 SIP / DTMF settings
//   node ata.cli.mjs provisioning      # who can push config/firmware to the unit
//   node ata.cli.mjs get P47 P130      # raw parameter values
//   node ata.cli.mjs set P3="Hall phone" --allow-write   # save and apply
//
// `set` changes a live phone line. It needs --allow-write (put it last), prints the
// previous values so you can put them back, and reads the values again afterwards.
// --no-apply saves without applying. A new SIP password comes from ATA_SIP_PW and
// is never read back or printed.
//
// Target:   ATA_HOST=<ip>[:port], or ATA_DEVICE=<device id> from the household
//           device registry. No default.
// Password: ATA_PW (user ATA_USER, default "admin"). Env only, never a flag, so it
//           stays out of the process list.
//
// The web UI locks after a few bad passwords, so this makes ONE login attempt and
// refuses to try while the unit is locked or already counting failures
// (--force overrides the failure count, never an active lock).
// The unit's certificate is self-signed.

import https from 'node:https';
import { pathToFileURL } from 'node:url';
import { parseArgv } from './_argv.mjs';
import { resolveDeviceHost } from './_deviceHost.mjs';
import { printJson, printError, EXIT_OK, EXIT_FAIL, EXIT_USAGE, EXIT_CONFIG, EXIT_BACKEND } from './_output.mjs';

const SIP_PARAMS = {
  P271: 'accountActive', P3: 'name', P47: 'sipServer', P48: 'outboundProxy',
  P35: 'sipUserId', P36: 'authId', P130: 'sipTransport', P183: 'srtpMode',
  P850: 'preferredDtmf1', P851: 'preferredDtmf2', P852: 'preferredDtmf3',
  P79: 'dtmfPayloadType',
};
const TRANSPORT = { 0: 'UDP', 1: 'TCP', 2: 'TLS' };
const PROVISIONING_PARAMS = {
  P212: 'configUpgradeVia', P237: 'configServerPath', P238: 'upgradeCheck',
  P145: 'dhcpMayOverrideServer', P240: 'authenticateConfigFile',
};
// Password parameters (the web UI's password fields) are never requested.
const SECRET_PARAMS = new Set([
  'P2', 'P34', 'P83', 'P196', 'P281', 'P734', 'P794', 'P795', 'P1359', 'P1361', 'P4505', 'P4512',
  'P6769', 'P7903', 'P8395', 'P8570', 'P8573', 'P20715', 'P28110', 'P28113', 'P28124', 'P92817', 'P92821',
]);
const GROUPS = { sip: SIP_PARAMS, provisioning: PROVISIONING_PARAMS };

const USAGE = 'usage: ata.cli.mjs <lockouts|sip|provisioning|get P<n>...|set P<n>=<value>... --allow-write [--no-apply]> [--force]';

class CliError extends Error {
  constructor(message, code) { super(message); this.code = code; }
}

/** One HTTPS exchange with the unit. Returns { json, cookies }. */
function httpsRequest({ host, path, method = 'GET', body = null, cookie = null }) {
  const [hostname, port] = host.split(':');
  const headers = { Origin: `https://${hostname}`, Referer: `https://${hostname}/`, 'X-Requested-With': 'XMLHttpRequest' };
  if (body !== null) {
    headers['Content-Type'] = 'application/x-www-form-urlencoded';
    headers['Content-Length'] = Buffer.byteLength(body);
  }
  if (cookie) headers.Cookie = cookie;
  return new Promise((resolve, reject) => {
    const req = https.request({ hostname, port: Number(port || 443), path, method, headers, rejectUnauthorized: false, timeout: 10000 }, (res) => {
      let text = '';
      res.on('data', (d) => { text += d; });
      res.on('end', () => {
        try {
          const cookies = (res.headers['set-cookie'] || []).map((c) => c.split(';')[0]).join('; ');
          resolve({ json: JSON.parse(text), cookies });
        } catch {
          reject(new CliError(`unexpected reply from ${path} (HTTP ${res.statusCode})`, EXIT_BACKEND));
        }
      });
    });
    req.on('timeout', () => req.destroy(new CliError(`timed out on ${path}`, EXIT_BACKEND)));
    req.on('error', reject);
    req.end(body ?? undefined);
  });
}

const form = (obj) => new URLSearchParams(obj).toString();

export async function lockouts(host, request = httpsRequest) {
  const { json } = await request({ host, path: '/cgi-bin/api-get_lockouts' });
  const r = json?.results?.[0];
  if (!r) throw new CliError('could not read lockout state', EXIT_BACKEND);
  return { locked: r.locked === 'true', remainSeconds: Number(r.remain), allowedAttempts: Number(r.accessattempt), failedAttempts: Number(r.invalidattempt) };
}

function refuseSecrets(params) {
  const secret = params.find((p) => SECRET_PARAMS.has(p));
  if (secret) throw new CliError(`${secret} is a password parameter and is not accepted here`, EXIT_USAGE);
}

/** One guarded login, then `work`, then logout. */
async function withSession({ host, user, password, force = false, request = httpsRequest }, work) {
  const state = await lockouts(host, request);
  if (state.locked) throw new CliError('the unit is locked; wait before trying again', EXIT_BACKEND);
  if (state.failedAttempts > 0 && !force) {
    throw new CliError(`${state.failedAttempts} failed login(s) already counted; use --force if the password is certain`, EXIT_BACKEND);
  }

  const login = await request({
    host, path: '/cgi-bin/dologin', method: 'POST',
    body: form({ username: user, P2: Buffer.from(password, 'utf8').toString('base64') }),
  });
  const token = login.json?.body?.session_token;
  if (login.json?.response !== 'success' || !token) throw new CliError('login refused (not retrying)', EXIT_BACKEND);

  const call = async (path, fields, refusal) => {
    const { json } = await request({ host, method: 'POST', cookie: login.cookies, path, body: form({ ...fields, session_token: token }) });
    if (json?.response !== 'success') throw new CliError(refusal, EXIT_BACKEND);
    return json.body;
  };
  try {
    return await work({
      get: (params) => call('/cgi-bin/api.values.get', { request: params.join(':') }, 'the unit refused the read'),
      post: (fields) => call('/cgi-bin/api.values.post', fields, 'the unit refused the write'),
    });
  } finally {
    await call('/cgi-bin/dologout', {}, 'logout failed').catch(() => {});
  }
}

export async function readParams({ params, ...session }) {
  refuseSecrets(params);
  return withSession(session, ({ get }) => get(params));
}

export async function writeParams({ changes, sipPassword = null, apply = true, ...session }) {
  const params = Object.keys(changes);
  refuseSecrets(params);
  if (!params.length && !sipPassword) throw new CliError('nothing to change', EXIT_USAGE);
  const fields = { ...changes, ...(sipPassword ? { P34: sipPassword } : {}), [apply ? 'apply' : 'update']: '1' };
  return withSession(session, async ({ get, post }) => {
    const previous = params.length ? await get(params) : {};
    await post(fields);
    const result = { applied: apply, previous, sipPasswordSent: Boolean(sipPassword) };
    // The unit can refuse reads while it applies; the write has already succeeded.
    let current;
    try {
      current = params.length ? await get(params) : {};
    } catch {
      return { ...result, current: null, notTaken: null, warning: 'written, but the read-back failed; check with get' };
    }
    return { ...result, current, notTaken: params.filter((p) => current[p] !== changes[p]) };
  });
}

/** `P3=Hall phone` tokens to { P3: 'Hall phone' }. */
export function parseChanges(tokens) {
  return Object.fromEntries(tokens.map((token) => {
    const m = /^(P\d+)=(.*)$/s.exec(token);
    if (!m) throw new CliError(USAGE, EXIT_USAGE);
    return [m[1], m[2]];
  }));
}

export function describe(values, labels) {
  const out = {};
  for (const [p, label] of Object.entries(labels)) if (p in values) out[label] = values[p];
  if (out.sipTransport in TRANSPORT) out.sipTransport = TRANSPORT[out.sipTransport];
  return out;
}

async function run(argv, env) {
  const { subcommand, positional, flags, help } = parseArgv(argv);
  if (help || !['lockouts', 'sip', 'provisioning', 'get', 'set'].includes(subcommand)) throw new CliError(USAGE, EXIT_USAGE);
  if (subcommand === 'get' && (!positional.length || !positional.every((p) => /^P\d+$/.test(p)))) throw new CliError(USAGE, EXIT_USAGE);
  const changes = subcommand === 'set' ? parseChanges(positional) : null;
  if (changes && flags['allow-write'] !== true) throw new CliError('set needs --allow-write as the last argument', EXIT_USAGE);
  if (subcommand !== 'lockouts' && !env.ATA_PW) throw new CliError('set ATA_PW', EXIT_CONFIG);

  const host = await resolveDeviceHost({ hostVar: 'ATA_HOST', deviceVar: 'ATA_DEVICE', port: 443, env })
    .catch((err) => { throw new CliError(err.message, EXIT_CONFIG); });
  if (subcommand === 'lockouts') return lockouts(host);

  const session = { host, user: env.ATA_USER || 'admin', password: env.ATA_PW, force: Boolean(flags.force) };
  if (changes) return writeParams({ ...session, changes, sipPassword: env.ATA_SIP_PW || null, apply: !flags['no-apply'] });
  const values = await readParams({
    ...session,
    params: GROUPS[subcommand] ? Object.keys(GROUPS[subcommand]) : positional,
  });
  return GROUPS[subcommand] ? describe(values, GROUPS[subcommand]) : values;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    printJson(process.stdout, await run(process.argv.slice(2), process.env));
    process.exitCode = EXIT_OK;
  } catch (err) {
    printError(process.stderr, err);
    process.exitCode = Number.isInteger(err.code) ? err.code : EXIT_FAIL;
  }
}
