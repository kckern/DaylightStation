#!/usr/bin/env node
/**
 * Economy market CLI — offline checks against the household data tree.
 *
 * Usage:
 *   node __app_modules/money/economy/cli/market.cli.mjs plan            migration plan: per child, the legacy and
 *                                                   journal balance per currency and every difference
 *   node __app_modules/money/economy/cli/market.cli.mjs validate        resolve and validate the `market:` config block
 *
 * Reads $DAYLIGHT_DATA_PATH or $DAYLIGHT_BASE_PATH/data. Writes nothing: the
 * plan folds the per-user ledgers into an in-memory journal. Apply the
 * migration through the running server (POST /api/v1/economy/market/parent/migration).
 */
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import yaml from 'js-yaml';
import { YamlEconomyDatastore } from '../server/adapters/persistence/YamlEconomyDatastore.mjs';
import { YamlMarketStore } from '../server/adapters/persistence/YamlMarketStore.mjs';
import { MarketLedger } from '../server/application/market/MarketLedger.mjs';
import { LegacyLedgerMigration } from '../server/application/market/LegacyLedgerMigration.mjs';
import { resolveMarketConfig } from '../server/domain/market/config.mjs';

const dataDir = process.env.DAYLIGHT_DATA_PATH || (process.env.DAYLIGHT_BASE_PATH && path.join(process.env.DAYLIGHT_BASE_PATH, 'data'));
if (!dataDir) { process.stderr.write('Set DAYLIGHT_BASE_PATH or DAYLIGHT_DATA_PATH\n'); process.exit(2); }

const readYaml = (f) => (fs.existsSync(f) ? yaml.load(fs.readFileSync(f, 'utf8')) : null);
const economyConfig = readYaml(path.join(dataDir, 'household', 'economy', 'config.yml')) || {};
const users = fs.readdirSync(path.join(dataDir, 'users')).filter((u) => fs.existsSync(path.join(dataDir, 'users', u, 'profile.yml')));
const configService = {
  getUserProfile: (id) => (users.includes(id) ? { id } : null),
  getUserDir: (id) => path.join(dataDir, 'users', id),
};

const cmd = process.argv[2] || 'plan';
const resolved = resolveMarketConfig(economyConfig.market || { mode: 'off', currencies: { silver: { precision: 0 }, gold: { precision: 6 }, gems: { precision: 0 } } });

if (cmd === 'validate') {
  process.stdout.write(`${JSON.stringify({ valid: resolved.valid, mode: resolved.config.mode, errors: resolved.errors, defaultsUsed: resolved.defaultsUsed }, null, 2)}\n`);
  process.exit(resolved.valid ? 0 : 1);
}

if (cmd === 'plan') {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'market-plan-'));
  const ledger = new MarketLedger({ store: new YamlMarketStore({ baseDir: scratch }), getConfig: () => resolved });
  const migration = new LegacyLedgerMigration({ legacyDatastore: new YamlEconomyDatastore({ configService }), ledger, listUsers: () => users });
  const plan = migration.plan();
  for (const u of plan.users) {
    process.stdout.write(`${u.userId}: ${u.entries} entries → ${u.transactions} txns + ${u.markers} markers; legacy ${JSON.stringify(u.legacy)} journal ${JSON.stringify(u.journal)}${u.differences.length ? ` DIFF ${JSON.stringify(u.differences)}` : ' ok'}\n`);
  }
  fs.rmSync(scratch, { recursive: true, force: true });
  process.exit(plan.users.some((u) => u.differences.length) ? 1 : 0);
}
process.stderr.write(`unknown command ${cmd}\n`); process.exit(2);
