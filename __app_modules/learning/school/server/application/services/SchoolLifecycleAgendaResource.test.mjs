import { describe, expect, it, vi } from 'vitest';
import { SchoolLifecycleAgendaResource } from "./SchoolLifecycleAgendaResource.mjs";
import { SchoolDayReadIndex } from "../SchoolDayReadIndex.mjs";

// 2026-11-30 perf: the status board's agenda preview (a dry run) is kept per
// learner and study day in the day-read index until new evidence arrives.
function resource({ index = new SchoolDayReadIndex(), liveDay = '2026-11-30' } = {}) {
  let n = 0;
  const previewAgenda = { execute: vi.fn(async (command) => ({
    n: ++n, learnerId: command.learnerId, sections: [{ subject: 'math', n }], document: { image: {} },
    plan: { entries: [{ unitId: 'u1' }], errors: [], available: [] }, makeup: null,
  })) };
  const subject = new SchoolLifecycleAgendaResource({
    previewAgenda, pngRenderer: {}, previewIndex: index, liveStudyDay: () => liveDay,
  });
  return { subject, previewAgenda, index };
}

describe('SchoolLifecycleAgendaResource — kept previews', () => {
  it('keeps a learner\'s preview until new evidence for that learner arrives', async () => {
    const { subject, previewAgenda, index } = resource();
    const first = await subject.previewData({ learnerId: 'kid1', studyDay: '2026-11-30', economy: false });
    const second = await subject.previewData({ learnerId: 'kid1', studyDay: '2026-11-30', economy: false });
    expect(second).toEqual(first);
    // Data only: the document (loaded images) is never kept or handed out.
    expect(first).toEqual({ learnerId: 'kid1', sections: [{ subject: 'math', n: 1 }], dayOff: null,
      plan: { entries: [{ unitId: 'u1' }], errors: [] }, makeup: null });
    expect(previewAgenda.execute).toHaveBeenCalledTimes(1);
    index.invalidate('kid1');
    const third = await subject.previewData({ learnerId: 'kid1', studyDay: '2026-11-30', economy: false });
    expect(third.sections[0].n).toBe(2);
  });

  it('keys on the day, a named or live day and the economy flag', async () => {
    const { subject, previewAgenda } = resource();
    await subject.previewData({ learnerId: 'kid1', studyDay: '2026-11-30', economy: false });
    await subject.previewData({ learnerId: 'kid1', studyDay: null, economy: false }); // live, same day: own key
    await subject.previewData({ learnerId: 'kid1', studyDay: '2026-11-29', economy: false });
    await subject.previewData({ learnerId: 'kid1', studyDay: '2026-11-30', economy: true });
    await subject.previewData({ learnerId: 'kid2', studyDay: '2026-11-30', economy: false });
    expect(previewAgenda.execute).toHaveBeenCalledTimes(5);
    // The command reaches the use case untouched.
    expect(previewAgenda.execute.mock.calls[1][0]).toEqual({ learnerId: 'kid1', studyDay: null, economy: false });
  });

  it('coins drop only the previews that print the economy line', async () => {
    const { subject, previewAgenda, index } = resource();
    await subject.previewData({ learnerId: 'kid1', studyDay: '2026-11-30', economy: false });
    await subject.previewData({ learnerId: 'kid1', studyDay: '2026-11-30', economy: true });
    index.invalidate('kid1', { scope: 'economy' });
    await subject.previewData({ learnerId: 'kid1', studyDay: '2026-11-30', economy: false });
    await subject.previewData({ learnerId: 'kid1', studyDay: '2026-11-30', economy: true });
    expect(previewAgenda.execute).toHaveBeenCalledTimes(3);
  });

  it('computes every read without an index, a learner or a known day', async () => {
    const plain = new SchoolLifecycleAgendaResource({ previewAgenda: { execute: vi.fn(async () => ({})) } });
    await plain.previewData({ learnerId: 'kid1' });
    await plain.previewData({ learnerId: 'kid1' });
    expect(plain.previewAgenda.execute).toHaveBeenCalledTimes(2);
    const { subject, previewAgenda } = resource({ liveDay: null });
    await subject.previewData({ learnerId: 'kid1' });
    await subject.previewData({ learnerId: 'kid1' });
    await subject.previewData({ learnerId: null, studyDay: '2026-11-30' });
    await subject.previewData({ learnerId: null, studyDay: '2026-11-30' });
    expect(previewAgenda.execute).toHaveBeenCalledTimes(4);
  });

  it('the full preview, for rendering, is never kept', async () => {
    const { subject, previewAgenda } = resource();
    const a = await subject.preview({ learnerId: 'kid1', studyDay: '2026-11-30' });
    await subject.preview({ learnerId: 'kid1', studyDay: '2026-11-30' });
    expect(previewAgenda.execute).toHaveBeenCalledTimes(2);
    expect(a.document).toEqual({ image: {} });
  });

  it('a failed preview (a malformed day) is not kept', async () => {
    const index = new SchoolDayReadIndex();
    const previewAgenda = { execute: vi.fn().mockRejectedValueOnce(new Error('studyDay must be a real date'))
      .mockResolvedValue({ ok: true }) };
    const subject = new SchoolLifecycleAgendaResource({ previewAgenda, pngRenderer: {}, previewIndex: index, liveStudyDay: () => '2026-11-30' });
    await expect(subject.previewData({ learnerId: 'kid1', studyDay: '2026-13-40' })).rejects.toThrow('real date');
    expect((await subject.previewData({ learnerId: 'kid1', studyDay: '2026-13-40' })).sections).toEqual([]);
  });
});
