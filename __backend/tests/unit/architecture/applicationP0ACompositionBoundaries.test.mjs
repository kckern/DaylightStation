// @vitest-environment node
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';

const repoRoot = path.resolve(import.meta.dirname, '../../../..');
const scoped = [
  '__backend/src/3_applications/devices/services/DeviceFactory.mjs',
  '__app_modules/household/camera/server/application/cameraArchiveJobHandler.mjs',
  '__app_modules/household/camera/server/application/cameraLedgerJobHandler.mjs',
  '__app_modules/household/screens/server/application/eink/EinkPanelService.mjs',
  '__app_modules/learning/school/server/application/documents/RenderPrintDocument.mjs',
  '__capabilities/printable-sheets/server/application/SheetService.mjs',
];

test('P0-A application files import no concrete adapter or rendering implementation', () => {
  for (const relative of scoped) {
    const source = readFileSync(path.join(repoRoot, relative), 'utf8');
    assert.doesNotMatch(source, /from ['"]#adapters\//, relative);
    assert.doesNotMatch(source, /from ['"]#rendering\//, relative);
    // Owner trees reach their own adapters relatively, not through the alias.
    assert.doesNotMatch(source, /from ['"](?:\.\.?\/)+(?:\.\.\/)*(?:adapters|rendering)\//, relative);
  }
});

test('device and camera applications contain no concrete construction bundle', () => {
  const files = scoped.slice(0, 3);
  for (const relative of files) {
    const source = readFileSync(path.join(repoRoot, relative), 'utf8');
    assert.doesNotMatch(source, /\b(?:cameraAdapters|adapterFactories)\b/, relative);
    assert.doesNotMatch(
      source,
      /new\s+(?:ReolinkClient|ArchiveEncoder|ArchiveManifestStore|Filesystem\w+Artifacts|\w+Adapter)\b/,
      relative,
    );
  }
});

test('camera endpoint deployment resolution no longer lives in applications', () => {
  assert.equal(
    existsSync(path.join(repoRoot, '__backend/src/3_applications/camera/resolveCameraEndpoint.mjs')),
    false,
  );
  assert.equal(
    existsSync(path.join(repoRoot, '__app_modules/household/camera/server/application/resolveCameraEndpoint.mjs')),
    false,
  );
});
