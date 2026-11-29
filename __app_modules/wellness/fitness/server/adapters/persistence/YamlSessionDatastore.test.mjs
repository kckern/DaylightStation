// @vitest-environment node
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { synthesizeRosterFromParticipants, deriveHasVideo } from "./YamlSessionDatastore.mjs";
import { TimelapseFrameMapper } from "../../domain/services/TimelapseFrameMapper.mjs";
import { hydrateTimeline, dehydrateTimeline } from "./SessionTimelineCodec.mjs";

test('session timeline codec preserves the compact JSON/RLE storage contract', () => {
  const hydrated = hydrateTimeline({ series: { hr: '[[120,2],125]' }, events: [] });
  assert.deepEqual(hydrated.series.hr, [120, 120, 125]);
  assert.equal(dehydrateTimeline(hydrated).series.hr, '[[120,2],125]');
});

test('session timeline codec preserves legacy timebase and unknown fields across load-save', () => {
  const stored = {
    timebase: { startAbsMs: 1_754_930_000_000, intervalMs: 5000, tickCount: 3 },
    series: { hr: '[[120,2],125]' },
    events: [{ type: 'session_start', timestamp: 1_754_930_000_000 }],
    source_clock: 'garage-kiosk-v3',
  };

  const roundTripped = dehydrateTimeline(hydrateTimeline(stored));

  assert.deepEqual(roundTripped, stored);
});

// Regression: the v2 `participants` map must synthesize roster entries that carry
// the slug as `id` and the name as `display_name`. Dropping the slug made every
// participant resolve to "Unknown" and collapsed all HR onto the first series.
test('synthesizes roster entries that carry id (slug) and display_name', () => {
  const roster = synthesizeRosterFromParticipants({
    user_1: { display_name: 'User_1', hr_device: '40475', is_primary: true },
    user_2: { display_name: 'User_2', hr_device: '90003' }
  });
  assert.deepEqual(roster.map(r => r.id), ['user_1', 'user_2']);
  assert.equal(roster[0].display_name, 'User_1');
  assert.equal(roster[0].avatarRef, 'user_1');
  assert.equal(roster[1].display_name, 'User_2');
});

test('falls back to slug when a participant has no display_name', () => {
  const roster = synthesizeRosterFromParticipants({ ghost: { hr_device: '1' } });
  assert.equal(roster[0].id, 'ghost');
  assert.equal(roster[0].display_name, 'ghost');
});

test('synthesized roster drives correct per-participant names AND distinct HR (no "Unknown", no collapse)', () => {
  const roster = synthesizeRosterFromParticipants({
    user_1: { display_name: 'User_1', hr_device: '40475' },
    user_2: { display_name: 'User_2', hr_device: '90003' }
  });
  const session = {
    sessionId: 'S1', startTime: 1_000_000, endTime: 1_060_000,
    timeline: hydrateTimeline({
      interval_seconds: 5,
      series: {
        'user_1:hr': JSON.stringify([[150, 12]]),
        'user_2:hr': JSON.stringify([[120, 12]])
      }
    }),
    snapshots: { captures: [{ index: 0, timestamp: 1_000_000, role: 'camera', filename: '0.jpg' }] },
    roster
  };
  const frames = new TimelapseFrameMapper().buildFrames(session, { speedup: 10, outputFps: 10 });
  const p = frames[0].participants;
  assert.deepEqual(p.map(x => x.displayName), ['User_1', 'User_2']);   // not "Unknown"
  assert.equal(p[0].hr, 150);
  assert.equal(p[1].hr, 120);                                          // distinct, not collapsed onto 150
});

test('deriveHasVideo: true only when timelapse is ready with a videoPath', () => {
  assert.equal(
    deriveHasVideo({ timelapse: { status: 'ready', videoPath: 'media/video/fitness/x.mp4' } }),
    true
  );
});

test('deriveHasVideo: false for processing/failed/skipped or missing videoPath', () => {
  assert.equal(deriveHasVideo({ timelapse: { status: 'processing' } }), false);
  assert.equal(deriveHasVideo({ timelapse: { status: 'failed', error: 'x' } }), false);
  assert.equal(deriveHasVideo({ timelapse: { status: 'skipped', reason: 'x' } }), false);
  assert.equal(deriveHasVideo({ timelapse: { status: 'ready' } }), false); // no videoPath
});

test('deriveHasVideo: false when no timelapse block at all', () => {
  assert.equal(deriveHasVideo({}), false);
  assert.equal(deriveHasVideo(null), false);
});

import { YamlSessionDatastore } from './YamlSessionDatastore.mjs';
import { FitnessTransportIncidentService } from '../../application/services/FitnessTransportIncidentService.mjs';
import { mkdtemp, rm, readFile as readRawFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

test('transport retry sidecar survives reopen, stays household scoped and never enters session history', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'fitness-transport-store-'));
  const configService = { getHouseholdPath: (relative, household) => path.join(root, household, relative) };
  const create = () => new YamlSessionDatastore({ configService, mediaRoot: path.join(root, 'media') });
  try {
    const store = create();
    const session = { sessionId: '20261116120000', startTime: 1000, timeline: { series: {}, events: [] } };
    await store.save(session, 'home');
    const historyFile = path.join(root, 'home/fitness/log/2026-11-16/20261116120000.yml');
    const original = await readRawFile(historyFile, 'utf8');
    const provenance = { service: 'fitness-controller', version: '1.2.3', buildId: 'build-test', deviceId: 'unknown' };
    const metadata = { type: 'lost', incidentId: 'incident1', state: 'lost', reason: 'delivery-gap', bootId: 'bridge-a', silenceMs: 60000, timestamp: '2026-11-16T12:00:00Z', ...provenance };
    await new FitnessTransportIncidentService({ store, allowedHouseholdId: 'home', sendPush: async () => ({ accepted: false }), now: () => 0, wallNow: () => 0 })
      .recordCommitted({ events: [{ type: 'fitness_transport', data: metadata }] }, 'home');
    const reopened = create();
    assert.equal((await reopened.readTransportIncidents('home')).incidents.incident1.status, 'failed');
    assert.deepEqual((await reopened.readTransportIncidents('home')).incidents.incident1.metadata, metadata);
    assert.deepEqual((await reopened.readTransportIncidents('other')).incidents, {});
    assert.deepEqual(await reopened.listDates('home'), ['2026-11-16']);
    assert.equal(await readRawFile(historyFile, 'utf8'), original);
    let pushed = 0;
    await new FitnessTransportIncidentService({ store: reopened, allowedHouseholdId: 'home', sendPush: async () => { pushed++; return { accepted: true }; }, now: () => 60000, wallNow: () => 60000 }).tick();
    assert.equal(pushed, 1);
    assert.deepEqual((await create().readTransportIncidents('home')).incidents.incident1.metadata, metadata);
    assert.equal((await create().readTransportIncidents('home')).incidents.incident1.status, 'accepted');
    await reopened.save(session, 'home');
    assert.equal((await create().readTransportIncidents('home')).incidents.incident1.status, 'accepted');
    assert.equal(await readRawFile(historyFile, 'utf8'), original);
  } finally { await rm(root, { recursive: true, force: true }); }
});
