// The two AI-calling CLIs whose main() is not exported run it under their
// `cli:<name>` origin at the entry call. They open real config and the real
// provider when imported, so this reads the entry line rather than running
// them; the origin mechanism itself is exercised in aiContext.test.mjs and
// through finance-jev-replay's exported main.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (relative) => readFileSync(path.join(here, relative), 'utf8');

// The stable `tools/cli/<name>` entry only delegates to its owner's implementation;
// the wiring under test lives there.
const FINANCE_JEV_REPLAY = '../../__app_modules/money/finance/cli/finance-jev-replay.cli.mjs';
const HEALTH_RECONCILIATION_PREVIEW = '../../__app_modules/wellness/health/cli/health-reconciliation-preview.cli.mjs';

describe.each([
  ['journalist-debrief-preview.cli.mjs', 'cli:journalist-debrief-preview', 'journalist'],
])('%s', (file, origin, app) => {
  const implementation = file === 'journalist-debrief-preview.cli.mjs'
    ? '../../__app_modules/personal/journalist/cli/journalist-debrief-preview.cli.mjs'
    : file;
  const source = readFileSync(path.join(here, implementation), 'utf8');

  it('imports runWithOrigin from the AI context', () => {
    expect(source).toMatch(/import \{ runWithOrigin \} from '#system\/runtime\/aiContext\.mjs';/);
  });

  it(`records its AI calls in the usage ledger as ${app}/cli`, () => {
    expect(source).toContain('aiUsageLedger: createCliAiUsageLedger(');
    expect(source).toContain(`.scoped(cliUsageTags('${app}'))`);
  });

  it(`enters main under ${origin}, and never calls main bare`, () => {
    expect(source).toContain(`runWithOrigin('${origin}', main)`);
    expect(source).not.toMatch(/^main\(\)/m);
  });
});

describe('finance-jev-replay.cli.mjs', () => {
  const source = read(FINANCE_JEV_REPLAY);
  it('the stable entry delegates to the finance implementation', () => {
    expect(read('finance-jev-replay.cli.mjs')).toContain(`from "${FINANCE_JEV_REPLAY}"`);
  });
  it('records its Jev calls in the usage ledger as finance/cli', () => {
    expect(source).toContain('createCliAiUsageLedger(configService)');
    expect(source).toContain("new JevAdapter({ apiKey }, { httpClient: axios, logger, aiUsageLedger })");
    expect(source).toContain(".scoped(cliUsageTags('finance'))");
  });
});


describe('health-reconciliation-preview.cli.mjs', () => {
  const source = read(HEALTH_RECONCILIATION_PREVIEW);
  it('the stable entry delegates to the health implementation', () => {
    expect(read('health-reconciliation-preview.cli.mjs')).toContain(`import "${HEALTH_RECONCILIATION_PREVIEW}"`);
  });
  it('records its live-model agent turns in the usage ledger as health/reconciliation-preview', () => {
    expect(source).toContain("createAgentUsageRecorder({ ledger: createCliAiUsageLedger(await getConfigService(), logger), logger, attribution: PREVIEW_ATTRIBUTION })");
    expect(source).toContain("PREVIEW_ATTRIBUTION = Object.freeze({ app: 'health', feature: 'reconciliation-preview' })");
    expect(source).toMatch(/new MastraAdapter\(\{[^}]*usageRecorder,/);
  });
  it('runs the audit under cli:health-reconciliation-preview', () => {
    expect(source).toContain("PREVIEW_ORIGIN = 'cli:health-reconciliation-preview'");
    expect(source).toContain('runWithOrigin(PREVIEW_ORIGIN, () => auditor.audit(');
    expect(source).not.toMatch(/await auditor\.audit\(/);
  });
});
