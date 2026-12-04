// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { Writable } from 'node:stream';
import finance from "../../../../__app_modules/money/finance/cli/finance.mjs";

function makeBuffers() {
  const stdoutChunks = [];
  const stderrChunks = [];
  const stdout = new Writable({ write(c, _e, cb) { stdoutChunks.push(c); cb(); } });
  stdout.read = () => Buffer.concat(stdoutChunks).toString('utf8');
  const stderr = new Writable({ write(c, _e, cb) { stderrChunks.push(c); cb(); } });
  stderr.read = () => Buffer.concat(stderrChunks).toString('utf8');
  return { stdout, stderr };
}

describe('tools/cli/commands/finance', () => {
  describe('accounts action', () => {
    it('emits JSON with accounts array and a total balance', async () => {
      const { stdout, stderr } = makeBuffers();
      const fakeBuxfer = {
        async getAccounts() {
          return [
            { id: 732539, name: 'Fidelity', balance: 12345.67 },
            { id: 732537, name: 'Capital One', balance: -250.00 },
          ];
        },
      };

      const result = await finance.run(
        { subcommand: 'finance', positional: ['accounts'], flags: {}, help: false },
        { stdout, stderr, getFinance: async () => fakeBuxfer },
      );

      expect(result.exitCode).toBe(0);
      const out = JSON.parse(stdout.read().trim());
      expect(out.accounts).toHaveLength(2);
      expect(out.count).toBe(2);
      expect(out.total).toBeCloseTo(12095.67, 2);
      expect(out.accounts[0].name).toBe('Fidelity');
    });

    it('returns empty array when adapter returns nothing', async () => {
      const { stdout, stderr } = makeBuffers();
      const fakeBuxfer = { async getAccounts() { return []; } };

      const result = await finance.run(
        { subcommand: 'finance', positional: ['accounts'], flags: {}, help: false },
        { stdout, stderr, getFinance: async () => fakeBuxfer },
      );

      expect(result.exitCode).toBe(0);
      const out = JSON.parse(stdout.read().trim());
      expect(out.accounts).toEqual([]);
      expect(out.count).toBe(0);
      expect(out.total).toBe(0);
    });

    it('exits 3 (EXIT_CONFIG) when getFinance() throws', async () => {
      const { stdout, stderr } = makeBuffers();
      const result = await finance.run(
        { subcommand: 'finance', positional: ['accounts'], flags: {}, help: false },
        { stdout, stderr, getFinance: async () => { throw new Error('Buxfer credentials missing'); } },
      );
      expect(result.exitCode).toBe(3);
      const err = JSON.parse(stderr.read().trim());
      expect(err.error).toBe('config_error');
      expect(err.message).toMatch(/credentials/);
    });

    it('exits 1 (EXIT_FAIL) when adapter throws (auth or API failure)', async () => {
      const { stdout, stderr } = makeBuffers();
      const fakeBuxfer = { async getAccounts() { throw new Error('401 Unauthorized'); } };

      const result = await finance.run(
        { subcommand: 'finance', positional: ['accounts'], flags: {}, help: false },
        { stdout, stderr, getFinance: async () => fakeBuxfer },
      );
      expect(result.exitCode).toBe(1);
      const err = JSON.parse(stderr.read().trim());
      expect(err.error).toMatch(/buxfer_error|401/i);
    });
  });

  describe('help', () => {
    it('returns exit 0 with usage to stdout when help=true', async () => {
      const { stdout } = makeBuffers();
      const result = await finance.run(
        { subcommand: 'finance', positional: [], flags: {}, help: true },
        { stdout, stderr: makeBuffers().stderr },
      );
      expect(result.exitCode).toBe(0);
      expect(stdout.read()).toMatch(/accounts/);
    });
  });

  describe('balance action', () => {
    const accounts = [
      { id: 732539, name: 'Fidelity', balance: 12345.67 },
      { id: 732537, name: 'Capital One', balance: -250.00 },
      { id: 1489884, name: 'Payroll', balance: 0 },
    ];

    it('returns exact-name match', async () => {
      const { stdout, stderr } = makeBuffers();
      const r = await finance.run(
        { subcommand: 'finance', positional: ['balance', 'Fidelity'], flags: {}, help: false },
        { stdout, stderr, getFinance: async () => ({ async getAccounts() { return accounts; } }) },
      );
      expect(r.exitCode).toBe(0);
      const out = JSON.parse(stdout.read().trim());
      expect(out.account.name).toBe('Fidelity');
      expect(out.account.balance).toBe(12345.67);
    });

    it('returns case-insensitive substring match', async () => {
      const { stdout, stderr } = makeBuffers();
      const r = await finance.run(
        { subcommand: 'finance', positional: ['balance', 'capital'], flags: {}, help: false },
        { stdout, stderr, getFinance: async () => ({ async getAccounts() { return accounts; } }) },
      );
      expect(r.exitCode).toBe(0);
      const out = JSON.parse(stdout.read().trim());
      expect(out.account.name).toBe('Capital One');
    });

    it('exits 1 not_found when no match', async () => {
      const { stdout, stderr } = makeBuffers();
      const r = await finance.run(
        { subcommand: 'finance', positional: ['balance', 'nonexistent'], flags: {}, help: false },
        { stdout, stderr, getFinance: async () => ({ async getAccounts() { return accounts; } }) },
      );
      expect(r.exitCode).toBe(1);
      const err = JSON.parse(stderr.read().trim());
      expect(err.error).toBe('not_found');
      expect(err.name).toBe('nonexistent');
    });

    it('exits 2 when name arg missing', async () => {
      const { stdout, stderr } = makeBuffers();
      const r = await finance.run(
        { subcommand: 'finance', positional: ['balance'], flags: {}, help: false },
        { stdout, stderr, getFinance: async () => ({ async getAccounts() { return []; } }) },
      );
      expect(r.exitCode).toBe(2);
      expect(stderr.read()).toMatch(/name/i);
    });
  });

  describe('transactions action', () => {
    const txns = [
      { id: 1, date: '2026-04-01', amount: -50, description: 'Safeway', tagNames: ['Groceries'] },
      { id: 2, date: '2026-04-15', amount: -200, description: 'Costco', tagNames: ['Groceries'] },
    ];

    it('passes date range and filters to adapter and returns array', async () => {
      const { stdout, stderr } = makeBuffers();
      let captured;
      const fakeBuxfer = {
        async getTransactions(opts) {
          captured = opts;
          return txns;
        },
      };
      const r = await finance.run(
        {
          subcommand: 'finance',
          positional: ['transactions'],
          flags: { from: '2026-04-01', to: '2026-04-30', account: 'Fidelity', tag: 'Groceries' },
          help: false,
        },
        { stdout, stderr, getFinance: async () => fakeBuxfer },
      );
      expect(r.exitCode).toBe(0);
      expect(captured).toEqual({
        startDate: '2026-04-01',
        endDate: '2026-04-30',
        accounts: 'Fidelity',
        tagName: 'Groceries',
      });
      const out = JSON.parse(stdout.read().trim());
      expect(out.transactions).toHaveLength(2);
      expect(out.count).toBe(2);
    });

    it('works without filters (all defaults to adapter)', async () => {
      const { stdout, stderr } = makeBuffers();
      const r = await finance.run(
        { subcommand: 'finance', positional: ['transactions'], flags: {}, help: false },
        { stdout, stderr, getFinance: async () => ({ async getTransactions() { return []; } }) },
      );
      expect(r.exitCode).toBe(0);
      const out = JSON.parse(stdout.read().trim());
      expect(out.transactions).toEqual([]);
    });

    it('exits 1 when adapter throws', async () => {
      const { stdout, stderr } = makeBuffers();
      const r = await finance.run(
        { subcommand: 'finance', positional: ['transactions'], flags: { from: '2026-04-01' }, help: false },
        { stdout, stderr, getFinance: async () => ({ async getTransactions() { throw new Error('rate-limited'); } }) },
      );
      expect(r.exitCode).toBe(1);
      const err = JSON.parse(stderr.read().trim());
      expect(err.error).toBe('buxfer_error');
    });
  });

  describe('--direct flag routing', () => {
    it('uses getFinanceDirect when --direct is set', async () => {
      const { stdout, stderr } = makeBuffers();
      let directCalled = false;
      let normalCalled = false;
      const fakeBuxfer = {
        async getAccounts() { return [{ id: 1, name: 'X', balance: 100 }]; },
      };
      const result = await finance.run(
        { subcommand: 'finance', positional: ['accounts'], flags: { direct: true }, help: false },
        {
          stdout, stderr,
          getFinance: async () => { normalCalled = true; return fakeBuxfer; },
          getFinanceDirect: async () => { directCalled = true; return fakeBuxfer; },
        },
      );
      expect(result.exitCode).toBe(0);
      expect(directCalled).toBe(true);
      expect(normalCalled).toBe(false);
    });

    it('uses getFinance (not direct) when --direct is absent', async () => {
      const { stdout, stderr } = makeBuffers();
      let directCalled = false;
      let normalCalled = false;
      const fakeBuxfer = { async getAccounts() { return []; } };
      await finance.run(
        { subcommand: 'finance', positional: ['accounts'], flags: {}, help: false },
        {
          stdout, stderr,
          getFinance: async () => { normalCalled = true; return fakeBuxfer; },
          getFinanceDirect: async () => { directCalled = true; return fakeBuxfer; },
        },
      );
      expect(normalCalled).toBe(true);
      expect(directCalled).toBe(false);
    });

    it('--direct also routes balance and transactions actions', async () => {
      const { stdout, stderr } = makeBuffers();
      let directCalls = 0;
      const fakeBuxfer = {
        async getAccounts() { return [{ id: 1, name: 'Fidelity', balance: 100 }]; },
        async getTransactions() { return []; },
      };
      const getFinanceDirect = async () => { directCalls++; return fakeBuxfer; };

      await finance.run(
        { subcommand: 'finance', positional: ['balance', 'Fidelity'], flags: { direct: true }, help: false },
        { stdout, stderr, getFinanceDirect, getFinance: async () => { throw new Error('should not be called'); } },
      );
      await finance.run(
        { subcommand: 'finance', positional: ['transactions'], flags: { direct: true }, help: false },
        { stdout, stderr: makeBuffers().stderr, getFinanceDirect, getFinance: async () => { throw new Error('should not be called'); } },
      );

      expect(directCalls).toBe(2);
    });
  });

  describe('refresh action', () => {
    it('exits 2 without --allow-write', async () => {
      const { stdout, stderr } = makeBuffers();
      const r = await finance.run(
        { subcommand: 'finance', positional: ['refresh'], flags: {}, help: false },
        { stdout, stderr, allowWrite: false },
      );
      expect(r.exitCode).toBe(2);
      const err = JSON.parse(stderr.read().trim());
      expect(err.error).toBe('allow_write_required');
    });

    it('POSTs to /api/v1/finance/refresh and returns ok on 200', async () => {
      const { stdout, stderr } = makeBuffers();
      let captured;
      const fakeFetch = async (url, opts) => {
        captured = { url, method: opts?.method, headers: opts?.headers, body: opts?.body };
        return { ok: true, status: 200, async json() { return { refreshed: true, accounts: 17 }; } };
      };
      const r = await finance.run(
        { subcommand: 'finance', positional: ['refresh'], flags: { 'allow-write': true }, help: false },
        { stdout, stderr, fetch: fakeFetch, allowWrite: true, getWriteAuditor: async () => ({ log: async () => {} }) },
      );
      expect(r.exitCode).toBe(0);
      expect(captured.url).toMatch(/\/api\/v1\/finance\/refresh$/);
      expect(captured.method).toBe('POST');
      expect(captured.headers).toEqual({ 'content-type': 'application/json' });
      expect(captured.body).toBe('{}');
      const out = JSON.parse(stdout.read().trim());
      expect(out.ok).toBe(true);
      expect(out.refreshed).toBe(true);
    });

    it('exits 4 if backend unreachable', async () => {
      const { stdout, stderr } = makeBuffers();
      const fakeFetch = async () => { throw new Error('ECONNREFUSED'); };
      const r = await finance.run(
        { subcommand: 'finance', positional: ['refresh'], flags: { 'allow-write': true }, help: false },
        { stdout, stderr, fetch: fakeFetch, allowWrite: true, getWriteAuditor: async () => ({ log: async () => {} }) },
      );
      expect(r.exitCode).toBe(4);
      const err = JSON.parse(stderr.read().trim());
      expect(err.error).toBe('backend_unreachable');
    });
  });
});
