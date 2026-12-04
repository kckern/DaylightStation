// tests/_infrastructure/harnesses/integrated.harness.mjs
//
// The integration tiers: tests/integrated/** and tests/integration/**, under
// vitest, against the generated demo household (never the real data volume).
//
// Both trees ran under Jest until 2026-11-28, through two separate harnesses,
// and both had drifted: Jest could not load the vitest files that had landed
// in them, and tests/integrated walked only five of its seven folders (api/ and
// lifeplan/ were run by nothing). The files are vitest now, so one harness
// walks both trees whole. The unit gate (tools/scripts/gate-vitest.mjs) leaves these
// trees out because only this harness sets DAYLIGHT_DATA_PATH to the demo.
//
// Usage:
//   node tests/_infrastructure/harnesses/integrated.harness.mjs [--only=api,flow] [--pattern=x] [--dry-run] [--watch]
import path from 'path';
import fs from 'fs';
import { spawn, execSync } from 'child_process';
import { fileURLToPath } from 'url';
import { parseArgs, printSummary, COLORS } from './base.harness.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '../../..');
const TREES = [path.join(ROOT_DIR, 'tests/integrated'), path.join(ROOT_DIR, 'tests/integration')];
const HOUSEHOLD_DEMO = path.resolve(__dirname, '../household-demo');

function ensureHouseholdDemo() {
  if (!fs.existsSync(path.join(HOUSEHOLD_DEMO, 'config', 'household.yml'))) {
    console.log(`${COLORS.yellow}household-demo not found. Generating...${COLORS.reset}`);
    execSync('node tests/_infrastructure/generators/setup-household-demo.mjs', { stdio: 'inherit', cwd: ROOT_DIR });
  }
}

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isSymbolicLink() || entry.name === 'node_modules') continue;
    if (entry.isDirectory()) walk(full, out);
    else if (/\.test\.(m?js|jsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

function select(args) {
  return TREES.flatMap((tree) => walk(tree))
    .map((f) => path.relative(ROOT_DIR, f))
    .filter((f) => {
      // `--only=api,flow` names first-level folders of either tree.
      const folder = f.split(path.sep)[2];
      if (args.only?.length && !args.only.includes(folder)) return false;
      if (args.skip?.length && args.skip.includes(folder)) return false;
      if (args.pattern && !f.includes(args.pattern)) return false;
      return true;
    })
    .sort();
}

function runVitest(files, { watch }) {
  return new Promise((resolve) => {
    const vitestBin = path.join(ROOT_DIR, 'node_modules/.bin/vitest');
    const configPath = path.join(ROOT_DIR, 'tests/_infrastructure/config/vitest.config.mjs');
    const child = spawn(vitestBin, [watch ? 'watch' : 'run', '--config', configPath, ...files], {
      stdio: 'inherit',
      cwd: ROOT_DIR,
      // The demo household, never the real data volume.
      env: { ...process.env, DAYLIGHT_DATA_PATH: HOUSEHOLD_DEMO },
    });
    child.on('close', (code) => resolve(code ?? 1));
  });
}

async function main() {
  const args = parseArgs(process.argv);
  ensureHouseholdDemo();
  const files = select(args);
  if (files.length === 0) {
    console.log(`${COLORS.yellow}No test files found${COLORS.reset}`);
    process.exit(0);
  }
  printSummary('Integrated', files, args);
  if (args.dryRun) {
    console.log('Files that would run:');
    files.forEach((f) => console.log(`  ${f}`));
    process.exit(0);
  }
  const code = await runVitest(files, args);
  console.log(code === 0
    ? `\n${COLORS.green}✓ All integrated tests passed${COLORS.reset}`
    : `\n${COLORS.red}✗ Some integrated tests failed${COLORS.reset}`);
  process.exit(code);
}

main();
