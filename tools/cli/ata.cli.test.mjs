import { describe, it, expect } from 'vitest';
import { readParams, writeParams, parseChanges, describe as label } from './ata.cli.mjs';

function fakeUnit({ locked = 'false', invalid = '0', loginOk = true } = {}) {
  const calls = [];
  const request = async ({ path, body }) => {
    calls.push({ path, body });
    if (path.endsWith('get_lockouts')) return { json: { results: [{ locked, remain: '0', accessattempt: '5', invalidattempt: invalid }] } };
    if (path.endsWith('dologin')) return { json: loginOk ? { response: 'success', body: { session_token: 't' } } : { response: 'error' }, cookies: 'session_id=s' };
    if (path.endsWith('values.get')) return { json: { response: 'success', body: { P47: 'sip.example.test' } } };
    return { json: { response: 'success' } };
  };
  return { calls, request, paths: () => calls.map((c) => c.path.split('/').pop()) };
}

const base = { host: '192.0.2.9:443', user: 'admin', password: 'pw', params: ['P47'] };

describe('readParams', () => {
  it('logs in once, reads, and logs out', async () => {
    const unit = fakeUnit();
    await expect(readParams({ ...base, request: unit.request })).resolves.toEqual({ P47: 'sip.example.test' });
    expect(unit.paths()).toEqual(['api-get_lockouts', 'dologin', 'api.values.get', 'dologout']);
  });

  it('does not log in while locked, even with force', async () => {
    const unit = fakeUnit({ locked: 'true' });
    await expect(readParams({ ...base, force: true, request: unit.request })).rejects.toThrow(/locked/);
    expect(unit.paths()).toEqual(['api-get_lockouts']);
  });

  it('does not log in after a counted failure unless forced', async () => {
    const unit = fakeUnit({ invalid: '2' });
    await expect(readParams({ ...base, request: unit.request })).rejects.toThrow(/failed login/);
    expect(unit.paths()).toEqual(['api-get_lockouts']);
  });

  it('never retries a refused password', async () => {
    const unit = fakeUnit({ loginOk: false });
    await expect(readParams({ ...base, request: unit.request })).rejects.toThrow(/refused/);
    expect(unit.paths().filter((p) => p === 'dologin')).toHaveLength(1);
  });

  it('refuses to read password parameters', async () => {
    const unit = fakeUnit();
    await expect(readParams({ ...base, params: ['P34'], request: unit.request })).rejects.toThrow(/password parameter/);
    expect(unit.calls).toHaveLength(0);
  });
});

describe('describe', () => {
  it('names parameters and the transport', () => {
    expect(label({ P47: 'sip.example.test', P130: '2' }, { P47: 'sipServer', P130: 'sipTransport' }))
      .toEqual({ sipServer: 'sip.example.test', sipTransport: 'TLS' });
  });
});

describe('writeParams', () => {
  const session = { host: '192.0.2.9:443', user: 'admin', password: 'pw' };

  it('reads before and after, posting only the changes with apply=1', async () => {
    const unit = fakeUnit();
    const out = await writeParams({ ...session, changes: { P47: 'pbx.example.test' }, request: unit.request });
    expect(unit.paths()).toEqual(['api-get_lockouts', 'dologin', 'api.values.get', 'api.values.post', 'api.values.get', 'dologout']);
    expect(Object.fromEntries(new URLSearchParams(unit.calls[3].body))).toEqual({ P47: 'pbx.example.test', apply: '1', session_token: 't' });
    expect(out.previous).toEqual({ P47: 'sip.example.test' });
    expect(out.notTaken).toEqual(['P47']);
  });

  it('still reports the previous values when the read-back fails', async () => {
    const unit = fakeUnit();
    let reads = 0;
    const request = async (req) => (req.path.endsWith('values.get') && ++reads > 1 ? { json: { response: 'error' } } : unit.request(req));
    const out = await writeParams({ ...session, changes: { P47: 'x' }, request });
    expect(out).toMatchObject({ previous: { P47: 'sip.example.test' }, current: null });
    expect(out.warning).toMatch(/written/);
  });

  it('saves without applying, and never echoes the SIP password', async () => {
    const unit = fakeUnit();
    const out = await writeParams({ ...session, changes: {}, sipPassword: 's3cret', apply: false, request: unit.request });
    expect(Object.fromEntries(new URLSearchParams(unit.calls[2].body))).toEqual({ P34: 's3cret', update: '1', session_token: 't' });
    expect(JSON.stringify(out)).not.toContain('s3cret');
  });

  it('refuses a password parameter before contacting the unit', async () => {
    const unit = fakeUnit();
    await expect(writeParams({ ...session, changes: { P2: 'x' }, request: unit.request })).rejects.toThrow(/password parameter/);
    expect(unit.calls).toHaveLength(0);
  });
});

describe('parseChanges', () => {
  it('keeps spaces and = inside a value', () => {
    expect(parseChanges(['P3=Hall phone', 'P47=a=b'])).toEqual({ P3: 'Hall phone', P47: 'a=b' });
  });
});
