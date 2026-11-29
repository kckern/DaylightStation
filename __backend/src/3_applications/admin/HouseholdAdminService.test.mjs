/**
 * HouseholdAdminService — the admin writes behind /api/v1/admin/household.
 *
 * Driven over the REAL YamlAdminConfigStore on a temp data root, so every
 * assertion reads what actually landed on disk: household/household.yml,
 * users/<name>/profile.yml, users/<name>/auth/login.yml and
 * household/hardware/devices.yml. Nothing is faked but the directory.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import yaml from 'js-yaml';
import { HouseholdAdminService } from './HouseholdAdminService.mjs';
import { YamlAdminConfigStore } from '#adapters/persistence/yaml/YamlAdminConfigStore.mjs';
import { ValidationError, NotFoundError, ConflictError } from '#apps/common/errors/SemanticErrors.mjs';

const silentLogger = { debug() {}, info() {}, warn() {}, error() {} };

let root;
let service;

const file = (rel) => path.join(root, rel);
const readYaml = (rel) => yaml.load(fs.readFileSync(file(rel), 'utf8'));
function writeYaml(rel, value) {
  fs.mkdirSync(path.dirname(file(rel)), { recursive: true });
  fs.writeFileSync(file(rel), yaml.dump(value));
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'household-admin-'));
  writeYaml('household/household.yml', {
    household_id: 'hh-test',
    name: 'Test Household',
    head: 'learner-a',
    users: ['learner-a', 'learner-b'],
    timezone: 'America/Los_Angeles',
  });
  writeYaml('users/learner-a/profile.yml', { version: '1.0', username: 'learner-a', display_name: 'Learner A', type: 'adult' });
  writeYaml('users/learner-a/auth/login.yml', { password_hash: '$2b$10$abc', invited_at: '2026-01-02', invited_by: 'learner-b', last_login: '2026-11-28T09:00:00Z' });
  writeYaml('household/hardware/devices.yml', {
    daylightHost: 'http://daylight.test',
    devices: {
      'office-tv': { type: 'linux-pc', content_control: { topic: 'office' } },
      'garage-display': { type: 'linux-pc' },
    },
  });
  service = new HouseholdAdminService({ configStore: new YamlAdminConfigStore({ dataRoot: root }), logger: silentLogger });
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe('construction', () => {
  it('requires a config store', () => {
    expect(() => new HouseholdAdminService({})).toThrow(/configStore/);
  });
});

describe('household', () => {
  it('reads the household and every member profile, with a fallback for a missing one', () => {
    const { household, members } = service.getHousehold();
    expect(household.name).toBe('Test Household');
    expect(members).toEqual([
      { version: '1.0', username: 'learner-a', display_name: 'Learner A', type: 'adult' },
      { username: 'learner-b', display_name: 'learner-b' },
    ]);
  });

  it('updates only name, head and apps, and keeps every other household field', () => {
    service.updateHousehold({ name: 'Renamed', head: 'learner-b', apps: { fitness: true }, users: [], household_id: 'hijack' });
    const saved = readYaml('household/household.yml');
    expect(saved).toEqual({
      household_id: 'hh-test',
      name: 'Renamed',
      head: 'learner-b',
      apps: { fitness: true },
      users: ['learner-a', 'learner-b'],
      timezone: 'America/Los_Angeles',
    });
  });

  it('leaves fields it was not given untouched', () => {
    service.updateHousehold({ name: 'Only name' });
    expect(readYaml('household/household.yml')).toMatchObject({ name: 'Only name', head: 'learner-a' });
  });

  it('works on a data root with no household file yet', () => {
    fs.rmSync(file('household/household.yml'));
    expect(service.getHousehold()).toEqual({ household: {}, members: [] });
  });
});

describe('members', () => {
  it('creates a profile and adds the member to the household list', () => {
    const profile = service.createMember({ username: 'learner-c', display_name: 'Learner C', type: 'child', birthyear: 2018, group: 'kids' });
    expect(profile).toEqual({ version: '1.0', username: 'learner-c', household_id: 'hh-test', display_name: 'Learner C', type: 'child', birthyear: 2018, group: 'kids' });
    expect(readYaml('users/learner-c/profile.yml')).toEqual(profile);
    expect(readYaml('household/household.yml').users).toEqual(['learner-a', 'learner-b', 'learner-c']);
  });

  it('does not copy fields outside the profile vocabulary', () => {
    service.createMember({ username: 'learner-c', password_hash: 'x', role: 'admin' });
    expect(readYaml('users/learner-c/profile.yml')).toEqual({ version: '1.0', username: 'learner-c', household_id: 'hh-test' });
  });

  it.each([
    [{}, /required/],
    [{ username: 42 }, /required/],
    [{ username: '../../system/config/system' }, /alphanumeric/],
    [{ username: 'a/b' }, /alphanumeric/],
    [{ username: 'name with space' }, /alphanumeric/],
    [{ username: 'dot.name' }, /alphanumeric/],
  ])('refuses a bad username %j and writes nothing', (body, message) => {
    const before = fs.readFileSync(file('household/household.yml'), 'utf8');
    expect(() => service.createMember(body)).toThrow(ValidationError);
    expect(() => service.createMember(body)).toThrow(message);
    expect(fs.readFileSync(file('household/household.yml'), 'utf8')).toBe(before);
    expect(fs.existsSync(file('system'))).toBe(false);
  });

  it('refuses a member who already exists, without touching their profile', () => {
    const before = fs.readFileSync(file('users/learner-a/profile.yml'), 'utf8');
    expect(() => service.createMember({ username: 'learner-a', display_name: 'Other' })).toThrow(ConflictError);
    expect(fs.readFileSync(file('users/learner-a/profile.yml'), 'utf8')).toBe(before);
  });

  it('reads a member with an auth status derived from login data, never the hash itself', () => {
    const { member, authStatus } = service.getMember('learner-a');
    expect(member.display_name).toBe('Learner A');
    expect(authStatus).toEqual({ hasPassword: true, invitedAt: '2026-01-02', invitedBy: 'learner-b', lastLogin: '2026-11-28T09:00:00Z' });
    expect(JSON.stringify({ member, authStatus })).not.toContain('$2b$');
  });

  it('reports a member with no login file as having no password', () => {
    writeYaml('users/learner-b/profile.yml', { username: 'learner-b' });
    expect(service.getMember('learner-b').authStatus).toEqual({ hasPassword: false, invitedAt: null, invitedBy: null, lastLogin: null });
  });

  it('tells a non-member from a member whose profile is missing', () => {
    expect(() => service.getMember('stranger')).toThrow(/not found in household/);
    expect(() => service.getMember('learner-b')).toThrow(/Profile for "learner-b" not found/);
    expect(() => service.getMember('stranger')).toThrow(NotFoundError);
  });

  it('refuses a traversal-shaped username on every member route', () => {
    for (const call of [
      () => service.getMember('../learner-a'),
      () => service.updateMember('..', { display_name: 'x' }),
      () => service.deleteMember('learner-a/..'),
    ]) expect(call).toThrow(ValidationError);
  });

  it('updates a profile but never its username', () => {
    const updated = service.updateMember('learner-a', { display_name: 'A.', username: 'someone-else', email: 'a@example.test' });
    expect(updated).toMatchObject({ username: 'learner-a', display_name: 'A.', email: 'a@example.test', type: 'adult' });
    expect(readYaml('users/learner-a/profile.yml')).toEqual(updated);
    expect(fs.existsSync(file('users/someone-else'))).toBe(false);
  });

  it('refuses to update a non-member', () => {
    expect(() => service.updateMember('stranger', { display_name: 'x' })).toThrow(NotFoundError);
    expect(fs.existsSync(file('users/stranger'))).toBe(false);
  });

  it('removes a member from the household but keeps their profile on disk', () => {
    expect(service.deleteMember('learner-a')).toEqual({ username: 'learner-a' });
    expect(readYaml('household/household.yml').users).toEqual(['learner-b']);
    expect(fs.existsSync(file('users/learner-a/profile.yml'))).toBe(true);
    expect(() => service.deleteMember('learner-a')).toThrow(NotFoundError);
  });
});

describe('devices', () => {
  it('lists devices with their ids', () => {
    expect(service.listDevices()).toEqual([
      { id: 'office-tv', type: 'linux-pc', content_control: { topic: 'office' } },
      { id: 'garage-display', type: 'linux-pc' },
    ]);
  });

  it('adds a device and keeps the rest of devices.yml, including its top-level settings', () => {
    const created = service.createDevice({ id: 'portal', type: 'android-tablet', content_control: { provider: 'fully-kiosk' } });
    expect(created).toEqual({ id: 'portal', type: 'android-tablet', content_control: { provider: 'fully-kiosk' } });
    const saved = readYaml('household/hardware/devices.yml');
    expect(saved.daylightHost).toBe('http://daylight.test');
    expect(Object.keys(saved.devices)).toEqual(['office-tv', 'garage-display', 'portal']);
    // The id is the map key, not a field inside the device.
    expect(saved.devices.portal).toEqual({ type: 'android-tablet', content_control: { provider: 'fully-kiosk' } });
  });

  it.each([
    [{ type: 'x' }, /"id" is required/],
    [{ id: 'bad id', type: 'x' }, /alphanumeric/],
    [{ id: '../escape', type: 'x' }, /alphanumeric/],
    [{ id: 'ok' }, /"type" is required/],
    [{ id: 'ok', type: 7 }, /"type" is required/],
  ])('refuses a bad device %j', (body, message) => {
    expect(() => service.createDevice(body)).toThrow(message);
    expect(Object.keys(readYaml('household/hardware/devices.yml').devices)).toEqual(['office-tv', 'garage-display']);
  });

  it('refuses a duplicate device id', () => {
    expect(() => service.createDevice({ id: 'office-tv', type: 'other' })).toThrow(ConflictError);
    expect(readYaml('household/hardware/devices.yml').devices['office-tv'].type).toBe('linux-pc');
  });

  it('reads one device', () => {
    expect(service.getDevice('garage-display')).toEqual({ id: 'garage-display', type: 'linux-pc' });
    expect(() => service.getDevice('nope')).toThrow(NotFoundError);
    expect(() => service.getDevice('../x')).toThrow(ValidationError);
  });

  it('updates a device but never its id, and keeps the file top-level settings', () => {
    const updated = service.updateDevice('office-tv', { id: 'renamed', location: 'office', type: 'linux-pc' });
    expect(updated).toEqual({ id: 'office-tv', type: 'linux-pc', content_control: { topic: 'office' }, location: 'office' });
    const saved = readYaml('household/hardware/devices.yml');
    expect(saved.devices['office-tv']).toEqual({ type: 'linux-pc', content_control: { topic: 'office' }, location: 'office' });
    expect(saved.devices.renamed).toBeUndefined();
    expect(saved.daylightHost).toBe('http://daylight.test');
  });

  it('deletes a device and keeps the file top-level settings', () => {
    expect(service.deleteDevice('garage-display')).toEqual({ id: 'garage-display' });
    const saved = readYaml('household/hardware/devices.yml');
    expect(Object.keys(saved.devices)).toEqual(['office-tv']);
    expect(saved.daylightHost).toBe('http://daylight.test');
    expect(() => service.deleteDevice('garage-display')).toThrow(NotFoundError);
  });

  it('creates devices.yml when the household has none yet', () => {
    fs.rmSync(file('household/hardware/devices.yml'));
    expect(service.listDevices()).toEqual([]);
    service.createDevice({ id: 'first', type: 'shield-tv' });
    expect(readYaml('household/hardware/devices.yml')).toEqual({ devices: { first: { type: 'shield-tv' } } });
  });

  it('treats a device declared with an empty body as existing', () => {
    // `office-tv:` with nothing under it is valid YAML and loads as null.
    fs.writeFileSync(file('household/hardware/devices.yml'), 'devices:\n  bare-device:\n');
    expect(service.getDevice('bare-device')).toEqual({ id: 'bare-device' });
    expect(() => service.createDevice({ id: 'bare-device', type: 'x' })).toThrow(ConflictError);
  });

  it.each(['constructor', 'toString', 'hasOwnProperty', '__proto__'])(
    'does not mistake the inherited name %s for a registered device',
    (id) => {
      expect(() => service.getDevice(id)).toThrow(NotFoundError);
      expect(() => service.updateDevice(id, { type: 'x' })).toThrow(NotFoundError);
      expect(() => service.deleteDevice(id)).toThrow(NotFoundError);
      const created = service.createDevice({ id, type: 'linux-pc' });
      expect(created).toEqual({ id, type: 'linux-pc' });
      expect(Object.keys(readYaml('household/hardware/devices.yml').devices)).toContain(id);
      expect(service.getDevice(id)).toEqual({ id, type: 'linux-pc' });
    },
  );
});
