// @vitest-environment node
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { test } from 'vitest';

const here = path.dirname(fileURLToPath(import.meta.url));
const backendRoot = path.resolve(here, '../../..');
const repoRoot = path.resolve(backendRoot, '..');
// Paths are repo-relative when they name an owner tree (__app_modules/,
// __capabilities/); otherwise they sit under __backend/src/ as before. Files
// moved there in the owner-tree reorganisation keep the same rule.
const source = (relativePath) => readFileSync(
  /^__(?:app_modules|capabilities)\//.test(relativePath)
    ? path.join(repoRoot, relativePath)
    : path.join(backendRoot, 'src', relativePath),
  'utf8',
);
const findFiles = (dir, name, out = []) => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.isSymbolicLink()) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) findFiles(full, name, out);
    else if (entry.name === name) out.push(full);
  }
  return out;
};

test('agent memory builders depend only on typed factories', () => {
  const memory = source('__capabilities/agent-runtime/server/application/framework/buildAgentMemory.mjs');
  const processors = source('__capabilities/agent-runtime/server/application/framework/buildObservationalMemory.mjs');
  assert.doesNotMatch(memory, /#system|#adapters|@mastra|buildMastraMemory/);
  assert.doesNotMatch(processors, /#system|#adapters|@mastra|new\s+ObservationalMemory|storage\.stores/);
});

test('MediaMemory has no application-layer compatibility module', () => {
  assert.equal(existsSync(path.join(
    backendRoot,
    'src/3_applications/content/services/MediaMemoryService.mjs',
  )), false);
  // The content application moved out of __backend/src; no copy of the
  // compatibility module may have moved with it.
  for (const root of ['__backend/src', '__app_modules', '__capabilities']) {
    assert.deepEqual(findFiles(path.join(repoRoot, root), 'MediaMemoryService.mjs'), [], root);
  }
});

test('NutriBotConfig delegates storage projection', () => {
  const config = source('__app_modules/wellness/nutribot/server/application/config/NutriBotConfig.mjs');
  assert.doesNotMatch(config, /#system\/testing|TestContext|transformPath|replace\(['"]\{username\}/);
});

test('AmbientLightService has no raw Home Assistant WebSocket protocol', () => {
  const service = source('__app_modules/household/home/server/application/home-automation/AmbientLightService.mjs');
  assert.doesNotMatch(service, /from ['"]ws['"]|new\s+WebSocket|JSON\.parse|getConnection|access_token|subscribe_events|state_changed/);
});

test('PayrollSyncService has no vendor HTTP or storage-key mechanics', () => {
  const service = source('__app_modules/money/finance/server/application/PayrollSyncService.mjs');
  assert.doesNotMatch(service, /httpClient|configService|https:\/\/|response\.(?:data|status)|checkSummaries|paycheck-details|setTimeout|_checkId|-rsu|cookie|checkKey|payEndDt|curNetPay|curDedns|curTaxes|curEarnsEarn|taxWithholdings/i);
});

test('device applications delegate wire topics, envelopes, correlation, and delivery', () => {
  const files = [
    '3_applications/devices/services/SessionControlService.mjs',
    '3_applications/devices/services/DeviceSessionApiService.mjs',
    '3_applications/devices/services/DeviceLivenessService.mjs',
    '3_applications/devices/services/CommandHandlerLivenessService.mjs',
    '3_applications/devices/services/WakeAndLoadService.mjs',
  ];
  for (const file of files) {
    const body = source(file);
    assert.doesNotMatch(body, /#shared-contracts\/media\/(?:envelopes|topics)/, file);
    assert.doesNotMatch(body, /\beventBus\b|subscribePattern|onClientMessage|waitForMessage|DEVICE_ACK_TOPIC|SCREEN_COMMAND_TOPIC/, file);
  }
});

test('fitness applications delegate broker topics and request correlation', () => {
  for (const file of ['__app_modules/wellness/fitness/server/application/unlockService.mjs', '__app_modules/wellness/fitness/server/application/manageService.mjs']) {
    const body = source(file);
    assert.doesNotMatch(body, /\beventBus\b|onClientMessage|broadcast\(|requestId|fitness\.(?:unlock|enroll|fingerprint)/, file);
  }
  assert.equal(existsSync(path.join(backendRoot, 'src/3_applications/fitness/unlockBroker.mjs')), false);
  assert.equal(existsSync(path.join(backendRoot, 'src/3_applications/fitness/manageBroker.mjs')), false);
  assert.equal(existsSync(path.join(repoRoot, '__app_modules/wellness/fitness/server/application/unlockBroker.mjs')), false);
  assert.equal(existsSync(path.join(repoRoot, '__app_modules/wellness/fitness/server/application/manageBroker.mjs')), false);
});

test('firmware relay applications contain policy, not raw bus frames or topics', () => {
  const files = [
    '__app_modules/wellness/health/server/application/hardware/foodScaleRelay.mjs',
    '3_applications/hardware/omrRelay.mjs',
    '3_applications/hardware/barcodeRelay.mjs',
    '3_applications/hardware/relayWatchdog.mjs',
    '__app_modules/household/auto/server/application/ingress/automotiveRelay.mjs',
  ];
  for (const file of files) {
    const body = source(file);
    assert.doesNotMatch(body, /\beventBus\b|\.onClientMessage\(|\.broadcast\(|\.sendToClient\(|frame\.(?:source|type)|RELAY_SOURCE|DEFAULT_TOPIC|topicForId/, file);
  }
});
