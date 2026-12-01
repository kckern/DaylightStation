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

describe('SchoolLifecycleAgendaResource — kept PNG bytes', () => {
  // The bytes are kept, never the document (it holds loaded images).
  function pngResource(index = new SchoolDayReadIndex()) {
    let n = 0;
    const previewAgenda = { execute: vi.fn(async (command) => ({ document: { id: `agenda-${command.learnerId}`, n: ++n, image: {} } })) };
    // A deterministic renderer: the bytes are a function of the document.
    const createCanvas = vi.fn(async (document) => ({ canvas: { toBuffer: () => Buffer.from(`png:${document.id}:${document.n}`) } }));
    const subject = new SchoolLifecycleAgendaResource({
      previewAgenda, pngRenderer: { createCanvas }, previewIndex: index, liveStudyDay: () => '2026-11-30',
    });
    return { subject, previewAgenda, createCanvas, index };
  }

  it('two reads render once, and the bytes equal a fresh render of the same document', async () => {
    const { subject, createCanvas } = pngResource();
    const command = { learnerId: 'kid1', learnerName: 'Kid', studyDay: null, economy: true };
    const first = await subject.previewPng(command);
    const second = await subject.previewPng(command);
    expect(createCanvas).toHaveBeenCalledTimes(1);
    expect(Buffer.isBuffer(second.buffer)).toBe(true);
    expect(second.filename).toBe('agenda-kid1.png');
    const fresh = await pngResource().subject.previewPng(command);
    expect(Buffer.compare(second.buffer, first.buffer)).toBe(0);
    expect(Buffer.compare(second.buffer, fresh.buffer)).toBe(0);
    // A reader editing its buffer cannot change the kept bytes.
    second.buffer[0] = 0;
    expect((await subject.previewPng(command)).buffer.toString()).toBe('png:agenda-kid1:1');
  });

  it('new evidence, or coins, render again; the printed name and the day are their own keys', async () => {
    const { subject, createCanvas, index } = pngResource();
    const command = { learnerId: 'kid1', learnerName: 'Kid', studyDay: '2026-11-30', economy: true };
    await subject.previewPng(command);
    index.invalidate('kid1');
    expect((await subject.previewPng(command)).buffer.toString()).toBe('png:agenda-kid1:2');
    index.invalidate('kid1', { scope: 'economy' });
    await subject.previewPng(command);
    expect(createCanvas).toHaveBeenCalledTimes(3);
    await subject.previewPng({ ...command, learnerName: 'Other' });
    await subject.previewPng({ ...command, studyDay: '2026-11-29' });
    expect(createCanvas).toHaveBeenCalledTimes(5);
  });

  it('renders every read without an index', async () => {
    const createCanvas = vi.fn(async () => ({ canvas: { toBuffer: () => Buffer.from('png') } }));
    const subject = new SchoolLifecycleAgendaResource({
      previewAgenda: { execute: async () => ({ document: { id: 'agenda-kid1' } }) }, pngRenderer: { createCanvas },
    });
    await subject.previewPng({ learnerId: 'kid1' });
    await subject.previewPng({ learnerId: 'kid1' });
    expect(createCanvas).toHaveBeenCalledTimes(2);
  });
});
