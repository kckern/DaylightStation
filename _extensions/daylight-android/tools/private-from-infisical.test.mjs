import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Runs the real script against a fake `infisical` on PATH and a fake HOME.
// Every value here is a fake; nothing touches the developer's ~/.android.
const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'private-from-infisical.sh');
const FAKE_TOKEN = 'fake-token-should-never-print';
const PRIVATE = [
  `portal: { host: p.test, token: ${FAKE_TOKEN} }`,
  'piano: { host: pi.test, token: t2 }',
  'shield: { host: s.test, token: t3 }',
  'phone: { host: ph.test, token: t4 }',
  'gametab: { host: g.test, token: t5 }',
  'livingroom-tv: { host: s.test, token: t3 }',
  'placeholders:',
  '  SOME_HOST: x.test',
  '',
].join('\n');
const KEYSTORE_BYTES = Buffer.from('fake-keystore-bytes-0123456789');

let dir;
let home;
let bin;

function writeFakeInfisical({ fail = false } = {}) {
  fs.writeFileSync(path.join(dir, 'private.txt'), PRIVATE);
  fs.writeFileSync(path.join(dir, 'ks.b64'), `${KEYSTORE_BYTES.toString('base64')}\n`);
  const script = `#!/usr/bin/env bash
echo "$@" >> "${dir}/calls.log"
${fail ? 'echo "error: not logged in" >&2; exit 1' : ''}
case "$3" in
  DAYLIGHT_ANDROID_PRIVATE) cat "${dir}/private.txt" ;;
  ANDROID_DEBUG_KEYSTORE_B64) cat "${dir}/ks.b64" ;;
  *) exit 2 ;;
esac
`;
  fs.writeFileSync(path.join(bin, 'infisical'), script, { mode: 0o755 });
}

function run(args, extraEnv = {}) {
  return spawnSync('bash', [SCRIPT, ...args], {
    encoding: 'utf8',
    env: {
      PATH: `${bin}:/usr/bin:/bin`,
      HOME: home,
      TMPDIR: dir,
      INFISICAL_PROJECT_ID: 'fake-project',
      ...extraEnv,
    },
  });
}

// The child command reports what it saw, then the test checks the file is gone.
const PROBE = ['bash', '-c', 'echo "TOKENS=$DAYLIGHT_ANDROID_TOKENS"; stat -f %Lp "$DAYLIGHT_ANDROID_TOKENS" 2>/dev/null || stat -c %a "$DAYLIGHT_ANDROID_TOKENS"; grep -c token "$DAYLIGHT_ANDROID_TOKENS"'];

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pfi-'));
  home = path.join(dir, 'home');
  bin = path.join(dir, 'bin');
  fs.mkdirSync(home);
  fs.mkdirSync(bin);
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('private-from-infisical.sh', () => {
  it('writes a 0600 private file, exports it, runs the command, then removes it', () => {
    writeFakeInfisical();
    const r = run(PROBE);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('loaded 6 device entries');
    const tokensPath = r.stdout.match(/TOKENS=(\S+)/)[1];
    expect(r.stdout).toMatch(/\n600\n/);
    expect(r.stdout).toMatch(/\n6\n/); // six lines with a token, read by the child
    expect(fs.existsSync(tokensPath)).toBe(false);
    expect(r.stdout + r.stderr).not.toContain(FAKE_TOKEN);
    expect(r.stdout + r.stderr).not.toContain(KEYSTORE_BYTES.toString('base64'));

    const calls = fs.readFileSync(path.join(dir, 'calls.log'), 'utf8');
    expect(calls).toContain('--projectId fake-project --env prod --path /home/daylight-android --plain --silent');
  });

  it('restores a missing debug keystore', () => {
    writeFakeInfisical();
    const r = run(['true']);
    expect(r.status).toBe(0);
    const live = path.join(home, '.android', 'debug.keystore');
    expect(fs.readFileSync(live).equals(KEYSTORE_BYTES)).toBe(true);
    expect(fs.statSync(live).mode & 0o777).toBe(0o600);
    expect(r.stdout).toMatch(/restored ~\/.android\/debug.keystore \(file sha256 [0-9a-f]{64}\)/);
  });

  it('leaves a matching keystore alone', () => {
    writeFakeInfisical();
    fs.mkdirSync(path.join(home, '.android'));
    fs.writeFileSync(path.join(home, '.android', 'debug.keystore'), KEYSTORE_BYTES);
    const r = run(['true']);
    expect(r.stdout).toContain('debug.keystore matches');
    expect(fs.existsSync(path.join(home, '.android', '_backups'))).toBe(false);
  });

  it('backs up a different keystore before replacing it', () => {
    writeFakeInfisical();
    fs.mkdirSync(path.join(home, '.android'));
    const old = Buffer.from('some-other-keystore');
    fs.writeFileSync(path.join(home, '.android', 'debug.keystore'), old);
    const r = run(['true']);
    expect(r.status).toBe(0);
    const backups = fs.readdirSync(path.join(home, '.android', '_backups'));
    expect(backups).toHaveLength(1);
    expect(fs.readFileSync(path.join(home, '.android', '_backups', backups[0])).equals(old)).toBe(true);
    expect(fs.readFileSync(path.join(home, '.android', 'debug.keystore')).equals(KEYSTORE_BYTES)).toBe(true);
  });

  it('passes the command exit status through and still cleans up', () => {
    writeFakeInfisical();
    const r = run(['bash', '-c', 'echo "TOKENS=$DAYLIGHT_ANDROID_TOKENS"; exit 7']);
    expect(r.status).toBe(7);
    expect(fs.existsSync(r.stdout.match(/TOKENS=(\S+)/)[1])).toBe(false);
  });

  it('leaves no staged keystore file behind', () => {
    writeFakeInfisical();
    fs.mkdirSync(path.join(home, '.android'));
    fs.writeFileSync(path.join(home, '.android', 'debug.keystore'), Buffer.from('older'));
    expect(run(['true']).status).toBe(0);
    expect(fs.readdirSync(path.join(home, '.android')).sort()).toEqual(['_backups', 'debug.keystore']);
  });

  it('a hangup exits 129 and still removes the private file', () => {
    writeFakeInfisical();
    const r = run(['bash', '-c', 'echo "TOKENS=$DAYLIGHT_ANDROID_TOKENS"; kill -HUP $PPID; sleep 0.2']);
    expect(r.status).toBe(129);
    expect(fs.existsSync(r.stdout.match(/TOKENS=(\S+)/)[1])).toBe(false);
  });

  it('fails without running the command when the CLI cannot read the secret', () => {
    writeFakeInfisical({ fail: true });
    const r = run(['bash', '-c', 'echo RAN']);
    expect(r.status).toBe(1);
    expect(r.stdout).not.toContain('RAN');
    expect(r.stderr).toContain('could not read DAYLIGHT_ANDROID_PRIVATE');
    expect(fs.existsSync(path.join(home, '.android'))).toBe(false);
  });

  it('refuses to run without a project id', () => {
    writeFakeInfisical();
    const r = run(['true'], { INFISICAL_PROJECT_ID: '' });
    expect(r.status).toBe(64);
  });
});
