// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { Writable } from 'node:stream';
import ha from '../../../../tools/cli/commands/ha.mjs';

function makeBuffers() {
  const stdoutChunks = [];
  const stderrChunks = [];
  const stdout = new Writable({ write(c, _e, cb) { stdoutChunks.push(c); cb(); } });
  stdout.read = () => Buffer.concat(stdoutChunks).toString('utf8');
  const stderr = new Writable({ write(c, _e, cb) { stderrChunks.push(c); cb(); } });
  stderr.read = () => Buffer.concat(stderrChunks).toString('utf8');
  return { stdout, stderr };
}

describe('tools/cli/commands/ha', () => {
  describe('state action', () => {
    it('emits JSON for an existing entity', async () => {
      const { stdout, stderr } = makeBuffers();
      const fakeGateway = {
        async getState(id) {
          if (id === 'light.office_main') {
            return {
              entityId: 'light.office_main',
              state: 'off',
              attributes: { friendly_name: 'Office Main' },
              lastChanged: '2026-05-02T00:00:00Z',
            };
          }
          return null;
        },
      };

      const result = await ha.run(
        { subcommand: 'ha', positional: ['state', 'light.office_main'], flags: {}, help: false },
        { stdout, stderr, getHaGateway: async () => fakeGateway },
      );

      expect(result.exitCode).toBe(0);
      const out = JSON.parse(stdout.read().trim());
      expect(out.entity_id).toBe('light.office_main');
      expect(out.state).toBe('off');
      expect(out.attributes.friendly_name).toBe('Office Main');
    });

    it('exits 1 with not_found for a missing entity', async () => {
      const { stdout, stderr } = makeBuffers();
      const fakeGateway = { async getState() { return null; } };

      const result = await ha.run(
        { subcommand: 'ha', positional: ['state', 'light.does_not_exist'], flags: {}, help: false },
        { stdout, stderr, getHaGateway: async () => fakeGateway },
      );

      expect(result.exitCode).toBe(1);
      const err = JSON.parse(stderr.read().trim());
      expect(err.error).toBe('not_found');
      expect(err.entity_id).toBe('light.does_not_exist');
    });

    it('exits 2 (EXIT_USAGE) when entity_id is missing', async () => {
      const { stdout, stderr } = makeBuffers();
      const result = await ha.run(
        { subcommand: 'ha', positional: ['state'], flags: {}, help: false },
        { stdout, stderr, getHaGateway: async () => ({ async getState() { return null; } }) },
      );

      expect(result.exitCode).toBe(2);
      expect(stderr.read()).toMatch(/entity_id/i);
    });

    it('exits 3 (EXIT_CONFIG) when getHaGateway() throws', async () => {
      const { stdout, stderr } = makeBuffers();
      const result = await ha.run(
        { subcommand: 'ha', positional: ['state', 'light.x'], flags: {}, help: false },
        {
          stdout,
          stderr,
          getHaGateway: async () => { throw new Error('integration not configured'); },
        },
      );

      expect(result.exitCode).toBe(3);
      const err = JSON.parse(stderr.read().trim());
      expect(err.error).toBe('config_error');
      expect(err.message).toMatch(/integration not configured/);
    });

    it('test fakes that satisfy the IHomeAutomationGateway port pass isHomeAutomationGateway()', async () => {
      // Sanity check on the port-vs-adapter discipline: a full-shape fake should
      // pass isHomeAutomationGateway. If a future command uses methods other than
      // getState, its test fakes need to implement those too — this test demonstrates
      // the contract and will catch regressions to the port itself.
      const { isHomeAutomationGateway } = await import("../../../../__capabilities/home-control/server/application/ports/IHomeAutomationGateway.mjs");
      const fakeGateway = {
        async getState() { return null; },
        async getStates() { return new Map(); },
        async getHistory() { return new Map(); },
        async listAllStates() { return []; },
        async callService() { return { ok: true }; },
        async activateScene() { return { ok: true }; },
      };
      expect(isHomeAutomationGateway(fakeGateway)).toBe(true);
    });
  });

  describe('unknown action', () => {
    it('exits 2 with usage error', async () => {
      const { stdout, stderr } = makeBuffers();
      const result = await ha.run(
        { subcommand: 'ha', positional: ['fly'], flags: {}, help: false },
        { stdout, stderr, getHaGateway: async () => ({}) },
      );
      expect(result.exitCode).toBe(2);
      expect(stderr.read()).toMatch(/unknown action/i);
    });
  });

  describe('help', () => {
    it('returns exit 0 with usage to stdout when help=true', async () => {
      const { stdout } = makeBuffers();
      const result = await ha.run(
        { subcommand: 'ha', positional: [], flags: {}, help: true },
        { stdout, stderr: makeBuffers().stderr },
      );
      expect(result.exitCode).toBe(0);
      expect(stdout.read()).toMatch(/state/);
    });
  });

  describe('list-areas action', () => {
    it('returns unique areas with device counts', async () => {
      const { stdout, stderr } = makeBuffers();
      const states = [
        { entityId: 'light.office_main', state: 'off', attributes: { area_id: 'office' } },
        { entityId: 'switch.office_fan', state: 'off', attributes: { area_id: 'office' } },
        { entityId: 'light.kitchen_main', state: 'on', attributes: { area_id: 'kitchen' } },
        { entityId: 'sensor.no_area', state: 'on', attributes: {} },
      ];
      const r = await ha.run(
        { subcommand: 'ha', positional: ['list-areas'], flags: {}, help: false },
        { stdout, stderr, getHaGateway: async () => ({ async listAllStates() { return states; } }) },
      );
      expect(r.exitCode).toBe(0);
      const out = JSON.parse(stdout.read().trim());
      expect(out.areas).toEqual(expect.arrayContaining([
        { area_id: 'office', device_count: 2 },
        { area_id: 'kitchen', device_count: 1 },
      ]));
      expect(out.count).toBe(2); // entities without area_id are excluded
    });

    it('returns empty list when no entities have areas', async () => {
      const { stdout, stderr } = makeBuffers();
      const r = await ha.run(
        { subcommand: 'ha', positional: ['list-areas'], flags: {}, help: false },
        { stdout, stderr, getHaGateway: async () => ({ async listAllStates() { return []; } }) },
      );
      expect(r.exitCode).toBe(0);
      const out = JSON.parse(stdout.read().trim());
      expect(out.areas).toEqual([]);
      expect(out.count).toBe(0);
    });

    it('exits 3 when getHaGateway() throws', async () => {
      const { stdout, stderr } = makeBuffers();
      const r = await ha.run(
        { subcommand: 'ha', positional: ['list-areas'], flags: {}, help: false },
        { stdout, stderr, getHaGateway: async () => { throw new Error('not configured'); } },
      );
      expect(r.exitCode).toBe(3);
    });

    it('exits 1 when listAllStates() throws', async () => {
      const { stdout, stderr } = makeBuffers();
      const r = await ha.run(
        { subcommand: 'ha', positional: ['list-areas'], flags: {}, help: false },
        { stdout, stderr, getHaGateway: async () => ({ async listAllStates() { throw new Error('HA timeout'); } }) },
      );
      expect(r.exitCode).toBe(1);
      const err = JSON.parse(stderr.read().trim());
      expect(err.error).toBe('ha_error');
    });
  });

  describe('list-devices action', () => {
    function fakeGateway(states) {
      return { async listAllStates() { return states; } };
    }
    const sample = [
      { entityId: 'light.office_main', state: 'off', attributes: { friendly_name: 'Office Main', area_id: 'office' } },
      { entityId: 'light.kitchen_main', state: 'on', attributes: { friendly_name: 'Kitchen Main', area_id: 'kitchen' } },
      { entityId: 'switch.office_fan', state: 'off', attributes: { friendly_name: 'Office Fan', area_id: 'office' } },
    ];

    it('returns all devices when no filters', async () => {
      const { stdout, stderr } = makeBuffers();
      const r = await ha.run(
        { subcommand: 'ha', positional: ['list-devices'], flags: {}, help: false },
        { stdout, stderr, getHaGateway: async () => fakeGateway(sample) },
      );
      expect(r.exitCode).toBe(0);
      const out = JSON.parse(stdout.read().trim());
      expect(out.devices).toHaveLength(3);
      expect(out.count).toBe(3);
    });

    it('filters by --domain', async () => {
      const { stdout, stderr } = makeBuffers();
      const r = await ha.run(
        { subcommand: 'ha', positional: ['list-devices'], flags: { domain: 'light' }, help: false },
        { stdout, stderr, getHaGateway: async () => fakeGateway(sample) },
      );
      expect(r.exitCode).toBe(0);
      const out = JSON.parse(stdout.read().trim());
      expect(out.devices).toHaveLength(2);
      expect(out.devices.every(d => d.entity_id.startsWith('light.'))).toBe(true);
    });

    it('filters by --area', async () => {
      const { stdout, stderr } = makeBuffers();
      const r = await ha.run(
        { subcommand: 'ha', positional: ['list-devices'], flags: { area: 'office' }, help: false },
        { stdout, stderr, getHaGateway: async () => fakeGateway(sample) },
      );
      expect(r.exitCode).toBe(0);
      const out = JSON.parse(stdout.read().trim());
      expect(out.devices).toHaveLength(2);
    });

    it('combines --domain and --area filters', async () => {
      const { stdout, stderr } = makeBuffers();
      const r = await ha.run(
        { subcommand: 'ha', positional: ['list-devices'], flags: { domain: 'light', area: 'office' }, help: false },
        { stdout, stderr, getHaGateway: async () => fakeGateway(sample) },
      );
      expect(r.exitCode).toBe(0);
      const out = JSON.parse(stdout.read().trim());
      expect(out.devices).toHaveLength(1);
      expect(out.devices[0].entity_id).toBe('light.office_main');
    });

    it('exits 3 when getHaGateway() throws', async () => {
      const { stdout, stderr } = makeBuffers();
      const r = await ha.run(
        { subcommand: 'ha', positional: ['list-devices'], flags: {}, help: false },
        { stdout, stderr, getHaGateway: async () => { throw new Error('not configured'); } },
      );
      expect(r.exitCode).toBe(3);
    });

    it('exits 1 when listAllStates() throws', async () => {
      const { stdout, stderr } = makeBuffers();
      const r = await ha.run(
        { subcommand: 'ha', positional: ['list-devices'], flags: {}, help: false },
        { stdout, stderr, getHaGateway: async () => ({ async listAllStates() { throw new Error('HA timeout'); } }) },
      );
      expect(r.exitCode).toBe(1);
      const err = JSON.parse(stderr.read().trim());
      expect(err.error).toBe('ha_error');
    });
  });

  describe('resolve action', () => {
    const sample = [
      { entityId: 'light.office_main', state: 'off', attributes: { friendly_name: 'Office Main' } },
      { entityId: 'light.living_room_main', state: 'off', attributes: { friendly_name: 'Living Room Main' } },
      { entityId: 'switch.kitchen_fan', state: 'off', attributes: { friendly_name: 'Kitchen Fan' } },
    ];

    it('returns exact friendly_name match', async () => {
      const { stdout, stderr } = makeBuffers();
      const r = await ha.run(
        { subcommand: 'ha', positional: ['resolve', 'Office Main'], flags: {}, help: false },
        { stdout, stderr, getHaGateway: async () => ({ async listAllStates() { return sample; } }) },
      );
      expect(r.exitCode).toBe(0);
      const out = JSON.parse(stdout.read().trim());
      expect(out.entity_id).toBe('light.office_main');
      expect(out.friendly_name).toBe('Office Main');
    });

    it('returns case-insensitive substring match', async () => {
      const { stdout, stderr } = makeBuffers();
      const r = await ha.run(
        { subcommand: 'ha', positional: ['resolve', 'living', 'room'], flags: {}, help: false },
        { stdout, stderr, getHaGateway: async () => ({ async listAllStates() { return sample; } }) },
      );
      expect(r.exitCode).toBe(0);
      const out = JSON.parse(stdout.read().trim());
      expect(out.entity_id).toBe('light.living_room_main');
    });

    it('exits 1 not_found when no match', async () => {
      const { stdout, stderr } = makeBuffers();
      const r = await ha.run(
        { subcommand: 'ha', positional: ['resolve', 'garage'], flags: {}, help: false },
        { stdout, stderr, getHaGateway: async () => ({ async listAllStates() { return sample; } }) },
      );
      expect(r.exitCode).toBe(1);
      const err = JSON.parse(stderr.read().trim());
      expect(err.error).toBe('not_found');
      expect(err.query).toBe('garage');
    });

    it('exits 2 when query missing', async () => {
      const { stdout, stderr } = makeBuffers();
      const r = await ha.run(
        { subcommand: 'ha', positional: ['resolve'], flags: {}, help: false },
        { stdout, stderr, getHaGateway: async () => ({ async listAllStates() { return []; } }) },
      );
      expect(r.exitCode).toBe(2);
      expect(stderr.read()).toMatch(/query/i);
    });
  });

  describe('toggle action', () => {
    function fakeGateway(states) {
      const calls = [];
      return {
        async listAllStates() { return states; },
        async callService(domain, service, data) {
          calls.push({ domain, service, data });
          return { ok: true };
        },
        _calls: calls,
      };
    }
    const sample = [
      { entityId: 'light.office_main', state: 'off', attributes: { friendly_name: 'Office Main' } },
    ];

    it('exits 2 when --allow-write is missing', async () => {
      const { stdout, stderr } = makeBuffers();
      const r = await ha.run(
        { subcommand: 'ha', positional: ['toggle', 'light.office_main', 'on'], flags: {}, help: false },
        { stdout, stderr, getHaGateway: async () => fakeGateway(sample), allowWrite: false },
      );
      expect(r.exitCode).toBe(2);
      const err = JSON.parse(stderr.read().trim());
      expect(err.error).toBe('allow_write_required');
    });

    it('toggles by entity_id when --allow-write is set', async () => {
      const { stdout, stderr } = makeBuffers();
      const gw = fakeGateway(sample);
      const r = await ha.run(
        { subcommand: 'ha', positional: ['toggle', 'light.office_main', 'on'], flags: { 'allow-write': true }, help: false },
        { stdout, stderr, getHaGateway: async () => gw, allowWrite: true, getWriteAuditor: async () => ({ log: async () => {} }) },
      );
      expect(r.exitCode).toBe(0);
      expect(gw._calls).toEqual([{ domain: 'light', service: 'turn_on', data: { entity_id: 'light.office_main' } }]);
    });

    it('toggles by friendly name (resolves via listAllStates)', async () => {
      const { stdout, stderr } = makeBuffers();
      const gw = fakeGateway(sample);
      const r = await ha.run(
        { subcommand: 'ha', positional: ['toggle', 'Office', 'Main', 'off'], flags: { 'allow-write': true }, help: false },
        { stdout, stderr, getHaGateway: async () => gw, allowWrite: true, getWriteAuditor: async () => ({ log: async () => {} }) },
      );
      expect(r.exitCode).toBe(0);
      expect(gw._calls[0]).toEqual({ domain: 'light', service: 'turn_off', data: { entity_id: 'light.office_main' } });
    });

    it('exits 1 not_found if friendly name does not resolve', async () => {
      const { stdout, stderr } = makeBuffers();
      const r = await ha.run(
        { subcommand: 'ha', positional: ['toggle', 'garage', 'on'], flags: { 'allow-write': true }, help: false },
        { stdout, stderr, getHaGateway: async () => fakeGateway(sample), allowWrite: true, getWriteAuditor: async () => ({ log: async () => {} }) },
      );
      expect(r.exitCode).toBe(1);
      const err = JSON.parse(stderr.read().trim());
      expect(err.error).toBe('not_found');
    });

    it('exits 2 if state arg is not on/off', async () => {
      const { stdout, stderr } = makeBuffers();
      const r = await ha.run(
        { subcommand: 'ha', positional: ['toggle', 'light.office_main', 'maybe'], flags: { 'allow-write': true }, help: false },
        { stdout, stderr, getHaGateway: async () => fakeGateway(sample), allowWrite: true, getWriteAuditor: async () => ({ log: async () => {} }) },
      );
      expect(r.exitCode).toBe(2);
      expect(stderr.read()).toMatch(/on.*off/i);
    });

    it('calls audit.log on success', async () => {
      const { stdout, stderr } = makeBuffers();
      const logged = [];
      const r = await ha.run(
        { subcommand: 'ha', positional: ['toggle', 'light.office_main', 'on'], flags: { 'allow-write': true }, help: false },
        {
          stdout, stderr,
          getHaGateway: async () => fakeGateway(sample),
          allowWrite: true,
          getWriteAuditor: async () => ({ log: async (entry) => logged.push(entry) }),
        },
      );
      expect(r.exitCode).toBe(0);
      expect(logged).toHaveLength(1);
      expect(logged[0].command).toBe('ha');
      expect(logged[0].action).toBe('toggle');
    });
  });

  describe('call-service action', () => {
    function fakeGateway() {
      const calls = [];
      return {
        async callService(domain, service, data) {
          calls.push({ domain, service, data });
          return { ok: true, data };
        },
        _calls: calls,
      };
    }

    it('exits 2 without --allow-write', async () => {
      const { stdout, stderr } = makeBuffers();
      const r = await ha.run(
        { subcommand: 'ha', positional: ['call-service', 'light', 'turn_on', 'light.x'], flags: {}, help: false },
        { stdout, stderr, getHaGateway: async () => fakeGateway() },
      );
      expect(r.exitCode).toBe(2);
      const err = JSON.parse(stderr.read().trim());
      expect(err.error).toBe('allow_write_required');
    });

    it('exits 2 when domain or service missing', async () => {
      const { stdout, stderr } = makeBuffers();
      const r = await ha.run(
        { subcommand: 'ha', positional: ['call-service', 'light'], flags: { 'allow-write': true }, help: false },
        { stdout, stderr, allowWrite: true, getHaGateway: async () => fakeGateway() },
      );
      expect(r.exitCode).toBe(2);
    });

    it('calls gateway.callService(domain, service, data) with merged entity_id', async () => {
      const { stdout, stderr } = makeBuffers();
      const gw = fakeGateway();
      const r = await ha.run(
        { subcommand: 'ha', positional: ['call-service', 'light', 'turn_on', 'light.x'], flags: { 'allow-write': true }, help: false },
        { stdout, stderr, allowWrite: true, getHaGateway: async () => gw, getWriteAuditor: async () => ({ log: async () => {} }) },
      );
      expect(r.exitCode).toBe(0);
      expect(gw._calls).toEqual([{ domain: 'light', service: 'turn_on', data: { entity_id: 'light.x' } }]);
    });

    it('parses --data JSON and merges with entity_id', async () => {
      const { stdout, stderr } = makeBuffers();
      const gw = fakeGateway();
      const r = await ha.run(
        {
          subcommand: 'ha',
          positional: ['call-service', 'light', 'turn_on', 'light.x'],
          flags: { 'allow-write': true, data: '{"brightness":128}' },
          help: false,
        },
        { stdout, stderr, allowWrite: true, getHaGateway: async () => gw, getWriteAuditor: async () => ({ log: async () => {} }) },
      );
      expect(r.exitCode).toBe(0);
      expect(gw._calls[0].data).toEqual({ entity_id: 'light.x', brightness: 128 });
    });

    it('exits 2 when --data is not valid JSON', async () => {
      const { stdout, stderr } = makeBuffers();
      const r = await ha.run(
        {
          subcommand: 'ha',
          positional: ['call-service', 'light', 'turn_on'],
          flags: { 'allow-write': true, data: 'not-json' },
          help: false,
        },
        { stdout, stderr, allowWrite: true, getHaGateway: async () => fakeGateway() },
      );
      expect(r.exitCode).toBe(2);
      expect(stderr.read()).toMatch(/json/i);
    });
  });
});
