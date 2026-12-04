import { describe, expect, it } from 'vitest';
import { scanDirectFsImports } from '../../../tools/scripts/audit-direct-fs-imports.mjs';

describe('direct filesystem import gate', () => {
  it('flags fs imports in adapters, applications, rendering, domains, and API', () => {
    for (const layer of ['1_adapters', '1_rendering', '2_domains', '3_applications', '4_api', '5_composition']) {
      const findings = scanDirectFsImports(
        `__backend/src/${layer}/feature/File.mjs`,
        "import { promises as fs } from 'node:fs';",
      );
      expect(findings, layer).toHaveLength(1);
    }
  });

  it('flags raw filesystem imports in the backend runtime entrypoint', () => {
    expect(scanDirectFsImports(
      '__backend/index.js',
      "import { existsSync } from 'node:fs';",
    )).toHaveLength(1);
  });

  it('catches dynamic imports and CommonJS requires', () => {
    const source = "const a = await import('fs/promises'); const b = require('node:fs'); const c = module.require(`node:fs/promises`); const d = await import(`node:fs`);";
    expect(scanDirectFsImports('__backend/src/1_adapters/x/File.mjs', source)).toHaveLength(4);
  });

  it('catches re-exports from filesystem modules', () => {
    const source = "export { readFile } from 'fs'; export * from 'node:fs/promises';";
    expect(scanDirectFsImports('__backend/src/1_adapters/x/File.mjs', source)).toHaveLength(2);
  });

  it('allows raw filesystem access only in the system layer', () => {
    const source = "import fs from 'node:fs';";
    expect(scanDirectFsImports('__backend/src/0_system/utils/FileIO.mjs', source)).toEqual([]);
    expect(scanDirectFsImports('__backend/src/5_composition/bootstrap.mjs', source)).toHaveLength(1);
  });

  it('allows raw fs only in FileIO and the named 0_system handle modules', () => {
    const source = "import fs from 'node:fs';";
    for (const file of [
      'utils/exclusiveFileLock.mjs', 'http/streamFile.mjs',
      'logging/transports/file.mjs', 'logging/transports/sessionFile.mjs', 'logging/transports/sessionEventsFile.mjs',
    ]) {
      expect(scanDirectFsImports(`__backend/src/0_system/${file}`, source), file).toEqual([]);
    }
    for (const file of ['config/configLoader.mjs', 'scheduling/Scheduler.mjs', 'utils/householdDirs.mjs', 'logging/config.mjs']) {
      expect(scanDirectFsImports(`__backend/src/0_system/${file}`, source), file).toHaveLength(1);
    }
  });

  it('holds owner CLIs to the rule unless they are in the frozen baseline', () => {
    const source = "import { readFileSync } from 'node:fs';";
    const file = '__app_modules/wellness/fitness/cli/lib/repair.mjs';
    expect(scanDirectFsImports(file, source, { baseline: new Set() })).toHaveLength(1);
    expect(scanDirectFsImports(file, source, { baseline: new Set([file]) })).toEqual([]);
    expect(scanDirectFsImports('__capabilities/gaming/cli/x.mjs', source, { baseline: new Set() })).toHaveLength(1);
  });

  it('does not police satellites or scripts (standalone programs)', () => {
    const source = "import fs from 'node:fs';";
    expect(scanDirectFsImports('__app_modules/wellness/fitness/satellites/fitness-controller/src/ble.mjs', source, { baseline: new Set() })).toEqual([]);
    expect(scanDirectFsImports('scripts/x.mjs', source, { baseline: new Set() })).toEqual([]);
  });

  it('does not police test fixtures', () => {
    expect(scanDirectFsImports(
      '__backend/src/1_adapters/x/File.test.mjs',
      "import fs from 'node:fs';",
    )).toEqual([]);
  });
});
