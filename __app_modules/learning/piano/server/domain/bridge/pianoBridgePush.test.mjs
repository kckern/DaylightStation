// @vitest-environment node
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { composePianoBridgePush } from "./pianoBridgePush.mjs";
import { findPushTextDefects } from "../../../../../../__backend/src/2_domains/notification/push/pushText.mjs";

const base = { deviceId: 'yellow-room-tablet', location: 'Yellow Room', timezone: 'America/Los_Angeles' };

for (const kind of ['down', 'one-way', 'recovered']) {
  for (const extra of [{ since: '2026-09-28T00:09:28Z', downMs: 7_500_000 }, {}]) {
    test(`${kind} ${extra.since ? 'with' : 'without'} times has no push-text defects`, () => {
      const push = composePianoBridgePush({ kind, ...base, ...extra });
      assert.deepEqual(findPushTextDefects(push.title), []);
      assert.deepEqual(findPushTextDefects(push.message), []);
      assert.equal(push.data.tag, 'piano-bridge-yellow-room-tablet');
      assert.ok(!push.title.includes('yellow-room-tablet'));
    });
  }
}

test('down reads the local clock time, not UTC', () => {
  const push = composePianoBridgePush({ kind: 'down', ...base, since: '2026-09-28T00:09:28Z' });
  assert.match(push.message, /5:09\sPM/);
});

test('recovered says how long, and does not ring again', () => {
  const push = composePianoBridgePush({ kind: 'recovered', ...base, downMs: 7_500_000 });
  assert.match(push.message, /2 hr 5 min/);
  assert.equal(push.data.alert_once, true);
});

test('unknown kind composes nothing', () => {
  assert.equal(composePianoBridgePush({ kind: 'nope', ...base }), null);
});

for (const reason of ['busy', 'unknown', 'cap', 'reboot-failed']) {
  test(`no-link (${reason}) has no push-text defects and says what happens next`, () => {
    const push = composePianoBridgePush({ ...base, kind: 'no-link', reason, since: '2026-11-18T21:03:44Z' });
    assert.deepEqual(findPushTextDefects(push.title), []);
    assert.deepEqual(findPushTextDefects(push.message), []);
    assert.match(push.message, /1:03 PM/);
    assert.match(push.message, /tablet/);
  });
}
