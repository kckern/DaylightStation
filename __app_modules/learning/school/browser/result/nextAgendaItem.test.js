import { describe, expect, it } from 'vitest';
import { nextActionLabel, nextAgendaItem } from "./nextAgendaItem.js";
import { localStudyDay } from "../selfService/useScanCeremony.js";

const NOW = Date.parse('2026-11-30T15:00:00');
const today = localStudyDay(NOW);
const cacheWith = (segments, studyDay = today) => ({ studyDay, learners: { kid1: { summary: { segments } } } });
const seg = (unitId, label, state = 'pending', extra = {}) => ({ unitId, label, state, ...extra });

describe('nextAgendaItem', () => {
  it('names the first owed disc, skipping the work that just finished and anything optional', () => {
    const cache = cacheWith([
      seg('math.1', 'Math', 'passed'), seg('kr.1', 'Korean'), seg('opt', 'Science', 'pending', { elective: true, supplemental: true }),
      seg('grat.1', 'Gratitude'),
    ]);
    expect(nextAgendaItem('kid1', { excludeUnitIds: ['kr.1'], now: NOW, cache })).toEqual({ state: 'next', label: 'Gratitude' });
  });
  it('says all done when nothing else is owed', () => {
    const cache = cacheWith([seg('math.1', 'Math', 'passed'), seg('kr.1', 'Korean')]);
    expect(nextAgendaItem('kid1', { excludeUnitIds: ['kr.1'], now: NOW, cache })).toEqual({ state: 'all-done' });
  });
  it('knows nothing from another day, another child, or no picture at all', () => {
    expect(nextAgendaItem('kid1', { now: NOW, cache: cacheWith([seg('a', 'Math')], '2026-11-29') })).toBeNull();
    expect(nextAgendaItem('kid2', { now: NOW, cache: cacheWith([seg('a', 'Math')]) })).toBeNull();
    expect(nextAgendaItem('kid1', { now: NOW, cache: null })).toBeNull();
  });
  it('labels the button', () => {
    expect(nextActionLabel({ state: 'next', label: 'Gratitude' })).toBe('Next: Gratitude');
    expect(nextActionLabel({ state: 'all-done' })).toBe('Back to my day');
    expect(nextActionLabel(null)).toBe('Back to my day');
  });
});
