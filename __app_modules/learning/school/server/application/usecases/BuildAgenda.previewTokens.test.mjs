// 2026-12-01 perf: a preview mints nothing (every card carries the inert
// preview placeholders), but it still walked every token record in the
// household (`liveAccessCodes`, about 600 files) on each status-board read.
// A preview never asks; a real build asks once, timed as `agenda.tokens`.
import { describe, expect, it, vi } from 'vitest';
import { BuildAgenda } from './BuildAgenda.mjs';
import { appendAssignedProgramEntries } from '../assignedProgramPlan.mjs';

const NOW = '2026-09-10T16:00:00.000Z';

function seededRng(seed = 11) {
  let s = seed;
  return () => { s = (s * 16807) % 2147483647; return (s - 1) / 2147483646; };
}

function fixture({ previewOnly }) {
  const assignment = { learnerId: 'kid1', courses: [], programs: [{ programId: 'piano-course', subject: 'arts', courseId: 'course-a' }] };
  const plan = appendAssignedProgramEntries({ entries: [], errors: [] }, assignment);
  const sections = [{ subject: 'arts', servedToday: false, progressRows: [], next: plan.entries[0] }];
  const planProjection = { project: vi.fn(async () => ({
    plan, sections, activeExceptions: [],
    projection: { assignment, units: [], sessions: [], works: [], nowIso: NOW },
  })) };
  const tokens = { put: vi.fn(async () => {}), liveAccessCodes: vi.fn(async () => ['123456']) };
  const stageNames = [];
  const stages = { run: (meta, fn) => fn(), stage: (name, fn) => { stageNames.push(name); return fn(); } };
  const agenda = new BuildAgenda({
    curriculum: {}, assignments: {}, sessions: {}, tokens, planProjection,
    launchers: new Map([['piano-course', { locationHint: 'at the piano' }]]),
    clock: () => new Date(NOW), timezone: 'America/Los_Angeles', rng: seededRng(),
    selfService: { enabled: true }, previewOnly, stages,
    logger: { info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
  });
  return { agenda, tokens, stageNames };
}

describe('BuildAgenda live access codes', () => {
  it('a preview never walks the token registry', async () => {
    const { agenda, tokens, stageNames } = fixture({ previewOnly: true });
    const out = await agenda.execute({ learnerId: 'kid1' });
    expect(tokens.liveAccessCodes).not.toHaveBeenCalled();
    expect(tokens.put).not.toHaveBeenCalled();
    expect(out.offers.length).toBeGreaterThan(0);
    expect(stageNames).not.toContain('agenda.tokens');
  });

  it('a real build reads the live codes once, timed as agenda.tokens', async () => {
    const { agenda, tokens, stageNames } = fixture({ previewOnly: false });
    await agenda.execute({ learnerId: 'kid1' });
    expect(tokens.liveAccessCodes).toHaveBeenCalledTimes(1);
    expect(stageNames.filter((name) => name === 'agenda.tokens')).toHaveLength(1);
  });
});
